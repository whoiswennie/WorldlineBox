import { createHash, randomUUID } from 'node:crypto';
import { rename, stat, writeFile } from 'node:fs/promises';
import { ensureManagedDirectory, managedChild, removeManagedChild, removeManagedFile } from './development-cleanup';
import path from 'node:path';
import { memoryBlockedCte, type BotStore, type BotTaskSql } from './store';
import { installPresenceRecordings, PresenceRecordings, visibleAudio, type PresenceClipClaim, type PresenceClipResult, type PresenceTranscript } from './presence-recordings';
import { PresenceObservationReader, type ObservationOptions } from './presence-observation-reader';
import { calendarRange, experienceDays, recentExperienceWindow, type ExperienceCalendarWindow } from './experience-timeline';
import { installObservationEdits, observationEditJoins, observationIncluded, PresenceObservationEdits, presenceEditGc } from './presence-observation-edits';
import type { BotPresenceObservationEditInput } from '../../shared/companion-bot';
import { COMPANION_IDLE_MAINTENANCE } from '../../shared/companion-bot-maintenance';
import { companionForegroundPrefix, companionQuietUntil } from './memory-maintenance-store';
import { writePresenceStill } from './presence-preprocessing';
import { diaryBody } from './presence-diary-text';
export type { PresenceClipClaim, PresenceClipResult } from './presence-recordings';

export interface PresenceLearningScope { companionId: string; conversationId: string; securityDomainId: string }
type Kind = 'screen' | 'video';
type StillRole = 'motion' | 'baseline';
export interface PresenceLearningClaim {
  id: string; token: string; scope: PresenceLearningScope; day: string; kind: 'batch' | 'day';
  from: number; to: number;
  summaries: string[]; sourceIds: string[]; draft?: string; attempt: number; growthPath?: string;
}
interface OwnerRow { companion_id: string; conversation_id: string; domain_id: string }
interface Batch extends OwnerRow {
  id: string; day_id: string; kind: 'batch' | 'day'; started: number; ended: number; draft: string | null;
  source_ids: string; growth_path: string | null; native_attempt: number; day: string;
}
interface FileRow { id: string; batch_id: string; companion_id: string; kind: Kind; started: number; ended: number; bytes: number; slot: number; state: string }
export interface PresenceRecord {
  id: string; role: 'screen' | 'motion' | 'video' | 'message' | 'audio'; from: number; to: number; observations: number;
  sender?: string;
  annotation?: string | null; recordingAnnotation?: string | null; corrected?: number; annotated?: boolean;
  recordingId?: string; recordedAt?: number; startSeconds?: number | null; endSeconds?: number | null; status?: PresenceTranscript['status'];
}

const minute = 60_000, hour = 60 * minute, lease = 3 * minute;
const quietOwner = `NOT EXISTS(SELECT 1 FROM bot_metadata f WHERE f.key=?||d.companion_id AND CAST(f.value AS INTEGER)>?)`;
const availableRoom = 'd.conversation_id NOT IN (SELECT value FROM json_each(?))';
type IsBusy = (scope: PresenceLearningScope) => boolean;
// Skip all the other work of a busy room without leasing or altering its sources.
function firstAvailable<T extends OwnerRow>(select: (waiting: string) => T | undefined, busy?: IsBusy): T | undefined {
  const waiting: string[] = [];
  for (;;) {
    const row = select(JSON.stringify(waiting));
    if (!row || !busy?.({companionId:row.companion_id, conversationId:row.conversation_id, securityDomainId:row.domain_id})) return row;
    waiting.push(row.conversation_id);
  }
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const dateOf = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
const dayKey = (scope: PresenceLearningScope, day: string) => digest(JSON.stringify([scope.companionId, scope.conversationId, scope.securityDomainId, day]));
const joinedBatches = 'FROM bot_presence_batches b JOIN bot_presence_days d ON d.id=b.day_id';
const joinedFiles = 'FROM bot_presence_evidence e JOIN bot_presence_batches b ON b.id=e.batch_id JOIN bot_presence_days d ON d.id=b.day_id';
const unfinished = "('open','pending','running')";
const dispatchEligible = `((b.dispatched_at IS NOT NULL AND b.dispatch_attempt=b.native_attempt) OR NOT EXISTS(
  SELECT 1 FROM bot_presence_batches prior JOIN bot_presence_days owner ON owner.id=prior.day_id
  WHERE owner.companion_id=d.companion_id AND prior.id<>b.id AND prior.kind=b.kind AND prior.dispatched_at>?))`;


export function hasPresenceLearningWork(sql: { prepare(query: string): { get(...args: string[]): unknown } }, now = Date.now()) {
  if (!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_presence_days'").get()) return false;
  return !!(sql.prepare('SELECT 1 FROM bot_presence_days WHERE dirty=1 LIMIT 1').get()
    || sql.prepare(`SELECT 1 FROM bot_presence_batches WHERE state IN ${unfinished} LIMIT 1`).get()
    || sql.prepare("SELECT 1 FROM bot_presence_evidence WHERE state<>'expired' LIMIT 1").get()
    || sql.prepare('SELECT 1 FROM bot_presence_days WHERE dirty=0 AND day<? LIMIT 1').get(dateOf(new Date(now-30*24*hour)))
    || (sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(presenceEditGc) &&
      sql.prepare(`SELECT 1 FROM ${presenceEditGc} LIMIT 1`).get())
    || (sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_presence_clips'").get() &&
      (sql.prepare('SELECT 1 FROM bot_presence_clips WHERE raw_present=1 LIMIT 1').get() ||
       sql.prepare('SELECT 1 FROM bot_presence_transcripts LIMIT 1').get())));
}

/** All media I/O is asynchronous. SQLite holds the work manifest, transcript segments and staged drafts. */
export class PresenceLearningStore {
  private readonly writing = new Set<string>();
  private readonly active = new Set<Promise<unknown>>();
  private cleaning?: Promise<boolean>;
  private readonly recordings: PresenceRecordings;
  private readonly reader: PresenceObservationReader;
  private readonly edits: PresenceObservationEdits;

  constructor(private readonly store: BotStore, private readonly directory: string) {
    store.taskTransaction(sql => {
      for (const query of [
        `CREATE TABLE IF NOT EXISTS bot_presence_days(id TEXT PRIMARY KEY,companion_id TEXT NOT NULL,conversation_id TEXT NOT NULL,
          domain_id TEXT NOT NULL,day TEXT NOT NULL,dirty INTEGER NOT NULL DEFAULT 1)`,
        'CREATE INDEX IF NOT EXISTS bot_presence_day_owner ON bot_presence_days(companion_id,day)',
        `CREATE TABLE IF NOT EXISTS bot_presence_batches(id TEXT PRIMARY KEY,day_id TEXT NOT NULL REFERENCES bot_presence_days(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,state TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER NOT NULL,next_due INTEGER NOT NULL,source_ids TEXT NOT NULL DEFAULT '[]',
          draft TEXT,staged_at INTEGER,token TEXT,attempts INTEGER NOT NULL DEFAULT 0,native_attempt INTEGER NOT NULL DEFAULT 0,attempted_at INTEGER,finished_at INTEGER)`,
        'CREATE INDEX IF NOT EXISTS bot_presence_batch_selection ON bot_presence_batches(day_id,kind,state,started)',
        'CREATE INDEX IF NOT EXISTS bot_presence_batch_due ON bot_presence_batches(state,next_due)',
        `CREATE TABLE IF NOT EXISTS bot_presence_evidence(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER NOT NULL,slot INTEGER NOT NULL,bytes INTEGER NOT NULL,state TEXT NOT NULL,
          write_until INTEGER,UNIQUE(batch_id,slot))`,
        'CREATE INDEX IF NOT EXISTS bot_presence_media_gc ON bot_presence_evidence(state,batch_id)',
        "CREATE INDEX IF NOT EXISTS bot_presence_media_active ON bot_presence_evidence(state) WHERE state<>'expired'",
        `CREATE TABLE IF NOT EXISTS bot_presence_messages(batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL UNIQUE REFERENCES bot_messages(id) ON DELETE CASCADE,observed_at INTEGER NOT NULL,PRIMARY KEY(batch_id,message_id))`,
        'CREATE INDEX IF NOT EXISTS bot_presence_observed_chat ON bot_presence_messages(batch_id,observed_at)',
        'CREATE INDEX IF NOT EXISTS bot_experience_publications ON bot_history_projection(conversation_id,timestamp,message_id)',
        'CREATE INDEX IF NOT EXISTS bot_experience_rooms ON bot_members(member_id,conversation_id)',
        "CREATE INDEX IF NOT EXISTS bot_experience_schedules ON bot_inbox(conversation_id,companion_id,source_record_id) WHERE source='schedule'",
      ]) sql.prepare(query).run();
      for (const [table, column, definition] of [
        ['bot_presence_evidence','observations','INTEGER NOT NULL DEFAULT 1'],
        ['bot_presence_evidence','baseline','INTEGER NOT NULL DEFAULT 0'],
        ['bot_presence_evidence','clip_id','TEXT'],
        ['bot_presence_batches','review_requested_at','INTEGER'],
        ['bot_presence_batches','invalid_drafts','INTEGER NOT NULL DEFAULT 0'],
        ['bot_presence_batches','growth_path','TEXT'],
        ['bot_presence_batches','growth_draft','TEXT'],
      ] as const) {
        if (!sql.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) {
          sql.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
          // Old cleanup could have stopped between marking a sample redundant and unlinking it.
          if (column === 'observations') {
            sql.prepare("UPDATE bot_presence_evidence SET state='writing',write_until=NULL WHERE state='redundant'").run();
            // Old native receipts contain the former input/prompt. Preserve batch/VCP identities
            // but start a fresh native attempt only if an unstaged dispatch already occurred.
            sql.prepare(`UPDATE bot_presence_batches SET native_attempt=native_attempt+1,token=NULL,state='pending',next_due=MIN(next_due,?)
              WHERE draft IS NULL AND state IN ${unfinished} AND attempted_at IS NOT NULL`).run(Date.now());
          }
        }
      }
      installPresenceRecordings(sql);
      installObservationEdits(sql);
      if (!sql.prepare("SELECT 1 FROM pragma_table_info('bot_presence_batches') WHERE name='dispatched_at'").get()) {
        sql.prepare('ALTER TABLE bot_presence_batches ADD COLUMN dispatched_at INTEGER').run();
        sql.prepare('ALTER TABLE bot_presence_batches ADD COLUMN dispatch_attempt INTEGER').run();
        // The old journal recorded claims, not sends. A staged draft existed by staged_at;
        // for an uncertain old native event retain the previous pacing window once.
        sql.prepare(`UPDATE bot_presence_batches SET dispatched_at=COALESCE(staged_at,attempted_at)
          WHERE attempted_at IS NOT NULL`).run();
        if (sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_presence_memory_turns'").get()) {
          // Legacy prepared contexts can already contain excerpts. Fence the old VCP/DSH request
          // without changing the observation, its existing eligibility time or a committed diary.
          sql.prepare(`UPDATE bot_presence_batches AS b SET native_attempt=native_attempt+1,token=NULL,state='pending'
            WHERE b.kind IN ('batch','day') AND b.state IN ('pending','running') AND b.draft IS NULL
            AND EXISTS(SELECT 1 FROM bot_presence_memory_turns t WHERE t.event_id='presence-diary-'||b.id||'-'||b.native_attempt
              AND t.batch_id=b.id)`).run();
        }
        sql.prepare('DROP INDEX IF EXISTS bot_presence_batch_dispatch').run();
      }
      if (sql.prepare("SELECT 1 FROM pragma_index_info('bot_presence_model_dispatch') WHERE seqno=0 AND name='dispatched_at'").get())
        sql.prepare('DROP INDEX bot_presence_model_dispatch').run();
      sql.prepare('CREATE INDEX IF NOT EXISTS bot_presence_model_dispatch ON bot_presence_batches(kind,dispatched_at) WHERE dispatched_at IS NOT NULL').run();
    });
    this.recordings = new PresenceRecordings(store,directory,(owner,id)=>this.file(owner,id,'video'),
      (sql,scope,from,to)=>this.recordingBatch(sql,scope,from,to),
      (claim,range,bytes)=>this.write(claim.scope,'screen',bytes,range.started,range.ended,'motion',{claim,batchId:range.batch_id}));
    this.reader = new PresenceObservationReader(store,(owner,id,kind)=>this.file(owner,id,kind));
    this.edits = new PresenceObservationEdits(store,directory,(owner,id,kind)=>this.file(owner,id,kind));
  }

  private openBatch(sql: BotTaskSql, scope: PresenceLearningScope, from: number, to: number) {
    const day = dateOf(new Date(to)), owner = dayKey(scope, day);
    sql.prepare('INSERT OR IGNORE INTO bot_presence_days(id,companion_id,conversation_id,domain_id,day) VALUES(?,?,?,?,?)')
      .run(owner, scope.companionId, scope.conversationId, scope.securityDomainId, day);
    const selected = sql.prepare(`SELECT p.id FROM bot_persona_settings s JOIN bot_growth_paths p ON
      p.companion_id=s.companion_id AND p.template_id=s.active_id WHERE s.companion_id=? ORDER BY p.rowid DESC LIMIT 1`)
      .get(scope.companionId) as {id:string} | undefined;
    const path = selected?.id ?? (this.store.getCompanion(scope.companionId) ? this.store.growth.ensure(scope.companionId).id : null);
    let batch = sql.prepare("SELECT id,next_due,growth_path FROM bot_presence_batches WHERE day_id=? AND state='open' AND kind='batch' ORDER BY started DESC LIMIT 1")
      .get(owner) as { id: string; next_due: number; growth_path:string | null } | undefined;
    if (batch && (to >= batch.next_due || batch.growth_path !== path)) {
      sql.prepare("UPDATE bot_presence_batches SET state='pending' WHERE id=?").run(batch.id);
      batch = undefined;
    }
    if (!batch) {
      batch = { id: randomUUID(), next_due: from + 90 * minute, growth_path:path };
      sql.prepare("INSERT INTO bot_presence_batches(id,day_id,kind,state,started,ended,next_due,growth_path) VALUES(?,?,'batch','open',?,?,?,?)")
        .run(batch.id, owner, from, to, batch.next_due,path);
      sql.prepare('UPDATE bot_presence_days SET dirty=1 WHERE id=?').run(owner);
    } else sql.prepare('UPDATE bot_presence_batches SET started=MIN(started,?),ended=MAX(ended,?) WHERE id=?').run(from, to, batch.id);
    return batch.id;
  }

  private recordingBatch(sql: BotTaskSql, scope: PresenceLearningScope, from: number, to: number) {
    // A clip may finish several seconds after its triggering window closed for new samples.
    // The first claim freezes input before any memory preparation or native dispatch.
    const owner = dayKey(scope,dateOf(new Date(to)));
    const original = sql.prepare(`SELECT id FROM bot_presence_batches WHERE day_id=? AND kind='batch' AND state IN ('open','pending')
      AND attempted_at IS NULL AND review_requested_at IS NULL AND started<=? AND next_due>? ORDER BY started DESC LIMIT 1`).get(owner,from,from) as {id:string}|undefined;
    if (!original) return this.openBatch(sql,scope,from,to);
    sql.prepare('UPDATE bot_presence_batches SET ended=MAX(ended,?) WHERE id=?').run(to,original.id);
    return original.id;
  }

  /** Admit only actual publications observed while this private companion meeting is authorized. */
  observeMessages(scope: PresenceLearningScope, onError?: (reason: unknown) => void) {
    const room = this.store.getConversation(scope.conversationId);
    if (!room || room.kind !== 'direct' || room.dissolvedAt || room.securityDomainId !== scope.securityDomainId ||
        !room.memberIds.includes('user') || !room.memberIds.includes(scope.companionId)) throw Error('陪伴观察不属于当前私聊。');
    return this.store.onPrivateConversationPublication(message => {
      if (message.conversationId !== scope.conversationId || (message.senderId !== 'user' && message.senderId !== scope.companionId)) return;
      try {
        // Called within the transaction that publishes the original message. A savepoint keeps
        // an unavailable diary from interrupting chat and avoids half-written observations.
        const at = Date.now();
        this.store.taskTransaction(sql => {
          const active = this.store.getConversation(scope.conversationId);
          if (!active || active.dissolvedAt || active.kind !== 'direct' || active.securityDomainId !== scope.securityDomainId ||
              !active.memberIds.includes('user') || !active.memberIds.includes(scope.companionId) ||
              this.store.getCompanion(scope.companionId)?.enabled === false) return;
          if (sql.prepare('SELECT 1 FROM bot_presence_messages WHERE message_id=?').get(message.id)) return;
          const batchId = this.openBatch(sql, scope, at, at);
          sql.prepare('INSERT OR IGNORE INTO bot_presence_messages(batch_id,message_id,observed_at) VALUES(?,?,?)').run(batchId, message.id, at);
        });
      } catch (error) { onError?.(error); }
    });
  }

  private file(companionId: string, id: string, kind: Kind) {
    if (!/^[a-f0-9-]{36}$/u.test(id)) throw Error('无效的陪伴素材编号。');
    return path.join(this.directory, digest(companionId), id + (kind === 'screen' ? '.jpg' : '.webm'));
  }

  add(scope: PresenceLearningScope, kind: Kind, bytes: Uint8Array, from: number, to: number, role?: StillRole) {
    if (kind === 'video') return this.enqueueClip(scope,bytes,from,to);
    return this.track(this.write(scope, kind, bytes, from, to, role));
  }

  enqueueClip(scope: PresenceLearningScope, bytes: Uint8Array, from: number, to: number) {
    return this.track(this.recordings.enqueue(scope,bytes,from,to));
  }
  claimClip(now = Date.now()) { return this.recordings.claim(now); }
  renewClip(claim: PresenceClipClaim, now = Date.now()) { return this.recordings.renew(claim,now); }
  retryClip(claim: PresenceClipClaim, now = Date.now()) { return this.recordings.retry(claim,now); }
  finishClip(claim: PresenceClipClaim,result:PresenceClipResult,sheet?:Uint8Array) {
    return this.track(this.recordings.finish(claim,result,sheet));
  }
  transcripts(scope:PresenceLearningScope,day:string,offset=0,limit=30) { return this.recordings.transcripts(scope,day,offset,limit); }
  recent(scope:PresenceLearningScope,from:number,to:number,batchId?:string) { return this.reader.recent(scope,from,to,batchId); }
  observations(scope:PresenceLearningScope,day:string,options:ObservationOptions={}) {
    return this.reader.page(scope,day,options);
  }
  observationMedia(scope:PresenceLearningScope,day:string,id:string) { return this.track(this.reader.media(scope,day,id)); }
  editObservation(scope:PresenceLearningScope,day:string,input:BotPresenceObservationEditInput) { return this.track(this.edits.edit(scope,day,input)); }

  requestReview(scope: PresenceLearningScope, day: string, batchId: string, now = Date.now()): boolean {
    return this.store.taskTransaction(sql => {
      const batch = this.reader.reviewStatus(sql, scope, day, batchId);
      if (!batch) throw Error('这段观察不在当前私聊的可用记录中。');
      if (batch.review_requested_at !== null) return false;
      if (!batch.canReview) throw Error('这段观察尚无可整理的资料，或已进入处理流程。请刷新观察记录。');
      // Registration never claims or dispatches. Reserved writes and transcripts
      // keep their batch, while new arrivals start another collection window.
      sql.prepare("UPDATE bot_presence_batches SET state='pending',next_due=MIN(next_due,?),review_requested_at=?,invalid_drafts=0,finished_at=NULL WHERE id=?")
        .run(now, now, batchId);
      sql.prepare('UPDATE bot_presence_days SET dirty=1 WHERE id=(SELECT day_id FROM bot_presence_batches WHERE id=?)').run(batchId);
      return true;
    });
  }

  private track<T>(task: Promise<T>) {
    this.active.add(task);
    return task.finally(() => this.active.delete(task));
  }

  private async write(scope: PresenceLearningScope, kind: Kind, bytes: Uint8Array, from: number, to: number, role?: StillRole,
    source?: {claim:PresenceClipClaim;batchId:string}) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to || !bytes.length) throw Error('无效的陪伴素材。');
    const date = new Date(to);
    // A representative frame belongs to the day in which it was taken.
    from = Math.max(from, new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime());
    const id = randomUUID(), file = this.file(scope.companionId, id, kind);
    const reservation = this.store.taskTransaction(sql => {
      if (source && !sql.prepare("SELECT 1 FROM bot_presence_clips WHERE id=? AND token=? AND state='running'").get(source.claim.id,source.claim.token))
        throw Error('陪伴短片处理已失效。');
      const batchId = source?.batchId ?? this.openBatch(sql, scope, from, to);
      // A still image with a nonzero interval confirms the previous view is
      // unchanged. Extend only an exact predecessor that made it to disk.
      if (kind === 'screen' && !role && from < to) {
        const extended = sql.prepare(`UPDATE bot_presence_evidence SET ended=?,observations=observations+1 WHERE id=(
          SELECT id FROM bot_presence_evidence WHERE batch_id=? AND slot>=0 AND state='ready' AND ended=? LIMIT 1)`).run(to, batchId, from);
        if (extended.changes) return;
      }
      // An unchanged checkpoint can fall into a new batch with no predecessor.
      const baseline = role === 'baseline' || (!role && from < to);
      const fresh = sql.prepare("INSERT OR IGNORE INTO bot_presence_evidence(id,batch_id,kind,started,ended,slot,bytes,state,write_until,clip_id,baseline) VALUES(?,?,?,?,?,?,?,'writing',?,?,?)")
        .run(id, batchId, kind, from, to, role === 'motion' ? -to - 1 : to, bytes.byteLength, Date.now() + lease, source?.claim.id ?? null, Number(baseline)).changes;
      if (fresh) sql.prepare(`UPDATE bot_presence_batches SET next_due=MIN(next_due,started+?) WHERE id=? AND
        (SELECT COUNT(*) FROM bot_presence_evidence WHERE batch_id=?)>=18`).run(45 * minute, batchId, batchId);
      return fresh;
    });
    if (!reservation) return;
    this.writing.add(id);
    try {
      await ensureManagedDirectory(this.directory, path.dirname(file));
      if (kind==='screen' && role !== 'motion') await writePresenceStill(this.store,id,file,bytes);
      else await writeFile(file + '.part', bytes, { flag: 'wx' });
      await rename(file + '.part', file);
      const exists = this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_evidence SET state='ready',write_until=NULL WHERE id=? AND state='writing'").run(id).changes);
      if (!exists) await removeManagedFile(this.directory, file, kind === 'screen' ? 'still' : 'file');
    } finally { this.writing.delete(id); }
  }

  private planDay(sql: BotTaskSql, today: string, now: number, busy?: IsBusy) {
    const candidate = sql.prepare(`SELECT d.id,d.companion_id,d.conversation_id,d.domain_id FROM bot_presence_days d
      WHERE d.dirty=1 AND d.day<? AND ${availableRoom} AND ${quietOwner}
      AND NOT EXISTS (SELECT 1 FROM bot_diary_days a WHERE a.companion_id=d.companion_id AND a.conversation_id=d.conversation_id
        AND a.domain=d.domain_id AND a.day=d.day AND a.job IS NULL)
      AND NOT EXISTS (SELECT 1 FROM bot_experience_events e WHERE e.companion_id=d.companion_id AND e.conversation_id=d.conversation_id
        AND e.domain=d.domain_id AND e.day=d.day)
      AND NOT EXISTS(SELECT 1 FROM bot_presence_batches b WHERE b.day_id=d.id AND b.state IN ${unfinished})
      ORDER BY d.day,d.id LIMIT 1`);
    const day = firstAvailable(waiting => candidate.get(today, waiting, companionForegroundPrefix,
      now - COMPANION_IDLE_MAINTENANCE.quietMs) as (OwnerRow & {id:string}) | undefined, busy);
    if (!day) return;
    const batches = sql.prepare("SELECT id,started,ended FROM bot_presence_batches WHERE day_id=? AND kind='batch' AND state='learned' ORDER BY started,id")
      .all(day.id) as { id: string; started: number; ended: number }[];
    const mixedReview = sql.prepare(`SELECT 1 FROM bot_diary_days a JOIN bot_presence_days d ON d.id=?
      WHERE a.companion_id=d.companion_id AND a.conversation_id=d.conversation_id AND a.domain=d.domain_id
        AND a.day=d.day AND a.job GLOB 'daily-review-*'`).get(day.id);
    if (batches.length && !mixedReview) {
      const sources = JSON.stringify(batches.map(b => b.id));
      sql.prepare("INSERT OR IGNORE INTO bot_presence_batches(id,day_id,kind,state,started,ended,next_due,source_ids) VALUES(?,?,'day','pending',?,?,?,?)")
        .run(digest(day.id + sources), day.id, batches[0]!.started, batches.at(-1)!.ended, now, sources);
    }
    sql.prepare('UPDATE bot_presence_days SET dirty=0 WHERE id=?').run(day.id);
  }

  claim(now = Date.now(), busy?: IsBusy): PresenceLearningClaim | undefined {
    const today = dateOf(new Date(now));
    return this.store.taskTransaction(sql => {
      this.planDay(sql, today, now, busy);
      const candidate = sql.prepare(`SELECT b.*,d.companion_id,d.conversation_id,d.domain_id,d.day ${joinedBatches}
        WHERE b.state IN ${unfinished} AND (b.next_due<=? OR (b.state='open' AND d.day<?))
        AND ${availableRoom}
        AND NOT EXISTS(SELECT 1 FROM bot_presence_evidence e
          ${observationEditJoins('e.batch_id',"CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END",'e.id','e.clip_id')}
          WHERE e.batch_id=b.id AND e.state='writing' AND ${observationIncluded})
        AND NOT EXISTS(SELECT 1 FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
          WHERE r.batch_id=b.id AND c.state IN ('writing','pending','running') AND NOT EXISTS(
            SELECT 1 FROM bot_presence_observation_edits x WHERE x.batch_id=r.batch_id AND x.kind='clip' AND x.source_id=c.id AND x.excluded=1))
        AND (b.draft IS NOT NULL OR (${quietOwner} AND ${dispatchEligible}))
        ORDER BY d.day,b.started,b.kind LIMIT 1`);
      // An active conversation or busy VCP domain must not consume a lease or the
      // only dispatch opportunity. Its already-written drafts also yield to live work.
      const b = firstAvailable(waiting => candidate.get(now, today, waiting, companionForegroundPrefix,
        now - COMPANION_IDLE_MAINTENANCE.quietMs, now - 45 * minute) as Batch | undefined, busy);
      if (!b) return;
      const token = randomUUID();
      sql.prepare("UPDATE bot_presence_batches SET state='running',attempted_at=?,attempts=attempts+1,token=?,next_due=? WHERE id=?")
        .run(now, token, now + lease, b.id);
      const sourceIds: string[] = b.kind === 'day' ? JSON.parse(b.source_ids) : [b.id];
      const summaries: string[] = [];
      if (b.kind === 'day') for (const id of sourceIds) {
        const row = sql.prepare("SELECT draft FROM bot_presence_batches WHERE id=? AND day_id=? AND state='learned'").get(id, b.day_id) as { draft: string } | undefined;
        if (!row) {
          sql.prepare("UPDATE bot_presence_batches SET state='superseded',draft=NULL,token=NULL,finished_at=? WHERE id=?").run(now, b.id);
          sql.prepare('UPDATE bot_presence_days SET dirty=1 WHERE id=?').run(b.day_id);
          return;
        }
        summaries.push(row.draft);
      }
      return { id: b.id, token, scope: { companionId: b.companion_id, conversationId: b.conversation_id, securityDomainId: b.domain_id },
        growthPath:b.growth_path ?? undefined, from: b.started, to: b.ended, kind: b.kind, day: b.day, summaries, sourceIds, draft: b.draft ?? undefined, attempt: b.native_attempt };
    });
  }

  /** Rows are read through the current batch lease. A resumed planner can
   * enumerate the same input, even if more messages have since been published. */
  private records<T>(claim: PresenceLearningClaim, read: (sql: BotTaskSql, query: string, args: (string | number)[]) => T): T {
    return this.store.taskTransaction(sql => {
      const owner = sql.prepare(`SELECT 1 ${joinedBatches} WHERE b.id=? AND b.token=? AND b.kind='batch' AND
        b.state='running' AND d.companion_id=? AND d.domain_id=? AND d.conversation_id=?`).get(claim.id, claim.token,
        claim.scope.companionId, claim.scope.securityDomainId, claim.scope.conversationId);
      if (!owner) throw Error('这批观察的资料已关闭。');
      // The small admission manifest is the outer loop. Starting from the conversation's
      // message index would revisit years of private history for each short window.
      const query = `${memoryBlockedCte},private_messages AS (
        SELECT m.id,m.sender_name,m.content,p.observed_at AS timestamp,p.batch_id FROM bot_presence_messages p CROSS JOIN bot_messages m ON m.id=p.message_id
        WHERE p.batch_id=? AND m.conversation_id=? AND m.kind='message' AND m.status='sent'
        AND m.sender_id IN ('user',?) AND length(trim(m.content))>0
        AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
        AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id=m.id)
      ),originals AS (
        SELECT id,CASE WHEN slot<0 THEN 'motion' ELSE kind END AS role,started AS "from",ended AS "to",observations,NULL AS sender,
          clip_id AS recordingId,NULL AS recordedAt,NULL AS startSeconds,NULL AS endSeconds,NULL AS status,NULL AS content,batch_id
        FROM bot_presence_evidence e WHERE batch_id=? AND state='ready'
          AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id IN (e.id,e.clip_id,e.batch_id))
        UNION ALL SELECT id,'message',timestamp,timestamp,1,sender_name,NULL,NULL,NULL,NULL,NULL,content,batch_id FROM private_messages
        UNION ALL SELECT a.id,'audio',a."from",a."to",1,NULL,a.recordingId,a.recordedAt,a.startSeconds,a.endSeconds,a.status,a.text,a.batch_id
          FROM bot_presence_audio_records a WHERE a.batch_id=? AND a.status<>'pending' AND ${visibleAudio}
      ),records AS (SELECT r.id,r.role,r."from",r."to",r.observations,r.sender,r.recordingId,r.recordedAt,r.startSeconds,r.endSeconds,r.status,
          COALESCE(edit.correction,r.content) AS content,edit.correction IS NOT NULL AS corrected,
          edit.annotation,parent_edit.annotation AS recordingAnnotation FROM originals r
          ${observationEditJoins('r.batch_id','r.role','r.id','r.recordingId')} WHERE ${observationIncluded})`;
      const scope = claim.scope, domain = digest(JSON.stringify([scope.companionId, scope.securityDomainId]));
      return read(sql, query, [domain, scope.companionId, claim.id, scope.conversationId, scope.companionId, claim.id, claim.id]);
    });
  }

  /** Use the same scoped, edited and withdrawal-filtered rows as the model.
   * A static desktop or an unsolicited companion utterance alone isn't a new experience. */
  hasExperience(claim: PresenceLearningClaim) {
    return this.records(claim, (sql, query, args) => !!sql.prepare(`${query}
      SELECT 1 FROM records r WHERE r.annotation IS NOT NULL OR r.recordingAnnotation IS NOT NULL OR r.corrected
        OR (r.role='message' AND EXISTS(SELECT 1 FROM bot_messages m WHERE m.id=r.id AND m.sender_id='user'))
        OR (r.role='audio' AND r.status='ready' AND length(trim(r.content))>0)
        OR (r.role IN ('screen','motion') AND EXISTS(SELECT 1 FROM bot_presence_evidence e WHERE e.id=r.id AND e.baseline=0))
        OR EXISTS(SELECT 1 FROM bot_presence_batches b WHERE b.id=? AND b.review_requested_at IS NOT NULL)
      LIMIT 1`).get(...args, claim.id));
  }

  repeatsDiary(claim: PresenceLearningClaim, text: string) {
    const body = diaryBody(text);
    const entries = this.store.taskTransaction(sql => sql.prepare(`SELECT p.draft FROM bot_presence_batches p
      JOIN bot_presence_batches b ON p.day_id=b.day_id AND p.growth_path IS b.growth_path
      WHERE b.id=? AND b.token=? AND b.state='running' AND p.id<>b.id AND p.kind='batch'
      AND p.draft IS NOT NULL AND p.state IN ('learned','running','pending')`).all(claim.id, claim.token)) as {draft:string}[];
    return entries.some(entry => diaryBody(entry.draft) === body);
  }

  timeline(claim: PresenceLearningClaim) {
    if (claim.kind === 'day') return { mediaCount: 0, messageCount: 0, audioCount: 0, speechCount: 0, annotationCount:0, segments: [] };
    const segments = this.records(claim, (sql, query, args) => sql.prepare(`${query}
      SELECT MIN("from") AS "from",MAX("to") AS "to",COUNT(*) FILTER(WHERE role IN('screen','video')) AS screens,
      COUNT(*) FILTER(WHERE role='motion') AS motion,COUNT(*) FILTER(WHERE role='message') AS messages,
      COUNT(*) FILTER(WHERE role='audio') AS audio,COUNT(*) FILTER(WHERE role='audio' AND status='ready' AND content IS NOT NULL) AS speech,
      COUNT(*) FILTER(WHERE annotation IS NOT NULL OR recordingAnnotation IS NOT NULL) AS annotations,
      COALESCE(SUM(observations) FILTER(WHERE role IN('screen','motion','video')),0) AS observations FROM records
      GROUP BY CAST(("from"-?)/? AS INTEGER) ORDER BY "from"`).all(...args, claim.from, 5 * minute) as
      { from: number; to: number; screens: number; motion: number; messages: number; audio: number; speech: number; observations: number; annotations:number }[]);
    return { segments, mediaCount: segments.reduce((sum, s) => sum + s.screens + s.motion, 0), messageCount: segments.reduce((sum, s) => sum + s.messages, 0),
      audioCount:segments.reduce((sum,s)=>sum+s.audio,0), speechCount:segments.reduce((sum,s)=>sum+s.speech,0),
      annotationCount:segments.reduce((sum,s)=>sum+s.annotations,0) };
  }

  evidencePage(claim: PresenceLearningClaim, options: { from?: number; to?: number; offset?: number; limit?: number; role?: PresenceRecord['role']; speechOnly?: boolean; userEditedOnly?: boolean } = {}) {
    const offset = options.offset ?? 0, limit = options.limit ?? 16;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 64 ||
        (options.from ?? claim.from) > (options.to ?? claim.to)) throw Error('素材分页或时间范围无效。');
    const rows = this.records(claim, (sql, query, args) => sql.prepare(`${query} SELECT id,role,"from","to",observations,sender,
      recordingId,recordedAt,startSeconds,endSeconds,status,(annotation IS NOT NULL OR recordingAnnotation IS NOT NULL) AS hasAnnotation
      FROM records WHERE "to">=? AND "from"<=?
      ${options.speechOnly ? "AND role='audio' AND status='ready' AND content IS NOT NULL" : ''}
      ${options.userEditedOnly ? 'AND (corrected OR annotation IS NOT NULL OR recordingAnnotation IS NOT NULL)' : ''}
      AND (? IS NULL OR role=?) ORDER BY "from",id LIMIT ? OFFSET ?`).all(...args, options.from ?? claim.from, options.to ?? claim.to,
      options.role ?? null, options.role ?? null, limit + 1, offset)) as (PresenceRecord & {hasAnnotation:number})[];
    return { items: rows.slice(0, limit).map(({hasAnnotation,...row})=>hasAnnotation ? {...row,annotated:true} : row),
      nextOffset: rows.length > limit ? offset + limit : undefined };
  }

  resolveEvidence(claim: PresenceLearningClaim, id: string) {
    const record = this.records(claim, (sql, query, args) => sql.prepare(`${query} SELECT * FROM records WHERE id=?`).get(...args, id)) as
      (PresenceRecord & { content: string | null }) | undefined;
    if (!record) return;
    return { ...record, path: record.role === 'message' || record.role === 'audio' ? undefined : this.file(claim.scope.companionId, id, record.role === 'video' ? 'video' : 'screen') };
  }

  renew(claim: PresenceLearningClaim, now = Date.now()) {
    return !!this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_batches SET next_due=? WHERE id=? AND token=? AND state='running'")
      .run(now + lease, claim.id, claim.token).changes);
  }

  /** Native /turn boundary, after attaching to the host. Simultaneous claims must recheck
   * pacing here. A replay of the same event never pushes another batch's due time back. */
  markDispatch(claim: PresenceLearningClaim, now = Date.now()) {
    return this.store.taskTransaction(sql => now >= companionQuietUntil(this.store, claim.scope.companionId) && !!sql.prepare(`UPDATE bot_presence_batches SET
      dispatched_at=CASE WHEN dispatch_attempt=native_attempt THEN dispatched_at ELSE ? END,dispatch_attempt=native_attempt
      WHERE id=(SELECT b.id ${joinedBatches} WHERE b.id=? AND b.token=? AND b.state='running' AND b.next_due>?
        AND b.draft IS NULL AND (${dispatchEligible}))`).run(now,claim.id,claim.token,now,now-45*minute).changes);
  }

  /** Foreground ownership and a receipt that still says pending are not failed runs. */
  defer(claim: PresenceLearningClaim, now = Date.now(), delay = minute) {
    this.store.taskTransaction(sql => sql.prepare(`UPDATE bot_presence_batches SET state='pending',token=NULL,
      attempts=MAX(0,attempts-1),next_due=? WHERE id=? AND token=? AND state='running'`).run(now+delay,claim.id,claim.token));
  }

  stage(claim: PresenceLearningClaim, text: string, now = Date.now()) {
    if (!text.trim()) throw Error('陪伴整理结果为空。');
    this.store.taskTransaction(sql => {
      const stored = sql.prepare("UPDATE bot_presence_batches SET draft=?,staged_at=COALESCE(staged_at,?) WHERE id=? AND token=? AND state='running' AND (draft IS NULL OR draft=?)")
        .run(text, now, claim.id, claim.token, text).changes;
      if (!stored) throw Error('陪伴批次已失效。');
    });
  }

  complete(claim: PresenceLearningClaim, now = Date.now(), derived: string[] = []) {
    this.store.taskTransaction(sql => {
      const saved = sql.prepare("UPDATE bot_presence_batches SET state='learned',token=NULL,finished_at=? WHERE id=? AND token=? AND state='running' AND draft IS NOT NULL")
        .run(now, claim.id, claim.token).changes;
      if (!saved) throw Error('陪伴批次尚未完成整理或已失效。');
      if (claim.kind === 'batch' && claim.growthPath)
        this.store.reflections.diary(claim.scope.companionId, claim.growthPath, claim.scope.conversationId, claim.id, now, derived);
    });
  }

  discard(claim: PresenceLearningClaim, now = Date.now()) {
    this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_batches SET state='discarded',draft=NULL,growth_draft=NULL,token=NULL,finished_at=? WHERE id=? AND token=?")
      .run(now, claim.id, claim.token));
  }

  finishWithoutDiary(claim: PresenceLearningClaim, now = Date.now()) {
    const updated = this.store.taskTransaction(sql => sql.prepare(`UPDATE bot_presence_batches SET state='reviewed',token=NULL,finished_at=?
      WHERE id=? AND token=? AND state='running' AND draft IS NULL`).run(now, claim.id, claim.token));
    if (!updated.changes) throw Error('这个时段的审阅任务已经失效。');
  }

  excludeDaySources(claim: PresenceLearningClaim, withdrawn: ReadonlySet<string>, now = Date.now()) {
    this.store.taskTransaction(sql => {
      const day = sql.prepare("SELECT day_id FROM bot_presence_batches WHERE id=? AND kind='day' AND state='running' AND token=?")
        .get(claim.id, claim.token) as { day_id: string } | undefined;
      if (!day) return;
      const remove = sql.prepare("UPDATE bot_presence_batches SET state='discarded',draft=NULL,finished_at=? WHERE day_id=? AND id=? AND kind='batch' AND state='learned'");
      for (const id of claim.sourceIds) if (withdrawn.has(id)) remove.run(now, day.day_id, id);
      // A changed source set gets its own deterministic native event and VCP receipt.
      sql.prepare("UPDATE bot_presence_batches SET state='superseded',draft=NULL,token=NULL,finished_at=? WHERE id=?").run(now, claim.id);
      sql.prepare('UPDATE bot_presence_days SET dirty=1 WHERE id=?').run(day.day_id);
    });
  }

  /** Only count completed but unusable drafts. Pauses, provider outages and
   * pending VCP receipts do not spend the single automatic rewrite. */
  invalidDraft(claim: PresenceLearningClaim, now = Date.now()) {
    this.store.taskTransaction(sql => {
      const row = sql.prepare(`UPDATE bot_presence_batches SET invalid_drafts=invalid_drafts+1
        WHERE id=? AND token=? AND state='running' AND draft IS NULL RETURNING invalid_drafts`)
        .get(claim.id, claim.token) as { invalid_drafts: number } | undefined;
      if (!row) return;
      if (row.invalid_drafts < 2) return this.retry(claim, now, true);
      sql.prepare(`UPDATE bot_presence_batches SET state='invalid',token=NULL,native_attempt=native_attempt+1,
        finished_at=?,review_requested_at=NULL WHERE id=? AND token=?`).run(now, claim.id, claim.token);
    });
  }

  retry(claim: PresenceLearningClaim, now = Date.now(), restartNative = false) {
    this.store.taskTransaction(sql => sql.prepare(`UPDATE bot_presence_batches SET state='pending',token=NULL,native_attempt=native_attempt+?,
      next_due=?+MIN(60,5*(1<<MIN(attempts-1,4)))*? WHERE id=? AND token=? AND state='running'`)
      .run(Number(restartNative), now, minute, claim.id, claim.token));
  }

  /** Across all recorded days, including work left unfinished on shutdown.
   * Clip transcription and a foreground turn may move these lower bounds. */
  forecast(scope: PresenceLearningScope, now=Date.now()) {
    const quiet=companionQuietUntil(this.store,scope.companionId);
    const today=dateOf(new Date(now));
    const rows=this.store.taskTransaction(sql=>sql.prepare(`WITH recent AS (
      SELECT b.kind,MAX(b.dispatched_at) AS sent ${joinedBatches}
      WHERE d.companion_id=? AND b.dispatched_at>? GROUP BY b.kind)
      SELECT b.kind,MIN(d.day) AS day,COUNT(*) FILTER(WHERE b.state<>'invalid') AS pending,
        COUNT(*) FILTER(WHERE b.state='invalid') AS invalid,
        MAX(b.state='running' AND b.next_due>?) AS active,
        MAX(b.state='running' AND b.draft IS NOT NULL AND b.next_due>?) AS indexing,
        MIN(CASE WHEN b.state='invalid' THEN NULL WHEN b.draft IS NOT NULL THEN b.next_due
          ELSE MAX(?,CASE WHEN b.state='open' AND d.day<? THEN ? ELSE b.next_due END,
            CASE WHEN b.dispatched_at IS NOT NULL AND b.dispatch_attempt=b.native_attempt THEN 0
              ELSE COALESCE(recent.sent+?,0) END) END) AS due
        ${joinedBatches} LEFT JOIN recent ON recent.kind=b.kind
        WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND b.state IN ('pending','open','running','invalid')
        GROUP BY b.kind`)
      .all(scope.companionId,now-45*minute,now,now,quiet,today,now,45*minute,scope.companionId,scope.conversationId,scope.securityDomainId) as
        {kind:string;day:string;pending:number;invalid:number;active:number;indexing:number;due:number|null}[]);
    const row=rows.find(r=>r.kind==='batch');
    const review=rows.find(r=>r.kind==='day' && r.pending>0);
    return {pending:row?.pending??0,invalid:rows.reduce((n,r)=>n+r.invalid,0),running:!!row?.active,indexing:!!row?.indexing,
      ...(row?.due!=null && {nextAt:Math.max(now,row.due)}),
      ...(review && {review:{day:review.day,state:review.active?'running' as const:'waiting' as const,at:Math.max(now,review.due??now)}})};
  }

  progress(scope: PresenceLearningScope, now = Date.now()) {
    const id = dayKey(scope, dateOf(new Date(now)));
    const r = this.store.taskTransaction(sql => sql.prepare(`SELECT COUNT(*) FILTER(WHERE draft IS NULL AND state IN ${unfinished}) AS pending,
      COUNT(draft) AS organized,MAX(finished_at) FILTER(WHERE state='learned') AS learnedAt
      FROM bot_presence_batches WHERE day_id=? AND kind='batch'`).get(id)) as { pending: number; organized: number; learnedAt: number | null };
    return { pending: r.pending, organized: r.organized, learnedAt: r.learnedAt ?? undefined };
  }

  private lastCalendar?: { key: string; days: ReturnType<typeof experienceDays> };
  experienceDays(scope: PresenceLearningScope, window: ExperienceCalendarWindow = {}) {
    const range = calendarRange(window);
    const key = this.store.readSnapshotKey([scope.conversationId, scope.companionId, scope.securityDomainId,
      range?.fromDay, range?.toDay, window.recent ? 'recent' : undefined, Intl.DateTimeFormat().resolvedOptions().timeZone]);
    if (key && this.lastCalendar?.key === key) return this.lastCalendar.days.map(day => ({ ...day }));
    const days = this.store.taskTransaction(sql => {
      if (!this.reader.authorized(scope)) return [];
      const read = (slice: typeof range) => experienceDays(sql, this.store, scope, this.history(scope, undefined, slice ?? {}), slice);
      if (!window.recent) return read(range);
      const visible = range ? read(range) : [];
      const throughToday = range && range.to > Date.now();
      if (throughToday && visible.length >= 7) return visible;
      let before = throughToday ? range.fromDay : undefined;
      while (true) {
        const slice = recentExperienceWindow(sql, this.store, scope, before);
        if (!slice) return visible;
        const extra = read(slice);
        if (!extra.length) { before = slice.fromDay; continue; }
        const combined = new Map([...visible, ...extra.slice(0, 7)].map(row => [row.day, row]));
        return [...combined.values()].sort((a,b) => b.day.localeCompare(a.day));
      }
    });
    if (key) this.lastCalendar = { key, days };
    return days.map(day => ({ ...day }));
  }

  history(scope: PresenceLearningScope, before?: string, calendar?: ExperienceCalendarWindow) {
    const rows = this.store.taskTransaction(sql => sql.prepare(`${calendar ? memoryBlockedCte : ''} SELECT d.day,
      COUNT(*) FILTER(WHERE b.kind='batch' AND b.draft IS NULL AND b.state IN ${unfinished}) AS pending,
      COUNT(b.draft) FILTER(WHERE b.kind='batch') AS organized,
      COUNT(*) FILTER(WHERE b.draft IS NOT NULL AND b.state IN ${unfinished}) AS indexing,
      COUNT(*) FILTER(WHERE b.state IN ('discarded','invalid')) AS skipped,
      COUNT(*) FILTER(WHERE b.kind='batch' AND b.state='reviewed') AS reviewedWithoutDiary,
      MAX(b.finished_at) FILTER(WHERE b.state='learned') AS learnedAt,
      COUNT(*) FILTER(WHERE b.kind='day' AND b.state='learned') AS dayOrganized
      ${joinedBatches} WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day<?
      ${calendar ? "AND d.day BETWEEN ? AND ? AND b.state<>'superseded' AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id=b.id)" : ''}
      GROUP BY d.day ORDER BY d.day DESC LIMIT ?`).all(
        ...(calendar ? [digest(JSON.stringify([scope.companionId, scope.securityDomainId])), scope.companionId] : []),
        scope.companionId, scope.conversationId, scope.securityDomainId, before ?? '9999-99-99',
        ...(calendar ? [calendar.fromDay ?? '0000-01-01', calendar.toDay ?? '9999-12-31'] : []), calendar ? -1 : 7)) as
      { day: string; pending: number; organized: number; indexing: number; skipped: number; reviewedWithoutDiary: number; learnedAt: number | null; dayOrganized: number }[];
    return rows.map(({ reviewedWithoutDiary, ...r }) => ({ ...r, ...(reviewedWithoutDiary > 0 && { reviewedWithoutDiary }), learnedAt: r.learnedAt ?? undefined, dayOrganized: r.dayOrganized > 0 }));
  }

  clean(now = Date.now()) {
    return this.cleaning ??= this.sweep(now).finally(() => { this.cleaning = undefined; });
  }

  private async sweep(now: number) {
    await this.edits.clean();
    const moreClips = await this.recordings.clean(now);
    // A small page keeps both the SQL transaction and each filesystem turn short.
    const rows = this.store.taskTransaction(sql => {
      return sql.prepare(`SELECT e.*,d.companion_id ${joinedFiles}
        WHERE e.state<>'expired' AND ((e.state='writing' AND COALESCE(e.write_until,0)<=?) OR e.state='redundant'
          OR b.state='discarded' OR b.staged_at<=? OR b.finished_at<=?)
        ORDER BY e.started LIMIT 128`).all(now, now - hour, now - hour) as FileRow[];
    });
    for (const row of rows) {
      if (this.writing.has(row.id)) continue;
      const file = this.file(row.companion_id, row.id, row.kind);
      try {
        if (row.state === 'writing') {
          const info = await managedChild(this.directory, file, row.kind === 'screen' ? 'still' : 'file') && await stat(file).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            return undefined;
          });
          if (info && info.size === row.bytes) {
            this.store.taskTransaction(sql => sql.prepare("UPDATE bot_presence_evidence SET state='ready',write_until=NULL WHERE id=? AND state='writing'").run(row.id));
            continue;
          }
        }
        const kind = row.kind === 'screen' ? 'still' : 'file';
        await removeManagedFile(this.directory, file + '.part', kind);
        await removeManagedFile(this.directory, file, kind);
        this.store.taskTransaction(sql => {
          if (row.state==='ready') sql.prepare("UPDATE bot_presence_evidence SET state='expired' WHERE id=?").run(row.id);
          else sql.prepare('DELETE FROM bot_presence_evidence WHERE id=?').run(row.id);
          if (row.state === 'writing') sql.prepare(`UPDATE bot_presence_batches SET state='discarded',finished_at=? WHERE id=?
            AND state IN ('open','pending') AND draft IS NULL AND NOT EXISTS(SELECT 1 FROM bot_presence_evidence WHERE batch_id=?)
            AND NOT EXISTS(SELECT 1 FROM bot_presence_messages WHERE batch_id=?)
            AND NOT EXISTS(SELECT 1 FROM bot_presence_clip_ranges WHERE batch_id=?)`).run(now, row.batch_id, row.batch_id, row.batch_id, row.batch_id);
        });
      } catch (error) {
        if (!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
    // The diary and provenance remain in VCP. A finalized day no longer needs a second copy of its drafts.
    this.store.taskTransaction(sql => sql.prepare(`DELETE FROM bot_presence_days WHERE id IN (
      SELECT d.id FROM bot_presence_days d WHERE dirty=0 AND d.day<? AND NOT EXISTS
      (SELECT 1 FROM bot_presence_batches b LEFT JOIN bot_presence_evidence e ON e.batch_id=b.id AND e.state<>'expired'
       WHERE b.day_id=d.id AND (b.state IN ${unfinished} OR e.id IS NOT NULL OR
         EXISTS(SELECT 1 FROM bot_presence_transcripts t WHERE t.batch_id=b.id) OR
         EXISTS(SELECT 1 FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id WHERE r.batch_id=b.id AND c.raw_present=1))) LIMIT 8)`).run(dateOf(new Date(now - 30 * 24 * hour))));
    return moreClips || rows.length === 128;
  }

  async clearCompanion(companionId: string) {
    this.store.taskTransaction(sql => {
      sql.prepare('DELETE FROM bot_presence_days WHERE companion_id=?').run(companionId);
      sql.prepare('DELETE FROM bot_presence_clips WHERE companion_id=?').run(companionId);
      sql.prepare(`DELETE FROM ${presenceEditGc} WHERE companion_id=?`).run(companionId);
    });
    await this.drain();
    await removeManagedChild(this.directory, path.join(this.directory, digest(companionId)));
  }

  async drain() { await Promise.allSettled([...this.active, ...(this.cleaning ? [this.cleaning] : [])]); }
}
