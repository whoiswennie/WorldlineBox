import { useEffect, useState, type ReactNode } from 'react';
import type { BotMessage } from '../../shared/companion-bot';
import { botCallProgressIcon, botReplyProgressLabel } from '../../shared/companion-bot-progress';
import { BotIcon } from './BotIcon';

export { botReplyProgressLabel } from '../../shared/companion-bot-progress';

type Locale = 'zh-CN' | 'en';

function formatReplyElapsed(started: number, now: number, locale: Locale): string {
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const units = locale === 'zh-CN'
    ? [' 秒', ' 分钟', ' 小时', ' 天', ' 个月', ' 年']
    : ['s', 'm', 'h', 'd', 'mo', 'y'];
  const pair = (unit: number, count: number, remainder: number) =>
    `${count}${units[unit]}${remainder ? ` ${remainder}${units[unit - 1]}` : ''}`;
  if (seconds < 60) return `${seconds}${units[0]}`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return pair(1, minutes, seconds % 60);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return pair(2, hours, minutes % 60);
  const days = Math.floor(hours / 24);
  const start = new Date(started), end = new Date(now);
  let months = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth();
  if (months > 0) {
    // A task started on January 31 reaches one month on the last day of February.
    const monthAnniversary = (count: number) => {
      const monthEnd = new Date(started);
      monthEnd.setMonth(start.getMonth() + count + 1, 0);
      const date = new Date(started);
      return date.setMonth(start.getMonth() + count, Math.min(start.getDate(), monthEnd.getDate()));
    };
    let anniversary = monthAnniversary(months);
    if (anniversary > now) {
      months -= 1;
      anniversary = monthAnniversary(months);
    }
    if (months >= 12) return pair(5, Math.floor(months / 12), months % 12);
    if (months > 0) return pair(4, months, Math.floor((now - anniversary) / 86_400_000));
  }
  return pair(3, days, hours % 24);
}

function useReplyElapsed(createdAt: string | undefined, active: boolean, locale: Locale) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || !createdAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, createdAt]);
  const started = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(started) ? formatReplyElapsed(started, now, locale) : undefined;
}

export function BotReplyProgressIndicator({ message, locale, onStop }: {
  message: Pick<BotMessage, 'status' | 'progress' | 'createdAt'>;
  locale: 'zh-CN' | 'en'; onStop?(): void;
}) {
  const active = message.status === 'queued' || message.status === 'running';
  const elapsed = useReplyElapsed(message.createdAt, active, locale);
  if (!active) return null;
  const activity = message.progress?.activity;
  const phase = botReplyProgressLabel(message.status, message.progress, locale);
  return <div className="bot-reply-progress" data-phase={message.progress?.phase ?? (message.status === 'queued' ? 'queued' : 'preparing-context')}>
    <BotIcon name="clock" />
    <span className="bot-reply-progress-label" role="status">
      {activity?.step !== undefined && <>{locale === 'zh-CN' ? `第 ${activity.step} 步` : `Step ${activity.step}`} · </>}{phase}
      {activity?.summary && <span className="bot-reply-progress-summary" title={activity.summary}>{activity.summary}</span>}
    </span>
    {elapsed !== undefined && <span className="bot-reply-progress-elapsed" aria-live="off">{locale === 'zh-CN' ? `已用 ${elapsed}` : `${elapsed} elapsed`}</span>}
    {onStop && <button className="bot-stop" onClick={onStop}>{locale === 'zh-CN' ? '停止' : 'Stop'}</button>}
  </div>;
}

export function BotCallProgress({ message, zh, action }: {
  message?: Pick<BotMessage, 'status' | 'progress' | 'createdAt'>;
  zh: boolean;
  action?: ReactNode;
}) {
  const elapsed = useReplyElapsed(message?.createdAt, true, zh ? 'zh-CN' : 'en');
  const progress = message?.progress;
  const label = message ? botReplyProgressLabel(message.status, progress, zh ? 'zh-CN' : 'en') : zh ? '正在回应…' : 'Replying…';
  const step = progress?.activity?.step;
  return <div className="bot-call-progress">
    <span className="bot-call-progress-symbol"><BotIcon name={botCallProgressIcon(progress?.phase ?? (message?.status === 'queued' ? 'queued' : message ? 'preparing-context' : undefined))} /></span>
    <div className="bot-call-progress-copy">
      <div className="bot-call-progress-line">
        <span className="bot-reply-progress-label" role="status" title={progress?.activity?.summary}>{label}</span>
        <span className="bot-call-progress-dots" aria-hidden="true"><i /><i /><i /></span>
      </div>
      {(step !== undefined || elapsed !== undefined) && <small className="bot-call-progress-meta">
        {step !== undefined && <span>{zh ? `第 ${step} 步` : `Step ${step}`}</span>}
        {elapsed !== undefined && <span className="bot-reply-progress-elapsed" aria-live="off">{elapsed}</span>}
      </small>}
    </div>
    {action}
  </div>;
}
