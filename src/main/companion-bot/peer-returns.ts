import { createHash } from 'node:crypto';
import type { BotStore, BotTaskSql } from './store';
import type { BotEvent } from './types';
import { BotContactStatus } from './contact-status';

const key = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Route = { event_id: string; source_event_id: string; source_epoch: number; target_epoch: number; result_event_id: string | null; return_event_id: string | null };
type SettledPeer = { request: BotEvent; result: BotEvent };
export const BOT_PEER_RETURN_SOURCE = 'peer-return-v1';

/** A contact is a request with a durable return address, not an autonomous
 * conversation loop. Only the addressed worker's committed result crosses this
 * boundary. Fan-out joins once; nested delegation completes its parent only
 * after the delegate has processed its own workers' results. */
export class BotPeerReturns {
  constructor(private readonly store: BotStore) {}
  register(source: BotEvent, targets: readonly BotEvent[]): void {
    this.store.taskTransaction(sql => {
      const live = this.store.getEvent(source.id), room = this.store.getConversation(source.conversationId);
      if (!live || !room || room.dissolvedAt || room.revision !== source.aclRevision || !room.memberIds.includes(source.companionId)
        || this.store.withdrawnIn(source.companionId, source.securityDomainId, this.store.eventSourceIds(source.id)).size) throw Error('伙伴委托的原始会话授权已失效。');
      for (const target of targets) {
        if (target.senderId !== source.companionId || target.causationId !== source.id || target.correlationId !== source.correlationId) throw Error('伙伴回传路径与实际委托不符。');
        sql.prepare('INSERT OR IGNORE INTO bot_peer_returns(event_id,source_event_id,source_epoch,target_epoch) VALUES(?,?,?,?)')
          .run(target.id, source.id, this.store.getLane(source.laneId)!.epoch, this.store.getLane(target.laneId)!.epoch);
        if (target.sourceMessageId.startsWith(source.id + ':'))
          this.store.setMetadata(`peer-contact-receipt:${source.id}:room:${target.id}`, JSON.stringify({
            recipientId: target.companionId, conversationId: target.conversationId, messageId: target.sourceMessageRecordId, destination: 'peer' }));
      }
    });
  }
  isDirected(event: BotEvent): boolean {
    return event.sourceInstanceId === BOT_PEER_RETURN_SOURCE || !!this.store.taskTransaction(sql => sql.prepare('SELECT 1 FROM bot_peer_returns WHERE event_id=? OR source_event_id=? LIMIT 1').get(event.id,event.id));
  }
  /** Carry only this recipient's private assignments from the same task.
   * An ambiguous link to multiple public topics grants no implicit transfer. */
  privateBriefs(event: BotEvent, topicId: string, messageId?: string) {
    return this.store.taskTransaction(sql => {
      if (!sql.prepare('SELECT 1 FROM bot_topic_events WHERE event_id=? AND conversation_id=? AND topic_id=?').get(event.id,event.conversationId,topicId)) return [];
      const query = `WITH organizers AS (
        SELECT DISTINCT parent.companion_id, parent.conversation_id, call.correlation_id
        FROM bot_topic_events t JOIN bot_inbox call ON call.id=t.event_id
        JOIN bot_peer_returns branch ON branch.event_id=call.id JOIN bot_inbox parent ON parent.id=branch.source_event_id
        WHERE t.topic_id=? AND call.conversation_id=? AND call.acl_revision=? AND call.companion_id=?
        UNION SELECT parent.companion_id,parent.conversation_id,parent.correlation_id FROM bot_group_task_topics g
          JOIN bot_inbox parent ON parent.id=g.source_event_id WHERE g.topic_id=?
      )
      SELECT p.id, r.source_event_id, r.source_epoch, r.target_epoch FROM bot_inbox p
      JOIN bot_peer_returns r ON r.event_id=p.id JOIN bot_inbox owner ON owner.id=r.source_event_id
      JOIN bot_conversations peer ON peer.id=p.conversation_id AND peer.kind='peer'
      JOIN bot_messages m ON m.id=p.source_record_id AND m.status='sent'
      WHERE p.companion_id=? AND m.sequence<? AND p.source='companion'
      AND ((owner.conversation_id=? AND EXISTS(SELECT 1 FROM bot_topic_events t WHERE t.event_id=owner.id AND t.topic_id=?))
      OR EXISTS(SELECT 1 FROM organizers g WHERE g.companion_id=owner.companion_id AND g.conversation_id=owner.conversation_id
        AND g.correlation_id=p.correlation_id AND NOT EXISTS(
          SELECT 1 FROM bot_inbox owner2 JOIN bot_group_task_topics gx ON gx.source_event_id=owner2.id
          WHERE owner2.correlation_id=p.correlation_id AND owner2.companion_id=owner.companion_id AND gx.topic_id<>?)
        AND NOT EXISTS(
          SELECT 1 FROM bot_inbox other JOIN bot_conversations other_room ON other_room.id=other.conversation_id AND other_room.kind='group'
          JOIN bot_topic_events ot ON ot.event_id=other.id WHERE other.correlation_id=p.correlation_id
          AND other.companion_id=p.companion_id AND other.sender_id=p.sender_id AND ot.topic_id<>?)))`;
      const args = [topicId,event.conversationId,event.aclRevision,event.companionId,topicId,event.companionId,
        this.store.getMessage(event.replyMessageId)!.sequence,event.conversationId,topicId,topicId,topicId];
      type BoundRequest = Pick<Route,'source_event_id'|'source_epoch'|'target_epoch'> & {id:string};
      const candidates = (order:'ASC'|'DESC',limit:number) => sql.prepare(query+` ORDER BY m.sequence ${order} LIMIT ?`).all(...args,limit) as BoundRequest[];
      const rows = messageId ? sql.prepare(query+' AND m.id=? LIMIT 1').all(...args,messageId) as BoundRequest[]
        : [...candidates('ASC',1), ...candidates('DESC',3).reverse()];
      return [...new Map(rows.map(row => [row.id,row])).values()].flatMap(row => {
        const request = this.store.getEvent(row.id), owner = this.store.getEvent(row.source_event_id);
        if (!request || !owner || !this.valid(request,row.target_epoch) || !this.valid(owner,row.source_epoch)) return [];
        const message = this.store.getMessage(request.sourceMessageRecordId)!;
        for (const sourceId of new Set([message.id,...this.store.eventSourceIds(request.id)]))
          sql.prepare('INSERT OR IGNORE INTO bot_peer_bridges VALUES(?,?,?,?,?)').run(event.companionId,request.securityDomainId,sourceId,event.conversationId,event.replyMessageId);
        return [{messageId:message.id,from:message.senderName,clipped:message.content.length>900,text:message.content.length<=900 ? message.content : message.content.slice(0,600)+' … '+message.content.slice(-297)}];
      });
    });
  }
  canReadResult(event: BotEvent, messageId: string, retain = false): boolean {
    return this.store.taskTransaction(sql=>{
      const route=sql.prepare(`SELECT r.* FROM bot_peer_returns r JOIN bot_inbox i ON i.id=r.result_event_id
        JOIN bot_inbox source ON source.id=r.source_event_id
        WHERE i.reply_message_id=? AND source.conversation_id=? AND source.companion_id=? LIMIT 1`)
        .get(messageId,event.conversationId,event.companionId) as Route|undefined;
      const source=route&&this.store.getEvent(route.source_event_id),request=route&&this.store.getEvent(route.event_id),result=route?.result_event_id&&this.store.getEvent(route.result_event_id);
      if (!route || !source || !request || !result || source.companionId !== event.companionId
        || !this.valid(source, route.source_epoch) || !this.valid(request, route.target_epoch)
        || !this.readableResult(source, result, route.target_epoch)) return false;
      if (retain) this.bridgeSources(sql, [{request, result}], event.conversationId, event.replyMessageId);
      return true;
    });
  }
  /** Read only the returns registered by this turn. An incomplete batch stays
   * eligible for the durable continuation once the requester yields. */
  inlineResults(source: BotEvent) {
    return this.store.taskTransaction(sql => {
      const routes = this.routes(sql, source.id);
      if (!routes.length) return { status: 'unhandled' as const };
      if (!this.valid(source, routes[0]!.source_epoch)) throw Error('伙伴委托的原始会话授权已失效。');
      const results: SettledPeer[] = [];
      const branches: { companionId: string; requestMessageId: string; state: string }[] = [];
      let pending = 0, running = false;
      for (const route of routes) {
        const request = this.store.getEvent(route.event_id);
        const result = route.result_event_id ? this.store.getEvent(route.result_event_id) : undefined;
        if (!request || !this.valid(request, route.target_epoch)
          || route.result_event_id && (!result || !this.readableResult(source, result, route.target_epoch))) {
          return { status: 'unavailable' as const };
        }
        if (result) results.push({ request, result });
        else {
          pending++;
          running ||= request.status === 'running';
        }
        branches.push({ companionId: request.companionId, requestMessageId: request.sourceMessageRecordId,
          state: result ? 'settled' : request.status === 'done' ? 'waiting-for-delegates' : request.status });
      }
      if (pending) return { status: 'pending' as const, pending, running, branches };

      const items = this.resultItems(results);
      this.bridgeSources(sql, results, source.conversationId, source.replyMessageId);
      return { status: 'ready' as const, results: items, receipt: this.receipt(source, results) };
    });
  }
  /** Called inside terminal settlement's transaction: a crash cannot commit a
   * worker result while losing its return notification. No network/model I/O. */
  settled(event: BotEvent, peerResultsReceipt?: string): void {
    this.store.taskTransaction(sql => {
      const continuation = event.sourceInstanceId === BOT_PEER_RETURN_SOURCE ? event.payload.peerReturn as { assignmentEventId?: string } | undefined : undefined;
      const assignmentId = continuation?.assignmentEventId ?? event.id;
      // The visible acknowledgement of a delegated task is not its completion.
      if (event.status!=='done' || !sql.prepare('SELECT 1 FROM bot_peer_returns WHERE source_event_id=? LIMIT 1').get(event.id)) {
        sql.prepare('UPDATE bot_peer_returns SET result_event_id=? WHERE event_id=? AND result_event_id IS NULL').run(event.id,assignmentId);
      }
      const route = sql.prepare('SELECT source_event_id FROM bot_peer_returns WHERE event_id=?').get(assignmentId) as {source_event_id:string}|undefined;
      if (route) this.flush(route.source_event_id);
      this.flush(event.id, peerResultsReceipt); // Workers can finish before their requester settles.
    });
  }
  private valid(event: BotEvent, epoch: number): boolean {
    const room = this.store.getConversation(event.conversationId);
    return !!room && !room.dissolvedAt && room.revision === event.aclRevision && room.memberIds.includes(event.companionId)
      && !!this.store.getCompanion(event.companionId) && this.store.getCompanion(event.companionId)?.enabled !== false && this.store.getLane(event.laneId)?.epoch === epoch
      && !this.store.withdrawnIn(event.companionId,event.securityDomainId,this.store.eventSourceIds(event.id)).size;
  }
  private readableResult(source: BotEvent, result: BotEvent, epoch: number): boolean {
    return this.valid(result, epoch) && this.store.isMessageVisibleToCompanion(result.replyMessageId, source.companionId)
      && !this.store.withdrawnIn(source.companionId, result.securityDomainId, [result.replyMessageId]).size;
  }
  private routes(sql: BotTaskSql, sourceId: string): Route[] {
    return sql.prepare('SELECT * FROM bot_peer_returns WHERE source_event_id=? ORDER BY event_id').all(sourceId) as Route[];
  }
  private receipt(source: BotEvent, results: SettledPeer[]): string {
    return key([source.id, ...results.map(({ result }) => result.id)]);
  }
  private consumed(sql: BotTaskSql, source: BotEvent, results: SettledPeer[], nativeReceipt?: string): boolean {
    return !!this.store.getMessage(source.replyMessageId)?.content.trim() && (nativeReceipt === this.receipt(source, results)
      || results.every(({ result }) => sql.prepare(`SELECT 1 FROM bot_peer_bridges
        WHERE source_owner=? AND source_id=? AND target_message_id=? LIMIT 1`).get(source.companionId, result.replyMessageId, source.replyMessageId)));
  }
  canFinalize(source: BotEvent, nativeReceipt?: string): boolean {
    return this.store.taskTransaction(sql => {
      const routes = this.routes(sql, source.id);
      if (!routes.length) return true;
      const results = routes.flatMap(route => {
        const request = this.store.getEvent(route.event_id), result = route.result_event_id && this.store.getEvent(route.result_event_id);
        return request && result && this.valid(request, route.target_epoch) && this.readableResult(source, result, route.target_epoch) ? [{ request, result }] : [];
      });
      return results.length === routes.length && this.consumed(sql, source, results, nativeReceipt);
    });
  }
  // Relay only the delivery state and sender of explicitly requested direct
  // sends further up the tree. Read live receipts, including inline joins.
  private downstreamDeliveries(assignment: BotEvent) {
    return this.store.taskTransaction(sql => {
      const pending = [assignment], visited = new Set<string>();
      const deliveries = new Map<string, {companionId: string; state: string}>();
      const contacts = new BotContactStatus(this.store);
      while (pending.length) {
        const source = pending.pop()!;
        if (visited.has(source.id)) continue;
        visited.add(source.id);
        for (const route of this.routes(sql, source.id)) {
          const request = this.store.getEvent(route.event_id);
          if (!request || !this.valid(source, route.source_epoch) || !this.valid(request, route.target_epoch)) continue;
          if (this.store.hasPeerUserReplyGrant(request.id)) {
            const receipt = contacts.userDelivery(source, request, 'user');
            if (['published','delivered','failed'].includes(receipt.state))
              deliveries.set(request.id, { companionId: request.companionId, state: receipt.state });
          }
          pending.push(request);
          const resumed = route.return_event_id && this.store.getEvent(route.return_event_id);
          if (resumed && resumed.causationId === source.id && resumed.sourceInstanceId === BOT_PEER_RETURN_SOURCE
            && this.valid(resumed, route.source_epoch)) pending.push(resumed);
        }
      }
      return [...deliveries.values()];
    });
  }
  private resultItems(results: SettledPeer[]) {
    const contentLimit = Math.min(16000, Math.floor(48000 / results.length));
    return results.map(({ request, result }) => {
      const message = this.store.getMessage(result.replyMessageId)!;
      const published = message.status === 'sent';
      const content = published ? message.content : '';
      const origin = request.causationId && this.store.getEvent(request.causationId);
      const delivery = origin && this.store.hasPeerUserReplyGrant(request.id)
        ? new BotContactStatus(this.store).userDelivery(origin, request, 'user') : undefined;
      const downstreamUserDeliveries = this.downstreamDeliveries(request);
      return { companionId: result.companionId, companionName: this.store.getCompanion(result.companionId)!.name,
        requestEventId: request.id, requestMessageId: request.sourceMessageRecordId, conversationId: result.conversationId,
        messageId: message.id, status: result.status, content: content.slice(0, contentLimit), contentIsExcerpt: content.length > contentLimit,
        error: result.error, attachmentIds: published ? message.attachments?.map(ref => ref.id) ?? [] : [],
        ...(published ? { readArgs: { messageId: message.id, offset: 0, limit: 1200 } } : {}),
        userDirectDelivery: delivery?.state === 'published' || delivery?.state === 'delivered',
        ...(delivery ? { userDelivery: delivery } : {}),
        ...(downstreamUserDeliveries.length ? { downstreamUserDeliveries } : {}) };
    });
  }
  private bridgeSources(sql: BotTaskSql, results: SettledPeer[], conversationId: string, replyId: string): void {
    for (const { result } of results) for (const sourceId of this.store.eventSourceIds(result.id))
      sql.prepare('INSERT OR IGNORE INTO bot_peer_bridges VALUES(?,?,?,?,?)').run(result.companionId, result.securityDomainId, sourceId, conversationId, replyId);
  }
  private flush(sourceId: string, peerResultsReceipt?: string): void {
    this.store.taskTransaction(sql => {
      const routes = this.routes(sql, sourceId);
      const source = this.store.getEvent(sourceId);
      if (!source || !routes.length || routes.some(route => route.return_event_id || !route.result_event_id)
        || ['queued','running'].includes(source.status)) return;
      // Interrupting a spoken reply stops that utterance. Already accepted
      // assignments still return via a new turn in the original topic.
      const interruptedCall = source.status === 'cancelled' && this.store.getMetadata('meeting-interrupted:' + source.id) === '1';
      if ((source.status !== 'done' && !interruptedCall) || !this.valid(source,routes[0]!.source_epoch)) return;
      const results = routes.map(route => ({ route, request: this.store.getEvent(route.event_id)!, result: this.store.getEvent(route.result_event_id!)! }));
      if (results.some(({route,request,result}) => !request || !result || !this.valid(request,route.target_epoch) || !this.readableResult(source,result,route.target_epoch))) return;
      // An HTTP response can be lost before the model receives it. Suppress
      // the fallback only when the native reply proves it used this whole batch
      // or the requester explicitly read each publication through chat history.
      if (!interruptedCall && this.consumed(sql, source, results, peerResultsReceipt)) {
        sql.prepare('UPDATE bot_peer_returns SET return_event_id=? WHERE source_event_id=?').run(source.id,source.id);
        const assignment=source.sourceInstanceId===BOT_PEER_RETURN_SOURCE?(source.payload.peerReturn as {assignmentEventId:string}).assignmentEventId:source.id;
        sql.prepare('UPDATE bot_peer_returns SET result_event_id=? WHERE event_id=? AND result_event_id IS NULL').run(source.id,assignment);
        const parent=sql.prepare('SELECT source_event_id FROM bot_peer_returns WHERE event_id=?').get(assignment) as {source_event_id:string}|undefined;
        if(parent)this.flush(parent.source_event_id);
        return;
      }
      const room = this.store.getConversation(source.conversationId)!;
      const items = this.resultItems(results);
      const last = results.reduce((latest,item)=>this.store.getMessage(item.result.replyMessageId)!.sequence>this.store.getMessage(latest.replyMessageId)!.sequence?item.result:latest,results[0]!.result), speaker = this.store.getCompanion(last.companionId)!;
      const id = 'event-'+key(['peer-return',source.id]), replyId = 'reply-'+id;
      const previous = source.sourceInstanceId === BOT_PEER_RETURN_SOURCE ? source.payload.peerReturn as {assignmentEventId:string} : undefined;
      const assignment = previous ? this.store.getEvent(previous.assignmentEventId)! : source;
      const payload = { hop: Number(source.payload.hop ?? 0), directedPeer: true,
        peerReturn: { assignmentEventId: previous?.assignmentEventId ?? source.id, sourceEventId: source.id,
          originalMessageId: assignment.sourceMessageRecordId, coordinatorId: source.companionId,
          returnTo: { conversationId: assignment.conversationId, senderId: assignment.senderId, senderType: assignment.senderType },
          request: assignment.content.slice(0,4000), results: items } };
      const content = JSON.stringify({ type:'peer-results', results:items });
      const stamp = new Date().toISOString();
      // Reuse the actual published peer message. There is no forged incoming
      // bubble in the user's direct room and no membership expansion.
      sql.prepare('INSERT OR IGNORE INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(replyId,id,room.id,source.companionId,this.store.getCompanion(source.companionId)!.name,'companion','','queued','message',source.correlationId,stamp);
      // This is a reserved return of work already admitted, not fresh automatic
      // discussion. Capacity limits must never silently drop its completion.
      sql.prepare(`INSERT OR IGNORE INTO bot_inbox(id,lane_id,conversation_id,companion_id,source,source_instance_id,source_message_id,sender_id,sender_type,sender_name,scope_id,domain_id,acl_revision,kind,content,payload_json,correlation_id,causation_id,source_record_id,reply_message_id,status,occurred_at,received_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,source.laneId,room.id,source.companionId,'companion',BOT_PEER_RETURN_SOURCE,last.replyMessageId,
          speaker.id,'companion',speaker.name,room.audienceScopeId,room.securityDomainId,room.revision,'message',content,JSON.stringify(payload),source.correlationId,source.id,last.replyMessageId,replyId,'queued',stamp,stamp);
      sql.prepare('UPDATE bot_peer_returns SET return_event_id=? WHERE source_event_id=?').run(id,source.id);
      // A withdrawal in any worker's domain must also invalidate the returned
      // summary. Existing durable withdrawal propagation handles the bridge.
      this.bridgeSources(sql, results, room.id, replyId);
    });
  }
}
