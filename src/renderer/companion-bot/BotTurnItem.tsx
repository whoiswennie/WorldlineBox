import { useState } from 'react';
import type { BotCompanion, BotMessage, BotPendingAction, BotPendingQuestion } from '../../shared/companion-bot';
import { BrowserMarkdown } from '../browser/BrowserMarkdown';
import { translateForLocale } from '../i18n';
import { BotIcon } from './BotIcon';
import { BotSourceTag, companionName } from './BotCompanionSource';
import { BotAvatar } from './BotAvatar';
import type { TurnItem } from '../../shared/companion-chat-timeline';
import './bot-turn-item.css';

interface Props {
  companion?:BotCompanion;
  item: TurnItem; at: string; message: BotMessage; locale: 'zh-CN' | 'en'; userName: string;
  questions: BotPendingQuestion[]; actions?: BotPendingAction[]; selectedQuestion?: string;
  onQuestion(id?: string): void; onWorkbench(messageId: string): void; onOpenUrl?(url: string): void;
}

export function BotTurnItem({ item, message, companion, at, locale, userName, questions, selectedQuestion, actions, onQuestion, onWorkbench, onOpenUrl }: Props) {
  const [expanded, setExpanded] = useState(false);
  const zh = locale === 'zh-CN';
  const author = companionName(companion, message.senderName);
  const time = (stamp?: string) => stamp && <time dateTime={stamp} title={new Date(stamp).toLocaleString(locale)}>
    {new Date(stamp).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}
  </time>;
  const markdown = (text: string) => <BrowserMarkdown text={text} open={onOpenUrl ?? (() => undefined)} linkAppearance="chat" locale={locale} />;
  if (item.kind === 'answer') return <article className="bot-message from-user" data-bot-turn="answer">
    <div className="bot-message-avatar"><BotAvatar name={userName} /></div>
    <div className="bot-message-content">
      <div className="bot-message-author">{userName}<small className="bot-input-kind">{zh ? '回答' : 'Answer'}</small>{time(at)}</div>
      <div className="bot-message-bubble"><div className="bot-message-text">{item.text}</div></div>
    </div>
  </article>;

  const running = message.status === 'running';
  const question = item.kind === 'question' && running && !item.answered
    && questions.some(q => q.id === item.id && q.messageId === message.id);
  const replying = item.kind === 'question' && item.id === selectedQuestion;
  const permission = item.kind === 'approval' && running && !item.decision && !item.action
    && actions?.some(a => a.kind === 'approval' && a.id === item.id && a.messageId === message.id);
  const waiting = question || permission || item.kind === 'approval' && item.action && !item.decision && running;
  const ended = zh ? '已结束' : 'Closed';
  const hidden = item.kind === 'progress' && !expanded && item.notes.length > 2 ? item.notes.length - 1 : 0;
  const outcomes = zh ? { allowed: '已允许', declined: '未允许', cancelled: '已取消', resolved: '已处理' }
    : { allowed: 'Allowed', declined: 'Not allowed', cancelled: 'Cancelled', resolved: 'Handled' };
  if (item.kind==='approval') {
    const via = item.decision?.via;
    const mode = via==='agent' ? zh?'自动审批':'Auto review' : via==='full' ? zh?'完全访问':'Full access'
      : zh?'操作确认':'Permission';
    const action = item.nativeIntent ? 'DSH' : item.action==='apps.enable' ? zh?'启用':'Enable' : item.action ?
      translateForLocale(locale,'launcher.approval.title.'+item.action).replace(/^允许/u,'').replace(/[？?]$/u,'')
      : zh?'DSH 授权':'DSH permission';
    const target = [item.subject,item.instance,item.tool].filter(Boolean).join(' · ');
    const outcome = item.decision ? outcomes[item.decision.outcome] : waiting ? zh?'等待确认':'Awaiting approval' : ended;
    const detail = mode+' · '+new Date(item.decision?.at ?? at).toLocaleString(locale);
    return <article data-bot-turn="approval" className="bot-system-event" data-waiting={!!waiting}>
      <details>
        <summary title={detail}>
          <span className="bot-event-actor"><BotAvatar companion={companion} name={author}/>{author}<BotSourceTag person={companion} /></span>{' '}
          <span>{action}{target && <> <bdi>{target}</bdi></>}</span>
          {!permission && <span className="bot-event-outcome" data-outcome={item.decision?.outcome}>{outcome}</span>}
        </summary>
        <div>{mode} · {time(at)}{item.decision && item.decision.at!==at && <> → {time(item.decision.at)}</>}</div>
      </details>
      {permission && <button type="button" onClick={()=>onWorkbench(message.id)}>{item.nativeIntent==='reply' ? zh?'前往回复':'Reply in DSH' : zh?'前往确认':'Review in DSH'}<BotIcon name="workbench"/></button>}
    </article>;
  }
  return <article data-bot-turn={item.kind} className="bot-turn-item" data-waiting={!!waiting}>
    <div className="bot-turn-mark"><BotIcon name={item.kind === 'progress' ? 'sparkles' : 'chat'} /></div>
    <div className="bot-turn-body">
      <header>
        <strong>{author}</strong><BotSourceTag person={companion} />
        <span>{item.kind === 'progress' ? zh ? '进展' : 'Update' : zh ? '追问' : 'Question'}</span>
        {time(item.kind === 'progress' ? item.notes[hidden]?.at : at)}
        {item.kind === 'progress' && item.notes.length > 2 &&
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
            {expanded ? zh ? '收起' : 'Collapse' : zh ? '展开此前进展' : 'Earlier updates'}<BotIcon name={expanded ? 'chevron-down' : 'chevron-right'} />
          </button>}
        {item.kind === 'question' && (question
          ? <button type="button" aria-expanded={replying} onClick={() => onQuestion(replying ? undefined : item.id)}>
              {replying ? zh ? '收起' : 'Close' : zh ? '回复' : 'Reply'}<BotIcon name={replying ? 'chevron-down' : 'chevron-right'} />
            </button>
          : <span className="bot-turn-result">{item.answered ? zh ? '已回答' : 'Answered' : ended}</span>)}
      </header>
      {item.kind === 'progress' && <div className="bot-turn-updates">{item.notes.slice(hidden).map((note, index) =>
        <div key={hidden + index}>{index > 0 && time(note.at)}{markdown(note.text)}</div>)}</div>}
      {item.kind === 'question' && <div className="bot-turn-question">{markdown(item.text)}</div>}
    </div>
  </article>;
}
