import { createHash } from 'node:crypto';
import type { BotApprovalEntry, BotPendingAction, BotPendingQuestion } from '../../shared/companion-bot';
import type { NativeHostEvent } from '../dsh/native-host-client';
import type { NativeGatewayResponse } from './dsh-brain';
import type { BotStore } from './store';
import { isComputerChat } from './participant-request';
import type { BotConversation, BotEvent } from './types';

/** Only a live DSH dispatch can request permission. Replaying the stored execution
 * log on restart would resurrect cancelled prompts. Child sessions can reuse IDs. */
export class BotDshApprovals {
  readonly pending = new Map<string, BotPendingQuestion & Pick<BotPendingAction, 'scope' | 'nativeIntent'>>();
  private readonly answers = new Map<string, (approved: boolean) => Promise<boolean>>();
  // Keep extended review data out of the generic desktop/mobile action and
  // durable execution log. Only the issuing gateway token gets this view.
  private readonly reviews = new Map<string, {
    review: NonNullable<NativeHostEvent['gatewayReview']>;
    respond: (response: boolean | string) => Promise<boolean>; submitting: boolean;
  }>();
  private readonly decided = new Set<string>();
  private readonly automatic = new Set<string>();
  constructor(readonly event: BotEvent, readonly signal: AbortSignal,
    private readonly onChange?: (entry: BotApprovalEntry) => void) {}

  async answer(id: string, approved: boolean) {
    const submit = this.answers.get(id);
    if (!submit || this.signal.aborted || !this.pending.has(id)) return false;
    this.answers.delete(id);
    let accepted = false;
    try { accepted = await submit(approved); return accepted; }
    finally {
      if (!accepted && this.pending.has(id) && !this.signal.aborted) this.answers.set(id, submit);
    }
  }

  // Covers a card already open when the user switches modes, as well as
  // hosts predating the bridge policy query. A POST is not a decision receipt.
  approveWithFullAccess(id: string) {
    const request = this.pending.get(id), review = this.gatewayReview(id);
    if (!request || request.nativeIntent === 'reply' || this.signal.aborted || !this.gatewayWaiting(id) ||
      (!request.scope && review?.kind !== 'approval' && review?.kind !== 'plan')) return;
    this.automatic.add(id);
    const submit = request.scope ? this.answer(id, true) : this.gatewayRespond(id, true);
    return submit.then(accepted => {
      if (!accepted) this.automatic.delete(id);
      return accepted;
    }, error => { this.automatic.delete(id); throw error; });
  }

  isAutomatic(id: string) { return this.automatic.has(id); }

  gatewayReview(id: string) {
    return this.reviews.get(id)?.review;
  }

  // DSH can acknowledge the POST before approval_decided reaches the stream.
  // Do not present that same live card for another decision in the meantime.
  gatewayWaiting(id: string) {
    if (this.pending.get(id)?.scope) return this.answers.has(id);
    return this.pending.has(id) && !this.reviews.get(id)?.submitting;
  }

  async gatewayRespond(id: string, response: boolean | string) {
    const item = this.reviews.get(id);
    if (!item || this.signal.aborted || item.submitting || !this.pending.has(id) ||
      (item.review.kind === 'question') !== (typeof response === 'string')) return false;
    item.submitting = true;
    try {
      const accepted = await item.respond(response);
      if (!accepted) item.submitting = false;
      return accepted;
    }
    catch (error) { item.submitting = false; throw error; }
  }

  update(update: NativeHostEvent, decide?: (requestId: string, approved: boolean) => Promise<boolean>, respond?: NativeGatewayResponse) {
    if (update.type !== 'approval_required' && update.type !== 'approval_decided') return false;
    let requestId: unknown, outcome: unknown, via: unknown;
    try { ({ requestId, outcome, via } = JSON.parse(update.text ?? '')); } catch { return false; }
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 512) return false;
    const { event } = this;
    const id = createHash('sha256').update(JSON.stringify([event.id, update.nativeSessionId, requestId])).digest('hex');
    if (this.decided.has(id)) return false;
    const tool = update.toolName?.trim().slice(0,100) || '';
    const nativeIntent = update.nativeIntent === 'plan' || update.nativeIntent === 'reply' ? update.nativeIntent : undefined;
    if (update.type === 'approval_decided') {
      this.decided.add(id);
      this.answers.delete(id);
      this.reviews.delete(id);
      const automatic = this.automatic.delete(id) || via === 'full';
      if (!this.pending.delete(id)) {
        // New hosts only send a receipt for full access. Keep the audit
        // pair without ever publishing a pending action to chat or devices.
        if (via !== 'full' || outcome !== 'allowed-once') return false;
        this.onChange?.({ kind: 'approval', id, tool, nativeIntent });
      }
      this.onChange?.({ kind: 'decision', id, ...(automatic && outcome === 'allowed-once' && {via:'full'}),
        outcome: outcome === 'allowed-once' ? 'allowed'
        : outcome === 'rejected' || outcome === 'unavailable' ? 'declined' : outcome === 'cancelled' ? 'cancelled' : 'resolved' });
      return true;
    }
    if (this.pending.has(id)) return false;
    // Leave the request ID, permission reason and parameters in the original DSH session.
    const scope = !nativeIntent && decide && (update.scope === 'system-input' || update.scope === 'application' && tool) ? update.scope : undefined;
    if (scope && decide) this.answers.set(id, decide.bind(undefined, requestId));
    if (!scope && update.gatewayReview && respond)
      this.reviews.set(id, {review:update.gatewayReview, respond:respond.bind(undefined,requestId), submitting:false});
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
    if (!room || room.meeting || room.dissolvedAt || !room.memberIds.includes(item.companionId)) return;
    const event = store.getEvent(eventId);
    // The host owner can answer a native permission card without speaking in
    // the companion conversation. Never turn ordinary peer questions into user prompts.
    if (room.kind === 'peer'
      ? kind !== 'approval' || !event || !isComputerChat(event) || !room.memberIds.includes(event.senderId)
      : !room.memberIds.includes('user')) return;
    if (event?.status !== 'running' || event.aclRevision !== room.revision || event.conversationId !== room.id ||
      event.companionId !== item.companionId || event.replyMessageId !== item.messageId) return;
    const message = store.getMessage(item.messageId);
    if (message?.status !== 'running' || message.conversationId !== room.id || message.senderId !== event.companionId) return;
    result.push({ ...item, kind, sequence: message.sequence, text: item.text.slice(0, 180) });
  };
  for (const {eventId, question} of questions) add('question', eventId, question);
  for (const turn of approvals) {
    if (!turn.signal.aborted) for (const request of turn.pending.values()) {
      if (!turn.isAutomatic(request.id)) add('approval', turn.event.id, request);
    }
  }
  return result;
}
