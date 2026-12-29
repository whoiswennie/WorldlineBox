import { memoryRecallDate } from '../../shared/memory-recall-date';
import type { BotMemoryRecallReport, BotMemoryRecallMode } from '../../shared/companion-bot-memory';

type Row = Record<string, unknown>;
const row = (value: unknown): Row | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const short = (value: unknown, maximum = 4000): string | undefined => typeof value === 'string' ? Array.from(value).slice(0, maximum).join('') : undefined;
const scoreKey = /(?:score|rank|bonus|omega|similarity|distance|weight|alpha|rrf)/iu;
const privateKey = /(?:api.?key|authorization|password|secret|authToken|headers)/iu;
const vectorKey = /^(?:vector|embedding|queryVector|originalVector|denoisedVector|localVector|transferVector|ghostVectors|nativeSupplementalVectors|supplementalQueryVectors)$/iu;

/** This is a bounded diagnostic view, never input to retrieval or a scorer.
 * Values and order come from VCP; omissions are explicit. Do not normalize a
 * BM25 score, vector similarity and RRF score onto an invented common scale. */
export function boundedMemoryDiagnostic(value: unknown): unknown {
  let remaining = 1800, remainingText = 18000;
  const visit = (current: unknown, depth: number, key = ''): unknown => {
    if (privateKey.test(key)) return '[redacted]';
    if (vectorKey.test(key)) return { omitted: 'embedding-vector' };
    if (--remaining < 0 || depth > 9) return { omitted: 'diagnostic-view-capacity' };
    if (current === null || typeof current === 'boolean' || typeof current === 'number') return current;
    if (typeof current === 'string') {
      const capacity = Math.min(1800, Math.max(0, remainingText)); remainingText -= Math.min(current.length, capacity);
      return current.length > capacity ? { text: short(current, capacity), omitted: 'long-diagnostic-text' } : current;
    }
    if (Array.isArray(current)) return [...current.slice(0, 60).map(item => visit(item, depth + 1)), ...(current.length > 60 ? [{ omittedItems: current.length - 60 }] : [])];
    const object = row(current); if (!object) return null;
    const entries = Object.entries(object), result: Row = {};
    for (const [field, item] of entries.slice(0, 40)) result[field] = visit(item, depth + 1, field);
    if (entries.length > 40) result.omittedFields = entries.length - 40;
    return result;
  };
  return visit(value, 0);
}

function scores(value: Row): Record<string, number> {
  const output: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    const number = finite(item); if (scoreKey.test(key) && number !== undefined) output[key] = number;
  }
  const river = row(value.riverMemo);
  if (river) for (const [key, item] of Object.entries(river)) {
    const number = finite(item); if (scoreKey.test(key) && number !== undefined) output[`riverMemo.${key}`] = number;
  }
  return output;
}

function formattedResponse(result: unknown): string | undefined {
  if (typeof result === 'string') return result;
  const value = row(result);
  if (!value) return;
  if (typeof value.result === 'string') return value.result;
  const content = row(value.result)?.content ?? value.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.flatMap(part => {
    const block = row(part); return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
  }).join('\n');
}

function deepMemoPresentation(query: string, text?: string): BotMemoryRecallReport['presentation'] {
  if (!text?.trim()) return 'unavailable';
  return text === `[DeepMemo] 未找到与关键词“${query.trim()}”相关的回忆。` ? 'empty' : 'formatted';
}

/** Previously saved history inspections wrapped DeepMemo's string in a JSON envelope. */
export function restoreMemoryInspection(report: BotMemoryRecallReport): BotMemoryRecallReport {
  if (report.mode !== 'history' || report.presentation) return report;
  let evidence: string | undefined;
  if (report.evidence) {
    try { evidence = formattedResponse(JSON.parse(report.evidence)); } catch { /* A saved preview may end mid-envelope. */ }
  }
  const rawResult = row(report.raw)?.result, truncated = row(row(rawResult)?.result);
  const preview = !evidence && truncated?.omitted === 'long-diagnostic-text' && typeof truncated.text === 'string' ? truncated.text : undefined;
  evidence ??= formattedResponse(rawResult) ?? preview;
  return { ...report, evidence, evidenceTruncated: Boolean(preview), presentation: deepMemoPresentation(report.query, evidence) };
}

type Inspection = { requestId: string; query: string; mode: BotMemoryRecallMode; totalMs: number;
  result: unknown; telemetry?: unknown; preparationMs?: number; passiveEvidence?: string };

/** Only project the checked readScoped envelope. A raw trace may include
 * rejected candidates, so it must never enter the saved inspection. */
function inspectThread(input: Inspection): BotMemoryRecallReport {
  const result = row(input.result), thread = row(result?.thread), provenance = row(result?.provenance);
  const report: BotMemoryRecallReport = { requestId: input.requestId, mode: 'thread', query: input.query,
    createdAt: new Date().toISOString(), totalMs: input.totalMs, stages: [], hits: [] };
  if (result?.available === false) {
    const reasons = ['memory-thread-unsupported', 'memory-source-withdrawn', 'memory-source-revision-changed', 'memory-provenance-capacity'];
    const reason = typeof result.reason === 'string' && reasons.includes(result.reason) ? result.reason : 'memory-provenance-unavailable';
    return { ...report, presentation: 'unavailable', thread: { status: 'unavailable', reason } };
  }
  const invalid = () => Error('记忆脉络缺少可核实的来源，请重新试查。');
  if (result?.available !== true || !Array.isArray(result.records) || result.records.length > 12 ||
      (thread?.status !== 'complete' && thread?.status !== 'partial') || typeof provenance?.revision !== 'string' ||
      !Array.isArray(provenance.sourceEventIds) || !Array.isArray(provenance.sourceMessageIds)) throw invalid();
  const events = new Set(provenance.sourceEventIds), messages = new Set(provenance.sourceMessageIds);
  const visibleIds = new Set(result.records.map(item => row(item)?.id));
  let remaining = 12000;
  report.hits = result.records.map((value, index) => {
    const hit = row(value);
    if (typeof hit?.id !== 'string' || !/^[a-f0-9]{64}$/u.test(hit.id) || typeof hit.text !== 'string' || !hit.text ||
        hit.text.length > remaining || typeof hit.sourceEventId !== 'string' || !events.has(hit.sourceEventId) ||
        !Array.isArray(hit.sourceMessageIds) || hit.sourceMessageIds.some(id => typeof id !== 'string' || !messages.has(id))) throw invalid();
    remaining -= hit.text.length;
    // A date in the text could describe an appointment. Keep the diary's
    // recorded day separate from its write timestamp and any narrated event.
    const date = typeof hit.recordedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(hit.recordedAt)
      ? memoryRecallDate({ date: hit.recordedAt }) : undefined;
    return { rank: index + 1, source: hit.id, text: hit.text, date, score: finite(hit.score),
      threadSource: { writtenAt: memoryRecallDate({ date: hit.writtenAt }), chunkId: finite(hit.chunkId),
        ...(typeof hit.checksum === 'string' && /^[a-f0-9]{32}$/u.test(hit.checksum) && { checksum:hit.checksum }),
        ...(typeof hit.parentNoteId === 'string' && /^[a-f0-9]{64}$/u.test(hit.parentNoteId) &&
          visibleIds.has(hit.parentNoteId) && { parentNoteId: hit.parentNoteId }),
        ...(typeof hit.probeOrder === 'number' && Number.isSafeInteger(hit.probeOrder) && hit.probeOrder > 0 && { probeOrder: hit.probeOrder }),
        eventId: hit.sourceEventId, messageIds: hit.sourceMessageIds.slice(0, 4), messageCount: hit.sourceMessageIds.length } };
  });
  report.thread = { status: thread.status, truncated: thread.truncated === true, degraded: thread.degraded === true,
    probes: finite(thread.probes) ?? 0 };
  report.presentation = report.hits.length ? 'chronological' : 'empty';
  report.coverage = { diaries: new Set(report.hits.map(hit => hit.source)).size, events: events.size, messages: messages.size };
  return report;
}

export function buildBotMemoryInspection(input: Inspection): BotMemoryRecallReport {
  if (input.mode === 'thread') return inspectThread(input);
  const result = row(input.result) ?? {}, telemetry = row(input.telemetry) ?? {};
  const trace = row(telemetry.vcp), chat = row(telemetry.chat), spans = [
    ...(Array.isArray(trace?.spans) ? trace.spans : []), ...(Array.isArray(chat?.spans) ? chat.spans : []),
  ].flatMap(value => row(value) ? [row(value)!] : []);
  let candidates: Row[] = [];
  if (input.mode === 'passive' && Array.isArray(result.events)) candidates = result.events.flatMap(value => {
    const event = row(value); return event?.type === 'RAG_RETRIEVAL_DETAILS' && Array.isArray(event.results)
      ? event.results.flatMap(value => row(value) ? [row(value)!] : []) : [];
  });
  if (input.mode === 'semantic') {
    // The formatter's actual final candidate input preserves richer original
    // scoring fields than its human-readable text. Never substitute an earlier
    // native candidate pool and call that the final result ranking.
    const final = [...spans].reverse().find(span => span.stage === 'lightmemo.final-candidates');
    const values = row(final?.input)?.candidates;
    if (Array.isArray(values)) candidates = values.flatMap(value => row(value) ? [row(value)!] : []);
  }
  const hits = candidates.slice(0, 60).map((candidate, index) => ({ rank: index + 1,
    text: short(candidate.text) ?? '', source: short(candidate.source ?? candidate.sourceFile ?? candidate.fullPath ?? candidate.dbName, 600),
    date: memoryRecallDate(candidate), score: finite(candidate.score), scores: scores(candidate),
  }));
  const stages = spans.slice(0, 120).map(span => ({ name: String(span.stage ?? 'unknown'),
    durationMs: finite(row(span.hostTiming)?.durationMs), status: String(span.status ?? 'not-provided'),
    source: short(span.source, 600), id: finite(span.id), parentId: finite(span.parentId) }));
  if (input.preparationMs !== undefined) stages.unshift({ name: 'host.context.prepare', durationMs: input.preparationMs, status: 'completed', source: 'WorldlineBox stopwatch', id: undefined, parentId: undefined });
  let evidence = input.passiveEvidence ?? formattedResponse(input.result);
  if (evidence === undefined && Array.isArray(result.messages)) evidence = result.messages.flatMap(value => {
    const message = row(value); return message?.role === 'system' && typeof message.content === 'string' ? [message.content] : [];
  }).join('\n');
  const finalRankingAvailable = input.mode === 'semantic'
    ? spans.some(span => span.stage === 'lightmemo.final-candidates' && Array.isArray(row(span.input)?.candidates))
    : input.mode === 'passive' && Array.isArray(result.events) && result.events.some(value => row(value)?.type === 'RAG_RETRIEVAL_DETAILS' && Array.isArray(row(value)?.results));
  const presentation = input.mode === 'history' ? deepMemoPresentation(input.query, evidence)
    : hits.length ? 'ranked' : finalRankingAvailable ? 'empty' : evidence?.trim() ? 'formatted' : 'unavailable';
  const excerpt = short(evidence, 24000);
  const report: BotMemoryRecallReport = { requestId: input.requestId, query: input.query, mode: input.mode, createdAt: new Date().toISOString(), totalMs: input.totalMs,
    stages, hits, presentation, evidence: excerpt, evidenceTruncated: excerpt !== evidence, coverage: { returnedCandidates: finalRankingAvailable ? candidates.length : undefined, displayedCandidates: hits.length,
      displayedStages: stages.length, internalStageCount: spans.length, passiveResultBasis: input.mode === 'passive' ? 'VCP RAG broadcast, up to 20 per event' : undefined,
      finalRankingAvailable,
      textPreviewLimitCodePoints: 4000, stageTiming: 'nested inclusive boundaries; do not add durations', scoring: 'original fields and original order; missing fields are not provided' },
    raw: boundedMemoryDiagnostic({ result: input.result, telemetry }),
    notice: '试查使用当前伙伴与受众的原 VCP 链路，不生成聊天回复、不保存试查问题为对话记忆。分数保留原量纲；阶段耗时可相互包含，不能相加。' };
  const retrieval = row(result.retrieval);
  if (retrieval && (input.mode === 'passive' || input.mode === 'semantic')) {
    const { engine, fallbackReason, graph } = retrieval;
    report.retrieval = {
      engine: engine === 'rivermemo' || engine === 'knn' || engine === 'mixed' || engine === 'none' ? engine : 'unknown',
      degraded: retrieval.degraded === true,
      ...(typeof fallbackReason === 'string' && /^[a-z-]{1,48}$/u.test(fallbackReason) ? { fallbackReason } : {}),
      ...(typeof graph === 'string' && /^[a-f0-9]{12}$/u.test(graph) ? { graph } : {}),
    };
  }
  if (Buffer.byteLength(JSON.stringify(report), 'utf8') > 384 * 1024) {
    report.raw = { omitted: 'diagnostic-record-capacity' };
    report.coverage = { ...row(report.coverage), rawOmitted: true };
  }
  if (Buffer.byteLength(JSON.stringify(report), 'utf8') > 384 * 1024) {
    const shorter = short(report.evidence, 4000);
    report.evidenceTruncated ||= shorter !== report.evidence;
    report.evidence = shorter;
    report.hits = report.hits.map(hit => ({ ...hit, text: short(hit.text, 1000) ?? '' }));
    report.coverage = { ...row(report.coverage), textPreviewLimitCodePoints: 1000, capacityExcerpt: true };
  }
  return report;
}
