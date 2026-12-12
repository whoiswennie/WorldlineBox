import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { BotStore, BotTaskSql } from './store';
import type { BotConversation, BotEvent, BotMessage } from './types';
import type { BotMemoryScope } from './memory-service';

const id = z.string().min(1).max(160);
const request = z.strictObject({ conversationId: id, messageId: id });
const key = (event: BotEvent) => 'pending-chat-retraction:' + event.id;
const quotedCommand = /^(?:(?:撤回|删除|删掉|收回)(?:这条|引用的这条|我引用的)(?:消息|回复)?|(?:retract|delete|unsend) (?:this|the quoted) (?:message|reply))$/iu;
const normalize = (text: string) => text.trim().replace(/[。！!.]+$/u, '').trim().replace(/^(?:请你?|麻烦你?|帮我|please\s+)\s*/iu, '');
const refusal = '仅能按用户明确指令撤回当前会话中本人已发布的普通文字回复。请让用户直接指定消息编号、引用原消息或说“撤回你上一条消息”。群内需单独点名。';

// Authenticate the target against the durable user text. A quoted excerpt,
// tool argument or delegated request is never itself a deletion instruction.
function requestedTarget(store: BotStore, event: BotEvent, room: BotConversation, source: BotMessage): string | undefined {
  let text = source.content.trim().replace(/[。！!.]+$/u, '').trim();
  const name = store.getCompanion(event.companionId)?.name;
  if (!name) return;
  if (text.startsWith('@' + name) && /^[\s，,：:]/u.test(text.slice(name.length + 1))) {
    if (room.memberIds.filter(member => store.getCompanion(member)?.name === name).length !== 1) return;
    text = text.slice(name.length + 1).replace(/^[\s，,：:]+/u, '');
  } else if (room.kind === 'group') return;
  text = normalize(text);
  const direct = /^(?:请)?(?:撤回|删除|删掉|收回|retract|delete|unsend)\s*(?:(?:你的?|你发的|这条)?(?:消息|回复)?(?:编号)?|(?:your )?(?:message|reply)?)\s*[:：]?\s*([a-z0-9_-]{10,160})$/iu.exec(text);
  if (direct) return direct[1];
  if (quotedCommand.test(text)) return source.quote?.id;
  if (!/^(?:(?:撤回|删除|删掉|收回)(?:你|你的)?(?:(?:刚刚|刚才|刚)(?:发(?:送)?的)?(?:一条|那条|的那条|那句)|上一条|前一条|最后一条)(?:消息|回复|话)?|(?:把|将)(?:你|你的)?(?:刚才发的|上一条|最后一条)(?:消息|回复)?(?:撤回|删除|删掉)|(?:retract|delete|unsend) your (?:last|previous) (?:reply|message))$/iu.test(text)) return;
  // Use publication order before the request, not reservation order. A later
  // answer cannot become the user's intended target while the model is running.
  return store.taskTransaction(sql => (sql.prepare(`SELECT m.id FROM bot_history_projection p JOIN bot_messages m ON m.id=p.message_id
    WHERE p.conversation_id=? AND m.sender_id=? AND m.status='sent' AND m.kind='message'
      AND p.sequence<(SELECT sequence FROM bot_history_projection WHERE message_id=?)
      AND NOT EXISTS(SELECT 1 FROM bot_reply_parts r WHERE r.publication_id=m.id)
    ORDER BY p.sequence DESC LIMIT 1`).get(room.id, event.companionId, source.id) as { id: string } | undefined)?.id);
}

// Ordinary quote ids remain ignored. For an explicit quoted retraction, only
// the original id and sender travel to the model, never an excerpt to erase.
export function retractionQuote(store: BotStore, room: BotConversation, text: string, messageId?: string) {
  if (!messageId || !quotedCommand.test(normalize(text.replace(/^@[^\s，,：:]+[\s，,：:]+/u, '')))) return;
  const candidate = store.getMessage(messageId);
  if (!candidate || candidate.conversationId !== room.id || candidate.senderType !== 'companion'
    || candidate.status !== 'sent' || candidate.kind !== 'message' || !room.memberIds.includes(candidate.senderId)) return;
  return { id: candidate.id, senderName: candidate.senderName, excerpt: '' };
}

function checkTarget(store: BotStore, event: BotEvent, args: z.infer<typeof request>) {
  const room = store.getConversation(event.conversationId);
  const source = store.getMessage(event.sourceMessageRecordId);
  if (!room || room.id !== args.conversationId || room.meeting || room.dissolvedAt || room.revision !== event.aclRevision
    || !['direct', 'group'].includes(room.kind) || !room.memberIds.includes(event.companionId) || !room.memberIds.includes('user')
    || event.source !== 'user' || event.senderType !== 'user' || event.senderId !== 'user' || !source
    || source.senderId !== 'user' || source.conversationId !== room.id || source.status !== 'sent'
    || requestedTarget(store, event, room, source) !== args.messageId) throw Error(refusal);
  const message = store.getMessage(args.messageId);
  if (!message || message.conversationId !== room.id || message.senderId !== event.companionId || message.senderType !== 'companion'
    || message.kind !== 'message' || message.status !== 'sent' || !message.content.trim() || message.attachments?.length
    || message.parts?.some(part => part.kind !== 'text' || part.publicationId || part.presentation || part.attachments?.length)
    || store.withdrawnIn(event.companionId, room.securityDomainId, [message.id]).size) throw Error(refusal);
  const target = store.getEvent(message.eventId);
  if (!target || target.companionId !== event.companionId || target.replyMessageId !== message.id || target.status !== 'done'
    || target.source !== 'user' || target.aclRevision !== room.revision || target.conversationId !== room.id)
    throw Error(refusal);
  const safe = store.taskTransaction(sql => sql.prepare(`SELECT 1 FROM bot_history_projection p WHERE p.message_id=? AND p.conversation_id=?
    AND p.sequence < (SELECT sequence FROM bot_history_projection WHERE message_id=?)
    AND NOT EXISTS(SELECT 1 FROM bot_publications WHERE event_id=?)
    AND NOT EXISTS(SELECT 1 FROM bot_inbox WHERE source_record_id=?)
    AND NOT EXISTS(SELECT 1 FROM bot_peer_bridges WHERE source_domain=? AND source_id IN (?,?))
    AND NOT EXISTS(SELECT 1 FROM bot_message_sources WHERE source_id IN (?,?) AND message_id<>?)
    AND NOT EXISTS(SELECT 1 FROM bot_inbox WHERE conversation_id=? AND id<>? AND
      (status='running' OR status='queued' AND dsh_event_id IS NOT NULL))`)
    .get(message.id, room.id, source.id, target.id, message.id, room.securityDomainId, target.id, message.id,
      target.id, message.id, message.id, room.id, event.id));
  if (!safe) throw Error('该消息仍在使用，或包含跨会话交付、关联回复，暂时无法单独撤回。');
  return { room, message };
}

export function stageChatRetraction(store: BotStore, event: BotEvent, args: unknown) {
  const input = request.parse(args);
  checkTarget(store, event, input);
  store.setMetadata(key(event), JSON.stringify(input));
  return { status: 'scheduled', ...input,
    instruction: '撤回将在本轮成功回复时生效。将从聊天和后续上下文移除原消息，相关记忆通过后台同步撤回。不会物理擦除原生日志。' };
}

// Keep topic ids and visible history. Only previously valid bindings may
// receive a fresh, empty DSH session. Never reactivate an older revoked lane.
function renewTopics(sql: BotTaskSql, room: BotConversation, companionId: string) {
  sql.prepare(`INSERT INTO bot_retired_memory_lanes(native_lane_id,replacement_lane_id,companion_id,conversation_id)
    SELECT b.native_lane_id,'topic-retraction-'||lower(hex(randomblob(32))),b.companion_id,b.conversation_id
    FROM bot_topic_bindings b JOIN bot_lanes l ON l.companion_id=b.companion_id AND l.conversation_id=b.conversation_id
    JOIN bot_native_topics t ON t.id=b.topic_id
    WHERE b.conversation_id=? AND b.companion_id=? AND b.lane_epoch=l.epoch-1 AND t.acl_revision=?`)
    .run(room.id, companionId, room.revision);
  sql.prepare(`INSERT OR IGNORE INTO bot_retired_memory_events(event_id,native_lane_id)
    SELECT i.id,b.native_lane_id FROM bot_inbox i JOIN bot_topic_events e ON i.id=e.event_id
    JOIN bot_topic_bindings b ON b.topic_id=e.topic_id AND b.companion_id=i.companion_id
    JOIN bot_retired_memory_lanes r ON r.native_lane_id=b.native_lane_id
    WHERE i.conversation_id=? AND i.companion_id=? AND i.dsh_event_id IS NOT NULL`).run(room.id, companionId);
  sql.prepare(`UPDATE bot_topic_bindings SET lane_epoch=lane_epoch+1,
    native_lane_id=(SELECT replacement_lane_id FROM bot_retired_memory_lanes WHERE native_lane_id=bot_topic_bindings.native_lane_id)
    WHERE conversation_id=? AND companion_id=? AND native_lane_id IN
    (SELECT native_lane_id FROM bot_retired_memory_lanes WHERE conversation_id=? AND companion_id=?)`)
    .run(room.id, companionId, room.id, companionId);
  sql.prepare(`DELETE FROM bot_topic_title_sync WHERE conversation_id=? AND companion_id=? AND native_lane_id IN
    (SELECT native_lane_id FROM bot_retired_memory_lanes WHERE conversation_id=? AND companion_id=?)`)
    .run(room.id, companionId, room.id, companionId);
}

/** Called only inside successful settlement. Keep foreign-key identities for
 * receipts but remove the text and parts, and stage exact-source VCP cleanup. */
export function commitChatRetraction(store: BotStore, event: BotEvent): BotMemoryScope[] {
  const raw = store.getMetadata(key(event));
  if (!raw || !store.hasReplyDelivery(event)) return [];
  const { room, message } = checkTarget(store, event, request.parse(JSON.parse(raw)));
  return store.taskTransaction(sql => {
    sql.prepare("UPDATE bot_messages SET kind='attention',status='cancelled',content='',attachments_json='[]',error=NULL WHERE id=?").run(message.id);
    sql.prepare('DELETE FROM bot_reply_parts WHERE message_id=?').run(message.id);
    sql.prepare("DELETE FROM bot_outbox WHERE message_id=? AND status='pending'").run(message.id);
    sql.prepare('DELETE FROM bot_metadata WHERE key=?').run(key(event));
    sql.prepare(`UPDATE bot_metadata SET value=json_set(value,'$.excerpt','') WHERE key GLOB 'message-quote:*'
      AND json_extract(value,'$.id')=?`).run(message.id);
    const owners = sql.prepare(`SELECT member_id AS id FROM bot_members WHERE conversation_id=? AND member_id<>'user'
      UNION SELECT companion_id AS id FROM bot_lanes WHERE conversation_id=?`).all(room.id, room.id) as { id: string }[];
    return owners.map(({ id: companionId }) => {
      const scope = { companionId, conversationId: room.id, securityDomainId: room.securityDomainId };
      const domain = createHash('sha256').update(JSON.stringify([companionId, room.securityDomainId])).digest('hex');
      const ids = companionId === message.senderId ? [message.id, message.eventId] : [message.id];
      for (const source of ids) sql.prepare('INSERT INTO bot_chat_retractions(domain_key,source_id,message_id) VALUES(?,?,?)')
        .run(domain, source, message.id);
      sql.prepare('INSERT OR IGNORE INTO bot_source_withdraw_outbox(domain_key,message_id) VALUES(?,?)').run(domain, message.id);
      store.growth.withdraw(sql, companionId, room.securityDomainId, ids);
      store.rotateDomain(companionId, room.securityDomainId);
      renewTopics(sql, room, companionId);
      return scope;
    });
  });
}
