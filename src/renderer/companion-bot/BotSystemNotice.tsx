import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BotMessage } from '../../shared/companion-bot';
import { BotErrorNotice, chatErrorSummary } from './BotErrorNotice';
import { BotExecutionDetails, useExecutionContinuation, type BotExecutionContinue } from './BotExecutionDetails';
import { BotIcon } from './BotIcon';
import { BotReplyTiming } from './BotReplyTiming';
import './bot-system-notice.css';

/** Only actual text and deliveries get an author and a bubble. A partial
 * reply keeps its original row and player, followed by a separate notice. */
export function messageNotice(message: BotMessage) {
  const { status, execution, error, parts, attachments, content } = message;
  if (status === 'queued' || status === 'running') return;
  if (!error?.trim() && status !== 'failed' && status !== 'cancelled' &&
    !execution?.followup && !execution?.interruption && !execution?.continuation) return;
  const hasContent = parts?.length && message.senderId !== 'user'
    ? parts.some(part => (part.kind === 'text' || part.presentation) && part.text?.trim())
    : content.trim();
  const hasMedia = attachments?.length || parts?.some(part => part.attachments?.length || part.music || part.video);
  return hasContent || hasMedia || message.appSteps?.length ? 'after' : 'standalone';
}

function noticeText(message: BotMessage, zh: boolean) {
  const { execution, error } = message;
  const followup = execution?.followup;
  if (execution?.interruption?.state === 'stopping') return zh ? '正在停止，保留当前进展…' : 'Stopping and saving progress…';
  if (followup === 'new-instruction') return zh ? '原任务要求已失效，请重新填写' : 'Enter new instructions to resume';
  if (followup === 'context-changed') return zh ? '关联资料已变更，可在新会话中继续' : 'The context changed. Continue in a new session';
  if (followup === 'topic-advanced') return zh ? '当前话题已有新回复，可在新会话中继续' : 'The topic has newer replies. Continue in a new session';
  if (error?.trim()) return chatErrorSummary(error, zh, followup === 'continued');
  if (followup === 'continued') return zh ? '任务已继续' : 'Task resumed';
  if (followup === 'unavailable') return zh ? '当前会话已无法接续这项任务' : 'This task can no longer be resumed here';
  if (execution?.interruption) return zh ? '已中断，进展已保留' : 'Interrupted, progress saved';
  if (execution?.continuation) return zh ? '本轮输出已达上限' : 'Output limit reached';
  if (followup === 'available' && execution?.status === 'succeeded') return zh ? '本轮没有收到回复' : 'No reply was returned';
  if (message.status === 'cancelled') return zh ? '已停止' : 'Stopped';
  if (message.senderId === 'user') return zh ? '消息未发送' : 'Message not sent';
  return zh ? '本轮回复未完成' : 'Reply incomplete';
}

type Props = {
  message: BotMessage; locale: 'zh-CN' | 'en'; standalone: boolean; observing: boolean;
  onContinue?: BotExecutionContinue; children?: ReactNode;
};

export function BotSystemNotice({message, locale, standalone, observing, onContinue, children}: Props) {
  const zh = locale === 'zh-CN', {execution, error} = message;
  const [expanded,setExpanded] = useState(false);
  const notice = useRef<HTMLElement>(null);
  const detailsId = useId(), inputId = useId();
  const continued = execution?.followup === 'continued';
  const required = execution?.followup === 'new-instruction';
  const [editing, setEditing] = useState(false);
  useLayoutEffect(() => {
    if (editing || expanded) notice.current?.scrollIntoView?.({block:'nearest'});
  }, [editing,expanded]);
  const hasInput = required || editing;
  const resumable = !observing && !continued && execution?.followup !== 'unavailable' &&
    execution?.interruption?.state !== 'stopping' && !!(execution?.interruption || execution?.continuation || execution?.followup);
  const { draft, setDraft, busy, accepted, disabled, error: submitError, submit } =
    useExecutionContinuation(zh, resumable ? onContinue : undefined, required, false);
  const canResume = resumable && !!onContinue && !accepted;
  const warning = !continued && !accepted && (!!error || message.status === 'failed');
  const resume = <button type="button" className="bot-notice-continue" onClick={() => void submit()}
    disabled={disabled || required && (!draft.trim() || draft.trim() === '继续')}>
    {busy ? zh ? '正在继续…' : 'Continuing…' : zh ? '继续执行' : 'Continue'}
  </button>;
  return <article ref={notice} className="bot-system-event bot-system-notice" aria-label={zh ? '系统通知' : 'System notification'}
    data-bot-turn="notice" data-bot-message={standalone ? message.id : undefined} data-notice-for={message.id}>
    <div className="bot-notice-line">
      <span className="bot-notice-description" data-warning={warning}>
        <BotIcon name={warning ? 'alert' : continued ? 'info' : 'clock'} />
        <span>{noticeText(message,zh)}</span>
      </span>
      {(continued ? !!error : accepted) && <span className="bot-event-outcome">{zh ? '已继续' : 'Continued'}</span>}
      {canResume && !hasInput && resume}
      {canResume && !required && <button type="button" aria-expanded={editing} aria-controls={inputId}
        disabled={busy} onClick={() => {
          if (editing) setDraft('');
          setEditing(!editing);
        }}>
        {editing ? zh ? '取消补充' : 'Cancel' : zh ? '补充要求' : 'Add instructions'}
      </button>}
      <button type="button" className="bot-notice-toggle" aria-expanded={expanded} aria-controls={detailsId}
        onClick={()=>setExpanded(value=>!value)}>{expanded ? zh ? '收起' : 'Hide' : zh ? '详情' : 'Details'}
        <BotIcon name="chevron-down" /></button>
    </div>
    {canResume && hasInput && <div id={inputId} className="bot-notice-input">
      <textarea aria-label={zh ? '补充任务要求' : 'Additional instructions'} required={required} disabled={disabled} autoFocus={editing}
        rows={1} maxLength={64000} value={draft} onChange={event=>setDraft(event.target.value)}
        placeholder={zh ? '输入要处理的事项' : 'Enter your instructions'} />
      {resume}
    </div>}
    {submitError && <small role="alert">{submitError}</small>}
    {expanded && <div id={detailsId} className="bot-notice-details">
      <div className="bot-notice-meta">
        <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString(locale)}</time>
        {standalone && <BotReplyTiming timing={message.timing} locale={locale} />}
        {children}
      </div>
      {error && <BotErrorNotice message={error} zh={zh} steps={observing ? undefined : execution?.steps} inline={continued ? 'history' : 'current'} />}
      {!observing && execution?.continuation && !execution.followup && !execution.interruption &&
        <BotExecutionDetails execution={execution} locale={locale} continuationInNotice />}
    </div>}
  </article>;
}
