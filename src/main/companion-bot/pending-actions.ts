import { createHash } from 'node:crypto';
import type { BotPendingAction, BotPendingQuestion } from '../../shared/companion-bot';
import type { NativeHostEvent } from '../dsh/native-host-client';
import type { BotStore } from './store';
import type { BotConversation, BotEvent } from './types';

/** Only a live DSH dispatch can request permission. Replaying the stored execution
 * log on restart would resurrect cancelled prompts. Child sessions can reuse IDs. */
export class BotDshApprovals {
  readonly pending = new Map<string, BotPendingQuestion>();
  private readonly decided = new Set<string>();
  constructor(readonly event: BotEvent, readonly signal: AbortSignal) {}

  update(update: NativeHostEvent) {
    if (update.type !== 'approval_required' && update.type !== 'approval_decided') return false;
    let requestId: unknown;
    try { requestId = JSON.parse(update.text ?? '')?.requestId; } catch { return false; }
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 512) return false;
    const { event } = this;
    const id = createHash('sha256').update(JSON.stringify([event.id, update.nativeSessionId, requestId])).digest('hex');
    if (update.type === 'approval_decided') {
      this.decided.add(id);
      return this.pending.delete(id);
    }
    if (this.decided.has(id) || this.pending.has(id)) return false;
    // Leave the permission reason, parameters and decision inside the original DSH session.
    this.pending.set(id, { id, conversationId:event.conversationId, companionId:event.companionId,
      messageId:event.replyMessageId, text:update.toolName?.trim().slice(0,100) || '' });
    return true;
  }
}

type Question = { eventId: string; question: BotPendingQuestion };
export function chatPendingActions(store: BotStore, rooms: BotConversation[], questions: Iterable<Question>,
  approvals: Iterable<BotDshApprovals>): BotPendingAction[] {
  const result: BotPendingAction[] = [];
  const add = (kind: BotPendingAction['kind'], eventId: string, item: BotPendingQuestion) => {
    const room = rooms.find(room => room.id === item.conversationId);
    if (!room || room.kind === 'peer' || room.meeting || room.dissolvedAt ||
      !room.memberIds.includes('user') || !room.memberIds.includes(item.companionId)) return;
    const event = store.getEvent(eventId);
    if (event?.status !== 'running' || event.aclRevision !== room.revision || event.conversationId !== room.id ||
      event.companionId !== item.companionId || event.replyMessageId !== item.messageId) return;
    const message = store.getMessage(item.messageId);
    if (message?.status !== 'running' || message.conversationId !== room.id || message.senderId !== event.companionId) return;
    result.push({ ...item, kind, sequence: message.sequence, text: item.text.slice(0, 180) });
  };
  for (const {eventId, question} of questions) add('question', eventId, question);
  for (const turn of approvals) {
    if (!turn.signal.aborted) for (const request of turn.pending.values()) add('approval', turn.event.id, request);
  }
  return result;
}
