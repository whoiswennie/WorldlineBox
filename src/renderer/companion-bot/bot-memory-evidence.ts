import { isQueryStep, kinds, statuses, title, type Cell, type Entry } from './bot-memory-graph-layout';

type Citation = NonNullable<Entry['citations']>[number];
export type MemoryResult = { note: Entry; rank?: number; score?: number; excerpt?: string };

export function citationText(note: Entry, hit: Citation) {
  const ref = hit.excerptRef;
  return hit.excerpt ?? (ref === -1 ? note.excerpt : ref !== undefined ? note.citations?.[ref]?.excerpt : undefined);
}

export function returnedNotes(cell: Cell) {
  const notes = new Set<Entry>();
  for (const { start, end, kind, live } of cell.links) {
    if (start === cell && end.node.kind === 'note' && live === (cell.node.kind === 'trace')
      && (kind === 'retrieved' || kind === 'queried' || kind === 'written')) notes.add(end.node);
  }
  return notes;
}

// A shared diary can have several different excerpts. A note preview, a
// newer trace, or another call's excerpt cannot stand in for this result.
export function callResults(step: Entry, notes: Iterable<Entry>) {
  const results: MemoryResult[] = [];
  for (const note of notes) {
    if (step.kind === 'trace') {
      for (const hit of note.traceHits ?? []) results.push({ note, excerpt: hit.excerpt, score: hit.score, rank: hit.probeOrder });
      if (!note.traceHits?.length) results.push({ note });
      continue;
    }
    const hits = note.citations?.filter(c => c.kind === step.kind &&
      (c.kind !== 'tool' || step.seq !== undefined && step.seq === c.seq));
    if (!hits?.length) { results.push({ note }); continue; }
    for (const hit of hits) results.push({ note, rank: hit.rank, score: hit.score, excerpt: citationText(note, hit) });
  }
  return results.sort((a,b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
}

export function evidenceSummary(node: Entry, zh: boolean, visible = 0) {
  const lang = zh ? 0 : 1;
  if (node.feedback === 'foreign') return zh ? '跨会话结果已隐藏' : 'Results from another chat are hidden';
  if (node.status && node.status !== 'ok') return node.kind === 'review' && node.status === 'unavailable'
    ? zh ? '已拒绝' : 'Rejected' : statuses[node.status][lang];
  if (node.feedback === 'unverified') return zh ? '无法核验当时的结果' : 'Original results could not be verified';
  const n = node.count ?? (visible || undefined);
  if (node.kind === 'history') return zh ? '参考了 ' + (n ?? 0) + ' 条历史消息' : (n ?? 0) + ' earlier messages in context';
  if (node.kind === 'context') return node.feedback === 'fallback'
    ? zh ? '采用备用系统参考' : 'Fallback context used'
    : zh ? '载入 ' + (n ?? 0) + ' 项系统参考' : (n ?? 0) + ' context items loaded';
  if (node.kind === 'message') return '';
  if (node.kind === 'note') return node.excerpt || node.tags?.join(' · ') || '';
  if (node.kind === 'suggestion' && node.status === 'ok') return zh ? '已提交建议，尚需核对发布状态' : 'Suggested. Check publication status';
  if (node.kind === 'write' && visible) return zh ? '已写入 ' + visible + ' 篇日记' : 'Saved ' + visible + ' journal entries';
  if (node.activity === 'catalog' && n !== undefined) return zh ? '列出 ' + n + ' 条目录项' : 'Listed ' + n + ' entries';
  if (node.activity === 'read' && visible) return zh ? '已阅读 ' + visible + ' 篇日记' : 'Read ' + visible + ' entries';
  if (n !== undefined) {
    if (!n) return zh ? '没有返回结果' : 'No results';
    const partial = node.feedback === 'partial' ? (zh ? ' · 部分可见' : ' · Partially visible') : '';
    return (zh ? '返回 ' + n + ' 条' : n + (n === 1 ? ' result' : ' results')) + partial;
  }
  return node.status ? statuses[node.status][lang] : '';
}

export function timelinePreview(cell: Cell, zh: boolean, question?: string) {
  const step = cell.node;
  if (step.kind === 'message') return question || (zh ? '未留存问题内容' : 'Question not recorded');
  if (step.kind === 'note') return evidenceSummary(step, zh);
  const notes = returnedNotes(cell);
  const summary = evidenceSummary(step, zh, notes.size);
  if (step.feedback === 'foreign' || step.feedback === 'unverified' || step.status && step.status !== 'ok') return summary;
  const example = step.previews?.[0]?.excerpt || (notes.size && callResults(step, notes)[0]);
  const text = typeof example === 'string' ? example : example && (example.excerpt || title(example.note, zh));
  if (text) return [summary, text].filter(Boolean).join(' · ');
  if (!step.count && (isQueryStep(step) || step.kind === 'trace') && !summary)
    return zh ? '未留存结果明细' : 'Results not retained';
  return summary || step.tool || '';
}

export function sourceName(step: Entry, zh: boolean) {
  return (step.seq ? '#' + step.seq + ' ' : '') + (step.kind === 'trace' ? kinds.trace[zh ? 0 : 1] : title(step, zh));
}
