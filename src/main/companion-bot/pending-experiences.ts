import { experienceBatchKey, experienceBatchSize, experienceDay } from './experience-queue';
import { maintenanceDomain, maintenanceOwner } from './memory-maintenance-store';
import type { BotMemoryScope } from './memory-service';
import { eventMemoryScope } from './memory-thread';
import type { PresenceLearningStore } from './presence-learning-store';
import { observationEditJoins, observationIncluded } from './presence-observation-edits';
import { memoryBlockedSources, type BotStore, type BotTaskSql } from './store';
import type { BotEvent } from './types';

type Window = {from?:number; to?:number; limit?:number};
type ReadWindow = Window & {id?:string; source?:'chat'|'schedule'};
export type PendingPeriod = {
  id:string; kind:'presence'|'conversation'; status:'open'|'queued'|'running'|'invalid';
  day:string; from:number; to:number; canRequest:boolean;
  messages:number; schedules:number; screens:number; audio:number; clips:number;
};
export type PendingExperienceRow = {
  id:string; eventId:string; at:number; role:'user'|'self'|'schedule'; text:string; clipped:boolean;
};
type Ref = Pick<PendingExperienceRow,'id'|'eventId'|'at'|'role'> & {
  batch:string|null; day:string; source:'presence'|'conversation'|'live'; status:PendingPeriod['status'];
  publication:number;
};
type Page = {period:PendingPeriod; refs:Ref[]; events:string[]};
type Catalog = {pages:Page[]; enabled:boolean; truncated:boolean};
const absent = ():Catalog => ({pages:[],enabled:false,truncated:false});
const refLimit = 1024;
const cap = (value:number|undefined, max:number) => Number.isSafeInteger(value) ? Math.max(1,Math.min(value!,max)) : max;
const sensitive = /(?:password|api[-_]?key|token|密钥|密码|验证码)\s*(?:[:=：]|是)|\b(?:sk-|Bearer\s|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}|data:(?:image|audio|video)\//iu;
export const pendingExperienceSensitive = (text:string) => sensitive.test(text);

// Unlike the workbench's multi-room calendar, these queries never admit another
// audience. The same cutoff, ownership and withdrawal checks apply to metadata,
// readback and early review. The source stays readable during a staged
// write, until VCP confirms indexing. Draft contents are never selected.
const owned = `WITH audience(domain_key,companion_id,room,domain,revision,cutoff,stamp,first,last,presence) AS (VALUES(?,?,?,?,?,?,?,?,?,?)),
  ${memoryBlockedSources}, batches AS MATERIALIZED (
    SELECT b.id,d.day,CASE WHEN b.state='pending' THEN 'queued' ELSE b.state END status
    FROM audience a CROSS JOIN bot_presence_days d ON d.companion_id=a.companion_id AND d.conversation_id=a.room
      AND d.domain_id=a.domain AND d.day BETWEEN a.first AND a.last
    CROSS JOIN bot_presence_batches b ON b.day_id=d.id AND b.kind='batch'
    WHERE b.state IN ('open','pending','running','invalid') AND b.started<=a.stamp
      AND (a.presence IS NULL OR b.id=a.presence)
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=b.id)
  )`;

// A pending chat belongs to exactly one queue. If desktop observation owns
// either side, the chat writer skips that turn. Never present its excluded,
// already processed or expired evidence a second time via the chat queue.
const messageRefs = (withChanges:boolean, exact?:ReadWindow, narrowed=false) => `${owned}, pending AS (
    SELECT e.event_id, e.day, min(a.stamp,e.at) at, e.batch,
      CASE WHEN r.sequence<a.cutoff AND e.at<=a.stamp THEN 'conversation' ELSE 'live' END source,
      CASE WHEN e.batch IS NULL THEN 'open' WHEN w.lease IS NULL THEN 'queued' ELSE 'running' END status,
      ${narrowed && exact ? "json_extract(candidate.value,'$.message')" : 'NULL'} AS message_id
    FROM audience a ${narrowed ? 'CROSS JOIN json_each(?) candidate' : ''}
    CROSS JOIN bot_experience_events e ON e.companion_id=a.companion_id AND e.conversation_id=a.room
      ${narrowed ? "AND e.event_id=json_extract(candidate.value,'$.id')" : ''}
      AND e.domain=a.domain AND e.day BETWEEN a.first AND a.last
    JOIN bot_inbox origin ON origin.id=e.event_id
    JOIN bot_history_projection r ON r.message_id=origin.reply_message_id
    LEFT JOIN bot_experience_journals j ON j.id=e.batch
    LEFT JOIN bot_experience_work w ON w.journal_id=j.id
    WHERE a.presence IS NULL AND (e.batch IS NULL OR (j.companion_id=a.companion_id AND j.conversation_id=a.room AND j.domain=a.domain
      AND j.revision=a.revision AND j.status IN ('running','writing') AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=e.batch)))
    UNION ALL
    SELECT i.id,date(p.timestamp/1000,'unixepoch','localtime'),p.timestamp,NULL,'live','open',i.source_record_id
    FROM audience a CROSS JOIN bot_inbox i ON i.conversation_id=a.room AND i.status IN ('queued','running')
    JOIN bot_history_projection p ON p.message_id=i.source_record_id
    WHERE a.presence IS NULL AND p.sequence<a.cutoff AND date(p.timestamp/1000,'unixepoch','localtime') BETWEEN a.first AND a.last
    UNION ALL
    SELECT i.id,b.day,m.observed_at,b.id,'presence',b.status,m.message_id
    FROM batches b CROSS JOIN bot_presence_messages m ON m.batch_id=b.id
    JOIN bot_inbox i ON i.source_record_id=m.message_id OR i.reply_message_id=m.message_id
    ${observationEditJoins('m.batch_id',"'message'",'m.message_id','NULL')}
    WHERE ${observationIncluded}
  )
  SELECT m.id,i.id eventId,n.day,n.source,n.status,n.batch,p.sequence publication,
    CASE WHEN n.source='presence' THEN n.at ELSE p.timestamp END AS at,
    CASE WHEN i.source='schedule' THEN 'schedule' WHEN m.sender_id='user' THEN 'user' ELSE 'self' END AS role
  FROM audience a CROSS JOIN pending n CROSS JOIN bot_inbox i ON i.id=n.event_id
  CROSS JOIN bot_messages m ON m.id IN (i.source_record_id,i.reply_message_id) AND (n.message_id IS NULL OR m.id=n.message_id)
  JOIN bot_history_projection p ON p.message_id=m.id AND p.conversation_id=a.room AND p.sequence<a.cutoff AND p.timestamp<=a.stamp
  WHERE i.conversation_id=a.room AND i.companion_id=a.companion_id AND i.domain_id=a.domain AND i.acl_revision=a.revision
    AND ${exact ? "(CASE WHEN n.source='presence' THEN n.at ELSE p.timestamp END)" : 'n.at'} BETWEEN ? AND ?
    ${exact?.source==='chat' ? "AND i.source='user'" : exact?.source==='schedule' ? "AND i.source='schedule'" : ''}
    AND i.kind='message' AND (n.source<>'conversation' OR i.status='done')
    AND (i.source='user' AND i.sender_id='user' AND i.source_instance_id='worldlinebox' OR
      i.source='schedule' AND i.source_instance_id='companion-schedule' AND i.status='done' AND m.id=i.reply_message_id)
    AND m.conversation_id=a.room AND m.sender_id IN ('user',a.companion_id)
    AND m.kind='message' AND m.status='sent' AND octet_length(m.content)>0 AND n.at<=a.stamp
    AND NOT EXISTS(SELECT 1 FROM bot_metadata o WHERE o.key='message-origin:'||i.source_record_id)
    AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
    AND (n.source='presence' OR NOT EXISTS(SELECT 1 FROM bot_presence_messages x WHERE x.message_id IN(i.source_record_id,i.reply_message_id)))
    AND i.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
    AND i.source_record_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
    AND i.reply_message_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM bot_diary_entries d WHERE d.event_id=i.id AND d.companion_id=a.companion_id
      AND d.conversation_id=a.room AND d.domain=a.domain AND d.status IN ('indexed','withdrawn'))
    AND NOT EXISTS(SELECT 1 FROM bot_diary_entry_sources s WHERE s.domain_key=a.domain_key
      AND s.source_id IN(i.id,i.source_record_id,i.reply_message_id))
    AND NOT EXISTS(SELECT 1 FROM bot_experience_sources s JOIN bot_experience_journals j ON j.id=s.journal_id
      WHERE s.domain_key=a.domain_key AND s.source_id=i.id AND j.status='indexed')
    ${withChanges ? `AND NOT EXISTS(SELECT 1 FROM bot_maintenance_changes c
      JOIN bot_metadata input ON input.key='native-memory-write-input:'||c.change_id WHERE c.owner_key=?
      AND c.change_id>=i.id||':' AND c.change_id<i.id||':'||char(65535))` : ''}
  ORDER BY ${exact?'p.sequence DESC':'n.at DESC,i.id DESC,p.sequence DESC'} LIMIT ${refLimit+1}`;

// Large backlogs can otherwise run all the authorization subqueries on every
// publication before SQLite sorts the page. Narrow only the settled branch,
// in its final order. A read is ordered by publication, not by settlement.
function candidates(sql:BotTaskSql, scope:BotMemoryScope, stamp:number, cutoff:number,
  start:number, end:number, candidateLimit:number, exact?:ReadWindow) {
  const {companionId,conversationId,securityDomainId}=scope;
  const owner=[companionId,conversationId,securityDomainId,experienceDay(start),experienceDay(end)];
  const belongs='e.companion_id=? AND e.conversation_id=? AND e.domain=? AND e.day BETWEEN ? AND ?';
  if (!sql.prepare(`SELECT 1 FROM bot_experience_events e WHERE ${belongs} LIMIT 1 OFFSET ${refLimit}`).get(...owner)) return;
  if (!exact) return sql.prepare(`SELECT e.event_id id FROM bot_experience_events e WHERE ${belongs}
    AND min(?,e.at) BETWEEN ? AND ? ORDER BY min(?,e.at) DESC,e.event_id DESC LIMIT ${candidateLimit}`)
    .all(...owner,stamp,start,end,stamp);
  const projection=`p.conversation_id=? AND p.sequence<? AND p.timestamp BETWEEN ? AND ?`;
  if (exact.source==='schedule') return sql.prepare(`SELECT i.id,p.message_id message FROM bot_inbox i
    CROSS JOIN bot_history_projection p ON p.message_id=i.reply_message_id
    WHERE i.conversation_id=? AND i.companion_id=? AND i.source='schedule' AND ${projection}
    ORDER BY p.sequence DESC LIMIT ${candidateLimit}`).all(conversationId,companionId,conversationId,cutoff,start,end);
  // Drive this join from the room's publication cursor. Filtering the inbox by
  // room here would make SQLite scan that room again for every publication.
  // messageRefs applies the full inbox ownership check to all candidates.
  return sql.prepare(`SELECT i.id,p.message_id message FROM bot_history_projection p
    CROSS JOIN bot_inbox i ON (i.source_record_id=p.message_id OR i.reply_message_id=p.message_id)
    WHERE ${projection} AND i.companion_id=?
      ${exact.source==='chat' ? "AND i.source='user'" : ''}
    ORDER BY p.sequence DESC LIMIT ${candidateLimit}`).all(conversationId,cutoff,start,end,companionId);
}

const mediaStats = `${owned}, samples(batch,at,kind) AS (
    SELECT b.id,e.ended,'screen' FROM batches b CROSS JOIN bot_presence_evidence e ON e.batch_id=b.id
      ${observationEditJoins('b.id',"CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END",'e.id','e.clip_id')}
    WHERE e.kind='screen' AND e.state='ready' AND ${observationIncluded}
      AND e.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
      AND (e.clip_id IS NULL OR e.clip_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL))
    UNION ALL
    SELECT b.id,t.ended,'audio' FROM audience a CROSS JOIN batches b CROSS JOIN bot_presence_transcripts t ON t.batch_id=b.id
    JOIN bot_presence_clip_ranges r ON r.batch_id=b.id AND r.clip_id=t.clip_id AND r.expired=0
    JOIN bot_presence_clips c ON c.id=t.clip_id AND c.state='ready' AND c.companion_id=a.companion_id
      AND c.room_id=a.room AND c.domain_id=a.domain
      ${observationEditJoins('b.id',"'audio'",'t.id','t.clip_id')}
    WHERE ${observationIncluded} AND t.id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
      AND t.clip_id NOT IN (SELECT id FROM blocked WHERE id IS NOT NULL)
    UNION ALL
    SELECT b.id,c.ended,'clip' FROM audience a CROSS JOIN batches b CROSS JOIN bot_presence_clip_ranges r ON r.batch_id=b.id
    JOIN bot_presence_clips c ON c.id=r.clip_id AND c.companion_id=a.companion_id AND c.room_id=a.room AND c.domain_id=a.domain
      ${observationEditJoins('b.id',"'clip'",'c.id','NULL')}
    WHERE c.state IN ('pending','running') AND c.raw_present=1 AND r.expired=0 AND ${observationIncluded}
      AND NOT EXISTS(SELECT 1 FROM blocked WHERE id=c.id)
  ) SELECT b.id,b.day,b.status,min(s.at) AS "from",max(s.at) AS "to",sum(s.kind='screen') screens,
    sum(s.kind='audio') audio,sum(s.kind='clip') clips
    FROM batches b JOIN samples s ON s.batch=b.id WHERE s.at BETWEEN ? AND ? GROUP BY b.id`;

/** The caller supplies the actual current turn, never a model-selected room.
 * Every call reconstructs its own authorized page; an old id grants no access. */
export class PendingExperiences {
  constructor(private readonly store:BotStore, private readonly journal:PresenceLearningStore,
    private readonly enabled?:(scope:BotMemoryScope)=>boolean) {}

  private catalog(sql:BotTaskSql, event:BotEvent, window:ReadWindow, directRead=false):Catalog {
    const live=this.store.getEvent(event.id);
    const {companionId,conversationId,securityDomainId}=event, scope={companionId,conversationId,securityDomainId};
    const room=this.store.getConversation(conversationId), owner=this.store.getCompanion(companionId);
    if (!live || !['running','queued'].includes(live.status) || live.conversationId!==conversationId ||
      live.companionId!==companionId || live.securityDomainId!==securityDomainId || live.sourceMessageRecordId!==event.sourceMessageRecordId ||
      live.source!=='user' || live.senderId!=='user' || live.sourceInstanceId!=='worldlinebox' || eventMemoryScope(live) ||
      this.store.getMetadata('message-origin:'+live.sourceMessageRecordId) || !owner?.enabled || owner.linked ||
      room?.kind!=='direct' || room.meeting || room.dissolvedAt || room.revision!==live.aclRevision ||
      room.securityDomainId!==securityDomainId || room.audienceScopeId!==live.audienceScopeId || room.memberIds.length!==2 ||
      !room.memberIds.includes('user') || !room.memberIds.includes(companionId) ||
      this.store.developmentDefaultCleanup()?.conversationIds.includes(room.id) ||
      this.store.withdrawnIn(companionId,securityDomainId,[live.id,live.sourceMessageRecordId]).size) return absent();
    const cutoff=sql.prepare('SELECT sequence FROM bot_history_projection WHERE message_id=? AND conversation_id=?')
      .get(live.sourceMessageRecordId,room.id) as {sequence:number}|undefined;
    // A bounded overview scopes the page to complete exchanges settled inside
    // its window. Repeat that window on lookup, even if the caller narrows the
    // evidence range further. Bounds alone never authorize a page.
    const stamp=Date.parse(live.receivedAt);
    const bounds=window.id && /^experience-[a-f0-9]{64}-(\d{1,15})-(\d{1,15})$/u.exec(window.id);
    const start=bounds ? Number(bounds[1]) : window.id ? 0 : window.from??0;
    const end=bounds ? Math.min(stamp,Number(bounds[2])) : window.id ? stamp : Math.min(stamp,window.to??stamp);
    const from=Math.max(start,window.from??0), to=Math.min(end,window.to??stamp);
    if (!cutoff || ![start,end,from,to].every(Number.isSafeInteger) || start<0 || from>to) return absent();

    const key=maintenanceOwner(scope);
    const exists=(table:string)=>!!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    const enabled=(!exists('bot_maintenance_settings') || !sql.prepare(`SELECT 1 FROM bot_maintenance_settings
      WHERE owner_key=? AND json_extract(settings_json,'$.enabled')=0`).get(key)) && (this.enabled?.(scope)??true);
    const presence=window.id && !window.id.startsWith('experience-') && !window.id.startsWith('live-') ? window.id : null;
    const args=[maintenanceDomain(scope),companionId,room.id,securityDomainId,room.revision,cutoff.sequence,stamp,
      experienceDay(start),experienceDay(end),presence];
    const changes=exists('bot_maintenance_changes');
    // A time-only lookup filters before the row cap so later publications
    // cannot displace a requested earlier window or a lone schedule result.
    const exact=directRead?window:undefined;
    const query=(ids?:unknown[])=>sql.prepare(messageRefs(changes,exact,!!ids))
      .all(...args,...(ids?[JSON.stringify(ids)]:[]),start,end,...(changes?[key]:[])) as Ref[];
    // Widen once after bulk exclusions. If even that page has holes, apply
    // the original query to all remaining references within the time window.
    const lookup=()=>{
      if (!presence) for (const limit of [refLimit+512,refLimit*6]) {
        const ids=candidates(sql,scope,stamp,cutoff.sequence,start,end,limit,exact);
        if (!ids) break;
        const rows=query(ids);
        if (ids.length<limit || rows.length>refLimit) return rows;
      }
      return query();
    };
    const refs=lookup();
    const stats=directRead ? [] : sql.prepare(mediaStats).all(...args,from,to) as Omit<PendingPeriod,'messages'|'schedules'|'kind'|'canRequest'>[];
    const pages=new Map<string,Page>();
    for (const row of stats) pages.set(row.id,{period:{...row,kind:'presence',messages:0,schedules:0,
      canRequest:enabled && (row.status==='open' || row.status==='invalid')},refs:[],events:[]});

    // A page identity covers whole completed exchanges, even when a time
    // filter hides one side. Registration must use those exact references.
    const fresh=new Map<string,string[]>();
    for (const row of refs.slice(0,refLimit)) {
      const {day,status,source,at}=row;
      const kind=source==='presence'?'presence':'conversation';
      const events=fresh.get(day)??[];
      let group=row.batch;
      if (!group && source==='live') group='live-'+row.eventId;
      if (!group) {
        if (events.at(-1)!==row.eventId) events.push(row.eventId);
        fresh.set(day,events);
        group=day+'-'+Math.floor((events.length-1)/experienceBatchSize);
      }
      let page=pages.get(group);
      if (!page) {
        page={period:{id:group,kind,day,status,from:Infinity,to:-Infinity,
          canRequest:enabled && source!=='live' && (status==='open' || status==='invalid'),
          messages:0,schedules:0,screens:0,audio:0,clips:0},refs:[],events:[]};
        pages.set(group,page);
      }
      if (source==='conversation' && !row.batch && page.events.at(-1)!==row.eventId) page.events.push(row.eventId);
      if (at<from || at>to) continue;
      page.refs.push(row);
      const period=page.period;
      period.from=Math.min(period.from,at);
      period.to=Math.max(period.to,at);
      if (row.role==='schedule') period.schedules++;
      else period.messages++;
    }
    const items=[...pages.values()].filter(p=>p.period.from<=p.period.to);
    for (const page of items) {
      if (page.events.length) page.period.id=experienceBatchKey(scope,page.period.day,page.events.reverse());
      if (!directRead && (bounds || start!==0 || end!==stamp) && page.period.id.startsWith('experience-'))
        page.period.id+='-'+start+'-'+end;
      page.refs.sort((a,b)=>b.publication-a.publication);
    }
    return {pages:items.sort((a,b)=>b.period.to-a.period.to || a.period.id.localeCompare(b.period.id)),enabled,truncated:refs.length>refLimit};
  }

  list(event:BotEvent, options:Window={}) {
    return this.store.taskTransaction(sql=>{
      const {pages,truncated}=this.catalog(sql,event,options), limit=cap(options.limit,16);
      return {items:pages.slice(0,limit).map(p=>p.period),hasMore:truncated||pages.length>limit};
    });
  }

  read(event:BotEvent, options:ReadWindow={}) {
    return this.store.taskTransaction(sql=>{
      const {pages,truncated}=this.catalog(sql,event,options,options.id===undefined);
      const page=pages.find(p=>p.period.id===options.id);
      const refs=options.id===undefined ? pages.flatMap(p=>p.refs).sort((a,b)=>b.publication-a.publication) : page?.refs??[];
      const items:PendingExperienceRow[]=[], limit=cap(options.limit,12);
      const content=sql.prepare('SELECT substr(content,1,401) AS text FROM bot_messages WHERE id=? AND conversation_id=?');
      let hasMore=truncated;
      for (const {id,eventId,at,role} of refs) {
        if (options.source && (role==='schedule')!==(options.source==='schedule')) continue;
        const row=content.get(id,event.conversationId) as {text:string}|undefined;
        if (!row?.text.trim() || pendingExperienceSensitive(row.text)) continue;
        if (items.length>=limit) {hasMore=true; break;}
        const text=row.text.slice(0,400).replace(/[\uD800-\uDBFF]$/u,'');
        items.push({id,eventId,at,role,text,clipped:row.text.length>text.length});
      }
      return {period:page?.period,items:items.reverse(),hasMore};
    });
  }

  request(event:BotEvent,id:string) {
    return this.store.taskTransaction(sql=>{
      const {pages,enabled}=this.catalog(sql,event,{id});
      const page=pages.find(p=>p.period.id===id);
      if (!page) return {id,period:undefined,status:'unavailable' as const};
      const {period}=page;
      if (!enabled) return {id,period,status:'disabled' as const};
      if (!period.canRequest) return {id,period,status:period.status==='open'?'unavailable' as const:'already-queued' as const};
      const {companionId,conversationId,securityDomainId}=event, scope={companionId,conversationId,securityDomainId};
      const queued=period.kind==='presence' ? this.journal.requestReview(scope,period.day,id) :
        this.store.experiences.requestReview(scope,period.day,page.events);
      return {id,period,status:queued?'queued' as const:'already-queued' as const};
    });
  }
}
