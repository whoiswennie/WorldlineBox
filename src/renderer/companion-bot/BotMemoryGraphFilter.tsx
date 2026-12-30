import { useMemo, useState, type ReactNode } from 'react';
import type { BotMemoryGraph, BotMemoryGraphNode } from '../../shared/companion-memory-graph';
import { BotIcon } from './BotIcon';
import { evidenceSummary, periodSources, periodStates, recentLabels, recentSummary } from './bot-memory-evidence';
import { dateLabel, kinds, short, title, tone } from './bot-memory-graph-layout';
import './bot-memory-graph-filter.css';

type Kind = BotMemoryGraphNode['kind'];
type Filter = { graph?: BotMemoryGraph; text: string; kind?: Kind; focus: boolean; expanded: boolean };
type Result = { controls: ReactNode; filtered?: BotMemoryGraph; matched: ReadonlySet<string>; active: boolean; clearFocus?(): void };
const initial = { text: '', focus: false, expanded: true };
const order: Kind[] = ['message', 'passive', 'thread', 'recent', 'history', 'context', 'window', 'tool', 'note', 'write',
  'tag', 'suggestion', 'trace', 'dream', 'review', 'growth'];

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/(\d{4})[年./-](\d{1,2})(?:[月./-](\d{1,2})日?|月)?/gu,
      (_, y: string, m: string, d?: string) => y + '-' + m.padStart(2, '0') + (d ? '-' + d.padStart(2, '0') : ''));
}

const keywords = (value: string) => normalize(value).replace(/[\s,、;；]+/gu, ' ').trim();

// Search only the projection already authorized for this turn. Index the same
// localized labels, dates and citation tags that appear in the inspector.
export function indexMemoryGraph(graph: BotMemoryGraph) {
  const counts = new Map<Kind, { count: number; color: string }>();
  const entries = graph.nodes.map(node => {
    const group = counts.get(node.kind);
    if (group) group.count++;
    else counts.set(node.kind, { count: 1, color: tone(node) });
    const query = (graph.trace ? node.kind === 'trace' : node.id === graph.root) ? graph.query : undefined;
    const text = [node.title, title(node, false), node.kind, ...kinds[node.kind], node.query, query, node.excerpt,
      node.date, dateLabel(node), node.tool, ...(node.tags ?? []), node.seq === undefined ? '' : '#' + node.seq];
    for (const preview of node.previews ?? []) text.push(preview.excerpt, preview.date);
    if (node.kind === 'recent') {
      text.push(node.operation, dateLabel(node, true), dateLabel({date:node.from}, true), dateLabel({date:node.to}, true),
        evidenceSummary(node, true), evidenceSummary(node, false));
      for (const period of node.periods ?? []) text.push(...periodSources[period.kind], ...periodStates[period.status],
        dateLabel({date:period.from}, true), dateLabel({date:period.to}, true));
      for (const item of node.recent ?? []) text.push(...recentLabels[item.kind], dateLabel(item, true));
    }
    for (const citation of node.citations ?? []) text.push(citation.excerpt, citation.channel,
      citation.seq === undefined ? '' : '#' + citation.seq, ...(citation.matchedTags ?? []));
    for (const hit of node.traceHits ?? []) text.push(hit.excerpt);
    return { id: node.id, kind: node.kind, text: normalize(text.join(' ')) };
  });
  return { entries, counts };
}

function search(index: ReturnType<typeof indexMemoryGraph> | undefined, text: string, kind?: Kind) {
  const ids: string[] = [], matched = new Set<string>(), positions = new Map<string, number>();
  if (index && (text || kind)) {
    const terms = [...new Set(text.split(' '))];
    for (const entry of index.entries) {
      if ((kind && entry.kind !== kind) || matched.has(entry.id) || !terms.every(term => entry.text.includes(term))) continue;
      positions.set(entry.id, ids.length);
      ids.push(entry.id); matched.add(entry.id);
    }
  }
  return { ids, matched, positions };
}

function diarySummary(notes: BotMemoryGraphNode[], zh: boolean) {
  let first = '', last = '';
  const tags = new Map<string, number>();
  for (const note of notes) {
    const day = dateLabel(note);
    if (day && (!first || day < first)) first = day;
    if (day && day > last) last = day;
    for (const label of new Set(note.tags)) {
      if (!label || ['陪伴手记', '对话记录', '日记'].includes(label)) continue;
      tags.set(label, (tags.get(label) ?? 0) + 1);
    }
  }
  // Keep the top three in first-seen order for ties, without sorting an
  // unbounded vocabulary on every keystroke.
  const top: [string, number][] = [];
  for (const entry of tags) {
    if (top.length === 3 && entry[1] <= top[2]![1]) continue;
    top.push(entry); top.sort((a, b) => b[1] - a[1]);
    if (top.length > 3) top.pop();
  }
  const labels = top.map(([name, n]) => short(name, 20) + (n > 1 ? ' ×' + n : '')).join(zh ? '、' : ', ');
  return [zh ? '日记 ' + notes.length + ' 篇' : 'Entries ' + notes.length, first === last ? first : first + ' – ' + last,
    labels && (zh ? '标签 ' : 'Tags ') + labels];
}

/** Summarize only matching projected entries. Retained context is not a hit. */
function summarize(graph: BotMemoryGraph, kind: Kind, matched: ReadonlySet<string>, zh: boolean) {
  const hits = graph.nodes.filter(node => node.kind === kind && matched.has(node.id));
  const count = (test: (n: BotMemoryGraphNode) => boolean) => hits.reduce((n, hit) => n + Number(test(hit)), 0);
  const pending = count(n => n.status === 'pending'), failed = count(n => n.status === 'failed');
  const total = hits.length;
  const field = (cn: string, en: string, n: number) => (zh ? cn : en) + ' ' + n;
  const main = field(...kinds[kind], total);
  let parts: string[];
  if (kind === 'note') parts = diarySummary(hits, zh);
  else if (kind === 'recent') parts = [field('调用', 'Calls', total),
    recentSummary(hits.flatMap(n => n.recent ?? []), zh), pending ? field('等待中', 'Pending', pending) : ''];
  else if (kind === 'tool') parts = [main, field('主动追溯', 'Trace calls', count(n => n.title === '主动追溯')), field('失败', 'Failed', failed)];
  else if (kind === 'dream') {
    const candidates = count(n => n.title === '梦境候选');
    parts = [field('梦境', 'Dreams', total - candidates), field('候选', 'Candidates', candidates)];
  } else if (kind === 'write') {
    // An OK tool response alone is not proof that a diary was saved.
    const notes = new Set(graph.nodes.filter(n => n.kind === 'note').map(n => n.id));
    const linked = new Set(graph.edges.filter(e => e.kind === 'written' && notes.has(e.to)).map(e => e.from));
    const confirmed = count(n => n.status === 'ok' && linked.has(n.id));
    const unknown = total - confirmed - pending - failed;
    parts = [main, field('已核实', 'Verified', confirmed), field('待确认', 'Pending', pending)];
    if (failed) parts.push(field('失败', 'Failed', failed));
    if (unknown) parts.push(field('未核实', 'Unverified', unknown));
  } else if (kind === 'review') parts = [field('已应用', 'Applied', count(n => n.status === 'ok')),
    field('待审阅', 'Pending', pending), field('已拒绝', 'Rejected', count(n => n.status === 'unavailable'))];
  else if (kind === 'growth') parts = [main, field('经历日记', 'Journals', count(n => n.title === '经历日记')),
    field('每日回顾', 'Daily reviews', count(n => n.title === '每日回顾'))];
  else if (kind === 'suggestion') parts = [main, field('已提出', 'Proposed', count(n => n.status === 'ok')),
    field('待确认', 'Pending', pending)];
  else if (kind === 'tag') {
    const notes = new Set(graph.edges.filter(e => e.kind === 'tagged' && matched.has(e.to)).map(e => e.from));
    parts = [main, field('关联日记', 'Linked entries', notes.size)];
  } else if (kind === 'message') parts = [main, dateLabel(hits[0]!) ?? ''];
  else {
    const totalItems = hits.reduce((sum, n) => sum + (n.count ?? 0), 0);
    parts = [kinds[kind][zh ? 0 : 1], field('记录', 'Records', totalItems)];
  }
  return parts.filter(Boolean).join(' · ');
}

/** Keep the actual paths to selected entries. Each search tree and each
 * retained ancestor is visited once, even in a long chain with cycles. */
export function focusMemoryGraph(graph: BotMemoryGraph, matched: ReadonlySet<string>): BotMemoryGraph {
  type Step = { id: string; via?: string };
  type Links = Map<string, Step[]>;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const historical: Links = new Map(), adjacent: Links = new Map();
  const keep = new Set([graph.root]);
  const targets = new Set(matched);
  const add = (map: Links, a: string, id: string, via?: string) => {
    const group = map.get(a);
    if (group) group.push({ id, via }); else map.set(a, [{ id, via }]);
  };
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (!from || !to || from.id === to.id || edge.kind === 'followed' || (edge.via && !nodes.has(edge.via))) continue;
    add(adjacent, from.id, to.id, edge.via); add(adjacent, to.id, from.id, edge.via);
    if (from.kind !== 'trace' && to.kind !== 'trace' && edge.via !== 'trace') add(historical, from.id, to.id, edge.via);
    // Keep a matching step's immediate evidence. Only the actual matches
    // expand this way, so a shared note never pulls in unrelated branches.
    if (matched.has(from.id) && from.kind !== 'message' && from.kind !== 'note' &&
        to.kind === 'note' && edge.kind !== 'related') targets.add(to.id);
    if (matched.has(to.id) && from.kind === 'note' && (to.kind === 'dream' || to.kind === 'tag' ||
        to.kind === 'review' || edge.kind === 'expanded')) targets.add(from.id);
    if (edge.via && matched.has(to.id)) targets.add(edge.via);
    // A diary can be both an original hit and a hit from a fresh trace.
    if (from.kind === 'trace' && matched.has(to.id) && to.id !== graph.root) targets.add(from.id);
  }
  const parent = new Map<string, Step>([[graph.root, { id: graph.root }]]);
  function walk(links: Links) {
    const queue = [...parent.keys()];
    for (const id of queue) {
      for (const next of links.get(id) ?? []) {
        if (parent.has(next.id)) continue;
        parent.set(next.id, { id, via: next.via }); queue.push(next.id);
      }
    }
  }
  // Prefer provenance over call order. A reverse edge can still be a valid
  // path to an entry that has no outgoing route from the message.
  walk(historical);
  if (parent.size < nodes.size) walk(adjacent);
  for (const id of targets) {
    let next: string | undefined = id;
    while (next !== undefined && nodes.has(next) && !keep.has(next)) {
      keep.add(next);
      const step: Step | undefined = parent.get(next);
      if (step?.via) targets.add(step.via);
      next = step?.id;
    }
  }
  return { ...graph, nodes: graph.nodes.filter(node => keep.has(node.id)),
    edges: graph.edges.filter(edge => keep.has(edge.from) && keep.has(edge.to) && (!edge.via || keep.has(edge.via))) };
}

export function useMessageMemoryFilter(graph: BotMemoryGraph | undefined, zh: boolean, selectedId: string, pick: (id: string) => void): Result {
  const [state, set] = useState<Filter>(() => ({ ...initial, graph }));
  // A newly authorized graph, including a refreshed trace, starts unfiltered.
  const filter = graph === state.graph ? state : { ...initial, graph };
  if (filter !== state) set(filter);
  const { kind, expanded, focus } = filter;
  const needle = keywords(filter.text);
  const active = !!(needle || kind);
  const index = useMemo(() => graph && indexMemoryGraph(graph), [graph]);
  const { matched, ids, positions } = useMemo(() => search(index, needle, kind), [index, needle, kind]);
  const filtered = useMemo(() => active && focus && graph ? focusMemoryGraph(graph, matched) : graph, [graph, active, focus, matched]);
  const summary = useMemo(() => graph && kind && matched.size ? summarize(graph, kind, matched, zh) : '', [graph, kind, matched, zh]);
  if (!index || !graph || !filtered) return { controls: null, filtered, active, matched };
  const position = positions.get(selectedId);
  const retained = filtered.nodes.length - matched.size;
  const reset = () => set({ ...initial, graph, expanded });
  const move = (step: 1 | -1) => {
    if (ids.length) pick(ids[((position ?? (step > 0 ? -1 : 0)) + step + ids.length) % ids.length]!);
  };
  const all = zh ? '全部' : 'All';
  const categories = zh ? '分类摘要' : 'Categories';
  const placeholder = zh ? '搜线索、片段、标签或日期' : 'Search clues, excerpts, tags or dates';
  const hint = zh ? '多个关键词用空格分隔。回车定位下一项，Shift + 回车定位上一项。' :
    'Separate terms with spaces. Press Enter for the next match or Shift + Enter for the previous match.';
  const next = zh ? '下一处匹配' : 'Next match', previous = zh ? '上一处匹配' : 'Previous match';
  const resetLabel = zh ? '重置筛选' : 'Reset filters';
  const only = zh ? '仅看匹配' : 'Matches only';
  const controls = <section className="bmm-filter" aria-label={zh ? '图内筛选' : 'Filter memory graph'}>
    <div className="bmm-filter-row">
      <button type="button" className="bmm-filter-expand" aria-label={categories} title={categories} aria-expanded={expanded}
        onClick={() => set({ ...filter, expanded: !expanded })}>
        <BotIcon name="list" /><span>{kind ? kinds[kind][zh ? 0 : 1] : (zh ? '分类' : 'Types')}</span><BotIcon name="chevron-down" />
      </button>
      <label className="bmm-filter-input" title={hint}>
        <BotIcon name="search" />
        <input type="search" aria-label={zh ? '图内搜索' : 'Search memory graph'} maxLength={180}
          autoComplete="off" spellCheck={false} placeholder={placeholder} value={filter.text}
          onChange={e => set({ ...filter, text: e.target.value, focus: focus && !!(kind || keywords(e.target.value)) })}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); move(e.shiftKey ? -1 : 1); }
            if (e.key === 'Escape' && (active || filter.text)) { e.preventDefault(); e.stopPropagation(); reset(); }
          }}/>
      </label>
      {active && <div className="bmm-filter-nav">
        <span role="status" aria-live="polite">
          {!ids.length ? (zh ? '无匹配' : 'No matches') : position === undefined ? (zh ? '匹配 ' + ids.length : ids.length + ' found') : position + 1 + ' / ' + ids.length}
        </span>
        <button type="button" aria-label={previous} title={previous} disabled={!ids.length} onClick={() => move(-1)}><BotIcon name="chevron-left" /></button>
        <button type="button" aria-label={next} title={next} disabled={!ids.length} onClick={() => move(1)}><BotIcon name="chevron-right" /></button>
      </div>}
      <button type="button" className="bmm-filter-focus" aria-pressed={active && focus} disabled={!active}
        onClick={() => set({ ...filter, focus: !focus })}>{only}</button>
      <button type="button" className="bmm-filter-reset" title={resetLabel} aria-label={resetLabel}
        disabled={!filter.text && !kind} onClick={reset}><BotIcon name="replay" /></button>
    </div>
    {expanded && <div className="bmm-filter-types" role="group" aria-label={categories}>
      <button type="button" aria-pressed={!kind} onClick={() => set({ ...filter, kind: undefined, focus: !!needle && focus })}>
        {all}<span>{graph.nodes.length}</span></button>
      {order.map(key => {
        const item = index.counts.get(key);
        if (!item) return null;
        const label = kinds[key][zh ? 0 : 1];
        return <button key={key} type="button" aria-label={label} title={label + ' · ' + item.count} data-tone={item.color}
          aria-pressed={kind === key} onClick={() => set({ ...filter, kind: kind === key ? undefined : key, focus: key !== kind || (!!needle && focus) })}>
          <i aria-hidden="true" />{label}<span>{item.count}</span>
        </button>;
      })}
    </div>}
    {summary ? <p className="bmm-filter-summary" title={summary}><span>{summary}</span>
      {focus && retained > 0 && <small>{(zh ? '路径和证据 +' : 'Paths and evidence +') + retained}</small>}
    </p> : active && focus && <p className="bmm-filter-note" data-found={!!ids.length}>
      {ids.length ? zh ? '匹配 ' + ids.length + ' 个节点，另保留 ' + retained + ' 个路径和证据节点。' :
        ids.length + ' matched · ' + retained + ' path and evidence nodes retained.' :
        zh ? '未找到匹配项。保留原消息，可换词或重置筛选。' : 'Showing the original message. Try another term or reset filters.'}
    </p>}
  </section>;
  return { controls, filtered, matched, active, clearFocus: () => set({ ...filter, focus: false }) };
}
