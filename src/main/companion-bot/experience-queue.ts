import { createHash, randomUUID } from 'node:crypto';
import type { BotJournalProgress } from '../../shared/companion-bot';
import type { BotStore, BotTaskSql } from './store';
import type { BotEvent } from './types';
import type { BotMemoryScope, BotMemoryWrite } from './memory-service';

const digest = (value: string[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const minute = 60_000;
export const experienceQuiet = 30 * minute;
const interval = 6 * 60 * minute;
export const experienceDay = (time: number) => {
  const date = new Date(time);
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
};

// Only references enter the queue. Reusing the same key after a crash lets a
// staged write check its VCP receipt before attempting to publish again.
export const experienceSchema = `
  CREATE TABLE IF NOT EXISTS bot_experience_events(
    companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
    domain TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL,
    event_id TEXT NOT NULL REFERENCES bot_inbox(id) ON DELETE CASCADE,
    batch TEXT, PRIMARY KEY(companion_id,event_id));
  CREATE INDEX IF NOT EXISTS bot_experience_event_owner ON bot_experience_events(companion_id,conversation_id,domain,day,at);
  CREATE INDEX IF NOT EXISTS bot_experience_event_batch ON bot_experience_events(batch,at);
  CREATE INDEX IF NOT EXISTS bot_experience_event_link ON bot_experience_events(event_id);
  CREATE TABLE IF NOT EXISTS bot_experience_journals(
    id TEXT PRIMARY KEY, companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
    domain TEXT NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL, updated_at INTEGER NOT NULL,
    path TEXT NOT NULL, revision INTEGER NOT NULL, retry_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, payload TEXT);
  CREATE INDEX IF NOT EXISTS bot_experience_journal_owner ON bot_experience_journals(companion_id,conversation_id,domain,updated_at);
  CREATE INDEX IF NOT EXISTS bot_experience_journal_day ON bot_experience_journals(companion_id,day,status);
  CREATE INDEX IF NOT EXISTS bot_experience_journal_pending ON bot_experience_journals(retry_at) WHERE status IN ('running','writing');
  CREATE INDEX IF NOT EXISTS bot_experience_journal_failed ON bot_experience_journals(updated_at) WHERE status='failed';
  CREATE INDEX IF NOT EXISTS bot_experience_journal_latest ON bot_experience_journals(companion_id,updated_at);
  CREATE TABLE IF NOT EXISTS bot_experience_work(
    journal_id TEXT PRIMARY KEY REFERENCES bot_experience_journals(id) ON DELETE CASCADE,
    lease TEXT, reason TEXT, legacy INTEGER NOT NULL DEFAULT 0);
  CREATE TRIGGER IF NOT EXISTS drop_experience_lease AFTER UPDATE OF status ON bot_experience_journals
    WHEN NEW.status NOT IN ('running','writing','failed') BEGIN
      DELETE FROM bot_experience_work WHERE journal_id=NEW.id;
    END;
  CREATE TABLE IF NOT EXISTS bot_experience_sources(
    domain_key TEXT NOT NULL, source_id TEXT NOT NULL, journal_id TEXT NOT NULL REFERENCES bot_experience_journals(id) ON DELETE CASCADE,
    PRIMARY KEY(domain_key,source_id,journal_id));
  CREATE INDEX IF NOT EXISTS bot_experience_source_journal ON bot_experience_sources(journal_id);
  ${['bot_withdrawn_sources','bot_chat_retractions','bot_private_notice_exclusions'].map(table => `
    CREATE TRIGGER IF NOT EXISTS forget_experience_${table} AFTER INSERT ON ${table} BEGIN
      UPDATE bot_experience_journals SET status='withdrawn',payload=NULL WHERE id IN
        (SELECT journal_id FROM bot_experience_sources WHERE domain_key=NEW.domain_key AND source_id=NEW.source_id);
    END;`).join('\n')}
  CREATE TRIGGER IF NOT EXISTS drop_experience_work AFTER UPDATE OF status ON bot_experience_journals
    WHEN NEW.status NOT IN ('running','writing') BEGIN
      DELETE FROM bot_experience_events WHERE batch=NEW.id;
      DELETE FROM bot_experience_sources WHERE journal_id=NEW.id AND NEW.status<>'indexed';
    END;
`;

export type ExperienceBatch = {
  id:string; companion_id:string; conversation_id:string; domain:string; day:string;
  path:string; revision:number; attempts:number; payload:string|null;
  lease:string; legacy:number;
};
export const batchScope = (row: ExperienceBatch): BotMemoryScope => ({
  companionId:row.companion_id, conversationId:row.conversation_id, securityDomainId:row.domain,
});
export type ExperienceReason = NonNullable<BotJournalProgress['reason']>;
export type ExperienceProgress = BotJournalProgress;
type Pending = Pick<ExperienceBatch,'companion_id'|'conversation_id'|'day'|'domain'> & {id:string|null};
const batchSize = 32;
export { batchSize as experienceBatchSize };
export const experienceBatchKey = (scope: BotMemoryScope, day: string, events: string[]) =>
  'experience-' + digest([scope.companionId,scope.conversationId,scope.securityDomainId,day,...events]);
const batchKey = (row:Pending, refs:{event_id:string}[]) =>
  experienceBatchKey({ companionId:row.companion_id, conversationId:row.conversation_id, securityDomainId:row.domain },
    row.day, refs.map(r=>r.event_id));

function nextMidnight(now:number) {
  const midnight=new Date(now);
  return midnight.setHours(24,0,0,0);
}
function waiting(ownerOnly:boolean) {
  // The same-day spacing applies to new turns and ends at local midnight.
  // Already accumulated pages can catch up as soon as the room is quiet.
  // The quiet period can extend into tomorrow.
  return `SELECT *,max(silence,min(spacing,?)) AS due FROM (
    SELECT companion_id,conversation_id,domain,day,rounds,last_at+${experienceQuiet} AS silence,
      coalesce((SELECT max(j.updated_at)+${interval} FROM bot_experience_journals j
      WHERE j.companion_id=e.companion_id AND j.conversation_id=e.conversation_id AND j.domain=e.domain
        AND j.day=e.day AND j.day=? AND j.status='indexed' AND j.updated_at<=e.first_at),0) AS spacing
    FROM (SELECT companion_id,conversation_id,domain,day,count(*) AS rounds,min(at) AS first_at,max(at) AS last_at
      FROM bot_experience_events WHERE batch IS NULL ${ownerOnly?'AND companion_id=?':''}
      GROUP BY companion_id,conversation_id,domain,day) e)`;
}
const candidate = (event:BotEvent) => event.kind === 'message' &&
  ['user','gateway','companion','group','schedule'].includes(event.source) &&
  !['reply-continuation','peer-return-v1'].includes(event.sourceInstanceId);

export class ExperienceQueue {
  private previousOwner = '';
  nextCheck = 0;
  constructor(private readonly store: BotStore) {}

  // Called in the reply transaction. Keep the audience that actually saw the
  // exchange. Peer messages can be an experience for both participants.
  record(event: BotEvent, at = Date.now()) {
    if (!candidate(event)) return;
    const room = this.store.getConversation(event.conversationId);
    if (!room || room.dissolvedAt || room.kind === 'world' || room.securityDomainId !== event.securityDomainId) return;
    const owners = new Set([event.companionId]);
    if (room.kind === 'peer' && event.senderType === 'companion') owners.add(event.senderId);
    this.store.taskTransaction(sql => {
      const insert = sql.prepare('INSERT OR IGNORE INTO bot_experience_events(companion_id,conversation_id,domain,day,at,event_id) VALUES(?,?,?,?,?,?)');
      for (const id of owners) if (room.memberIds.includes(id) && id !== 'user')
        insert.run(id,room.id,room.securityDomainId,experienceDay(at),at,event.id);
    });
  }

  // On upgrade only, consider a bounded tail from today. Earlier dates are
  // fully browsable, but installing the update must not replay months of chat.
  seed(now:number) {
    // One worker owns this database. Invalidate claims from the previous
    // process only; settled deferrals retain their actual retry deadlines.
    this.store.taskTransaction(sql => {
      sql.prepare(`INSERT OR IGNORE INTO bot_experience_work(journal_id,lease)
        SELECT id,'previous' FROM bot_experience_journals WHERE status IN ('running','writing')`).run();
      sql.prepare(`UPDATE bot_experience_journals SET retry_at=? WHERE id IN
        (SELECT journal_id FROM bot_experience_work WHERE lease IS NOT NULL)`).run(now);
      sql.prepare("UPDATE bot_experience_work SET lease=NULL,reason='interrupted' WHERE lease IS NOT NULL").run();
    });
    const key = 'experience-seed-v1';
    if (this.store.getMetadata(key)) return;
    const midnight = new Date(now); midnight.setHours(0,0,0,0);
    this.store.taskTransaction(sql => {
      const tail = sql.prepare(`SELECT i.id,p.timestamp AS at FROM
        (SELECT message_id,timestamp FROM bot_history_projection ORDER BY sequence DESC LIMIT 512) p
        JOIN bot_messages m ON m.id=p.message_id JOIN bot_inbox i ON i.id=m.event_id
        WHERE i.reply_message_id=m.id AND i.status='done' AND m.status='sent' AND p.timestamp>=? AND p.timestamp<=?`)
        .all(midnight.getTime(),now) as {id:string;at:number}[];
      for (const item of tail) {
        const event = this.store.getEvent(item.id);
        if (event) this.record(event,item.at);
      }
      this.store.setMetadata(key,'1');
    });
  }

  // Older failed rows lost both their payload and their event links. Rebuild
  // at most one small day per tick, only if the original ordered batch digest
  // matches exactly. Unprovable rows stay visible as legacy failures.
  private recoverLegacy(sql:BotTaskSql, now:number) {
    const row = sql.prepare(`SELECT j.* FROM bot_experience_journals j WHERE status='failed'
      AND j.id NOT GLOB 'daily-review-*'
      AND NOT EXISTS(SELECT 1 FROM bot_experience_work w WHERE w.journal_id=j.id)
      ORDER BY updated_at LIMIT 1`).get() as ExperienceBatch | undefined;
    if (!row) return;
    sql.prepare("INSERT INTO bot_experience_work(journal_id,legacy,reason) VALUES(?,1,'legacy')").run(row.id);
    const {companion_id:id,conversation_id:room,domain,day} = row;
    const current = this.store.getConversation(room);
    if (!current || current.dissolvedAt || !current.memberIds.includes(id) || current.revision!==row.revision ||
      current.securityDomainId!==domain || this.store.withdrawnIn(id,domain,[row.id]).size) return;
    const start = new Date(day+'T00:00:00'), end = new Date(start);
    end.setDate(start.getDate()+1);
    if (!Number.isFinite(start.getTime())) return;
    const candidates = sql.prepare(`SELECT i.id AS event_id,p.timestamp AS at FROM bot_history_projection p
      JOIN bot_inbox i ON i.reply_message_id=p.message_id JOIN bot_messages m ON m.id=p.message_id
      WHERE p.conversation_id=? AND p.timestamp>=? AND p.timestamp<? AND m.status='sent' AND i.status='done'
        AND i.conversation_id=p.conversation_id AND i.domain_id=? AND i.acl_revision=? AND i.kind='message'
        AND i.source IN ('user','gateway','companion','group','schedule') AND i.source_instance_id NOT IN ('reply-continuation','peer-return-v1')
        AND (i.companion_id=? OR (? AND i.sender_type='companion' AND i.sender_id=?))
      ORDER BY p.timestamp,i.id LIMIT 257`).all(room,start.getTime(),end.getTime(),domain,row.revision,id,Number(current.kind==='peer'),id) as
      {event_id:string;at:number}[];
    if (candidates.length>256) return;
    const used = sql.prepare('SELECT 1 FROM bot_experience_events WHERE companion_id=? AND event_id=?');
    for (let at=0;at<candidates.length;at++) {
      for (let n=Math.min(batchSize,candidates.length-at);n>0;n--) {
        const refs = candidates.slice(at,at+n);
        if (batchKey(row,refs)!==row.id) continue;
        if (refs.some(ref=>used.get(id,ref.event_id))) return;
        const insert = sql.prepare(`INSERT INTO bot_experience_events(companion_id,conversation_id,domain,day,at,event_id,batch)
          VALUES(?,?,?,?,?,?,?)`);
        for (const ref of refs) insert.run(id,room,domain,day,ref.at,ref.event_id,row.id);
        sql.prepare("UPDATE bot_experience_journals SET status='running',retry_at=? WHERE id=?").run(now,row.id);
        return;
      }
    }
  }

  // An explicit review freezes the same ordered references as the idle
  // planner. Only take() may grant a worker lease or advance a retry.
  requestReview(scope:BotMemoryScope, day:string, events:string[], now=Date.now()) {
    const {companionId:id,conversationId:room,securityDomainId:domain}=scope;
    if (!events.length || events.length>batchSize) return false;
    return this.store.taskTransaction(sql=>{
      const current=this.store.getConversation(room);
      if (current?.kind!=='direct' || current.meeting || current.dissolvedAt || current.securityDomainId!==domain ||
        !current.memberIds.includes(id) || !current.memberIds.includes('user') || current.memberIds.length!==2) return false;
      const refs=sql.prepare(`SELECT event_id FROM bot_experience_events WHERE companion_id=? AND conversation_id=? AND domain=?
        AND day=? AND batch IS NULL AND event_id IN (SELECT value FROM json_each(?)) ORDER BY at,event_id`)
        .all(id,room,domain,day,JSON.stringify(events)) as {event_id:string}[];
      if (refs.length!==events.length || refs.some((ref,i)=>ref.event_id!==events[i])) return false;
      const key=this.freeze(sql,{companion_id:id,conversation_id:room,domain,day,id:null},refs,current.revision,now);
      if (!key) return false;
      // There is no interrupted worker to reclaim, even after a restart.
      sql.prepare("INSERT INTO bot_experience_work(journal_id,reason) VALUES(?,'quiet')").run(key);
      return true;
    });
  }

  private freeze(sql:BotTaskSql, row:Pending, refs:{event_id:string}[], revision:number, now:number) {
    const {companion_id:id,conversation_id:room,domain,day}=row;
    const key=batchKey(row,refs);
    const path = this.store.growth.ensure(id).id;
    if (!sql.prepare(`INSERT OR IGNORE INTO bot_experience_journals(id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at)
      VALUES(?,?,?,?,?,'running',?,?,?,?)`).run(key,id,room,domain,day,now,path,revision,now).changes) return;
    const claim = sql.prepare('UPDATE bot_experience_events SET batch=? WHERE companion_id=? AND event_id=?');
    for (const ref of refs) claim.run(key,id,ref.event_id);
    return key;
  }

  take(now:number): ExperienceBatch | undefined {
    return this.store.taskTransaction(sql => {
      this.recoverLegacy(sql,now);
      this.nextCheck=now+30_000;
      // Round-robin across owners. Within one owner keep older deadlines
      // first, including new rooms while a failed page waits for its retry.
      const rows = sql.prepare(`SELECT * FROM (
        SELECT id,companion_id,conversation_id,domain,day,retry_at AS due FROM bot_experience_journals
          WHERE status IN ('running','writing') AND retry_at<=?
        UNION ALL SELECT NULL,companion_id,conversation_id,domain,day,due FROM (${waiting(false)}) WHERE due<=?
      ) ORDER BY max(due,?),companion_id<=?,companion_id,due,day,conversation_id,id IS NULL,id LIMIT 8`)
        .all(this.nextCheck,nextMidnight(now),experienceDay(now),this.nextCheck,now,this.previousOwner) as (Pending & {due:number})[];
      for (const row of rows) {
        if (row.due>now) {
          this.nextCheck=Math.min(this.nextCheck,row.due);
          continue;
        }
        const {companion_id:id,conversation_id:room,domain,day} = row;
        const current = this.store.getConversation(room);
        if (!current || current.dissolvedAt || current.securityDomainId!==domain || !current.memberIds.includes(id)) {
          sql.prepare('DELETE FROM bot_experience_events WHERE companion_id=? AND conversation_id=? AND domain=? AND batch IS NULL').run(id,room,domain);
          sql.prepare(`UPDATE bot_experience_journals SET status='withdrawn',payload=NULL WHERE companion_id=?
            AND conversation_id=? AND domain=? AND status IN ('running','writing')`).run(id,room,domain);
          continue;
        }
        let key = row.id;
        if (!key) {
          const refs = sql.prepare(`SELECT event_id FROM bot_experience_events WHERE companion_id=? AND conversation_id=? AND domain=?
            AND day=? AND batch IS NULL ORDER BY at,event_id LIMIT ?`).all(id,room,domain,day,batchSize) as {event_id:string}[];
          if (!refs.length) continue;
          key = this.freeze(sql,row,refs,current.revision,now) ?? null;
          if (!key) {
            const duplicate = sql.prepare('DELETE FROM bot_experience_events WHERE companion_id=? AND event_id=? AND batch IS NULL');
            for (const ref of refs) duplicate.run(id,ref.event_id);
            continue;
          }
        }
        const lease = randomUUID();
        sql.prepare(`INSERT INTO bot_experience_work(journal_id,lease) VALUES(?,?)
          ON CONFLICT(journal_id) DO UPDATE SET lease=excluded.lease,reason=NULL`).run(key,lease);
        sql.prepare('UPDATE bot_experience_journals SET retry_at=? WHERE id=?').run(now+5*minute,key);
        this.previousOwner=id;
        return sql.prepare(`SELECT j.*,w.lease,w.legacy FROM bot_experience_journals j
          JOIN bot_experience_work w ON w.journal_id=j.id WHERE j.id=?`).get(key) as ExperienceBatch;
      }
    });
  }

  owns(batch:ExperienceBatch) {
    return this.store.taskTransaction(sql=>!!sql.prepare('SELECT 1 FROM bot_experience_work WHERE journal_id=? AND lease=?')
      .get(batch.id,batch.lease));
  }

  stage(batch:ExperienceBatch, input:BotMemoryWrite, ids:string[], snapshotHash:string) {
    return this.store.taskTransaction(sql => {
      if (!this.owns(batch) || !sql.prepare(`UPDATE bot_experience_journals SET payload=?,status='writing'
        WHERE id=? AND status IN ('running','writing')`).run(JSON.stringify({input,snapshotHash}),batch.id).changes) return false;
      this.link(sql,batch,ids);
      return true;
    });
  }
  private link(sql:BotTaskSql, batch:ExperienceBatch, ids:string[]) {
    const key = digest([batch.companion_id,batch.domain]);
    const add = sql.prepare('INSERT OR IGNORE INTO bot_experience_sources(domain_key,source_id,journal_id) VALUES(?,?,?)');
    for (const id of new Set([batch.id,...ids])) add.run(key,id,batch.id);
  }
  finish(batch:ExperienceBatch, outcome:'indexed'|'skipped'|'withdrawn'|ExperienceReason, at=Date.now(), quietUntil=0) {
    return this.store.taskTransaction(sql => {
      if (!this.owns(batch)) return false;
      if (outcome==='indexed' || outcome==='skipped' || outcome==='withdrawn' || outcome==='legacy') {
        if (outcome==='legacy') sql.prepare("UPDATE bot_experience_work SET lease=NULL,reason='legacy' WHERE journal_id=?").run(batch.id);
        return !!sql.prepare('UPDATE bot_experience_journals SET status=?,payload=NULL,updated_at=? WHERE id=?')
          .run(outcome==='legacy'?'failed':outcome,at,batch.id).changes;
      }
      // Keep references and any staged body available across restarts.
      // Configuration/foreground pauses do not spend the model retry budget.
      const pause = ['model','disabled','busy','quiet','interrupted'].includes(outcome);
      const delay = pause ? (outcome==='interrupted'?1:5) : Math.min(360,5*2**Math.min(batch.attempts,7));
      const retryAt=outcome==='quiet' ? Math.max(at,quietUntil) : at+delay*minute;
      sql.prepare('UPDATE bot_experience_work SET reason=?,lease=NULL WHERE journal_id=?').run(outcome,batch.id);
      return !!sql.prepare('UPDATE bot_experience_journals SET retry_at=?,updated_at=?,attempts=attempts+? WHERE id=?')
        .run(retryAt,at,Number(!pause),batch.id).changes;
    });
  }

  // Read metadata only. Do not load drafts, open VCP, initialise settings
  // or enumerate conversation objects for a workbench progress refresh.
  progress(id:string, now:number, quietUntil:number): ExperienceProgress {
    return this.store.taskTransaction(sql=>{
      const midnight=nextMidnight(now);
      const fresh = sql.prepare(`SELECT sum(rounds) OVER() AS pending,
        sum(CAST((rounds+?)/? AS INTEGER)) OVER() AS batches,due,day,conversation_id,silence,spacing
        FROM (${waiting(true)}) ORDER BY due,day,conversation_id LIMIT 1`)
        .get(batchSize-1,batchSize,midnight,experienceDay(now),id) as
        {pending:number;batches:number;due:number;day:string;conversation_id:string;silence:number;spacing:number}|undefined;
      const held = sql.prepare(`SELECT j.status,j.retry_at,j.day,j.conversation_id,w.reason,w.lease,
          (SELECT count(*) FROM bot_experience_events e WHERE e.batch=j.id) AS rounds
        FROM bot_experience_journals j LEFT JOIN bot_experience_work w ON w.journal_id=j.id
        WHERE j.companion_id=? AND j.status IN ('running','writing') AND j.id NOT GLOB 'daily-review-*'
        ORDER BY j.retry_at,j.day,j.conversation_id,j.id`)
        .all(id) as {day:string;conversation_id:string;status:'writing'|'running';retry_at:number;reason:ExperienceReason|null;lease:string|null;rounds:number}[];
      const history = sql.prepare(`SELECT count(*) FILTER(WHERE status='indexed') AS indexed,
          count(*) FILTER(WHERE status='skipped') AS skipped,count(*) FILTER(WHERE status='failed') AS failed
        FROM bot_experience_journals WHERE companion_id=? AND id NOT GLOB 'daily-review-*'`).get(id) as {indexed:number;skipped:number;failed:number};
      const last = sql.prepare(`SELECT status,updated_at FROM bot_experience_journals WHERE companion_id=?
        AND status<>'withdrawn' AND id NOT GLOB 'daily-review-*' ORDER BY updated_at DESC,rowid DESC LIMIT 1`).get(id) as
        {status:'indexed'|'skipped'|'failed'|'writing'|'running';updated_at:number}|undefined;
      const paused = (reason:ExperienceReason|null)=>!!reason && ['model','disabled','busy','quiet'].includes(reason);
      const result:ExperienceProgress = {
        ...history, pending:(fresh?.pending ?? 0)+held.reduce((sum,r)=>sum+r.rounds,0), batches:(fresh?.batches ?? 0)+held.length,
        retries:held.filter(r=>r.reason && !paused(r.reason)).length, paused:held.filter(r=>paused(r.reason)).length,
        status:last?.status ?? 'idle', ...(last && {lastAt:last.updated_at}),
      };
      const running=held.find(r=>r.lease && r.retry_at>now);
      const first=held.find(r=>r!==running);
      const heldNext=first && (!fresh || first.retry_at<fresh.due || first.retry_at===fresh.due &&
        (first.day<fresh.day || first.day===fresh.day && first.conversation_id<=fresh.conversation_id));
      const due=heldNext ? first.retry_at : fresh?.due;
      if (due!==undefined) {
        result.nextAt=Math.max(now,quietUntil,due);
        result.nextDay=heldNext ? first.day : fresh?.day;
        if (result.nextAt<=now) result.waitingFor='backlog';
        else if (quietUntil>=due) result.waitingFor='silence';
        else if (fresh && !heldNext) {
          result.waitingFor=fresh.silence>=due?'silence':fresh.spacing>midnight?'midnight':'spacing';
        }
      }
      if (running) result.status=running.status;
      else if (heldNext) {
        result.status=paused(first.reason)?'paused':'retrying';
        result.reason=first.reason ?? 'interrupted';
      } else if (fresh) {
        result.status='waiting';
        if (result.nextAt!>now) result.reason='quiet';
      } else if (result.status==='failed') result.reason='legacy';
      return result;
    });
  }
}
