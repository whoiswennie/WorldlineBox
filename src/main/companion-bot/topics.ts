import { createHash } from 'node:crypto';
import type { BotChatRuntime, BotNativeTopic, BotTopicListMode } from '../../shared/companion-bot-topics';
import type { BotEvent } from './types';
import type { BotStore } from './store';
import {botContextIsNewer,botNativeContextSchema,type BotNativeContext} from '../../shared/companion-native-context';
import type { BotNativeTopicState } from '../../shared/companion-native-topics';

type TopicRow = { id: string; conversation_id: string; acl_revision: number; title: string; created_at: string; updated_at: string;activity_at?:string;pinned?:number;favorite?:number;rename_pending?:number };
export interface BotTopicTitleSync {topic_id:string;conversation_id:string;native_lane_id:string;companion_id:string;revision:number;title:string}
export interface BotGuidance { message_id: string; event_id: string; conversation_id: string; text: string; status: string; error?: string }
export interface BotAssignmentTopic { topicId?: string; newTopic?: boolean; topicTitle?: string }
// Reconnection releases the lease, but the same event still owns its topic.
// Never attach to a queued message that hasn't started its first attempt.
const activeTurnSql = `i.status IN ('running','queued') AND (i.status='running' OR
  (i.source='user' AND i.attempts>0 AND t.topic_id IS NOT NULL
   AND EXISTS(SELECT 1 FROM bot_conversations room WHERE room.id=i.conversation_id AND room.kind='direct')))`;
const topic = (row: TopicRow): BotNativeTopic => ({ id: row.id, conversationId: row.conversation_id, title: row.title, createdAt: row.created_at, updatedAt: row.activity_at||row.updated_at,pinned:!!row.pinned,favorite:!!row.favorite,renamePending:!!row.rename_pending });
const short = (text: string) => Array.from(text.trim().replace(/\s+/gu, ' ')).slice(0, 60).join('') || '新话题';

/** Deterministic topic routing: explicit selection and current-topic follow-ups
 * choose a native Session. No application model classifies or rewrites messages. */
export class BotTopics {
  private fileKey(event:BotEvent,id:string):string{return 'native-file:'+this.lane(event)+':'+id;}
  private fileCursorKey(event:BotEvent):string{return 'native-file-cursor:'+this.lane(event);}
  private fileIds(prompt:string):string[]{try{const value=JSON.parse(prompt) as {files?:Array<{id?:unknown}>};return Array.isArray(value.files)?value.files.flatMap(file=>typeof file?.id==='string'?[file.id]:[]):[];}catch{return[];}}
  /** Topic membership selects candidates; the media service still applies the
   * current recipient's grants and withdrawals. Receipts belong to one native
   * Session, so another companion joining this topic gets its own bootstrap. */
  inputAttachmentIds(event:BotEvent):string[]{
    const selected=this.reference(event.id);if(!selected)return this.store.getMessage(event.sourceMessageRecordId)?.attachments?.map(file=>file.id)??[];
    return this.store.taskTransaction(sql=>{
      const cursorKey=this.fileCursorKey(event);let saved=this.store.getMetadata(cursorKey);
      if(saved===undefined){
        let through=0;
        // One-time upgrade of existing Sessions: previously frozen, acknowledged
        // envelopes are authoritative. Never mutate or resend those requests.
        const prior=sql.prepare(`SELECT m.value,source.sequence AS source_sequence FROM bot_topic_events t JOIN bot_inbox i ON i.id=t.event_id
          JOIN bot_metadata m ON m.key='native-input:'||i.id JOIN bot_messages source ON source.id=i.source_record_id
          WHERE t.topic_id=? AND i.companion_id=? AND i.sequence<? AND i.dsh_event_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM bot_retired_memory_events r WHERE r.event_id=i.id)
          AND COALESCE((SELECT value FROM bot_metadata WHERE key='native-input-committed:'||i.id),CASE WHEN i.status='done' THEN '1' ELSE '0' END)='1'`)
          .all(selected.id,event.companionId,event.sequence) as Array<{value:string;source_sequence:number}>;
        for(const row of prior){const context=JSON.parse(row.value) as {prompt:string};for(const id of this.fileIds(context.prompt))this.store.setMetadata(this.fileKey(event,id),'1');through=Math.max(through,row.source_sequence);}
        const guidance=sql.prepare(`SELECT g.text FROM bot_guidance g JOIN bot_topic_events t ON t.event_id=g.event_id JOIN bot_inbox i ON i.id=g.event_id
          JOIN bot_messages m ON m.id=g.message_id WHERE t.topic_id=? AND i.companion_id=? AND g.status='accepted' AND m.sequence<=?
          AND NOT EXISTS(SELECT 1 FROM bot_retired_memory_events r WHERE r.event_id=i.id)`)
          .all(selected.id,event.companionId,event.sourceMessageSequence) as Array<{text:string}>;
        for(const row of guidance)for(const id of this.fileIds(row.text))this.store.setMetadata(this.fileKey(event,id),'1');
        saved=String(through);this.store.setMetadata(cursorKey,saved);
      }
      const rows=sql.prepare(`WITH events AS (
        SELECT i.id,i.source_record_id,i.reply_message_id,i.companion_id,i.dsh_event_id,i.status FROM bot_topic_events t JOIN bot_inbox i ON i.id=t.event_id WHERE t.topic_id=?),
        sources(id) AS (SELECT source_record_id FROM events UNION SELECT reply_message_id FROM events
          UNION SELECT p.message_id FROM bot_publications p JOIN events e ON e.id=p.event_id
          UNION SELECT g.message_id FROM bot_guidance g JOIN events e ON e.id=g.event_id WHERE g.status='accepted')
        SELECT m.attachments_json FROM sources s JOIN bot_messages m ON m.id=s.id
        WHERE m.conversation_id=? AND m.status='sent' AND (m.sequence>? OR m.id=?) AND m.sequence<=? AND m.attachments_json<>'[]'
        AND NOT(? AND m.id<>? AND EXISTS(SELECT 1 FROM events e WHERE e.source_record_id=m.id AND e.companion_id=? AND e.status='queued'))
        AND NOT(m.sender_id=? AND (EXISTS(SELECT 1 FROM events e WHERE e.reply_message_id=m.id AND e.companion_id=? AND e.dsh_event_id IS NOT NULL)
          OR EXISTS(SELECT 1 FROM bot_publications p JOIN events e ON e.id=p.event_id WHERE p.message_id=m.id AND e.companion_id=? AND e.dsh_event_id IS NOT NULL)))
        ORDER BY m.sequence`).all(selected.id,event.conversationId,Number(saved),event.sourceMessageRecordId,event.sourceMessageSequence,
          event.payload.delivery==='interrupt'?1:0,event.sourceMessageRecordId,event.companionId,event.companionId,event.companionId,event.companionId) as Array<{attachments_json:string}>;
      return [...new Set(rows.flatMap(row=>(JSON.parse(row.attachments_json) as Array<{id:string}>).map(file=>file.id)))].filter(id=>!this.store.getMetadata(this.fileKey(event,id)));
    });
  }
  recordInputFiles(event:BotEvent,prompt:string,committed:boolean):void{
    this.store.taskTransaction(sql=>{
      this.store.setMetadata('native-input-committed:'+event.id,committed?'1':'0');if(!committed)return;
      if (JSON.parse(prompt).groupTurn) {
        const key = 'group-read-through:' + this.lane(event);
        const seat = sql.prepare('SELECT sequence FROM bot_messages WHERE id=?').get(event.replyMessageId) as {sequence:number};
        this.store.setMetadata(key, String(Math.max(Number(this.store.getMetadata(key) ?? 0), seat.sequence)));
      }
      for(const id of this.fileIds(prompt))this.store.setMetadata(this.fileKey(event,id),'1');
      const key=this.fileCursorKey(event);this.store.setMetadata(key,String(Math.max(Number(this.store.getMetadata(key)??0),event.sourceMessageSequence)));
    });
  }
  private cachedContext(conversationId:string,laneId:string):BotNativeContext|undefined{
    try{const saved=this.store.getMetadata('native-context:'+conversationId+':'+laneId);if(!saved)return;const parsed=botNativeContextSchema.safeParse(JSON.parse(saved));return parsed.success?parsed.data:undefined;}catch{return;}
  }
  contextBinding(topicId:string,conversationId:string,companionId:string):{laneId:string;sample?:BotNativeContext}|undefined{
    this.get(topicId,conversationId);if(!this.room(conversationId).memberIds.includes(companionId)||companionId==='user')throw Error('这位伙伴不在当前聊天中。');
    const binding=this.store.taskTransaction(sql=>sql.prepare('SELECT native_lane_id FROM bot_topic_bindings WHERE topic_id=? AND companion_id=?').get(topicId,companionId)) as {native_lane_id:string}|undefined;
    if(!binding)return;
    return{laneId:binding.native_lane_id,sample:this.cachedContext(conversationId,binding.native_lane_id)};
  }
  rememberContext(conversationId:string,laneId:string,sample:BotNativeContext):boolean{
    const key='native-context:'+conversationId+':'+laneId,prior=this.cachedContext(conversationId,laneId);
    if(prior&&prior.sessionId===sample.sessionId&&prior.asOfSeq!==undefined&&(sample.asOfSeq===undefined||prior.asOfSeq>sample.asOfSeq))return false;
    if(prior&&prior.sessionId===sample.sessionId&&botContextIsNewer(prior,sample))return false;
    if(prior&&JSON.stringify({...prior,sampledAt:'',observation:undefined})===JSON.stringify({...sample,sampledAt:'',observation:undefined}))return false;
    this.store.setMetadata(key,JSON.stringify(sample));return true;
  }
  constructor(private readonly store: BotStore) {}
  private room(conversationId: string) {
    const room = this.store.getConversation(conversationId);
    if (!room || room.dissolvedAt || !room.memberIds.includes('user')) throw Error('当前用户不能管理这个话题。');
    return room;
  }
  private browsableRoom(conversationId: string) {
    const room = this.store.getConversation(conversationId);
    if (room?.kind === 'peer' && room.userRole === 'observer' && !room.dissolvedAt) return room;
    return this.room(conversationId);
  }
  view(id: string, conversationId: string): BotNativeTopic {
    this.browsableRoom(conversationId);
    return this.readTopic(id, conversationId);
  }
  get(id: string, conversationId: string): BotNativeTopic {
    this.room(conversationId);return this.readTopic(id,conversationId);
  }
  private readTopic(id:string,conversationId:string):BotNativeTopic{
    const room=this.store.getConversation(conversationId);if(!room||room.dissolvedAt)throw Error('会话不存在或已经解散。');
    if(id.startsWith('legacy-'))this.store.taskTransaction(sql=>{
      const event=this.store.getEvent(id.slice(7));if(!event||event.conversationId!==room.id||event.aclRevision!==room.revision||!event.dshEventId||event.source!=='user')throw Error('旧话题不存在。');
      const lane=this.store.getLane(event.laneId)!;if(this.store.getEventNativeEpoch(event.id)!==undefined&&this.store.getEventNativeEpoch(event.id)!==lane.epoch)throw Error('旧话题上下文已撤回。');
      sql.prepare('INSERT OR IGNORE INTO bot_native_topics(id,conversation_id,acl_revision,title,created_at,updated_at,activity_at) VALUES(?,?,?,?,?,?,?)').run(id,room.id,room.revision,short(event.content),event.receivedAt,event.receivedAt,event.receivedAt);
      sql.prepare('INSERT OR IGNORE INTO bot_topic_events VALUES(?,?,?)').run(event.id,room.id,id);
      const oldLane='turn-'+event.id;
      const replacement=sql.prepare('SELECT replacement_lane_id FROM bot_retired_memory_lanes WHERE native_lane_id=?').get(oldLane) as {replacement_lane_id:string}|undefined;
      sql.prepare('INSERT OR IGNORE INTO bot_topic_bindings VALUES(?,?,?,?,?)').run(id,room.id,event.companionId,replacement?.replacement_lane_id??oldLane,lane.epoch);
    });
    const row = this.store.taskTransaction(sql => sql.prepare("SELECT *,EXISTS(SELECT 1 FROM bot_topic_title_sync s WHERE s.topic_id=t.id AND s.status='pending') AS rename_pending FROM bot_native_topics t WHERE id=? AND conversation_id=? AND acl_revision=?").get(id, conversationId, room.revision)) as TopicRow | undefined;
    if (!row) throw Error('话题不存在，或聊天成员已经变化，请开启新话题。');
    const stale = this.store.taskTransaction(sql => sql.prepare(`SELECT 1 FROM bot_topic_bindings b JOIN bot_lanes l ON l.conversation_id=b.conversation_id AND l.companion_id=b.companion_id WHERE b.topic_id=? AND b.lane_epoch<>l.epoch LIMIT 1`).get(id));
    if (stale) throw Error('这个话题包含已清理或撤回的上下文，请开启新话题。');
    return topic(row);
  }
  current(conversationId: string): BotNativeTopic | undefined {
    const id = this.store.getMetadata('native-topic-active:' + conversationId);
    if (!id) return;
    try { return this.get(id, conversationId); } catch { return; }
  }
  private activate(conversationId: string, topicId: string): void {
    this.store.taskTransaction(sql => {
      // A queued turn from before a dial or manual topic switch still owns
      // its original native session. It must not move the composer back.
      const latest = sql.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM bot_inbox').get() as { n: number };
      this.store.setMetadata('native-topic-selected-through:' + conversationId, String(latest.n));
      this.store.setMetadata('native-topic-active:' + conversationId, topicId);
    });
  }
  create(conversationId: string, requestId: string, title = '新话题', activate: boolean | 'on-create' = true): BotNativeTopic {
    const room = this.room(conversationId), id = 'topic-' + createHash('sha256').update(JSON.stringify([conversationId, requestId])).digest('hex');
    this.store.taskTransaction(sql => {
      const stamp = new Date().toISOString();
      const inserted = sql.prepare('INSERT OR IGNORE INTO bot_native_topics(id,conversation_id,acl_revision,title,created_at,updated_at,activity_at) VALUES(?,?,?,?,?,?,?)').run(id, conversationId, room.revision, short(title), stamp, stamp,stamp);
      if (activate === true || activate === 'on-create' && inserted.changes) this.activate(conversationId, id);
    });
    return this.get(id, conversationId);
  }
  newDraft(conversationId: string, requestId: string): BotNativeTopic {
    return this.store.taskTransaction(sql => {
      const current = this.current(conversationId);
      const draftKey = 'native-topic-draft:' + conversationId;
      if (current?.title === '新话题' && this.store.getMetadata(draftKey) === current.id &&
        !sql.prepare('SELECT 1 FROM bot_topic_events WHERE topic_id=? UNION ALL SELECT 1 FROM bot_topic_transcript_sources WHERE topic_id=? LIMIT 1')
          .get(current.id, current.id)) return current;
      const draft = this.create(conversationId, requestId);
      this.store.setMetadata(draftKey, draft.id);
      return draft;
    });
  }
  nativeBindings(conversationId: string): Array<{ laneId: string; companionId: string }> {
    const room = this.room(conversationId);
    return this.store.taskTransaction(sql => sql.prepare(`SELECT DISTINCT b.native_lane_id AS laneId,b.companion_id AS companionId
      FROM bot_topic_bindings b JOIN bot_native_topics t ON t.id=b.topic_id JOIN bot_lanes l ON l.conversation_id=b.conversation_id AND l.companion_id=b.companion_id
      WHERE b.conversation_id=? AND t.acl_revision=? AND b.lane_epoch=l.epoch
      AND (EXISTS(SELECT 1 FROM bot_metadata host WHERE host.key='native-host:'||b.native_lane_id)
        OR EXISTS(SELECT 1 FROM bot_topic_events e JOIN bot_inbox i ON i.id=e.event_id WHERE e.topic_id=t.id AND i.companion_id=b.companion_id AND i.dsh_event_id IS NOT NULL))
      UNION SELECT 'turn-'||i.id,i.companion_id FROM bot_inbox i JOIN bot_lanes l ON l.id=i.lane_id
      LEFT JOIN bot_metadata epoch ON epoch.key='event-native-epoch:'||i.id
      WHERE i.conversation_id=? AND i.acl_revision=? AND i.source='user' AND i.dsh_event_id IS NOT NULL
      AND (epoch.value IS NULL OR CAST(epoch.value AS INTEGER)=l.epoch) AND NOT EXISTS(SELECT 1 FROM bot_topic_events e WHERE e.event_id=i.id)`)
      .all(conversationId, room.revision, conversationId, room.revision)) as Array<{ laneId: string; companionId: string }>;
  }
  rememberNative(states: readonly BotNativeTopicState[]): void {
    this.store.taskTransaction(sql => {
      for (const state of states) {
        const key = 'native-topic-state:' + state.laneId, value = JSON.stringify(state);
        if (this.store.getMetadata(key) !== value) this.store.setMetadata(key, value);
      }
      // A group can bind several native Sessions. Pick its latest native
      // activity once, independently of response order or a queued local turn.
      const affected = new Set(states.flatMap(state => (sql.prepare('SELECT topic_id FROM bot_topic_bindings WHERE native_lane_id=?').all(state.laneId) as Array<{topic_id:string}>).map(row => row.topic_id)));
      for (const id of affected) {
        const latest = sql.prepare(`SELECT json_extract(m.value,'$.title') AS title,json_extract(m.value,'$.updatedAt') AS activity
          FROM bot_topic_bindings b JOIN bot_metadata m ON m.key='native-topic-state:'||b.native_lane_id
          WHERE b.topic_id=? AND json_extract(m.value,'$.exists')=1
          ORDER BY activity DESC,b.native_lane_id LIMIT 1`).get(id) as {title:string|null;activity:string|null}|undefined;
        if (latest) sql.prepare(`UPDATE bot_native_topics SET title=CASE WHEN ? IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM bot_topic_title_sync s WHERE s.topic_id=bot_native_topics.id AND s.status='pending') THEN ? ELSE title END,
          activity_at=COALESCE(?,activity_at) WHERE id=? AND (title IS NOT ? OR activity_at IS NOT COALESCE(?,activity_at))`)
          .run(latest.title, latest.title, latest.activity, id, latest.title, latest.activity);
      }
    });
  }
  select(conversationId: string, id: string): BotNativeTopic {
    const selected = this.get(id, conversationId); this.activate(conversationId, id); return selected;
  }
  /** SQL pages cover all app-owned legacy sessions without importing every old
   * session into memory. Each fuzzy token accepts gaps and literal wildcards. */
  list(conversationId: string, query = '', before?: string,mode:BotTopicListMode='recent', pageSize = 12): { items: BotNativeTopic[]; next?: string } {
    const room = this.browsableRoom(conversationId);
    return this.store.taskTransaction(sql => {
      const patterns=query.trim().split(/\s+/u).filter(Boolean).slice(0,12).map(token=>'%'+Array.from(token).map(char=>char.replace(/[\\%_]/gu,'\\$&')).join('%')+'%');
      let cursor:[number,string,string]|undefined;
      if(before){const parsed:unknown=JSON.parse(before);if(!Array.isArray(parsed)||parsed.length!==3||![0,1].includes(parsed[0])||typeof parsed[1]!=='string'||typeof parsed[2]!=='string')throw Error('无效的话题分页位置。');cursor=[parsed[0],parsed[1],parsed[2]];}
      const limit=Math.min(mode==='recent'&&!patterns.length?6:12, Math.max(1,pageSize));
      const rows=sql.prepare(`WITH candidates AS (
        SELECT id,conversation_id,acl_revision,title,created_at,updated_at,activity_at,pinned,favorite,
          EXISTS(SELECT 1 FROM bot_topic_title_sync s WHERE s.topic_id=t.id AND s.status='pending') AS rename_pending FROM bot_native_topics t WHERE conversation_id=? AND acl_revision=?
          AND NOT EXISTS(SELECT 1 FROM bot_topic_bindings b JOIN bot_lanes l ON l.conversation_id=b.conversation_id AND l.companion_id=b.companion_id WHERE b.topic_id=t.id AND b.lane_epoch<>l.epoch)
          AND (EXISTS(SELECT 1 FROM bot_topic_work w WHERE w.topic=t.id)
            OR ${room.kind === 'peer' ? 'EXISTS(SELECT 1 FROM bot_topic_events e WHERE e.topic_id=t.id) OR' : ''} EXISTS(SELECT 1 FROM bot_topic_bindings b LEFT JOIN bot_metadata native ON native.key='native-topic-state:'||b.native_lane_id WHERE b.topic_id=t.id
            AND (COALESCE(json_extract(native.value,'$.exists'),EXISTS(SELECT 1 FROM bot_topic_events e JOIN bot_inbox i ON i.id=e.event_id WHERE e.topic_id=t.id AND i.companion_id=b.companion_id AND i.dsh_event_id IS NOT NULL))=1
              OR EXISTS(SELECT 1 FROM bot_retired_memory_lanes r WHERE r.replacement_lane_id=b.native_lane_id))))
        UNION ALL SELECT 'legacy-'||i.id,i.conversation_id,i.acl_revision,COALESCE(json_extract(native.value,'$.title'),substr(trim(i.content),1,60)),i.received_at,i.received_at,COALESCE(json_extract(native.value,'$.updatedAt'),i.received_at),0,0,0
          FROM bot_inbox i JOIN bot_lanes l ON l.id=i.lane_id LEFT JOIN bot_metadata epoch ON epoch.key='event-native-epoch:'||i.id
          LEFT JOIN bot_metadata native ON native.key='native-topic-state:turn-'||i.id
          WHERE i.conversation_id=? AND i.acl_revision=? AND i.source='user' AND i.dsh_event_id IS NOT NULL AND (epoch.value IS NULL OR CAST(epoch.value AS INTEGER)=l.epoch)
          AND NOT EXISTS(SELECT 1 FROM bot_topic_events t WHERE t.event_id=i.id)
          AND COALESCE(json_extract(native.value,'$.exists'),1)=1)
        SELECT * FROM candidates WHERE 1 ${mode==='favorites'?'AND favorite=1':''} ${patterns.map(()=>"AND title LIKE ? ESCAPE '\\'").join(' ')}
        ${cursor?'AND (pinned,activity_at,id)<(?,?,?)':''} ORDER BY pinned DESC,activity_at DESC,id DESC LIMIT ?`)
        .all(conversationId,room.revision,conversationId,room.revision,...patterns,...cursor??[],limit+1) as TopicRow[];
      const items=rows.slice(0,limit),last=items.at(-1);return{items:items.map(topic),...(rows.length>limit&&last?{next:JSON.stringify([last.pinned??0,last.activity_at,last.id])}:{})};
    });
  }
  flags(conversationId:string,id:string,flags:{pinned?:boolean;favorite?:boolean}):BotNativeTopic{
    this.get(id,conversationId);this.store.taskTransaction(sql=>sql.prepare('UPDATE bot_native_topics SET pinned=COALESCE(?,pinned),favorite=COALESCE(?,favorite) WHERE id=?').run(flags.pinned===undefined?null:Number(flags.pinned),flags.favorite===undefined?null:Number(flags.favorite),id));return this.get(id,conversationId);
  }
  rename(conversationId:string,id:string,title:string,requestId:string):BotNativeTopic{
    this.get(id,conversationId);if(!title.trim()||title.length>100||title.includes('\0'))throw Error('话题名称需要 1 至 100 个字符。');
    this.store.taskTransaction(sql=>{
      const key='topic-rename:'+conversationId+':'+requestId,prior=this.store.getMetadata(key);
      if(prior){const saved=JSON.parse(prior);if(saved.id!==id||saved.title!==title)throw Error('重命名请求编号已用于不同内容。');return;}
      sql.prepare('UPDATE bot_native_topics SET title=?,name_revision=name_revision+1,updated_at=? WHERE id=?').run(title,new Date().toISOString(),id);
      sql.prepare(`INSERT INTO bot_topic_title_sync(topic_id,conversation_id,native_lane_id,companion_id,revision,title,status)
        SELECT b.topic_id,b.conversation_id,b.native_lane_id,b.companion_id,t.name_revision,t.title,'pending' FROM bot_topic_bindings b JOIN bot_native_topics t ON t.id=b.topic_id WHERE b.topic_id=?
        AND EXISTS(SELECT 1 FROM bot_topic_events e JOIN bot_inbox i ON i.id=e.event_id WHERE e.topic_id=b.topic_id AND i.companion_id=b.companion_id AND i.dsh_event_id IS NOT NULL)
        ON CONFLICT(topic_id,native_lane_id) DO UPDATE SET revision=excluded.revision,title=excluded.title,status='pending',retry_at=0,error=NULL`).run(id);
      this.store.setMetadata(key,JSON.stringify({id,title}));
    });return this.get(id,conversationId);
  }
  titleJobs():BotTopicTitleSync[]{return this.store.taskTransaction(sql=>sql.prepare("SELECT * FROM bot_topic_title_sync WHERE status='pending' AND retry_at<=? LIMIT 8").all(Date.now())) as BotTopicTitleSync[];}
  titleResult(job:BotTopicTitleSync,error?:string):void{this.store.taskTransaction(sql=>sql.prepare('UPDATE bot_topic_title_sync SET status=?,retry_at=?,error=? WHERE topic_id=? AND native_lane_id=? AND revision=?').run(error?'pending':'done',error?Date.now()+5000:0,error??null,job.topic_id,job.native_lane_id,job.revision));}
  touch(event:BotEvent):void{this.store.taskTransaction(sql=>sql.prepare('UPDATE bot_native_topics SET activity_at=? WHERE id=(SELECT topic_id FROM bot_topic_events WHERE event_id=?)').run(new Date().toISOString(),event.id));}
  bind(events: readonly BotEvent[], selected: BotNativeTopic): void {
    this.store.taskTransaction(sql => {
      this.readTopic(selected.id, selected.conversationId);
      for (const event of events) {
        if(event.conversationId!==selected.conversationId)throw Error('事件和话题属于不同聊天。');
        const epoch = this.store.getLane(event.laneId)!.epoch;
        sql.prepare('INSERT OR IGNORE INTO bot_topic_events VALUES(?,?,?)').run(event.id,event.conversationId,selected.id);
        sql.prepare('INSERT OR IGNORE INTO bot_topic_bindings VALUES(?,?,?,?,?)').run(selected.id,event.conversationId,event.companionId,`topic-${selected.id}-${event.companionId}`,epoch);
      }
      if (events.length) sql.prepare("UPDATE bot_native_topics SET title=CASE WHEN title='新话题' AND name_revision=0 THEN ? ELSE title END,activity_at=? WHERE id=?").run(short(events[0]!.content),new Date().toISOString(),selected.id);
    });
  }
  bindWorkspace(event:BotEvent, requested:string, fallback:string) {
    return this.store.taskTransaction(sql => {
      let lane = this.lane(event);
      const pinned = this.store.getMetadata('native-event-lane:'+event.id);
      const previous = this.store.getMetadata('native-cwd:'+lane);
      if (pinned || event.dshEventId || this.store.getMetadata('native-input:'+event.id)) return previous ?? fallback;
      const binding = sql.prepare('SELECT topic_id FROM bot_topic_bindings WHERE native_lane_id=?').get(lane) as {topic_id:string}|undefined;
      const priorWork = binding && sql.prepare(`SELECT 1 FROM bot_topic_events t JOIN bot_inbox i ON i.id=t.event_id
        WHERE t.topic_id=? AND i.companion_id=? AND i.dsh_event_id IS NOT NULL LIMIT 1`).get(binding.topic_id,event.companionId);
      if (binding && (previous ?? (priorWork ? fallback : requested)) !== requested) {
        // DSH session headers own an immutable cwd. Keep historical navigation and live callbacks bound to that original session.
        sql.prepare(`INSERT OR IGNORE INTO bot_metadata(key,value) SELECT 'native-event-lane:'||i.id,? FROM bot_topic_events t
          JOIN bot_inbox i ON i.id=t.event_id WHERE t.topic_id=? AND i.companion_id=? AND i.dsh_event_id IS NOT NULL`).run(lane,binding.topic_id,event.companionId);
        this.store.setMetadata('native-cwd:'+lane,previous ?? fallback);
        this.store.setMetadata('native-workspace-owner:'+lane,event.companionId);
        const next = 'topic-workspace-'+createHash('sha256').update(JSON.stringify([lane,event.id,requested])).digest('hex');
        sql.prepare('UPDATE bot_topic_bindings SET native_lane_id=? WHERE native_lane_id=?').run(next,lane);
        lane=next;
      }
      this.store.setMetadata('native-event-lane:'+event.id,lane);
      this.store.setMetadata('native-cwd:'+lane,requested);
      return requested;
    });
  }
  lane(event: BotEvent): string {
    const row = this.store.taskTransaction(sql => sql.prepare(`SELECT COALESCE((SELECT native_lane_id FROM bot_retired_memory_events WHERE event_id=?),
      (SELECT value FROM bot_metadata WHERE key=?),
      (SELECT b.native_lane_id FROM bot_topic_events t JOIN bot_topic_bindings b ON b.topic_id=t.topic_id WHERE t.event_id=? AND b.companion_id=?),?) AS native_lane_id`)
      .get(event.id,'native-event-lane:'+event.id,event.id,event.companionId,'turn-'+event.id)) as { native_lane_id: string };
    return row.native_lane_id;
  }
  reference(eventId:string):{id:string;title:string}|undefined{
    return this.store.taskTransaction(sql=>sql.prepare('SELECT t.id,t.title FROM bot_topic_events e JOIN bot_native_topics t ON t.id=e.topic_id WHERE e.event_id=?').get(eventId)) as {id:string;title:string}|undefined;
  }
  messageReference(roomId:string, messageId:string, eventId:string):{id:string;title:string}|undefined {
    return this.store.taskTransaction(sql => sql.prepare(`SELECT t.id,t.title FROM bot_native_topics t JOIN bot_topic_events e ON e.topic_id=t.id
      WHERE e.conversation_id=? AND e.event_id IN (SELECT ? UNION ALL SELECT id FROM bot_inbox WHERE source_record_id=? AND conversation_id=?)
      UNION ALL SELECT t.id,t.title FROM bot_native_topics t JOIN bot_topic_transcript_sources s ON t.id=s.topic_id
        WHERE s.message_id=? AND t.conversation_id=? LIMIT 1`)
      .get(roomId,eventId,messageId,roomId,messageId,roomId)) as {id:string;title:string}|undefined;
  }
  historyTopicId(roomId: string, messageId: string, eventId: string) {
    const direct = this.messageReference(roomId, messageId, eventId);
    if (direct) return direct.id;
    // Whole-chat search can hit a steering message, a publication, or a
    // pre-topic session. Return its resumable ID without selecting/importing it.
    const found = this.store.taskTransaction(sql => sql.prepare(`
      SELECT e.topic_id AS id FROM bot_topic_events e WHERE e.conversation_id=? AND e.event_id IN (
        SELECT event_id FROM bot_guidance WHERE message_id=? AND status='accepted'
        UNION ALL SELECT event_id FROM bot_publications WHERE message_id=?)
      UNION ALL SELECT t.id FROM bot_topic_transcript_sources s JOIN bot_native_topics t ON t.id=s.topic_id
        WHERE s.message_id=? AND t.conversation_id=?
      UNION ALL SELECT 'legacy-'||i.id FROM bot_inbox i JOIN bot_conversations c ON c.id=i.conversation_id
        JOIN bot_lanes l ON l.id=i.lane_id LEFT JOIN bot_metadata epoch ON epoch.key='event-native-epoch:'||i.id
        WHERE (i.source_record_id=? OR i.reply_message_id=?) AND i.conversation_id=? AND i.acl_revision=c.revision
          AND i.source='user' AND i.dsh_event_id IS NOT NULL AND (epoch.value IS NULL OR CAST(epoch.value AS INTEGER)=l.epoch)
          AND NOT EXISTS(SELECT 1 FROM bot_topic_events e WHERE e.event_id=i.id) LIMIT 1`)
      .get(roomId,messageId,messageId,messageId,roomId,messageId,messageId,roomId)) as {id:string}|undefined;
    return found?.id;
  }
  assignment(source: BotEvent, messageId: string, roomId: string, events: readonly BotEvent[], choice: BotAssignmentTopic) {
    const room = this.store.getConversation(roomId);
    if (!room || room.dissolvedAt || !room.memberIds.includes(source.companionId)) throw Error('委托话题不属于当前伙伴。');
    if (choice.topicId && (choice.newTopic || choice.topicTitle)) throw Error('接续已有话题时不能同时新建或命名话题。');
    // A retried callback may refer to a message already admitted by an older
    // host. Keep the session that actually ran it.
    const recorded = this.store.taskTransaction(sql => sql.prepare(`SELECT t.id,t.title FROM bot_inbox i
      JOIN bot_topic_events e ON e.event_id=i.id JOIN bot_native_topics t ON t.id=e.topic_id
      WHERE i.source_record_id=? AND i.conversation_id=? AND i.causation_id=?
      UNION ALL SELECT t.id,t.title FROM bot_topic_transcript_sources s JOIN bot_native_topics t ON t.id=s.topic_id
      WHERE s.message_id=? AND t.conversation_id=? LIMIT 1`).get(messageId,roomId,source.id,messageId,roomId)) as {id:string;title:string}|undefined;
    if (recorded) return recorded;
    const inherited = !choice.newTopic && roomId === source.conversationId ? this.reference(source.id) : undefined;
    const selectedId = choice.topicId ?? inherited?.id;
    const root = this.store.peerRequestOrigin(source);
    const primaryTopic = this.reference(root.id)?.id ?? root.id;
    const routeKey = 'assignment-room:' + createHash('sha256').update(JSON.stringify([
      primaryTopic,root.companionId,roomId,room.revision])).digest('hex');
    let selected: BotNativeTopic;
    if (selectedId) {
      if (choice.topicId && roomId !== source.conversationId && this.store.getConversation(source.conversationId)?.kind !== 'direct') {
        const previous = this.store.taskTransaction(sql => sql.prepare(`SELECT 1 FROM bot_topic_events t
          JOIN bot_peer_returns r ON r.event_id=t.event_id JOIN bot_inbox p ON p.id=r.source_event_id
          WHERE t.topic_id=? AND t.conversation_id=? AND p.conversation_id=? AND p.acl_revision=? AND p.companion_id=? LIMIT 1`)
          .get(selectedId,roomId,source.conversationId,source.aclRevision,source.companionId));
        if (!previous) throw Error('只能接续从当前聊天实际派发的委托话题。');
      }
      selected = this.readTopic(selectedId, roomId);
    } else {
      // A hosted task can return to this pair through its public room or a
      // continuation. A label describes the branch and never creates one.
      const prior = this.store.getMetadata(routeKey);
      const legacy = !choice.newTopic && !prior ? this.store.taskTransaction(sql=>sql.prepare(`SELECT t.topic_id
        FROM bot_inbox i JOIN bot_topic_events t ON t.event_id=i.id JOIN bot_peer_returns r ON r.event_id=i.id
        WHERE i.conversation_id=? AND i.acl_revision=? AND i.correlation_id=? AND i.id<>?
        ORDER BY i.sequence DESC LIMIT 1`).get(roomId,room.revision,root.correlationId,events[0]?.id ?? '')) as {topic_id:string}|undefined : undefined;
      const candidate = !choice.newTopic && (prior || legacy?.topic_id);
      const reusable = candidate && this.store.taskTransaction(sql => sql.prepare(`SELECT t.id FROM bot_native_topics t
        WHERE t.id=? AND t.conversation_id=? AND t.acl_revision=? AND NOT EXISTS(SELECT 1 FROM bot_topic_bindings b
          JOIN bot_lanes l ON l.conversation_id=b.conversation_id AND l.companion_id=b.companion_id
          WHERE b.topic_id=t.id AND b.lane_epoch<>l.epoch)`).get(candidate,roomId,room.revision));
      const id = candidate && reusable ? candidate : 'topic-' + createHash('sha256').update(JSON.stringify([routeKey,messageId])).digest('hex');
      const message = this.store.getMessage(messageId)!;
      this.store.taskTransaction(sql => sql.prepare('INSERT OR IGNORE INTO bot_native_topics(id,conversation_id,acl_revision,title,created_at,updated_at,activity_at) VALUES(?,?,?,?,?,?,?)')
        .run(id,roomId,room.revision,short(choice.topicTitle ?? message.content),message.createdAt,message.createdAt,message.createdAt));
      selected = this.readTopic(id,roomId);
    }
    this.store.setMetadata(routeKey,selected.id);
    this.bind(events,selected);
    if (room.kind==='group') this.store.taskTransaction(sql => sql.prepare('INSERT OR IGNORE INTO bot_group_task_topics(topic_id,source_event_id) VALUES(?,?)').run(selected.id,source.id));
    if (!events.length) this.store.taskTransaction(sql=>sql.prepare('INSERT OR IGNORE INTO bot_topic_transcript_sources(topic_id,message_id) VALUES(?,?)').run(selected.id,messageId));
    return {id:selected.id,title:selected.title};
  }
  started(event:BotEvent):void{
    this.store.taskTransaction(sql=>{
      let binding=sql.prepare('SELECT topic_id FROM bot_topic_events WHERE event_id=?').get(event.id) as {topic_id:string}|undefined;
      if(!binding&&event.causationId){
        const cause=this.store.getEvent(event.causationId);
        if(cause?.conversationId===event.conversationId){const inherited=sql.prepare('SELECT topic_id FROM bot_topic_events WHERE event_id=?').get(cause.id) as {topic_id:string}|undefined;
          if(inherited){const selected=this.readTopic(inherited.topic_id,event.conversationId);this.bind([event],selected);binding=inherited;}}
      }
      const room=this.store.getConversation(event.conversationId);
      if(!binding&&room?.kind==='peer'){
        const causeTopic=event.causationId?sql.prepare('SELECT topic_id FROM bot_topic_events WHERE event_id=?').get(event.causationId) as {topic_id:string}|undefined:undefined;
        const thread = event.sourceInstanceId === 'computer-chat' ? event.payload.computerThread : undefined;
        const id='topic-'+createHash('sha256').update(JSON.stringify([room.id,thread??causeTopic?.topic_id??event.correlationId])).digest('hex');
        sql.prepare('INSERT OR IGNORE INTO bot_native_topics(id,conversation_id,acl_revision,title,created_at,updated_at,activity_at) VALUES(?,?,?,?,?,?,?)').run(id,room.id,room.revision,short(event.content),event.receivedAt,event.receivedAt,event.receivedAt);
        this.bind([event],this.readTopic(id,room.id));binding={topic_id:id};
      }
      if (binding && event.source === 'user' && !room?.meeting &&
        event.sequence > Number(this.store.getMetadata('native-topic-selected-through:' + event.conversationId) ?? 0))
        this.store.setMetadata('native-topic-active:' + event.conversationId, binding.topic_id);
    });
  }
  assertCurrent(event:BotEvent):void{
    if(this.store.retiredNativeLane(event.id))throw Error('这个事件使用了已退役的旧版记忆上下文，请在该话题中发送新消息。');
    const row=this.store.taskTransaction(sql=>sql.prepare('SELECT topic_id FROM bot_topic_events WHERE event_id=?').get(event.id)) as {topic_id:string}|undefined;
    if(row)this.readTopic(row.topic_id,event.conversationId);
  }
  /** VCP can discover a committed withdrawal only after restart. A fresh chat
   * event may then have inherited a now-stale topic before its first dispatch.
   * Move only that unprepared event; old events retain their original binding
   * so cancellation and effect reconciliation never target the replacement. */
  refreshBeforeDispatch(event:BotEvent):void{
    this.store.taskTransaction(sql=>{
      const live=this.store.getEvent(event.id),room=this.store.getConversation(event.conversationId);
      if((event.source!=='user'&&event.source!=='presence')||live?.status!=='running'||live.dshEventId||room?.revision!==event.aclRevision||this.store.getMetadata('native-memory-prepared:'+event.id))return;
      const stale=sql.prepare(`SELECT 1 FROM bot_topic_events e JOIN bot_topic_bindings b ON b.topic_id=e.topic_id
        JOIN bot_lanes l ON l.conversation_id=b.conversation_id AND l.companion_id=b.companion_id
        WHERE e.event_id=? AND b.lane_epoch<>l.epoch LIMIT 1`).get(event.id);
      if(!stale)return;
      const selected=this.create(event.conversationId,'withdrawal:'+event.sourceMessageRecordId,event.content);
      sql.prepare('DELETE FROM bot_topic_events WHERE event_id=?').run(event.id);
      this.bind([event],selected);
    });
  }
  topicEvent(id: string, conversationId: string, companionId: string): BotEvent {
    this.get(id,conversationId);
    const row = this.store.taskTransaction(sql => sql.prepare(`SELECT i.id FROM bot_topic_events t JOIN bot_inbox i ON i.id=t.event_id WHERE t.topic_id=? AND i.companion_id=? AND i.dsh_event_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM bot_retired_memory_events r WHERE r.event_id=i.id) ORDER BY i.sequence DESC LIMIT 1`).get(id,companionId)) as { id:string } | undefined;
    if (!row) throw Error('这位伙伴尚未在此话题中开始会话。');
    return this.store.getEvent(row.id)!;
  }
  /** A topic gets one bootstrap history per companion lane. Presence turns are
   * deliberately excluded because they share the lane but are not a chat
   * topic's task context. Treat an already-running earlier event as started so
   * parallel dispatches cannot each prepend the same topic transcript. */
  needsTopicBootstrap(event: BotEvent): boolean {
    const selected = this.reference(event.id);
    if (!selected) return false;
    // A transport retry may still have no dsh_event_id even though the native
    // input was already sent or may have been accepted. Reconcile that event
    // instead of prepending the topic transcript to a second native turn.
    if (this.store.nativeTurnMayHaveBeenSent(event.id)) return false;
    const row = this.store.taskTransaction(sql => sql.prepare(`SELECT i.id,i.dsh_event_id
      FROM bot_topic_events t JOIN bot_inbox i ON i.id=t.event_id
      WHERE t.topic_id=? AND i.companion_id=? AND i.source<>'presence'
        AND (i.dsh_event_id IS NOT NULL OR i.status IN ('queued','running'))
        AND NOT EXISTS(SELECT 1 FROM bot_retired_memory_events r WHERE r.event_id=i.id)
      ORDER BY i.sequence LIMIT 1`).get(selected.id, event.companionId)) as { id: string; dsh_event_id?: string } | undefined;
    // The first queued/running event owns the one-time bootstrap reservation.
    // An admitted retry has already persisted its native input and therefore
    // must continue without prepending the history again.
    return !!row && row.id === event.id && !row.dsh_event_id;
  }
  activeTurnIds(conversationId: string, topicId?: string, companionId?: string): Set<string> {
    const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT i.id FROM bot_inbox i
      LEFT JOIN bot_topic_events t ON t.event_id=i.id WHERE i.conversation_id=? AND ${activeTurnSql}
        AND (? IS NULL OR t.topic_id=?) AND (? IS NULL OR i.companion_id=?)`)
      .all(conversationId,topicId ?? null,topicId ?? null,companionId ?? null,companionId ?? null)) as Array<{id:string}>;
    return new Set(rows.map(row => row.id));
  }
  runtime(conversationId: string): BotChatRuntime {
    const running = this.store.taskTransaction(sql => sql.prepare(`SELECT i.reply_message_id AS messageId,i.companion_id AS companionId,c.name AS companionName,t.topic_id AS topicId FROM bot_inbox i JOIN bot_companions c ON c.id=i.companion_id LEFT JOIN bot_topic_events t ON t.event_id=i.id WHERE i.conversation_id=? AND i.status='running' ORDER BY i.sequence`).all(conversationId)) as BotChatRuntime['running'];
    // A reclaimed turn already belongs in the transcript. Only unsent
    // messages should be removable or convertible to steering input.
    const pending = this.store.taskTransaction(sql => sql.prepare(`SELECT DISTINCT i.source_record_id AS id FROM bot_inbox i WHERE i.conversation_id=? AND i.source='user' AND i.status='queued' AND i.attempts=0 AND json_extract(i.payload_json,'$.userQueued')=1 ORDER BY i.sequence LIMIT 80`).all(conversationId)) as Array<{id:string}>;
    // An addition already belongs to the current turn while DSH is starting
    // or acknowledging it. Only an uncertain delivery needs a separate notice.
    const guiding = this.store.taskTransaction(sql => sql.prepare("SELECT DISTINCT message_id AS id FROM bot_guidance WHERE conversation_id=? AND status<>'accepted' AND error IS NOT NULL LIMIT 80").all(conversationId)) as Array<{id:string}>;
    const hiddenMessageIds: string[] = [];
    const queued: BotChatRuntime['queued'] = [];
    const groupQueue = pending.length > 0 && this.store.getConversation(conversationId)?.kind === 'group';
    const busyElsewhere = new Set(groupQueue ? this.store.taskTransaction(sql => sql.prepare(
      "SELECT DISTINCT companion_id FROM bot_inbox WHERE status='running' AND conversation_id<>?"
    ).all(conversationId) as Array<{companion_id:string}>).map(row => row.companion_id) : []);
    for (const id of new Set([...pending,...guiding].map(row=>row.id))) {
      const message = this.store.getMessage(id); if (!message) continue;
      const events = this.store.taskTransaction(sql => sql.prepare(`SELECT i.id,i.reply_message_id,i.companion_id,i.dsh_event_id,t.topic_id FROM bot_inbox i
        LEFT JOIN bot_topic_events t ON t.event_id=i.id WHERE i.source_record_id=? AND i.status='queued'`).all(id)) as Array<{id:string;reply_message_id:string;companion_id:string;dsh_event_id:string|null;topic_id:string|null}>;
      const canGuide = events.length > 0 && events.every(event => !event.companion_id.startsWith('linked-') && !event.dsh_event_id && !this.store.nativeTurnMayHaveBeenSent(event.id)
        && running.some(target => target.companionId === event.companion_id && (target.topicId ?? null) === event.topic_id));
      const guidance = this.store.taskTransaction(sql => sql.prepare("SELECT * FROM bot_guidance WHERE message_id=? AND status<>'accepted'").all(id)) as BotGuidance[];
      hiddenMessageIds.push(id,...events.map(event=>event.reply_message_id));
      const source = events[0]?.id ?? guidance[0]?.event_id;
      const topic = source ? this.reference(source) : undefined;
      const waitingFor = events.some(event => busyElsewhere.has(event.companion_id)) ? 'other-chat'
        : groupQueue && events.length && topic && running.some(target => target.topicId && target.topicId !== topic.id) && !canGuide ? 'other-topic' : undefined;
      queued.push({messageId:id,content:message.content,canGuide,topic,waitingFor,companionNames:events.map(event=>this.store.getCompanion(event.companion_id)!.name),
        attachmentNames:message.attachments?.map(file=>file.name)??[],state:guidance.some(item=>item.error)?'attention':guidance.length?'guiding':'queued',error:guidance.find(item=>item.error)?.error});
    }
    const converted = this.store.taskTransaction(sql => sql.prepare("SELECT reply_message_id AS id FROM bot_inbox WHERE conversation_id=? AND error='converted-to-guidance' AND status='cancelled' ORDER BY sequence DESC LIMIT 160").all(conversationId)) as Array<{id:string}>;
    hiddenMessageIds.push(...converted.map(row=>row.id));
    const selected=this.current(conversationId),contexts:Record<string,BotNativeContext>={};
    if(selected){const bindings=this.store.taskTransaction(sql=>sql.prepare('SELECT companion_id,native_lane_id FROM bot_topic_bindings WHERE topic_id=?').all(selected.id)) as Array<{companion_id:string;native_lane_id:string}>;for(const binding of bindings){const sample=this.cachedContext(conversationId,binding.native_lane_id);if(sample)contexts[binding.companion_id]=sample;}}
    return {topic:selected,running,queued,hiddenMessageIds,...(Object.keys(contexts).length?{contexts}:{})};
  }
  reserveGuidance(conversationId: string, messageId: string, texts: Map<string,string>, automaticTopicId?: string, targets?: ReadonlySet<string>): BotGuidance[] {
    this.room(conversationId);
    return this.store.taskTransaction(sql => {
      const prior = sql.prepare('SELECT * FROM bot_guidance WHERE message_id=? AND conversation_id=?').all(messageId,conversationId) as BotGuidance[];
      if (prior.length) return prior;
      const events = sql.prepare("SELECT id FROM bot_inbox WHERE conversation_id=? AND source_record_id=? AND source='user'").all(conversationId,messageId) as Array<{id:string}>;
      if (!events.length) throw Error('没有这条排队消息。');
      const reservations: Array<{ event: BotEvent; targetId: string; text: string; waiting: boolean }> = [];
      for (const row of events) {
        const event = this.store.getEvent(row.id)!;
        if (event.status !== 'queued' || event.attempts || event.dshEventId || this.store.nativeTurnMayHaveBeenSent(event.id)) {
          if (automaticTopicId) return [];
          throw Error('消息已经开始执行，请向当前任务发送新的补充。');
        }
        const topicId = this.reference(event.id)?.id;
        if (automaticTopicId && topicId !== automaticTopicId) return [];
        const target = sql.prepare(`SELECT i.id,i.status,i.dsh_event_id FROM bot_inbox i LEFT JOIN bot_topic_events t ON t.event_id=i.id
          WHERE i.conversation_id=? AND i.companion_id=? AND ${activeTurnSql}
            AND i.source<>'presence' AND t.topic_id IS ? ORDER BY i.status='running' DESC,i.sequence DESC LIMIT 1`)
          .get(conversationId, event.companionId, topicId ?? null) as { id: string; status: string; dsh_event_id?: string } | undefined;
        const text = texts.get(event.id);
        if (!target || targets && !targets.has(target.id) || text === undefined) {
          if (automaticTopicId) return [];
          throw Error('伙伴当前没有可引导的任务，排队消息已保留。');
        }
        reservations.push({ event, targetId: target.id, text, waiting: target.status === 'queued' || !!automaticTopicId && !target.dsh_event_id });
      }
      for (const { event, targetId, text, waiting } of reservations) {
        sql.prepare('INSERT INTO bot_guidance VALUES(?,?,?,?,?,NULL)').run(messageId,targetId,conversationId,text,waiting ? 'waiting' : 'pending');
        sql.prepare("UPDATE bot_inbox SET status='cancelled',error='converted-to-guidance' WHERE id=?").run(event.id);
        sql.prepare("UPDATE bot_messages SET status='cancelled' WHERE id=?").run(event.replyMessageId);
      }
      return sql.prepare('SELECT * FROM bot_guidance WHERE message_id=?').all(messageId) as BotGuidance[];
    });
  }
  pendingGuidance(eventId?: string): BotGuidance[] {
    return this.store.taskTransaction(sql => sql.prepare(`SELECT g.* FROM bot_guidance g JOIN bot_inbox i ON i.id=g.event_id
      WHERE (g.status='pending' OR (g.status='waiting' AND
        (i.status='running' AND i.dsh_event_id IS NOT NULL OR i.status NOT IN ('queued','running'))))
        AND (? IS NULL OR g.event_id=?) ORDER BY g.rowid LIMIT 80`).all(eventId ?? null,eventId ?? null)) as BotGuidance[];
  }
  activateWaitingGuidance(item: BotGuidance): boolean {
    return this.store.taskTransaction(sql => {
      const target = this.store.getEvent(item.event_id);
      if (target?.status === 'queued' || target?.status === 'running' && !target.dshEventId) return false;
      const sameTopic = target?.status === 'running' && sql.prepare(`SELECT 1 FROM bot_topic_events target
        JOIN bot_topic_events source ON source.topic_id=target.topic_id JOIN bot_inbox queued ON queued.id=source.event_id
        WHERE target.event_id=? AND queued.source_record_id=? AND queued.companion_id=?`).get(item.event_id,item.message_id,target.companionId);
      if (!sameTopic) { this.guidanceNotAccepted(item); return false; }
      sql.prepare("UPDATE bot_guidance SET status='pending' WHERE message_id=? AND event_id=? AND status='waiting'").run(item.message_id,item.event_id);
      return true;
    });
  }
  guidanceResult(item: BotGuidance, error?: string): void { this.store.taskTransaction(sql=>{
    sql.prepare("UPDATE bot_guidance SET status=?,error=? WHERE message_id=? AND event_id=? AND status<>'accepted'").run(error?'pending':'accepted',error??null,item.message_id,item.event_id);
    const event=this.store.getEvent(item.event_id);if(!error&&event)for(const id of this.fileIds(item.text))this.store.setMetadata(this.fileKey(event,id),'1');
  }); }
  guidanceNotAccepted(item:BotGuidance):void{
    this.store.taskTransaction(sql=>{
      const target=this.store.getEvent(item.event_id);if(!target)return;
      if (!sql.prepare("DELETE FROM bot_guidance WHERE message_id=? AND event_id=? AND status IN ('waiting','pending')").run(item.message_id,item.event_id).changes) return;
      const rows=sql.prepare("SELECT id,reply_message_id FROM bot_inbox WHERE source_record_id=? AND companion_id=? AND status='cancelled' AND error='converted-to-guidance'").all(item.message_id,target.companionId) as Array<{id:string;reply_message_id:string}>;
      for(const row of rows){sql.prepare("UPDATE bot_inbox SET status='queued',error=NULL,available_at=0 WHERE id=?").run(row.id);sql.prepare("UPDATE bot_messages SET status='queued',error=NULL WHERE id=?").run(row.reply_message_id);}
    });
  }
  guidanceMessages(eventId: string): string[] { return this.store.taskTransaction(sql=>sql.prepare("SELECT message_id FROM bot_guidance WHERE event_id=? AND status='accepted'").all(eventId)).map(row=>(row as {message_id:string}).message_id); }
  cancelQueued(conversationId: string, messageId: string): void {
    this.room(conversationId);
    this.store.taskTransaction(sql=>{
      if(sql.prepare('SELECT 1 FROM bot_guidance WHERE message_id=? LIMIT 1').get(messageId))throw Error('引导投递正在确认，不能同时改为另一种投递。');
      const events=sql.prepare("SELECT id FROM bot_inbox WHERE conversation_id=? AND source_record_id=?").all(conversationId,messageId) as Array<{id:string}>;
      if(!events.length||events.some(row=>{const event=this.store.getEvent(row.id);return event?.status!=='queued'||event.attempts>0;}))throw Error('消息已经开始执行。');
      for(const row of events)this.store.cancelEvent(row.id,true);
    });
  }
}
