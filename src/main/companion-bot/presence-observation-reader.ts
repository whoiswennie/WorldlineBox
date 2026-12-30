import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type {
  BotPresenceObservation,
  BotPresenceObservationBatch,
  BotPresenceObservationMedia,
  BotPresenceObservationFilter,
  BotPresenceObservationPage,
} from '../../shared/companion-bot';
import { BOT_MEDIA_TEXT_PAGE_MAX_BYTES, BOT_PRESENCE_MAX_CLIP_BYTES } from '../../shared/companion-bot-media';
import { memoryBlockedCte, type BotStore, type BotTaskSql } from './store';
import { companionQuietUntil } from './memory-maintenance-store';
import type { PresenceLearningScope } from './presence-learning-store';
import { observationEditJoins, observationIncluded } from './presence-observation-edits';
import { experienceTimelineSql } from './experience-timeline';
import { experienceDay as localDay } from './experience-queue';

const minute = 60_000;
export type RecentObservation = {
  id: string; batch: string; recording: string | null; day: string; at: number;
  kind: 'screen' | 'motion' | 'audio' | 'pending'; text: string | null; annotation: string | null; corrected: number;
};
const owned = `${memoryBlockedCte},owned AS (
  SELECT b.id,b.started,b.ended,b.state,b.next_due AS due,CASE WHEN b.attempts>0 THEN b.attempted_at END AS attempted,
    b.draft IS NOT NULL AS staged,b.state IN ('open','pending') AND b.attempted_at IS NULL AND b.draft IS NULL AS editable,
    b.review_requested_at,b.dispatched_at IS NOT NULL AND b.dispatch_attempt=b.native_attempt AS resuming,d.companion_id,d.conversation_id,d.domain_id
  FROM bot_presence_days d JOIN bot_presence_batches b ON b.day_id=d.id
  WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day=?
    AND b.kind='batch' AND b.state<>'superseded' AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id=b.id)
)`;

// At most the still-open batch per day needs these lookups. Reading the catalog
// and explicitly requesting a review must agree on which material is admissible.
const canReview = `CASE WHEN ((b.state='open' AND b.editable) OR b.state='invalid') AND b.review_requested_at IS NULL THEN
  EXISTS(SELECT 1 FROM bot_presence_evidence e
    ${observationEditJoins('e.batch_id',"CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END",'e.id','e.clip_id')}
    WHERE e.batch_id=b.id AND e.kind='screen' AND e.state='ready' AND ${observationIncluded}
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id IN(e.id,e.clip_id)))
  OR EXISTS(SELECT 1 FROM bot_presence_messages p JOIN bot_messages m ON m.id=p.message_id
    ${observationEditJoins('p.batch_id',"'message'",'p.message_id','NULL')}
    WHERE p.batch_id=b.id AND m.conversation_id=b.conversation_id AND m.sender_id IN ('user',b.companion_id)
      AND m.kind='message' AND m.status='sent' AND octet_length(m.content)>0 AND ${observationIncluded}
      AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=m.id))
  OR EXISTS(SELECT 1 FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
    ${observationEditJoins('r.batch_id',"'clip'",'r.clip_id','NULL')}
    WHERE r.batch_id=b.id AND r.expired=0 AND c.companion_id=b.companion_id AND c.room_id=b.conversation_id
      AND c.domain_id=b.domain_id AND c.state IN ('pending','running') AND c.raw_present=1 AND ${observationIncluded}
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=c.id))
  OR EXISTS(SELECT 1 FROM bot_presence_transcripts t
    ${observationEditJoins('t.batch_id',"'audio'",'t.id','t.clip_id')}
    WHERE t.batch_id=b.id AND octet_length(t.content)>0 AND ${observationIncluded}
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id IN(t.id,t.clip_id))) ELSE 0 END`;

// Use the exact persisted date slice. Even if the neighbouring day's range expires, an
// undivided WebM crossing midnight must not become accessible from either single-day view.
const mediaRows = `,selected AS (SELECT * FROM owned WHERE (? IS NULL OR id=?)),photos AS (
  SELECT e.id,b.id AS batchId,e.started AS "from",e.ended AS "to",CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END AS kind,
    e.bytes,e.observations,e.clip_id AS recordingId,CASE e.state WHEN 'ready' THEN 'available' WHEN 'writing' THEN 'writing'
      WHEN 'expired' THEN 'cleared' ELSE 'unavailable' END AS fileState
  FROM selected b CROSS JOIN bot_presence_evidence e ON e.batch_id=b.id WHERE e.kind='screen' AND b.state<>'discarded'
    AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id IN(e.id,e.clip_id))
),clips AS (
  SELECT c.id,b.id AS batchId,r.started AS "from",r.ended AS "to",c.started AS recordedAt,c.bytes,c.raw_until AS availableUntil,
    CASE WHEN r.expired THEN 'expired' WHEN c.state='running' THEN 'transcribing'
      WHEN c.state='pending' AND c.attempts>0 THEN 'retrying' ELSE c.state END AS processing,
    CASE WHEN c.raw_present=0 OR (c.state NOT IN ('writing','pending','running') AND COALESCE(c.raw_until,0)<=?) THEN 'cleared'
      WHEN b.state='discarded' OR r.started<>c.started OR r.ended<c.ended-1 OR
        EXISTS(SELECT 1 FROM bot_presence_clip_ranges other WHERE other.clip_id=c.id AND other.batch_id<>r.batch_id) THEN 'unavailable'
      WHEN c.state='writing' THEN 'writing' ELSE 'available' END AS fileState
  FROM selected b CROSS JOIN bot_presence_clip_ranges r ON r.batch_id=b.id CROSS JOIN bot_presence_clips c ON c.id=r.clip_id
    AND c.companion_id=b.companion_id AND c.room_id=b.conversation_id AND c.domain_id=b.domain_id
  WHERE NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id=c.id)
)`;
type RawBatch = {
  id: string;
  from: number;
  to: number;
  state: string;
  staged: number;
  attempted: number | null;
  due: number;
  preprocessing: number;
  lastDispatch: number | null;
  editable: number;
  canReview: number;
};
type Media = { kind: 'screen' | 'motion' | 'clip'; bytes: number };
export type ObservationOptions = {
  after?: BotPresenceObservationPage['nextPosition'];
  batchId?: string; offset?: number; limit?: number; filter?: BotPresenceObservationFilter;
  experiences?: boolean; from?: number; to?: number; order?: 'asc' | 'desc'; conversationKind?: BotPresenceObservation['conversationKind'];
};
type Totals = NonNullable<BotPresenceObservationPage['totals']>;
const noRecords: Totals = { screens: 0, motion: 0, clips: 0, utterances: 0, messages: 0, processingClips: 0 };

const scopeArgs = (scope: PresenceLearningScope, day: string) => [
  createHash('sha256')
    .update(JSON.stringify([scope.companionId, scope.securityDomainId]))
    .digest('hex'),
  scope.companionId,
  scope.companionId,
  scope.conversationId,
  scope.securityDomainId,
  day,
];

function presentBatch(row: RawBatch, midnight: number, now: number, quietUntil: number, foreground: boolean): BotPresenceObservationBatch {
  const base = { id: row.id, from: row.from, to: row.to, editable: !!row.editable, canReview: !!row.canReview };
  if (row.state === 'learned' || row.state === 'reviewed' || row.state === 'discarded' || row.state === 'invalid') return { ...base, stage: row.state };
  if (row.staged) return { ...base, stage: 'indexing', ...(row.state === 'pending' ? { eligibleAt: row.due } : {}) };
  if (row.state === 'running' && row.due > now) return { ...base, stage: 'organizing' };
  const due = row.state === 'open' ? Math.min(row.due, midnight) : row.due;
  const scheduledAt = Math.max(due, row.lastDispatch === null ? 0 : row.lastDispatch + 45 * minute);
  const eligibleAt = Math.max(scheduledAt, quietUntil);
  if (row.preprocessing) return { ...base, stage: 'preprocessing', eligibleAt };
  if (row.state === 'open' && due > now) return { ...base, stage: 'collecting', eligibleAt };
  if (!foreground && scheduledAt <= now && quietUntil > now) return { ...base, stage: 'waiting-for-idle', eligibleAt };
  return { ...base, stage: row.attempted !== null ? 'retrying' : 'queued', eligibleAt };
}

/** Read the existing journal within an active private-room authority. Reading does not lease,
 * requeue, or materialize any of the learning work or extend media retention. */
export class PresenceObservationReader {
  constructor(
    private readonly store: BotStore,
    private readonly file: (owner: string, id: string, kind: 'screen' | 'video') => string
  ) {}

  authorized(scope: PresenceLearningScope) {
    const room = this.store.getConversation(scope.conversationId);
    return (
      room?.kind === 'direct' &&
      !room.dissolvedAt &&
      room.securityDomainId === scope.securityDomainId &&
      room.memberIds.length === 2 &&
      !this.store.developmentDefaultCleanup()?.conversationIds.includes(room.id) &&
      room.memberIds.includes('user') &&
      room.memberIds.includes(scope.companionId) &&
      scope.companionId !== 'user'
    );
  }

  /** Read a small, already captured window, including open batches. Avoid
   * paging through the workbench's full-day totals on a foreground turn. */
  recent(scope: PresenceLearningScope, from: number, to: number, batchId?: string) {
    if (!this.authorized(scope)) return [];
    return this.store.taskTransaction(sql => sql.prepare(`${memoryBlockedCte}, batches AS MATERIALIZED (
      SELECT b.id,d.day,d.companion_id,d.conversation_id,d.domain_id FROM bot_presence_days d JOIN bot_presence_batches b ON b.day_id=d.id
      WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day BETWEEN ? AND ?
        AND b.kind='batch' AND b.state IN ('open','pending','running','invalid')
        AND b.started<=? AND b.ended>=? AND (? IS NULL OR b.id=?)
        AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=b.id)
    ), visual AS (
      SELECT e.id,b.id AS batch,e.clip_id AS recording,b.day,e.ended AS at,CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END AS kind,
        NULL AS text,edit.annotation,0 AS corrected
      FROM batches b CROSS JOIN bot_presence_evidence e ON e.batch_id=b.id
      ${observationEditJoins('b.id',"CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END",'e.id','e.clip_id')}
      WHERE e.kind='screen' AND e.state='ready' AND e.ended BETWEEN ? AND ? AND ${observationIncluded}
        AND e.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
        AND (e.clip_id IS NULL OR e.clip_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL))
      ORDER BY e.ended DESC LIMIT 16
    ), audio AS (
      SELECT t.id,b.id,t.clip_id,b.day,t.ended,'audio',substr(COALESCE(edit.correction,t.content),1,280),
        COALESCE(edit.annotation,parent_edit.annotation),edit.correction IS NOT NULL
      FROM batches b CROSS JOIN bot_presence_transcripts t ON t.batch_id=b.id
      CROSS JOIN bot_presence_clip_ranges r ON r.batch_id=b.id AND r.clip_id=t.clip_id AND r.expired=0
      CROSS JOIN bot_presence_clips c ON c.id=t.clip_id AND c.state='ready' AND c.companion_id=b.companion_id
        AND c.room_id=b.conversation_id AND c.domain_id=b.domain_id
      ${observationEditJoins('b.id',"'audio'",'t.id','t.clip_id')}
      WHERE t.ended BETWEEN ? AND ? AND ${observationIncluded}
        AND t.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
        AND t.clip_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
      ORDER BY t.ended DESC LIMIT 64
    ), pending AS (
      SELECT c.id,b.id,c.id,b.day,c.ended,'pending',NULL,NULL,0
      FROM batches b CROSS JOIN bot_presence_clip_ranges r ON r.batch_id=b.id
      CROSS JOIN bot_presence_clips c ON c.id=r.clip_id AND c.companion_id=b.companion_id
        AND c.room_id=b.conversation_id AND c.domain_id=b.domain_id
      ${observationEditJoins('b.id',"'clip'",'c.id','NULL')}
      WHERE c.ended BETWEEN ? AND ? AND c.state IN ('writing','pending','running') AND r.expired=0 AND ${observationIncluded}
        AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=c.id) ORDER BY c.ended DESC LIMIT 1
    ) SELECT * FROM visual UNION ALL SELECT * FROM audio UNION ALL SELECT * FROM pending`)
      .all(...scopeArgs(scope, localDay(from)), localDay(to), to, from, batchId ?? null, batchId ?? null,
        from, to, from, to, from, to) as RecentObservation[]);
  }

  reviewStatus(sql: BotTaskSql, scope: PresenceLearningScope, day: string, id: string) {
    if (!this.authorized(scope)) return;
    return sql.prepare(`${owned} SELECT b.review_requested_at,${canReview} AS canReview FROM owned b WHERE b.id=?`)
      .get(...scopeArgs(scope, day), id) as { review_requested_at: number | null; canReview: number } | undefined;
  }

  page(scope: PresenceLearningScope, day: string, options: ObservationOptions = {}): BotPresenceObservationPage {
    const offset = options.offset ?? 0,
      limit = options.limit ?? 30;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error('观察记录分页无效。');
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) throw Error('观察日期无效。');
    const date = new Date(day + 'T00:00:00'), start = date.getTime();
    const midnight = date.setDate(date.getDate() + 1);
    const from = Math.max(start, options.from ?? start), to = Math.min(midnight, options.to ?? midnight);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to) throw Error('观察时间范围无效。');
    const direction = options.order === 'asc' ? 'ASC' : 'DESC';
    // Seek past the last rendered item. New publications and withdrawals
    // above this boundary must not move a later page by one row.
    const after = options.experiences && !options.batchId ? options.after : undefined;
    const sign = direction === 'ASC' ? 1 : -1;
    const seek = after ? `AND (items."from"*${sign},items.kind,items.publication*${sign},items.id,items.batchId) > (?,?,?,?,?)` : '';
    const ordering = (alias: string) => `${alias}."from" ${direction},${alias}.kind,${alias}.publication ${direction},${alias}.id,${alias}.batchId`;
    const selectedSource = options.filter === 'message' && options.experiences ? options.conversationKind : undefined;
    const args = scopeArgs(scope, day);
    return this.store.taskTransaction((sql) => {
      if (!this.authorized(scope)) return { batches: [], items: [], totals: { ...noRecords } };
      const now = Date.now();
      const batches = sql
        .prepare(
          `${owned},recent AS (
        SELECT p.id,p.dispatched_at FROM bot_presence_batches p JOIN bot_presence_days d ON d.id=p.day_id
        WHERE d.companion_id=? AND p.kind='batch' AND p.dispatched_at>? ORDER BY p.dispatched_at DESC LIMIT 2)
        SELECT b.id,b.started AS "from",b.ended AS "to",b.state,b.staged,b.due,b.attempted,b.editable,${canReview} AS canReview,
        EXISTS(SELECT 1 FROM bot_presence_evidence e
          ${observationEditJoins('e.batch_id',"CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END",'e.id','e.clip_id')}
          WHERE e.batch_id=b.id AND e.state='writing' AND ${observationIncluded})
        OR EXISTS(SELECT 1 FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
          WHERE r.batch_id=b.id AND c.state IN ('writing','pending','running') AND NOT EXISTS(
            SELECT 1 FROM bot_presence_observation_edits x WHERE x.batch_id=b.id AND x.kind='clip' AND x.source_id=c.id AND x.excluded=1)) AS preprocessing,
        CASE WHEN b.resuming THEN NULL ELSE (SELECT MAX(p.dispatched_at) FROM recent p WHERE p.id<>b.id) END AS lastDispatch
        FROM owned b ORDER BY b.started DESC,b.id`
        )
        .all(...args, scope.companionId, now - 45 * minute) as RawBatch[];
      const timeline = options.experiences && !options.batchId
        ? experienceTimelineSql(sql, this.store, scope, { from, to, fromDay: day, toDay: day }) : undefined;
      // Published messages are the single source for the combined view. A
      // captured message keeps its editing association without a second row.
      // A next-day write of yesterday's review belongs to yesterday's rail.
      const messages = timeline ? `SELECT e.id,COALESCE(link.id,''),e.stamp,e.stamp,
          CASE WHEN e.journal IS NULL THEN 'message' ELSE 'journal' END,NULL,NULL,NULL,NULL,NULL,NULL,e.textBytes,NULL,
          e.room,e.source,e.scheduleStatus,e.journal,e.publication
        FROM (SELECT raw.*,min(?,max(?,raw.at)) AS stamp FROM (${timeline.query}) raw) e
        LEFT JOIN bot_presence_messages capture ON capture.message_id=e.id AND e.journal IS NULL
        LEFT JOIN selected link ON link.id=capture.batch_id AND link.state<>'discarded'`
        : `SELECT m.id,b.id,p.observed_at,p.observed_at,'message',NULL,NULL,NULL,NULL,NULL,NULL,octet_length(m.content),NULL,
            m.conversation_id,'direct',NULL,NULL,0
          FROM selected b CROSS JOIN bot_presence_messages p ON p.batch_id=b.id CROSS JOIN bot_messages m ON m.id=p.message_id
          WHERE b.state<>'discarded' AND m.conversation_id=? AND m.sender_id IN ('user',?) AND m.kind='message' AND m.status='sent'
            AND octet_length(m.content)>0 AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
            AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id=m.id)`;
      const rows = sql
        .prepare(
          `${owned}${mediaRows},raw_items(id,batchId,"from","to",kind,fileState,bytes,observations,recordingId,recordedAt,
          processing,textBytes,availableUntil,room,source,scheduleStatus,journal,publication) AS (
        SELECT id,batchId,"from","to",kind,fileState,bytes,observations,recordingId,NULL,NULL,0,NULL,NULL,NULL,NULL,NULL,0 FROM photos
        UNION ALL SELECT id,batchId,"from","to",'clip',fileState,bytes,NULL,id,recordedAt,processing,0,availableUntil,NULL,NULL,NULL,NULL,0 FROM clips
        UNION ALL SELECT t.id,b.id,t.started,t.ended,'audio',NULL,NULL,NULL,c.id,c.started,'ready',octet_length(t.content),NULL,NULL,NULL,NULL,NULL,0
          FROM selected b CROSS JOIN bot_presence_transcripts t ON t.batch_id=b.id CROSS JOIN bot_presence_clips c ON c.id=t.clip_id
            AND c.companion_id=b.companion_id AND c.room_id=b.conversation_id AND c.domain_id=b.domain_id
          WHERE b.state<>'discarded' AND NOT EXISTS(SELECT 1 FROM blocked WHERE blocked.id IN(t.id,c.id))
        UNION ALL ${messages}
      ),items AS MATERIALIZED (SELECT * FROM raw_items WHERE "from"<? AND ("to">? OR "from">=?)
      ),totals AS (SELECT json_object('screens',count(*) FILTER(WHERE kind='screen'),'motion',count(*) FILTER(WHERE kind='motion'),
        'clips',count(*) FILTER(WHERE kind='clip'),'utterances',count(*) FILTER(WHERE kind='audio'),'messages',count(*) FILTER(WHERE kind='message'),
        ${options.experiences ? `'directMessages',count(*) FILTER(WHERE kind='message' AND source='direct'),
        'peerMessages',count(*) FILTER(WHERE kind='message' AND source='peer'),
        'groupMessages',count(*) FILTER(WHERE kind='message' AND source='group'),
        'scheduleEvents',count(*) FILTER(WHERE source='schedule'),'journals',count(*) FILTER(WHERE kind='journal'),` : ''}
        'processingClips',count(*) FILTER(WHERE kind='clip' AND processing IN ('writing','pending','transcribing','retrying'))) AS tally FROM items),
      candidate AS MATERIALIZED (SELECT * FROM items WHERE (? IS NULL OR kind=? OR (?='visual' AND kind IN ('screen','motion')))
        AND (? IS NULL OR source=?) ${seek} ORDER BY ${ordering('items')} LIMIT ? OFFSET ?),
      page AS (SELECT candidate.*,row_number() OVER timeline AS ordinal,
        sum(textBytes+COALESCE(octet_length(e.annotation),0)+COALESCE(octet_length(e.correction),0)) OVER timeline AS pageBytes FROM candidate
        LEFT JOIN bot_presence_observation_edits e ON e.batch_id=candidate.batchId AND e.source_id=candidate.id AND e.kind=candidate.kind
        WINDOW timeline AS (ORDER BY ${ordering('candidate')} ROWS UNBOUNDED PRECEDING))
      SELECT totals.tally,(SELECT count(*) FROM candidate) AS candidates,p.publication,
        p.id,p.batchId,p."from",p."to",p.kind,edit.revision,edit.annotation,edit.correction,
        COALESCE(edit.excluded,0) AS ownExclusion,COALESCE(parent_edit.excluded,0) AND p.kind<>'clip' AS inheritedExclusion,
        CASE p.kind WHEN 'clip' THEN json_object('recordingId',p.id,'recordedAt',p.recordedAt,'fileState',p.fileState,'processing',p.processing,'bytes',p.bytes,
            'availableUntil',CASE WHEN p.fileState='available' THEN p.availableUntil END)
          WHEN 'journal' THEN json_object('journalKind',p.journal,'sourceEventId',p.id,'conversationId',c.id,
            'conversationTitle',c.title,'conversationKind',p.source)
          WHEN 'message' THEN ${options.experiences ? `json_object('sender',m.sender_name,'senderId',m.sender_id,
            'text',CASE WHEN p.textBytes>0 THEN m.content END,'attachmentCount',CASE WHEN m.status='sent' THEN json_array_length(m.attachments_json) ELSE 0 END,
            'conversationId',c.id,'conversationTitle',COALESCE(json_extract(s.payload_json,'$.scheduleTitle'),c.title),
            'conversationKind',p.source,'scheduleStatus',p.scheduleStatus)` : "json_object('text',m.content,'sender',m.sender_name)"}
          WHEN 'audio' THEN json_object('recordingId',p.recordingId,'recordedAt',p.recordedAt,'startSeconds',t.start_seconds,'endSeconds',t.end_seconds,
            'text',t.content,'processing',p.processing)
          ELSE json_object('fileState',p.fileState,'bytes',p.bytes,'observations',p.observations,'recordingId',p.recordingId) END AS detail
      FROM totals LEFT JOIN page p ON p.ordinal<=? AND (p.ordinal=1 OR p.pageBytes<=?)
        LEFT JOIN bot_messages m ON p.kind='message' AND m.id=p.id
        LEFT JOIN bot_conversations c ON c.id=p.room
        LEFT JOIN bot_inbox s ON p.source='schedule' AND s.id=m.event_id AND s.reply_message_id=m.id
        LEFT JOIN bot_presence_transcripts t ON p.kind='audio' AND t.id=p.id
        ${observationEditJoins('p.batchId','p.kind','p.id','p.recordingId')} ORDER BY p.ordinal`
        )
        .all(
          ...args,
          options.batchId ?? null,
          options.batchId ?? null,
          now,
          ...(timeline ? [midnight - 1, start, ...timeline.args] : [scope.conversationId, scope.companionId]),
          to, from, from,
          options.filter ?? null, options.filter ?? null, options.filter ?? null,
          selectedSource ?? null, selectedSource ?? null,
          ...(after ? [after.at*sign, after.kind, after.publication*sign, after.id, after.batchId] : []),
          limit + 1,
          after ? 0 : offset,
          limit,
          BOT_MEDIA_TEXT_PAGE_MAX_BYTES
        ) as { tally: string; id: string|null; batchId: string; from: number; to: number; kind: BotPresenceObservation['kind']; detail: string;
          publication:number;candidates:number;
          revision:number|null;annotation:string|null;correction:string|null;ownExclusion:number;inheritedExclusion:number }[];
      // SQLite's octet_length(column) uses the record header. Only the selected page's
      // text bodies are fetched; a single long message can still be read in full.
      const totals = JSON.parse(rows[0]!.tally) as Totals;
      const last = rows.at(-1)!;
      const more = last.id !== null && last.candidates > rows.length;
      const items = rows.flatMap(({ id, batchId, from, to, kind, detail,revision,annotation,correction,ownExclusion,inheritedExclusion }) => {
        if (id===null) return [];
        const fields = JSON.parse(detail) as Partial<BotPresenceObservation>;
        if (kind === 'journal' && fields.sourceEventId)
          fields.noteId = createHash('sha256').update(fields.sourceEventId).digest('hex');
        if (!fields.availableUntil) delete fields.availableUntil;
        if (!fields.recordingId) delete fields.recordingId;
        if (!fields.scheduleStatus) delete fields.scheduleStatus;
        return [{ id, batchId, from, to, kind, ...fields,
          ...(revision ? {editRevision:revision}:{}),...(annotation ? {annotation}:{}),
          ...(correction ? {corrected:true,originalText:fields.text??'',text:correction}:{}),
          ...(ownExclusion||inheritedExclusion ? {excluded:true}:{}),...(inheritedExclusion?{inheritedExclusion:true}:{}) }];
      });
      const quietUntil = companionQuietUntil(this.store, scope.companionId);
      const foreground = quietUntil > now && this.store.hasForegroundWork(scope.companionId);
      return {
        batches: batches.map((b) => presentBatch(b, midnight, now, quietUntil, foreground)),
        items,
        totals,
        nextOffset: more ? offset + items.length : undefined,
        ...(timeline && more && last.id && { nextPosition: {
          at: last.from, kind: last.kind, publication: last.publication, id: last.id, batchId: last.batchId,
        } }),
      };
    });
  }

  private mediaEntry(scope: PresenceLearningScope, day: string, id: string) {
    return this.store.taskTransaction((sql) => {
      if (!this.authorized(scope)) return;
      return sql
        .prepare(
          `${owned}${mediaRows}
        SELECT kind,bytes FROM photos WHERE id=? AND fileState='available'
        UNION ALL SELECT 'clip',bytes FROM clips WHERE id=? AND fileState='available' LIMIT 1`
        )
        .get(...scopeArgs(scope, day), null, null, Date.now(), id, id) as Media | undefined;
    });
  }

  async media(scope: PresenceLearningScope, day: string, id: string): Promise<BotPresenceObservationMedia | undefined> {
    if (!/^[a-f0-9-]{36}$/u.test(id)) return;
    const entry = this.mediaEntry(scope, day, id);
    if (!entry || entry.bytes < 1 || entry.bytes > BOT_PRESENCE_MAX_CLIP_BYTES) return;
    const video = entry.kind === 'clip';
    const file = this.file(scope.companionId, id, video ? 'video' : 'screen');
    let data: Buffer;
    try {
      const handle = await open(file, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size !== entry.bytes) return;
        data = Buffer.alloc(entry.bytes);
        let position = 0;
        while (position < data.length) {
          const { bytesRead } = await handle.read(data, position, data.length - position, position);
          if (!bytesRead) return;
          position += bytesRead;
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      throw error;
    }
    const current = this.mediaEntry(scope, day, id);
    if (current?.kind !== entry.kind || current.bytes !== entry.bytes) return;
    return { mimeType: video ? 'video/webm' : 'image/jpeg', bytes: data };
  }
}
