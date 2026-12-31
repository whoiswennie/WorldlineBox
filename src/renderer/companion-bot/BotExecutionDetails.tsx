import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotCompanion, BotExecution, BotResponse } from '../../shared/companion-bot';
import { latestBotExecutionActivity } from '../../shared/companion-bot-execution';
import { BotExecutionHistory, type TraceSelection } from './BotExecutionHistory';
import { executionHighlights, executionHistory } from '../../shared/companion-execution-history';
import { InlineQuestion } from './BotQuestionDock';
import { BotIcon } from './BotIcon';
import { botExecutionActivity, dshStepOutcome } from '../../shared/companion-execution-activity';
import './bot-execution.css';

type Locale = 'zh-CN' | 'en';
export type BotExecutionAnswer = (questionId: string, text: string) => Promise<BotResponse>;
export type BotExecutionContinue = (requestId: string, text: string) => Promise<BotResponse>;

type DetailsProps = { execution: BotExecution; questionInChat?: boolean; locale: Locale; initiallyExpanded?: boolean; onDismiss?(): void; onAnswer?: BotExecutionAnswer; onContinue?: BotExecutionContinue;
  onOpenHistory?(selection: TraceSelection): void; continuationInNotice?: boolean;
  questionSender?: string; companion?: BotCompanion; onOpenQuestion?(id: string): void; onOpenUrl?(url: string): void };
export function BotExecutionDetails(props: DetailsProps) {
  const {execution, locale, onContinue} = props;
  if (execution.followup === 'continued') return <small role="status">{locale === 'zh-CN' ? '已继续' : 'Continued'}</small>;
  if (execution.followup === 'unavailable') return <p role="status">{locale === 'zh-CN' ? '任务未完成。当前会话已无法接续这项任务。' : 'Task unfinished. This conversation can no longer resume it.'}</p>;
  if (execution.followup) return <ExecutionContinuation locale={locale} onContinue={onContinue} incomplete={execution.followup} status={execution.status} />;
  if (execution.interruption) return <ExecutionContinuation key={`${execution.sessionId ?? ''}:interrupted`} locale={locale} onContinue={onContinue} interruption={execution.interruption.state} />;
  return <ExecutionDetails key={`${execution.sessionId ?? ''}:${execution.status}`} {...props} />;
}

function ExecutionDetails({ execution, locale, onAnswer, onContinue, questionSender, questionInChat, companion, onOpenQuestion, onOpenUrl, initiallyExpanded, onDismiss, onOpenHistory, continuationInNotice }: DetailsProps) {
  const zh = locale === 'zh-CN', running = execution.status === 'running', id = useId();
  const [expanded, setExpanded] = useState(!!initiallyExpanded);
  const [selection, setSelection] = useState<TraceSelection>();
  const openHistory = onOpenHistory ?? setSelection;
  const [inlineSelection, setInlineSelection] = useState<string>();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = panel.current, log = node?.closest<HTMLElement>('.bot-transcript');
    if (!expanded || !node || !log) return;
    // Reveal just this panel and its toolbar. Don't follow new events while
    // the reader is inspecting another part of the conversation.
    const reveal = () => {
      const box = node.getBoundingClientRect(), viewport = log.getBoundingClientRect();
      const top = node.parentElement?.previousElementSibling;
      const start = top?.matches('.bot-message-actions') ? top.getBoundingClientRect().top : box.top;
      if (box.bottom <= viewport.bottom || start >= viewport.bottom || box.top < viewport.top) return;
      const available = Math.max(0, start - viewport.top - 8);
      const bottom = node.closest('.bot-message')?.matches(':last-child')
        ? log.scrollHeight - log.scrollTop - log.clientHeight : box.bottom - viewport.bottom + 42;
      log.scrollTop += Math.min(available, bottom);
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(log);
    return () => observer.disconnect();
  }, [expanded]);
  const items = useMemo(() => expanded ? executionHistory(execution, locale) : [], [expanded, execution, locale]);
  const highlights = useMemo(() => executionHighlights(items), [items]);
  const latest = latestBotExecutionActivity(execution.steps);
  const activity = latest && botExecutionActivity(latest, locale);
  const live = latest?.type === 'reasoning' ? zh ? '正在整理思路' : 'Thinking'
    : latest && activity && ['tool_call', 'tool_result'].includes(latest.type)
      ? [activity.title, activity.detail, dshStepOutcome(latest)?.labels[zh ? 0 : 1]
        ?? (latest.summary?.includes('工具执行失败') && (zh ? '失败' : 'Failed'))].filter(Boolean).join(' · ')
      : latest?.stage === 'step_start' || latest?.stage === 'step_end' ? zh ? '正在处理' : 'Working' : latest?.summary;
  const status = running ? execution.question ? zh ? '等待你的回复' : 'Waiting for your reply' : live || execution.phase || (zh ? '正在处理' : 'Working')
    : execution.continuation ? zh ? '等待继续' : 'Ready to continue' : execution.status === 'succeeded' ? zh ? '执行回顾' : 'Activity summary' : execution.status === 'failed' ? zh ? '执行失败' : 'Execution failed' : zh ? '已停止' : 'Stopped';

  return <section ref={panel} className="bot-execution" data-status={execution.status} data-native-session={execution.sessionId} aria-label={zh ? 'DSH 执行过程' : 'DSH execution'}>
    <div className="bot-trace-header">
      <button className="bot-execution-toggle" type="button" aria-expanded={expanded} aria-controls={id}
        onClick={() => expanded && onDismiss ? onDismiss() : setExpanded(value => !value)}>
        {running && !questionInChat ? <span className="bot-trace-live" /> : <BotIcon name="history" />}
        <span className="bot-execution-status" title={status}>{questionInChat ? zh ? '执行过程' : 'Activity' : status}</span>
        <BotIcon name="chevron-down" />
      </button>
      {expanded && !!items.length && <div className="bot-trace-links">
        {items.some(item => item.failed) && <button type="button" className="bot-trace-issues" onClick={() => openHistory({ filter: 'issues' })}>
          <BotIcon name="info" />{zh ? '查看异常' : 'View issues'}</button>}
        <button type="button" className="bot-trace-open" onClick={() => openHistory({ filter: 'all', id: running ? undefined : highlights.at(-1)?.step.id })}>
          {zh ? '完整记录' : 'Full history'}<BotIcon name="workbench" />
        </button>
      </div>}
    </div>
    <div id={id} hidden={!expanded} className="bot-execution-contents">
      {highlights.length ? <ol className="bot-trace-flow">
        {highlights.map(item => <li key={item.step.id}>
          <button type="button" data-error={item.failed} data-active={item.active} data-done={item.complete && !item.failed}
            aria-expanded={inlineSelection === item.step.id}
            onClick={() => setInlineSelection(value => value === item.step.id ? undefined : item.step.id)}>
            <span className="bot-trace-point" aria-hidden="true">{item.complete && !item.failed && <BotIcon name="check" />}</span>
            <time dateTime={item.step.at}>{item.at}</time>
            <span className="bot-trace-description">
              <strong>{item.purpose || item.title}</strong>
              {item.detail && !item.purpose && <span title={item.detail}>{item.detail}</span>}
            </span>
            {(item.importantStatus || item.active) && <span className="bot-trace-outcome">{item.status}</span>}
            <BotIcon name="chevron-right" />
          </button>
          {inlineSelection === item.step.id && <InlineTraceDetails item={item} zh={zh} />}
        </li>)}
      </ol> : <p className="bot-trace-empty">{running ? zh ? '等待操作记录' : 'Waiting for activity'
        : zh ? '本次没有工具操作。' : 'No tools were used.'}</p>}
    </div>
    {selection && <BotExecutionHistory locale={locale} items={items} running={running} initial={selection} close={() => setSelection(undefined)} />}
     {running && !questionInChat && execution.question && (onOpenQuestion
      ? <button type="button" className="bot-question-link" aria-haspopup="dialog" onClick={()=>onOpenQuestion(execution.question!.id)}>
          <BotIcon name="edit"/>{zh ? '查看问题并回复' : 'View question and reply'}
        </button>
      : <InlineQuestion key={execution.question.id} question={execution.question} locale={locale} name={questionSender}
          companion={companion} onAnswer={onAnswer} onOpenUrl={onOpenUrl}/>)}
    {!running && execution.continuation && !continuationInNotice && <ExecutionContinuation key={execution.continuation.checkpoint} locale={locale} onContinue={onContinue} />}
  </section>;
}

function InlineTraceDetails({ item, zh }: { item: ReturnType<typeof executionHistory>[number]; zh: boolean }) {
  const tool = item.tool || !!item.step.toolName;
  const hasPayload = !!item.step.text || !!item.step.output;
  return <div className="bot-trace-inline" role="region" aria-label={zh ? '调用详情' : 'Call details'}>
    <div className="bot-trace-inline-head">
      <strong>{zh ? '调用详情' : 'Call details'}</strong>
      <span>{item.status}</span>
    </div>
    {item.detail && <p>{item.detail}</p>}
    {tool && item.step.toolName && <div className="bot-trace-inline-tool"><BotIcon name="sparkles" /><code>{item.step.toolName}</code></div>}
    {item.step.text && <>
      <h4>{tool ? zh ? '输入参数' : 'Input' : zh ? '记录内容' : 'Recorded content'}</h4>
      <pre>{formatTracePayload(item.step.text)}</pre>
    </>}
    {item.step.output && <>
      <h4>{zh ? '工具结果' : 'Result'}</h4>
      <pre>{formatTracePayload(item.step.output)}</pre>
    </>}
    {!hasPayload && <p className="bot-trace-inline-empty">{zh ? '这条记录没有可展开的调用内容。' : 'This record has no expandable call payload.'}</p>}
  </div>;
}

function formatTracePayload(text: string) {
  if (!/^\s*(?:\[|\{)/.test(text)) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

export function useExecutionContinuation(zh: boolean, onContinue: BotExecutionContinue | undefined, needsInstruction: boolean, stopping: boolean) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [draft, setDraft] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [accepted, setAccepted] = useState(false);
  const disabled = !onContinue || busy || accepted || stopping;
  const submit = async () => {
    if (disabled || needsInstruction && (!draft.trim() || draft.trim() === '继续')) return;
    setBusy(true);
    setError('');
    try {
      const result = await onContinue(requestId, draft.trim() || '继续');
      if (result.ok) setAccepted(true);
      else setError(result.error || (zh ? '暂时无法继续，请重试。' : 'Could not continue. Try again.'));
    } catch { setError(zh ? '连接中断，请重试。' : 'Connection interrupted. Try again.'); }
    finally { setBusy(false); }
  };
  return { draft, setDraft, busy, accepted, disabled, error, submit };
}

function ExecutionContinuation({ locale, onContinue, interruption, incomplete, status }: { locale: Locale; onContinue?: BotExecutionContinue; interruption?: 'stopping' | 'ready'; incomplete?: Exclude<BotExecution['followup'], 'continued' | 'unavailable'>; status?: BotExecution['status'] }) {
  const zh = locale === 'zh-CN', stopping = interruption === 'stopping', needsInstruction = incomplete === 'new-instruction';
  const { draft, setDraft, busy, accepted, disabled, error, submit } = useExecutionContinuation(zh, onContinue, needsInstruction, stopping);
  const hints = {
    stopping: ['正在停止，保留当前进展…', 'Stopping and saving progress…'],
    ready: ['已中断 · 进展已保留', 'Interrupted · progress saved'],
    'context-changed': ['任务未完成。关联资料已变更，可在新会话中继续原任务。', 'Task unfinished. Related context changed. Continue the original task in a fresh session.'],
    'topic-advanced': ['本轮未完成，当前话题已有后续回复。你可以在新会话中继续这项任务。', 'This turn was unfinished. The topic has newer replies. Continue this task in a fresh session.'],
    'new-instruction': ['任务未完成。原任务要求或补充内容已失效，请重新填写要处理的事项。', 'Task unfinished. Previous instructions are unavailable. Enter the work you want to continue.'],
    available: status === 'succeeded' ? ['本轮没有交付回复，可以继续原任务。', 'This turn finished without a reply. Continue the task.']
      : ['任务未完成，可以补充要求后继续。', 'Task unfinished. You can add instructions and continue.'],
    limit: ['本轮输出已达上限，可在原 DSH 会话中继续。', 'The output limit was reached. Continue in the same DSH session.'],
  };
  return <div className={`bot-execution-continuation${interruption ? ' is-interrupted' : ''}`}>
    <p role="status">{interruption && <BotIcon name="clock" />}{hints[interruption ?? incomplete ?? 'limit'][zh ? 0 : 1]}</p>
    {!stopping && <textarea aria-label={zh ? '补充任务要求' : 'Additional instructions'} required={needsInstruction} placeholder={needsInstruction ? (zh ? '输入要处理的事项' : 'Enter your instructions') : (zh ? '补充要求（可选）' : 'Additional instructions (optional)')}
      rows={1} maxLength={64000} disabled={disabled} value={draft} onChange={event => setDraft(event.target.value)} />}
    <button type="button" disabled={disabled || needsInstruction && (!draft.trim() || draft.trim() === '继续')} onClick={() => void submit()}>
      {accepted ? zh ? '已继续' : 'Continued' : busy ? zh ? '正在继续…' : 'Continuing…' : stopping ? zh ? '正在停止…' : 'Stopping…' : zh ? '继续' : 'Continue'}
    </button>{error && <small role="alert">{error}</small>}
  </div>;
}
