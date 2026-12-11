import type { BotConversation, BotConversationActivity } from './companion-bot';

/** Pins form a separate group; both groups follow the latest chat activity. */
export function orderBotConversations<T extends Pick<BotConversation, 'id' | 'createdAt' | 'pinned'>>(
  conversations: readonly T[], activity?: Record<string, BotConversationActivity>, pinsFirst = true,
): T[] {
  const time = (conversation: T) => Date.parse(activity?.[conversation.id]?.updatedAt ?? conversation.createdAt) || 0;
  return [...conversations].sort((left, right) => (pinsFirst ? Number(!!right.pinned) - Number(!!left.pinned) : 0)
    || time(right) - time(left)
    || (activity?.[right.id]?.sequence ?? 0) - (activity?.[left.id]?.sequence ?? 0));
}
