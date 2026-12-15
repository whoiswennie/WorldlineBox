import { useLayoutEffect, useRef, type RefObject } from 'react';
import type {
  BotCompanion,
  BotMemoryApproval,
  BotPendingAction,
  BotPendingQuestion,
  BotSnapshot,
} from '../../shared/companion-bot';
import { useEscapeLayer } from '../escape-layer-stack';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotTime } from './BotTime';
import './bot-notifications.css';

export type PendingItem = BotPendingAction | BotMemoryApproval;
type Reminder = { action: PendingItem; person: BotCompanion; group?: string; count: number };
export type NotificationScope = { companionId?: string };

export function pendingReminders(snapshot: BotSnapshot | undefined, current: string, questions: BotPendingQuestion[]) {
  const items: Reminder[] = [];
  const counts = new Map<string, number>();
  // A renderer hot reload may still be talking to a host without the cross-chat projection.
  const actions =
    snapshot?.pendingActions ??
    questions.map((question) => ({
      ...question,
      kind: 'question' as const,
      sequence: snapshot?.messages.find((message) => message.id === question.messageId)?.sequence ?? 0,
    }));
  const pending = [...actions, ...(snapshot?.memoryApprovals ?? [])];
  if (!snapshot || !pending.length) return { items, counts, count: 0 };
  const rooms = new Map(snapshot.conversations.map((room) => [room.id, room]));
  const people = new Map(snapshot.companions.map((person) => [person.id, person]));
  for (const action of pending) {
    const room = rooms.get(action.conversationId),
      person = people.get(action.companionId);
    if (
      !room ||
      !person ||
      room.kind === 'peer' ||
      !room.memberIds.includes('user') ||
      !room.memberIds.includes(person.id)
    )
      continue;
    const count = 'count' in action ? action.count : 1;
    if (count < 1) continue;
    counts.set(person.id, (counts.get(person.id) ?? 0) + count);
    items.push({ action, person, group: room.kind === 'group' ? room.title : undefined, count });
  }
  items.sort((a, b) => Number(b.action.conversationId === current) - Number(a.action.conversationId === current));
  return { items, counts, count: items.reduce((total, item) => total + item.count, 0) };
}

export function PendingCount({ count, zh }: { count: number; zh: boolean }) {
  return count ? (
    <span className="bot-pending-count" role="status" aria-label={zh ? `${count} 项待处理` : `${count} pending`}>
      {count > 99 ? '99+' : count}
    </span>
  ) : null;
}

// Mounted next to the sidebar header. The native top layer escapes its
// overflow clipping without a modal backdrop or a separate window.
export function BotNotifications({
  anchor,
  scope,
  reminders,
  zh,
  onLocate,
  onClose,
  onAll,
  id,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  scope: NotificationScope;
  reminders: ReturnType<typeof pendingReminders>;
  zh: boolean;
  onLocate(item: PendingItem): void;
  onClose(): void;
  onAll(): void;
  id: string;
}) {
  const panel = useRef<HTMLElement>(null);
  const close = () => {
    onClose();
    anchor.current?.focus({ preventScroll: true });
  };
  useEscapeLayer(true, 'popover', close);
  useLayoutEffect(() => {
    const node = panel.current!;
    const trigger = anchor.current!;
    node.showPopover?.();
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const edge = trigger.closest('.bot-sidebar')?.getBoundingClientRect().left ?? 0;
      const top = rect.bottom + 8;
      node.style.left =
        Math.max(8, Math.min(Math.max(edge + 10, rect.left - 200), window.innerWidth - node.offsetWidth - 10)) + 'px';
      node.style.top = top + 'px';
      node.style.maxHeight = Math.max(0, window.innerHeight - top - 14) + 'px';
    };
    position();
    node.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (e.target instanceof Node && !node.contains(e.target) && !trigger.contains(e.target)) onClose();
    };
    window.addEventListener('resize', position);
    window.addEventListener('blur', onClose);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('blur', onClose);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [anchor, onClose]);
  const items = scope.companionId
    ? reminders.items.filter((item) => item.person.id === scope.companionId)
    : reminders.items;
  const count = scope.companionId ? (reminders.counts.get(scope.companionId) ?? 0) : reminders.count;
  const title = zh ? '通知' : 'Notifications';
  return (
    <section
      ref={panel}
      id={id}
      className="bot-notifications"
      role="dialog"
      tabIndex={-1}
      popover="manual"
      aria-label={title}
    >
      <header>
        <h3>{title}</h3>
        <span>{zh ? `待处理 ${count}` : `${count} pending`}</span>
        {scope.companionId && (
          <button type="button" onClick={onAll}>
            {zh ? '全部通知' : 'Show all'}
          </button>
        )}
        <button
          type="button"
          className="bot-notifications-close"
          aria-label={zh ? '关闭通知' : 'Close notifications'}
          onClick={close}
        >
          <BotIcon name="close" />
        </button>
      </header>
      {!items.length ? (
        <p role="status">
          <BotIcon name="check" />
          {zh ? '暂无需要处理的通知' : 'You’re all caught up'}
        </p>
      ) : (
        <div className="bot-notification-list" key={scope.companionId ?? ''}>
          {items.map(({ action, person, group, count }) => {
            const { kind } = action;
            const label =
              kind === 'question' || kind === 'approval' && action.nativeIntent === 'reply'
                ? zh
                  ? '待回复'
                  : 'Reply'
                : kind === 'approval' && action.nativeIntent !== 'plan'
                  ? zh
                    ? 'DSH 授权'
                    : 'DSH permission'
                  : zh
                    ? '待审阅'
                    : 'Review';
            const preview =
              'text' in action
                ? action.text || (zh ? '在 DSH 中确认权限' : 'Check permissions in DSH')
                : (zh ? action.title : kind === 'dream' ? 'Dream suggestions' : 'Memory changes') +
                  (zh ? ` · ${count} 项` : ` · ${count}`);
            const source = group ? person.name + ' · ' + group : person.name;
            return (
              <button
                type="button"
                key={kind + ':' + action.id}
                title={[source, label, preview].join(' · ')}
                onClick={() => {
                  onClose();
                  onLocate(action);
                }}
              >
                <BotAvatar companion={person} />
                <span className="bot-notification-body">
                  <span>
                    <strong>{source}</strong>
                    {'createdAt' in action && <BotTime at={action.createdAt} zh={zh} />}
                  </span>
                  <span>
                    <small>{label}</small>
                    <span>{preview}</span>
                  </span>
                </span>
                <BotIcon name={kind === 'approval' ? 'workbench' : 'chevron-right'} />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
