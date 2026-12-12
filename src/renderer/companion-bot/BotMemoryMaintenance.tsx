import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotMemoryApproval, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { COMPANION_IDLE_MAINTENANCE, VCP_DREAM_SCHEDULE } from '../../shared/companion-bot-maintenance';
import type { BotMaintenanceCandidates, BotMaintenanceDiagnostics, BotMaintenanceJob,
  BotMaintenanceKind, MaintenanceBriefInput, MemoMasterMode, BotMaintenanceList, BotMaintenanceSettings, BotMemoryMaintenanceRequest } from '../../shared/companion-bot-maintenance';
import type { BotMemoryWorkspaceRequest } from '../../shared/companion-bot-memory';
import { formatBotReplyDuration } from './BotReplyTiming';
import { BotIcon } from './BotIcon';
import { BotTime } from './BotTime';
import './bot-memory-maintenance.css';
import { BotMaintenanceCandidateReview } from './BotMaintenanceCandidateReview';

type Locale = 'zh-CN' | 'en';
type Scope = { conversationId: string; companionId: string };
type Call = (input: BotMemoryWorkspaceRequest) => Promise<unknown>;
const text = (zh: boolean, chinese: string, english: string) => zh ? chinese : english;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const activeStatuses = new Set(['queued', 'running', 'applying']);
const states: Record<string, [string, string]> = {
  queued: ['排队中', 'Queued'], running: ['生成方案中', 'Planning'], review: ['等待审阅', 'Awaiting review'], applying: ['正在核实写入', 'Verifying writes'],
  completed: ['已完成', 'Completed'], cancelled: ['已取消', 'Cancelled'], failed: ['未完成', 'Failed'], blocked: ['需人工检查', 'Needs review'],
  pending: ['待批准', 'Pending review'], approved: ['已批准，待执行', 'Approved, awaiting execution'], rejected: ['已驳回', 'Rejected'], applied: ['已应用', 'Applied'], superseded: ['已整理或来源已变更', 'Resolved or source changed'],
  conflict: ['已批准 · 来源已变化', 'Approved · sources changed'], unknown: ['已批准 · 执行待核实', 'Approved · execution unconfirmed'], partial: ['部分完成，待核实', 'Partially completed; verify'], withdrawn: ['来源已撤回', 'Source withdrawn'],
  auto_running: ['自动审阅中', 'Reviewing automatically'], auto_queued: ['等待自动审阅', 'Queued for model review'], auto_waiting: ['审阅稍后重试', 'Review retry pending'], auto_manual: ['已审阅 · 需人工', 'Reviewed · needs human input'], auto_done: ['自动审阅完成', 'Model review complete'],
};
const phases: Record<string, [string, string]> = {
  queued: ['等待后台处理', 'Waiting to start'], scan: ['查找可整理日记', 'Finding notes'], read: ['读取来源原文', 'Reading sources'],
  dream: ['生成梦境候选', 'Generating dream candidates'], organize: ['生成整理方案', 'Planning organization'], pending_review: ['等待逐项审阅', 'Awaiting individual review'],
  review: ['等待逐项审阅', 'Awaiting individual review'], applying: ['应用已批准方案', 'Applying approved actions'], completed: ['处理结束', 'Finished'],
  partial: ['部分结果待核实', 'Some outcomes need verification'], unknown: ['核实执行结果', 'Verifying the outcome'], withdrawn: ['来源已撤回', 'Source withdrawn'],
  scanning: ['查找可整理日记', 'Finding notes'], reading: ['读取来源原文', 'Reading sources'], recalling: ['回查相关记忆', 'Recalling related memories'], planning: ['生成候选方案', 'Generating candidates'],
  waiting_index: ['等待索引确认', 'Waiting for indexing confirmation'], waiting_idle: ['等待空闲条件', 'Waiting for idle conditions'], paused_user: ['用户交互期间已暂停', 'Paused during user activity'],
  waiting_executor: ['等待执行环境恢复，稍后自动继续', 'Waiting for the executor; resumes automatically'],
  invalid_plan: ['方案证据未通过核对，需要重新生成', 'Proposal evidence failed validation; regenerate the plan'],
  auto_reviewing: ['全局模型正在逐项审阅', 'The global model is reviewing candidates'], auto_review_waiting: ['审阅暂时中断，稍后自动重试', 'Review interrupted; retrying automatically'],
  'candidate-validation': ['候选原文证据核对', 'Candidate evidence validation'], 'model-review-request': ['自动审阅输入', 'Model review input'], 'model-review-response': ['自动审阅结果', 'Model review output'], 'model-review-retry': ['自动审阅重试记录', 'Model review retry'], 'model-review-error': ['自动审阅异常', 'Model review error'],
  'schedule-repair': ['后台闲置计时修复', 'Background idle-clock repair'],
  checking_receipt: ['正在核实已批准方案的执行结果', 'Checking the approved operation'], reconciliation: ['执行结果核实记录', 'Execution verification'],
  continuing: ['正在续接未完成的方案', 'Continuing the unfinished plan'],
  waiting_checkpoint: ['正在保存增量处理进度，稍后自动继续', 'Saving incremental progress; continuing automatically'], no_new_versions: ['没有新增或变化的日记', 'No new or changed notes'], 'related-memory': ['按需联想的相关旧记忆', 'Related historical memories'],
  'output-continuation': ['输出进度已保存，正在自动续接', 'Output saved; continuing automatically'],
  'dream-narrative': ['只保留梦境叙事', 'Dream narrative only'],
  planner_retired: ['旧版维护方案已停止', 'Previous maintenance plan retired'],
  source_withdrawn: ['来源资料已撤回，旧方案已停止', 'Sources withdrawn; the old plan is stopped'],
  cancelled: ['已停止未执行部分', 'Remaining work cancelled'], failed: ['处理未完成', 'Processing did not complete'], blocked: ['需要检查后继续', 'Needs review before continuing'], conflict: ['来源变化，需要重新核对', 'Source changed; verify again'],
  snapshot: ['来源快照', 'Source snapshot'], plan: ['候选计划', 'Candidate plan'], receipt: ['执行回执', 'Execution receipt'], scheduled: ['后台条件检查', 'Background eligibility check'], error: ['异常记录', 'Error record'],
  retrieval: ['原始检索结果', 'Original retrieval results'], 'model-request': ['方案生成输入', 'Planning input'], 'model-response': ['方案生成结果', 'Planning result'],
  'mutation-request': ['已批准的写入请求', 'Approved write request'], 'mutation-receipt': ['真实写入回执', 'Actual write receipt'], 'mutation-error': ['写入未完成', 'Write did not complete'],
};
const kinds = (kind: BotMaintenanceKind, zh: boolean) => kind === 'dream' ? text(zh, '梦境', 'Dream') : text(zh, '整理', 'Organization');
const modes: Record<MemoMasterMode, [string, string]> = { scan: ['只读健康检查', 'Health scan'], organize: ['日常整理', 'Organize'], track: ['事件追踪', 'Event tracking'], deepclean: ['深度清理', 'Deep clean'] };
const modeDescriptions: Record<MemoMasterMode, [string, string]> = {
  scan: ['逐批检查日记内容和关联，只出报告，不修改原文。', 'Inspect entries and their links. This produces a read-only report.'],
  organize: ['梳理新增或修改的日记，结合旧记录提出合并、更新或归档建议。', 'Review new or changed diaries alongside earlier entries and propose updates, merges or archives.'],
  track: ['沿着日记追踪事件进展。核对证据后，可以在原文末尾追加状态。', 'Trace events over time and review evidence before appending status notes.'],
  deepclean: ['逐批复查所选范围内的全部日记。每一项修改都由你决定。', 'Review every diary in the selected scope in batches. You approve each change.'],
};
const jobTitle = (job: BotMaintenanceJob, zh: boolean) => {
  if (job.mode && job.survey) return label(modes, job.mode, zh) + ' · ' + text(zh, '第' + job.survey.page + '批', 'Batch ' + job.survey.page);
  if (job.trigger === 'idle') return job.kind === 'dream' ? text(zh, '闲时梦境', 'Idle dream') : text(zh, '闲时整理', 'Idle organization');
  if (job.trigger === 'night' || job.automatic && job.kind === 'dream') return text(zh, '夜间梦境', 'Nightly dream');
  return kinds(job.kind, zh) + ' · ' + (job.automatic ? text(zh, '后台', 'Background') : text(zh, '手动', 'Manual'));
};
const actionName = (type: string, zh: boolean) => ({ organize: ['合并整理日记', 'Organize notes'], update: ['更新日记', 'Update a note'],
  insight: ['保存梦境感悟', 'Save a dream insight'], archive: ['归档冗余日记', 'Archive redundant notes'] } as Record<string, [string, string]>)[type]?.[zh ? 0 : 1] ?? text(zh, '候选方案', 'Candidate');
const label = (map: Record<string, [string, string]>, value: string, zh: boolean) => map[value]?.[zh ? 0 : 1] ?? text(zh, '状态未提供', 'Status not provided');
function stamp(value: string | undefined, locale: Locale) {
  return <BotTime at={value} zh={locale === 'zh-CN'} />;
}
function elapsed(milliseconds: number, locale: Locale) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  if (milliseconds < 3600000) return formatBotReplyDuration(milliseconds, locale);
  const hours = Math.floor(milliseconds / 3600000), minutes = Math.floor(milliseconds / 60000) % 60;
  return locale === 'zh-CN' ? `${hours} 小时${minutes ? ' ' + minutes + ' 分' : ''}` : `${hours}h${minutes ? ' ' + minutes + 'm' : ''}`;
}
const errorText = (error: unknown, zh: boolean) => error instanceof Error ? error.message.slice(0, 1000) : text(zh, '操作未完成，请重新读取核实。', 'The operation did not complete. Reload to verify.');
function Status({ value, zh }: { value: string; zh: boolean }) { return <span className="bot-maintenance-status" data-state={value}>{label(states, value, zh)}</span>; }
const jobStatus = (job: BotMaintenanceJob) => job.kind === 'organize' && job.status === 'review' && job.autoReview ? 'auto_' + job.autoReview.state : job.status;
function AutoReviewProgress({ job, locale }: { job: BotMaintenanceJob; locale: Locale }) {
  const progress = job.autoReview, zh = locale === 'zh-CN';
  if (job.kind !== 'organize' || !progress) return null;
  const description = progress.state === 'running' ? text(zh, `正在审阅第 ${progress.currentPosition} / ${progress.total} 项`, `Reviewing item ${progress.currentPosition} of ${progress.total}`)
    : progress.state === 'waiting' ? <>{text(zh,'暂时中断，将于 ','Interrupted. Retry scheduled for ')}{stamp(progress.retryAt, locale)}{zh && ' 重试'}</>
      : progress.state === 'queued' ? progress.busyJobId ? text(zh, '正在处理此前的任务，本任务已排队', 'Processing an earlier task; this task is queued') : text(zh, '已加入全局模型审阅队列', 'Queued for global model review')
        : progress.state === 'manual' ? text(zh, '自动审阅已完成，部分方案需要人工确认', 'Model review finished; some items need human input') : text(zh, '自动审阅已完成', 'Model review finished');
  return <p className="bot-maintenance-review-progress" role="status">{description} · {text(zh, `已审 ${progress.reviewed}/${progress.total} 项`, `${progress.reviewed}/${progress.total} reviewed`)}{progress.manual > 0 && ` · ${text(zh, `${progress.manual} 项需人工`, `${progress.manual} need human input`)}`}{progress.error && <span title={progress.error}> · {text(zh, '异常已记录，其他候选继续处理', 'Issue recorded; other candidates continue')}</span>}</p>;
}
function Empty({ title, hint }: { title: string; hint?: string }) { return <div className="bot-maintenance-empty"><strong>{title}</strong>{hint && <p>{hint}</p>}</div>; }
function Pagination({ previous, next, page, busy, onPrevious, onNext, locale }: { previous: boolean; next: boolean; page: number; busy: boolean; onPrevious(): void; onNext(): void; locale: Locale }) {
  if (!previous && !next) return null;
  const zh = locale === 'zh-CN'; return <div className="bot-maintenance-pagination"><button disabled={busy || !previous} onClick={onPrevious}>{text(zh, '上一页', 'Previous')}</button><span>{page}</span><button disabled={busy || !next} onClick={onNext}>{text(zh, '下一页', 'Next')}</button></div>;
}
function JobClock({ job, locale }: { job: BotMaintenanceJob; locale: Locale }) {
  const active = activeStatuses.has(job.status), [now, setNow] = useState(Date.now);
  useEffect(() => { if (!active) return; const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [active]);
  const started = Date.parse(job.startedAt ?? job.createdAt);
  const duration = active && Number.isFinite(started) ? Math.max(job.elapsedMs, now - started) : job.elapsedMs;
  return <span className="bot-maintenance-live-time" aria-live="off">{elapsed(Math.max(0, duration), locale)}</span>;
}
function MaintenanceToast({ message, kind, locale, dismiss, retry }: { message: string; kind: 'success' | 'error'; locale: Locale; dismiss(): void; retry?(): void }) {
  const zh = locale === 'zh-CN', element = useRef<HTMLDivElement>(null);
  useEffect(() => { if (kind !== 'success') return; const timer = window.setTimeout(dismiss, 3000); return () => window.clearTimeout(timer); }, [kind, dismiss]);
  useLayoutEffect(() => {
    const node = element.current, pane = node?.closest<HTMLElement>('.bot-memory-maintenance'); if (!node || !pane) return;
    let frame: number | undefined;
    const place = () => { const area = pane.getBoundingClientRect(), box = node.getBoundingClientRect();
      const actions = [...pane.querySelectorAll('button')].filter(button => !button.closest('.bot-maintenance-toast')).map(button => button.getBoundingClientRect()).filter(rect => rect.width && rect.height);
      const positions: Array<[number, number]> = [[area.width - box.width - 14, area.height - box.height - 14], [14, area.height - box.height - 54], [area.width - box.width - 14, 125]];
      const [left, top] = positions.find(([x, y]) => !actions.some(rect => area.left + x < rect.right && area.left + x + box.width > rect.left && area.top + y < rect.bottom && area.top + y + box.height > rect.top)) ?? positions[0]!;
      node.style.left = `${Math.max(8, left)}px`; node.style.top = `${Math.max(8, top)}px`; node.style.right = 'auto'; node.style.bottom = 'auto';
    };
    const schedule = () => { if (frame === undefined) frame = window.requestAnimationFrame(() => { frame = undefined; place(); }); };
    place(); window.addEventListener('resize', schedule);
    return () => { window.removeEventListener('resize', schedule); if (frame !== undefined) window.cancelAnimationFrame(frame); };
  }, [message, kind]);
  return <div ref={element} className="bot-maintenance-toast" data-kind={kind} role={kind === 'error' ? 'alert' : 'status'} aria-live={kind === 'error' ? 'assertive' : 'polite'}>
    <span aria-hidden="true">{kind === 'error' ? '!' : '✓'}</span><p>{message}</p>{retry && <button onClick={retry}>{text(zh, '重新读取', 'Reload')}</button>}<button className="bot-maintenance-toast-close" aria-label={kind === 'error' ? text(zh, '关闭错误提示', 'Dismiss error') : text(zh, '关闭操作提示', 'Dismiss notification')} onClick={dismiss}>×</button>
  </div>;
}

/** Scoped and paged. Only summaries load on entry; plans and original notes are read on demand. */
export function BotMemoryMaintenance({ api, conversationId, companionId, locale, onCatalogChange, reviewTarget }: { reviewTarget?: BotMemoryApproval; onCatalogChange?(): void; api: WorldlineBoxBotApi; conversationId: string; companionId: string; locale: Locale }) {
  const zh = locale === 'zh-CN', scope = useMemo(() => ({ conversationId, companionId }), [conversationId, companionId]);
  const [page, setPage] = useState<BotMaintenanceList>({ items: [] }), [cursor, setCursor] = useState<string>(), [previous, setPrevious] = useState<Array<string | undefined>>([]);
  const initialJobId = reviewTarget?.conversationId === conversationId && reviewTarget.companionId === companionId ? reviewTarget.jobId : undefined;
  const [loading, setLoading] = useState(true), [selected, setSelected] = useState(initialJobId ?? ''), [detail, setJob] = useState<BotMaintenanceJob>(), [detailLoading, setDetailLoading] = useState(false);
  const [panel, setPanel] = useState<'history' | 'create' | 'settings'>('history');
  const job = detail ?? page.items.find(item => item.id === selected);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [noticeVersion, setNoticeVersion] = useState(0);
  const [mode, setMode] = useState<MemoMasterMode>('organize'), [draftBrief, setDraftBrief] = useState<MaintenanceBriefInput>({});
  const [confirmDeep, setConfirmDeep] = useState<{ brief?: MaintenanceBriefInput }>();
  const draft = (): MaintenanceBriefInput | undefined => {
    const entries = Object.entries(draftBrief).filter(([, value]) => value?.trim());
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
  const alive = useRef(true), listRevision = useRef(0), detailRevision = useRef(0), mutation = useRef(false), requestIds = useRef(new Map<string, string>());
  const retire = useCallback(() => { alive.current = false; ++listRevision.current; ++detailRevision.current; }, []);
  useEffect(() => { alive.current = true; return retire; }, [retire]);
  const call: Call = useCallback(async input => {
    const changesCatalog = input.type === 'memory.maintenance.review' || input.type === 'memory.maintenance.resume';
    const result = await api.request(input).finally(() => { if (changesCatalog) onCatalogChange?.(); });
    if (!result.ok) throw new Error(result.error || text(zh, '操作未完成。', 'Operation failed.'));
    return result.memory;
  }, [api, zh, onCatalogChange]);
  const dismissNotice = useCallback(() => setNotice(''), []), dismissError = useCallback(() => setError(''), []);
  const notify = useCallback((kind: 'success' | 'error', message: string) => { if (kind === 'error') { setError(message); if (message) setNotice(''); } else { setError(''); setNotice(message); setNoticeVersion(value => value + 1); } }, []);
  const load = useCallback(async (quiet = false) => {
    const version = ++listRevision.current; if (!quiet) setLoading(true);
    try { const value = object(await call({ type: 'memory.maintenance.list', conversationId, companionId, cursor, limit: 20 }));
      if (!Array.isArray(value.items)) throw new Error(text(zh, '未取得任务列表。', 'No task list was returned.'));
      if (alive.current && version === listRevision.current) {
        const items = value.items.slice(0, 20) as BotMaintenanceJob[];
        setPage({ ...value, items } as BotMaintenanceList);
        // Summaries already contain the complete report. Keep the current
        // selection when new tasks arrive, even if they move it off page one.
        const first = items.find(item => item.phase !== 'source_withdrawn' && item.phase !== 'planner_retired'
          && (item.narrative || item.metrics.candidates || activeStatuses.has(item.status))) ?? items[0];
        setSelected(current => current || first?.id || '');
      }
    } catch (reason) { if (alive.current && version === listRevision.current) setError(errorText(reason, zh)); }
    finally { if (alive.current && version === listRevision.current) setLoading(false); }
  }, [call, conversationId, companionId, cursor, zh]);
  const readJob = useCallback(async (id: string, quiet = false) => {
    const version = ++detailRevision.current; if (!quiet) setDetailLoading(true);
    try { const value = object(await call({ type: 'memory.maintenance.get', conversationId, companionId, jobId: id }));
      if (value.id !== id || typeof value.status !== 'string' || !value.metrics) throw new Error(text(zh, '未取得完整任务状态。', 'No complete task status was returned.'));
      if (alive.current && version === detailRevision.current) setJob(value as unknown as BotMaintenanceJob);
    } catch (reason) { if (alive.current && version === detailRevision.current) setError(errorText(reason, zh)); }
    finally { if (alive.current && version === detailRevision.current) setDetailLoading(false); }
  }, [call, conversationId, companionId, zh]);
  // External synchronization sets loading and is fenced against unmount/scope changes.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  // An older job may no longer be on the current page. Fetch just that job.
  useEffect(() => {
    if (!initialJobId) return;
    let retired = false;
    queueMicrotask(() => { if (!retired) void readJob(initialJobId); });
    return () => { retired = true; };
  }, [initialJobId, readJob]);
  useEffect(() => { let timer: number | undefined; const unsubscribe = api.onEvent?.(event => {
    if (event.type !== 'changed' || event.conversationId && event.conversationId !== conversationId || timer !== undefined) return;
    timer = window.setTimeout(() => { timer = undefined; void load(true); if (selected && detail?.id === selected) void readJob(selected, true); }, 500);
  }); return () => { unsubscribe?.(); if (timer !== undefined) window.clearTimeout(timer); }; }, [api, conversationId, load, readJob, selected, detail?.id]);
  const choose = (id: string) => { setPanel('history'); setConfirmDeep(undefined); setSelected(id); setJob(undefined); setError(''); setNotice(''); void readJob(id); };
  const turnPage = (next?: string) => {
    ++detailRevision.current; setDetailLoading(false); setSelected(''); setJob(undefined); setPage({ items: [] });
    setLoading(true); setCursor(next); setPanel('history');
  };
  const refresh = () => { void load(true); if (selected) void readJob(selected, true); };
  const act = async (action: 'run' | 'cancel' | 'retry', kind?: BotMaintenanceKind, nextCursor?: string, requestedMode?: MemoMasterMode, requestedBrief?: MaintenanceBriefInput) => {
    if (mutation.current || action !== 'run' && !job) return;
    mutation.current = true; setBusy(true); setError(''); setNotice('');
    const key = `${action}:${action === 'run' ? `${kind}:${requestedMode ?? ''}:${nextCursor ?? 'first'}:${JSON.stringify(requestedBrief ?? {})}` : job!.id}`, requestId = requestIds.current.get(key) ?? crypto.randomUUID(); requestIds.current.set(key, requestId);
    const input: BotMemoryMaintenanceRequest = action === 'run' ? { type: 'memory.maintenance.run', ...scope, kind: kind!, requestId, ...(requestedMode ? { mode: requestedMode } : {}), ...(requestedBrief && { brief: requestedBrief }), ...(nextCursor ? { cursor: nextCursor } : {}) }
      : action === 'cancel' ? { type: 'memory.maintenance.cancel', ...scope, jobId: job!.id, requestId } : { type: 'memory.maintenance.retry', ...scope, jobId: job!.id, requestId };
    try { const value = object(await call(input)); if (typeof value.id !== 'string' || typeof value.status !== 'string' || !value.metrics) throw new Error(text(zh, '未取得完成回执，请重新读取核实。', 'No complete receipt. Reload to verify.'));
      if (!alive.current) return; ++detailRevision.current; requestIds.current.delete(key); setPanel('history'); setDetailLoading(false);
      setSelected(value.id); setJob(value as unknown as BotMaintenanceJob);
      if (action === 'run' && cursor) { setPrevious([]); setCursor(undefined); }
      notify('success', text(zh, '请求已记录，请以任务状态和逐项回执为准。', 'Request recorded. Check the task status and individual receipts.')); await load(true);
    } catch (reason) { if (alive.current) setError(errorText(reason, zh)); }
    finally { mutation.current = false; if (alive.current) setBusy(false); }
  };
  const creating = panel === 'create' || panel === 'history' && !job && !loading && !detailLoading && !error;
  const backToJob = () => { setPanel('history'); setConfirmDeep(undefined); };
  const settingsOpen = panel === 'settings';
  const showSettings = () => { setPanel(settingsOpen ? 'history' : 'settings'); setConfirmDeep(undefined); };
  const invalidDates = !!draftBrief.fromDate && !!draftBrief.toDate && draftBrief.fromDate > draftBrief.toDate;
  return <section className="bot-memory-maintenance" aria-label={text(zh, '整理与梦境', 'Organization and dreams')} onKeyDown={event => {
    if (event.key === 'Escape' && panel !== 'history') { event.stopPropagation(); backToJob(); }
  }}>
    <div className="bot-maintenance-body">
    <aside className="bot-maintenance-jobs">
      <header className="bot-maintenance-list-heading">
        <strong>{text(zh, '任务记录', 'Task history')}</strong>
        <button disabled={loading} aria-label={text(zh, '刷新', 'Refresh')} title={text(zh, '刷新', 'Refresh')} onClick={refresh}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.2 6.6M20 4v7h-7" /></svg>
        </button>
        <details className="bot-maintenance-settings" open={settingsOpen}>
          <summary aria-label={text(zh, '维护设置', 'Maintenance settings')} title={text(zh, '维护设置', 'Maintenance settings')}
            onClick={event => { event.preventDefault(); showSettings(); }}><BotIcon name="settings" />{text(zh, '设置', 'Settings')}</summary>
          {settingsOpen && <div className="bot-maintenance-sheet bot-maintenance-settings-sheet">
            <header><h3>{text(zh, '维护设置', 'Maintenance settings')}</h3><button onClick={backToJob} aria-label={text(zh, '关闭设置', 'Close settings')}><BotIcon name="close" /></button></header>
            <MaintenanceSettings api={api} call={call} scope={scope} locale={locale} notify={notify} />
          </div>}
        </details>
      </header>
      <div className="bot-maintenance-toolbar-actions">
        <button disabled={busy} aria-pressed={creating} onClick={() => { setPanel('create'); setConfirmDeep(undefined); }}><BotIcon name="plus" />{text(zh, '新建整理', 'New plan')}</button>
        <button disabled={busy} onClick={() => void act('run', 'dream')}><BotIcon name="sparkles" />{text(zh, '生成梦境候选', 'Dream candidates')}</button>
      </div>
      <div key={cursor ?? 'first'} className="bot-maintenance-left-scroll">
        <div className="bot-maintenance-job-list" aria-busy={loading}>
          {loading && !page.items.length ? <Empty title={text(zh, '正在读取…', 'Loading…')} />
            : !page.items.length ? <Empty title={text(zh, '还没有维护任务', 'No maintenance tasks')} hint={text(zh, '开始整理或做梦后，进度和结果将保存在这里。', 'Plans and dreams will appear here.')} />
            : page.items.map(item => {
              const retired = item.phase === 'source_withdrawn' || item.phase === 'planner_retired';
              const excerpt = !retired && (item.brief?.topic || item.narrative)?.slice(0, 130).trim();
              return <button key={item.id} className="bot-maintenance-job" aria-current={panel === 'history' && selected === item.id}
                onClick={() => choose(item.id)} data-maintenance-job={item.id}>
                <div><strong><BotIcon name={item.kind === 'dream' ? 'sparkles' : 'journal'} />{jobTitle(item, zh)}</strong>
                  <Status value={retired ? 'withdrawn' : jobStatus(item)} zh={zh} /></div>
                <p>{excerpt || label(phases, item.phase, zh)}</p>
                <footer>{stamp(item.createdAt, locale)}
                  <span>{elapsed(item.elapsedMs, locale)}</span></footer>
              </button>;
            })}
        </div>
      </div>
      <Pagination previous={!!previous.length} next={!!page.nextCursor} page={previous.length + 1} busy={loading} locale={locale}
        onPrevious={() => { turnPage(previous.at(-1)); setPrevious(value => value.slice(0, -1)); }}
        onNext={() => { setPrevious(value => [...value, cursor]); turnPage(page.nextCursor); }} />
    </aside>
    <section className="bot-maintenance-detail" aria-busy={detailLoading}>
      {settingsOpen ? null : creating ? <div className="bot-maintenance-sheet bot-maintenance-new">
        <header><h3>{text(zh, '新建整理', 'New plan')}</h3>{job && <button onClick={backToJob} aria-label={text(zh, '返回任务', 'Back to task')}><BotIcon name="close" /></button>}</header>
      <label className="bot-maintenance-mode">{text(zh, '日记维护模式', 'Diary maintenance mode')}<select value={mode} onChange={event => { setMode(event.target.value as MemoMasterMode); setConfirmDeep(undefined); }}>{Object.keys(modes).map(key => <option key={key} value={key}>{label(modes, key, zh)}</option>)}</select></label>
      <p className="bot-maintenance-sheet-hint">{label(modeDescriptions, mode, zh)}</p>
      <fieldset className="bot-maintenance-brief" disabled={!!confirmDeep || busy}><legend>{text(zh, '指定项目或日期（可选）', 'Limit by project or date (optional)')}</legend>
        <label>{text(zh, '项目或关注点', 'Project or focus')}<input value={draftBrief.topic ?? ''} maxLength={1200} onChange={event => setDraftBrief({ ...draftBrief, topic: event.target.value })} /></label>
        <label>{text(zh, '时间描述', 'Time period')}<input placeholder={text(zh, '例如最近三个月', 'e.g. last three months')} value={draftBrief.period ?? ''} maxLength={160} onChange={event => setDraftBrief({ ...draftBrief, period: event.target.value })} /></label>
        <label>{text(zh, '起始日期', 'From')}<input type="date" value={draftBrief.fromDate ?? ''} max={draftBrief.toDate || undefined} onChange={event => setDraftBrief({ ...draftBrief, fromDate: event.target.value })} /></label>
        <label>{text(zh, '结束日期', 'Through')}<input type="date" value={draftBrief.toDate ?? ''} min={draftBrief.fromDate || undefined} onChange={event => setDraftBrief({ ...draftBrief, toDate: event.target.value })} /></label>
      </fieldset>
        {invalidDates && <p role="alert" className="bot-memory-alert">{text(zh, '结束日期不能早于起始日期。', 'The end date must follow the start date.')}</p>}
        <div className="bot-maintenance-submit">
          <button className="is-primary" disabled={busy || invalidDates || !!confirmDeep} onClick={() => mode === 'deepclean' ? setConfirmDeep({ brief: draft() }) : void act('run', 'organize', undefined, mode, draft())}>{mode === 'organize' ? text(zh, '生成整理方案', 'Plan organization') : text(zh, '开始', 'Start ') + label(modes, mode, zh)}</button>
        </div>
      {confirmDeep && <div className="bot-maintenance-safety"><p>{text(zh, '将逐批复查本伙伴在当前会话与所选范围内的可召回日记。你可以逐项审阅变更。', 'Review all searchable notes for this companion in this conversation within the requested scope, one batch at a time. You approve each proposed change.')}</p><button onClick={() => setConfirmDeep(undefined)}>{text(zh, '取消', 'Cancel')}</button><button disabled={busy} onClick={() => { setConfirmDeep(undefined); void act('run', 'organize', undefined, 'deepclean', confirmDeep.brief); }}>{text(zh, '确认深度清理', 'Confirm deep clean')}</button></div>}
      </div> : detailLoading || !job && loading ? <Empty title={text(zh, '正在读取任务…', 'Loading task…')} /> : !job ? <Empty title={text(zh, '暂时无法读取任务', 'Could not load tasks')} /> : <>
      <header className="bot-maintenance-detail-heading"><div><h3>{jobTitle(job, zh)}<Status value={jobStatus(job)} zh={zh} /></h3><p role="status">{stamp(job.createdAt, locale)} · {label(phases, job.phase, zh)} · <JobClock key={job.id} job={job} locale={locale} /></p></div><div className="bot-maintenance-job-actions">
        {job.survey?.nextJobId && <button onClick={() => choose(job.survey!.nextJobId!)}>{text(zh, '查看下一批进度', 'View next batch')}</button>}
        {job.survey && job.survey.page > 1 && <button onClick={() => choose(job.survey!.rootId)}>{text(zh, '查看首批报告', 'View first report')}</button>}
        {!job.survey && job.nextCursor && job.phase !== 'source_withdrawn' && job.phase !== 'planner_retired' && ['review', 'completed'].includes(job.status) && <button disabled={busy} onClick={() => void act('run', job.kind, job.nextCursor)}>{text(zh, '继续下一批', 'Continue with the next batch')}</button>}
        {['queued', 'running', 'review', 'applying'].includes(job.status) && <button disabled={busy} onClick={() => void act('cancel')}>{text(zh, '取消待处理部分', 'Cancel remaining work')}</button>}
        {job.phase !== 'source_withdrawn' && job.phase !== 'planner_retired' && ['failed', 'blocked', 'cancelled'].includes(job.status) && <button disabled={busy} onClick={() => void act('retry')}>{text(zh, '重试未完成部分', 'Retry unfinished work')}</button>}
      </div></header>
      <AutoReviewProgress job={job} locale={locale} />
      {job.brief && <p className="bot-maintenance-guidance">{text(zh, job.brief.requestedBy === 'user' ? '你的盘点委托' : '伙伴提交的盘点委托', job.brief.requestedBy === 'user' ? 'Your brief' : 'Companion request')}{' · '}{[job.brief.topic, job.brief.period, job.brief.fromDate && text(zh, '自 ', 'From ') + job.brief.fromDate, job.brief.toDate && text(zh, '至 ', 'Through ') + job.brief.toDate].filter(Boolean).join(' · ')}</p>}
      {job.survey?.progress && <p className="bot-maintenance-guidance" role="status">{text(zh,
        `全程已检查 ${job.survey.progress.examined} 篇，共 ${job.survey.progress.pages} 批；${job.survey.progress.complete ? '已到末页' : '后续批次将在后台继续'}。待核查 ${job.survey.progress.deferred} 项。`,
        `${job.survey.progress.examined} entries examined across ${job.survey.progress.pages} batches. ${job.survey.progress.complete ? 'Last page reached.' : 'Further batches continue in the background.'} ${job.survey.progress.deferred} entries need follow-up.`)}</p>}
      {job.error && <div className="bot-memory-alert" role="alert">{job.error}</div>}
      <dl className="bot-maintenance-facts">{([[text(zh, job.metrics.incremental ? '新增/变化' : '已检查', job.metrics.incremental ? 'New/changed' : 'Examined'), job.metrics.examined], [text(zh, '选为来源', 'Selected sources'), job.metrics.selected], ...(job.metrics.context ? [[text(zh, '相关旧记忆', 'Related memories'), job.metrics.context] as const] : []), [text(zh, '留待后续', 'Deferred'), job.metrics.deferred], [text(zh, '候选', 'Candidates'), job.metrics.candidates], [text(zh, '已应用', 'Applied'), job.metrics.applied], [text(zh, '已驳回', 'Rejected'), job.metrics.rejected]] as const).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <JobPlan key={job.id} reviewTarget={initialJobId === job.id ? reviewTarget : undefined} job={job} call={call} scope={scope} locale={locale} changed={refresh} regenerate={async () => {
        const brief = job.brief && { topic: job.brief.topic, period: job.brief.period, fromDate: job.brief.fromDate, toDate: job.brief.toDate };
        if (job.mode === 'deepclean') {
          setDraftBrief(brief ?? {}); setMode('deepclean'); setConfirmDeep({ brief }); setPanel('create');
        } else await act('run', job.kind, undefined, job.mode, brief);
      }} />
    </>}</section></div>
    <div className="bot-maintenance-toasts">{notice && <MaintenanceToast key={noticeVersion} message={notice} kind="success" locale={locale} dismiss={dismissNotice} />}{error && <MaintenanceToast message={error} kind="error" locale={locale} dismiss={dismissError} retry={() => { setError(''); refresh(); }} />}</div>
  </section>;
}

function MaintenanceSettings({ api, call, scope, locale, notify }: { api: WorldlineBoxBotApi; call: Call; scope: Scope; locale: Locale; notify(kind: 'success' | 'error', message: string): void }) {
  const zh = locale === 'zh-CN', [value, setValue] = useState<BotMaintenanceSettings>(), [busy, setBusy] = useState(false);
  const alive = useRef(true), locked = useRef(false), revision = useRef(0);
  const retire = useCallback(() => { alive.current = false; ++revision.current; }, []);
  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const next = object(await call({ type: 'memory.maintenance.settings.get', ...scope }));
      if (typeof next.enabled !== 'boolean') throw new Error(text(zh, '未取得梦境设置。', 'Could not load dream settings.'));
      if (alive.current && current === revision.current) setValue(next as unknown as BotMaintenanceSettings);
    } catch (reason) { if (alive.current && current === revision.current) notify('error', errorText(reason, zh)); }
  }, [call, scope, zh, notify]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { alive.current = true; void load(); let timer: number | undefined; const off = api.onEvent?.(event => { if (event.type !== 'changed' || event.conversationId && event.conversationId !== scope.conversationId || timer !== undefined) return; timer = window.setTimeout(() => { timer = undefined; void load(); }, 500); }); return () => { retire(); off?.(); if (timer !== undefined) window.clearTimeout(timer); }; }, [api, scope, load, retire]);
  const update = async (key: 'enabled' | 'autoReview' | 'automaticDreamProposals') => {
    if (!value || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const checked = !value[key];
      const next = object(await call({ type: 'memory.maintenance.settings.update', ...scope, settings: { [key]: checked } }));
      if (next[key] !== checked || typeof next.enabled !== 'boolean') throw new Error(text(zh, '未取得设置回执，请重新读取。', 'Could not confirm the change. Reload settings.'));
      if (alive.current) {
        ++revision.current;
        setValue(next as unknown as BotMaintenanceSettings);
        const message = key === 'enabled' ? text(zh, checked ? '已开启闲时整理与夜间梦境。' : '已关闭闲时整理与夜间梦境。', checked ? 'Idle organization and nightly dreams enabled.' : 'Idle organization and nightly dreams disabled.')
          : key === 'automaticDreamProposals' ? text(zh, checked ? '自动做梦时也可提出日记修改建议。' : '自动做梦时只记录梦境。', checked ? 'Automatic dreams can now suggest changes.' : 'Automatic dreams now record only a narrative.')
          : text(zh, checked ? '整理方案将交由模型逐项审阅。' : '整理方案将交由人工审阅。', checked ? 'Model review enabled for organization plans.' : 'Organization plans now await human review.');
        notify('success', message);
      }
    } catch (reason) { if (alive.current) notify('error', errorText(reason, zh)); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  };
  const clockHour = (hour: number) => String(hour).padStart(2, '0') + ':00';
  const { windowStart, windowEnd, frequencyHours, checkMinutes, probability } = VCP_DREAM_SCHEDULE;
  const quietMinutes = COMPANION_IDLE_MAINTENANCE.quietMs / 60000;
  const night = `${clockHour(windowStart)}–${clockHour(windowEnd)}`, chance = Math.round(probability * 100);
  return <>
    <div className="bot-maintenance-auto-review"><div><strong>{text(zh, '整理方案的模型审阅', 'Model review for organization')}</strong><small>{text(zh, '模型逐项核对日常整理的来源，证据明确时应用修改，有疑问时交由你决定。梦境建议由你审批。', 'The model checks sources before applying ordinary diary changes. You decide uncertain items and dream proposals.')}</small></div><button type="button" role="switch" aria-label={text(zh, '整理方案的模型审阅', 'Model review for organization')} aria-checked={!!value?.autoReview} disabled={busy || !value} onClick={() => void update('autoReview')}><span /></button></div>
    <section className="bot-maintenance-background"><h4>{text(zh, '闲时整理与夜间梦境', 'Idle organization and nightly dreams')}</h4>
      <div className="bot-maintenance-settings-form">
        <label className="is-toggle"><input type="checkbox" aria-label={text(zh, '启用自动记忆整理', 'Enable automatic memory organization')} checked={!!value?.enabled} disabled={busy || !value} onChange={() => void update('enabled')} />{text(zh, '启用自动记忆整理', 'Enable automatic memory organization')}</label>
        <label className="is-toggle"><input type="checkbox" checked={!!value?.automaticDreamProposals} disabled={busy || !value?.enabled} onChange={() => void update('automaticDreamProposals')} />{text(zh, '自动做梦时也提出日记修改建议', 'Allow automatic dreams to suggest diary changes')}</label>
      </div>
      <div className="bot-maintenance-settings-footer">
      <p>{text(zh, '默认只保留梦境叙事，无需审批，也不会写入日记。手动生成梦境仍可收到建议。', 'Automatic dreams save a narrative by default, without approvals or diary writes. Manual dreams can still offer suggestions.')}</p>
      <p>{text(zh, '开启后，对话结束或日程执行满 30 分钟，有实质内容的经历可在空闲时写成日记，消耗模型额度。无需开启桌面陪伴。', 'When enabled, meaningful conversations and schedule results can become diaries during idle time after 30 minutes. This uses model credits even with desktop companionship off.')}</p>
      <p>{text(zh, `只有新增或修改的日记入库后，才会安排自动梦境。这位伙伴在所有聊天中约 ${quietMinutes} 分钟没有收到输入或处理前台请求，就可以开始闲时整理。继续输入会让整理暂停。`, `Only newly indexed or changed diaries can trigger automatic dreams. Work can begin after about ${quietMinutes} minutes without input or foreground work across all chats. Typing again pauses planning.`)}</p>
      <p>{text(zh, `应用运行时，在本地时间 ${night} 每 ${checkMinutes} 分钟检查一次。符合条件时有 ${chance}% 的概率入梦，两次成功入梦至少间隔 ${frequencyHours} 小时。`, `While the app is running, it checks every ${checkMinutes} minutes from ${night} local time. Each eligible check has a ${chance}% chance of starting a dream, with at least ${frequencyHours} hours between successful dreams.`)}</p>
      <p>{text(zh, '关闭应用会保留进度。重新打开后，伙伴会在空闲时接续，多晚积累的新日记合并处理一次。', 'Progress is saved when the app closes. On reopening, the companion resumes when idle and handles entries from missed nights in one run.')}</p>
      <p>{text(zh, '普通整理依照审阅设置执行。梦境、深度清理与事件追踪的修改由你逐项批准。', 'Ordinary organization follows your review setting. You approve each change from dreams, deep cleaning and event tracking.')}</p>
      {value?.enabled && <p>{text(zh, '下次检查', 'Next check')} · {stamp(value.nextEligibleAt, locale)}{value.blockedReason && <><br />{value.blockedReason}</>}</p>}
      </div><button className="bot-maintenance-settings-refresh" type="button" disabled={busy} onClick={() => void load()}>{text(zh, '重新读取设置', 'Reload settings')}</button>
    </section>
  </>;
}

function JobPlan({ job, call, scope, locale, changed, regenerate, reviewTarget }: { reviewTarget?: BotMemoryApproval; job: BotMaintenanceJob; call: Call; scope: Scope; locale: Locale; changed(): void; regenerate(): Promise<void> }) {
  const zh = locale === 'zh-CN', [selection, setTab] = useState<'candidates' | 'diagnostics' | 'report' | undefined>(reviewTarget ? 'candidates' : undefined);
  const narrativeOnly = job.kind === 'dream' && !!job.narrative && !job.metrics.candidates;
  const tab = narrativeOnly && selection !== 'diagnostics' ? 'report' : selection ?? (job.survey || job.narrative && (job.kind === 'dream' || !job.metrics.candidates) ? 'report' : 'candidates');
  const reportTitle = job.kind === 'dream' ? text(zh, '梦境叙事', 'Dream narrative') : text(zh, '本批报告', 'Batch report');
  if (job.phase === 'planner_retired') return <><p role="status">{text(zh, '该版本已停止执行。可用当前日记重新创建任务。过往操作回执可在诊断中查阅。', 'This plan is retired. Create a new task from the current diaries. Past operation receipts are available in diagnostics.')}</p><Diagnostics job={job} call={call} scope={scope} locale={locale} /></>;
  if (job.phase === 'source_withdrawn') return <div className="bot-maintenance-safety" role="status"><strong>{text(zh, '来源资料已撤回', 'Sources withdrawn')}</strong>{text(zh, '旧候选和诊断正文已停止显示。请依据当前可用日记生成新方案。', 'Old candidates and diagnostic text are no longer displayed. Generate a fresh plan from the currently available notes.')}</div>;
  return <div className="bot-maintenance-plan"><nav className="bot-maintenance-detail-tabs" aria-label={text(zh, '任务内容', 'Task contents')}>
    {(job.survey || job.narrative) && <button aria-pressed={tab === 'report'} onClick={() => setTab('report')}>{reportTitle}</button>}
    {job.mode !== 'scan' && !narrativeOnly && <button aria-pressed={tab === 'candidates'} onClick={() => setTab('candidates')}>{text(zh, '候选方案', 'Candidates')}</button>}
    <button aria-pressed={tab === 'diagnostics'} onClick={() => setTab('diagnostics')}>{text(zh, '梦境与诊断', 'Dreams and diagnostics')}</button></nav>
    {narrativeOnly ? <p className="bot-maintenance-guidance">{text(zh, '这场梦只保留在这里，无需审批。没有修改日记，也不会作为用户事实召回。', 'This dream stays here. It needs no approval, changes no diaries and is excluded from factual recall.')}</p> :
    job.survey ? <p className="bot-maintenance-guidance">{job.mode === 'scan' ? text(zh, '只读检查会逐批生成健康报告。', 'This read-only scan produces a health report for each batch.') : text(zh, '建议由你逐项批准。撤回状态标注所引用的证据时，含该标注的日记也会退出召回。', 'You approve each change. Withdrawing evidence used by an annotation also removes the annotated entry from recall.')}</p> :
    <p className="bot-maintenance-guidance"><strong>{job.kind === 'dream' ? text(zh, '梦境不是用户事实。', 'Dreams are not user facts. ') : text(zh, '候选不等于已改写。', 'A candidate is not an applied change. ')}</strong>{job.kind === 'dream' ? text(zh, '逐项核对梦境中引用的日记，只有你批准的修改会写入记忆。', 'Check each proposal against the cited diaries. Only changes you approve enter memory.') : job.metrics.incremental ? text(zh, '仅处理新增或变化的日记，按需联想相关旧记忆；已分析版本和待审来源不会重复排队。', 'Processes new or changed notes with related historical context; analyzed versions and pending reviews are not queued again.') : text(zh, '每批最多检查20篇；请逐项核对来源后批准。', 'Batches contain at most 20 notes; check sources before approving each action.')}</p>}
    {tab === 'report' ? <article className="bot-maintenance-dream-narrative" aria-label={reportTitle}>{job.narrative || text(zh, '报告生成后将在此显示。', 'The report will appear here when ready.')}</article> : tab === 'candidates' && !job.metrics.candidates ? <Empty title={label(phases, job.phase, zh)} hint={activeStatuses.has(job.status) ? text(zh, '任务在后台运行。你可以继续聊天，结果会在这里更新。', 'Work continues in the background. Results appear here when ready.') : text(zh, '没有需要审阅的修改。', 'No changes need your review.')} /> : tab === 'candidates' ? <CandidateList reviewTarget={reviewTarget} job={job} call={call} scope={scope} locale={locale} changed={changed} regenerate={regenerate} /> : <div className="bot-maintenance-diagnostics-scroll"><Diagnostics job={job} call={call} scope={scope} locale={locale} /></div>}
  </div>;
}

function CandidateList({ job, call, scope, locale, changed, regenerate, reviewTarget }: { reviewTarget?: BotMemoryApproval; job: BotMaintenanceJob; call: Call; scope: Scope; locale: Locale; changed(): void; regenerate(): Promise<void> }) {
  // Candidate positions are zero-based. A cursor is the last position on the preceding page.
  const pageSize = 12, position = reviewTarget?.candidatePosition ?? 0;
  const firstPage = Number.isSafeInteger(position) && position >= 0 && position < 100000 ? Math.floor(position / pageSize) : 0;
  const pageCursor = (page:number) => page ? String(page * pageSize - 1) : undefined;
  const [cursor, setCursor] = useState(() => pageCursor(firstPage));
  const [previous, setPrevious] = useState(() => Array.from({length:firstPage}, (_, i) => pageCursor(i)));
  const zh = locale === 'zh-CN', [page, setPage] = useState<BotMaintenanceCandidates>({ items: [] });
  const [selected, setSelected] = useState(reviewTarget?.candidateId ?? ''), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const revision = useRef(0), list = useRef<HTMLDivElement>(null);
  const retire = useCallback(() => { ++revision.current; }, []);
  useEffect(() => { const current = ++revision.current; void call({ type: 'memory.maintenance.candidates', ...scope, jobId: job.id, cursor, limit: pageSize }).then(raw => { const value = object(raw); if (!Array.isArray(value.items)) throw new Error(text(zh, '未取得候选列表。', 'No candidate list was returned.')); if (current === revision.current) setPage({ ...value, items: value.items.slice(0, pageSize) } as unknown as BotMaintenanceCandidates); }).catch(reason => { if (current === revision.current) setError(errorText(reason, zh)); }).finally(() => { if (current === revision.current) setLoading(false); }); return retire; }, [call, scope, job.id, job.updatedAt, cursor, zh, retire]);
  const item = page.items.find(value => value.id === selected), index = page.items.findIndex(value => value.id === selected);
  const closeReader = () => { const id = selected; setSelected(''); window.requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-maintenance-candidate="${CSS.escape(id)}"] button`)?.focus()); };
  return <div ref={list} className="bot-maintenance-review-workbench" data-reading={!!item}><aside className="bot-review-candidate-list" hidden={!!item}><header><strong>{text(zh, '候选方案', 'Candidates')}</strong><span>{page.items.length} {text(zh, '项', 'items')}</span></header>{error && <p className="bot-memory-alert" role="alert">{error}</p>}<div className="bot-maintenance-candidates" aria-busy={loading}>{loading && !page.items.length ? <Empty title={text(zh, '正在读取候选…', 'Loading candidates…')} /> : !page.items.length ? <Empty title={text(zh, '还没有候选方案', 'No candidates yet')} hint={text(zh, '任务完成扫描后，会在这里列出可审阅方案。', 'Reviewable candidates appear here after scanning.')} /> : page.items.map(item => <article className="bot-maintenance-candidate" key={item.id} data-maintenance-candidate={item.id}>
    <button className="bot-maintenance-candidate-open" aria-expanded={selected === item.id} aria-current={selected === item.id ? 'true' : undefined} onClick={() => setSelected(item.id)}><div><strong>{actionName(item.type, zh)}</strong><Status value={job.kind === 'organize' && item.status === 'pending' && item.autoReview ? 'auto_' + item.autoReview.state : item.status} zh={zh} /></div><p>{item.title}</p><footer><span>{item.sourceCount} {text(zh, '篇来源', 'sources')}</span><span>{item.uncertaintyCount} {text(zh, '处不确定', 'uncertainties')}</span></footer></button>
  </article>)}</div><Pagination previous={!!previous.length} next={!!page.nextCursor} page={previous.length + 1} busy={loading} locale={locale} onPrevious={() => { setSelected(''); setLoading(true); setCursor(previous.at(-1)); setPrevious(value => value.slice(0, -1)); }} onNext={() => { setSelected(''); setLoading(true); setPrevious(value => [...value, cursor]); setCursor(page.nextCursor); }} /></aside>
  {item && <BotMaintenanceCandidateReview key={`${item.id}:${item.revision}`} summary={item} call={call} scope={scope} locale={locale} changed={changed} regenerate={regenerate} close={closeReader} position={index + 1} count={page.items.length} hasPrevious={index > 0} hasNext={index < page.items.length - 1} navigate={direction => setSelected(page.items[index + direction]!.id)} />}
  </div>;
}

function Diagnostics({ job, call, scope, locale }: { job: BotMaintenanceJob; call: Call; scope: Scope; locale: Locale }) {
  const zh = locale === 'zh-CN', [page, setPage] = useState<BotMaintenanceDiagnostics>({ items: [] }), [after, setAfter] = useState<number>(), [previous, setPrevious] = useState<Array<number | undefined>>([]), [entry, setEntry] = useState<BotMaintenanceDiagnostics['entry']>(), [entryPrevious, setEntryPrevious] = useState<number[]>([]), [error, setError] = useState(''), revision = useRef(0), entryRevision = useRef(0);
  const retire = useCallback(() => { ++revision.current; }, []), retireEntry = useCallback(() => { ++entryRevision.current; }, []);
  useEffect(() => retireEntry, [retireEntry]);
  useEffect(() => { const current = ++revision.current; void call({ type: 'memory.maintenance.diagnostics', ...scope, jobId: job.id, after, limit: 20 }).then(raw => { const value = object(raw); if (!Array.isArray(value.items)) throw new Error(text(zh, '未取得诊断记录。', 'No diagnostics were returned.')); if (current === revision.current) setPage({ ...value, items: value.items.slice(0, 20) } as unknown as BotMaintenanceDiagnostics); }).catch(reason => { if (current === revision.current) setError(errorText(reason, zh)); }); return retire; }, [call, scope, job.id, job.updatedAt, after, zh, retire]);
  const read = async (id: number, offset = 0) => { const current = ++entryRevision.current; setError(''); try { const value = object(await call({ type: 'memory.maintenance.diagnostics', ...scope, jobId: job.id, entryId: id, offset, limit: 20 })); const full = object(value.entry); if (full.id !== id || typeof full.text !== 'string') throw new Error(text(zh, '未取得这段原文。', 'No original diagnostic text was returned.')); if (current === entryRevision.current) setEntry(full as unknown as NonNullable<BotMaintenanceDiagnostics['entry']>); } catch (reason) { if (current === entryRevision.current) setError(errorText(reason, zh)); } };
  return <><p className="bot-memory-hint">{text(zh, '这里保留梦境叙事、分析与执行诊断。联想是推测，不会因为出现在这里就写成用户事实。', 'Dream narratives, analysis, and execution diagnostics appear here. Associations are conjecture; appearing here does not turn them into user facts.')}</p>{error && <p className="bot-memory-alert" role="alert">{error}</p>}{!page.items.length ? <Empty title={text(zh, '还没有诊断记录', 'No diagnostics yet')} /> : page.items.map(item => <article className="bot-maintenance-diagnostic" key={item.id}><header><span>{label(phases, item.phase, zh)} · {stamp(item.createdAt, locale)}</span><button onClick={() => { setEntryPrevious([]); void read(item.id); }}>{text(zh, '阅读这段', 'Read entry')}</button></header><p>{item.preview}</p></article>)}
    <Pagination previous={!!previous.length} next={page.nextAfter !== undefined} page={previous.length + 1} busy={false} locale={locale} onPrevious={() => { setEntry(undefined); setAfter(previous.at(-1)); setPrevious(value => value.slice(0, -1)); }} onNext={() => { setEntry(undefined); setPrevious(value => [...value, after]); setAfter(page.nextAfter); }} />
    {entry && <article className="bot-maintenance-diagnostic"><header><strong>{text(zh, '原始诊断正文', 'Original diagnostic text')}</strong><span>{entry.offset} / {entry.total}</span></header><pre>{entry.text}</pre><Pagination previous={!!entryPrevious.length} next={entry.nextOffset !== undefined} page={entryPrevious.length + 1} busy={false} locale={locale} onPrevious={() => { const offset = entryPrevious.at(-1)!; setEntryPrevious(value => value.slice(0, -1)); void read(entry.id, offset); }} onNext={() => { setEntryPrevious(value => [...value, entry.offset]); void read(entry.id, entry.nextOffset); }} /></article>}
  </>;
}
