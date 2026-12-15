import { createHash } from 'node:crypto';
import type { BotApprovalEntry, BotPendingAction, BotPendingQuestion } from '../../shared/companion-bot';
import type { NativeHostEvent } from '../dsh/native-host-client';
import type { BotStore } from './store';
import type { BotConversation, BotEvent } from './types';

/** Only a live DSH dispatch can request permission. Replaying the stored execution
 * log on restart would resurrect cancelled prompts. Child sessions can reuse IDs. */
export class BotDshApprovals {
  readonly pending = new Map<string, BotPendingQuestion & Pick<BotPendingAction, 'scope' | 'nativeIntent'>>();
  private readonly answers = new Map<string, (approved: boolean) => Promise<boolean>>();
  private readonly decided = new Set<string>();
  constructor(readonly event: BotEvent, readonly signal: AbortSignal,
    private readonly onChange?: (entry: BotApprovalEntry) => void) {}

  async answer(id: string, approved: boolean) {
    const submit = this.answers.get(id);
    if (!submit || this.signal.aborted || !this.pending.has(id)) return false;
    this.answers.delete(id);
    try { return await submit(approved); }
    catch (error) {
      if (this.pending.has(id) && !this.signal.aborted) this.answers.set(id, submit);
      throw error;
    }
  }

  update(update: NativeHostEvent, decide?: (requestId: string, approved: boolean) => Promise<boolean>) {
    if (update.type !== 'approval_required' && update.type !== 'approval_decided') return false;
    let requestId: unknown, outcome: unknown;
    try { ({ requestId, outcome } = JSON.parse(update.text ?? '')); } catch { return false; }
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 512) return false;
    const { event } = this;
    const id = createHash('sha256').update(JSON.stringify([event.id, update.nativeSessionId, requestId])).digest('hex');
    if (update.type === 'approval_decided') {
      this.decided.add(id);
      this.answers.delete(id);
      if (!this.pending.delete(id)) return false;
      this.onChange?.({ kind: 'decision', id, outcome: outcome === 'allowed-once' ? 'allowed'
        : outcome === 'rejected' || outcome === 'unavailable' ? 'declined' : outcome === 'cancelled' ? 'cancelled' : 'resolved' });
      return true;
    }
    if (this.decided.has(id) || this.pending.has(id)) return false;
    // Leave the request ID, permission reason and parameters in the original DSH session.
    const tool = update.toolName?.trim().slice(0,100) || '';
    const nativeIntent = update.nativeIntent === 'plan' || update.nativeIntent === 'reply' ? update.nativeIntent : undefined;
    const scope = !nativeIntent && decide && (update.scope === 'system-input' || update.scope === 'application' && tool) ? update.scope : undefined;
    if (scope && decide) this.answers.set(id, decide.bind(undefined, requestId));
    this.pending.set(id, { id, conversationId:event.conversationId, companionId:event.companionId,
      messageId:event.replyMessageId, text:tool, scope, nativeIntent });
    this.onChange?.({ kind: 'approval', id, tool, nativeIntent });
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
