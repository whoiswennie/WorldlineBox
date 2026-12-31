import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotCompanion, BotExecution, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { executionHistory } from '../../shared/companion-execution-history';
import { BotExecutionHistory } from './BotExecutionHistory';
import type { BotMemoryGraph } from '../../shared/companion-memory-graph';
import type { BotDshContextEntry, BotDshContextTimeline as BotDshContextTimelineData } from '../../shared/companion-native-context';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { arrange, title, tone, short, dateLabel, edgeNames, isQueryStep, kinds, statuses,
  type Cell, type Point, type Link, type Selection } from './bot-memory-graph-layout';
import { BotMessageMemoryCanvas, MemoryTimeline } from './BotMessageMemoryCanvas';
import { BotDshContextDetails, BotDshContextTimeline } from './BotDshContextTimeline';
import { useMessageMemoryFilter } from './BotMemoryGraphFilter';
import { BotMemoryTree } from './BotMemoryTree';
import { BotMemoryQueryResults } from './BotMemoryQueryResults';
import { BotMemorySources, sourceRecord } from './BotMemorySources';
import { citationText, evidenceSummary, periodSources, periodStates, recentLabels, recentRange, returnedNotes } from './bot-memory-evidence';
import './bot-message-memory-panel.css';

export type MessageMemoryTab = 'archive' | 'learning' | 'recall' | 'riverFix' | 'maintenance';
type Props = {
  api: WorldlineBoxBotApi;
  conversationId: string;
  messageId: string;
  companions: readonly BotCompanion[];
  initialCompanionId?: string;
  showPresence?: boolean;
  executionFor?(replyId: string, ownerId: string): BotExecution | undefined;
  locale: 'zh-CN' | 'en';
  onClose(): void;
  onOpenMemory(companionId: string, tab?: MessageMemoryTab, noteId?: string, query?: string): void;
};
function branchPath({ start: a, end: b }: Link) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const bend = Math.min(.18, 44 / Math.max(1, Math.hypot(dx, dy))) * (a.index % 2 ? 1 : -1);
  return `M${a.x} ${a.y} C${a.x + .36 * dx - dy * bend} ${a.y + .36 * dy + dx * bend} ${b.x - .34 * dx - dy * bend} ${b.y - .34 * dy + dx * bend} ${b.x} ${b.y}`;
}
function membrane(cell: Cell) {
  const points = Array.from({ length: 9 }, (_, n) => {
    const a = n * Math.PI * 2 / 9, r = cell.radius * (1.08 + .13 * Math.sin(3 * a + cell.index) + .06 * Math.cos(2 * a));
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  });
  const mid = (a: Point, b: Point) => `${(a.x + b.x) / 2} ${(a.y + b.y) / 2}`;
  return 'M' + mid(points.at(-1)!, points[0]!) + points.map((p, i) =>
    ` Q${p.x} ${p.y} ${mid(p, points[(i + 1) % points.length]!)}`).join('') + ' Z';
}

// Keep the label size independent of zoom. Prioritize the focused branch and
// place each caption around the actual screen-space footprint of every cell.
function captions(cells: Cell[], focus: Cell, related: Set<Cell>, scale: number, glyph: number, zh: boolean,
  frame: Point & { width: number; height: number }) {
  const output = new Map<Cell, Point & { text: string }>();
  const occupied = cells.map(c => ({ x: c.x * scale, y: c.y * scale, w: c.radius * glyph * scale + 3, h: c.radius * glyph * scale + 3 }));
  const prioritized = new Set([focus, ...related, ...cells]);
  for (const cell of prioritized) {
    if (scale < .7 && cells.length > 20 && !related.has(cell) && cell.node.kind !== 'message') continue;
    const text = short((cell.node.seq ? '#' + cell.node.seq + ' ' : '') + title(cell.node, zh), scale < .75 ? 12 : 16);
    const w = Array.from(text).reduce((n, c) => n + (c.codePointAt(0)! > 255 ? 6.8 : 3.9), 3);
    const r = cell.radius * glyph * scale;
    const px = (cell.x - frame.x) * scale, py = (cell.y - frame.y) * scale;
    const shift = Math.max(w + 4 - frame.width / 2 - px, Math.min(frame.width / 2 - w - 4 - px, 0));
    const positions = [[shift, r + 14], [shift, -r - 14], [r + w + 6, 0], [-r - w - 6, 0]] as const;
    const safe = positions.find(([dx, dy]) => Math.abs(px + dx) + w + 3 < frame.width / 2 && Math.abs(py + dy) + 10 < frame.height / 2
      && occupied.every(rect => Math.abs(cell.x * scale + dx - rect.x) >= rect.w + w || Math.abs(cell.y * scale + dy - rect.y) >= rect.h + 9));
    if (!safe) continue;
    const [dx, dy] = safe;
    output.set(cell, { x: dx / scale, y: dy / scale, text });
    occupied.push({ x: cell.x * scale + dx, y: cell.y * scale + dy, w, h: 9 });
  }
  return output;
}

type View = Point & { scale: number; target: Cell };
function GraphView({ plan, selected, pick, zh, matched }: Selection) {
  const [viewport, setViewport] = useState({ width: 760, height: 520 });
  const [hover, setHover] = useState<Cell>();
  const [camera, setCamera] = useState<View>();
  const moving = useRef<View | undefined>(undefined), frame = useRef(0);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; start: Point & { scale: number } } | undefined>(undefined);
  const dragged = useRef(false);
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width && entry.contentRect.height) {
        setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const fit = Math.min(1.28, viewport.width / plan.width, viewport.height / plan.height);
  const center = { x: plan.left + plan.width / 2, y: plan.top + plan.height / 2 };
  const current = camera?.target === selected ? camera
    : selected !== plan.root && plan.queue.length > 20 ? { ...selected, scale: Math.max(.95, fit) } : { ...center, scale: fit };
  const { x, y, scale } = current;
  const width = viewport.width / scale, height = viewport.height / scale;
  const cancel = () => {
    cancelAnimationFrame(frame.current); frame.current = 0;
    clearTimeout(idle.current); moving.current = undefined;
  };
  useLayoutEffect(() => () => { drag.current = undefined; cancel(); }, [selected, viewport]);
  const settle = (next?: View) => {
    const target = next ?? moving.current;
    cancel();
    if (target) setCamera(target);
  };
  // A gesture only changes the SVG viewport. React computes captions and
  // cell footprints once more when it settles, never on every pointer event.
  const move = (next: View) => {
    moving.current = next;
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const pending = moving.current;
      if (!pending) return;
      const w = viewport.width / pending.scale, h = viewport.height / pending.scale;
      svg.current?.setAttribute('viewBox', [pending.x - w / 2, pending.y - h / 2, w, h].join(' '));
    });
    clearTimeout(idle.current);
    idle.current = setTimeout(() => settle(), 105);
  };
  const zoom = (factor: number, cursor?: Point) => {
    const start = moving.current ?? current;
    const next = Math.min(6, Math.max(Math.min(fit, .25) * .4, start.scale * factor));
    const delta = 1 / start.scale - 1 / next;
    const value = { x: start.x + (cursor?.x ?? 0) * delta, y: start.y + (cursor?.y ?? 0) * delta, scale: next, target: selected };
    if (cursor) move(value); else settle(value);
  };
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const rect = svg.current!.getBoundingClientRect();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
    zoom(Math.exp(Math.max(-.5, Math.min(.5, -delta * .002))), {
      x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2,
    });
  });
  useEffect(() => {
    const el = svg.current;
    const handle = (e: WheelEvent) => wheel(e);
    el?.addEventListener('wheel', handle, { passive: false });
    return () => el?.removeEventListener('wheel', handle);
  }, []);
  const focus = hover ?? selected;
  const related = new Set([focus]);
  for (const { start, end, kind } of focus.links) {
    if (kind === 'followed') continue;
    if (start === focus) related.add(end);
    if (end === focus) related.add(start);
  }
  const glyph = Math.min(1.27, Math.max(1, .7 / scale));
  const labels = captions(plan.queue, focus, related, scale, glyph, zh, { ...viewport, x, y });
  const select = (cell: Cell) => {
    setHover(undefined);
    const outside = Math.abs(cell.x - x) >= width / 2 - 60 || Math.abs(cell.y - y) >= height / 2 - 60;
    settle(outside || (scale < .6 && plan.queue.length > 20)
      ? { x: cell.x, y: cell.y, target: cell, scale: Math.max(.94, scale) } : { x, y, target: cell, scale });
    pick(cell.node.id);
  };
  return <div className="bmm-graph">
    <svg ref={svg} className="bmm-plane" role="group" aria-label={zh ? '消息记忆关系图' : 'Message memory graph'}
      viewBox={`${x - width / 2} ${y - height / 2} ${width} ${height}`}
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return;
        dragged.current = false;
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: moving.current ?? current };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        if (!dragged.current && Math.abs(d.x - e.clientX) + Math.abs(d.y - e.clientY) < 3) return;
        if (e.isTrusted && !dragged.current) e.currentTarget.setPointerCapture?.(e.pointerId);
        dragged.current = true;
        move({ x: d.start.x + (d.x - e.clientX) / d.start.scale,
          y: d.start.y + (d.y - e.clientY) / d.start.scale, target: selected, scale: d.start.scale });
      }}
      onLostPointerCapture={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}
      onPointerLeave={() => { if (!dragged.current) drag.current = undefined; }}
      onPointerUp={() => { drag.current = undefined; if (dragged.current) settle(); }}>
      <g aria-hidden="true" className="bmm-links" data-focused={focus !== plan.root}>
        {plan.links.map((link, i) => {
          const active = link.kind !== 'followed' && (link.start === focus || link.end === focus);
          return <path key={i} data-edge={link.kind} data-from={link.start.node.id} data-to={link.end.node.id}
            data-tone={link.live ? 'live' : tone(link.end.node)} data-live={link.live} data-active={active} d={branchPath(link)} />;
        })}
      </g>
      {plan.queue.map((cell, i) => {
        const { node, radius } = cell, chosen = cell === selected, newest = plan.fresh.has(cell) && !plan.then.has(cell);
        const text = title(node, zh), shape = membrane(cell), caption = labels.get(cell);
        const icon = node.kind === 'recent' ? 'clock' : node.kind === 'message' ? 'chat' : node.kind === 'trace' || node.kind === 'thread' ? 'history'
          : node.kind === 'note' ? 'journal' : node.kind === 'write' ? 'edit' : node.kind === 'suggestion' || tone(node) === 'growth' ? 'sparkles'
          : node.kind === 'tool' || node.kind === 'window' ? 'search' : 'memory';
        return <g key={node.id} role="button" data-cell={node.id} data-position={i} data-tone={newest ? 'live' : tone(node)}
          data-muted={focus !== plan.root && !related.has(cell)} data-match={matched?.has(node.id)}
          tabIndex={chosen ? 0 : -1} aria-pressed={chosen}
          aria-label={`${kinds[node.kind][zh ? 0 : 1]} · ${short(text, 58)}`} transform={`translate(${cell.x} ${cell.y})`}
          data-hover={hover === cell} onPointerMove={e => { if (!e.buttons && e.pointerType === 'mouse') setHover(cell); }}
          onPointerLeave={() => setHover(undefined)}
          onClick={event => { if (!dragged.current || event.detail === 0) select(cell); }} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(cell); return; }
            if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
            event.preventDefault();
            const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
            const index = (i + delta + plan.queue.length) % plan.queue.length;
            select(plan.queue[index]!);
            svg.current?.querySelector<SVGGElement>(`[data-position="${index}"]`)?.focus({ preventScroll: true });
          }}>
          <g transform={`scale(${glyph})`}>
            <circle r={Math.max(26, radius * 1.42)} fill="transparent" />
            <path className="bmm-halo" d={shape} transform="scale(1.38)" />
            <path className="bmm-cell" d={shape} />
            {node.kind === 'tag' ? <circle r={4} fill="currentColor" /> :
              <g transform={cell === plan.root ? 'translate(-12 -12) scale(1.33)' : 'translate(-9 -9)'}><BotIcon name={icon} /></g>}
          </g>
          {caption && <text x={caption.x} y={caption.y} textAnchor="middle" dominantBaseline="central"
            fontSize={12.5 / scale} strokeWidth={4 / scale}>{caption.text}</text>}
        </g>;
      })}
    </svg>
    <div className="bmm-zoom">
      <button type="button" aria-label={zh ? '缩小' : 'Zoom out'} onClick={() => zoom(.8)}><BotIcon name="minus" /></button>
      <button type="button" aria-label={zh ? '查看全图' : 'Fit graph'} onClick={() => settle({ ...center, target: selected, scale: fit })}><BotIcon name="frame" /></button>
      <button type="button" aria-label={zh ? '放大' : 'Zoom in'} onClick={() => zoom(1.25)}><BotIcon name="plus" /></button>
    </div>
    <button className="bmm-locate" type="button" onClick={() => settle({ x: selected.x, y: selected.y, target: selected, scale: Math.max(1, scale) })}>
      <BotIcon name="pin" /> {zh ? '定位选中项' : 'Locate selection'}
    </button>
  </div>;
}


const recentIcons = { chat: 'chat', screen: 'monitor', audio: 'volume', observation: 'eye', event: 'calendar' } as const;
function RecentDetails({ node, zh }: { node: Cell['node']; zh: boolean }) {
  const items = node.recent, range = recentRange(node), lang = zh ? 0 : 1;
  return <>
    {range && <p className="bmm-clue">{zh ? '涉及时段' : 'Time span'} · {range}</p>}
    {node.feedback === 'requested' && <p className="bmm-hint">{zh
      ? '这里只记录了申请，日记是否生成需另行核实。'
      : 'The request was submitted. Diary creation is still unconfirmed.'}</p>}
    {!!node.periods?.length && <ol className="bmm-recent">
      {node.periods.map((period, i) => <li key={i}>
        <BotIcon name={period.kind === 'conversation' ? 'chat' : 'monitor'} />
        <span>{periodSources[period.kind][lang]} · {periodStates[period.status][lang]}</span>
        <time dateTime={period.from}>{recentRange(period)}</time>
      </li>)}
    </ol>}
    {!!items?.length && <>
      <p className="bmm-hint">{zh ? '为保护隐私，只展示来源和时间。' : 'Only source and time are shown for privacy.'}</p>
      <ol className="bmm-recent">
        {[...items].sort((a,b) => Date.parse(a.date) - Date.parse(b.date)).map((item, i) => <li key={i}>
          <BotIcon name={recentIcons[item.kind]} />
          <span>{recentLabels[item.kind][lang]}
            {item.kind === 'chat' && item.role && (item.role === 'user' ? zh ? ' · 我' : ' · You' : zh ? ' · 伙伴' : ' · Companion')}
          </span>
          <time dateTime={item.date}>{dateLabel(item, true)}</time>
        </li>)}
      </ol>
    </>}
  </>;
}

function NodeDetails({ navigation, node, zh, query, open, compare, showPresence }: {
  navigation?: Selection; node: Cell['node']; zh: boolean;
  compare?: boolean; showPresence?: boolean;
  query: string; open: (tab: MessageMemoryTab, noteId?: string, query?: string) => void;
}) {
  const [limit, setLimit] = useState(5);
  const lang = zh ? 0 : 1;
  const links = navigation?.selected.links ?? [];
  const date = dateLabel(node, true), current = navigation && navigation.plan.fresh.has(navigation.selected);
  const past = navigation && (node.kind === 'note' ? sourceRecord(navigation.selected).sources.length > 0
    : navigation.plan.then.has(navigation.selected));
  const results = navigation && returnedNotes(navigation.selected);
  const feedback = evidenceSummary(node, zh, results?.size);
  const recordedQuery = node.kind === 'message' || node.kind === 'trace' ? node.query ?? query : node.query;
  const hasResults = !!navigation && !['foreign','unverified'].includes(node.feedback ?? '') && (!node.status || node.status === 'ok')
    && (isQueryStep(node) || ['trace','passive','thread','window'].includes(node.kind)
      || !!results?.size && ['tool','write'].includes(node.kind));
  const topic = node.kind === 'tag' ? node.title : node.query || query.trim();
  const hits = new Map<string, NonNullable<typeof node.traceHits>>();
  for (const hit of navigation ? node.traceHits ?? [] : []) {
    const excerpt = hit.excerpt.trim();
    if (!excerpt) continue;
    const list = hits.get(excerpt);
    if (list) list.push(hit); else hits.set(excerpt, [hit]);
  }
  const repeated = node.excerpt && hits.has(node.excerpt.trim());
  const heading = title(node, zh);
  const caption = node.kind === 'trace' ? zh ? '补查结果' : 'Trace results'
    : kinds[node.kind][lang] === heading ? zh ? '本轮步骤' : 'Turn activity' : kinds[node.kind][lang];
  const hint = tone(node) === 'growth'
    ? zh ? '这项记录与本轮记忆有关，发生时间以记录日期为准。' : 'This reflection is linked to this turn. Check its date to see when it happened.'
    : node.activity === 'catalog'
    ? zh ? '这次操作返回了日记目录。伙伴实际打开了哪些日记，可以在时间线中查看。' : 'This call listed entries. The timeline records which entries were opened.'
    : node.kind === 'tool' && (node.activity === 'receipt' || node.title === '记忆回执')
    ? zh ? '旧版回执只能核验当前日记，未保留当时的版本或调用类型。' : 'This older receipt can verify only the current entry. Its original version or tool type is missing.'
    : node.status === 'pending' && (node.kind === 'write' || node.kind === 'suggestion')
    ? zh ? '当时的调用尚未确认。请在工作台核对当前状态。' : 'The action was pending at the time. Check its current state in the workspace.'
    : node.kind === 'suggestion' && node.status === 'ok'
    ? zh ? '当时已提出建议。是否发布请在语义校准中核对。' : 'A change was proposed. Check Calibration to see whether it was published.'
    : undefined;
  return <aside className="bmm-details" aria-label={zh ? '节点详情' : 'Node details'} data-tone={current && !past ? 'live' : tone(node)}>
    <div className="bmm-info">
      <div className="bmm-kind"><span>{caption}</span>
        {node.seq !== undefined && <b>#{node.seq}</b>}
        {node.archived && <b>{zh ? '已归档' : 'Archived'}</b>}
        {current && node.kind !== 'trace' && <b>{past ? zh ? '两次均命中' : 'Both traces' : zh ? '现在补查' : 'New trace'}</b>}
        {node.status === 'ok' && node.kind === 'suggestion' && <b>{zh ? '已建议' : 'Proposed'}</b>}
        {node.status && node.status !== 'ok' && <b>{node.kind === 'recent' ? feedback : node.status === 'pending' && hint
          ? zh ? '当时待确认' : 'Pending at the time' : node.kind === 'review' && node.status === 'unavailable'
          ? zh ? '已拒绝' : 'Rejected' : statuses[node.status][lang]}</b>}
      </div>
      <h3>{short(heading, 85)}</h3>
      <div className="bmm-facts">
        {date && <time dateTime={node.date}>{date}</time>}
        {node.tool && <code>{node.tool}</code>}
        {feedback && node.kind !== 'note' && node.kind !== 'suggestion' && (!node.status || node.status === 'ok') && <span>{feedback}</span>}
        {node.score !== undefined && Number.isFinite(node.score) && <span>{zh ? '原始分数' : 'Score'} {node.score}</span>}
      </div>
      {hint && <p className="bmm-hint">{hint}</p>}
      {recordedQuery && <p className="bmm-clue">{node.queryPartial ? zh ? '部分检索线索' : 'Partial query'
        : node.kind === 'message' ? zh ? '本轮问题' : 'Question' : zh ? '检索线索' : 'Query'} · {recordedQuery}</p>}
      {node.kind === 'context' && <p className="bmm-hint">{zh
        ? '系统参考用于准备本轮上下文，提示词正文不在这里展示。'
        : 'System context was prepared for this turn. Private instructions stay hidden.'}</p>}
      {node.kind === 'recent' && <RecentDetails node={node} zh={zh} />}
      {node.kind === 'recent' && node.operation === 'organize' && showPresence &&
        (node.feedback === 'requested' || node.status === 'pending') &&
        <button type="button" className="bmm-go" onClick={() => open('learning')}>
          <BotIcon name="history" />{zh ? '查看日常经历' : 'Open experiences'}<BotIcon name="arrow" />
        </button>}
      {(node.kind === 'history' || node.tool === 'memory_history' || node.tool === 'memory_read') &&
        !node.previews?.length && !!node.count && !['foreign','unverified'].includes(node.feedback ?? '') &&
        <p className="bmm-hint">{zh ? '仅留存数量，无法核对当时的原话。' : 'Only a count remains. No messages can be verified.'}</p>}
      {!!node.previews?.length && <div className="bmm-previews">
        {node.previews.map((item, i) => <div key={i}>
          <small>{item.role === 'user' ? zh ? '我' : 'You' : zh ? '伙伴' : 'Companion'} {item.date && dateLabel(item, true)}</small>
          <p>{item.excerpt}</p></div>)}
        {node.count !== undefined && node.count > node.previews.length && <small>{zh ? '可核对 ' : 'Verified '}{node.previews.length} / {node.count}</small>}
      </div>}
      {navigation && hasResults && <div className="bmm-returned">
        <h4>{node.kind === 'trace' ? zh ? '本次补查结果' : 'New results' : node.kind === 'write' ? zh ? '写入记录' : 'Saved entries'
          : node.activity === 'catalog' ? zh ? '返回的目录' : 'Directory' : zh ? '当时的结果' : 'Original results'}</h4>
        <BotMemoryQueryResults key={node.id} step={node} zh={zh} notes={results ?? []}
          openNote={note => note.noteId && !note.archived ? open('archive', note.noteId) : navigation.pick(note.id)} />
      </div>}
      {navigation && !hasResults && node.kind === 'tool' && node.status === 'ok' && !node.feedback &&
        !node.previews?.length && node.count === undefined && !hint && <p className="bmm-hint">{zh
          ? '已记录调用状态，没有可核对的返回片段。' : 'Status recorded. No verifiable output excerpt.'}</p>}
      {!!node.tags?.length && <div className="bmm-tags">{node.tags.slice(0, 6).map((tag, i) =>
        <span key={i}>{short(tag, 32)}</span>)}</div>}
      {node.excerpt && !repeated && <details className="bmm-excerpt" open={compare}><summary>{hits.size
        ? zh ? '原记录摘要' : 'Original summary' : zh ? '查看片段' : 'Read excerpt'}</summary><p>{node.excerpt}</p></details>}
      {!!hits.size && <details className="bmm-excerpt bmm-cites bmm-hits" open={compare} data-tone="live">
        <summary>{zh ? '本次追溯片段' : 'New trace excerpts'} · {hits.size}</summary>
        {[...hits].map(([excerpt, rows], i) => <div key={i}>
          {past && excerpt === node.excerpt?.trim() && <strong>{zh ? '与原记录相同' : 'Same as the original'}</strong>}
          {rows.map((hit, j) => <span key={j}>
            {hit.probeOrder !== undefined && (zh ? '入选次序 #' : 'Selection order #') + hit.probeOrder}
            {hit.probeOrder !== undefined && hit.score !== undefined && ' · '}
            {hit.score !== undefined && (zh ? '得分 ' : 'Score ') + hit.score}
          </span>)}
          <p>{excerpt}</p>
        </div>)}
      </details>}
      {!!node.citations?.length && <details className="bmm-excerpt bmm-cites" open={compare}>
        <summary>{zh ? '召回依据' : 'Retrieval evidence'} · {node.citations.length}</summary>
        {node.citations.map((item, index) => <div key={index}>
          <strong>{kinds[item.kind][lang]}{item.seq !== undefined && ` #${item.seq}`}
            {item.rank !== undefined && (item.seq === undefined ? ` #${item.rank}` : (zh ? ' · 排名 #' : ' · Rank #') + item.rank)}
            {item.channel && ` · ${item.channel}`}</strong>
          {item.probeOrder !== undefined && <span>{zh ? '入选次序' : 'Selection order'} #{item.probeOrder}</span>}
          {item.score !== undefined && <span>{zh ? '得分' : 'Score'} {item.score}</span>}
          {item.originalScore !== undefined && <span>{zh ? '原始得分' : 'Original score'} {item.originalScore}</span>}
          {item.bm25Score !== undefined && <span>BM25 {item.bm25Score}</span>}
          {!!item.matchedTags?.length && <span>{zh ? '匹配标签' : 'Matched tags'} · {item.matchedTags.join(' · ')}</span>}
          {citationText(node, item) && citationText(node, item)?.trim() !== node.excerpt?.trim() && <p>{citationText(node, item)}</p>}
        </div>)}
      </details>}
      {node.noteId && !node.archived && <button type="button" className="bmm-go" onClick={() => open('archive', node.noteId)}>
        <BotIcon name="journal" />{zh ? '打开日记' : 'Open entry'}<BotIcon name="arrow" /></button>}
    </div>
    {navigation && !!links.length && <div className="bmm-neighbors">
      <h4>{zh ? '直接关联' : 'Direct connections'} <span>{links.length}</span></h4>
      {links.slice(0, limit).map(({ start, end, kind, live, via }, i) => {
        const other = (start === navigation.selected ? end : start).node;
        const source = via && navigation.plan.cells.get(via)?.node;
        return <button key={i} type="button" data-tone={live ? 'live' : tone(other)} onClick={() => navigation.pick(other.id)}>
          <i /><span>{other.seq ? '#' + other.seq + ' ' : ''}{short(title(other, zh), 42)}</span>
          <small>{start === navigation.selected ? '→ ' : '← '}{edgeNames[kind][lang]}{source && ' · ' + (source.seq ? '#' + source.seq : short(title(source, zh), 14))}</small>
        </button>;
      })}
      {links.length > limit && <button type="button" onClick={() => setLimit(limit + 10)}>{zh ? '更多关联' : 'More connections'} · {links.length - limit}</button>}
    </div>}
    <div className="bmm-actions">
      <h4>{zh ? '管理记忆' : 'Manage memory'}</h4>
      <button type="button" onClick={() => open('recall', undefined, topic)}><BotIcon name="search" />{zh ? '召回试查' : 'Try recall'}</button>
      <button type="button" onClick={() => open('riverFix', undefined, topic)}><BotIcon name="exchange" />{zh ? '语义校准' : 'Calibration'}</button>
      <button type="button" onClick={() => open('maintenance')}><BotIcon name="sparkles" />{zh ? '整理与梦境' : 'Organize'}</button>
      <button type="button" onClick={() => open('archive')}><BotIcon name="journal" />{zh ? '日记目录' : 'Journal'}</button>
    </div>
  </aside>;
}

function checkedGraph(value: unknown): BotMemoryGraph {
  const graph = value as BotMemoryGraph;
  const dsh = graph?.dshContext;
  const dshInvalid = dsh !== undefined && (!dsh || dsh.source !== 'dsh-native-context' || typeof dsh.sessionId !== 'string'
    || !['ready', 'empty', 'unavailable'].includes(dsh.state) || typeof dsh.sampledAt !== 'string' || !Number.isFinite(Date.parse(dsh.sampledAt))
    || !Array.isArray(dsh.entries) || dsh.entries.length > 240 || !Number.isSafeInteger(dsh.totalEntries)
    || dsh.entries.some(item => {
      const entry = item as Partial<BotDshContextEntry>;
      return !entry || typeof entry.id !== 'string' || !Number.isSafeInteger(entry.sequence) || entry.at !== undefined && !Number.isFinite(Date.parse(entry.at))
        || !['system', 'user', 'assistant', 'tool', 'context', 'summary'].includes(entry.role ?? '')
        || !['message', 'system', 'daily-experience', 'topic-context', 'memory', 'tool', 'summary'].includes(entry.kind ?? '')
        || typeof entry.title !== 'string' || entry.title.length > 240 || typeof entry.text !== 'string' || entry.text.length > 14000
        || entry.source !== undefined && (typeof entry.source !== 'string' || entry.source.length > 200);
    }));
  if (!graph || typeof graph.revision !== 'string' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)
    || !graph.nodes.some(n => n?.id === graph.root && n.kind === 'message')
    || graph.nodes.some(n => !n || !Object.hasOwn(kinds, n.kind) || typeof n.id !== 'string' || typeof n.title !== 'string')
    || graph.nodes.some(n => n.recent !== undefined && (n.kind !== 'recent' || !Array.isArray(n.recent) || n.recent.length > 18
      || n.recent.some(item => !item || !Object.hasOwn(recentLabels, item.kind) || typeof item.date !== 'string'
        || !Number.isFinite(Date.parse(item.date)))))
    || graph.nodes.some(n => n.periods !== undefined && (n.kind !== 'recent' || !Array.isArray(n.periods) || n.periods.length > 16
      || n.periods.some(item => !item || !Object.hasOwn(periodSources, item.kind) || !Object.hasOwn(periodStates, item.status)
        || !recentRange(item))))
    || graph.edges.some(e => !e || !Object.hasOwn(edgeNames, e.kind)) || dshInvalid) throw Error('Invalid graph response');
  return graph;
}

type ScopeProps = Props & { owner: BotCompanion; changeOwner(id: string): void; automatic: boolean };
function OtherTools({ execution, locale }: { execution: BotExecution; locale: Props['locale'] }) {
  const [visible, show] = useState(false);
  const tools = useMemo(() => executionHistory({ ...execution, steps: execution.steps.filter(step =>
    (step.type === 'tool_call' || step.type === 'tool_result') && step.toolName &&
    !/(?:memory_|persona_grow)/iu.test(step.toolName)) }, locale).filter(item => item.tool), [execution, locale]);
  if (!tools.length) return null;
  return <>
    <button className="bmm-other-tools" type="button" aria-haspopup="dialog" onClick={() => show(true)}>
      <BotIcon name="list" />{locale === 'zh-CN' ? '其他工具调用' : 'Other tools'} <small>{tools.length}</small>
    </button>
    {visible && <BotExecutionHistory items={tools} locale={locale} running={execution.status === 'running'} initial={{ filter: 'actions', id: tools[0]?.step.id }}
      close={() => show(false)} />}
  </>;
}

function MemoryProjection({ api, conversationId, messageId, companions, owner, changeOwner, automatic, locale, onClose, onOpenMemory, executionFor, showPresence }: ScopeProps) {
  const zh = locale === 'zh-CN', companionId = owner.id;
  const [mode, setMode] = useState<'tree' | 'sources' | 'graph' | 'timeline' | 'dshContext'>('tree');
  const body = useRef<HTMLDivElement>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [query, setQuery] = useState(''), [selectedId, select] = useState(''), [dshSelectedId, selectDsh] = useState('');
  const [request, setRequest] = useState<{ traceQuery?: string }>({});
  const [reply, setReply] = useState<{ request: typeof request; graph?: BotMemoryGraph }>();
  const [dshContext, setDshContext] = useState<BotDshContextTimelineData>();
  const [dshLoading, setDshLoading] = useState(false);
  const dshLoadKey = useRef('');
  const dshContextKey = `${conversationId}:${messageId}:${companionId}`;
  const next = useRef(0);
  const loaded = useEffectEvent((graph: BotMemoryGraph) => {
    if (automatic && !graph.recorded && !request.traceQuery) {
      const candidate = companions.find(c => c.id !== companionId && graph.replyCompanionIds?.includes(c.id));
      if (candidate) { changeOwner(candidate.id); return; }
    }
    select((request.traceQuery && graph.nodes.find(n => n.kind === 'trace')?.id) || graph.root);
    selectDsh(graph.dshContext?.entries.at(-1)?.id ?? '');
    setDshContext(graph.dshContext);
    if (graph.dshContext) dshLoadKey.current = dshContextKey;
    else dshLoadKey.current = '';
    setQuery((request.traceQuery ?? graph.query ?? '').slice(0, 1000));
    setReply({ request, graph });
  });
  const reset = () => {
    ++next.current;
    setQuery(''); setTraceOpen(false); setReply(undefined); select(''); selectDsh(''); setDshContext(undefined); setDshLoading(false); dshLoadKey.current = ''; setRequest({});
  };
  const dismiss = useEffectEvent(onClose);
  useEffect(() => api.onEvent(event => {
    if (event.type === 'data-cleared' && (event.companionId === '*' || event.companionId === companionId)) {
      ++next.current;
      setReply(undefined); setQuery(''); dismiss();
    }
    if (event.type === 'memory-invalidated' && event.conversationId === conversationId && event.companionId === companionId) reset();
  }), [api, conversationId, companionId]);
  const busy = reply?.request !== request;
  const graph = reply?.graph;
  useEffect(() => {
    const revision = ++next.current;
    let active = true;
    void (async () => {
      try {
        const result = await api.request({ type: 'memory.graph', conversationId, messageId, companionId, ...request });
        if (!active || revision !== next.current) return;
        if (!result.ok) throw Error('Memory read failed');
        loaded(checkedGraph(result.memory));
      } catch {
        if (active && revision === next.current) setReply({ request });
      }
    })();
    return () => { active = false; };
  }, [api, companionId, conversationId, messageId, request]);

  useEffect(() => {
    if (mode !== 'dshContext' || !graph || dshContext || dshLoadKey.current === dshContextKey) return undefined;
    dshLoadKey.current = dshContextKey;
    let active = true;
    setDshLoading(true);
    void api.request({ type: 'memory.dshContext', conversationId, messageId, companionId }).then(result => {
      if (!active) return;
      if (!result.ok || !result.dshContext) throw Error('DSH context read failed');
      setDshContext(result.dshContext);
      selectDsh(result.dshContext.entries.at(-1)?.id ?? '');
    }).catch(error => {
      if (!active) return;
      setDshContext({ source: 'dsh-native-context', sessionId: '', state: 'unavailable', sampledAt: new Date().toISOString(), entries: [], totalEntries: 0,
        error: error instanceof Error ? error.message.slice(0, 240) : 'DSH 上下文读取失败。' });
    }).finally(() => { if (active) setDshLoading(false); });
    return () => { active = false; setDshLoading(false); };
  }, [api, companionId, conversationId, dshContext, dshContextKey, graph, messageId, mode]);

  const viewed = mode === 'tree' ? undefined : graph;
  const { controls, filtered, matched, active, clearFocus } = useMessageMemoryFilter(viewed, zh, selectedId, select);
  const evidence = useMemo(() => viewed && arrange(viewed), [viewed]);
  const plan = useMemo(() => filtered && filtered !== viewed ? arrange(filtered) : evidence, [filtered, viewed, evidence]);
  const selected = plan && (plan.cells.get(selectedId) ?? plan.root);
  const trace = graph?.trace;
  const question = trace ? evidence?.root.node.query : graph?.query;
  const execution = graph?.replyMessageId && mode === 'timeline' && !busy
    ? executionFor?.(graph.replyMessageId, companionId) : undefined;
  const navigate = (id: string) => {
    if (plan && !plan.cells.has(id)) clearFocus?.();
    select(id);
  };
  const timeline = (id: string) => { navigate(id); setMode('timeline'); };
  const open: Parameters<typeof NodeDetails>[0]['open'] = (tab, noteId, term) => onOpenMemory(companionId, tab, noteId, term);
  const now = trace?.status === 'unavailable' ? zh ? '本次追溯不可用' : 'New trace unavailable'
    : trace?.status === 'partial' ? zh ? '补查结果不完整' : 'Partial trace' : zh ? '现在补查' : 'New trace';
  return <>
    <header className="bmm-heading">
      <div className="bmm-identity"><BotAvatar companion={owner} />
        <div><h2 tabIndex={-1} data-dialog-initial-focus="true">{zh ? '消息记忆' : 'Message memory'}</h2>
          {companions.length > 1 ? <select value={companionId} aria-label={zh ? '选择伙伴' : 'Companion'} onChange={e => changeOwner(e.target.value)}>
            {companions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select> : <span>{owner.name}</span>}</div>
      </div>
      <div className="bmm-modes">
        <button type="button" data-view="tree" aria-pressed={mode === 'tree'} onClick={() => { setMode('tree'); setTraceOpen(false); }}><BotIcon name="memory-tree" />{zh ? '记忆系谱' : 'Lineage'}</button>
        <button type="button" data-view="timeline" aria-pressed={mode === 'timeline'} onClick={() => setMode('timeline')}><BotIcon name="history" />{zh ? '时间线' : 'Timeline'}</button>
        <button type="button" data-view="sources" aria-pressed={mode === 'sources' || mode === 'graph'} onClick={() => setMode('sources')}><BotIcon name="exchange" />{zh ? '来源对照' : 'Sources'}</button>
        <button type="button" data-view="dshContext" aria-pressed={mode === 'dshContext'} onClick={() => { setMode('dshContext'); setTraceOpen(false); }}><BotIcon name="chat" />{zh ? 'DSH上下文' : 'DSH context'}</button>
      </div>
      <div className="bmm-tools">
        <button type="button" aria-label={zh ? '刷新当时记录' : 'Refresh turn'} disabled={busy} onClick={reset}><BotIcon name="replay" /></button>
        <button type="button" aria-label={zh ? '关闭消息记忆' : 'Close message memory'} onClick={onClose}><BotIcon name="close" /></button>
      </div>
    </header>
    {graph && mode === 'tree' ? <BotMemoryTree key={graph.revision} graph={graph} zh={zh} owner={owner}
      openNote={note => {
        if (note.noteId && !note.archived) open('archive', note.noteId);
        else { select(note.id); setMode('timeline'); }
      }}
      details={node => <NodeDetails key={node.id} node={node} zh={zh} showPresence={showPresence}
        query={(graph.trace ? graph.nodes.find(n => n.id === graph.root)?.query : graph.query) ?? ''} open={open} />}
      workspace={() => open('archive')}
      search={() => {
        setMode('sources');
        requestAnimationFrame(() => body.current?.querySelector<HTMLInputElement>('.bmm-filter-input input')?.focus());
      }}
      timeline={timeline} />
    : graph && (mode === 'dshContext' || plan && selected && evidence) ? <div className="bmm-body" ref={body} data-mode={mode}>
      <section className="bmm-canvas" aria-busy={busy}>
        <div className="bmm-status" role="status">
          <span data-tone="iris">{mode === 'dshContext' ? dshLoading ? zh ? '正在读取 DSH 上下文' : 'Reading DSH context'
            : dshContext?.state === 'ready' ? zh ? '当前 DSH 会话' : 'Current DSH session'
            : dshContext?.state === 'empty' ? zh ? 'DSH 上下文为空' : 'DSH context is empty' : zh ? 'DSH 上下文不可用' : 'DSH context unavailable'
            : graph.recorded ? graph.nodes.some(n => tone(n) === 'growth')
            ? zh ? '本轮及后续' : 'Turn & follow-up' : zh ? '本轮当时' : 'At the time' : zh ? '未保存本轮召回' : 'No recorded recall'}</span>
          {graph.partial && <span>{zh ? '记录不完整' : 'Partial record'}</span>}
          {trace && <span data-tone="live">{now}{trace.degraded && (zh ? ' · 降级检索' : ' · Limited index')}</span>}
          {mode === 'graph' && <small>{zh ? `${plan!.cells.size} 个节点 · ${plan!.links.length} 条关联` : `${plan!.cells.size} nodes · ${plan!.links.length} links`}</small>}
          {mode === 'dshContext' && dshContext && <small>{zh ? `${dshContext.entries.length} 条原生上下文` : `${dshContext.entries.length} native context entries`}</small>}
          {mode !== 'timeline' && mode !== 'dshContext' && <button type="button" className="bmm-switch" data-view={mode === 'graph' ? 'sources-list' : 'graph'}
            onClick={() => setMode(mode === 'graph' ? 'sources' : 'graph')}>
            <BotIcon name={mode === 'graph' ? 'list' : 'constellation'} />
            {mode === 'graph' ? zh ? '返回来源' : 'Source list' : zh ? '查看关系图' : 'Explore graph'}
          </button>}
        </div>
        <div className="bmm-filter-slot">{mode === 'dshContext' ? null : controls}</div>
        {mode === 'dshContext' ? <BotDshContextTimeline context={dshContext} selectedId={dshSelectedId} pick={selectDsh} zh={zh} loading={dshLoading} />
          : mode === 'timeline' ? <MemoryTimeline plan={plan!} selected={selected!} pick={select} zh={zh} matched={active ? matched : undefined}
          question={question} traceQuery={trace && graph.query}
          tools={execution && <OtherTools execution={execution} locale={locale} />} />
          : mode === 'sources' ? <BotMemorySources plan={plan!} selected={selected!} pick={select} zh={zh} matched={active ? matched : undefined}
            evidence={evidence!} compare={!!trace} timeline={timeline} />
          : plan!.dense ? <BotMessageMemoryCanvas plan={plan!} selected={selected!} pick={select} zh={zh} matched={active ? matched : undefined} />
          : <GraphView key={graph.revision + (reply?.request.traceQuery ?? '')} plan={plan!} selected={selected!} pick={select}
            zh={zh} matched={active ? matched : undefined} />}
        {mode !== 'dshContext' && traceOpen && <form className="bmm-query" onSubmit={event => {
          event.preventDefault();
          if (!busy && query.trim()) setRequest({ traceQuery: query.trim() });
        }}>
          <label><BotIcon name="search" /><input type="text" value={query} maxLength={1000} disabled={busy}
            onChange={e => setQuery(e.target.value)} aria-label={zh ? '追溯线索' : 'Trace query'}
            placeholder={zh ? '输入想追溯的事' : 'What do you want to trace?'} /></label>
          <button className="bmm-submit" type="submit" disabled={busy || !query.trim()}>
            {busy ? zh ? '追溯中…' : 'Tracing…' : zh ? '现在追溯' : 'Trace now'}</button>
        </form>}
        <div className="bmm-more">
          <p className="bmm-footnote">{mode === 'dshContext' ? zh ? '按 DSH 原生事件顺序排列。点选条目查看注入内容。' : 'Ordered by native DSH events. Select an entry to inspect injected content.'
            : traceOpen || !graph.recorded ? zh ? '补查结果与当时记录分开展示。' : 'New results are separate from this turn.'
            : !graph.toolsRecorded ? zh ? '本轮没有留存工具调用明细。' : 'Tool activity was not recorded.'
            : mode === 'timeline' ? zh ? '调用按发生顺序排列，日记按记录日期排列。' : 'Steps follow call order. Entries use journal dates.'
            : mode === 'sources' ? zh ? '按日记合并。点检索步骤可查看当时的返回结果。' : 'Grouped by entry. Select a step for its results.'
            : zh ? '点选节点可核对来源。' : 'Select a node to inspect its source.'}</p>
          {trace && <button type="button" disabled={busy} onClick={reset}>{zh ? '回到当时' : 'Show original'}</button>}
          {mode !== 'dshContext' && <button type="button" disabled={busy} aria-expanded={traceOpen} onClick={() => {
            setTraceOpen(!traceOpen);
            if (!traceOpen) requestAnimationFrame(() => body.current?.querySelector<HTMLInputElement>('.bmm-query input')?.focus());
          }}>
            <BotIcon name={traceOpen ? 'close' : 'history'} />
            {traceOpen ? zh ? '收起补查' : 'Hide trace' : zh ? '补查当前记忆' : 'Trace current memory'}
          </button>}
        </div>
      </section>
      {mode === 'dshContext' ? <BotDshContextDetails context={dshContext} selectedId={dshSelectedId} zh={zh} /> : <NodeDetails key={mode + selected!.node.id} node={selected!.node} compare={mode === 'sources'} showPresence={showPresence}
        navigation={{ plan: evidence!, selected: evidence!.cells.get(selected!.node.id)!, pick: navigate, zh }} zh={zh}
        query={(selected!.node.kind === 'trace' ? graph.query : question) ?? ''} open={open} />}
    </div> : <div className="bmm-empty" role={busy ? 'status' : 'alert'}><BotIcon name="memory" />
      {busy ? zh ? '正在读取这条消息的记忆…' : 'Loading message memory…'
        : <>{zh ? '暂时无法读取这条消息的记忆。' : 'Memory for this message is unavailable.'}
          <button type="button" onClick={reset}>{zh ? '重新读取' : 'Retry'}</button></>}
    </div>}
  </>;
}

function MessageScope(props: Props) {
  const [choice, choose] = useState(() => props.companions.find(c => c.id === props.initialCompanionId)?.id ?? '');
  const owner = props.companions.find(c => c.id === choice) ?? props.companions[0];
  const zh = props.locale === 'zh-CN';
  return owner ? <MemoryProjection key={owner.id} {...props} owner={owner} changeOwner={choose} automatic={!choice} />
    : <div className="bmm-empty" role="status">{zh ? '这段聊天没有可查看的本地伙伴。' : 'No local companion in this chat.'}
      <button type="button" onClick={props.onClose}>{zh ? '关闭' : 'Close'}</button></div>;
}

export function BotMessageMemoryPanel(props: Props) {
  useDialogFocusTrap(true, 'message-memory');
  return <div className="bmm-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) props.onClose(); }}>
    <section className="bmm-panel" role="dialog" aria-modal="true" aria-label={props.locale === 'zh-CN' ? '消息记忆' : 'Message memory'}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); props.onClose(); }
      }}>
      <MessageScope {...props} key={JSON.stringify([props.conversationId, props.messageId])} />
    </section>
  </div>;
}
