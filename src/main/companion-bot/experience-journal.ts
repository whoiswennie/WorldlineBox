import { createHash } from 'node:crypto';
import { personaFeedbackGuide } from './persona-growth';
import { batchScope, type ExperienceBatch, type ExperienceProgress, type ExperienceReason } from './experience-queue';
import { writeExperience, type ExperienceItem, type ExperienceWriterOptions } from './experience-writer';
import { companionQuietUntil, maintenanceOwner } from './memory-maintenance-store';
import { planDailyReview, recordActiveDiary } from './daily-review-store';
import { writeDailyReview } from './daily-review';
import type { BotMemoryScope, BotMemoryService, BotMemoryWrite } from './memory-service';

export type { ExperienceProgress } from './experience-queue';
export type Outcome = ExperienceReason|'skipped'|'indexed'|'withdrawn';

export interface Options extends ExperienceWriterOptions {
  memory:ExperienceWriterOptions['memory'] & Partial<Pick<BotMemoryService,'indexedReceipts'|'workspaceNote'>>;
  signal:AbortSignal;
  busy(scope:BotMemoryScope):boolean;
  enabled(scope:BotMemoryScope):boolean;
  prepare(scope:BotMemoryScope):Promise<string>;
  receipt?(scope:BotMemoryScope,input:BotMemoryWrite,signal:AbortSignal):Promise<'indexed'|'pending'|'withdrawn'|'absent'>;
  write(scope:BotMemoryScope, input:BotMemoryWrite, signal:AbortSignal):Promise<boolean>;
  changed(room:string):void;
  report?(error:unknown):void;
}

const meaningful = (text:string) => {
  const body = text.replace(/[\s\p{P}\p{S}]/gu,'');
  return body.length >= 2 && !/^(?:你好|谢谢|好的|明白|收到|继续|哈哈|早安|晚安|已提醒|暂无变化|暂无更新|无新消息|无变化|ok|thanks|hello)+$/iu.test(body);
};

// This is a projection of completed, visible turns. It never captures a screen
// or starts a chat. Keep each actual audience separate through the final write.
export class ExperienceJournal {
  private active?: { id:string; controller:AbortController; finished:Promise<void> };
  private nextPoll = 0;
  private seeded = false;
  constructor(private readonly options:Options) {}
  busy(id:string) { return this.active?.id === id; }
  foreground(id:string) { if (this.active?.id === id) this.active.controller.abort(); }
  async drain() { this.active?.controller.abort(); await this.active?.finished; }

  progress(companionId:string, now=Date.now()): ExperienceProgress {
    const store=this.options.store;
    const result=store.experiences.progress(companionId,now,companionQuietUntil(store,companionId));
    const disabled=store.getMetadata('companion-enabled:'+companionId)==='0' || store.taskTransaction(sql=>{
      if (!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_maintenance_settings'").get()) return false;
      const room=sql.prepare('SELECT id,domain_id FROM bot_conversations WHERE direct_key=?').get(companionId) as
        {id:string;domain_id:string}|undefined;
      return !!room && !!sql.prepare(`SELECT 1 FROM bot_maintenance_settings WHERE owner_key=?
        AND json_extract(settings_json,'$.enabled')=0`).get(maintenanceOwner({companionId,
          conversationId:room.id,securityDomainId:room.domain_id}));
    });
    if (disabled) {
      result.status='paused';
      result.reason='disabled';
      result.paused=result.batches;
      delete result.nextAt;
      delete result.nextDay;
      delete result.waitingFor;
    }
    return result;
  }

  poll(now=Date.now()) {
    const o = this.options, store = o.store;
    if (this.active || o.signal.aborted || now < this.nextPoll) return;
    this.nextPoll = now + 30_000;
    if (!this.seeded) { store.experiences.seed(now); this.seeded = true; }
    if (o.memory.workspaceNote) planDailyReview(store,now);
    const batch = store.experiences.take(now);
    if (!batch) {
      this.nextPoll=store.experiences.nextCheck;
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([o.signal, controller.signal, AbortSignal.timeout(180_000)]);
    const finished = this.run(batch,signal,now).catch((error):Outcome => {
      if (controller.signal.aborted || o.signal.aborted) return 'interrupted';
      const code = (error as {code?:string})?.code;
      if (code === 'MEMORY_SOURCE_WITHDRAWN') return 'withdrawn';
      if (code?.startsWith('MEMORY_')) return 'memory';
      o.report?.(error);
      return 'error';
    }).then(outcome => {
      const committed=store.experiences.finish(batch,outcome,Math.max(now,Date.now()),
        outcome==='quiet'?companionQuietUntil(store,batch.companion_id):0);
      if (committed && outcome==='indexed') o.changed(batch.conversation_id);
    }).catch(error=>o.report?.(error)).finally(()=>{
      this.active=undefined;
      // Yield to foreground work, but do not pay a full idle poll per page.
      this.nextPoll=Math.max(now,Date.now())+1000;
    });
    this.active = {id:batch.companion_id, controller, finished};
  }

  // An admission fingerprint is written before the foreground tool runs.
  // It identifies what to check, but cannot prove that a note was written.
  private async liveNotes(batch:ExperienceBatch, events:string[], signal:AbortSignal) {
    const {store,memory}=this.options, scope=batchScope(batch);
    const owner=maintenanceOwner(scope), covered=new Set<string>();
    const requests=store.taskTransaction(sql=>{
      const requests=new Map<string,{event:string;queued:boolean}>();
      const live=sql.prepare('SELECT key FROM bot_metadata WHERE key>=? AND key<?');
      const changed=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_maintenance_changes'").get()
        ? sql.prepare('SELECT 1 FROM bot_maintenance_changes WHERE owner_key=? AND change_id=?') : undefined;
      const job=sql.prepare(`SELECT 1 FROM bot_memory_jobs WHERE id=? AND status IN ('queued','running')
        AND kind='mutation' AND json_extract(payload_json,'$.liveDiary')=1
        AND json_extract(payload_json,'$.input.sourceEventId')=? AND json_extract(payload_json,'$.scope.companionId')=?
        AND json_extract(payload_json,'$.scope.conversationId')=? AND json_extract(payload_json,'$.scope.securityDomainId')=?`);
      for (const event of events) {
        // A peer pair is visible to two owners. Only the actual writer's
        // requests can suppress that owner's passive entry.
        if (store.getEvent(event)?.companionId!==scope.companionId) continue;
        const prefix='native-memory-write-input:'+event+':';
        for (const {key} of live.all(prefix,prefix+'\uffff') as {key:string}[]) {
          const id=key.slice('native-memory-write-input:'.length);
          const note=createHash('sha256').update(id).digest('hex');
          if (changed?.get(owner,id) || store.withdrawnIn(scope.companionId,scope.securityDomainId,[id,note]).size) {
            covered.add(event);
            break;
          }
          const jobId='memory-'+createHash('sha256').update(JSON.stringify(['mutation','live-diary:'+id])).digest('hex');
          requests.set(id,{event,queued:!!job.get(jobId,id,scope.companionId,scope.conversationId,scope.securityDomainId)});
        }
      }
      return requests;
    });
    const probes=[...requests.keys()].filter(id=>!covered.has(requests.get(id)!.event));
    const pending=new Set<string>();
    for (let i=0;i<probes.length;i+=32) {
      signal.throwIfAborted();
      const ids=probes.slice(i,i+32);
      const receipts=await memory.indexedReceipts?.(scope,ids.map(id=>({id,operation:'remember'})));
      signal.throwIfAborted();
      const byId=new Map(receipts?.map(r=>[r.id,r]));
      for (const id of ids) {
        const {event,queued}=requests.get(id)!;
        const receipt=byId.get(id);
        if (receipt?.state==='indexed') {
          covered.add(event);
          const at=Date.parse(receipt.at??'');
          if (Number.isFinite(at)) recordActiveDiary(store,scope,id,at);
        }
        else if (receipt?.state!=='discard' && (queued || receipt?.state==='pending' && !receipt.missing)) pending.add(event);
      }
    }
    return {covered,waiting:[...pending].some(event=>!covered.has(event))};
  }

  private material(batch:ExperienceBatch, covered?:Set<string>) {
    const store = this.options.store;
    return store.taskTransaction(sql => {
      const refs = sql.prepare('SELECT event_id,at FROM bot_experience_events WHERE batch=? ORDER BY at,event_id')
        .all(batch.id) as {event_id:string;at:number}[];
      const items = new Map<string,ExperienceItem>(), sources = new Set<string>(), events = new Set<string>();
      const observed = sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_presence_messages'").get()
        ? sql.prepare('SELECT 1 FROM bot_presence_messages WHERE message_id=?') : undefined;
      const live=sql.prepare(`SELECT 1 FROM bot_diary_entries WHERE event_id=? AND companion_id=? AND conversation_id=?
        AND domain=? AND status IN ('indexed','withdrawn') LIMIT 1`);
      for (const {event_id:id,at} of refs) {
        const event = store.getEvent(id);
        if (!event || event.status!=='done' || event.conversationId!==batch.conversation_id ||
          event.securityDomainId!==batch.domain || event.aclRevision!==batch.revision) continue;
        const schedule = event.source==='schedule';
        if (personaFeedbackGuide(event)) continue;
        const pair = [event.sourceMessageRecordId,event.replyMessageId];
        if (pair.some(message => observed?.get(message)) ||
          (event.companionId===batch.companion_id && (covered?.has(id) ||
            live.get(id,batch.companion_id,batch.conversation_id,batch.domain)))) continue;
        const original = store.getMessage(pair[0]!), reply = store.getMessage(pair[1]!);
        if (!original || !reply || reply.status!=='sent' || original.status!=='sent' || !reply.content.trim() ||
          !store.isMessageVisibleToCompanion(reply.id,batch.companion_id) ||
          (schedule ? !meaningful(reply.content) : !store.isMessageVisibleToCompanion(original.id,batch.companion_id) || !meaningful(original.content))) continue;
        const ids = [...new Set([...store.eventSourceIds(id), ...pair])];
        if (ids.length>256 || store.withdrawnIn(batch.companion_id,batch.domain,ids).size) continue;
        if (!schedule) items.set(original.id,{id:original.id,at,kind:'chat',speaker:original.senderName,
          speakerRole:original.senderId===batch.companion_id?'self':original.senderId==='user'?'user':'companion',text:original.content.slice(0,1201)});
        items.set(reply.id,{id:reply.id,at,kind:schedule?'schedule':'chat',
          speaker:schedule ? '日程 · '+String(event.payload.scheduleTitle ?? '已执行') : reply.senderName,
          speakerRole:schedule?'schedule':reply.senderId===batch.companion_id?'self':'companion',text:reply.content.slice(0,1201)});
        events.add(id);
        for (const source of ids) if (source!==id) sources.add(source);
      }
      return { items:[...items.values()], sources:[...sources], events:[...events] };
    });
  }

  private async run(batch:ExperienceBatch,signal:AbortSignal,now:number):Promise<Outcome> {
    const o = this.options, store = o.store, scope = batchScope(batch), id=scope.companionId;
    const queue=store.experiences;
    const blocked = ():Outcome|undefined => {
      signal.throwIfAborted();
      const room=store.getConversation(scope.conversationId);
      if (!queue.owns(batch) || !room || room.dissolvedAt || !room.memberIds.includes(id) ||
        room.securityDomainId!==scope.securityDomainId || room.revision!==batch.revision ||
        store.growth.ensure(id).id!==batch.path || store.withdrawnIn(id,batch.domain,[batch.id]).size) return 'withdrawn';
      if (!store.getCompanion(id)?.enabled || !o.enabled(scope)) return 'disabled';
      if (companionQuietUntil(store,id)>Math.max(now,Date.now())) return 'quiet';
      if (o.busy(scope)) return 'busy';
    };
    const unavailable=blocked();
    if (unavailable) return unavailable;
    if (batch.id.startsWith('daily-review-')) return writeDailyReview(o,batch,signal,blocked);
    const candidate=this.material(batch);
    if (!candidate.items.length) return batch.payload?'withdrawn':'skipped';
    const {covered,waiting}=await this.liveNotes(batch,candidate.events,signal);
    const paused=blocked();
    if (paused) return paused;
    if (waiting) return 'memory';
    const snapshot=this.material(batch,covered);
    if (!snapshot.items.length) return batch.payload?'withdrawn':'skipped';
    const serialized=JSON.stringify(snapshot);
    const snapshotHash=createHash('sha256').update(serialized).digest('hex');
    const check = () => blocked() ?? (JSON.stringify(this.material(batch,covered))!==serialized?'withdrawn':undefined);
    if (!batch.payload) {
      const model=o.model();
      if (!model.apiKey || !model.model) return 'model';
    }
    const revision=await o.prepare(scope);
    const changed=check();
    if (changed) return changed;
    let input:BotMemoryWrite;
    let indexed=false;
    const withdrawn = (entry:BotMemoryWrite) => store.withdrawnIn(id,batch.domain,[batch.id,...entry.derivedNoteIds??[],
      ...entry.derivedEventIds??[],...entry.derivedMessageIds??[]]).size>0;
    if (batch.payload) {
      const staged=JSON.parse(batch.payload) as {input:BotMemoryWrite;snapshotHash:string};
      input=staged.input;
      if (staged.snapshotHash!==snapshotHash || input.sourceEventId!==batch.id || input.sourceRootEventId!==batch.id ||
        input.diaryDate!==batch.day || !input.content.trim() || !snapshot.events.every(event=>input.derivedEventIds?.includes(event)) ||
        !snapshot.sources.every(source=>input.derivedMessageIds?.includes(source)) || withdrawn(input)) return 'withdrawn';
      const receipt=await o.receipt?.(scope,input,signal);
      if (receipt==='withdrawn') return 'withdrawn';
      const stale=check();
      if (stale || withdrawn(input)) return stale ?? 'withdrawn';
      indexed=receipt==='indexed';
      // A different withdrawal in this domain may have advanced the watermark.
      // Verify the entire derivation again and retain the identical body/key.
      if (!indexed && input.expectedSourceRevision!==revision) {
        if (!receipt) return 'memory';
        input={...input,expectedSourceRevision:revision};
        if (!queue.stage(batch,input,[],snapshotHash)) return 'withdrawn';
      }
    } else {
      if (batch.legacy) {
        // Without a durable body, only a proven absence allows regeneration.
        // Existing notes conflict with the deliberately empty content hash.
        if (!o.receipt) return 'legacy';
        try {
          const proof=await o.receipt(scope,{sourceEventId:batch.id,sourceRootEventId:batch.id,
            content:'',diaryDate:batch.day},signal);
          if (proof!=='absent') return proof==='withdrawn'?'withdrawn':'legacy';
        } catch (error) {
          if ((error as {code?:string})?.code==='MEMORY_CONFLICT') return 'legacy';
          throw error;
        }
        const stale=check();
        if (stale) return stale;
      }
      let declined:Outcome='interrupted';
      const draft=await writeExperience(o,scope,batch.path,batch.id,batch.day,snapshot.items,signal,{
        number:batch.attempts,
        allowed:()=>!blocked(),
        rejected:reason=>{declined=reason==='keep'?'skipped':reason;},
      });
      if (!draft) return check() ?? declined;
      signal.throwIfAborted();
      if (!queue.owns(batch) || JSON.stringify(this.material(batch,covered))!==serialized ||
        store.withdrawnIn(id,batch.domain,draft.contextIds).size) return 'withdrawn';
      input={content:draft.content,tags:draft.tags.join(','),diaryDate:batch.day,sourceEventId:batch.id,
        sourceRootEventId:batch.id,sourceMessageIds:[batch.id],expectedSourceRevision:revision,
        derivedEventIds:[...new Set([...snapshot.events,...draft.derivedEventIds])],
        derivedMessageIds:[...new Set([...snapshot.sources,...draft.derivedMessageIds])],derivedNoteIds:draft.derivedNoteIds};
      // Persist the generated text before the next asynchronous boundary.
      if (!queue.stage(batch,input,[...snapshot.events,...snapshot.sources,...draft.contextIds],snapshotHash)) return 'withdrawn';
      const pause=blocked();
      if (pause) return pause;
      if (await o.prepare(scope)!==revision) return 'memory';
    }
    // Pending receipts need the idempotent native sync in drainDiary. Indexed
    // receipts need only the local acknowledgement and reflection links.
    const stale=check();
    if (stale || withdrawn(input)) return stale ?? 'withdrawn';
    if (!indexed && !await o.write(scope,input,signal)) return 'withdrawn';
    const after=blocked();
    if (after) return after;
    if (snapshot.items.some(item=>item.speakerRole==='user') && !snapshot.items.some(item=>item.kind==='schedule') &&
        store.getConversation(scope.conversationId)?.kind==='direct') {
      // Direct review may use the diary, but not as independent corroboration
      // for any of the very same conversations that went into it.
      store.reflections.diary(id,batch.path,scope.conversationId,batch.id,Date.now(),[...snapshot.sources,...snapshot.events]);
    }
    return 'indexed';
  }
}
