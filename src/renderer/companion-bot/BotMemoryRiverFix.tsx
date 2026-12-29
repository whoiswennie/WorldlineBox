import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { BotMemoryFullNote, BotMemoryWorkspaceRequest } from '../../shared/companion-bot-memory';
import { riverFixInput, riverTag, type RiverFixHit, type RiverFixInput, type RiverFixReport, type RiverFixSuggestion } from '../../shared/companion-river-fix';
import { BotIcon } from './BotIcon';
import { BotMemoryCalibrationGuide } from './BotMemoryCalibrationGuide';
import { calibrationDraft, calibrationName, passagePreview, suggestedCalibration, type CalibrationChoice, type CalibrationSource } from './bot-memory-calibration';
import { BotMemoryGeometry } from './BotMemoryGeometry';
import './bot-memory-riverfix.css';
import './bot-memory-calibration.css';

type Props = {
  conversationId: string; companionId: string; title: string; locale: 'zh-CN' | 'en'; suspended: boolean;
  initialQuery?: string;
  call(request: BotMemoryWorkspaceRequest): Promise<unknown>;
};
type Page = 'guide' | 'editor' | 'geometry' | 'compare';
type Draft = { path: string; text: string; original: string; hash?: string };
type Open = { path: string } | { text: string; query?: string };
type Confirm = Extract<RiverFixInput, { command: 'Apply' | 'Revoke' | 'Delete' | 'Dismiss' | 'Repair' | 'Train' }> | { command: 'Discard'; next: Open };
type Scan = NonNullable<RiverFixReport['scan']>;
type Candidate = { candidate: string; generation: number; expires: number };
type Tested = { path: string; chunkId?: number; source: CalibrationSource; created: boolean };
const digest = /^[0-9a-f]{64}$/u;
const emptyDraft = (): Draft => ({ path: '', text: '', original: '' });
const shortId = (id: string) => id.slice(0, 10);
const number = (n: number) => Number(n.toFixed(6)).toString();
const pathOf = (name: string) => !name.trim() || /\.(md|txt)$/iu.test(name.trim()) ? name.trim() : name.trim() + '.md';
function linkDraft(text: string, query?: string) {
  if (!text || /^Title:/mu.test(text) || !/^Link:/mu.test(text)) return text;
  const title = (query?.trim() || text.split('\n')[0]!.replace(/^Link:/u, '')).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 160);
  return title ? 'Title: ' + title + '\n' + text : text;
}

function statusText(zh: boolean, status: RiverFixReport) {
  if (status.baseMismatch || status.release?.loaded === false) return zh ? '已发布，当前图未加载' : 'Published, inactive on this graph';
  if (status.drift || status.state === 'uncollected') return zh ? '待同步' : 'Sync pending';
  if (status.missing || status.state === 'missing') return zh ? '有标签待补齐' : 'Tags missing';
  if (status.state === 'consistent') return zh ? '已同步' : 'In sync';
  if (status.state === 'pending') return zh ? '待发布' : 'Unpublished changes';
  return status.state || (zh ? '已连接' : 'Connected');
}

function diagnostic(zh: boolean, message: string) {
  if (!zh && message.startsWith('来源标签尚未命中：')) return 'Unmatched source tag · ' + message.slice('来源标签尚未命中：'.length);
  if (!/^RF_[A-Z0-9_]+$/u.test(message)) return message;
  let hint: string;
  if (/^RF_(FILE_CONFLICT|FILE_NOT_FOUND|PATH_COLLISION)$/u.test(message)) {
    hint = zh ? '文件已变化。请保留编辑内容并重新打开文件。' : 'File changed. Copy any edits and reopen the file.';
  } else if (/^RF_(INVALID_LINE|NO_LINKS|NO_TITLE|CONFLICT|EDGE_LIMIT)$/u.test(message)) {
    hint = zh ? '请检查标题、箭头和权重。同一方向的关系不能有不同权重。' : 'Check the title, arrows and weights. Duplicate links must have equal weights.';
  } else if (/^RF_(REFRESH_REQUIRED|REFRESH_STALE|PROBE_STALE|VALIDATION_REQUIRED|POOL_MISMATCH)$/u.test(message)) {
    hint = zh ? '校验已失效。请刷新候选并重新运行 A/B 验证。' : 'Validation expired. Refresh the candidate and rerun A/B validation.';
  } else if (message === 'RF_NO_WARPED_POOL') {
    hint = zh ? '可比较的记忆不足，请等待新日记训练完成或换个问题。' : 'Insufficient comparable memories. Wait for training or try another question.';
  } else if (message === 'RF_NEED_COOCCURRENCE') {
    hint = zh ? '等待更多标签在同一篇日记中出现。重复训练无法补充关联。' : 'Wait for tags to occur together in a journal entry before retraining.';
  } else if (message === 'RF_CONTROL_REQUIRED' || message === 'RF_ORIGINAL_REQUIRED') {
    hint = zh ? '请在新图上用原问题和一条无关对照重新验证。' : 'Test the original question and an unrelated control on the new graph.';
  } else if (message === 'RF_PREVIEW_STALE' || message === 'RF_SOURCE_CHANGED') {
    hint = zh ? '来源或预览已变化。请重新检查后再确认。' : 'The sources or preview changed. Check again before confirming.';
  } else if (message === 'RF_INDEX_UNSETTLED') {
    hint = zh ? '索引还在更新。请稍后重新检查状态，不要重复提交修复。' : 'Index still updating. Recheck status before attempting another repair.';
  } else if (message === 'RF_SCOPE_REQUIRED') {
    hint = zh ? '无法确认全部索引都属于当前伙伴和会话，操作已停止。' : 'The full index could not be verified for this companion and chat. Operation stopped.';
  } else if (message === 'RF_INVALID_PATH') {
    hint = zh ? '请使用有效的 .md 或 .txt 文件名。' : 'Enter a valid .md or .txt filename.';
  } else {
    hint = zh ? '暂时无法完成校准。请重新读取状态后重试。' : 'Calibration unavailable. Reload status and try again.';
  }
  return hint + ' (' + message + ')';
}

function trainingLabel(phase: string, zh: boolean) {
  const names: Record<string, [string, string]> = {
    idle: ['本进程当前无训练', 'No training in this process'], queued: ['排队中', 'Queued'], running: ['训练中', 'Training'], unknown: ['训练状态未知', 'Training status unknown'],
    completed: ['训练完成', 'Training complete'], failed: ['训练失败', 'Training failed'], 'retry-wait': ['等待重试', 'Waiting to retry'],
    geometry: ['计算几何结构', 'Computing geometry'], artifact: ['生成训练资产', 'Building artifacts'], publishing: ['发布中', 'Publishing'],
    'warped-tags': ['标签向量变换', 'Transforming tag vectors'], 'warped-chunks': ['片段向量变换', 'Transforming passage vectors'],
  };
  return names[phase]?.[zh ? 0 : 1] ?? phase;
}

function TrainingDetails({ status, zh }: { status: RiverFixReport; zh: boolean }) {
  const { training, diff, activeCandidate, release } = status;
  if (!training && !diff && !activeCandidate) return null;
  const compatible = training?.compatible;
  const end = training?.finishedAt && new Date(training.finishedAt);
  return <details className="bot-rf-training">
    <summary>{zh ? '本代资产' : 'Generation assets'}
      {training && <span className={training.status === 'failed' ? 'is-down' : ''}> · {trainingLabel(training.status, zh)}</span>}
      {training?.scheduled && <span> · {zh ? '已安排自动重训' : 'Automatic rebuild scheduled'}</span>}
      {compatible !== undefined && <span className={compatible ? 'is-up' : 'is-down'}> · V9/V10 {compatible ?
        (zh ? '匹配' : 'compatible') : (zh ? '不匹配' : 'incompatible')}</span>}
      {training?.nodes === 0 && <span> · {zh ? '空图，0 个节点' : 'Empty graph, 0 nodes'}</span>}
    </summary>
    <dl>
      {training?.phase && training.phase !== training.status && <div><dt>{zh ? '当前阶段' : 'Phase'}</dt><dd>{trainingLabel(training.phase, zh)}</dd></div>}
      {training?.attempts !== undefined && <div><dt>{zh ? '尝试次数' : 'Attempts'}</dt><dd>{training.attempts}</dd></div>}
      {training?.failedPhase && <div><dt>{zh ? '失败阶段' : 'Failed phase'}</dt><dd className="is-down">{trainingLabel(training.failedPhase, zh)}</dd></div>}
      {end && Number.isFinite(end.getTime()) && <div><dt>{zh ? '结束时间' : 'Finished'}</dt><dd><time dateTime={training?.finishedAt}>{end.toLocaleString(zh ? 'zh-CN' : 'en')}</time></dd></div>}
      {training?.nodes !== undefined && <div><dt>{zh ? '图节点' : 'Graph nodes'}</dt><dd>{training.nodes}</dd></div>}
      {training?.edges !== undefined && <div><dt>{zh ? '图边' : 'Graph edges'}</dt><dd>{training.edges}</dd></div>}
      {training?.graph && <div><dt>{zh ? '图签名' : 'Graph signature'}</dt><dd><code>{training.graph}</code></dd></div>}
      {activeCandidate && <div><dt>{zh ? '已发布补丁' : 'Published patch'}</dt><dd><code title={activeCandidate}>{shortId(activeCandidate)}</code></dd></div>}
      {release?.graph && <div><dt>{zh ? '发布时的图' : 'Published graph'}</dt><dd><code>{release.graph}</code></dd></div>}
      {release?.validatedAt && <div><dt>{zh ? '上次验证通过' : 'Last validated'}</dt><dd><time dateTime={release.validatedAt}>{new Date(release.validatedAt).toLocaleString(zh ? 'zh-CN' : 'en')}</time></dd></div>}
    </dl>
    {training?.lastFailure && <p className={training.lastFailure.recovered ? '' : 'is-down'}>
      {zh ? '最近一次训练失败' : 'Last training failure'} · {trainingLabel(training.lastFailure.failedPhase, zh)} ·{' '}
      <time dateTime={training.lastFailure.finishedAt}>{new Date(training.lastFailure.finishedAt).toLocaleString(zh ? 'zh-CN' : 'en')}</time>
      {training.lastFailure.reason === 'insufficient-joint-coverage' && (zh ? ' · 可联合检索的标签不足' : ' · Insufficient tag coverage')}
      {training.lastFailure.recovered && (zh ? ' · 后续训练已成功' : ' · Training later succeeded')}
    </p>}
    {training?.historyUnavailable && <p className="is-down">{zh ? '无法读写训练记录' : 'Training history unavailable'}</p>}
    {diff && <p>{status.missing || status.drift ? (zh ? '待同步并补齐向量后再核对差异。' : 'Sync and fill missing vectors before comparing changes.') :
      (zh ? '相对已发布版本，新增 ' + diff.added + ' 条关系，移除 ' + diff.removed + ' 条，变更 ' + diff.changed + ' 条，向量差异 ' + diff.vectors + ' 个。' :
        'Compared to the published version · ' + diff.added + ' links added · ' + diff.removed + ' removed · ' + diff.changed + ' changed · ' + diff.vectors + ' vector differences')}</p>}
  </details>;
}

function IndexReadiness({ status, zh }: { status: RiverFixReport; zh: boolean }) {
  const { index, training } = status;
  if (!index) return null;
  const failed = training?.lastFailure?.recovered ? undefined : training?.lastFailure;
  const waiting = index.waitingForTags || failed?.reason === 'insufficient-joint-coverage';
  return <section className="bot-rf-readiness" aria-label={zh ? '日记检索状态' : 'Journal search status'}>
    <div className="bot-rf-actions">
      <span>{zh ? '原文已保存 ' + index.saved + ' 篇' : index.saved + ' entries saved'}</span>
      <span>{zh ? '已索引 ' + index.chunks + ' 个片段' : index.chunks + ' passages indexed'}</span>
      <span>{zh ? '向量可用 ' : 'Vectors available '}{index.vectorChunks}/{index.chunks}</span>
      <strong className={training?.graphReady ? 'is-up' : 'is-down'}>{training?.graphReady ?
        (zh ? '关系图已就绪' : 'Graph ready') : (zh ? '关系图未就绪' : 'Graph pending')}</strong>
    </div>
    {index.indexed < index.saved && <p>{zh ? '尚有 ' + (index.saved - index.indexed) + ' 篇未完成索引。' :
      (index.saved - index.indexed) + ' entries are not fully indexed.'}</p>}
    {failed && <p className="is-down">{zh ? '上次训练失败' : 'Last training failed'} · {trainingLabel(failed.failedPhase, zh)}</p>}
    {training?.scheduled && <p>{zh ? '已安排自动重训。完成后将重新检查图和补丁状态。' :
      'An automatic rebuild is scheduled. The graph and patch status will refresh when it finishes.'}</p>}
    {!training?.graphReady && index.vectorReady && <p>{waiting ?
      (zh ? '可先使用向量检索。等待更多标签在同一篇日记中出现，无需反复训练。' :
        'Vector search is available. Wait for tags to occur together in entries before retraining.') :
      (zh ? '已索引片段可用向量检索。请在「标签与诊断」中查看训练状态。' :
        'Indexed passages can use vector search. Check training under Tags & diagnostics.')}</p>}
  </section>;
}

function TagPreview({ scan, zh, expired }: { scan: Scan; zh: boolean; expired: boolean }) {
  const counts = [
    [zh ? '已检查文件' : 'Files scanned', scan.scanned + ' / ' + scan.total], [zh ? '受影响文件' : 'Affected files', scan.affected],
    [zh ? '缺失文件' : 'Missing files', scan.missing], [zh ? '忽略文件' : 'Ignored files', scan.ignored],
    [zh ? '新增关联' : 'Links to add', scan.added], [zh ? '移除关联' : 'Links to remove', scan.removed],
    [zh ? '位置调整' : 'Position updates', scan.positions], [zh ? '孤立标签' : 'Orphan tags', scan.orphans],
    [zh ? '新增向量' : 'Vectors to add', scan.vectorsAdded], [zh ? '移除向量' : 'Vectors to remove', scan.vectorsRemoved],
  ] as const;
  return <div className="bot-rf-preview">
    <dl>{counts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <p role="status">{expired ? (zh ? '修复预览已过期，请重新检查。' : 'Preview expired. Check tags again.') :
      scan.token && scan.expires ? (zh ? '修复预览有效至 ' : 'Repair preview valid until ') + new Date(scan.expires).toLocaleTimeString(zh ? 'zh-CN' : 'en') :
        (zh ? '本次检查没有可执行的修复方案。' : 'No repair is available for this check.')}</p>
  </div>;
}

function LinkBuilder({ zh, tags, disabled, onAdd }: { zh: boolean; tags: string[]; disabled: boolean; onAdd(line: string, title: string): void }) {
  const list = useId();
  const [source, setSource] = useState(''), [target, setTarget] = useState(''), [weight, setWeight] = useState('1');
  const [arrow, setArrow] = useState('→');
  const from = source.trim(), to = target.trim(), w = Number(weight);
  const validTag = (tag: string) => tag && !/[[\]→↔≡←<>\uFEFF\u200B\p{Cc}]/u.test(tag);
  const valid = validTag(from) && validTag(to) && from !== to && weight.trim() && w >= -1 && w <= 2;
  return <div className="bot-rf-builder">
    <datalist id={list}>{tags.map(tag => <option key={tag} value={tag} />)}</datalist>
    <label>{zh ? '起点标签' : 'Source tag'}<input list={list} disabled={disabled} value={source} maxLength={128} onChange={e => setSource(e.target.value)} /></label>
    <select aria-label={zh ? '关联方向' : 'Direction'} disabled={disabled} value={arrow} onChange={e => setArrow(e.target.value)}>
      <option value="→">→</option><option value="↔">↔</option>
    </select>
    <label>{zh ? '终点标签' : 'Target tag'}<input list={list} disabled={disabled} value={target} maxLength={128} onChange={e => setTarget(e.target.value)} /></label>
    <label>{zh ? '权重' : 'Weight'}<input type="number" min={-1} max={2} step="any" disabled={disabled} value={weight} onChange={e => setWeight(e.target.value)} /></label>
    <button type="button" disabled={disabled || !valid} onClick={() => {
      const title = from + ' ' + arrow + ' ' + to;
      onAdd('Link: ' + title + ' [' + w + ']', title);
      setSource(''); setTarget('');
    }}><BotIcon name="plus" />{zh ? '添加关系' : 'Add link'}</button>
  </div>;
}

// Explicit editor convenience only. Upstream parses a single direction per
// line and treats the union symbol as literal tag text. Never rewrite on save.
function splitDeclaration(line: string) {
  const found = /^link:\s*([^\x5b\x5d]+?)\s*(\[[^\x5b\x5d]+\])?$/iu.exec(line.trim());
  if (!found || !line.includes('∪') && !(line.includes('→') && line.includes('↔'))) return line;
  const parts = found[1]!.split(/([→↔])/u).map(s => s.trim());
  const origins = parts[0]!.split('∪').map(s => s.trim());
  const weight = found[2] ? ' ' + found[2] : '';
  if (parts.length < 3 || parts.length > 31 || origins.length > 16 ||
    ![...origins, ...parts.filter((_, i) => i && i % 2 === 0)].every(s => riverTag.safeParse(s).success)) return line;
  const rows = origins.map(name => 'Link: ' + name + ' ' + parts[1] + ' ' + parts[2] + weight);
  for (let i = 2; i < parts.length - 1; i += 2) rows.push('Link: ' + parts.slice(i, i + 3).join(' ') + weight);
  return rows.join('\n');
}

function Editor({ draft, zh, tags, busy, dirty, save, change, remove, duplicate }: {
  draft: Draft; zh: boolean; tags: string[]; busy: boolean; dirty: boolean; duplicate: boolean;
  save(input: RiverFixInput): void; change(draft: Draft): void; remove(): void;
}) {
  const path = pathOf(draft.path), text = draft.text.trim();
  const expanded = text.split('\n').map(splitDeclaration).join('\n');
  const validPath = riverFixInput.safeParse({ command: 'Read', path }).success;
  const input = riverFixInput.safeParse(draft.hash ? { command: 'Edit', expectedHash: draft.hash, path, text } : { command: 'Write', path, text });
  const hasTitle = /^Title:[ \t]*\S/mu.test(text), hasLink = /^Link:[ \t]*\S/mu.test(text);
  return <div className="bot-rf-page">
    <div><h3>{draft.hash ? (zh ? '编辑关系文件' : 'Edit link file') : (zh ? '新建关系文件' : 'New link file')}</h3>
      <p>{zh ? '用标签连接相关记忆。保存只更新草稿，验证并发布后才会影响召回。' : 'Connect related memories with tags. Saved files affect recall only after validation and publication.'}</p></div>
    <label>{zh ? '文件名' : 'Filename'}<input value={draft.path} readOnly={!!draft.hash} disabled={busy} maxLength={180}
      placeholder={zh ? '默认使用 .md，也支持 .txt' : 'Defaults to .md, also accepts .txt'} onChange={e => change({ ...draft, path: e.target.value })} /></label>
    {draft.path && (!validPath || duplicate) && <p role="alert">{duplicate ? (zh ? '已存在同名文件，请打开它编辑。' : 'File already exists. Open it to edit.') :
      (zh ? '请输入有效的文件名，不含目录。' : 'Enter a valid filename without directories.')}</p>}
    <div><LinkBuilder key={draft.hash ?? 'new'} zh={zh} tags={tags} disabled={busy} onAdd={(line, title) => {
      const header = hasTitle ? '' : 'Title: ' + (path.replace(/\.(md|txt)$/iu, '') || title) + '\n';
      change({ ...draft, path: draft.path || calibrationName(title), text: header + (text ? text + '\n' : '') + line });
    }} />
      <p>{zh ? '权重范围 −1 到 2。→ 表示单向，↔ 表示双向。' : 'Weights range from −1 to 2. Choose → for one direction or ↔ for both.'}</p></div>
    <label>{zh ? '关系声明' : 'Link declarations'}<textarea spellCheck={false} disabled={busy} value={draft.text} rows={7} maxLength={32768}
      placeholder={zh ? '添加关系后会自动生成声明，也可以在这里直接编辑。' : 'Add a link to generate the declarations or edit them here.'}
      onChange={e => change({ ...draft, text: e.target.value })} /></label>
    <p>{zh ? '每个文件要有一行 Title: 标题和至少一行 Link: 起点 → 终点 [权重]。可用 Reason: 记录理由。' :
      'Include one Title: line and at least one Link: source → target [weight] line. Add a Reason: line for context.'}</p>
    {expanded !== text && <div>
      <p>{zh ? '原版按字面读取 ∪，每行只支持一种箭头。如果 ∪ 表示多个起点，可先拆成独立声明，检查后保存。' :
        'The engine reads ∪ literally and requires one arrow type per line. If ∪ means separate sources, split the links and review them before saving.'}</p>
      <button type="button" disabled={busy || expanded.length > 32768} onClick={() => change({ ...draft, text: expanded })}>
        {zh ? '拆分为多条关系' : 'Split into separate links'}</button>
    </div>}
    <div className="bot-rf-actions">
      <button type="button" className="is-primary" disabled={busy || !dirty || !input.success || !hasTitle || !hasLink || duplicate}
        onClick={() => input.success && save(input.data)}>{zh ? '保存关系文件' : 'Save link file'}</button>
      {dirty && <button type="button" disabled={busy} onClick={() => change(draft.hash ? { ...draft, text: draft.original } : emptyDraft())}>{zh ? '还原编辑' : 'Reset edits'}</button>}
      {draft.hash && <button type="button" className="bot-rf-danger" disabled={busy || dirty} onClick={remove}>{zh ? '删除文件' : 'Delete file'}</button>}
    </div>
  </div>;
}

function Suggestion({ item, zh, disabled, open, dismiss, preview }: {
  item: RiverFixSuggestion; zh: boolean; disabled: boolean; open(): void; dismiss(): void;
  preview?: (choice: CalibrationChoice) => void;
}) {
  const choice = suggestedCalibration(item);
  return <details className="bot-rf-suggestion">
    <summary>{item.reason || item.query || item.text.split('\n')[0]}</summary>
    {item.createdAt && <time>{item.createdAt}</time>}
    {item.query && <p>{item.query}</p>}
    {item.source && <div><p>{zh ? '来源日记' : 'Source entry'} · {item.source.date} · {zh ? '距离' : 'Distance'} {item.source.distance.toFixed(4)}</p>
      <p>{passagePreview(item.source.excerpt)}</p></div>}
    {choice && <p><b>{choice.from} → {choice.to}</b></p>}
    <details><summary>{zh ? '查看关系声明' : 'Link declarations'}</summary><pre>{item.text}</pre></details>
    <div className="bot-rf-actions">
      {choice && preview && <button type="button" className="is-primary" disabled={disabled} onClick={() => preview(choice)}>
        {zh ? '保存建议并验证' : 'Save and test suggestion'}</button>}
      <button type="button" disabled={disabled || !item.text} onClick={open}>{zh ? '转为草稿' : 'Use as draft'}</button>
      <button type="button" disabled={disabled} onClick={dismiss}>{zh ? '忽略建议' : 'Dismiss'}</button>
    </div>
  </details>;
}

// Use a common signed scale for each metric. Missing native readings stay absent.
function Metric({ label, a, b, min = 0, max = 1 }: { label: string; a: number; b: number; min?: number; max?: number }) {
  const position = (value: number) => (value - min) / (max - min || 1) * 100;
  const delta = b - a;
  return <div className="bot-rf-metric">
    <div><span>{label}</span><small>Δ {delta > 0 ? '+' : ''}{number(delta)}</small></div>
    {[a, b].map((value, index) => <div key={index}>
      <span>{index ? 'B' : 'A'}</span>
      <span className="bot-rf-track" aria-hidden="true"><i style={{
        left: position(Math.min(0, value)) + '%', width: Math.abs(position(value) - position(0)) + '%',
      }} /><b style={{ left: position(0) + '%' }} /></span>
      <output title={String(value)}>{number(value)}</output>
    </div>)}
  </div>;
}

function Comparison({ report, zh }: { report: RiverFixReport; zh: boolean }) {
  const hits = [...(report.hits ?? [])].sort((a, b) => a.rank - b.rank);
  const [changedOnly, setChangedOnly] = useState(false);
  const scores = hits.flatMap(row => [row.oldScore, row.score]);
  const min = Math.min(0, ...scores), max = Math.max(0, ...scores);
  const maxWitnesses = Math.max(1, ...hits.flatMap(row => [row.oldWitnesses ?? 0, row.witnesses ?? 0]));
  const changed = hits.filter(row => row.oldRank !== row.rank);
  return <div className="bot-rf-page">
    <div className="bot-rf-actions">
      <h3>{zh ? '验证结果' : 'Validation results'}</h3>
      {['Probe', 'Search'].map(check => <span className="bot-rf-badge" key={check}>
        {report.checked?.includes(check) && <BotIcon name="check" />}{check}
      </span>)}
      <span>{report.total !== undefined && (zh ? '共 ' + report.total + ' 条，' : report.total + ' total, ')}
        {zh ? '展示 ' + hits.length + ' 条，' + changed.length + ' 条排名变化' : hits.length + ' shown, ' + changed.length + (changed.length === 1 ? ' rank change' : ' rank changes')}</span>
    </div>
    <p>{zh ? 'A 为原始结果，B 为候选补丁。下方按 B 的排名排列，同一指标共用刻度。属门反映上位概念的匹配程度，见证数表示参与匹配的关联证据数量。' :
      'A is the baseline. B uses the candidate patch. Rows follow B’s ranking. Each metric uses one scale. The genus gate measures category fit. Witnesses count supporting links.'}</p>
    {!!hits.length && <label className="bot-rf-toggle"><input type="checkbox" checked={changedOnly} onChange={e => setChangedOnly(e.target.checked)} />{zh ? '只看排名变化' : 'Show rank changes only'}</label>}
    {!(changedOnly ? changed : hits).length && <p>{changedOnly ? (zh ? '展示的记忆排名没有变化。' : 'No rank changes among these memories.') :
      (zh ? '没有可比较的记忆，换个问题再试。' : 'No comparable memories. Try another question.')}</p>}
    {(changedOnly ? changed : hits).map(row => {
      const delta = row.oldRank - row.rank;
      return <article className="bot-rf-hit" key={row.chunkId}>
        <div className="bot-rf-actions">
          <strong>A #{row.oldRank} → B #{row.rank}</strong>
          <span className={delta > 0 ? 'is-up' : delta < 0 ? 'is-down' : ''}>
            {delta ? (delta > 0 ? '↑ ' : '↓ ') + Math.abs(delta) : (zh ? '排名不变' : 'Unchanged')}
          </span>
          <span>{zh ? '片段' : 'Chunk'} #{row.chunkId}</span>
          {row.diaryDate && <time>{row.diaryDate}</time>}
        </div>
        {row.text && <p>{row.text}</p>}
        <div className="bot-rf-chart">
          <Metric label={zh ? '召回分数' : 'Recall score'} a={row.oldScore} b={row.score} min={min} max={max} />
          {row.oldGenusGate !== undefined && row.genusGate !== undefined &&
            <Metric label={zh ? '属门' : 'Genus gate'} a={row.oldGenusGate} b={row.genusGate} />}
          {row.oldWitnesses !== undefined && row.witnesses !== undefined &&
            <Metric label={zh ? '见证数' : 'Witnesses'} a={row.oldWitnesses} b={row.witnesses} max={maxWitnesses} />}
        </div>
      </article>;
    })}
  </div>;
}

function CalibrationResult({ report, query, target, zh }: { report: RiverFixReport; query: string; target?: RiverFixHit; zh: boolean }) {
  const hits = report.hits ?? [];
  const movement = target && target.oldRank - target.rank;
  const summary = target ? (movement === 0 ? (zh ? '选中的记忆排名不变' : 'The selected memory kept its rank') :
    zh ? '选中的记忆从第 ' + target.oldRank + ' 位变为第 ' + target.rank + ' 位' :
      'The selected memory moved from #' + target.oldRank + ' to #' + target.rank) :
    (zh ? '返回的结果里未能确认选中的记忆' : 'Could not identify the selected memory among these results');
  return <section className="bot-cal-result">
    <small>{zh ? '验证问题' : 'Test question'} · {query}</small>
    <h3>{summary}</h3>
    <p>{movement !== undefined && movement > 0 ?
      (zh ? '这次排名提高了。请再核对其他结果是否仍然相关。' : 'It ranked higher for this question. Check that the other results are still relevant.') :
      (zh ? '这次对比没有显示排名改善，建议换个问法再试，或暂不发布。' :
        'This test did not show an improvement. Try a different question or leave the draft unpublished.')}</p>
    <div className="bot-cal-table">
      <div><span>{zh ? '验证返回的记忆' : 'Retrieved memories'} · {hits.length}</span><span>{zh ? '原排名' : 'Before'}</span><span>{zh ? '试算排名' : 'After'}</span></div>
      {hits.map(row => <div key={row.chunkId} data-selected={target === row}>
        <span title={row.text}>{target === row && <b>{zh ? '已选' : 'Selected'} · </b>}{row.text ? passagePreview(row.text) : (zh ? '片段 ' : 'Passage ') + row.chunkId}</span>
        <span>#{row.oldRank}</span>
        <span className={row.rank < row.oldRank ? 'is-up' : row.rank > row.oldRank ? 'is-down' : ''}>
          {row.rank === row.oldRank ? '' : row.rank < row.oldRank ? '↑ ' : '↓ '}#{row.rank}</span>
      </div>)}
    </div>
  </section>;
}

function validHit(row: RiverFixHit) {
  return [row.rank, row.oldRank].every(n => Number.isSafeInteger(n) && n > 0) && Number.isSafeInteger(row.chunkId) &&
    [row.score, row.oldScore].every(Number.isFinite) &&
    [row.genusGate, row.oldGenusGate, row.witnesses, row.oldWitnesses].every(n => n === undefined || Number.isFinite(n));
}

function confirmation(action: Confirm, zh: boolean): [string, string] {
  switch (action.command) {
    case 'Repair': return [zh ? '确认修复' : 'Confirm repair',
      zh ? '按预览更新当前会话的标签和向量。移除孤立标签或向量后会重训关系图，不发布草稿。候选补丁需要重新验证。' :
        'Apply the previewed changes? Removing orphan tags or vectors retrains the graph. Drafts stay unpublished. Candidates will need revalidation.'];
    case 'Train': return [zh ? '确认训练' : 'Confirm training',
      zh ? '基于当前会话第 ' + action.generation + ' 代启动本地训练。训练会消耗计算资源，关系草稿保持未发布。' :
        'Start local training for generation ' + action.generation + ' in this chat? Training uses compute resources. Link drafts stay unpublished.'];
    case 'Apply': return [zh ? '确认发布' : 'Confirm publication',
      zh ? '将候选 ' + shortId(action.candidate) + ' 发布到当前会话。召回排序可能改变。验证原题将保存在本机，供重训后复查，撤销补丁或撤回记忆时清除。' :
        'Publish candidate ' + shortId(action.candidate) + ' to this chat? Rankings may change. The test question is stored locally for future checks and cleared on revocation or memory withdrawal.'];
    case 'Revoke': return [zh ? '确认撤销' : 'Confirm revocation',
      zh ? '撤销当前会话第 ' + action.generation + ' 代的已发布补丁。保留关系文件。' :
        'Revoke the published patch for generation ' + action.generation + ' in this chat? Link files will be retained.'];
    case 'Delete': return [zh ? '确认删除' : 'Confirm deletion',
      zh ? '删除关系文件「' + action.path + '」？此操作无法撤销。' : 'Permanently delete “' + action.path + '”?'];
    case 'Dismiss': return [zh ? '确认忽略' : 'Confirm dismissal', zh ? '从此会话的建议中移除这一条？' : 'Remove this suggestion from this chat?'];
    case 'Discard': return [zh ? '放弃编辑' : 'Discard edits', zh ? '继续将丢失尚未保存的编辑。' : 'Continuing will discard unsaved edits.'];
  }
}

export function BotMemoryRiverFix({ call, conversationId, companionId, title, locale, suspended, initialQuery }: Props) {
  const zh = locale === 'zh-CN';
  const [page, setPage] = useState<Page>('guide');
  const [status, setStatus] = useState<RiverFixReport>(), [refresh, setRefresh] = useState<RiverFixReport>();
  const [draft, setDraft] = useState<Draft>(emptyDraft), [filter, setFilter] = useState('');
  const [candidate, setCandidate] = useState<Candidate>(), [expired, setExpired] = useState(false);
  const [comparison, setComparison] = useState<RiverFixReport>(), [query, setQuery] = useState(initialQuery?.slice(0, 1000) ?? '');
  const [controlQuery, setControlQuery] = useState('');
  const [tested, setTested] = useState<Tested>();
  const [retest, setRetest] = useState<string>();
  const [guideVersion, setGuideVersion] = useState(0);
  const [scan, setScan] = useState<Scan>(), [scanExpired, setScanExpired] = useState(false);
  const [pending, setPending] = useState<Confirm>();
  const [message, setMessage] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(true);
  const epoch = useRef(0), locked = useRef(false), scroller = useRef<HTMLDivElement>(null);
  const validationActions = useRef<HTMLDivElement>(null);
  const invalid = zh ? '无法核实校准结果，请重新读取状态。' : 'Could not verify the calibration response. Reload status.';
  const run = useCallback(async (input: RiverFixInput) => {
    const stamp = epoch.current;
    if (suspended) throw new Error(invalid);
    const result = await call({ type: 'memory.riverFix', conversationId, companionId, input }) as RiverFixReport | undefined;
    if (stamp !== epoch.current || result?.command !== input.command) throw new Error(invalid);
    return result;
  }, [call, conversationId, companionId, invalid, suspended]);

  // A ticket belongs to a single run, index generation and saved file set. Never reuse it on reopen.
  function resetValidation() {
    setCandidate(undefined); setRefresh(undefined); setExpired(false); setComparison(undefined); setPending(undefined);
    setTested(undefined); setRetest(undefined);
    setScan(undefined); setScanExpired(false);
  }
  useEffect(() => {
    if (suspended) return;
    const stamp = ++epoch.current;
    locked.current = true;
    void Promise.resolve().then(async () => {
      if (stamp !== epoch.current) return;
      setBusy(true); setStatus(undefined); setMessage(''); setError(''); resetValidation();
      try {
        const fresh = await run({ command: 'Status' });
        if (stamp === epoch.current) setStatus(fresh);
      } catch (reason) {
        if (stamp === epoch.current) setError(reason instanceof Error ? reason.message : invalid);
      } finally {
        if (stamp === epoch.current) { locked.current = false; setBusy(false); }
      }
    });
    return () => { epoch.current = stamp + 1; };
  }, [run, suspended, invalid]);

  // Threshold training can replace the graph without a new publication.
  // Keep the editor draft, but invalidate the checked candidate and any open
  // confirmation when the graph or published generation changes underneath it.
  useEffect(() => {
    if (!status || suspended || busy) return;
    const training = status.training;
    const rebuilding = training?.scheduled || training?.status === 'queued' || training?.status === 'running';
    if (!rebuilding && !status.activeCandidate && !candidate) return;
    let disposed = false;
    const timer = setTimeout(async () => {
      if (locked.current) return;
      try {
        const fresh = await run({ command: 'Status' });
        if (disposed || locked.current) return;
        if (status.training?.graph !== fresh.training?.graph || status.generation !== fresh.generation ||
            status.baseMismatch !== fresh.baseMismatch || status.release?.query !== fresh.release?.query) {
          resetValidation(); setMessage(''); setControlQuery('');
          if (status.release?.query && !fresh.release?.query) setQuery('');
        }
        setStatus(fresh);
      } catch {
        if (!disposed && !locked.current) {
          resetValidation(); setStatus(undefined); setError(invalid);
        }
      }
    }, rebuilding ? 3500 : 20000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [status, suspended, busy, candidate, run, invalid]);

  useEffect(() => {
    if (!candidate || suspended) return;
    const timer = setTimeout(() => {
      setExpired(true);
      setPending(previous => previous?.command === 'Apply' ? undefined : previous);
    }, Math.max(0, candidate.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [candidate, suspended]);

  useEffect(() => {
    if (!scan?.token || !scan.expires || suspended) return;
    const timer = setTimeout(() => {
      setScanExpired(true);
      setPending(previous => previous?.command === 'Repair' ? undefined : previous);
    }, Math.max(0, scan.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [scan, suspended]);

  useEffect(() => {
    const pane = scroller.current, actions = validationActions.current;
    if (!comparison || !pane || !actions || tested) return;
    // Bring the first measured row into view without losing the controls or scrolling the whole dialog.
    pane.scrollTop += actions.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
  }, [comparison, tested]);

  // Keep an unfinished draft while visiting other tools. The workspace key resets it when the chat or owner changes.
  if (suspended) return null;
  const files = status?.files ?? [], suggestions = status?.suggestions ?? [], tags = status?.tags ?? [];
  const guide = page === 'guide', simplified = guide || (page === 'compare' && !!tested);
  const showLibrary = !simplified || !!files.length || !!suggestions.length;
  const filtered = files.filter(item => item.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const duplicate = !draft.hash && files.some(item => item.path.toLowerCase() === pathOf(draft.path).toLowerCase());
  const dirty = draft.text !== draft.original || (!draft.hash && !!draft.path);
  const unavailable = busy || !status || suspended;
  const disabled = unavailable || !!pending;
  const revalidate = status?.baseMismatch === true || refresh?.baseMismatch === true;
  const original = revalidate ? status?.release?.query : undefined;
  const question = original ?? query;
  const canCompare = !!candidate && !expired && !dirty && candidate.generation === status?.generation;
  const target = tested && comparison?.hits?.find(row => (tested.chunkId === undefined || row.chunkId === tested.chunkId) &&
    row.noteId === tested.source.id && row.checksum === tested.source.checksum);
  const improved = target && target.rank < target.oldRank;
  const canPublish = canCompare && retest === undefined && comparison?.canApply === true && !!comparison.hits?.length &&
    (!revalidate || !!comparison.control?.hits.length) &&
    comparison.checked?.includes('Probe') && comparison.checked.includes('Search') &&
    comparison.candidate === candidate.candidate && comparison.generation === candidate.generation;
  const active = status?.activeCandidate, generation = status?.generation;
  const training = status?.training?.status === 'queued' || status?.training?.status === 'running';
  const canTrain = !active && !training && !status?.index?.waitingForTags && generation !== undefined &&
    riverFixInput.safeParse({ command: 'Train', generation, confirm: true }).success;
  const repairNeedsRevoke = active && scan && (scan.orphans > 0 || scan.vectorsRemoved > 0);
  const canRepair = !repairNeedsRevoke && !!scan?.token && digest.test(scan.token) && !!scan.expires && !scanExpired;
  const revoke: Confirm | undefined = active && digest.test(active) && generation !== undefined && Number.isInteger(generation) ?
    { command: 'Revoke', candidate: active, generation, confirm: true } : undefined;
  function show(next: Page) {
    if (scroller.current) scroller.current.scrollTop = 0;
    setPage(next); setMessage(''); setError('');
  }
  function change(next: Draft) {
    setDraft(next); resetValidation(); setMessage(''); setError('');
  }
  function changeQuery(value: string) {
    setQuery(value); setComparison(undefined); setTested(undefined); setRetest(undefined); setMessage(''); setError('');
  }
  function acceptCandidate(result: RiverFixReport) {
    setRefresh(result);
    if (!result.ready) {
      setMessage(zh ? '草稿尚未就绪，请查看「标签与诊断」中的提示。' : 'Draft not ready. Check Tags & diagnostics.');
      return;
    }
    if (!result.candidate || !digest.test(result.candidate) || result.generation === undefined ||
      result.generation !== generation || !result.expires || !Number.isFinite(result.expires) || result.expires <= Date.now()) throw new Error(invalid);
    setCandidate({ candidate: result.candidate, generation: result.generation, expires: result.expires });
    return result.candidate;
  }
  function acceptComparison(result: RiverFixReport, expected: string) {
    if (result.candidate !== expected || result.generation !== generation || !Array.isArray(result.hits) ||
      !result.hits.every(validHit) || revalidate && (!Array.isArray(result.control?.hits) ||
        !result.control.hits.length || !result.control.hits.every(validHit))) throw new Error(invalid);
    setComparison(result);
  }
  // The guide only automates draft preparation and the two native checks.
  // Apply stays exclusively behind the same explicit confirmation as the editor.
  async function preview(choice: CalibrationChoice) {
    const source = choice.sources[0];
    if (locked.current || disabled || dirty || generation === undefined || !choice.query.trim() || !source) return;
    const stamp = epoch.current;
    const { path, text } = calibrationDraft(choice);
    const existing = files.find(f => f.path.toLowerCase() === path.toLowerCase());
    locked.current = true;
    setBusy(true); setMessage(''); setError(''); resetValidation();
    let saved = false;
    try {
      if (choice.suggestion) {
        const current = await run({ command: 'Status' });
        if (stamp !== epoch.current) return;
        if (current.generation !== generation || !current.suggestions?.some(item => item.id === choice.suggestion?.id &&
          item.noteId === source.id && item.checksum === source.checksum && item.text === text && item.query === choice.query))
          throw Error('RF_SOURCE_CHANGED');
      }
      // A journal entry may have changed or been withdrawn since the user picked it.
      for (const entry of new Map(choice.sources.map(s => [s.id, s])).values()) {
        const note = await call({ type: 'memory.note', conversationId, companionId, id: entry.id }) as BotMemoryFullNote;
        if (stamp !== epoch.current) return;
        if (note?.id !== entry.id || (note.conversationId ?? conversationId) !== conversationId || note.indexState !== 'indexed' ||
          !note.checksum || choice.sources.some(s => s.id === entry.id && s.checksum !== note.checksum)) throw Error('RF_SOURCE_CHANGED');
      }
      const input = riverFixInput.parse(existing ? { command: 'Read', path: existing.path } : { command: 'Write', path, text });
      const result = await run(input);
      if (stamp !== epoch.current) return;
      if (result.path !== (existing?.path ?? path) || !result.hash || !digest.test(result.hash)) throw Error(invalid);
      if (existing && (result.hash !== existing.hash || result.text !== text)) throw Error('RF_FILE_CONFLICT');
      saved = !existing;
      setDraft({ path: result.path, hash: result.hash, text, original: text });
      setFilter(''); setQuery(choice.query); show('compare');
      const fresh = await run({ command: 'Status' });
      if (stamp !== epoch.current) return;
      setStatus(fresh);
      if (result.staged === false) throw Error(result.warnings?.[0] ?? 'RF_INDEX_UNSETTLED');
      const hashes = new Map(files.map(file => [file.path, file.hash]));
      hashes.set(result.path, result.hash);
      if (fresh.generation !== generation || fresh.files?.length !== hashes.size ||
        !fresh.files.every(file => hashes.get(file.path) === file.hash)) throw Error('RF_PREVIEW_STALE');
      const refreshed = await run({ command: 'Refresh', fill: true });
      if (stamp !== epoch.current) return;
      const id = acceptCandidate(refreshed);
      if (!id) return;
      const compared = await run({ command: 'Compare', candidate: id, query: choice.query });
      if (stamp !== epoch.current) return;
      acceptComparison(compared, id);
      setTested({ path: result.path, chunkId: choice.chunkId, created: saved, source });
    } catch (reason) {
      if (stamp !== epoch.current) return;
      resetValidation();
      if (saved) setMessage(zh ? '草稿已保存，验证未完成，尚未发布。' : 'Draft saved. Validation incomplete. Nothing was published.');
      setError(reason instanceof Error ? reason.message : invalid);
    } finally {
      if (stamp === epoch.current) { locked.current = false; setBusy(false); }
    }
  }
  async function execute(input: RiverFixInput) {
    if (locked.current || suspended || (input.command !== 'Status' && !status)) return;
    if (input.command === 'Train' && (!canTrain || input.generation !== generation)) return;
    if (input.command === 'Repair' && (!canRepair || input.token !== scan.token || !scan.expires || scan.expires <= Date.now())) return;
    if ((input.command === 'Compare' || input.command === 'Apply') &&
      (!canCompare || candidate.expires <= Date.now() || input.candidate !== candidate.candidate ||
        (input.command === 'Apply' && (!canPublish || input.generation !== candidate.generation)))) return;
    const stamp = epoch.current;
    locked.current = true;
    setBusy(true); setMessage(''); setError(''); setPending(undefined);
    if (input.command === 'Compare') { if (!tested) setComparison(undefined); }
    else if (input.command === 'Scan') { setScan(undefined); setScanExpired(false); }
    else if (!['Read', 'Dismiss'].includes(input.command)) resetValidation();
    try {
      const result = await run(input);
      if (stamp !== epoch.current) return;
      switch (input.command) {
        case 'Status':
          if (status?.release?.query && !result.release?.query) { setQuery(''); setControlQuery(''); }
          setStatus(result); setGuideVersion(v => v + 1); return;
        case 'Scan': {
          const plan = result.scan;
          if (!plan || ![plan.scanned, plan.total, plan.affected, plan.added, plan.removed, plan.positions, plan.vectorsAdded,
            plan.vectorsRemoved, plan.orphans, plan.missing, plan.ignored].every(n => Number.isSafeInteger(n) && n >= 0) ||
            (plan.token !== undefined && (!digest.test(plan.token) || !Number.isSafeInteger(plan.expires)))) throw new Error(invalid);
          setScan(plan);
          setScanExpired(plan.expires !== undefined && plan.expires <= Date.now());
          return;
        }
        case 'Repair':
          setMessage(result.queued ? (zh ? '已按预览修复标签。训练已排队，请稍后刷新状态再验证补丁。' : 'Tags repaired. Training queued. Refresh status before comparing patches.')
            : (zh ? '已按预览修复当前会话的标签。可重新检查结果。' : 'Tags repaired for this chat. Check again to review the result.'));
          break;
        case 'Train':
          if (result.queued !== true) throw new Error(invalid);
          setMessage(zh ? '训练任务已入队。可重新读取状态查看进度。' : 'Training queued. Reload status to check progress.');
          break;
        case 'Read': {
          if (result.path !== input.path || !result.hash || !digest.test(result.hash) || typeof result.text !== 'string') throw new Error(invalid);
          setDraft({ path: input.path, hash: result.hash, text: result.text, original: result.text });
          show('editor'); return;
        }
        case 'Refresh': acceptCandidate(result); return;
        case 'Compare':
          acceptComparison(result, input.candidate); if (!original) setQuery(input.query); setRetest(undefined);
          if (tested && scroller.current) scroller.current.scrollTop = 0;
          return;
        case 'Write':
        case 'Edit': {
          if (result.path !== input.path || !result.hash || !digest.test(result.hash)) throw new Error(invalid);
          setDraft({ path: input.path, text: input.text, original: input.text, hash: result.hash });
          setFilter('');
          if (result.staged === false) {
            setError([zh ? '文件已写入，尚未同步。' : 'File saved but not synced.', ...(result.warnings ?? []).map(w => diagnostic(zh, w))].join(' '));
          } else setMessage(zh ? '已保存。请在 A/B 验证中刷新候选。' : 'Saved. Refresh the candidate in A/B validation.');
          break;
        }
        case 'Delete': setDraft(emptyDraft()); if (tested) show('guide'); setMessage(zh ? '已删除关系文件。' : 'Link file deleted.'); break;
        case 'Apply':
          if (tested || revalidate) show('guide');
          setControlQuery('');
          setMessage(result.warnings?.includes('RF_VALIDATION_NOT_SAVED') ?
            (zh ? '补丁已发布，验证原题未能保存。' : 'Patch published. The test question could not be saved.') :
            (zh ? '已发布到当前会话。' : 'Published to this chat.')); break;
        case 'Revoke':
          setQuery(''); setControlQuery('');
          setMessage(zh ? '已撤销当前会话的补丁。' : 'Patch revoked for this chat.'); break;
        case 'Dismiss': setMessage(zh ? '已忽略建议。' : 'Suggestion dismissed.'); break;
        default: return;
      }
      // Re-read the native generation and the authoritative file hashes after every mutation.
      setStatus(undefined);
      const fresh = await run({ command: 'Status' });
      if (stamp === epoch.current) {
        setStatus(fresh);
        if (fresh.generation !== generation) resetValidation();
      }
    } catch (reason) {
      if (stamp !== epoch.current) return;
      if (input.command === 'Status' || reason instanceof Error && /RF_(REFRESH_STALE|PREVIEW_STALE|GENERATION_CONFLICT|BASE_STALE)/u.test(reason.message)) setStatus(undefined);
      if (input.command !== 'Read') resetValidation();
      setError(reason instanceof Error ? reason.message : invalid);
    } finally {
      if (stamp === epoch.current) { locked.current = false; setBusy(false); }
    }
  }
  function open(next: Open, force = false) {
    if (dirty && !force) { setPending({ command: 'Discard', next }); return; }
    setPending(undefined);
    if ('path' in next) { void execute({ command: 'Read', path: next.path }); return; }
    const text = linkDraft(next.text, next.query);
    const label = /^Link:\s*(.+?)\s*(?:\[[^\n]*\])?$/mu.exec(text)?.[1];
    change({ ...emptyDraft(), path: label ? calibrationName(label) : '', text });
    if (next.query) setQuery(next.query.slice(0, 1000));
    show('editor');
  }
  const confirm = pending && confirmation(pending, zh);
  const warnings = (refresh?.warnings ?? status?.warnings ?? []).map(w => diagnostic(zh, w));
  const missing = refresh?.missing ?? status?.missing;
  const steps = [
    { page: 'guide', label: zh ? '引导校准' : 'Guided setup', icon: 'sparkles' },
    { page: 'editor', label: zh ? '关系编辑' : 'Link editor', icon: 'file' },
    { page: 'geometry', label: zh ? '标签与诊断' : 'Tags & diagnostics', icon: 'search' },
    { page: 'compare', label: zh ? 'A/B 验证' : 'A/B validation', icon: 'exchange' },
  ] as const;

  return <section className="bot-rf" aria-label="RiverFix" aria-busy={busy} onKeyDown={e => {
    if (pending && e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); e.preventDefault(); setPending(undefined); }
  }}>
    <div className="bot-rf-head" inert={!!pending}>
      <div className="bot-rf-actions">
        <strong>RiverFix</strong>
        <span className="bot-rf-scope" title={title}>{zh ? '仅当前会话' : 'This chat only'}{title && ' · ' + title}</span>
        {status && <span className={status.release?.loaded === false || status.baseMismatch ? 'is-down' : 'bot-rf-badge'}>
          {simplified && status.state === 'consistent' && !status.baseMismatch && status.release?.loaded !== false && !status.drift && !status.missing ?
          (active ? (zh ? '校准已发布' : 'Calibration published') : (zh ? '暂无生效的校准' : 'No active calibration')) : statusText(zh, status)}</span>}
        {!simplified && generation !== undefined && <span>{zh ? '第 ' + generation + ' 代' : 'Generation ' + generation}</span>}
        {!simplified && status?.active !== undefined && <span>{zh ? '已编译关系 ' : 'Compiled links '}{status.active}</span>}
        {!simplified && status?.dormant !== undefined && <span>{zh ? '未匹配 ' : 'Unmatched '}{status.dormant}</span>}
      </div>
      <div className="bot-rf-actions">
        {revoke && <button type="button" disabled={disabled || dirty} onClick={() => setPending(revoke)}>{zh ? '撤销当前补丁' : 'Revoke patch'}</button>}
        <button type="button" disabled={busy || !!pending || suspended} onClick={() => void execute({ command: 'Status' })}>
          {zh ? '重新读取状态' : 'Reload status'}
        </button>
      </div>
    </div>
    {pending && confirm && <div className="bot-rf-confirm" role="alertdialog" aria-label={confirm[0]}>
      <strong>{confirm[1]}{pending.command === 'Apply' && (zh ? ' 本次包含当前会话全部 ' + files.length + ' 份校准。' :
        ' This includes all ' + files.length + ' saved calibrations in this chat.')}</strong>
      <button type="button" autoFocus onClick={() => setPending(undefined)}>{zh ? '取消' : 'Cancel'}</button>
      <button type="button" className={pending.command === 'Apply' ? 'is-primary' : 'bot-rf-danger'}
        disabled={unavailable || (pending.command === 'Apply' && !canPublish) || (pending.command === 'Repair' && !canRepair) ||
          (pending.command === 'Train' && !canTrain)}
        onClick={() => pending.command === 'Discard' ? open(pending.next, true) : void execute(pending)}>{confirm[0]}</button>
    </div>}
    {error && <div className="bot-rf-notice" role="alert">{diagnostic(zh, error)}</div>}
    {(message || busy) && <div className="bot-rf-notice" role="status">{busy ? (zh ? '正在处理…' : 'Working…') : message}</div>}
    {status && <div className="bot-rf-body" data-library={showLibrary} inert={!!pending}>
      {showLibrary && <aside className="bot-rf-files">
        {(!guide || files.length > 0) && <>
        <div className="bot-rf-actions">
          <h3>{simplified ? (zh ? '已保存的校准' : 'Saved calibrations') : (zh ? '关系文件' : 'Link files')} · {files.length}</h3>
          {!simplified && <button type="button" disabled={disabled} onClick={() => open({ text: '' })}><BotIcon name="plus" />{zh ? '新建' : 'New'}</button>}
        </div>
        {files.length > 0 && <input type="search" aria-label={zh ? '筛选关系文件' : 'Filter link files'} placeholder={zh ? '搜索已保存的校准' : 'Search saved calibrations'} value={filter} onChange={e => setFilter(e.target.value)} />}
        <div className="bot-rf-filelist">
          {filtered.map(file => <button type="button" key={file.path} disabled={disabled} aria-pressed={!!draft.hash && draft.path === file.path}
            aria-label={file.path} title={file.path} onClick={() => open({ path: file.path })}><BotIcon name={simplified ? 'constellation' : 'file'} /><span>{simplified ? file.path.replace(/\.(txt|md)$/iu, '') : file.path}</span></button>)}
          {!filtered.length && <p>{files.length ? (zh ? '未找到匹配的文件。' : 'No files match.') : (zh ? '当前会话还没有关系文件。' : 'No link files in this chat.')}</p>}
        </div>
        </>}
        {(!simplified || suggestions.length > 0) && <h3><BotIcon name="sparkles" />{zh ? 'AI 建议' : 'AI suggestions'} · {suggestions.length}</h3>}
        {!simplified && !suggestions.length && <p>{zh ? '暂时没有待审核的建议。' : 'No suggestions to review.'}</p>}
        {suggestions.map(item => <Suggestion key={item.id} item={item} zh={zh} disabled={disabled}
          preview={guide && !dirty && !revalidate && generation !== undefined ? preview : undefined}
          open={() => open({ text: item.text, query: item.query })} dismiss={() => setPending({ command: 'Dismiss', id: item.id })} />)}
      </aside>}
      <div className="bot-rf-main">
        <nav aria-label={zh ? '校准工具' : 'Calibration tools'}>{steps.map(step => <button type="button" key={step.page}
          disabled={disabled} aria-label={step.label} aria-pressed={page === step.page} onClick={() => show(step.page)}>
          <BotIcon name={step.icon} />{step.label}{step.page === 'editor' && dirty ? ' •' : ''}
        </button>)}</nav>
        <div className="bot-rf-scroll" ref={scroller}>
          {(guide || page === 'geometry') && <IndexReadiness status={status} zh={zh} />}
          {revalidate && <div className="bot-rf-readiness" role="status">
            <strong className="is-down">{zh ? '关系图已变化。已发布的补丁不再参与召回。' : 'The graph changed. The published patch no longer affects retrieval.'}</strong>
            <p>{zh ? '第 ' + generation + ' 代' : 'Generation ' + generation} · {zh ? '发布时的图' : 'Published graph'} <code>{status.release?.graph ?? '—'}</code>
              {' → '}{zh ? '当前图' : 'Current graph'} <code>{status.training?.graph ?? '—'}</code>
              {status.release?.validatedAt && <> · {zh ? '上次验证通过' : 'Last validated'} <time dateTime={status.release.validatedAt}>{new Date(status.release.validatedAt).toLocaleString(locale)}</time></>}</p>
            <p>{zh ? '已保留关系文件。请在新图上重新比较原题与一条无关问题，确认发布后才能恢复校准。' :
              'Saved links are intact. Test the original question and an unrelated control on the new graph, then review and confirm publication.'}</p>
            {page !== 'compare' && <button type="button" className="is-primary" disabled={disabled || dirty || !files.length || status.training?.graphReady === false}
              onClick={() => { resetValidation(); setQuery(''); setControlQuery(''); show('compare'); }}>
              {zh ? '在新图上重新验证' : 'Revalidate on this graph'}</button>}
          </div>}
          {guide ? <BotMemoryCalibrationGuide key={guideVersion} zh={zh} busy={disabled || revalidate} dirty={dirty} status={status} call={call}
            conversationId={conversationId} companionId={companionId} run={run} query={query} changeQuery={changeQuery}
            preview={choice => void preview(choice)} edit={choice => open({ text: calibrationDraft(choice).text, query: choice.query })} />
            : page === 'editor' ? <Editor draft={draft} zh={zh} busy={disabled} dirty={dirty} tags={tags} change={change} duplicate={duplicate}
            save={input => void execute(input)} remove={() => draft.hash && setPending({ command: 'Delete', path: draft.path, expectedHash: draft.hash, confirm: true })} />
            : page === 'geometry' ? <div className="bot-rf-page bot-rf-diagnostics">
              <h3>{zh ? '训练与关联诊断' : 'Training & link diagnostics'}</h3>
              <dl className="bot-rf-stats">
                <div><dt>{zh ? '声明关系' : 'Declared links'}</dt><dd>{status.edges ?? '—'}</dd></div>
                <div><dt>{zh ? '已编译关系' : 'Compiled links'}</dt><dd>{status.active ?? '—'}</dd></div>
                <div><dt>{zh ? '未匹配' : 'Unmatched'}</dt><dd>{status.dormant ?? '—'}</dd></div>
                <div><dt>{zh ? '待补齐' : 'Missing'}</dt><dd>{missing ?? '—'}</dd></div>
              </dl>
              <div className="bot-rf-inspection">
                <TrainingDetails status={status} zh={zh} />
                <details><summary>{zh ? '参考标签' : 'Suggested tags'} · {tags.length}</summary>
                  <div className="bot-rf-tags">{tags.map(tag => <span key={tag}>{tag}</span>)}</div>
                </details>
                {!!warnings.length && <details><summary>{zh ? '校准提示' : 'Calibration warnings'} · {warnings.length}</summary>
                  <ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
                </details>}
                <details className="bot-rf-local">
                  <summary>{zh ? '标签检查与训练' : 'Tag checks & training'}</summary>
                  <div>
                    <section>
                      <h4>{zh ? '标签一致性' : 'Tag consistency'}</h4>
                      <p>{zh ? '先检查当前会话的标签与原文是否一致，再决定是否修复。补齐向量时会使用已配置的向量模型。' :
                        'Check the tags against this chat’s source files before deciding on repairs. Missing vectors use the configured embedding model.'}</p>
                      {scan && <TagPreview scan={scan} zh={zh} expired={scanExpired} />}
                      {repairNeedsRevoke && <p>{zh ? '本次清理需要重训，当前补丁生效期间无法执行。' : 'This repair requires training and is unavailable while a patch is active.'}</p>}
                      <div className="bot-rf-actions">
                        <button type="button" disabled={disabled} onClick={() => void execute({ command: 'Scan' })}>
                          {zh ? '检查标签' : 'Check tags'}</button>
                        <button type="button" disabled={disabled || !canRepair} onClick={() => scan?.token && canRepair &&
                          setPending({ command: 'Repair', token: scan.token, confirm: true })}>
                          {zh ? '按预览修复' : 'Repair from preview'}</button>
                      </div>
                    </section>
                    <section>
                      <h4>{zh ? '本代资产训练' : 'Train generation assets'}</h4>
                      <p>{active ? (zh ? '当前有已发布补丁。手动训练前需先撤销该补丁。' : 'Revoke the published patch before manual training.') :
                        status.index?.waitingForTags ? (zh ? '等待同一篇日记中出现多个标签后再训练。' : 'Wait for multiple tags in a single entry before training.') :
                        training ? (zh ? '训练任务已在排队或运行中。重新读取状态可查看进度。' : 'Training is queued or running. Reload status for progress.') :
                          (zh ? '仅训练当前会话的记忆索引。关系草稿需要另行验证和发布。' :
                            'Train this chat’s memory index only. Link drafts require separate validation and publication.')}</p>
                      <div className="bot-rf-actions">
                        <button type="button" disabled={disabled || !canTrain} onClick={() => canTrain &&
                          setPending({ command: 'Train', generation, confirm: true })}>{zh ? '启动本地训练' : 'Start local training'}</button>
                      </div>
                    </section>
                  </div>
                </details>
              </div>
              {!unavailable && <BotMemoryGeometry zh={zh} tags={tags} run={run} initialQuery={query} onDraft={(text: string, query?: string) => open({ text, query })} />}
            </div> : tested && comparison ? <div className="bot-rf-page">
              <CalibrationResult zh={zh} report={comparison} query={query} target={target} />
              <p>{zh ? '本次对比包含当前会话全部 ' + files.length + ' 份校准。确认发布后，伙伴才会使用这套关联。' :
                'This comparison includes all ' + files.length + ' saved calibrations in this chat. Changes take effect after publication.'}</p>
              {!!warnings.length && <ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
              {!canPublish && (expired || retest === undefined) && <p role="status">{expired ? (zh ? '验证已过期，请重新验证。' : 'Validation expired. Test again.') :
                (zh ? '验证不完整，暂时无法发布。' : 'Validation is incomplete. Publishing is unavailable.')}</p>}
              {retest !== undefined && !expired ? <form className="bot-cal-retest" onSubmit={e => {
                e.preventDefault();
                if (candidate && retest.trim()) void execute({ command: 'Compare', candidate: candidate.candidate, query: retest.trim() });
              }}>
                <input autoFocus aria-label={zh ? '新验证问题' : 'New test question'} maxLength={1000} disabled={disabled}
                  value={retest} onChange={e => setRetest(e.currentTarget.value)} />
                <button type="submit" disabled={disabled || !canCompare || !retest.trim()} className="is-primary">{zh ? '重新验证' : 'Test again'}</button>
                <button type="button" disabled={disabled} onClick={() => setRetest(undefined)}>{zh ? '取消' : 'Cancel'}</button>
              </form> : <div className="bot-rf-actions">
                <button type="button" className={improved && canPublish ? 'is-primary' : undefined} disabled={disabled || !canPublish} onClick={() => candidate &&
                  setPending({ command: 'Apply', candidate: candidate.candidate, generation: candidate.generation, confirm: true })}>
                  {zh ? '发布到当前会话' : 'Publish to this chat'}</button>
                <button type="button" className={improved && canPublish ? undefined : 'is-primary'} disabled={disabled} onClick={() => {
                  if (expired) { setTested(undefined); setRetest(undefined); } else setRetest(query);
                }}>{expired ? (zh ? '前往重新验证' : 'Refresh validation') : (zh ? '换个问题验证' : 'Test another question')}</button>
                {tested.created && draft.hash && draft.path === tested.path && <button type="button" className="bot-rf-danger" disabled={disabled}
                  onClick={() => draft.hash && setPending({ command: 'Delete', path: draft.path, expectedHash: draft.hash, confirm: true })}>
                  {zh ? '删除本次草稿' : 'Delete this draft'}</button>}
              </div>}
              <details><summary>{zh ? '查看 A/B 详细指标' : 'Detailed A/B metrics'}</summary><Comparison report={comparison} zh={zh} /></details>
            </div> : <div className="bot-rf-page">
              <div><h3>{zh ? '验证候选补丁' : 'Validate a candidate patch'}</h3>
                <p>{zh ? '用同一个问题核对两种排序。刷新会使用当前会话所有已保存的关系文件，并通过当前向量模型补齐缺失的标签向量。' :
                  'Compare both rankings with one question. Refresh uses all saved links in this chat and the configured embedding model for missing tag vectors.'}</p></div>
              {dirty && <p role="alert">{zh ? '请先保存或还原关系文件。' : 'Save or reset edits first.'}</p>}
              <div className="bot-rf-actions">
                <button type="button" disabled={disabled || dirty || !files.length || generation === undefined} onClick={() => void execute({ command: 'Refresh', fill: true })}>
                  {zh ? '刷新候选' : 'Refresh candidate'}</button>
                {!files.length && <span>{zh ? '需要至少一个关系文件。' : 'Save a link file first.'}</span>}
                {candidate && <span className="bot-rf-badge" title={candidate.candidate}>{shortId(candidate.candidate)}</span>}
                {candidate && <span>{expired ? (zh ? '候选已过期，请刷新。' : 'Candidate expired. Refresh to continue.') :
                  (zh ? '有效至 ' : 'Valid until ') + new Date(candidate.expires).toLocaleTimeString(locale)}</span>}
                {refresh?.edges !== undefined && <span>{zh ? '关系数 ' : 'Links '}{refresh.edges}</span>}
              </div>
              {!!warnings.length && <details><summary>{zh ? '校准提示' : 'Calibration warnings'} · {warnings.length}</summary>
                <ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
              </details>}
              <label>{revalidate ? (zh ? '上次验证原题' : 'Original test question') : (zh ? '验证问题' : 'Test question')}
                <textarea rows={2} maxLength={1000} value={question} readOnly={!!original} disabled={disabled} onChange={e => changeQuery(e.target.value)} />
              </label>
              {revalidate && <>
                {!original && <p>{zh ? '没有保存可用的原题，请手动填入。' : 'No saved question available. Enter the original question above.'}</p>}
                <label>{zh ? '无关对照问题' : 'Unrelated control question'}
                  <textarea rows={2} maxLength={1000} value={controlQuery} disabled={disabled}
                    onChange={e => { setControlQuery(e.target.value); setComparison(undefined); }} />
                </label>
                <p>{zh ? '选择一条与校准主题无关的问题，检查其他记忆的排名是否受到影响。' :
                  'Use an unrelated question to check for changes to other memories.'}</p>
              </>}
              <div className="bot-rf-actions" ref={validationActions}>
                <button type="button" className="is-primary" disabled={disabled || !canCompare || !question.trim() ||
                  revalidate && (!controlQuery.trim() || question.trim() === controlQuery.trim())}
                  onClick={() => candidate && void execute({ command: 'Compare', candidate: candidate.candidate, query: question.trim(),
                    ...(revalidate ? { controlQuery: controlQuery.trim() } : {}) })}>
                  <BotIcon name="exchange" />{zh ? '运行 A/B 验证' : 'Run A/B validation'}
                </button>
                <button type="button" disabled={disabled || !canPublish} onClick={() => candidate &&
                  setPending({ command: 'Apply', candidate: candidate.candidate, generation: candidate.generation, confirm: true })}>
                  {zh ? '发布补丁' : 'Publish patch'}
                </button>
              </div>
              <p>{zh ? '只有 Probe 数学校验和 Search 检索校验均通过后才允许发布。发布前请检查具体命中和排名变化。' :
                'Publication requires both Probe and Search checks. Review the retrieved memories and ranking changes before publishing.'}</p>
              {comparison && <>
                {comparison.control && <strong>{zh ? '原题' : 'Original question'} · {question}</strong>}
                <Comparison report={comparison} zh={zh} />
                {comparison.control && <>
                  <strong>{zh ? '无关对照' : 'Control'} · {controlQuery}</strong>
                  <Comparison report={{ ...comparison, ...comparison.control }} zh={zh} />
                </>}
              </>}
            </div>}
        </div>
      </div>
    </div>}
  </section>;
}
