import type { BotChatTurn, BotCompanion, BotCompanionPresence, BotConversation, BotRequest, BotResponse } from '../../shared/companion-bot';
import type { TopicWork } from '../../shared/topic-work';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { BotPersonLabel, BotSourceTag, companionName, conversationName } from './BotCompanionSource';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotPeerAvatar } from './BotPeerAvatar';
import { BotPresenceText } from './BotPresence';
import { BotGroupOverview } from './BotGroupOverview';
import { WorkSummary } from './BotTopicWork';
import './bot-chat-context.css';

type Locale = 'zh-CN' | 'en';
export function BotChatContext({ conversation, companions, presence, locale, onClose, onEdit, onShortcut, onMemory, onMembers, onContact, onJoinPeer, joiningPeer, request, onChanged, work, computerRef }: {
  computerRef?(element:HTMLDivElement|null):void;
  conversation: BotConversation; companions: readonly BotCompanion[]; presence?: Record<string, BotCompanionPresence>;
  locale: Locale;
  onClose(): void; onEdit(companion: BotCompanion): void; onMemory(): void; onMembers(): void;
  onShortcut?(person: BotCompanion, section: 'history' | 'schedule' | 'settings'): void;
  onContact?(companionId: string): void; request?(input: BotRequest): Promise<BotResponse>; onChanged?(): void;
  onJoinPeer?(): void; joiningPeer?: boolean;
  work?: { total?: number; active?: TopicWork[]; jobs: TopicWork[]; turns: BotChatTurn[]; open(workId?: string): void; assign(): void };
}) {
  const zh = locale === 'zh-CN', direct = conversation.kind === 'direct', person = direct ? companions[0] : undefined;
  const builtin = person ? builtinBotCompanion(person.linked?.agent??person.id) : undefined;
  const summary = builtin?.summary ?? person?.profile?.summary;
  if (conversation.kind === 'peer') return <aside className="bot-chat-context" aria-label={zh ? '聊天信息' : 'Chat information'}>
    <header><span><BotIcon name="profile" />{zh ? '伙伴私聊' : 'Companion conversation'}</span><button type="button" onClick={onClose} aria-expanded="true" aria-label={zh ? '收起聊天信息' : 'Hide chat information'}><BotIcon name="panel-collapse" /></button></header>
    <section className="bot-context-group"><div className="bot-context-person"><BotPeerAvatar companions={companions} /><div><h3>{conversationName(conversation, companions)}</h3><p>{zh ? '两位伙伴的真实私聊 · 你正在旁观' : 'A direct conversation between two companions · Observing'}</p></div></div></section>
    <section className="bot-context-peer-members"><h3>{zh ? '私聊双方' : 'Participants'}</h3><p>{zh ? '点头像就能和其中一位单独聊。想和两位一起讨论，可以发起群聊。这里的消息会留在原私聊中。' : 'Select a companion to chat privately, or start a group with both. The messages here stay in this conversation.'}</p><ul>{companions.map(member => <li key={member.id}><button type="button" onClick={() => onContact?.(member.id)} title={zh ? `与${member.name}私聊` : `Chat with ${member.name}`}><BotAvatar companion={member} presence={presence?.[member.id]} locale={locale} /><span><BotPersonLabel person={member} />{presence?.[member.id] && <BotPresenceText presence={presence[member.id]!} locale={locale} />}</span></button></li>)}</ul>
      {onJoinPeer && <button className="bot-context-peer-join" type="button" disabled={joiningPeer} onClick={onJoinPeer}>{zh ? '创建群聊，一起参与' : 'Create a group to participate'}</button>}
    </section>
  </aside>;
  return <aside className="bot-chat-context" aria-label={zh ? '聊天信息' : 'Chat information'}>
    <header><span><BotIcon name="chat" />{zh ? '聊天摘要' : 'Chat summary'}</span><button type="button" onClick={onClose} aria-expanded="true" aria-label={zh ? '收起聊天信息' : 'Hide chat information'} title={zh ? '收起侧栏' : 'Collapse sidebar'}><BotIcon name="panel-collapse" /></button></header>
    {person ? <section className="bot-context-profile">
      <BotAvatar companion={person} large />
      <div className="bot-context-person">
        <h3 title={companionName(person)}>{companionName(person)}</h3>
        <BotSourceTag person={person} full />
        {person.linked?<small>{person.linked.online?(zh?'在线':'Online'):(zh?'离线':'Offline')}</small>:<BotPresenceText presence={presence?.[person.id]} enabled={person.enabled} locale={locale} />}
      </div>
      {summary && <p title={summary}>{summary}</p>}
      {!person.linked && <div className="bot-context-actions">
        <button type="button" aria-label={zh ? '查看角色卡' : 'Open character card'} onClick={() => onEdit(person)}>
          <BotIcon name="card" />{zh ? '角色卡' : 'Character card'}
        </button>
        <button type="button" onClick={onMemory}><BotIcon name="memory" />{zh ? '共同记忆' : 'Memories'}</button>
      </div>}
      {work && !person.linked && <WorkSummary {...work} zh={zh} />}
      {onShortcut && <nav className="bot-context-links" aria-label={zh ? '快捷操作' : 'Shortcuts'}>
        {([
          ['history', 'history', zh ? '查看聊天记录' : 'View chat history'],
          ['schedule', 'calendar', zh ? '伙伴日程' : 'Schedule'],
          ['settings', 'settings', zh ? '伙伴设置' : 'Companion settings'],
        ] as const).filter(([action])=>!person.linked||action==='history').map(([action, icon, label]) =>
          <button key={action} type="button" onClick={() => onShortcut(person, action)}>
            <BotIcon name={icon} />{label}<BotIcon name="chevron-right" />
          </button>
        )}
      </nav>}
    </section>
      : <section className="bot-context-group"><div className="bot-context-person"><BotPeerAvatar companions={companions} /><div><h3>{conversation.title}</h3><p>{zh ? `${conversation.memberIds.length} 位成员${conversation.kind === 'group' ? ' · 你是群主' : ''}` : `${conversation.memberIds.length} members${conversation.kind === 'group' ? ' · You own this group' : ''}`}</p></div></div><button type="button" onClick={conversation.kind === 'group' ? onMembers : onMemory}><BotIcon name={conversation.kind === 'group' ? 'users' : 'memory'} />{conversation.kind === 'group' ? zh ? '管理群成员' : 'Manage members' : zh ? '查看共同记忆' : 'Shared memories'}</button></section>}
    {conversation.kind === 'group' && <BotGroupOverview conversation={conversation} companions={companions} presence={presence} locale={locale} request={request} onChanged={onChanged} onMembers={onMembers} onContact={onContact} />}
    {computerRef && <div className="bot-context-computer" ref={computerRef}/>}
  </aside>;
}
