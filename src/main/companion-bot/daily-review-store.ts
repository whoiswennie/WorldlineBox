import { createHash } from 'node:crypto';
import type { BotStore, BotTaskSql } from './store';
import type { BotMemoryScope } from './memory-service';
import { experienceDay, type ExperienceBatch } from './experience-queue';
import type { BotDailyReviewProgress } from '../../shared/companion-bot';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const rememberDay = `INSERT INTO bot_diary_days(companion_id,conversation_id,domain,day)
  VALUES(NEW.companion_id,NEW.conversation_id,NEW.domain,NEW.day)
  ON CONFLICT(companion_id,conversation_id,domain,day) DO UPDATE SET job=NULL WHERE job='single';`;

// Store references only. A review is a terminal output for its day, never
// another input. The conversational and desktop workers agree on one owner.
export const dailyReviewSchema = `
  CREATE TABLE IF NOT EXISTS bot_diary_entries(
    id TEXT PRIMARY KEY, companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
    domain TEXT NOT NULL,day TEXT NOT NULL,event_id TEXT NOT NULL REFERENCES bot_inbox(id) ON DELETE CASCADE,
    updated_at INTEGER NOT NULL,path TEXT NOT NULL,revision INTEGER NOT NULL,status TEXT NOT NULL,
    domain_key TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bot_diary_active_event ON bot_diary_entries(event_id,companion_id);
  CREATE INDEX IF NOT EXISTS bot_diary_active_day ON bot_diary_entries(companion_id,day,conversation_id);
  CREATE TABLE IF NOT EXISTS bot_diary_entry_sources(
    domain_key TEXT NOT NULL,source_id TEXT NOT NULL,
    entry_id TEXT NOT NULL REFERENCES bot_diary_entries(id) ON DELETE CASCADE,
    PRIMARY KEY(domain_key,source_id,entry_id));
  CREATE INDEX IF NOT EXISTS bot_diary_source_entry ON bot_diary_entry_sources(entry_id);
  CREATE TABLE IF NOT EXISTS bot_diary_days(
    companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
    domain TEXT NOT NULL, day TEXT NOT NULL, job TEXT,
    PRIMARY KEY(companion_id,conversation_id,domain,day));
  CREATE INDEX IF NOT EXISTS bot_diary_unplanned ON bot_diary_days(day,companion_id) WHERE job IS NULL;
  CREATE INDEX IF NOT EXISTS bot_diary_scope ON bot_experience_journals(companion_id,conversation_id,domain,day,status);
  CREATE TRIGGER IF NOT EXISTS bot_diary_active_day_insert AFTER INSERT ON bot_diary_entries
    WHEN NEW.status='indexed' BEGIN ${rememberDay} END;
  CREATE TRIGGER IF NOT EXISTS bot_diary_journal_day_update AFTER UPDATE OF status ON bot_experience_journals
    WHEN NEW.status='indexed' AND NEW.id NOT GLOB 'daily-review-*' BEGIN ${rememberDay} END;
  ${['bot_withdrawn_sources', 'bot_chat_retractions', 'bot_private_notice_exclusions']
    .map(
      (table) => `
    CREATE TRIGGER IF NOT EXISTS withdraw_active_${table} AFTER INSERT ON ${table} BEGIN
      UPDATE bot_diary_entries SET status='withdrawn' WHERE id IN (
        SELECT entry_id FROM bot_diary_entry_sources WHERE domain_key=NEW.domain_key AND source_id=NEW.source_id);
    END;`,
    )
    .join('\n')}
`;

/** Called in the same transaction that marks a VCP change as indexed. */
export function recordActiveDiary(store: BotStore, scope: BotMemoryScope, id: string, at: number) {
  if (!id.includes(':') || !Number.isFinite(at)) return;
  const raw = store.getMetadata('native-memory-write-input:' + id);
  if (!raw) return; // Updates, manual UI entries and maintenance are not new tool diaries.
  const { companionId: owner, conversationId: room, securityDomainId: domain } = scope;
  let meta: { rootEventId?: string; growthPath?: string; sourceMessageIds?: string[]; diaryDate?: string };
  try {
    meta = JSON.parse(raw);
  } catch {
    return;
  }
  if (!meta) return;
  const eventId = meta.rootEventId ?? id.split(':', 1)[0]!;
  if (!id.startsWith(eventId + ':')) return;
  const event = store.getEvent(eventId);
  if (!event || event.companionId !== owner || event.conversationId !== room || event.securityDomainId !== domain)
    return;
  const sources = [
    id,
    digest(id),
    eventId,
    event.sourceMessageRecordId,
    event.replyMessageId,
    ...(meta.sourceMessageIds ?? []),
  ];
  if (store.withdrawnIn(owner, domain, sources).size) return;
  const path = meta.growthPath ?? store.growth.ensure(owner).id;
  const domainKey = digest(JSON.stringify([owner, domain]));
  store.taskTransaction((sql) => {
    sql
      .prepare(
        `INSERT OR IGNORE INTO bot_diary_entries
      (id,companion_id,conversation_id,domain,day,event_id,updated_at,path,revision,status,domain_key)
      VALUES(?,?,?,?,?,?,?,?,?,'indexed',?)`,
      )
      .run(
        id,
        owner,
        room,
        domain,
        meta.diaryDate ?? experienceDay(at),
        eventId,
        at,
        path,
        event.aclRevision,
        domainKey,
      );
    const track = sql.prepare(
      'INSERT OR IGNORE INTO bot_diary_entry_sources(domain_key,source_id,entry_id) VALUES(?,?,?)',
    );
    for (const ref of new Set(sources)) track.run(domainKey, ref, id);
  });
}

type Day = Pick<ExperienceBatch, 'companion_id' | 'conversation_id' | 'domain' | 'day'>;
type Source = { id: string; kind: 'active' | 'conversation' | 'batch'; at: number };
const args = (d: Day) => [d.companion_id, d.conversation_id, d.domain, d.day] as const;
const sameDay = 'companion_id=? AND conversation_id=? AND domain=? AND day=?';
const hasDesktop = (sql: BotTaskSql) =>
  !!sql.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_presence_days' AND type='table'").get();
const desktopDay = 'companion_id=? AND conversation_id=? AND domain_id=? AND day=?';

export function reviewSources(sql: BotTaskSql, d: Day, path: string, revision: number, preview = false): Source[] {
  const desktop = hasDesktop(sql);
  const fromDesktop = desktop
    ? `UNION ALL SELECT b.id,'batch',b.started FROM bot_presence_days d
    JOIN bot_presence_batches b ON b.day_id=d.id WHERE ${desktopDay}
    AND b.kind='batch' AND b.state='learned' AND (b.growth_path IS NULL OR b.growth_path=?)`
    : '';
  const keys = args(d);
  const notes = `WITH notes AS (
    SELECT id,'conversation' kind,updated_at at FROM bot_experience_journals WHERE ${sameDay}
      AND status='indexed' AND path=? AND revision=? AND id NOT GLOB 'daily-review-*'
    UNION ALL SELECT id,'active',updated_at FROM bot_diary_entries WHERE ${sameDay}
      AND status='indexed' AND path=? AND revision=? ${fromDesktop})`;
  // The sidebar only needs to know if there are two sources. Only rank
  // when actually writing, retaining the first and last of a busy day.
  return sql
    .prepare(
      preview
        ? notes + ' SELECT id,kind,at FROM notes LIMIT 2'
        : notes +
            `, ranked AS (SELECT *,row_number() OVER(ORDER BY at,id) AS n,count(*) OVER() AS total FROM notes)
    SELECT id,kind,at FROM ranked WHERE total<=32 OR n=1 OR
      ((n-1)*31)/(total-1) > ((n-2)*31)/(total-1) ORDER BY at,id LIMIT 32`,
    )
    .all(...keys, path, revision, ...keys, path, revision, ...(desktop ? [...keys, path] : [])) as Source[];
}

// Let the original desktop worker keep handling desktop-only days. Mixed
// days wait for *all* intervals and chat pages to settle before synthesis.
export function planDailyReview(store: BotStore, now: number) {
  store.taskTransaction((sql) => {
    const desktop = hasDesktop(sql);
    const pending = sql
      .prepare(
        `SELECT * FROM bot_diary_days d WHERE job IS NULL AND day<?
      AND NOT EXISTS (SELECT 1 FROM bot_experience_events e WHERE e.companion_id=d.companion_id
        AND e.conversation_id=d.conversation_id AND e.domain=d.domain AND e.day=d.day)
      ${
        desktop
          ? `AND NOT EXISTS (SELECT 1 FROM bot_presence_days p JOIN bot_presence_batches b ON b.day_id=p.id
          WHERE p.companion_id=d.companion_id AND p.conversation_id=d.conversation_id AND p.domain_id=d.domain AND p.day=d.day
          AND b.state IN ('open','pending','running'))`
          : ''
      }
      ORDER BY day,companion_id LIMIT 8`,
      )
      .all(experienceDay(now)) as Day[];
    for (const d of pending) {
      const { companion_id: owner, conversation_id: room, domain } = d,
        keys = args(d);
      const current = store.getConversation(room);
      const done = (job: string) => sql.prepare(`UPDATE bot_diary_days SET job=? WHERE ${sameDay}`).run(job, ...keys);
      if (
        !current ||
        current.dissolvedAt ||
        current.securityDomainId !== domain ||
        !current.memberIds.includes(owner)
      ) {
        done('inactive');
        continue;
      }
      const path = store.growth.ensure(owner).id;
      const sources = reviewSources(sql, d, path, current.revision);
      if (desktop) {
        if (
          sql
            .prepare(
              `SELECT 1 FROM bot_presence_days d JOIN bot_presence_batches b ON b.day_id=d.id
          WHERE ${desktopDay} AND b.kind='day' AND b.state IN ('learned','reviewed')`,
            )
            .get(...keys)
        ) {
          done('desktop');
          continue;
        }
        if (sources.every((source) => source.kind === 'batch')) {
          done('desktop');
          continue;
        }
        sql.prepare(`UPDATE bot_presence_days SET dirty=0 WHERE ${desktopDay}`).run(...keys);
      }
      if (sources.length < 2) {
        done('single');
        continue;
      }
      const id = 'daily-review-' + digest(JSON.stringify(keys));
      sql
        .prepare(
          `INSERT OR IGNORE INTO bot_experience_journals(id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at)
        VALUES(?,?,?,?,?,'running',?,?,?,?)`,
        )
        .run(id, ...keys, now, path, current.revision, now);
      done(id);
    }
  });
}

export function reviewProgress(store: BotStore, owner: string, now: number): BotDailyReviewProgress | undefined {
  return store.taskTransaction((sql) => {
    const next = sql
      .prepare(
        `SELECT j.day,j.status,j.retry_at,w.reason,w.lease FROM bot_experience_journals j
      LEFT JOIN bot_experience_work w ON w.journal_id=j.id WHERE j.companion_id=? AND j.id GLOB 'daily-review-*'
      AND j.status IN ('running','writing') ORDER BY j.retry_at LIMIT 1`,
      )
      .get(owner) as
      { day: string; status: string; retry_at: number; reason: string | null; lease: string | null } | undefined;
    if (next)
      return {
        day: next.day,
        state: next.lease
          ? 'running'
          : next.reason === 'model' || next.reason === 'disabled'
            ? 'paused'
            : next.reason
              ? 'retry'
              : 'waiting',
        at: next.retry_at,
      };
    const days = sql
      .prepare(`SELECT * FROM bot_diary_days WHERE companion_id=? AND job IS NULL ORDER BY day LIMIT 32`)
      .all(owner) as Day[];
    if (!days.length) return;
    const path = sql
      .prepare(
        `SELECT p.id FROM bot_growth_paths p JOIN bot_persona_settings s
      ON s.companion_id=p.companion_id AND s.active_id=p.template_id JOIN bot_persona_templates t
      ON t.companion_id=p.companion_id AND t.id=p.template_id AND t.prompt=p.seed
      WHERE p.companion_id=? ORDER BY p.rowid DESC LIMIT 1`,
      )
      .get(owner) as { id: string } | undefined;
    if (!path) return;
    for (const day of days) {
      const room = store.getConversation(day.conversation_id);
      if (!room || room.dissolvedAt || !room.memberIds.includes(owner) || room.securityDomainId !== day.domain)
        continue;
      if (reviewSources(sql, day, path.id, room.revision, true).length < 2) continue;
      const at = new Date(day.day + 'T00:00:00');
      at.setDate(at.getDate() + 1);
      return { day: day.day, state: 'waiting', at: Math.max(now, at.getTime()) };
    }
  });
}
