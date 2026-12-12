import { createHash, randomUUID } from 'node:crypto';
import { rename, stat, writeFile } from 'node:fs/promises';
import { ensureManagedDirectory, managedChild, removeManagedFile } from './development-cleanup';
import path from 'node:path';
import type { BotPresenceTranscriptRow, BotPresenceTranscriptStatus } from '../../shared/companion-bot';
import { BOT_PRESENCE_CLIP_SECONDS, BOT_PRESENCE_MAX_CLIP_BYTES, BOT_PRESENCE_REPLAY_MS, BOT_PRESENCE_TRANSCRIPT_DAYS } from '../../shared/companion-bot-media';
import { memoryBlockedCte, type BotStore, type BotTaskSql } from './store';
import type { PresenceLearningScope } from './presence-learning-store';
import { observationEditJoins } from './presence-observation-edits';

export type ClipStatus = Exclude<BotPresenceTranscriptStatus, 'expired' | 'pending'>;
export interface PresenceClipClaim {
  id: string;
  token: string;
  scope: PresenceLearningScope;
  path: string;
  day: string;
  from: number;
  to: number;
  attempt: number;
}
export interface PresenceClipResult {
  status: ClipStatus;
  segments?: { startSeconds: number; endSeconds: number; text: string }[];
}
export type PresenceTranscript = BotPresenceTranscriptRow;
type ClipRange = { batch_id: string; started: number; ended: number };
const minute = 60_000;
const lease = 3 * minute;
const transcriptRetention = BOT_PRESENCE_TRANSCRIPT_DAYS * 24 * 60 * minute;
const dayString = (d: Date) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
const ignoreBusy = (error: unknown) => {
  if (!['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
};
async function fileSize(file: string) {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return -1;
  }
}

export function installPresenceRecordings(sql: BotTaskSql) {
  const installed = sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_presence_clips'").get();
  for (const statement of [
    `CREATE TABLE IF NOT EXISTS bot_presence_clips(id TEXT PRIMARY KEY,companion_id TEXT NOT NULL,room_id TEXT NOT NULL,domain_id TEXT NOT NULL,
      started INTEGER NOT NULL,ended INTEGER NOT NULL,bytes INTEGER NOT NULL,state TEXT NOT NULL,token TEXT,next_due INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,raw_present INTEGER NOT NULL DEFAULT 1)`,
    'CREATE INDEX IF NOT EXISTS bot_presence_clip_capture ON bot_presence_clips(companion_id,room_id,domain_id,started,ended)',
    'CREATE INDEX IF NOT EXISTS bot_presence_clip_due ON bot_presence_clips(state,next_due)',
    'CREATE INDEX IF NOT EXISTS bot_presence_clip_files ON bot_presence_clips(raw_present,state)',
    `CREATE TABLE IF NOT EXISTS bot_presence_clip_ranges(clip_id TEXT NOT NULL REFERENCES bot_presence_clips(id) ON DELETE CASCADE,
      batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,started INTEGER NOT NULL,ended INTEGER NOT NULL,
      expired INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(clip_id,batch_id))`,
    'CREATE INDEX IF NOT EXISTS bot_presence_clip_batch ON bot_presence_clip_ranges(batch_id,clip_id)',
    `CREATE TRIGGER IF NOT EXISTS bot_presence_retire_clip AFTER DELETE ON bot_presence_clip_ranges
      WHEN NOT EXISTS(SELECT 1 FROM bot_presence_clip_ranges WHERE clip_id=OLD.clip_id) BEGIN
      DELETE FROM bot_presence_clips WHERE id=OLD.clip_id AND raw_present=0; END`,
    `CREATE TABLE IF NOT EXISTS bot_presence_transcripts(id TEXT PRIMARY KEY,clip_id TEXT NOT NULL,batch_id TEXT NOT NULL,started INTEGER NOT NULL,
      ended INTEGER NOT NULL,start_seconds REAL NOT NULL,end_seconds REAL NOT NULL,content TEXT NOT NULL,
      FOREIGN KEY(clip_id,batch_id) REFERENCES bot_presence_clip_ranges(clip_id,batch_id) ON DELETE CASCADE)`,
    'CREATE INDEX IF NOT EXISTS bot_presence_transcript_batch ON bot_presence_transcripts(batch_id,clip_id,started)',
    `CREATE VIEW IF NOT EXISTS bot_presence_audio_records AS
      SELECT COALESCE(t.id,'clip-'||r.clip_id||'-'||r.batch_id) AS id,r.clip_id AS recordingId,r.batch_id,c.started AS recordedAt,
        COALESCE(t.started,r.started) AS "from",COALESCE(t.ended,r.ended) AS "to",t.start_seconds AS startSeconds,t.end_seconds AS endSeconds,t.content AS text,
        CASE WHEN r.expired=1 THEN 'expired' WHEN c.state IN ('writing','pending','running') THEN 'pending' ELSE c.state END AS status
      FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
      LEFT JOIN bot_presence_transcripts t ON t.batch_id=r.batch_id AND t.clip_id=r.clip_id`,
  ])
    sql.prepare(statement).run();
  if (!sql.prepare("SELECT 1 FROM pragma_table_info('bot_presence_clips') WHERE name='raw_until'").get()) {
    sql.prepare('ALTER TABLE bot_presence_clips ADD COLUMN raw_until INTEGER').run();
    sql.prepare('ALTER TABLE bot_presence_clips ADD COLUMN replay_domain TEXT').run();
  }
  sql.prepare("CREATE INDEX IF NOT EXISTS bot_presence_replay_expiry ON bot_presence_clips(raw_until) WHERE raw_present=1 AND state NOT IN ('writing','pending','running')").run();
  // A whole WebM cannot redact a forgotten utterance or frame. Revoke replay even if
  // its individual index row is later removed. Unrelated private domains retain access.
  sql.prepare(`CREATE TRIGGER IF NOT EXISTS bot_presence_withdraw_replay AFTER INSERT ON bot_withdrawn_sources BEGIN
    UPDATE bot_presence_clips SET raw_until=0 WHERE replay_domain=NEW.domain_key AND raw_present=1 AND id IN (
      SELECT NEW.source_id UNION ALL SELECT clip_id FROM bot_presence_clip_ranges WHERE batch_id=NEW.source_id
      UNION ALL SELECT clip_id FROM bot_presence_transcripts WHERE id=NEW.source_id
      UNION ALL SELECT clip_id FROM bot_presence_evidence WHERE id=NEW.source_id);
    END`).run();
  if (installed) return;
  // Early journals could contain whole videos as ordinary visual evidence.
  // Preserve each file and its assigned batch, but leave indexed or staged diaries alone.
  sql.prepare(`INSERT INTO bot_presence_clips(id,companion_id,room_id,domain_id,started,ended,bytes,state,next_due)
    SELECT e.id,d.companion_id,d.conversation_id,d.domain_id,e.started,e.ended,e.bytes,
      CASE e.state WHEN 'writing' THEN 'writing' ELSE 'pending' END,COALESCE(e.write_until,0)
    FROM bot_presence_evidence e JOIN bot_presence_batches b ON b.id=e.batch_id JOIN bot_presence_days d ON d.id=b.day_id
    WHERE e.kind='video' AND b.draft IS NULL AND b.state IN ('open','pending','running')`).run();
  sql.prepare(`INSERT INTO bot_presence_clip_ranges(clip_id,batch_id,started,ended) SELECT e.id,e.batch_id,e.started,e.ended
    FROM bot_presence_clips c JOIN bot_presence_evidence e ON e.id=c.id`).run();
  sql.prepare(`UPDATE bot_presence_batches SET state='pending',token=NULL,native_attempt=native_attempt+1
    WHERE attempted_at IS NOT NULL AND id IN (SELECT batch_id FROM bot_presence_clip_ranges)`).run();
  sql.prepare('DELETE FROM bot_presence_evidence WHERE id IN (SELECT id FROM bot_presence_clips)').run();
}

export const visibleAudio = 'NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id IN (a.id,a.recordingId,a.batch_id))';

export class PresenceRecordings {
  private readonly writes = new Map<string, Promise<void>>();
  constructor(
    private readonly store: BotStore,
    private readonly directory: string,
    private readonly file: (owner: string, id: string) => string,
    private readonly openBatch: (sql: BotTaskSql, scope: PresenceLearningScope, from: number, to: number) => string,
    private readonly saveSheet: (claim: PresenceClipClaim, range: ClipRange, bytes: Uint8Array) => Promise<void>
  ) {}

  async enqueue(scope: PresenceLearningScope, bytes: Uint8Array, from: number, to: number) {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length <= 32 ||
      bytes.length > BOT_PRESENCE_MAX_CLIP_BYTES ||
      !Number.isSafeInteger(from) ||
      from < 0 ||
      !Number.isSafeInteger(to) ||
      to <= from ||
      to - from > (BOT_PRESENCE_CLIP_SECONDS + 3) * 1000
    )
      throw Error('无效的陪伴短片。');
    const id = randomUUID();
    const selected = this.store.taskTransaction((sql) => {
      const existing = sql
        .prepare('SELECT id FROM bot_presence_clips WHERE companion_id=? AND room_id=? AND domain_id=? AND started=? AND ended=?')
        .get(scope.companionId, scope.conversationId, scope.securityDomainId, from, to) as { id: string } | undefined;
      if (existing) return existing.id;
      sql
        .prepare(
          `INSERT INTO bot_presence_clips(id,companion_id,room_id,domain_id,started,ended,bytes,state,next_due)
        VALUES(?,?,?,?,?,?,?,'writing',?)`
        )
        .run(id, scope.companionId, scope.conversationId, scope.securityDomainId, from, to, bytes.length, Date.now() + lease);
      const start = new Date(from),
        midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
      // Timestamps describe a half-open recorded interval; an end exactly at midnight carries no next-day audio.
      const periods =
        to > midnight
          ? [
              [from, midnight - 1],
              [midnight, to],
            ]
          : [[from, Math.min(to, midnight - 1)]];
      for (const [a, b] of periods) {
        const batch = this.openBatch(sql, scope, a!, b!);
        sql.prepare('INSERT INTO bot_presence_clip_ranges(clip_id,batch_id,started,ended) VALUES(?,?,?,?)').run(id, batch, a!, b!);
      }
      return id;
    });
    if (selected !== id) return this.writes.get(selected);
    const operation = this.persist(scope.companionId, id, bytes);
    this.writes.set(id, operation);
    try {
      await operation;
    } finally {
      this.writes.delete(id);
    }
  }

  private async persist(owner: string, id: string, bytes: Uint8Array) {
    const file = this.file(owner, id);
    await ensureManagedDirectory(this.directory, path.dirname(file));
    await writeFile(file + '.part', bytes, { flag: 'wx', flush: true });
    await rename(file + '.part', file);
    const saved = this.store.taskTransaction(
      (sql) => sql.prepare("UPDATE bot_presence_clips SET state='pending',next_due=0 WHERE id=? AND state='writing'").run(id).changes
    );
    if (!saved) await removeManagedFile(this.directory, file);
  }

  claim(now = Date.now()): PresenceClipClaim | undefined {
    return this.store.taskTransaction((sql) => {
      const row = sql
        .prepare(
          `SELECT * FROM bot_presence_clips WHERE state IN ('pending','running') AND next_due<=?
        ORDER BY started,id LIMIT 1`
        )
        .get(now) as
        | {
            id: string;
            companion_id: string;
            room_id: string;
            domain_id: string;
            started: number;
            ended: number;
            attempts: number;
          }
        | undefined;
      if (!row) return;
      const token = randomUUID();
      sql
        .prepare("UPDATE bot_presence_clips SET state='running',token=?,next_due=?,attempts=attempts+1 WHERE id=?")
        .run(token, now + lease, row.id);
      return {
        id: row.id,
        token,
        scope: { companionId: row.companion_id, conversationId: row.room_id, securityDomainId: row.domain_id },
        day: dayString(new Date(row.started)),
        path: this.file(row.companion_id, row.id),
        from: row.started,
        to: row.ended,
        attempt: row.attempts + 1,
      };
    });
  }

  renew(claim: PresenceClipClaim, now = Date.now()) {
    return !!this.store.taskTransaction(
      (sql) =>
        sql
          .prepare("UPDATE bot_presence_clips SET next_due=? WHERE id=? AND token=? AND state='running'")
          .run(now + lease, claim.id, claim.token).changes
    );
  }

  retry(claim: PresenceClipClaim, now = Date.now()) {
    return !!this.store.taskTransaction(
      (sql) =>
        sql
          .prepare(
            `UPDATE bot_presence_clips SET state='pending',token=NULL,
      next_due=?+MIN(60,(1<<MIN(attempts-1,6)))*? WHERE id=? AND token=? AND state='running'`
          )
          .run(now, minute, claim.id, claim.token).changes
    );
  }

  async finish(claim: PresenceClipClaim, result: PresenceClipResult, sheet?: Uint8Array) {
    const ranges = this.store.taskTransaction((sql) =>
      sql
        .prepare(
          `SELECT r.batch_id,r.started,r.ended FROM bot_presence_clip_ranges r
      JOIN bot_presence_clips c ON c.id=r.clip_id WHERE c.id=? AND c.token=? AND c.state='running'
      AND c.companion_id=? AND c.room_id=? AND c.domain_id=? AND c.started=? AND c.ended=? ORDER BY r.started`
        )
        .all(
          claim.id,
          claim.token,
          claim.scope.companionId,
          claim.scope.conversationId,
          claim.scope.securityDomainId,
          claim.from,
          claim.to
        )
    ) as ClipRange[];
    if (!ranges.length) throw Error('陪伴短片处理已失效。');
    const spans = result.segments ?? [];
    if (
      !['ready', 'silent', 'no-audio', 'unavailable', 'failed'].includes(result.status) ||
      (result.status === 'ready') !== spans.length > 0
    )
      throw Error('无效的陪伴短片处理结果。');
    // Some ASR engines report the end of the last padded analysis window. Map it back to the recorded interval.
    const duration = (claim.to - claim.from) / 1000;
    const segments = spans.flatMap((span) => {
      if (
        !Number.isFinite(span.startSeconds) ||
        !Number.isFinite(span.endSeconds) ||
        span.endSeconds < span.startSeconds ||
        !span.text.trim()
      )
        throw Error('无效的陪伴音稿片段。');
      const startSeconds = Math.min(duration, Math.max(0, span.startSeconds));
      const endSeconds = Math.min(duration, Math.max(startSeconds, span.endSeconds));
      const from = Math.min(claim.to - 1, claim.from + Math.round(startSeconds * 1000));
      const range = ranges.find((r) => r.started <= from && r.ended >= from);
      if (!range) return [];
      return {
        batch: range.batch_id,
        from,
        to: Math.min(range.ended, claim.from + Math.round(endSeconds * 1000)),
        startSeconds,
        endSeconds,
        text: span.text.trim(),
      };
    });
    // A contact sheet covering both dates cannot be safely attributed to either day's material.
    const entire = ranges.length === 1 && ranges[0]!.started === claim.from && ranges[0]!.ended >= claim.to - 1;
    if (sheet?.length && entire) await this.saveSheet(claim, ranges[0]!, sheet);
    const retain = this.store.taskTransaction((sql) => {
      const sourceIds = [claim.id, ...ranges.map(range => range.batch_id)];
      if (sheet?.length && entire) {
        const frames = sql.prepare('SELECT id FROM bot_presence_evidence WHERE batch_id=? AND clip_id=?')
          .all(ranges[0]!.batch_id,claim.id) as {id:string}[];
        sourceIds.push(...frames.map(frame=>frame.id));
      }
      const withdrawn = this.store.withdrawnIn(claim.scope.companionId, claim.scope.securityDomainId, sourceIds);
      const keep = entire && result.status !== 'failed' && !withdrawn.size;
      const until = keep ? Date.now() + BOT_PRESENCE_REPLAY_MS : 0;
      const domain = createHash('sha256').update(JSON.stringify([claim.scope.companionId, claim.scope.securityDomainId])).digest('hex');
      if (
        !sql
          .prepare("UPDATE bot_presence_clips SET state=?,token=NULL,next_due=0,raw_until=?,replay_domain=? WHERE id=? AND token=? AND state='running'")
          .run(result.status, until, domain, claim.id, claim.token).changes
      )
        throw Error('陪伴短片处理已失效。');
      for (const segment of segments)
        sql
          .prepare(
            `INSERT INTO bot_presence_transcripts(id,clip_id,batch_id,started,ended,start_seconds,end_seconds,content)
        VALUES(?,?,?,?,?,?,?,?)`
          )
          .run(
            randomUUID(),
            claim.id,
            segment.batch,
            segment.from,
            segment.to,
            segment.startSeconds,
            segment.endSeconds,
            segment.text
          );
      return keep;
    });
    if (!retain) await this.releaseRaw(claim.scope.companionId, claim.id);
  }

  private async releaseRaw(owner: string, id: string) {
    const file = this.file(owner, id);
    try {
      await removeManagedFile(this.directory, file + '.part');
      await removeManagedFile(this.directory, file);
      this.store.taskTransaction((sql) => sql.prepare('UPDATE bot_presence_clips SET raw_present=0 WHERE id=?').run(id));
    } catch (error) {
      ignoreBusy(error);
      this.store.taskTransaction(sql=>sql.prepare("UPDATE bot_presence_clips SET next_due=? WHERE id=? AND state NOT IN ('writing','pending','running')")
        .run(Date.now()+minute,id));
    }
  }

  transcripts(scope: PresenceLearningScope, day: string, offset = 0, limit = 30) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error('音稿分页无效。');
    const domain = createHash('sha256')
      .update(JSON.stringify([scope.companionId, scope.securityDomainId]))
      .digest('hex');
    const rows = this.store.taskTransaction((sql) =>
      sql
        .prepare(
          `${memoryBlockedCte} SELECT a.id,a.recordingId,a.recordedAt,a."from",a."to",
      a.startSeconds,a.endSeconds,COALESCE(edit.correction,a.text) AS text,a.status,edit.correction IS NOT NULL AS corrected,
      (COALESCE(edit.excluded,0) OR COALESCE(parent_edit.excluded,0)) AS excluded FROM bot_presence_days d JOIN bot_presence_batches b ON b.day_id=d.id
      JOIN bot_presence_audio_records a ON a.batch_id=b.id ${observationEditJoins('a.batch_id',"'audio'",'a.id','a.recordingId')}
      WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day=?
      AND b.state<>'superseded' AND (b.state<>'discarded' OR a.status IN ('silent','no-audio','unavailable','failed','expired'))
      AND ${visibleAudio} ORDER BY a."from",a.recordingId,a.id LIMIT ? OFFSET ?`
        )
        .all(domain, scope.companionId, scope.companionId, scope.conversationId, scope.securityDomainId, day, limit + 1, offset)
    ) as (Omit<PresenceTranscript,'corrected'|'excluded'> & { corrected:number; excluded:number })[];
    return { items: rows.slice(0, limit).map(({corrected,excluded,...row})=>({
      ...row,...(corrected ? {corrected:true}:{}),...(excluded ? {excluded:true}:{})
    })), nextOffset: rows.length > limit ? offset + limit : undefined };
  }

  async clean(now: number) {
    const files = this.store.taskTransaction((sql) =>
      sql
        .prepare(
          `SELECT id,companion_id,bytes,state FROM bot_presence_clips WHERE
      (state='writing' AND next_due<=?) OR (raw_present=1 AND state NOT IN ('writing','pending','running') AND (raw_until IS NULL OR raw_until<=?) AND next_due<=?) ORDER BY started LIMIT 64`
        )
        .all(now,now,now)
    ) as { id: string; companion_id: string; bytes: number; state: string }[];
    for (const row of files) {
      if (this.writes.has(row.id)) continue;
      if (row.state !== 'writing') {
        await this.releaseRaw(row.companion_id, row.id);
        continue;
      }
      const file = this.file(row.companion_id, row.id);
      try {
        let complete = await managedChild(this.directory, file, 'file') && (await fileSize(file)) === row.bytes;
        if (!complete && await managedChild(this.directory, file + '.part', 'file') && (await fileSize(file + '.part')) === row.bytes) {
          await rename(file + '.part', file);
          complete = true;
        }
        this.store.taskTransaction((sql) =>
          sql
            .prepare("UPDATE bot_presence_clips SET state=?,next_due=0 WHERE id=? AND state='writing'")
            .run(complete ? 'pending' : 'failed', row.id)
        );
        if (!complete) await this.releaseRaw(row.companion_id, row.id);
      } catch (error) {
        ignoreBusy(error);
      }
    }
    this.store.taskTransaction((sql) => {
      const due = sql
        .prepare(
          `SELECT r.clip_id,r.batch_id FROM bot_presence_clip_ranges r JOIN bot_presence_batches b ON b.id=r.batch_id
        JOIN bot_presence_clips c ON c.id=r.clip_id WHERE r.expired=0 AND c.state='ready' AND (b.state='discarded' OR b.staged_at<=? OR b.finished_at<=?)
        LIMIT 128`
        )
        .all(now - transcriptRetention, now - transcriptRetention) as { clip_id: string; batch_id: string }[];
      for (const r of due) {
        sql.prepare('DELETE FROM bot_presence_transcripts WHERE clip_id=? AND batch_id=?').run(r.clip_id, r.batch_id);
        sql.prepare('UPDATE bot_presence_clip_ranges SET expired=1 WHERE clip_id=? AND batch_id=?').run(r.clip_id, r.batch_id);
      }
    });
    return files.length === 64;
  }
}
