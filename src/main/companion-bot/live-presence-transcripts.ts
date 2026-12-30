import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { ensureManagedDirectory, managedChild, removeManagedFile } from './development-cleanup';
import { BOT_PRESENCE_ROUND_DAYS, BOT_PRESENCE_ROUND_PAGE, type BotPresenceTranscript } from '../../shared/companion-bot-media';
import { PresenceMediaDecodeError, type PresenceAudioTranscript } from './presence-video';
import type { BotStore } from './store';

interface Entry {
  id: string; companion_id: string; conversation_id: string; sequence: number; started: number; ended: number;
  state: BotPresenceTranscript['status'] | 'writing' | 'erasing'; attempts: number; next_due: number; result: string | null;
}
type Recognize = (bytes: Uint8Array, id: string, signal: AbortSignal) => Promise<PresenceAudioTranscript>;
const keepMs = BOT_PRESENCE_ROUND_DAYS * 86_400_000;

/** The manifest is in the companion database so the regular erasure worker can
 * fence it. Only completed atomic WebM files may enter the recognizer. */
export class LivePresenceTranscripts {
  private readonly admissions = new Map<string, Promise<string>>();
  private readonly underway = new Set<string>();
  private readonly clearing = new Map<string,Promise<void>>();
  private readonly changed = new EventTarget();
  private timer?: ReturnType<typeof setTimeout>;
  private active?: { id: string; owner: string; room: string; controller: AbortController };
  private worker?: Promise<void>;
  private requested = false;
  private closing = false;

  constructor(private readonly store: BotStore, private readonly directory: string, private readonly recognize?: Recognize) {
    store.taskTransaction(sql => {
      sql.prepare(`CREATE TABLE IF NOT EXISTS bot_presence_live_transcripts(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,
        companion_id TEXT NOT NULL,conversation_id TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER NOT NULL,state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,next_due INTEGER NOT NULL DEFAULT 0,raw INTEGER NOT NULL DEFAULT 1,result TEXT,
        UNIQUE(companion_id,conversation_id,started,ended))`).run();
      sql.prepare('CREATE INDEX IF NOT EXISTS bot_live_transcript_schedule ON bot_presence_live_transcripts(state,next_due)').run();
      sql.prepare('CREATE INDEX IF NOT EXISTS bot_live_transcript_room ON bot_presence_live_transcripts(companion_id,conversation_id,sequence DESC)').run();
    });
    this.schedule(0);
  }

  private file(row: Pick<Entry,'id'|'companion_id'>) {
    if (!/^[a-f0-9-]{36}$/u.test(row.id)) throw Error('无效的陪伴录音编号。');
    return path.join(this.directory, createHash('sha256').update(row.companion_id).digest('hex'), row.id + '.webm');
  }

  accept(owner: string, room: string, bytes: Uint8Array, started: number, ended: number): Promise<string> {
    if (this.closing || this.clearing.has(room)) return Promise.reject(Error('陪伴记录已停止接收。'));
    const key = JSON.stringify([owner,room,started,ended]);
    const prior = this.admissions.get(key);
    if (prior) return prior;
    const row = this.store.taskTransaction(sql => {
      sql.prepare(`INSERT OR IGNORE INTO bot_presence_live_transcripts(id,companion_id,conversation_id,started,ended,state)
        VALUES(?,?,?,?,?,'writing')`).run(randomUUID(), owner, room, started, ended);
      return sql.prepare('SELECT * FROM bot_presence_live_transcripts WHERE companion_id=? AND conversation_id=? AND started=? AND ended=?').get(owner, room, started, ended) as Entry;
    });
    if (row.state !== 'writing') return Promise.resolve(row.id);
    this.underway.add(row.id);
    const write = (async () => {
      const file = this.file(row);
      await ensureManagedDirectory(this.directory, path.dirname(file));
      const handle = await open(file + '.part', 'wx', 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await rename(file + '.part', file);
      this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_live_transcripts SET state='pending' WHERE id=? AND state='writing'").run(row.id));
      return row.id;
    })().finally(() => {
      this.admissions.delete(key); this.underway.delete(row.id); this.schedule(0);
    });
    this.admissions.set(key, write);
    return write;
  }

  private schedule(delay: number) {
    if (this.closing) return;
    if (this.worker) { if (!delay) this.requested = true; return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.worker || this.closing) return;
      let next = 0;
      this.worker = this.step().then(again => { next = again ? 0 : 30_000; }, () => { next = 30_000; })
        .finally(() => {
          this.worker = undefined;
          const delay = this.requested ? 0 : next; this.requested = false;
          this.schedule(delay);
        });
    }, delay);
    this.timer.unref();
  }

  private async step() {
    const now = Date.now();
    const row = this.store.taskTransaction(sql => {
      sql.prepare("UPDATE bot_presence_live_transcripts SET state='erasing',result=NULL WHERE ended<=? AND state!='erasing'").run(now - keepMs);
      const remove = sql.prepare("SELECT * FROM bot_presence_live_transcripts WHERE state='erasing' OR (raw=1 AND state IN ('ready','silent','no-audio','invalid')) ORDER BY sequence LIMIT 1").get() as Entry | undefined;
      if (remove) return remove;
      // Only in-flight admissions have a live writer. A crash may leave a
      // complete renamed file before the pending marker, or just a partial file.
      const writes = sql.prepare("SELECT * FROM bot_presence_live_transcripts WHERE state='writing'").all() as Entry[];
      return writes.find(entry => !this.underway.has(entry.id)) ?? (this.recognize
        ? sql.prepare("SELECT * FROM bot_presence_live_transcripts WHERE state IN ('pending','retrying') AND next_due<=? ORDER BY next_due,sequence LIMIT 1").get(now) as Entry | undefined : undefined);
    });
    if (!row || this.underway.has(row.id)) return false;
    const file = this.file(row);
    switch (row.state) {
      case 'writing': {
        const complete = await managedChild(this.directory, file, 'file');
        this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_live_transcripts SET state=? WHERE id=? AND state='writing'")
          .run(complete ? 'pending' : 'erasing', row.id));
        return true;
      }
      case 'retrying':
      case 'pending': {
        const controller = new AbortController();
        this.active = { id: row.id, owner: row.companion_id, room: row.conversation_id, controller };
        try {
          if (!await managedChild(this.directory, file, 'file')) throw Object.assign(Error('录音已清理。'), {code:'ENOENT'});
          const bytes = await readFile(file, {signal:controller.signal});
          controller.signal.throwIfAborted();
          const result = await this.recognize!(bytes, row.id, controller.signal);
          controller.signal.throwIfAborted();
          const written = this.store.taskTransaction(sql => sql.prepare(`UPDATE bot_presence_live_transcripts SET result=?,state=? WHERE id=? AND state IN ('pending','retrying')`)
            .run(JSON.stringify(result), result.status, row.id));
          // A locked original retains raw=1 and will be unlinked on the next
          // sweep. The committed transcript must never be recognized twice.
          if (written.changes) await this.releaseRaw(row).catch(() => undefined);
        } catch (error) {
          if (!controller.signal.aborted) {
            const permanent = error instanceof PresenceMediaDecodeError && error.kind === 'invalid-media' || (error as NodeJS.ErrnoException)?.code === 'ENOENT';
            this.store.taskTransaction(sql => sql.prepare(`UPDATE bot_presence_live_transcripts SET state=?,attempts=attempts+1,next_due=?
              WHERE id=? AND state IN ('pending','retrying')`).run(permanent ? 'invalid' : 'retrying', Date.now() + Math.min(900_000, 15_000 * 2 ** Math.min(row.attempts, 6)), row.id));
          }
        } finally { this.active = undefined; this.changed.dispatchEvent(new Event(row.id)); }
        return true;
      }
      default:
        await this.releaseRaw(row);
        return true;
    }
  }

  private async releaseRaw(row: Entry) {
    const file = this.file(row);
    // Recheck file ownership on each short sharing retry. The raw flag
    // stays durable until both the complete and temporary files are gone.
    await removeManagedFile(this.directory, file);
    await removeManagedFile(this.directory, file + '.part');
    this.store.taskTransaction(sql => {
      sql.prepare("DELETE FROM bot_presence_live_transcripts WHERE id=? AND state='erasing'").run(row.id);
      sql.prepare('UPDATE bot_presence_live_transcripts SET raw=0 WHERE id=?').run(row.id);
    });
  }

  recent(owner: string, room: string, from: number, to: number) {
    if (this.closing || this.clearing.has(room)) return [];
    const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT id,started,ended,state,result FROM bot_presence_live_transcripts
      WHERE companion_id=? AND conversation_id=? AND started BETWEEN ? AND ? AND ended<=?
        AND state IN ('ready','pending','retrying') ORDER BY started DESC LIMIT 12`)
      .all(owner, room, from, to, to)) as Entry[];
    return rows.flatMap(row => {
      if (!row.result) return [{ id:row.id, at:row.ended, text:'' }];
      const { segments } = JSON.parse(row.result) as PresenceAudioTranscript;
      return segments.slice(-12).map(segment => ({ id:row.id, text:segment.text,
        at:Math.min(row.ended, row.started + Math.round(segment.endSeconds * 1000)) }));
    });
  }

  list(owner: string, room: string, before = Number.MAX_SAFE_INTEGER) {
    const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT * FROM bot_presence_live_transcripts
      WHERE companion_id=? AND conversation_id=? AND state NOT IN ('writing','erasing') AND ended>? AND sequence<? ORDER BY sequence DESC LIMIT ?`)
      .all(owner, room, Date.now() - keepMs, before, BOT_PRESENCE_ROUND_PAGE + 1)) as Entry[];
    return { olderTranscripts: rows.length > BOT_PRESENCE_ROUND_PAGE,
      transcripts: rows.slice(0, BOT_PRESENCE_ROUND_PAGE).map((row): BotPresenceTranscript => ({
        id: row.id, sequence: row.sequence, startedAt: row.started, at: row.ended, status: row.state as BotPresenceTranscript['status'],
        segments: row.result ? (JSON.parse(row.result) as PresenceAudioTranscript).segments : [],
      })) };
  }

  async wait(id: string, signal: AbortSignal): Promise<PresenceAudioTranscript | undefined> {
    if (this.closing || signal.aborted) return;
    const read = () => this.store.taskTransaction(sql => sql.prepare('SELECT state,result FROM bot_presence_live_transcripts WHERE id=?').get(id)) as Pick<Entry,'state'|'result'> | undefined;
    const row = read();
    if (!row || this.closing) return;
    if (row.result) return JSON.parse(row.result) as PresenceAudioTranscript;
    if (row.state !== 'pending' || !this.recognize || signal.aborted) return;
    await new Promise<void>(resolve => {
      const done = () => { signal.removeEventListener('abort',done); this.changed.removeEventListener(id,done); this.changed.removeEventListener('stop',done); resolve(); };
      signal.addEventListener('abort',done,{ once:true }); this.changed.addEventListener(id,done); this.changed.addEventListener('stop',done);
    });
    if (this.closing || signal.aborted) return;
    const result = read()?.result;
    return result ? JSON.parse(result) as PresenceAudioTranscript : undefined;
  }

  clear(owner: string, room: string): Promise<void> {
    if (this.closing) return Promise.reject(Error('陪伴记录已关闭。'));
    const clearing = this.clearing.get(room);
    if (clearing) return clearing;
    const operation = (async () => {
      await Promise.allSettled(this.admissions.values());
      if (this.active?.room === room && this.active.owner === owner) this.active.controller.abort();
      this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_live_transcripts SET state='erasing',result=NULL WHERE companion_id=? AND conversation_id=?").run(owner,room));
      const rows = this.store.taskTransaction(sql => sql.prepare("SELECT * FROM bot_presence_live_transcripts WHERE companion_id=? AND conversation_id=? AND state='erasing'").all(owner,room)) as Entry[];
      for (const row of rows) {
        this.changed.dispatchEvent(new Event(row.id));
        await this.releaseRaw(row);
      }
    })().finally(() => { this.clearing.delete(room); });
    this.clearing.set(room,operation);
    return operation;
  }

  async close() {
    this.closing = true; clearTimeout(this.timer);
    this.active?.controller.abort(); this.changed.dispatchEvent(new Event('stop'));
    await Promise.allSettled([...this.admissions.values(), ...this.clearing.values(), this.worker]);
  }
}
