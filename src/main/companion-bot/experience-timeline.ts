import { createHash } from 'node:crypto';
import type { BotPresenceLearningDay } from '../../shared/companion-bot';
import { memoryBlockedSources, type BotStore, type BotTaskSql } from './store';
import type { PresenceLearningScope } from './presence-learning-store';

type Range = { from: number; to: number; fromDay: string; toDay: string };
export type ExperienceCalendarWindow = { fromDay?: string; toDay?: string; recent?: boolean };
export function calendarRange({ fromDay, toDay }: ExperienceCalendarWindow): Range | undefined {
  if (!fromDay && !toDay) return;
  const from = fromDay ? new Date(fromDay + 'T00:00:00').getTime() : Number.MIN_SAFE_INTEGER;
  const end = toDay && new Date(toDay + 'T00:00:00');
  const to = end ? end.setDate(end.getDate() + 1) : Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to) throw Error('日历日期范围无效。');
  return { from, to, fromDay: fromDay ?? '0000-01-01', toDay: toDay ?? '9999-12-31' };
}
type Channel = { id: string; domain: string; kind: 'direct' | 'peer' | 'group'; title:string };

export function audienceRooms(sql: BotTaskSql, store: BotStore, scope: PresenceLearningScope) {
  return sql.prepare(`SELECT c.id,c.domain_id AS domain,c.kind,c.title FROM bot_members member
    JOIN bot_conversations c ON c.id=member.conversation_id WHERE member.member_id=?
    AND c.kind IN ('direct','peer','group')
    AND (c.kind='group' OR (SELECT count(*) FROM bot_members WHERE conversation_id=c.id)=2)
    AND (c.kind<>'peer')=EXISTS(SELECT 1 FROM bot_members WHERE conversation_id=c.id AND member_id='user')
    AND NOT EXISTS(SELECT 1 FROM bot_metadata d WHERE d.key='conversation-dissolved:'||c.id AND d.value<>'')
    AND c.id NOT IN (SELECT value FROM json_each(?))`)
    .all(scope.companionId, JSON.stringify(store.developmentDefaultCleanup()?.conversationIds ?? [])) as Channel[];
}

/** Jump over gaps using one backwards timestamp seek per room. This is only a
 * candidate window. No date is returned to the caller until the same visibility
 * checks used by the timeline have run on that window. */
export function recentExperienceWindow(sql: BotTaskSql, store: BotStore, scope: PresenceLearningScope, before?: string) {
  const channels = audienceRooms(sql, store, scope);
  const until = before ? new Date(before + 'T00:00:00').getTime() : Number.MAX_SAFE_INTEGER;
  const { day } = sql.prepare(`SELECT max(candidate) AS day FROM (
    SELECT date(max((SELECT p.timestamp FROM bot_history_projection p WHERE p.conversation_id=c.value
      AND p.timestamp<? ORDER BY p.timestamp DESC LIMIT 1))/1000.0,'unixepoch','localtime') AS candidate FROM json_each(?) c
    UNION ALL SELECT max(day) FROM bot_presence_days WHERE companion_id=? AND conversation_id=? AND domain_id=? AND day<?
    UNION ALL SELECT max(day) FROM bot_experience_journals WHERE companion_id=? AND day<? AND status='indexed'
    UNION ALL SELECT max(day) FROM bot_diary_entries WHERE companion_id=? AND day<? AND status='indexed'
  )`).get(until, JSON.stringify(channels.map(r => r.id)), scope.companionId, scope.conversationId, scope.securityDomainId,
    before ?? '9999-99-99', scope.companionId, before ?? '9999-99-99', scope.companionId, before ?? '9999-99-99') as { day: string | null };
  if (!day || (before && day >= before)) return;
  const first = new Date(day + 'T12:00:00');
  first.setDate(first.getDate() - 41);
  const fromDay = [first.getFullYear(), first.getMonth() + 1, first.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
  return calendarRange({ fromDay, toDay: day });
}

/** A read-only projection of the local user's chat history. The room list and
 * rows are read inside the same transaction. Never forward this merged view to
 * a model or use it as training/diary input: each room has a separate audience. */
export function experienceTimelineSql(sql: BotTaskSql, store: BotStore, scope: PresenceLearningScope, range?: Range) {
  const channels = audienceRooms(sql, store, scope);
  const rooms = channels.map(room => ({ ...room,
    key: createHash('sha256').update(JSON.stringify([scope.companionId, room.domain])).digest('hex') }));
  const timestamps = range ? 'AND p.timestamp>=? AND p.timestamp<?' : '';
  const times = range ? [range.from, range.to] : [];
  const dates = range ? [range.fromDay, range.toDay] : [];
  const args = [scope.companionId, JSON.stringify(rooms), ...times, ...times, scope.conversationId,
    ...dates, scope.companionId, ...dates, scope.companionId, ...dates];
  // Actual participation is tied to the task that admitted the member. It
  // includes the other speakers on that turn, not every group they could open.
  // Projections are unique by message, unlike fan-out inbox rows. Select byte
  // counts here and defer loading text/attachment metadata to the chosen page.
  const query = `WITH rooms(id,domain,kind,domain_key,companion_id) AS MATERIALIZED (
      SELECT json_extract(value,'$.id'),json_extract(value,'$.domain'),json_extract(value,'$.kind'),json_extract(value,'$.key'),?
      FROM json_each(?)
    ),audience AS (SELECT domain_key,companion_id FROM rooms),${memoryBlockedSources}
    SELECT m.id,p.timestamp AS at,p.sequence AS publication,octet_length(m.content) AS textBytes,
      room.id AS room,room.kind AS source,NULL AS scheduleStatus,NULL AS journal,NULL AS day
    FROM rooms room CROSS JOIN bot_history_projection p ON p.conversation_id=room.id ${timestamps}
    CROSS JOIN bot_messages m ON m.id=p.message_id AND m.conversation_id=room.id
    WHERE m.status='sent' AND m.kind='message' AND m.sender_type IN ('user','companion')
      AND m.sender_id<>'task-service' AND (octet_length(m.content)>0 OR m.attachments_json<>'[]'
        OR EXISTS(SELECT 1 FROM bot_reply_parts WHERE message_id=m.id AND
          (json_type(payload_json,'$.music')='object' OR json_type(payload_json,'$.video')='object')))
      AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
      AND NOT EXISTS(SELECT 1 FROM bot_inbox i WHERE i.source_record_id=m.id AND i.source='task')
      AND NOT EXISTS(SELECT 1 FROM bot_inbox i WHERE i.reply_message_id=m.id AND i.source IN ('task','schedule'))
      AND NOT EXISTS(SELECT 1 FROM blocked b WHERE b.domain_key=room.domain_key AND b.id=m.id)
      AND (room.kind<>'group' OR m.sender_id=room.companion_id OR EXISTS(
        SELECT 1 FROM bot_inbox i WHERE i.conversation_id=room.id AND i.correlation_id=m.correlation_id
          AND i.source IN ('user','gateway','companion','group')
          AND (i.companion_id=room.companion_id OR i.sender_id=room.companion_id)))
    UNION ALL
    SELECT reply.id,p.timestamp,p.sequence,
      CASE WHEN run.status='done' AND delivered.sequence IS NOT NULL THEN octet_length(reply.content) ELSE 0 END,
      room.id,'schedule',run.status,NULL,NULL
    FROM rooms room CROSS JOIN bot_history_projection p ON p.conversation_id=room.id ${timestamps}
    ${range ? 'CROSS' : ''} JOIN bot_inbox run ON run.source_record_id=p.message_id AND run.conversation_id=room.id
      AND run.companion_id=room.companion_id AND run.source='schedule' AND run.source_instance_id='companion-schedule'
    JOIN bot_messages reply ON reply.id=run.reply_message_id AND reply.conversation_id=room.id
      AND reply.sender_id=run.companion_id AND reply.kind='message'
    LEFT JOIN bot_history_projection delivered ON delivered.message_id=reply.id
    WHERE room.kind='direct' AND run.status IN ('done','failed','cancelled') AND run.attempts>0
      AND NOT EXISTS(SELECT 1 FROM blocked b WHERE b.domain_key=room.domain_key AND b.id IN (run.id,p.message_id,reply.id))
    UNION ALL
    SELECT b.id,b.ended,0,0,room.id,room.kind,NULL,b.kind,d.day
    FROM rooms room CROSS JOIN bot_presence_days d ON d.companion_id=room.companion_id AND d.conversation_id=room.id AND d.domain_id=room.domain
    CROSS JOIN bot_presence_batches b ON b.day_id=d.id
    WHERE room.id=? ${range ? 'AND d.day BETWEEN ? AND ?' : ''} AND b.kind IN ('batch','day') AND b.state='learned' AND b.draft IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM blocked w WHERE w.domain_key=room.domain_key
        AND (w.id=b.id OR w.id IN (SELECT value FROM json_each(b.source_ids))))
    UNION ALL
    SELECT a.id,a.updated_at,0,0,room.id,room.kind,NULL,'active',a.day
    FROM bot_diary_entries a CROSS JOIN rooms room ON a.companion_id=room.companion_id AND a.conversation_id=room.id AND a.domain=room.domain
    WHERE a.companion_id=? AND a.status='indexed' ${range ? 'AND a.day BETWEEN ? AND ?' : ''} AND NOT EXISTS(
      SELECT 1 FROM blocked w WHERE w.domain_key=room.domain_key AND w.id IN (a.id,a.event_id))
    UNION ALL
    SELECT j.id,j.updated_at,0,0,room.id,room.kind,NULL,CASE WHEN j.id GLOB 'daily-review-*' THEN 'day' ELSE 'conversation' END,j.day
    FROM bot_experience_journals j CROSS JOIN rooms room ON j.companion_id=room.companion_id AND j.conversation_id=room.id AND j.domain=room.domain
    WHERE j.companion_id=? AND j.status='indexed' ${range ? 'AND j.day BETWEEN ? AND ?' : ''} AND NOT EXISTS(
      SELECT 1 FROM blocked w WHERE w.domain_key=room.domain_key AND w.id=j.id)`;
  return { query, args };
}

export function experienceDays(sql: BotTaskSql, store: BotStore, scope: PresenceLearningScope, days: BotPresenceLearningDay[], range?: Range) {
  const { query, args } = experienceTimelineSql(sql, store, scope, range);
  const counts = sql.prepare(`SELECT COALESCE(e.day,date(e.at/1000.0,'unixepoch','localtime')) AS recorded,
    count(*) FILTER (WHERE e.journal IS NULL) AS messages,count(*) FILTER (WHERE e.source='schedule') AS scheduleEvents,
    count(e.journal) AS journals FROM (${query}) e GROUP BY recorded`).all(...args) as Array<{
      recorded: string; messages: number; scheduleEvents: number; journals: number;
    }>;
  const calendar = new Map(days.map(day => [day.day, { ...day, messages: 0, scheduleEvents: 0, journals: 0 }]));
  for (const { recorded, ...stats } of counts) {
    const entry = calendar.get(recorded) ?? { day: recorded, pending: 0, organized: 0, indexing: 0, skipped: 0, dayOrganized: false };
    calendar.set(recorded, { ...entry, ...stats });
  }
  return [...calendar.values()].sort((a, b) => b.day.localeCompare(a.day));
}
