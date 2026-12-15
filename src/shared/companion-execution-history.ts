import type { BotExecution, BotExecutionStep } from './companion-bot';
import { botExecutionRounds, botToolActivityArgs, botToolActivityDescription } from './companion-bot-execution';
import { botExecutionActivity, dshStepOutcome } from './companion-execution-activity';

export type TraceLocale = 'zh-CN' | 'en';
export type TraceFilter = 'actions' | 'issues' | 'all';

function describe(step: BotExecutionStep, execution: BotExecution, locale: TraceLocale) {
  const zh = locale === 'zh-CN', tool = step.type === 'tool_call' || step.type === 'tool_result';
  const thinking = step.type === 'reasoning', outcome = dshStepOutcome(step);
  const failed = step.status === 'failed' || !!step.summary?.includes('工具执行失败') || !!outcome?.failed;
  const abandoned = step.outputState === 'abandoned';
  const complete = !abandoned && (outcome?.done ?? (step.outputState === 'committed' || step.status === 'completed' || step.output !== undefined || step.type === 'tool_result'));
  const active = execution.status === 'running' && (outcome?.running ?? !complete) && !abandoned && !failed;
  const activity = botExecutionActivity(step, locale);
  const title = step.type === 'child_text' ? zh ? '子会话回复' : 'Subagent reply'
    : step.type === 'artifacts' ? zh ? '交付文件' : 'Delivered files' : activity.title;
  const detail = activity.detail === title ? '' : activity.detail;
  const status = outcome?.labels[zh ? 0 : 1] ?? (failed ? zh ? '失败' : 'Failed' : abandoned ? zh ? '已中断' : 'Interrupted'
    : complete ? zh ? '已完成' : 'Done' : active ? zh ? '进行中' : 'In progress' : zh ? '已记录' : 'Recorded');
  const time = new Date(step.at);
  const at = Number.isNaN(time.getTime()) ? '' : [time.getHours(), time.getMinutes(), time.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  const child = !!step.nativeSessionId && step.nativeSessionId !== execution.sessionId;
  const purpose = tool && /^(?:shell|bash|pwsh|read_image|cua_run_code)$/.test(step.toolName ?? '')
    ? botToolActivityDescription(botToolActivityArgs(step)) : '';
  return { step, title, detail, purpose, at, active, failed, status, child, thinking, tool, complete,
    importantStatus: failed || abandoned || !!outcome };
}
export type TraceItem = ReturnType<typeof describe>;

export function executionHistory(execution: BotExecution, locale: TraceLocale) {
  const rounds = botExecutionRounds(execution.steps.filter(step => !['session_created', 'session_resumed'].includes(step.type)));
  return rounds.flatMap(round => round.steps.map(step => describe(step, execution, locale)));
}

// Pick actions in native order, not loop boundaries. Repeated probes and the
// model's final reasoning fragment shouldn't crowd out the work being reviewed.
export function executionHighlights(records: TraceItem[]): TraceItem[] {
  const visible = records.filter(item => !item.thinking && !item.step.type.startsWith('approval_'));
  const actions = visible.filter(item => item.tool || item.failed || item.step.type !== 'status');
  const candidates = actions.length ? actions : visible.filter(item => item.step.summary);
  const groups: TraceItem[] = [], latestAttempt = new Map<string, TraceItem>();
  // An earlier failed attempt is still searchable under Issues. Keep only the
  // last attempt at the same action in the summary, even with probes between.
  for (const item of candidates) {
    if (item.tool && item.step.text) latestAttempt.set([item.step.nativeSessionId, item.step.toolName, item.step.text].join('\0'), item);
  }
  const attempts = new Set(latestAttempt.values());
  for (const item of candidates) {
    if (item.tool && item.step.text && !attempts.has(item)) continue;
    const last = groups.at(-1);
    const same = last && last.title === item.title && last.child === item.child
      && (last.detail === item.detail || /^(shell|pwsh|bash|read|read_file|read_image|cua_run_code)$/.test(item.step.toolName ?? ''));
    if (same) groups[groups.length - 1] = item;
    else groups.push(item);
  }
  if (groups.length <= 5) return groups;
  // Preserve the start and latest action. Prefer distinct, specific changes
  // and user-facing outcomes over incidental diagnostics and retries.
  const selected = new Set([groups[0]!, groups.at(-1)!]);
  const seen = new Set([...selected].map(item => item.title));
  const rank = (item: TraceItem) => item.step.type === 'artifacts' || item.step.toolName?.endsWith('dsh_plugins_edit') ? 4
    : item.failed || item.importantStatus ? 3 : item.purpose || item.detail ? 2 : 1;
  for (const item of groups.slice(1, -1).reverse().sort((a, b) => rank(b) - rank(a))) {
    if (selected.size >= 5) break;
    if (seen.has(item.title)) continue;
    selected.add(item);
    seen.add(item.title);
  }
  return groups.filter(item => selected.has(item));
}
