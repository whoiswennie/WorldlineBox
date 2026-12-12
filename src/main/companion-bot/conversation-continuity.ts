import { z } from 'zod';
import type { BotStore } from './store';
import type { BotConversation, BotEvent, BotMessage } from './types';
import { BotAgentMemoryScopes, type AgentMemorySelection } from './agent-memory-scope';
import { botMessageEvidence } from '../../shared/bot-message-content';
import { botLocalTimestamp } from './context';
import { canContactFromTurn } from './participant-request';

const id = z.string().min(1).max(160);
export const botConversationReadSchema = z.strictObject({
  operation: z.enum(['list', 'read', 'message']), name: z.string().trim().max(200).optional(), conversationId: id.optional(), cursor: id.optional(),
  before: z.number().int().min(1).optional(), messageId: id.optional(), offset: z.number().int().min(0).max(1000000).optional(),
  limit: z.number().int().min(1).max(1200).optional(),
});
export type BotConversationRead = z.infer<typeof botConversationReadSchema>;
type PublishedRow = { id: string; projection_sequence: number; published_at: number };

/** A companion's actual published conversations, read on demand from SQLite.
 * This is independent of VCP projection/semantic-index completion. It does not
 * merge another participant's private Worker notices into a shared transcript. */
export class BotConversationContinuity {
  constructor(private readonly store: BotStore) {}
  private scopes() { return new BotAgentMemoryScopes(this.store); }
  activity(event: BotEvent) {
    const room = this.store.getConversation(event.conversationId);
    if (room?.kind !== 'direct' || !room.memberIds.includes('user')) return undefined;
    return { authority: 'published-chat-journal' as const, companionId: event.companionId, readTool: 'agent_conversations' as const,
      conversations: this.scopes().recentScopes(event, { limit: 6 }).filter(room => !room.current).slice(0, 5)
        .map(room => ({ ...room, createdAt: botLocalTimestamp(room.createdAt) })),
      meaning: '这是你本人参与的其他聊天的最新已发布消息索引；未处理事件或记忆尚未索引，不表示对方没有回复。需要内容时用read核实。' };
  }
  private published(selection: AgentMemorySelection, messageId: string): { message: BotMessage; publication: PublishedRow } {
    selection.assertCurrent();
    const publication = this.store.taskTransaction(sql => sql.prepare(`SELECT m.id,p.sequence AS projection_sequence,p.timestamp AS published_at
      FROM bot_history_projection p JOIN bot_messages m ON m.id=p.message_id
      WHERE m.id=? AND m.conversation_id=? AND m.status='sent' AND (m.kind='message' AND m.sender_type IN ('user','companion') OR m.kind='world_observation')
      AND m.sender_id<>'task-service' AND NOT EXISTS(SELECT 1 FROM bot_inbox source WHERE source.source_record_id=m.id AND source.source='task')`)
      .get(messageId, selection.scope.conversationId)) as PublishedRow | undefined;
    const message = publication && this.store.getMessage(publication.id);
    if (!message || !publication
      || this.store.withdrawnIn(selection.scope.companionId, selection.scope.securityDomainId, [message.id]).size)
      throw new Error('该消息不属于本伙伴可回查的已发布聊天内容。');
    return { message, publication };
  }
  private retain(event: BotEvent, selection: AgentMemorySelection, ids: string[]) {
    this.scopes().retainSources(event, selection, { available: true,
      provenance: { revision: '0', sourceEventIds: [], sourceMessageIds: ids } });
  }
  private audience(event: BotEvent) {
    // A private instruction must never be discoverable by enumerating chats
    // from a shared room. Peer delegates may verify the public discussion for
    // their own assignment, where everyone in the peer room is also a member.
    const origin = this.scopes().currentOrigin(event);
    const desktop = origin.kind === 'direct' && origin.memberIds.includes('user') && event.source !== 'presence';
    const audience = desktop ? { sql:'1', args:[] } : origin.kind === 'peer' ? {
      sql:`(c.id=? OR (c.kind='group'
        AND (EXISTS(SELECT 1 FROM bot_inbox i WHERE i.conversation_id=c.id AND i.correlation_id=? AND i.acl_revision=c.revision)
          OR EXISTS(SELECT 1 FROM bot_native_topics t JOIN bot_group_task_topics g ON g.topic_id=t.id
            JOIN bot_inbox author ON author.id=g.source_event_id
            WHERE t.conversation_id=c.id AND t.acl_revision=c.revision AND author.correlation_id=?))
        AND NOT EXISTS(SELECT 1 FROM bot_members p WHERE p.conversation_id=? AND NOT EXISTS(
          SELECT 1 FROM bot_members g WHERE g.conversation_id=c.id AND g.member_id=p.member_id))))`,
      args:[origin.id, event.correlationId, event.correlationId, origin.id],
    } : {sql:'c.id=?',args:[origin.id]};
    const retired = this.store.developmentDefaultCleanup()?.conversationIds ?? [];
    return {origin,desktop,audience,retired};
  }
  /** Discovery is read-only. A peer cannot post into a group on its own
   * initiative just because a moderator shared the same task with it. */
  sharedGroups(event: BotEvent) {
    const {origin,audience,retired} = this.audience(event);
    if (origin.kind !== 'peer') return [];
    const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT c.id,c.title, EXISTS(
      SELECT 1 FROM bot_inbox pending WHERE pending.conversation_id=c.id AND pending.correlation_id=?
      AND pending.companion_id=? AND pending.acl_revision=c.revision AND pending.status IN ('queued','running')) AS scheduled
      FROM bot_conversations c WHERE c.kind='group' AND ${audience.sql}
      AND NOT EXISTS(SELECT 1 FROM bot_metadata d WHERE d.key='conversation-dissolved:'||c.id AND d.value<>'')
      AND c.id NOT IN (SELECT value FROM json_each(?)) ORDER BY c.id LIMIT 8`)
      .all(event.correlationId,event.companionId,...audience.args,JSON.stringify(retired))) as {id:string;title:string;scheduled:number}[];
    return rows.map(({id,title,scheduled}) => ({id,title,readOnly:true,turnScheduled:!!scheduled}));
  }
  read(event: BotEvent, input: BotConversationRead) {
    const {origin,desktop,audience,retired} = this.audience(event);
    if (input.operation === 'list') {
      const limit = Math.min(input.limit ?? 15, 30);
      const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT c.id, c.title, c.kind FROM bot_conversations c
        WHERE c.id>? AND instr(lower(c.title),lower(?))>0 AND ${audience.sql}
        AND NOT EXISTS(SELECT 1 FROM bot_metadata d WHERE d.key='conversation-dissolved:'||c.id AND d.value<>'')
        AND c.id NOT IN (SELECT value FROM json_each(?))
        ORDER BY c.id LIMIT ?`).all(input.cursor ?? '', input.name ?? '', ...audience.args, JSON.stringify(retired), limit+1)) as Pick<BotConversation,'id'|'title'|'kind'>[];
      const page = rows.slice(0,limit);
      const manages = canContactFromTurn(event, origin);
      return { scopes:page.map(room => {
          const target = this.store.getConversation(room.id);
          const managementOperations = manages && target && !target.meeting && target.memberIds.includes(event.companionId)
            && (room.id === origin.id || origin.kind === 'direct') ? ['archive','restore',...(room.kind === 'group' ? ['dissolve'] : [])] : [];
          return {conversationId:room.id,title:room.title,kind:room.kind,current:room.id===origin.id,archived:!!target?.archived,managementOperations};
        }), hasMore:rows.length>limit,
        ...(rows.length>limit && {nextCursor:page.at(-1)!.id}), ...(desktop && !input.name && {recent:this.scopes().recentScopes(event,{limit:6})}),
        access:'local-conversations', source:'published-chat-journal',readTool:'agent_conversations' };
    }
    if (!input.conversationId) throw new Error('请先选择实际会话编号，再回查该会话。');
    if (!desktop && !this.store.taskTransaction(sql => sql.prepare(
      `SELECT 1 FROM bot_conversations c WHERE c.id=? AND ${audience.sql}`).get(input.conversationId, ...audience.args)))
      throw Error('该记录不属于当前聊天的可见范围。');
    const room = this.store.getConversation(input.conversationId);
    if (!room || room.dissolvedAt || retired.includes(room.id)) throw Error('该会话已不存在。');
    const selected: AgentMemorySelection = {
      scope:{companionId:event.companionId,conversationId:room.id,securityDomainId:room.securityDomainId},
      sourceConversation:{id:room.id,title:room.title,kind:room.kind}, crossConversation:room.id!==origin.id,
      assertCurrent:() => {
        this.scopes().currentOrigin(event);
        const current = this.store.getConversation(room.id);
        if (!current || current.dissolvedAt || current.revision !== room.revision) throw Error('来源会话已变更，请重新读取。');
      },
    };
    if (input.operation === 'message') {
      if (!input.messageId) throw new Error('完整消息回查需要消息编号。');
      const { message, publication } = this.published(selected, input.messageId), chars = Array.from(botMessageEvidence(message));
      const offset = input.offset ?? 0, end = Math.min(chars.length, offset + Math.min(input.limit ?? 1000, 1200));
      this.retain(event, selected, [message.id]); selected.assertCurrent();
      return { sourceConversation: selected.sourceConversation, source: 'published-chat-journal', senderId: message.senderId, senderName: message.senderName,
        messageId: message.id, publicationSequence: publication.projection_sequence, publishedAt: botLocalTimestamp(new Date(publication.published_at).toISOString()),
        offset, totalChars: chars.length, text: chars.slice(offset, end).join(''), nextOffset: end < chars.length ? end : undefined, complete: end >= chars.length };
    }
    const limit = Math.min(input.limit ?? 10, 20);
    const rows = this.store.taskTransaction(sql => sql.prepare(`SELECT m.id,p.sequence AS projection_sequence,p.timestamp AS published_at
      FROM bot_history_projection p JOIN bot_messages m ON m.id=p.message_id
      WHERE p.conversation_id=? AND p.sequence<? AND m.status='sent' AND (m.kind='message' AND m.sender_type IN ('user','companion') OR m.kind='world_observation')
      AND m.sender_id<>'task-service' AND NOT EXISTS(SELECT 1 FROM bot_inbox source WHERE source.source_record_id=m.id AND source.source='task')
      ORDER BY p.sequence DESC LIMIT ?`).all(selected.scope.conversationId, input.before ?? Number.MAX_SAFE_INTEGER,
        limit + 1)) as PublishedRow[];
    const page = rows.slice(0, limit), messages = page.flatMap(row => {
      // A revoked source stays out even while its public journal row is retained.
      if (this.store.withdrawnIn(selected.scope.companionId, selected.scope.securityDomainId, [row.id]).size) return [];
      const { message } = this.published(selected, row.id), chars = Array.from(botMessageEvidence(message)), shown = chars.slice(0, 800).join('');
      return [{ id: message.id, senderId: message.senderId, senderName: message.senderName, senderType: message.senderType,
        content: shown, contentIsPreview: chars.length > 800, totalChars: chars.length,
        publicationSequence: row.projection_sequence, publishedAt: botLocalTimestamp(new Date(row.published_at).toISOString()),
        ...(chars.length > 800 ? { readArgs: { operation: 'message', conversationId: selected.scope.conversationId, messageId: message.id, offset: 0 } } : {}) }];
    }).reverse();
    this.retain(event, selected, messages.map(message => message.id)); selected.assertCurrent();
    return { sourceConversation: selected.sourceConversation, source: 'published-chat-journal', companionId: event.companionId,
      messages, hasMore: rows.length > limit, ...(rows.length > limit ? { nextBefore: page.at(-1)!.projection_sequence } : {}),
      meaning: '仅包含已真实发布的用户和伙伴聊天；这是此时可见的消息页，不是任务执行或其他房间无消息的证明。' };
  }
}
