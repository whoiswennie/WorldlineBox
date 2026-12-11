import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { BotCompanion, BotExecution, BotExecutionStep, BotResponse } from '../../shared/companion-bot';
import { botExecutionRounds, latestBotExecutionActivity } from '../../shared/companion-bot-execution';
import { InlineQuestion } from './BotQuestionDock';
import { BotIcon } from './BotIcon';
import { botExecutionActivity } from './execution-activity';
import './bot-execution.css';

type Locale = 'zh-CN' | 'en';
export type BotExecutionAnswer = (questionId: string, text: string) => Promise<BotResponse>;
export type BotExecutionContinue = (requestId: string, text: string) => Promise<BotResponse>;

/** The transport supplies these events; the chat never interprets or rewrites a result. */
type DetailsProps = { execution: BotExecution; locale: Locale; onAnswer?: BotExecutionAnswer; onContinue?: BotExecutionContinue;
  questionSender?: string; companion?: BotCompanion; onOpenQuestion?(id: string): void; onOpenUrl?(url: string): void };
export function BotExecutionDetails(props: DetailsProps) {
  const {execution, locale, onContinue} = props;
  if (execution.followup === 'continued') return <small role="status">{locale === 'zh-CN' ? '已继续' : 'Continued'}</small>;
  if (execution.followup === 'unavailable') return <p role="status">{locale === 'zh-CN' ? '任务未完成。当前会话已无法接续这项任务。' : 'Task unfinished. This conversation can no longer resume it.'}</p>;
  if (execution.followup) return <ExecutionContinuation locale={locale} onContinue={onContinue} incomplete={execution.followup} status={execution.status} />;
  if (execution.interruption) return <ExecutionContinuation key={`${execution.sessionId ?? ''}:interrupted`} locale={locale} onContinue={onContinue} interruption={execution.interruption.state} />;
  return <ExecutionDetails key={`${execution.sessionId ?? ''}:${execution.status}`} {...props} />;
}

function ExecutionDetails({ execution, locale, onAnswer, onContinue, questionSender, companion, onOpenQuestion, onOpenUrl }: DetailsProps) {
  const zh = locale === 'zh-CN', running = execution.status === 'running', [expanded, setExpanded] = useState(false), id = useId();
  const contents=useRef<HTMLDivElement>(null),following=useRef(true);
  useLayoutEffect(()=>{if(running&&expanded&&following.current&&contents.current)contents.current.scrollTop=contents.current.scrollHeight;},[execution.steps,expanded,running]);
  const rounds = botExecutionRounds(execution.steps.filter(step=>!['session_created','session_resumed'].includes(step.type))).filter(round=>round.step!==undefined||round.steps.some(step=>step.type!=='status'));
  const latest = latestBotExecutionActivity(execution.steps), activity = latest ? botExecutionActivity(latest, locale) : undefined;
  const liveActivity = latest && ['reasoning','tool_call','tool_result'].includes(latest.type) && activity ? `${activity.title}${activity.detail ? ' · ' + activity.detail : ''}` : undefined;
  const status = running ? execution.question ? zh ? '等待你的回复' : 'Waiting for your reply' : liveActivity || latest?.summary || execution.phase || (zh ? 'DSH 正在处理' : 'DSH is working')
    : execution.continuation ? zh ? '等待继续' : 'Ready to continue' : execution.status === 'succeeded' ? zh ? '已完成' : 'Completed' : execution.status === 'failed' ? zh ? '执行失败' : 'Execution failed' : zh ? '已停止' : 'Stopped';
  const toolCount = rounds.flatMap(round => round.steps).filter(step => step.type === 'tool_call').length;
  const stepCount = rounds.filter(round => round.step !== undefined).length;
  const currentStage=running&&!execution.question&&latest?.nativeStep!==undefined&&!['step_start','step_end','turn_end'].includes(latest.stage??'')
    ? `${zh?`第 ${latest.nativeStep} 步`:`Step ${latest.nativeStep}`} · ${status}`:status;
  return <section className="bot-execution" data-status={execution.status} data-native-session={execution.sessionId} aria-label={zh ? 'DSH 执行过程' : 'DSH execution'}>
    <button className="bot-execution-toggle" type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
      <span className="bot-execution-state-icon"><BotIcon name={running ? 'clock' : execution.status === 'succeeded' ? 'check' : 'notice'} /></span>
      <span className="bot-execution-status" title={currentStage}>{currentStage}</span>
      <span className="bot-execution-count">{stepCount ? zh ? `${stepCount} 步` : `${stepCount} steps` : ''}{toolCount ? zh ? ` · ${toolCount} 次工具` : ` · ${toolCount} tools` : ''}</span>
      <span className="bot-execution-action"><span className="bot-sr-only">{expanded ? zh ? '收起过程' : 'Hide details' : zh ? '查看过程' : 'Show details'}</span><BotIcon name="chevron-down" /></span>
    </button>
    <div id={id} hidden={!expanded} className="bot-execution-contents" ref={contents} onScroll={event=>{const node=event.currentTarget;following.current=node.scrollHeight-node.scrollTop-node.clientHeight<32;}}>
      {rounds.map(round => <details className="bot-execution-round" key={round.id}>
        <summary><BotIcon name="chevron-down" /><span className="bot-execution-round-title">{round.sessionId && round.sessionId !== execution.sessionId ? zh ? '子会话 · ' : 'Subagent · ' : ''}{round.step !== undefined ? zh ? `第 ${round.step} 步` : `Step ${round.step}` : zh ? '其他进展' : 'Other progress'}</span><small>{round.steps.filter(step=>step.type==='tool_call').length ? zh ? `${round.steps.filter(step=>step.type==='tool_call').length} 次工具调用` : `${round.steps.filter(step=>step.type==='tool_call').length} tool calls` : zh ? '思考' : 'Thinking'}</small></summary>
        <ol>{round.steps.map(step => <li key={step.id} data-type={step.type} data-status={step.outputState ?? step.status}>
          <ExecutionPhase step={step} running={running} locale={locale} />
        </li>)}</ol>
      </details>)}
    </div>
     {running && execution.question && (onOpenQuestion
      ? <button type="button" className="bot-question-link" aria-haspopup="dialog" onClick={()=>onOpenQuestion(execution.question!.id)}>
          <BotIcon name="edit"/>{zh ? '查看问题并回复' : 'View question and reply'}
        </button>
      : <InlineQuestion key={execution.question.id} question={execution.question} locale={locale} name={questionSender}
          companion={companion} onAnswer={onAnswer} onOpenUrl={onOpenUrl}/>)}
    {!running && execution.continuation && <ExecutionContinuation key={execution.continuation.checkpoint} locale={locale} onContinue={onContinue} />}
  </section>;
}

function ExecutionContinuation({ locale, onContinue, interruption, incomplete, status }: { locale: Locale; onContinue?: BotExecutionContinue; interruption?: 'stopping' | 'ready'; incomplete?: Exclude<BotExecution['followup'], 'continued' | 'unavailable'>; status?: BotExecution['status'] }) {
  const zh = locale === 'zh-CN', stopping = interruption === 'stopping';
  const [requestId] = useState(() => crypto.randomUUID());
  const [draft, setDraft] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [accepted, setAccepted] = useState(false);
  const needsInstruction = incomplete === 'new-instruction';
  const disabled = !onContinue || busy || accepted || stopping;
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
  return <div className={`bot-execution-continuation${interruption ? ' is-interrupted' : ''}`}>
    <p role="status">{interruption && <BotIcon name="clock" />}{hints[interruption ?? incomplete ?? 'limit'][zh ? 0 : 1]}</p>
    {!stopping && <textarea aria-label={zh ? '补充任务要求' : 'Additional instructions'} required={needsInstruction} placeholder={needsInstruction ? (zh ? '输入要处理的事项' : 'Enter your instructions') : (zh ? '补充要求（可选）' : 'Additional instructions (optional)')}
      rows={1} maxLength={64000} disabled={disabled} value={draft} onChange={event => setDraft(event.target.value)} />}
    <button type="button" disabled={disabled || needsInstruction && (!draft.trim() || draft.trim() === '继续')} onClick={() => void submit()}>
      {accepted ? zh ? '已继续' : 'Continued' : busy ? zh ? '正在继续…' : 'Continuing…' : stopping ? zh ? '正在停止…' : 'Stopping…' : zh ? '继续' : 'Continue'}
    </button>{error && <small role="alert">{error}</small>}
  </div>;
}

function ExecutionPhase({ step, running, locale }: { step: BotExecutionStep; running: boolean; locale: Locale }) {
  const zh = locale === 'zh-CN', thinking = step.type === 'reasoning', tool = step.type === 'tool_call' || step.type === 'tool_result';
  const interrupted = step.outputState === 'abandoned', complete = step.outputState === 'committed' || step.status === 'completed' || step.output !== undefined;
  const failed = step.status === 'failed' || step.summary?.includes('工具执行失败');
  const activity = botExecutionActivity(step, locale);
  const title = thinking || tool ? activity.title
    : step.type === 'child_text' ? zh ? '子会话回复' : 'Subagent reply' : step.type === 'artifacts' ? zh ? '文件已交付' : 'Files delivered' : step.summary || (zh ? '处理进展' : 'Progress');
  const badge = failed ? zh ? '失败' : 'Failed' : interrupted ? zh ? '已中断' : 'Interrupted' : complete ? zh ? '已完成' : 'Done' : running ? zh ? '进行中' : 'In progress' : zh ? '已记录' : 'Recorded';
  const icon = thinking ? 'sparkles' : tool ? 'settings' : step.type === 'artifacts' ? 'file' : 'clock';
  const preview = thinking || tool ? activity.detail : '';
  const heading = <><span className="bot-execution-phase-icon"><BotIcon name={icon} /></span><span className="bot-execution-phase-title">{title}</span>{preview&&<span className="bot-execution-preview" title={preview}>{preview}</span>}{(failed||(!complete&&running&&!thinking))&&<span className="bot-execution-phase-badge">{badge}</span>}</>;
  if (!step.text && !step.output) return <div className="bot-execution-notice">{heading}</div>;
  return <details className={`bot-execution-phase ${thinking ? 'bot-execution-reasoning' : tool ? 'bot-execution-tool' : ''}${failed ? ' is-error' : ''}`}>
    <summary>{heading}<BotIcon name="chevron-down" /></summary>
    <div className="bot-execution-phase-body">
      {step.text && <>{tool && <small>{zh ? '输入参数' : 'Input'}</small>}<pre>{step.text}</pre></>}
      {step.output && <><small>{zh ? '工具结果' : 'Result'}</small><pre>{step.output}</pre></>}
    </div>
  </details>;
}
