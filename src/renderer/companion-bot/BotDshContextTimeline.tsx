import type { BotDshContextEntry, BotDshContextTimeline as DshContextTimeline } from '../../shared/companion-native-context';
import { BotIcon } from './BotIcon';

type TimelineProps = { context?: DshContextTimeline; selectedId: string; pick(id: string): void; zh: boolean; loading?: boolean };
type DetailsProps = { context?: DshContextTimeline; selectedId: string; zh: boolean };

const kindLabel = (kind: BotDshContextEntry['kind'], zh: boolean) => {
  if (zh) return ({
    message: '消息', system: '系统', 'daily-experience': '日常经历', 'topic-context': '话题背景', memory: '记忆注入', tool: '工具', summary: '压缩摘要',
  } as const)[kind];
  return ({
    message: 'Message', system: 'System', 'daily-experience': 'Daily experience', 'topic-context': 'Topic context', memory: 'Memory', tool: 'Tool', summary: 'Summary',
  } as const)[kind];
};
const roleLabel = (role: BotDshContextEntry['role'], zh: boolean) => ({
  system: zh ? '系统' : 'System', user: zh ? '用户' : 'You', assistant: zh ? '伙伴' : 'Companion', tool: zh ? '工具' : 'Tool',
  context: zh ? '注入' : 'Injected', summary: zh ? '摘要' : 'Summary',
} as const)[role];
const formatAt = (value: string | undefined, zh: boolean) => {
  if (!value) return zh ? '时间未记录' : 'Time unavailable';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const readable = date.toLocaleString(zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'medium' });
  return `${readable}.${String(date.getMilliseconds()).padStart(3, '0')}`;
};
const preview = (value: string) => value.replace(/\s+/gu, ' ').trim().slice(0, 180);
const contextState = (context: DshContextTimeline | undefined, zh: boolean, loading = false) => {
  if (loading) return zh ? '正在读取 DSH 原生会话' : 'Reading the native DSH session';
  if (!context) return zh ? '尚未读取' : 'Not loaded';
  if (context.state === 'ready') return zh ? '已从 DSH 原生会话读取' : 'Read from the native DSH session';
  if (context.state === 'empty') return zh ? '当前会话没有可展示的上下文事件' : 'No context events are available for this session';
  return zh ? '当前 DSH 上下文暂时不可读' : 'The current DSH context is unavailable';
};

export function BotDshContextTimeline({ context, selectedId, pick, zh, loading }: TimelineProps) {
  const entries = context?.entries ?? [];
  return <div className="bmm-dsh-context-view">
    <div className="bmm-dsh-context-summary">
      <div><BotIcon name="history" /><strong>{zh ? 'DSH 真实上下文' : 'Native DSH context'}</strong>
        <span>{contextState(context, zh, loading)}</span></div>
      {context && <small>{zh ? `原生事件顺序 · ${context.entries.length} 条` : `Native event order · ${context.entries.length} entries`}
        {context.truncated && (zh ? ' · 内容已截断' : ' · Content truncated')}</small>}
    </div>
    {!entries.length ? <div className="bmm-dsh-context-empty" role={context?.state === 'unavailable' ? 'alert' : 'status'}>
      <BotIcon name={loading ? 'history' : context?.state === 'unavailable' ? 'notice' : 'memory'} />
      <p>{loading ? (zh ? '正在读取当前会话的原生上下文，请稍候。' : 'Reading the native context for this session.')
        : context?.error || (context?.state === 'empty' ? (zh ? 'DSH 没有返回可展示的上下文事件。' : 'DSH returned no context events to display.')
        : zh ? '点击刷新后重新读取当前 DSH 会话。' : 'Refresh the turn to read the current DSH session again.')}</p>
    </div> : <ol className="bmm-dsh-context-flow" aria-label={zh ? 'DSH 上下文时间流' : 'Native DSH context timeline'}>
      {entries.map(entry => <li key={entry.id} data-kind={entry.kind} data-active={entry.active !== false}>
        <i aria-hidden="true" />
        <button type="button" aria-pressed={selectedId === entry.id} onClick={() => pick(entry.id)}>
          <span className="bmm-dsh-context-meta"><b>{kindLabel(entry.kind, zh)}</b>{entry.active === false && <em>{zh ? '压缩前历史' : 'Before compaction'}</em>}<time dateTime={entry.at}>{formatAt(entry.at, zh)}</time></span>
          <strong>{entry.title}</strong>
          <small><em>{roleLabel(entry.role, zh)}</em>{preview(entry.text)}</small>
        </button>
      </li>)}
    </ol>}
  </div>;
}

export function BotDshContextDetails({ context, selectedId, zh }: DetailsProps) {
  const entry = context?.entries.find(item => item.id === selectedId) ?? context?.entries.at(-1);
  if (!entry) return <aside className="bmm-details bmm-dsh-details" aria-label={zh ? 'DSH 上下文详情' : 'DSH context details'}>
    <div className="bmm-dsh-detail-empty"><BotIcon name="info" /><p>{contextState(context, zh)}</p>{context?.error && <small>{context.error}</small>}</div>
  </aside>;
  return <aside className="bmm-details bmm-dsh-details" aria-label={zh ? 'DSH 上下文详情' : 'DSH context details'}>
    <div className="bmm-dsh-detail-head"><span data-kind={entry.kind}>{kindLabel(entry.kind, zh)}</span><small>#{entry.sequence}</small></div>
    <h3>{entry.title}</h3>
    <div className="bmm-dsh-detail-facts"><span>{roleLabel(entry.role, zh)}</span>{entry.active === false && <span>{zh ? '压缩前历史' : 'Before compaction'}</span>}<time dateTime={entry.at}>{formatAt(entry.at, zh)}</time></div>
    {(entry.eventType || entry.source) && <code>{[entry.eventType, entry.source].filter(Boolean).join(' · ')}</code>}
    <p className="bmm-dsh-context-copy">{entry.text}</p>
    {entry.kind === 'daily-experience' && <p className="bmm-dsh-detail-hint">{zh ? '这是本轮注入给 DSH 的日常经历内容。' : 'This is the daily-experience content injected into this DSH turn.'}</p>}
    {entry.kind === 'topic-context' && <p className="bmm-dsh-detail-hint">{zh ? '这是当前话题随本轮发送的具体背景。' : 'This is the topic background sent with this turn.'}</p>}
  </aside>;
}
