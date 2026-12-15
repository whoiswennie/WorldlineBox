import type { BotMessage } from './companion-bot';

/** Keep durable sequence numbers for cursors, relinking and stream identity.
 * Move only the reply that accepted an input, never unrelated publications. */
export function chatDisplayOrder(messages: BotMessage[], chronological: boolean): BotMessage[] {
  const position = (item: BotMessage) => Math.max(item.sequence, item.guidedAfter?.sequence ?? 0);
  const rows = messages.map(message => message.guidedAfter && message.guidedAfter.at > message.createdAt
    ? { ...message, createdAt: message.guidedAfter.at } : message);
  return rows.sort((a, b) =>
    (chronological ? Date.parse(a.createdAt) - Date.parse(b.createdAt) : 0)
    || position(a) - position(b)
    || Number(!!a.guidedAfter) - Number(!!b.guidedAfter)
    || a.sequence - b.sequence);
}
