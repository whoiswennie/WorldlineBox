import { useMemo, useState } from 'react';
import { BotIcon } from './BotIcon';
import { dateLabel, short, title, type Cell, type Plan, type Selection } from './bot-memory-graph-layout';
import { citationText, sourceName } from './bot-memory-evidence';
import { useMemoryRows } from './useMemoryRows';

// Only a direct, successful retrieval/read is a hit. Graph reachability also
// includes writes, catalogues, growth and shared tags, which are not hits.
export function sourceRecord(cell: Cell) {
  const sources = new Set<Cell>(), related = new Set<Cell>();
  let fresh = false;
  for (const link of cell.links) {
    const { start, end, live, kind } = link;
    if (end !== cell) continue;
    if (live) {
      if (start.node.kind === 'trace' && kind === 'retrieved') fresh = true;
      continue;
    }
    const n = start.node;
    if (n.status && n.status !== 'ok') continue;
    if ((kind === 'retrieved' || kind === 'queried') && (['passive','thread','window'].includes(n.kind)
      || n.kind === 'tool' && n.activity !== 'catalog' && n.activity !== 'receipt' && n.tool !== 'persona_grow')) sources.add(start);
    else if (kind === 'written' || n.activity === 'catalog' || n.activity === 'receipt') related.add(start);
  }
  const group = sources.size ? fresh ? 'both' : 'past' : fresh ? 'new' : 'related';
  return { cell, group, sources: [...sources], related: [...related] } as const;
}
type RecordRow = ReturnType<typeof sourceRecord>;
const groupNames = {
  both: ['两次都有', 'Both'], new: ['仅补查', 'New trace only'], past: ['仅当时', 'Original only'],
  related: ['其他关联', 'Related'], all: ['全部来源', 'All sources'], repeated: ['多次命中', 'Multiple steps'],
};
type Group = keyof typeof groupNames;
const height = 126;

function SourceItem({ row, zh, active, pick, timeline, compare }: {
  row: RecordRow; zh: boolean; active: boolean; pick(id: string): void; timeline(id: string): void; compare: boolean;
}) {
  const { cell: { node }, sources, related, group } = row;
  const lang = zh ? 0 : 1;
  const paths = sources.length ? sources : related;
  const old = node.citations?.find(c => citationText(node, c));
  const snippet = group === 'new' ? node.traceHits?.[0]?.excerpt : old && citationText(node, old);
  const label = compare || group === 'related' ? groupNames[group][lang] : sources.length > 1
    ? (zh ? sources.length + ' 个步骤命中' : sources.length + ' steps') : zh ? '当时命中' : 'Original hit';
  return <article data-tone={group === 'new' ? 'live' : group === 'both' ? 'iris' : group === 'related' ? 'slate' : 'blue'}
    data-selected={active}>
    <button type="button" className="bms-open" aria-pressed={active} onClick={() => pick(node.id)}>
      <span className="bms-title"><BotIcon name="journal" /><strong>{title(node, zh)}</strong>
        <time>{dateLabel(node)}</time><b>{label}</b>
      </span>
      <span className="bms-preview">{!snippet && node.excerpt && (zh ? '日记摘要 · ' : 'Entry preview · ')}
        {snippet || node.excerpt || (zh ? '未留存片段' : 'No excerpt saved')}</span>
    </button>
    <div className="bms-path">
      {paths.slice(0, 2).map(({ node: step }) =>
        <button key={step.id} type="button" onClick={() => timeline(step.id)} title={step.query || sourceName(step, zh)}>
          <BotIcon name="history" /><span>{sourceName(step, zh)}{step.query && ' · ' + short(step.query, 30)}</span>
        </button>)}
      {paths.length > 2 && <button type="button" onClick={() => pick(node.id)}>+{paths.length - 2}</button>}
      {(group === 'both' || group === 'new') && <button type="button" data-tone="live" onClick={() => {
        const trace = row.cell.links.find(link => link.start.node.kind === 'trace');
        if (trace) timeline(trace.start.node.id);
      }}><BotIcon name="search" />{zh ? '本次补查' : 'New trace'}</button>}
      <button type="button" className="bms-source" onClick={() => pick(node.id)}>
        {zh ? '查看依据' : 'Evidence'}<BotIcon name="chevron-right" /></button>
    </div>
  </article>;
}

type Props = Selection & { evidence: Plan; compare: boolean; timeline(id: string): void };
export function BotMemorySources({ plan, selected, evidence, compare, timeline, pick, zh, matched }: Props) {
  const [choice, choose] = useState<{ group: Group; plan: Plan }>();
  const options: Group[] = compare ? ['all','both','new','past','related'] : ['all','repeated','related'];
  const grouped = useMemo(() => {
    const groups: Record<Group, RecordRow[]> = { all: [], both: [], new: [], past: [], related: [], repeated: [] };
    let recent: string | undefined;
    for (const { node } of plan.cells.values()) {
      if (node.kind === 'recent' && (!matched || matched.has(node.id))) recent ??= node.id;
      if (node.kind !== 'note') continue;
      const row = sourceRecord(evidence.cells.get(node.id)!);
      groups[row.group].push(row);
      if (row.sources.length > 1) groups.repeated.push(row);
    }
    groups.all = [...groups.both, ...groups.new, ...groups.past, ...groups.related];
    if (matched) groups.all.sort((a,b) => Number(matched.has(b.cell.node.id)) - Number(matched.has(a.cell.node.id)));
    return { ...groups, recent };
  }, [plan, evidence, matched]);
  const group = choice?.plan === plan && (!matched?.has(selected.node.id) || selected.node.kind !== 'note' ||
    grouped[choice.group].some(row => row.cell.node.id === selected.node.id)) ? choice.group : 'all';
  const rows = grouped[group], recent = selected.node.kind === 'recent' && (!matched || matched.has(selected.node.id))
    ? selected.node.id : grouped.recent;
  const index = useMemo(() => rows.findIndex(row => row.cell.node.id === selected.node.id), [rows, selected]);
  const { viewport, window } = useMemoryRows(index, height, rows);
  return <section className="bmm-timeview bms-view" aria-label={zh ? '日记来源对照' : 'Journal sources'}>
    <div className="bmm-time-tabs">
      {options.map(key => (key !== 'related' || !!grouped.related.length) && <button key={key} type="button" aria-pressed={group === key}
        aria-label={groupNames[key][zh ? 0 : 1]} disabled={!grouped[key].length} onClick={() => {
          choose({ group: key, plan }); pick(grouped[key][0]!.cell.node.id);
        }}>{groupNames[key][zh ? 0 : 1]} <small>{grouped[key].length}</small></button>)}
    </div>
    <div ref={viewport} className="bmm-scroll" tabIndex={0} onKeyDown={event => {
      const target = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : undefined;
      if (target !== undefined && rows[target]) {
        event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); pick(rows[target].cell.node.id);
      }
    }}>
      {!rows.length && <p className="bms-empty">{zh ? '当前范围没有可核对的日记。' : 'No journal sources in this view.'}
        {recent ? <button type="button" onClick={() => timeline(recent)}>
          <BotIcon name="clock" />{zh ? '在时间线查看近期经历' : 'See recent activity in the timeline'}
        </button> : zh ? '可在时间线查看其他记录。' : ' See Timeline for other records.'}</p>}
      <ol className="bmm-virtual bms-list" style={{ height: rows.length * height }}>
        {rows.slice(window.first, window.first + window.length).map((row, offset) =>
          <li key={row.cell.node.id} aria-posinset={window.first + offset + 1} aria-setsize={rows.length}
            data-match={matched?.has(row.cell.node.id)} style={{ top: (window.first + offset) * height, height }}>
            <SourceItem row={row} active={selected.node.id === row.cell.node.id} zh={zh} pick={pick} timeline={timeline} compare={compare} />
          </li>)}
      </ol>
    </div>
  </section>;
}
