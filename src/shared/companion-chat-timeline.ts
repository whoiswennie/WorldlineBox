import type { BotConversation, BotMessage, BotReplyPart, BotTurnEvent } from './companion-bot';

type Position = { at: string; afterSequence: number };
type Note = { text: string; at?: string };
export type TurnItem =
  | { kind: 'progress'; notes: Note[] }
  | { kind: 'question'; id: string; text: string; answered: boolean }
  | { kind: 'answer'; text: string }
  | (Extract<BotTurnEvent, { kind: 'approval' }> & { decision?: Extract<BotTurnEvent, { kind: 'decision' }> });
type Row = { key: string; message: BotMessage; at: string; rank: number; item?: TurnItem; streamedText?: string };

/** Reconciliation can deliver a missing early segment after a newer one.
 * Anchor it before the next known segment, without presenting the recovery
 * timestamp as the time it was originally written. Keep prompts in place. */
function positionText(events: BotTurnEvent[], parts: BotReplyPart[]) {
  const offsets = new Map<string, number>();
  events.forEach((event, i) => { if (event.kind === 'part') offsets.set(event.id, i); });
  const slots = new Map<number, BotReplyPart[]>();
  let next = events.length;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    const offset = offsets.get(part.id);
    if (offset !== undefined) next = Math.min(next, offset);
    const slot = offset === undefined ? -1 : next;
    const group = slots.get(slot);
    if (group) group.push(part);
    else slots.set(slot, [part]);
  }
  return slots;
}

/** Place public text and interaction receipts around the accepted inputs.
 * Only the main row owns a message ID, cursor, reply controls and live stream. */
export function chatTimeline(messages: BotMessage[], streams: Record<string, string>, kind?: BotConversation['kind']): Row[] {
  const chronological = kind === 'group' || kind === 'peer';
  const rows: Row[] = [];
  for (const original of messages) {
    const { id, sequence, guidedAfter, parts = [], turnEvents = [] } = original;
    const rank = Math.max(sequence, guidedAfter?.sequence ?? 0);
    const main: Row = { key: id, message: original, at: original.createdAt, rank, streamedText: streams[id] };
    if (kind === 'peer' || original.senderId === 'user' || parts.some(part => part.presentation) || (!turnEvents.length && !parts.length)) {
      rows.push(main);
      continue;
    }
    const textParts = parts.filter(part => part.kind === 'text' && part.text?.trim()).sort((a, b) => a.sequence - b.sequence);
    const last = textParts.at(-1);
    const slots = positionText(turnEvents, textParts);
    const lastPosition = last && turnEvents.find(e => e.kind === 'part' && e.id === last.id);
    const active = original.status === 'running' || original.status === 'queued';
    const afterGuide = !guidedAfter || !lastPosition || lastPosition.afterSequence >= guidedAfter.sequence;
    const latest = !lastPosition || turnEvents.findLast((event,i) => event.kind !== 'part' || slots.has(i)) === lastPosition;
    const draft = active ? main.streamedText ?? original.content : '';
    const fresh = !!draft.trim() && !textParts.some(part => part.text === draft);
    const final = latest && afterGuide && (!active || (!fresh && (!original.progress || original.progress.phase === 'generating')));
    const decisions = new Map(turnEvents.flatMap(e => e.kind === 'decision' ? [[e.id, e] as const] : []));
    const answered = new Set(turnEvents.filter(e => e.kind === 'answer').map(e => e.id));
    const emit = (key: string, item: TurnItem, pos?: Position) => {
      // Queued inputs from another turn must not pull this one past them.
      const anchor = chronological ? pos?.afterSequence ?? sequence : Math.min(rank, pos?.afterSequence ?? sequence);
      rows.push({ key: JSON.stringify([id, item.kind, key]), message: original, item,
        at: pos?.at ?? original.createdAt, rank: Math.max(sequence, anchor) });
    };
    const emitParts = (index: number, pos?: BotTurnEvent) => {
      const group = slots.get(index);
      if (!group) return;
      for (let i = group.length - 1; i >= 0; i--) {
        const part = group[i]!;
        if (final && part === last) continue;
        emit(part.id, { kind: 'progress', notes: [{ text: part.text!, at: pos?.id === part.id ? pos.at : undefined }] }, pos);
      }
    };
    // Older turns have no event clock. Keep native order without inventing a time.
    emitParts(-1);
    for (const [index, event] of turnEvents.entries()) {
      if (event.kind === 'part' && !slots.has(index)) continue;
      if (event.at > main.at) main.at = event.at;
      if (chronological) main.rank = Math.max(main.rank, event.afterSequence);
      switch (event.kind) {
        case 'part': emitParts(index, event); break;
        case 'question': emit(event.id, { ...event, answered: answered.has(event.id) }, event); break;
        case 'answer': emit(event.id, { kind: 'answer', text: event.text }, event); break;
        case 'approval': emit(event.id, { ...event, decision: decisions.get(event.id) }, event); break;
      }
    }
    if (last) {
      // Draft updates are snapshots of the current segment, not cumulative text.
      main.streamedText = fresh ? draft : undefined;
      main.message = { ...original, createdAt: main.at, content: final ? last.text! : '',
        parts: parts.filter(part => part.kind !== 'text' || final && part === last) };
    } else if (main.at !== original.createdAt) main.message = { ...original, createdAt: main.at };
    rows.push(main);
  }
  // Stable ties retain the database's event order, even for same-millisecond replies.
  rows.sort((a,b) => (chronological ? Date.parse(a.at) - Date.parse(b.at) : 0) || a.rank - b.rank
    || Number(a.message.senderId !== 'user') - Number(b.message.senderId !== 'user'));
  const grouped: Row[] = [];
  for (const row of rows) {
    const previous = grouped.at(-1);
    if (row.item?.kind === 'progress' && previous?.item?.kind === 'progress' && previous.message.id === row.message.id
      && new Date(previous.at).toDateString() === new Date(row.at).toDateString()) {
      previous.item.notes.push(...row.item.notes);
    } else grouped.push(row);
  }
  return grouped;
}
