import { createHash } from 'node:crypto';
import type { BotMemoryGraph, BotMemoryGraphEdge, BotMemoryGraphNode } from '../../shared/companion-memory-graph';
import type { BotMemoryScope, BotMemoryService } from './memory-service';
import type { BotStore } from './store';
import type { BotToolCall } from './tool-server';
import type { BotEvent } from './types';
import { eventMemoryScope } from './memory-thread';

export interface TurnNoteReference { id: string; checksum?: string }
export interface TurnChunkReference { chunkId: number; digest: string; at: number }
export interface TurnMemoryEvidence {
  requestId: string; status: 'ready' | 'pending' | 'unavailable'; truncated: boolean;
  verifiedChunks?: Array<{ index: number; id: string; checksum: string }>;
  citations: Array<{ id: string; origin: string; noteId: string; score?: number; excerpt?: string; matchedTags?: string[];
    channel?: string; originalScore?: number; bm25Score?: number; rank?: number; parentNoteId?: string; probeOrder?: number }>;
  notes: Array<{ id: string; checksum: string; diaryDate: string; tags: string[]; excerpt: string;
    sourceEventIds: string[]; sourceMessageIds: string[]; archived?: boolean }>;
  writes: Array<{ id: string; kind: 'remember' | 'update' | 'organize'; checksum: string }>;
  dependencies: Array<{ parentId: string; childId: string; kind: string }>;
  context?: { history: number; historyProofs?: string[]; system: number; systemKind?: 'snapshot' | 'fallback';
    passiveCount?: number; thread?: { status: 'partial' | 'complete'; degraded: boolean; count?: number };
    windowsCount?: number; windowsMore?: boolean };
}

const tools = {
  memory_search: '语义查询', memory_history: '查找原话', memory_read: '回读对话', memory_list: '浏览日记',
  memory_note: '阅读日记', memory_recall_details: '核对引文', memory_explore: '记忆探索', memory_groups: '语义组',
  memory_write: '写入日记', memory_update: '更新日记', memory_organize: '整理日记', memory_forget: '遗忘',
  memory_maintenance: '记忆维护', thread: '主动追溯', windows: '正文查找', geometry: '几何诊断',
  propose_link: '校准建议', associate: '联想日记', timeline: '月度时间线', training: '训练状态',
  short_term: '短期记忆', fulltext: '全文查询', memory_receipt: '记忆回执',
  persona_grow: '成长反思', context: '上下文分析', subgraph: '语义子图', reachable: '关联路径',
  libraries: '记忆库', documents: '文档列表', tql: '标签查询', pelorus: '语义导航', memory_experience: '近期经历',
} as const;
type Tool = keyof typeof tools;
type ReceiptHit = { id?: string; checksum?: string; proof?: TurnChunkReference; rank: number;
  excerpt: string; score?: number; probeOrder?: number };
type Step = { tool: Tool; at?: string; call?: string; refs: TurnNoteReference[]; count?: number;
  status: 'ok' | 'failed' | 'pending' | 'unavailable'; query?: string; inputs?: TurnNoteReference[]; citation?: string;
  feedback?: BotMemoryGraphNode['feedback']; hits?: ReceiptHit[];
  experience?: Pick<BotMemoryGraphNode, 'operation' | 'recent' | 'from' | 'to' | 'periods' | 'audioPending'>;
  citationPage?: { origin: string; excerpt: string };
  historyProofs?: string[];
  expansions?: Array<[string,string]> };
type Log = { version?: 1; prepared?: boolean; steps: Step[]; truncated?: boolean; recovered?: boolean };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const maxReferences = 128;
const key = (eventId: string) => 'vcp-turn:' + eventId;
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const short = (s: string | undefined, n: number) => s?.slice(0, n).replace(/[\uD800-\uDBFF]$/u, '').trim();
const isId = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s);
const sensitive = /(?:password|api[-_]?key|token|密钥|密码)\s*[:=：]|\b(?:sk-|Bearer\s|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}/iu;
function functionName(tool: Tool): string | undefined {
  if (tool === 'memory_receipt') return;
  if (tool === 'thread') return 'memory_search';
  if (tool === 'windows') return 'memory_list';
  return tool.startsWith('memory_') || tool === 'persona_grow' ? tool : 'memory_explore';
}

// Save only the types, times and source identities of completed calls.
// The existing effect receipt handles idempotency. No second copy of tool
// output, the prompt, query text or diary contents is kept in this log.
export function startMemoryLog(store: BotStore, eventId: string, prepared: boolean) {
  if (!store.getMetadata(key(eventId))) store.setMetadata(key(eventId), JSON.stringify({ version: 1, prepared, steps: [] }));
}

const experienceTitles = { overview: '浏览时段', read: '查阅经历', organize: '申请整理' };
function instant(value: unknown) {
  if (typeof value !== 'string' || value.length > 32 || !/^\d{4}-\d\d-\d\dT/u.test(value)) return;
  const at = Date.parse(value);
  if (Number.isFinite(at)) return new Date(at).toISOString();
}

// Experience results may contain raw chat, audio or images. Do not pass them
// through the generic diary extractor or retain even a free-form summary.
function experienceStep(args: Record<string, unknown>, result: Record<string, unknown>, failed: boolean, foreign: boolean): Step {
  const operation = args.operation === 'overview' || args.operation === 'read' || args.operation === 'organize' ? args.operation : undefined;
  const step: Step = { tool: 'memory_experience', refs: [], status: failed ? 'failed' : 'ok', experience: { operation } };
  if (foreign) step.feedback = 'foreign';
  if (failed || foreign) return step;
  const { status, count } = result;
  if (!operation || result.operation !== operation || !(status === 'ok' || status === 'empty' || status === 'unavailable'
      || status === 'pending' || (operation === 'organize' && status === 'requested'))) return { ...step, feedback: 'unverified' };
  if (status === 'pending' || status === 'unavailable') step.status = status;
  if (status === 'requested' || status === 'empty') step.feedback = status;
  if (status === 'ok' && (result.hasMore === true || result.partial === true)) step.feedback = 'partial';
  if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) step.count = count;
  const from = instant(result.from), to = instant(result.to);
  step.experience = { operation, ...(from && to && from <= to && { from, to }) };
  if (operation === 'read' && result.audioPending === true) step.experience.audioPending = true;
  if (status !== 'ok') return step;
  if (operation === 'overview' && Array.isArray(result.periods)) {
    const periods: NonNullable<BotMemoryGraphNode['periods']> = [];
    for (const entry of result.periods.slice(0, 16)) {
      const row = record(entry), {kind, status} = row, from = instant(row.from), to = instant(row.to);
      if (from && to && from <= to && (kind === 'presence' || kind === 'conversation') &&
          (status === 'open' || status === 'queued' || status === 'running' || status === 'invalid')) periods.push({kind, from, to, status});
    }
    if (periods.length) step.experience.periods = periods;
  }
  const recent: NonNullable<BotMemoryGraphNode['recent']> = [];
  if (Array.isArray(result.recent)) {
    for (const entry of result.recent.slice(0, 18)) {
      const { kind, role, date } = record(entry), at = instant(date);
      if (!at || !(kind === 'chat' || kind === 'audio' || kind === 'screen' || kind === 'observation' || kind === 'event')) continue;
      recent.push({ kind, date: at, ...(kind === 'chat' && (role === 'user' || role === 'assistant') && { role }) });
    }
  }
  if (recent.length) step.experience.recent = recent;
  return step;
}
function stepFor(tool: Tool, value: unknown, failed = false): Step {
  const result = record(value);
  const items = [result.records, result.items, result.results, result.rows, result.hits, result.citations].find(Array.isArray);
  const refs: TurnNoteReference[] = [];
  for (const item of (items ?? [result]).slice(0, 20)) {
    const row = record(item);
    const id = [row.id, row.noteId, row.source].find(isId);
    if (id) refs.push({ id, ...(typeof row.checksum === 'string' && /^[a-f0-9]{32}$/u.test(row.checksum) && { checksum: row.checksum }) });
  }
  const expansions: Array<[string,string]> = [];
  if (tool === 'thread') for (const item of (items ?? []).slice(0,12)) {
    const { id, parentNoteId } = record(item);
    if (isId(id) && isId(parentNoteId) && id !== parentNoteId && refs.some(ref => ref.id === parentNoteId))
      expansions.push([parentNoteId, id]);
  }
  const partial = result.truncated === true || record(result.thread).status === 'partial' || record(result.thread).degraded === true;
  return { tool, refs, ...(expansions.length && { expansions }), ...(partial && { feedback: 'partial' }),
    count: items?.length, status: failed || result.status === 'error' || result.state === 'conflict' ? 'failed'
    : result.available === false || result.written === false ? 'unavailable'
    : result.pending === true || result.state === 'queued' || result.state === 'pending' ? 'pending' : 'ok' };
}
const supported = (name: string) => (name.startsWith('memory_') || name === 'persona_grow') && Object.hasOwn(tools, name);
function fromCall(event: BotEvent, name: string, args: Record<string, unknown>, result: unknown, failed: boolean) {
  const tool = name === 'memory_search' && (args.mode === 'thread' || record(record(result).thread).review === 'local') ? 'thread'
    : name === 'memory_list' && args.keywords ? 'windows'
    : name === 'memory_explore' && typeof args.operation === 'string' &&
      ['geometry','propose_link','associate','timeline','short_term','fulltext','training','context','subgraph',
        'reachable','libraries','documents','tql','pelorus'].includes(args.operation) ? args.operation : name;
  const foreign = args.conversationId && args.conversationId !== event.conversationId || record(result).sourceConversation;
  if (tool === 'memory_experience') return experienceStep(args, record(result), failed, !!foreign);
  const step = stepFor(tool as Tool, result, failed);
  if (failed || foreign) {
    step.refs = []; delete step.count; delete step.expansions;
    if (foreign) step.feedback = 'foreign';
  } else if (tool === 'propose_link') step.refs = [];
  else if (tool === 'persona_grow') step.refs = isId(args.noteId) ? [{ id: args.noteId }] : [];
  else if (tool === 'memory_recall_details') {
    // A citation's source alone is not a versioned diary receipt.
    step.refs = [];
    if (typeof args.citationId === 'string' &&
        /^host-memory-[a-f0-9]{24}-(?:thread-\d+|rag-\d+-\d+|window-\d+)$/u.test(args.citationId)) step.citation = args.citationId;
  }
  else if ((tool === 'associate' || tool === 'memory_organize') && Array.isArray(args.sources))
    step.inputs = args.sources.slice(0,12).flatMap(item => {
      const { id, checksum, expectedChecksum } = record(item), sum = expectedChecksum ?? checksum;
      return isId(id) && typeof sum === 'string' && /^[a-f0-9]{32}$/u.test(sum) ? [{ id, checksum: sum }] : [];
    });
  return step;
}
export function recordMemoryStep(store: BotStore, event: BotEvent, call: BotToolCall, result: unknown, failed = false, startedAt = Date.now()) {
  if (!supported(call.name)) return;
  const raw = store.getMetadata(key(event.id));
  if (!raw) return;
  const log = JSON.parse(raw) as Log;
  if (log.steps.length >= 64) {
    if (!log.truncated) store.setMetadata(key(event.id), JSON.stringify({ ...log, truncated: true }));
    return;
  }
  const step = fromCall(event, call.name, call.args, result, failed);
  step.at = new Date(startedAt).toISOString();
  step.call = digest(call.callId);
  log.steps.push(step);
  store.setMetadata(key(event.id), JSON.stringify(log));
}

// Old semantic receipts used VCP's numeric chunk IDs. The scoped worker
// checks the exact chunk against the index and the managed file. No paths,
// query text or result bodies are passed to the worker.
function chunkProof(row: Record<string,unknown>, text: string, at: string): TurnChunkReference | undefined {
  const file = row.sourceFile, chunkId = row.chunkId ?? row.id;
  if (row.diaryName !== 'Companion' || typeof file !== 'string' || file.length > 512 ||
      !/^Companion\/[^/\\:\p{Cc}]+\.(txt|md)$/iu.test(file) || row.fullPath && row.fullPath !== file ||
      row.checksum !== undefined || row.noteId !== undefined ||
      typeof chunkId !== 'number' || !Number.isSafeInteger(chunkId) || chunkId <= 0 ||
      !Number.isSafeInteger(row.fileId) || !(Date.parse(at) > 0)) return;
  return { chunkId, at: Date.parse(at), digest: digest(JSON.stringify([row.fileId, file, text])) };
}

// Select a literal window of the returned text. Words only determine the
// preview window, never ranking, membership, or the historical query.
function hitExcerpt(raw: string, query?: string) {
  const text = raw.replace(/^\[\d{4}[-.]\d{2}[-.]\d{2}\] - [^\n]*\n/u, '')
    .split(/\n(?:Tag:|受管修订时间：|整理时间：|来源记忆：|修订来源事件：)/u, 1)[0]!.trim();
  if (text.length <= 320) return text;
  const terms = query?.split(/[\s,，。；;、]+/u).filter(word => word.length >= 2).slice(0, 24) ?? [];
  const offset = terms.map(word => text.indexOf(word)).find(i => i >= 0) ?? 0;
  const start = Math.max(0, Math.min(offset - 65, text.length - 318));
  const body = short(text.slice(start).replace(/^[\uDC00-\uDFFF]/u, ''), 318);
  return (start ? '…' : '') + body + (start + 318 < text.length ? '…' : '');
}

// DeepMemo / TopicMemo return formatted windows. Use only whole quoted
// messages, never topic headers, translated snippets or the raw response.
// Like OneRing these proofs are useful only with a still-visible local match.
function transcriptProofs(text: string, tool: Tool) {
  const proofs: string[] = [];
  const quote = (value: string) => {
    const content = value.trim().replace(/^\[原始发言者 \{[^\n]*\}\]\n/u, '');
    if (content && proofs.length < 32) proofs.push(digest(JSON.stringify([content === value.trim() ? 'assistant' : 'user', content])));
  };
  const transcript = text.replace(/\r\n?/gu,'\n');
  if (tool === 'memory_history') {
    for (const part of transcript.split(/^\[回忆片段\d+\]:\n/gmu).slice(1, 21)) {
      const lines = part.replace(/^主题: [^\n]*\n/u, '').split(/^[^:\n]{1,128}: /gmu);
      for (const line of lines.slice(1)) quote(line);
    }
  } else for (const part of transcript.split(/^### \[#\d+\] [^\n]+\n/gmu).slice(1,33)) quote(part);
  return proofs;
}

function matchHistory(store: BotStore, event: BotEvent) {
  type Preview = NonNullable<BotMemoryGraphNode['previews']>[number];
  const previews = new Map<string, Preview | null>();
  // Bound the scan at publication time even when opening a years-old turn.
  const end = store.taskTransaction(sql => sql.prepare(
    'SELECT sequence FROM bot_history_projection WHERE message_id=? AND conversation_id=?'
  ).get(event.sourceMessageRecordId, event.conversationId)) as { sequence: number } | undefined;
  if (!end) return previews;
  const rows = store.recentPublishedMessages(event.conversationId, { companionId: event.companionId,
    throughSourceSequence: event.sourceMessageSequence - 1, limit: 160, maxChars: 256000, publicOnly: true },
  { first: Math.max(0, end.sequence - 4096), last: end.sequence - 1 });
  const withdrawn = store.withdrawnIn(event.companionId, event.securityDomainId, rows.map(row => row.id));
  for (const row of rows) {
    if (row.kind !== 'message' || row.attachments?.length || !['user',event.companionId].includes(row.senderId)) continue;
    const role = row.senderId === 'user' ? 'user' : 'assistant';
    const body = row.content.replace(/\r\n?/gu,'\n').trim();
    if (!body || sensitive.test(body) || body.includes('【实际附件元数据：') || /^\[(?:系统|VCP上下文|OneRing通知)/u.test(body)) continue;
    const key = digest(JSON.stringify([role, body]));
    // An identical phrase in two messages does not identify either date.
    previews.set(key, withdrawn.has(row.id) || previews.has(key) ? null :
      { role, date: row.createdAt, excerpt: short(body, 240)! });
  }
  return previews;
}

function readLog(store: BotStore, event: BotEvent): Log {
  const eventId = event.id, raw = store.getMetadata(key(eventId));
  const log: Log = raw ? JSON.parse(raw) : { steps: [] };
  if (raw && !log.steps.length) return log;
  // DSH already retained tool events with the visible chat. Match them
  // against the host receipts. Never expose an execution, argument object,
  // secret, private note body or free-form tool result to the graph.
  const execution = store.taskTransaction(db => db.prepare(
    'SELECT value FROM bot_metadata WHERE key=? AND length(value)<=4194304'
  ).get('execution:' + event.replyMessageId)) as {value:string}|undefined;
  const matched = new Set<string>();
  const prefix = 'effect:' + eventId + ':';
  if (execution) {
    // Match the host effect key verbatim, including any date restriction.
    // An older malformed selection cannot authorize re-reading an effect.
    let scope;
    try { scope = eventMemoryScope(event); } catch { return { ...log, truncated: true }; }
    let events: unknown = [];
    try { events = record(JSON.parse(execution.value)).steps; } catch { /* The older receipt fallback is still available. */ }
    if (Array.isArray(events)) for (const value of events) {
      const {type,toolName,at,callId,text,output,nativeSessionId} = record(value);
      // Only the host's explicit receipt attests to a recent-experience read.
      if (type !== 'tool_call' || typeof toolName !== 'string' || !supported(toolName) || toolName === 'memory_experience' ||
          typeof callId !== 'string' || callId.length > 300 ||
          typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof text !== 'string') continue;
      if (matched.size === 64) { log.truncated = true; break; }
      let args, effect, receiptId = callId;
      try {
        args = record(JSON.parse(text));
        // Worker sessions namespace child calls in the effect ledger but
        // publish their local call ID to the execution timeline.
        if (typeof nativeSessionId === 'string' && nativeSessionId.length <= 500) {
          const child = 'child-' + digest(nativeSessionId + ':' + callId).slice(0,48);
          if (store.getMetadata(prefix + child)) receiptId = child;
        }
        if (matched.has(receiptId)) continue;
        effect = record(JSON.parse(store.getMetadata(prefix + receiptId) || '{}'));
      } catch { continue; }
      const rejected = typeof output === 'string' && output.startsWith('Error: Worker host rejected ' + toolName + ' (');
      if (!rejected && effect.fingerprint !== digest(JSON.stringify([toolName,args,...(scope && toolName.startsWith('memory_') ? [scope] : [])]))) continue;
      const step = raw ? log.steps.find(s => s.call === digest(receiptId)) : fromCall(event,toolName,args,effect.result,rejected);
      if (!step) continue;
      matched.add(receiptId);
      step.at = at;
      if (!raw) { log.steps.push(step); log.recovered = true; }
      const r = record(effect.result);
      if (args.conversationId && args.conversationId !== event.conversationId || r.sourceConversation) {
        step.feedback = 'foreign';
        continue;
      }
      if (rejected || step.status !== 'ok' || functionName(step.tool) !== toolName) continue;
      if (step.tool === 'memory_search' && record(r.thread).review === 'local') step.tool = 'thread';
      if (step.citation && r.citationId === step.citation && args.citationId === step.citation &&
          r.requestId === eventId && r.offset === (args.offset ?? 0) && typeof r.origin === 'string' &&
          typeof r.text === 'string' && r.text.length <= 4096 && !sensitive.test(r.text)) {
        step.citationPage = { origin:r.origin, excerpt:hitExcerpt(r.text) };
      }
      const query = args.query ?? args.keyword ?? args.tag ?? (Array.isArray(args.keywords) && args.keywords.every(k => typeof k === 'string')
        ? args.keywords.join(' · ') : undefined);
      if (['memory_search','thread','windows','memory_list','geometry','fulltext','memory_history','memory_read'].includes(step.tool) &&
          typeof query === 'string' && query.length <= 512 && !/[\p{Cc}<>\\]|:\/\//u.test(query) && !sensitive.test(query))
        step.query = query.trim();
      if ((step.tool === 'memory_history' || step.tool === 'memory_read') && typeof r.result === 'string') {
        if (step.tool === 'memory_history' && r.result === '[DeepMemo] 未找到与关键词“' + args.keyword + '”相关的回忆。') step.count = 0;
        else if (r.result.length <= 262144) step.historyProofs = transcriptProofs(r.result, step.tool);
      }
      if (!['thread','memory_search','windows','memory_note','memory_list'].includes(step.tool)) continue;
      const rows = [r.records,r.results,r.items].find(Array.isArray) ?? (step.tool === 'memory_note' ? [r] : []);
      step.hits = [];
      for (const [index,item] of rows.slice(0,20).entries()) {
        const row = record(item), id = [row.id,row.noteId].find(isId);
        const text = ['windows','memory_note','memory_list'].includes(step.tool) ? row.content : row.text;
        if (typeof text !== 'string' || !text.trim() || text.length > 262144 || sensitive.test(text)) continue;
        const hit: ReceiptHit = { rank: index + 1, excerpt: hitExcerpt(text, step.query),
          score: typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : undefined,
          probeOrder: typeof row.probeOrder === 'number' && Number.isSafeInteger(row.probeOrder) ? row.probeOrder : undefined };
        if (id && typeof row.checksum === 'string' && step.refs.some(ref => ref.id === id && ref.checksum === row.checksum)) {
          hit.id = id; hit.checksum = row.checksum;
        } else if (!id && step.tool === 'memory_search') hit.proof = chunkProof(row, text, at);
        if (hit.id || hit.proof) step.hits.push(hit);
      }
    }
  }
  log.steps.sort((a,b) => (a.at ?? '').localeCompare(b.at ?? ''));
  if (raw) return log;
  // A receipt alone never establishes the time or precise name of a tool.
  const old = store.taskTransaction(db => db.prepare(
    "SELECT key,value FROM bot_metadata WHERE key>=? AND key<? AND length(value)<524288 ORDER BY rowid LIMIT 65"
  ).all(prefix, prefix.slice(0, -1) + ';')) as { key: string; value: string }[];
  const steps = log.steps;
  for (const { key, value } of old.slice(0, 64)) {
    if (matched.has(key.slice(prefix.length))) continue;
    if (steps.length >= 64) { log.truncated = true; break; }
    let r;
    try { r = record(record(JSON.parse(value)).result); } catch { continue; }
    if (r.sourceConversation) continue;
    if (Array.isArray(r.records) && r.available === true && record(r.thread).review === 'local') steps.push(stepFor('thread', r));
    else if (Array.isArray(r.items) && r.items.some(item => isId(record(item).id) && record(item).indexState)) steps.push(stepFor('memory_receipt', r));
    else if (isId(r.id) && typeof r.checksum === 'string' && r.indexState === 'indexed') steps.push(stepFor('memory_receipt', r));
  }
  return { ...log, truncated: log.truncated || old.length > 64 };
}

interface Target { companionId: string; conversationId: string; messageId: string; traceQuery?: string }
export async function messageMemoryGraph(store: BotStore, memory: Pick<BotMemoryService, 'messageMemory' | 'recall'>,
  input: Target, prepare: (scope: BotMemoryScope) => Promise<void>): Promise<BotMemoryGraph> {
  const { companionId, conversationId, messageId } = input;
  const room = store.getConversation(conversationId), message = store.getMessage(messageId);
  const unavailable = () => Error('此消息的记忆来源或访问权限已变化，请重新打开。');
  if (!room || !message || message.conversationId !== room.id || !['direct','group'].includes(room.kind) ||
      !['user', companionId].includes(message.senderId) || !store.isMessageVisibleToCompanion(messageId, companionId)) throw unavailable();
  const scope = { companionId, conversationId, securityDomainId: room.securityDomainId };
  const turns = store.memoryTurns(messageId, conversationId);
  const replyCompanionIds = [...new Set(turns.map(t => t.companionId).filter(id => room.memberIds.includes(id) && !id.startsWith('linked-')))];
  const found = turns.find(t => t.companionId === companionId);
  const event = found && store.getEvent(found.id);
  const origin = event && store.getMessage(event.sourceMessageRecordId);
  const guard = () => {
    const current = store.getConversation(conversationId), actor = store.getCompanion(companionId);
    if (!actor?.enabled || actor.linked || store.isRetiredDevelopmentDefault(companionId) || !current || current.dissolvedAt ||
        current.revision !== room.revision || current.securityDomainId !== scope.securityDomainId ||
        !current.memberIds.includes('user') || !current.memberIds.includes(companionId) ||
        !store.isMessageVisibleToCompanion(messageId, companionId) ||
        event && (event.securityDomainId !== room.securityDomainId || event.audienceScopeId !== room.audienceScopeId ||
          event.aclRevision !== room.revision || event.conversationId !== room.id || event.companionId !== companionId ||
          !origin || origin.conversationId !== conversationId || !store.isMessageVisibleToCompanion(origin.id, companionId)) ||
        store.withdrawnIn(companionId, scope.securityDomainId, [...store.messageSourceIds(messageId),
          ...(event ? [...store.eventSourceIds(event.id), event.replyMessageId] : [])]).size) throw unavailable();
    return store.memoryInspectionRevision(companionId, scope.securityDomainId);
  };
  guard();
  await prepare(scope);
  const revision = guard();
  const blocked = store.memoryBlockedIds(companionId, scope.securityDomainId);
  const assertCurrent = () => {
    const current = store.memoryBlockedIds(companionId, scope.securityDomainId);
    if (guard() !== revision || current.length !== blocked.length || current.some((id, index) => id !== blocked[index])) throw unavailable();
  };
  const query = short((origin?.senderId === 'user' ? origin.content : message.senderId === 'user' ? message.content : '')
    .split('【实际附件元数据：', 1)[0], 1000);
  const graph: BotMemoryGraph = { nodes: [], edges: [], replyCompanionIds, root: 'message', revision, partial: false,
    recorded: false, toolsRecorded: false, query: input.traceQuery || query || undefined };
  const nodes = new Map<string, BotMemoryGraphNode>(), links = new Set<string>();
  const add = (node: BotMemoryGraphNode) => { if (!nodes.has(node.id)) { nodes.set(node.id, node); graph.nodes.push(node); } };
  const link = (from: string, to: string, kind: BotMemoryGraphEdge['kind'], via?: string) => {
    const key = [from,to,kind,via].join('|');
    if (!nodes.has(from) || !nodes.has(to) || from === to || links.has(key)) return;
    links.add(key); graph.edges.push({ from, to, kind, ...(via && { via }) });
  };
  add({ id: graph.root, title: '本轮对话', kind: 'message', date: origin?.createdAt || message.createdAt,
    query: input.traceQuery ? query || undefined : undefined,
    status: !event ? 'unavailable' : event.status === 'done' ? 'ok' : ['cancelled','failed'].includes(event.status) ? 'failed' : 'pending' });
  const noteKey = (id: string) => 'n-' + id;
  function checkSources(ids: string[]) {
    for (let i = 0; i < ids.length; i += 400)
      if (store.withdrawnIn(companionId, scope.securityDomainId, ids.slice(i, i + 400)).size) throw unavailable();
  }
  const tagIndex = new Map<string, Set<string>>();
  const checkedVersions = new Map<string,string>();
  if (event) {
    const log = readLog(store, event);
    const growth = store.memoryGrowthForTurn(event);
    const refs = new Map<string, TurnNoteReference>();
    for (const journal of growth.journals.slice(0, 8)) {
      const id = digest(journal.id);
      refs.set(id, { id });
    }
    for (const step of log.steps) {
      if (step.tool === 'memory_recall_details') step.refs = []; // pre-versioned logs
      for (const ref of [...step.refs, ...step.inputs ?? []])
        if (!refs.has(ref.id) || ref.checksum) refs.set(ref.id, ref);
    }
    const pending = log.steps.flatMap(step => (step.hits ?? []).flatMap(hit =>
      hit.proof ? [{ step, hit, proof: hit.proof }] : []));
    if (pending.length > 512) { log.truncated = true; pending.length = 512; }
    const evidence = await memory.messageMemory(scope, event.id, [...refs.values()].slice(0, maxReferences), blocked,
      pending.length ? pending.map(p => p.proof) : undefined);
    assertCurrent();
    if (evidence.requestId !== event.id) throw unavailable();
    graph.toolsRecorded = log.version === 1 || !!log.recovered;
    graph.recorded = evidence.status !== 'unavailable' || !!evidence.writes.length || !!log.steps.length || !!growth.changes.length;
    graph.partial = !!(evidence.truncated || log.truncated || refs.size > maxReferences || growth.journals.length > 8 ||
      growth.changes.length > 8 || evidence.context?.thread?.status === 'partial' ||
      evidence.context?.thread?.degraded || evidence.context?.windowsMore || evidence.status !== 'ready');
    const notes = new Map(evidence.notes.map(n => [n.id, n]));
    let history: ReturnType<typeof matchHistory> | undefined;
    let previewBudget = 48;
    const describeHistory = (node: BotMemoryGraphNode, proofs: string[] | undefined) => {
      if (!proofs?.length) return;
      history ??= matchHistory(store, event);
      const previews = [];
      for (const proof of proofs.slice(0,32)) {
        const row = history.get(proof);
        if (!row || previews.length >= 12 || !previewBudget) continue;
        previews.push(row);
        previewBudget--;
      }
      if (previews.length) node.previews = previews;
      if (previews.length < (node.count ?? proofs.length)) node.feedback = previews.length ? 'partial' : 'unverified';
    };
    for (const { index, id, checksum } of evidence.verifiedChunks ?? []) {
      const item = pending[index];
      if (!item || item.hit.id || notes.get(id)?.checksum !== checksum || !isId(id)) continue;
      item.hit.id = id; item.hit.checksum = checksum;
      item.step.refs.push({ id, checksum });
    }
    let extraChars = 24000;
    const cite = (name:string, item:NonNullable<BotMemoryGraphNode['citations']>[number]) => {
      const node = nodes.get(name)!;
      const citations = node.citations ??= [];
      if (item.excerpt) {
        const same = citations.findIndex(c => c.excerpt === item.excerpt);
        if (node.excerpt === item.excerpt || same >= 0) {
          item.excerptRef = node.excerpt === item.excerpt ? -1 : same;
          delete item.excerpt;
        }
      }
      if (item.excerpt) {
        if (extraChars < item.excerpt.length) { delete item.excerpt; graph.partial = true; }
        else extraChars -= item.excerpt.length;
      }
      citations.push(item);
    };
    const sources = [...new Set(evidence.notes.flatMap(n => [n.id, ...n.sourceEventIds, ...n.sourceMessageIds]))];
    checkSources(sources);
    for (const note of evidence.notes) if (!note.archived) checkedVersions.set(note.id, note.checksum);
    const attach = (id: string, excerpt?: string, score?: number) => {
      const n = notes.get(id);
      if (!n || !isId(id)) { graph.partial = true; return; }
      const name = noteKey(id);
      if (nodes.has(name)) return name;
      const tags = n.tags.slice(0, 12), title = tags.filter(t => !['陪伴手记','对话记录','日记'].includes(t)).slice(0,2).join(' · ');
      add({ id: name, noteId: n.archived ? undefined : id, archived: n.archived, date: n.diaryDate, kind: 'note', title: short(title, 26) || short(n.excerpt, 18) || '日记',
        excerpt: short(excerpt || n.excerpt, 320), score: Number.isFinite(score) ? score : undefined, tags });
      for (const tag of tags) {
        if (!tag || tag.length > 64 || ['陪伴手记','对话记录','日记'].includes(tag)) continue;
        const refs = tagIndex.get(tag) ?? new Set(); refs.add(name); tagIndex.set(tag, refs);
      }
      return name;
    };
    if (log.prepared !== false) {
      const context = evidence.context;
      for (const [kind, title, source, total] of [['passive','被动召回','vcp-rag-result',context?.passiveCount],
        ['thread','记忆脉络','vcp-memory-thread',context?.thread?.count], ['window','正文补查','vcp-diary-window',context?.windowsCount]] as const) {
        const hits = evidence.citations.filter(c => c.origin === source);
        if (!hits.length && total === undefined) continue;
        const count = Math.max(total ?? 0, hits.length);
        const partial = count > hits.length || (kind === 'thread' && (context?.thread?.status === 'partial' || context?.thread?.degraded)) ||
          (kind === 'window' && context?.windowsMore);
        add({ id: kind, kind, title, count, ...(partial && { feedback: hits.length || !count ? 'partial' : 'unverified' }) });
        link(graph.root,kind,'retrieved');
        for (const hit of hits) {
          const note = attach(hit.noteId, hit.excerpt, hit.score);
          if (note) {
            const { rank, channel, matchedTags, score, originalScore, bm25Score, probeOrder } = hit;
            cite(note, { kind, rank, channel, matchedTags, score, originalScore, bm25Score, probeOrder, excerpt:short(hit.excerpt,320) });
            link(kind, note, 'retrieved');
          }
        }
        if (kind === 'thread') for (const hit of hits)
          if (hit.parentNoteId && hits.some(parent => parent.noteId === hit.parentNoteId))
            link(noteKey(hit.parentNoteId), noteKey(hit.noteId), 'expanded', kind);
      }
      if (context?.history) {
        const node: BotMemoryGraphNode = { id:'history', kind:'history', title:'历史上下文', count:context.history };
        describeHistory(node, context.historyProofs);
        add(node); link(graph.root,node.id,'retrieved');
      }
      if (context?.system) {
        add({ id:'context', kind:'context', title:'系统参考', count:context.system, feedback:context.systemKind });
        link(graph.root,'context','retrieved');
      }
    }
    let previous: string | undefined;
    for (const [i, step] of log.steps.entries()) {
      const suggestion = step.tool === 'propose_link', id = 'step-' + i;
      const writing = ['memory_write','memory_update','memory_organize'].includes(step.tool);
      const confirmed = writing && step.refs.some(ref => evidence.writes.some(w => w.id === ref.id && (!ref.checksum || ref.checksum === w.checksum)));
      const node: BotMemoryGraphNode = { id, kind: suggestion ? 'suggestion' : writing ? 'write' : 'tool', title: tools[step.tool], date: step.at,
        activity: step.tool === 'memory_search' ? 'semantic' : step.tool === 'windows' ? 'windows'
          : step.tool === 'thread' ? 'thread' : step.tool === 'memory_list' || step.tool === 'documents' ? 'catalog'
          : step.tool === 'memory_note' ? 'read' : step.tool === 'memory_receipt' ? 'receipt' : undefined,
        tool: step.at ? functionName(step.tool) : undefined, feedback:step.feedback,
        seq: step.at ? i + 1 : undefined, status: confirmed ? 'ok' : step.status, count: step.count };
      if (step.tool === 'memory_experience') {
        node.kind = 'recent';
        const { operation, recent, from, to, periods, audioPending } = step.experience ?? {};
        if (operation) node.title = experienceTitles[operation];
        Object.assign(node, { operation, recent, from, to, periods, audioPending });
      }
      if (step.tool === 'memory_history' || step.tool === 'memory_read') {
        describeHistory(node, step.historyProofs);
        if (node.status === 'ok' && node.count !== 0 && !node.previews && !node.feedback) node.feedback = 'unverified';
      }
      add(node);
      if (previous && step.at) link(previous, id, 'followed');
      previous = step.at ? id : undefined;
      link(graph.root, id, suggestion ? 'proposed' : 'queried');
      const visible = new Set<string>();
      for (const ref of step.refs) {
        if (writing && !evidence.writes.some(w => w.id === ref.id)) { graph.partial = true; continue; }
        const n = notes.get(ref.id);
        if (!n || n.archived && !ref.checksum || ref.checksum && n.checksum !== ref.checksum) { graph.partial = true; continue; }
        const note = attach(ref.id);
        if (note) { visible.add(ref.id); link(id, note, writing ? 'written' : 'queried'); }
      }
      for (const hit of step.hits ?? []) if (hit.id && visible.has(hit.id) && notes.get(hit.id)?.checksum === hit.checksum)
        cite(noteKey(hit.id), { kind:'tool', seq:i+1, rank:hit.rank, excerpt:hit.excerpt, score:hit.score, probeOrder:hit.probeOrder });
      const allLocated = step.count === undefined || step.refs.length === step.count;
      if (['memory_search','thread','windows','memory_note','memory_list','associate'].includes(step.tool) &&
          node.status === 'ok' && node.feedback !== 'foreign' && (!allLocated || step.refs.some(ref => !visible.has(ref.id)))) {
        graph.partial = true;
        node.feedback = visible.size ? 'partial' : 'unverified';
      }
      // Only show a short, in-scope search clue backed by current evidence
      // or text the user can already see in the question.
      if (step.query) {
        if (query?.includes(step.query) || node.previews?.some(preview => preview.excerpt.includes(step.query!)) ||
            visible.size && allLocated && step.refs.every(ref => visible.has(ref.id) && !!ref.checksum))
          node.query = step.query;
        else {
          // Never synthesize a past query from new hits. If a version cannot
          // be proven, retain only terms verbatim in the visible question.
          const words = step.query.split(/\s+/u).filter(word => word.length >= 2 && query?.includes(word));
          if (words.length) { node.query = words.join(' · '); node.queryPartial = true; }
        }
      }
      for (const [from,to] of step.expansions ?? [])
        if (visible.has(from) && visible.has(to)) link(noteKey(from), noteKey(to), 'expanded', id);
      if (step.citation && log.prepared !== false) {
        const ref = evidence.citations.find(c => c.id === step.citation);
        if (ref && nodes.has(noteKey(ref.noteId))) {
          link(noteKey(ref.noteId), id, 'expanded');
          link(id,noteKey(ref.noteId),'queried');
          // The first page of a citation is not the result of a later
          // offset read. Use only this call's matching signed receipt.
          if (step.citationPage?.origin === ref.origin)
            cite(noteKey(ref.noteId), { kind:'tool', seq:i+1, rank:1, excerpt:step.citationPage.excerpt });
          node.count = 1;
        } else node.feedback = 'unverified';
      }
      for (const ref of step.inputs ?? []) {
        if (notes.get(ref.id)?.checksum !== ref.checksum) { graph.partial = true; continue; }
        const note = attach(ref.id);
        if (note) link(note, id, 'expanded');
      }
    }
    for (const [i, write] of evidence.writes.entries()) {
      const id = 'write-' + i, note = attach(write.id);
      if (!note) continue;
      if (graph.edges.some(edge => edge.to === note && edge.kind === 'written')) continue;
      add({ id, kind: 'write', title: write.kind === 'organize' ? '整理日记' : write.kind === 'update' ? '更新日记' : '写入日记',
        status: 'ok', date: notes.get(write.id)?.diaryDate });
      link(graph.root, id, 'written'); link(id, note, 'written');
    }
    for (const [index, journal] of growth.journals.slice(0,8).entries()) {
      const noteId = digest(journal.id), n = notes.get(noteId);
      if (!n?.sourceEventIds.includes(journal.id)) { graph.partial = true; continue; }
      const note = attach(noteId);
      if (!note) continue;
      graph.recorded = true;
      const id = 'journal-' + index;
      add({ id, kind: 'growth', title: journal.id.startsWith('daily-review-') ? '每日回顾' : '经历日记',
        date: new Date(journal.at).toISOString() });
      link(graph.root, id, 'derived'); link(id, note, 'written');
    }
    for (const [index, change] of growth.changes.slice(0,8).entries()) {
      const id = 'growth-' + index;
      add({ id, kind: 'growth', title: '成长记录', date: change.time });
      link(graph.root, id, 'derived');
    }
    for (const dep of evidence.dependencies) {
      const parent = attach(dep.parentId), child = attach(dep.childId);
      if (parent && child) link(parent, child, dep.kind === 'read' ? 'related' : 'derived');
    }
    const activities = store.memoryActivities(event, evidence.notes.filter(n => nodes.has(noteKey(n.id)))
      .map(({id,checksum}) => ({ id, checksum })));
    if (activities.length > 768) graph.partial = true;
    const recent = new Set<number>();
    for (const row of activities.slice(0,768)) {
      if (recent.size >= 24 && !recent.has(row.sequence)) { graph.partial = true; break; }
      recent.add(row.sequence);
      const dream = row.kind === 'dream', base = 'activity-' + row.sequence, source = noteKey(row.note);
      if (dream) {
        add({ id: base, title:'梦境', kind:'dream', date:row.at });
        link(source, base, 'related');
      }
      if (row.position == null) continue;
      const id = base + '-' + row.position, applied = row.status === 'applied', rejected = row.status === 'rejected';
      add({ id, kind: applied || rejected || !dream ? 'review' : 'dream',
        title: applied ? '日记整理' : rejected ? '整理审阅' : dream ? '梦境候选' : '整理建议',
        date: row.changed ?? row.at, status: applied ? 'ok' : rejected ? 'unavailable' : 'pending' });
      link(dream ? base : source, id, applied ? 'derived' : 'proposed');
    }
  }
  if (input.traceQuery) {
    const versions = new Map<string, string>();
    const report = await memory.recall(scope, { mode: 'thread', query: input.traceQuery, checkSources(ids, refs) {
      checkSources(ids);
      for (const ref of refs ?? []) if (ref.checksum) versions.set(ref.id, ref.checksum);
    } });
    assertCurrent();
    if (report.hits.length) {
      // Also check the read dependencies of derived diaries. A withdrawal
      // may already be pending in the host before VCP applies its tombstone.
      const refs = [...new Set(report.hits.map(hit => {
        if (!isId(hit.source)) throw unavailable();
        if (versions.has(hit.source) && checkedVersions.has(hit.source) && versions.get(hit.source) !== checkedVersions.get(hit.source))
          throw unavailable();
        return hit.source;
      }))].filter(id => !versions.has(id) || versions.get(id) !== checkedVersions.get(id))
        .map(id => ({ id, checksum: versions.get(id) }));
      if (refs.length) {
        const currentId = event?.id ?? messageId;
        const verified = await memory.messageMemory(scope, currentId, refs, blocked);
        assertCurrent();
        if (verified.requestId !== currentId || refs.some(ref => !verified.notes.some(n =>
          n.id === ref.id && !n.archived && (!ref.checksum || n.checksum === ref.checksum)))) throw unavailable();
        checkSources([...new Set(verified.notes.flatMap(n => [n.id, ...n.sourceEventIds, ...n.sourceMessageIds]))]);
      }
    }
    graph.trace = { status: report.thread?.status ?? 'unavailable',
      degraded: report.thread?.status !== 'unavailable' && report.thread?.degraded };
    add({ id: 'trace', kind: 'trace', title: '现在追溯', count: report.hits.length, status: graph.trace.status === 'unavailable' ? 'unavailable' : 'ok' });
    link(graph.root, 'trace', 'queried');
    for (const hit of report.hits) {
      if (!isId(hit.source) || !hit.threadSource || store.withdrawnIn(companionId,scope.securityDomainId,
        [hit.threadSource.eventId, ...hit.threadSource.messageIds]).size) throw unavailable();
      const id = noteKey(hit.source);
      const excerpt = hitExcerpt(hit.text, input.traceQuery);
      add({ id, kind: 'note', title: short(excerpt, 18) || '日记', excerpt,
        noteId: hit.source, date: hit.date, score: hit.score });
      (nodes.get(id)!.traceHits ??= []).push({ excerpt, probeOrder: hit.threadSource.probeOrder, score: hit.score });
      link('trace', id, 'retrieved');
    }
    for (const hit of report.hits) if (hit.threadSource?.parentNoteId && hit.source &&
        report.hits.some(other => other.source === hit.threadSource?.parentNoteId))
      link(noteKey(hit.threadSource.parentNoteId), noteKey(hit.source), 'expanded', 'trace');
  }
  // Only explicit, shared journal tags create cross-branches. Chronological
  // neighbors are not a derivation. A single common tag is never causation.
  for (const [label, ids] of [...tagIndex].filter(([, ids]) => ids.size > 1).sort((a,b) => b[1].size - a[1].size).slice(0, 10)) {
    const id = 'tag-' + digest(label).slice(0, 16);
    add({ id, kind: 'tag', title: label, count: ids.size });
    for (const note of ids) link(note, id, 'tagged');
  }
  // A user message can be linked to several replies in a group. Resolve
  // the actual visible reply of this companion, never the nearest bubble.
  if (event) {
    const reply = store.getMessage(event.replyMessageId);
    if (reply && reply.senderId === companionId && reply.conversationId === room.id && reply.kind === 'message' &&
        reply.status !== 'cancelled' && store.isMessageVisibleToCompanion(reply.id, companionId)) graph.replyMessageId = reply.id;
  }
  return graph;
}
