import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BotMemoryGraph, BotMemoryGraphNode as Entry } from '../../shared/companion-memory-graph';
import type { BotCompanion } from '../../shared/companion-bot';
import { BotAvatar } from './BotAvatar';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { BotIcon } from './BotIcon';
import { dateLabel, isQueryStep, short, title } from './bot-memory-graph-layout';
import { BotMemoryQueryList } from './BotMemoryQueryResults';
import { memoryLineage, layoutLineage, lineageLabel, type LineageNode, type Position } from './bot-memory-lineage';
import './bot-memory-tree.css';

function TurnPortrait({ owner }: { owner: BotCompanion }) {
  return <span className="bmt-orb" aria-hidden="true">
    <BotAvatar companion={owner} />
    <svg className="bmt-orbit" viewBox="0 0 180 180" fill="none">
      <circle cx="90" cy="90" r="67" stroke="currentColor" strokeOpacity=".38" />
      <path d="M42 35a73 73 0 0 1 113 22M155 123a73 73 0 0 1-115 20M25 123a73 73 0 0 1 3-71" stroke="currentColor" strokeOpacity=".22" />
      <path d="M39 23c1.6 9.1 3.8 11.2 12 13-8.2 1.5-10.4 4-12 13-1.6-9-3.8-11.5-12-13 8.2-1.8 10.4-3.9 12-13Z" fill="currentColor" />
      <path d="M18 46q1.6 6.5 7 7-5.4 1.1-7 7-1.1-5.9-7-7 5.9-.5 7-7Z" fill="#f8b4d5" />
      <path d="M136 128q1.8 13 14 15-12.2 1.9-14 15-1.7-13.1-14-15 12.3-2 14-15Z" fill="#be9afa" stroke="var(--paper)" strokeWidth="2" />
      <circle cx="113" cy="27" r="3.5" fill="#9ec7ff" />
      <circle cx="28" cy="116" r="3" fill="#c1affb" />
    </svg>
  </span>;
}

function DiaryIcon() {
  return <svg className="bmt-book" aria-hidden="true" viewBox="0 0 32 36" fill="none">
    <rect x="4" y="3" width="24" height="30" rx="4" fill="currentColor" fillOpacity=".25"/>
    <path d="M27 26H8a3 3 0 0 0 0 6h19" fill="var(--paper)" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
    <path d="M5 29V7a3.5 3.5 0 0 1 3.5-3.5H25a2 2 0 0 1 2 2V26M10 4v22" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
    <path d="M18 27h5v8l-2.5-2-2.5 2zM18.5 9q1 4.7 5 5.5-4 .8-5 5.5-1-4.7-5-5.5 4-.8 5-5.5Z" fill="currentColor"/>
  </svg>;
}

function EntryDrawer({ close, children, zh }: { close(): void; children: ReactNode; zh: boolean }) {
  useDialogFocusTrap(true, 'memory-entry');
  return <div className="bmt-shade" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      e.preventDefault(); e.stopPropagation(); close();
    }}>
    <section className="bmt-drawer" role="dialog" aria-modal="true" aria-label={zh ? '记忆详情' : 'Memory details'}>
      <button type="button" onClick={close}><BotIcon name="arrow-left" />{zh ? '返回系谱图' : 'Back to lineage'}</button>
      {children}
    </section>
  </div>;
}
type Props = {
  owner: BotCompanion;
  graph: BotMemoryGraph;
  zh: boolean;
  details(node: Entry): ReactNode;
  openNote(node: Entry): void;
  search(): void;
  timeline(id: string): void;
  workspace(): void;
};


const identity = { x: 0, y: 0, scale: 1 };
function useTreeCamera(revision: object) {
  const viewport = useRef<HTMLDivElement>(null), plane = useRef<HTMLDivElement>(null);
  const camera = useRef(identity);
  const dragRef = useRef<{ id: number; dx: number; dy: number; startX: number; startY: number; moved: boolean } | undefined>(undefined);
  const frame = useRef(0);
  const move = (x: number, y: number, scale: number) => {
    const clamp = (value: number, size: number) => {
      const limit = Math.max(0, (scale - .45) * size / 2);
      return Math.min(limit, Math.max(-limit, value));
    };
    const el = viewport.current;
    if (!el) return;
    camera.current = { x: clamp(x, el.clientWidth), y: clamp(y, el.clientHeight), scale };
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const c = camera.current;
      if (plane.current) plane.current.style.transform = 'translate3d(' + c.x + 'px,' + c.y + 'px,0) scale(' + c.scale + ')';
    });
  };
  const zoom = (factor: number, x = 0, y = 0) => {
    const c = camera.current, scale = Math.max(.65, Math.min(3, c.scale * factor));
    move(x + (c.x - x) * scale / c.scale, y + (c.y - y) * scale / c.scale, scale);
  };
  const reset = () => move(0, 0, 1);
  const wheelZoom = useEffectEvent(zoom);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    camera.current = identity;
    dragRef.current = undefined;
    if (plane.current) plane.current.style.transform = '';
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const rect = element!.getBoundingClientRect();
      wheelZoom(Math.exp(Math.max(-.4, Math.min(.4, -event.deltaY * (event.deltaMode ? .035 : .002)))),
        event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', wheel);
      cancelAnimationFrame(frame.current); frame.current = 0;
    };
  }, [revision]);
  return { viewport, plane, zoom, reset, dragRef, move, camera };
}

function symbol(item: LineageNode) {
  const n = item.entry;
  if (item.family === 'fold') {
    const first = item.children[0];
    const icon = item.hue === 'growth' ? 'sparkles' : first?.steps.length ? 'memory-tree' : 'journal';
    return <BotIcon name={icon} />;
  }
  if (n?.kind === 'note') return <DiaryIcon />;
  if (item.family === 'step' && n?.activity === 'thread' && n.seq) return <BotIcon name="search"/>;
  const icon = n?.kind === 'recent' ? 'clock'
    : n?.activity === 'thread' || n?.kind === 'thread' ? 'history'
    : n?.activity === 'read' || n?.activity === 'catalog' ? 'journal'
    : n?.kind === 'window' || n?.kind === 'tool' ? 'search' : n?.kind === 'write' ? 'edit'
    : n?.kind === 'context' || n?.kind === 'history' ? 'chat' : 'sparkles';
  return <BotIcon name={icon} />;
}
type ChartProps = {
  root: LineageNode; owner: BotCompanion; zh: boolean; showJoins: boolean;
  inspect(item: LineageNode): void; enter(item: LineageNode): void;
};

function FamilyChart({ root, owner, zh, showJoins, enter, inspect }: ChartProps) {
  const [size, resize] = useState({ width: 1110, height: 535 });
  const [hover, pointTo] = useState<Position>();
  const queryGroup = root.children.some(c => c.steps.length > 6 && c.entry && isQueryStep(c.entry));
  const columns = Math.max(3, Math.min(11, Math.floor(size.width / (showJoins || queryGroup ? 100 : 115))));
  const depth = size.height > 590 ? 4 : 3;
  const layout = useMemo(() => layoutLineage(root, columns, depth), [root, columns, depth]);
  const joins = layout.strands.filter(s => s.shared);
  const rails = [...new Set(joins.map(s => s.from))];
  const showAllJoins = showJoins && joins.length <= 10 && rails.length <= 4;
  const { viewport, plane, zoom, reset, dragRef, move, camera } = useTreeCamera(layout);
  useLayoutEffect(() => {
    if (!viewport.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width && height) resize({ width, height });
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [viewport]);
  const small = size.width < 630 || size.height < 464;
  const radius = (p: Position) => p.item.family === 'root' ? small ? 25 : 34
    : p.item.family === 'note' || p.item.family === 'later' ? small ? 15 : 19
    : p.item.family === 'fold' ? small ? 17 : 20 : small ? 19 : 23;
  const top = root.family === 'root' ? small ? 37 : 49 : small ? 27 : 36;
  const row = Math.min(small ? 125 : 156, (size.height - top - (small ? 62 : 77)) / Math.max(1,layout.depth));
  const lane = Math.min((size.width - (small ? 10 : 44)) / layout.tips, layout.tips <= 3 ? 285 : 186);
  const start = top + Math.max(0, (size.height - top - 78 - layout.depth * row) * .42);
  const x = (p: Position) => size.width / 2 + (p.x - (layout.tips - 1) / 2) * lane;
  const y = (p: Position) => start + row * p.depth;
  const highlight = new Set<Position>();
  if (hover && layout.points.includes(hover)) {
    for (let p: Position | undefined = hover; p; p = p.parent) highlight.add(p);
    for (const s of layout.strands) if (s.from === hover || s.to === hover) {
      highlight.add(s.from); highlight.add(s.to);
    }
  }
  const curve = (from: Position, to: Position, shared: boolean) => {
    const ax = x(from), bx = x(to);
    if (to.depth <= from.depth) {
      const arc = y(to) - Math.min(row * .48, 68);
      return ['M',ax,y(from)-radius(from)-3,'C',ax,arc,bx,arc,bx,y(to)-radius(to)-3].join(' ');
    }
    const ay = y(from) + radius(from) + (small ? 21 : 26) + (from.item.family === 'root' ? 0 : small ? 13 : 16);
    const by = y(to) - radius(to) - 3;
    if (shared && Math.abs(ax - bx) > 70) {
      // Keep secondary links in the gap below the labels. Closely spaced
      // links share a segment instead of crossing intervening generations.
      const gap = (row - (small ? 76 : 90)) / 2;
      const shift = showAllJoins ? (rails.indexOf(from) - (rails.length - 1) / 2) * Math.min(10, gap * .4) : 0;
      const mid = by - Math.max(6, gap) + shift;
      const r = Math.min(12, Math.max(2, gap * .45)), d = Math.sign(bx - ax) * r;
      let laneX = ax;
      if (to.depth > from.depth + 1) {
        const index = Math.round(from.x - .5) + .5;
        laneX = ax + (index - from.x) * lane;
      }
      return ['M',ax,ay,'Q',ax,ay+r,laneX,ay+r,'V',mid-r,
        'Q',laneX,mid,laneX+d,mid,'H',bx-d,'Q',bx,mid,bx,mid+r,'V',by].join(' ');
    }
    const bend = Math.max(9, (by - ay) * .53);
    return ['M',ax,ay,'C',ax,ay+bend,bx,by-bend,bx,by].join(' ');
  };

  return <>
    <div className="bmt-chart" ref={viewport} role="group" aria-label={zh ? '记忆系谱图' : 'Memory lineage'} data-compact={small}
      onPointerDown={e => {
        if (e.button !== 0 || dragRef.current) return;
        const c = camera.current;
        dragRef.current = { id: e.pointerId, dx: c.x - e.clientX, dy: c.y - e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
      }}
      onPointerMove={e => {
        const d = dragRef.current;
        if (!d || d.id !== e.pointerId) return;
        if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
        if (!d.moved) {
          if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
          d.moved = true; pointTo(undefined);
        }
        move(e.clientX + d.dx, e.clientY + d.dy, camera.current.scale);
      }}
      onPointerUp={() => { dragRef.current = undefined; }} onLostPointerCapture={() => { dragRef.current = undefined; }}
      onPointerCancel={() => { dragRef.current = undefined; }} onPointerLeave={() => { if (!dragRef.current?.moved) dragRef.current = undefined; }}
      onKeyDown={e => {
        if (e.key === '+' || e.key === '=') zoom(1.2);
        else if (e.key === '-') zoom(1/1.2);
        else if (e.key === '0') reset();
        else return;
        e.preventDefault();
      }}>
      <div className="bmt-plane" ref={plane}>
        <svg className="bmt-strands" width="100%" height="100%" aria-hidden="true">
          {layout.strands.map(({ from, to, shared }) => {
            const active = highlight.has(from) && highlight.has(to);
            const nearby = to.depth === from.depth + 1 && Math.abs(from.x - to.x) <= 2 ||
              to.depth === from.depth && Math.abs(from.x - to.x) <= 1;
            if (shared && !active && !showAllJoins && (!nearby || from.item.family === 'fold' || to.item.family === 'fold')) return null;
            return <path key={from.item.key + '>' + to.item.key} d={curve(from,to,shared)} data-from={from.item.key} data-to={to.item.key}
              data-edge={shared ? 'shared' : to.item.edge ?? 'branch'} data-tone={to.item.hue}
              data-active={active} data-faded={!!highlight.size && !active} />;
          })}
        </svg>
        {layout.points.map(p => {
          const { item, folded } = p;
          const [label, sub] = lineageLabel(item, zh);
          const origin = item.family === 'root', group = item.family === 'fold';
          const directQuery = item.entry && isQueryStep(item.entry) &&
            (item.entry.activity !== 'thread' || !!item.entry.query);
          const canEnter = !directQuery && (folded || !!p.parent && (item.family === 'run' || item.children.length > 1 ||
            item.count > item.children.length));
          const multiple = item.multiple ?? item.parents.length;
          const active = highlight.has(p);
          const tooltip = [label, sub, item.family === 'run' && item.entry?.seq &&
            (zh ? '起始步骤 #' : 'From step #') + item.entry.seq,
            directQuery && (zh ? '查看检索和命中' : 'View query and results'),
            multiple > 1 && (zh ? multiple + ' 个来源' : multiple + ' sources')].filter(Boolean).join(' · ');
          const aria = (canEnter ? zh ? '展开 ' : 'Expand ' : '') + tooltip;
          return <div key={item.key} className="bmt-point" data-tone={item.hue} data-family={item.family}
            style={{ left: x(p), top: y(p), width: Math.min(166, lane - 6), height: radius(p) * 2 }}
            onMouseEnter={() => { if (!dragRef.current) pointTo(p); }} onMouseLeave={() => pointTo(undefined)}>
            <button type="button" className={origin ? 'bmt-origin' : 'bmt-node'} data-cell={item.key}
              data-active={active} data-folded={folded} aria-label={aria} title={tooltip}
              onFocus={e => {
                pointTo(p);
                if (!e.currentTarget.matches(':focus-visible') || !viewport.current) return;
                const a = e.currentTarget.getBoundingClientRect(), b = viewport.current.getBoundingClientRect();
                if (a.left < b.left || a.right > b.right || a.top < b.top || a.bottom > b.bottom) reset();
              }}
              onBlur={() => pointTo(undefined)}
              onClick={() => {
                if (canEnter) enter(item);
                else if (group) reset();
                else inspect(item);
              }}>
              {origin ? <TurnPortrait owner={owner} /> : <span className="bmt-seed">
                {symbol(item)}
                {canEnter ? <i aria-hidden="true" data-hint={!folded && item.children.length > 0}>+</i>
                  : multiple > 1 && <i aria-hidden="true">{multiple}</i>}
              </span>}
              <span className="bmt-caption"><strong>{label}</strong>{sub && <small>{sub}</small>}</span>
            </button>
          </div>;
        })}
      </div>
    </div>
    <div className="bmt-lens">
      <button type="button" aria-label={zh ? '缩小系谱图' : 'Zoom out'} onClick={() => zoom(1/1.2)}><BotIcon name="minus" /></button>
      <button type="button" aria-label={zh ? '复位系谱图' : 'Reset view'} onClick={reset}><BotIcon name="frame" /></button>
      <button type="button" aria-label={zh ? '放大系谱图' : 'Zoom in'} onClick={() => zoom(1.2)}><BotIcon name="plus" /></button>
    </div>
  </>;
}


export function BotMemoryTree({ graph, owner, zh, details, openNote, search, timeline, workspace }: Props) {
  const [scope, setScope] = useState<'turn' | 'reflections' | 'shared'>('turn');
  const { root, sources, inputs, later, shared, focus, first, total } = useMemo(() =>
    memoryLineage(graph, scope === 'reflections', scope === 'shared'), [graph, scope]);
  const [trail, setTrail] = useState<LineageNode[]>([]);
  const [entry, open] = useState<LineageNode>();
  const current = trail.at(-1) ?? root;
  const topic = (graph.trace ? root.entry?.query : graph.query)?.replace(/\s+/gu, ' ').trim();
  const when = root.entry && dateLabel(root.entry, true);
  const active = !!root.children.length;
  const links = entry?.family === 'run' ? entry.steps : entry?.family === 'later'
    ? entry.parents.flatMap(p => p.entry ? [p.entry] : []) : entry?.family === 'note'
    ? [...(sources.get(entry.key) ?? [])] : entry?.family === 'step' ? [...(inputs.get(entry.key) ?? [])] : [];
  const linkTitle = entry?.family === 'run' ? zh ? '本组调用' : 'Calls'
    : entry?.family === 'later' ? zh ? '相关来源' : 'Sources'
    : entry?.family === 'note' ? zh ? '本轮来源' : 'Sources' : zh ? '关联日记' : 'Linked entries';
  return <div className="bmt-tree">
    <div className="bmt-scroll">
      <header className="bmt-intro">
        <div>
          <div className="bmt-meta">
            {trail.length || scope !== 'turn' ? <>
              {!!trail.length && <button type="button" onClick={() => setTrail(trail.slice(0, -1))}>
                <BotIcon name="arrow-left" />{zh ? '返回上一级' : 'Back'}
              </button>}
              <button type="button" onClick={() => { setTrail([]); setScope('turn'); }}>{zh ? '完整系谱' : 'Full lineage'}</button>
              {scope === 'shared' && <small>{zh ? shared + ' 篇有多个来源' : shared + ' with multiple sources'}</small>}
              {scope === 'reflections' && <small>{zh ? '梦境与成长' : 'Reflections'}</small>}
              {trail.length > 1 && <small className="bmt-crumbs">{trail.slice(-3, -1).map(n => lineageLabel(n, zh)[0]).join(' / ')}</small>}
            </> : <>
              {when && <time dateTime={root.entry?.date}>{when}</time>}
              {total > 0 && <span>{zh ? '涉及 ' + total + ' 篇日记' : total + (total === 1 ? ' entry' : ' entries')}</span>}
              {shared > 0 && <button type="button" className="bmt-shared" onClick={() => setScope('shared')}>
                {zh ? shared + ' 篇有多个来源' : shared + ' with multiple sources'}<BotIcon name="chevron-right" />
              </button>}
              {graph.partial && active && <small>{zh ? '部分记录缺失' : 'Partial record'}</small>}
            </>}
          </div>
          <h3>{topic ? short(topic, 82) : zh ? '这条消息涉及的记忆' : 'Memories in this turn'}</h3>
        </div>
        {active && <button className="bmt-search" type="button" onClick={search}>
          <BotIcon name="search" />{zh ? '查找与筛选' : 'Search & filter'}
        </button>}
      </header>
      {active ? <FamilyChart root={current} owner={owner} zh={zh} showJoins={scope === 'shared'} inspect={open}
        enter={item => setTrail([...trail, focus(item)])} /> : <div className="bmt-blank">
        <TurnPortrait owner={owner} />
        <strong>{!graph.recorded || graph.partial
          ? zh ? '未留存本轮召回明细' : 'No saved retrieval details'
          : zh ? '这轮对话没有记忆活动记录' : 'No recorded memory activity this turn'}</strong>
        <p>{zh ? '在时间线中可以按当前记忆另行追溯。' : 'Start a separate trace from the timeline.'}</p>
      </div>}
    </div>
    <footer className="bmt-footer">
      <button type="button" onClick={workspace}><BotIcon name="journal" />{zh ? '记忆工作台' : 'Memory workspace'}</button>
      {later && <button type="button" aria-pressed={scope === 'reflections'} onClick={() => {
        setTrail([]); setScope(scope === 'reflections' ? 'turn' : 'reflections');
      }}>
        <BotIcon name="sparkles" />{zh ? '梦境与成长' : 'Reflections'}
      </button>}
      <button type="button" className="bmt-sequence" onClick={() => timeline((trail.length && current.entry?.id) || first?.id || graph.root)}>
        {active ? zh ? '查看调用顺序' : 'View activity order' : zh ? '打开时间线' : 'Open timeline'}<BotIcon name="chevron-right" />
      </button>
    </footer>
    {entry?.entry && <EntryDrawer zh={zh} close={() => open(undefined)}>
      {isQueryStep(entry.entry) ? <BotMemoryQueryList steps={entry.steps} inputs={inputs}
        timeline={timeline} zh={zh} openNote={openNote} branch={entry === current && entry.family === 'step' ? undefined : step => {
          const node = entry.family === 'run' ? entry.children.find(c => c.key === step.id) : entry;
          if (node) { open(undefined); setTrail([...trail, focus(node)]); }
        }} /> : <>
      {links.length > 0 && <div className="bmt-sources">
        <small>{linkTitle} · {links.length}</small>
        {links.slice(0, 24).map(step => <button type="button" key={step.id} onClick={() => timeline(step.id)}>
          <span>{step.seq && '#' + step.seq + ' '}{title(step, zh)}{step.query && ' · ' + short(step.query, 34)}
            {step.kind === 'note' && step.date && ' · ' + dateLabel(step)}</span>
          <BotIcon name="chevron-right" />
        </button>)}
        {links.length > 24 && <button type="button" onClick={() => timeline(entry.entry!.id)}>
          {zh ? '核对全部关联' : 'Inspect all links'}<BotIcon name="chevron-right" />
        </button>}
      </div>}
      {entry.family !== 'run' && details(entry.entry)}
      </>}
    </EntryDrawer>}
  </div>;
}
