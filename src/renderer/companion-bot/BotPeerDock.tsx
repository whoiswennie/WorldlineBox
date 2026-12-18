import type { BotCompanion } from '../../shared/companion-bot';
import { BotAvatar } from './BotAvatar';
import { BotSourceTag, companionName } from './BotCompanionSource';
import { BotIcon } from './BotIcon';

export function BotPeerDock({ participants, zh, pinned, pinning, joining, viewingHistory, onChat, onPin, onHistory, onJoin }: {
  participants: readonly BotCompanion[];
  zh: boolean; pinned: boolean; pinning: boolean; joining: boolean; viewingHistory: boolean;
  onChat(id: string): void; onPin(): void; onHistory(): void; onJoin(): void;
}) {
  const showSources = participants.some(person => person.linked);
  const pinLabel = zh ? pinned ? '取消置顶私聊' : '置顶私聊' : pinned ? 'Unpin conversation' : 'Pin conversation';
  const historyLabel = zh ? '聊天记录' : 'History';
  return <div className="bot-peer-observer-dock" role="group" aria-label={zh ? '伙伴私聊操作' : 'Conversation actions'}>
    <div className="bot-peer-mode" title={zh ? '选择一位伙伴单独聊，或发起群聊与两位伙伴一起讨论。' : 'Pick a companion to chat privately, or start a group with both.'}>
      <BotIcon name="eye" />{zh ? '正在旁观伙伴私聊' : 'Observing a companion conversation'}
    </div>
    <div className="bot-peer-actions">
      {participants.length > 0 && <span className="bot-peer-prompt">{zh ? '单独聊' : 'Chat with'}</span>}
      {participants.map(person => {
        const name = companionName(person);
        const source = person.linked?.device ?? (zh ? '本机' : 'Local');
        const contact = showSources ? `${name} (${source})` : name;
        const label = zh ? `与${contact}单独聊` : `Chat privately with ${contact}`;
        return <button type="button" key={person.id} className="bot-peer-direct" title={label} aria-label={label}
          onClick={() => onChat(person.id)}>
          <BotAvatar companion={person} /><bdi>{name}</bdi>
          {showSources && <BotSourceTag person={person} />}
        </button>;
      })}
      <div className="bot-peer-tools">
        <button type="button" className="bot-peer-history" title={historyLabel} aria-label={historyLabel}
          aria-pressed={viewingHistory} onClick={onHistory}>
          <BotIcon name="history" /><span>{historyLabel}</span>
        </button>
        <button type="button" className="bot-peer-pin" title={pinLabel} aria-label={pinLabel}
          aria-pressed={pinned} disabled={pinning} onClick={onPin}>
          <BotIcon name={pinned ? 'pin-filled' : 'pin'} />
          <span>{zh ? pinned ? '取消置顶' : '置顶' : pinned ? 'Unpin' : 'Pin'}</span>
        </button>
        <button type="button" className="bot-peer-join" aria-label={zh ? '创建群聊，一起参与' : 'Create a group to participate'}
          title={zh ? '与两位伙伴一起聊，原私聊记录会留在这里' : 'Chat with both companions. Private messages stay here.'}
          disabled={joining} aria-busy={joining} onClick={onJoin}>
          <BotIcon name="users" />{zh ? '发起群聊' : 'Group chat'}
        </button>
      </div>
    </div>
  </div>;
}
