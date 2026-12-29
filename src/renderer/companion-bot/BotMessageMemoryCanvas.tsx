import { useMemoryRows } from './useMemoryRows';
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BotIcon } from './BotIcon';
import { timelinePreview } from './bot-memory-evidence';
import { dateLabel, kinds, short, title, tone, type Cell, type Link, type Plan, type Point, type Selection } from './bot-memory-graph-layout';

type Camera = Point & { scale: number };
type Dot = Point & { cell: Cell; size: number; index: number; sx: number; sy: number; radius: number };
type Layer = { points: Dot[]; index: Dot[] };
const light = { paper: '#f7f8fe', ink: '#262d48', iris: '#5865c4', gold: '#a36632', slate: '#5c7297',
  blue: '#3873b8', live: '#8754bc', growth: '#ba527e' };
const dark = { paper: '#191c2c', ink: '#f3f4ff', iris: '#b4baff', gold: '#ffca91', slate: '#adbfdf',
  blue: '#96cdff', live: '#cfadff', growth: '#ffafd0' };

/** At overview scale, map neighboring screen positions to count bubbles.
 * Collapsed records are never treated as semantic groups or new evidence. */
export function buildGraphLayer(plan: Plan, span: number): Layer {
  const points: Dot[] = [], index: Dot[] = [];
  const bins = new Map<string, Dot>();
  for (const cell of plan.queue) {
    const grouped = span > 0 && cell !== plan.root;
    const cx = grouped ? Math.floor(cell.x / span) : 0, cy = grouped ? Math.floor(cell.y / span) : 0;
    const key = grouped ? cx + ',' + cy : '';
    let dot = grouped && bins.get(key);
    if (!dot) {
      dot = { x: cell.x, y: cell.y, cell, index: points.length, size: 1, sx: 0, sy: 0, radius: 0 };
      points.push(dot);
      if (grouped) bins.set(key, dot);
    } else {
      dot.size++;
      dot.x = (cx + .5) * span;
      dot.y = (cy + .5) * span;
    }
    index[cell.index] = dot;
  }
  return { points, index };
}

type Area = { left: number; top: number; right: number; bottom: number };
type Route = { from: Dot; to: Dot; control: Point; link: Link; pair: boolean };

/** Do not project a web through the viewport. The previous selection can
 * disclose one cross-link; the remaining lines are the primary parent and
 * up to four nearby children. Count bubbles have no inferred relationships. */
export function focusRoutes(layer: Layer, selected: Cell, previous: Cell | undefined, area: Area, visible: Dot[]) {
  const inside = (dot: Dot) => dot.size === 1 && dot.sx - dot.radius > area.left && dot.sx + dot.radius < area.right
    && dot.sy - dot.radius > area.top && dot.sy + dot.radius < area.bottom;
  const active = layer.index[selected.index]!;
  const routes: Route[] = [];
  if (!inside(active)) return routes;
  const children: { link: Link; distance: number }[] = [];
  let pair: Link | undefined;
  for (const link of selected.links) {
    const other = link.start === selected ? link.end : link.start;
    if (other === previous && (!pair || pair.kind === 'followed')) pair = link;
    if (link.start !== selected || link.end.primary !== link) continue;
    const child = layer.index[link.end.index]!;
    if (!inside(child)) continue;
    const distance = Math.hypot(active.sx - child.sx, active.sy - child.sy);
    if (distance > 365) continue;
    // A bounded shortlist makes this linear at a high-degree hub.
    let i = 0;
    while (i < children.length && children[i]!.distance <= distance) i++;
    if (i < 12) {
      children.splice(i, 0, { link, distance });
      if (children.length > 12) children.pop();
    }
  }

  const used = new Set<Dot>(), angles: number[] = [];
  const connect = (link?: Link) => {
    if (!link) return false;
    const from = layer.index[link.start.index]!, to = layer.index[link.end.index]!;
    const other = active === from ? to : from;
    if (!inside(other) || used.has(other)) return false;
    const angle = Math.atan2(other.sy - active.sy, other.sx - active.sx);
    if (angles.some(a => Math.cos(angle - a) > .89)) return false;
    const dx = to.sx - from.sx, dy = to.sy - from.sy;
    const length = Math.hypot(dx, dy);
    // Test a bounded set of arcs against the occupied cells. A stroke that
    // cannot avoid another node is left to the direct-connection inspector.
    for (const bend of link === pair ? [.13, -.13, .37, -.37, .64, -.64] : [.13, -.13]) {
      const control = { x: (from.sx + to.sx) / 2 - dy * bend, y: (from.sy + to.sy) / 2 + dx * bend };
      if (control.x < area.left || control.x > area.right || control.y < area.top || control.y > area.bottom) continue;
      if (length > 0 && visible.some(dot => {
        if (dot === from || dot === to) return false;
        // Projection onto the chord gives the exact longitudinal parameter
        // for this perpendicular quadratic control point.
        const x = dot.sx - from.sx, y = dot.sy - from.sy;
        const t = (x * dx + y * dy) / (length * length);
        if (t <= 0 || t >= 1) return false;
        const offset = (y * dx - x * dy) / length - 2 * t * (1 - t) * length * bend;
        return Math.abs(offset) < (dot.radius + 5) * Math.hypot(1, 2 * bend);
      })) continue;
      routes.push({ from, to, control, link, pair: link === pair });
      angles.push(angle); used.add(other);
      return true;
    }
    return false;
  };
  connect(pair);
  connect(selected.primary);
  let shown = pair?.start === selected && pair === pair.end.primary && routes.length ? 1 : 0;
  for (const { link } of children) {
    if (shown >= 4) break;
    if (connect(link)) shown++;
  }
  return routes;
}

function paint(ctx: CanvasRenderingContext2D, layer: Layer, camera: Camera, width: number, height: number,
  selected: Cell, previous: Cell | undefined, plan: Plan, labels: string[], colors: typeof light, hits: Set<Dot>, pad: number) {
  const { scale } = camera, active = layer.index[selected.index]!;
  const visible: Dot[] = [];
  for (const dot of layer.points) {
    dot.sx = width / 2 + (dot.x - camera.x) * scale;
    dot.sy = height / 2 + (dot.y - camera.y) * scale;
    dot.radius = dot.size > 1 ? Math.min(16, 9 + Math.log2(dot.size))
      : Math.max(dot === active ? 10 : 4, Math.min(31, dot.cell.radius * scale));
    if (dot.sx >= -56 && dot.sy >= -56 && dot.sx <= width + 56 && dot.sy <= height + 56) visible.push(dot);
  }
  ctx.clearRect(0, 0, width, height);
  const area = { left: pad, top: pad, right: width - pad, bottom: height - pad };
  const related = new Set([active]);
  const routes = focusRoutes(layer, selected, previous, area, visible);
  for (const { from, to, control, link, pair } of routes) {
    related.add(from); related.add(to);
    ctx.globalAlpha = pair ? .85 : .52;
    ctx.strokeStyle = link.live ? colors.live : link.kind === 'followed' ? colors.slate : colors.iris;
    ctx.lineWidth = pair ? 2 : 1.4;
    ctx.setLineDash(link.kind === 'followed' ? [2, 5] : link.live ? [4, 4] : link.kind === 'expanded' ? [8, 3] : []);
    ctx.beginPath(); ctx.moveTo(from.sx, from.sy);
    ctx.quadraticCurveTo(control.x, control.y, to.sx, to.sy);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const circle = (dot: Dot, factor: number) => {
    ctx.beginPath();
    ctx.ellipse(dot.sx, dot.sy, dot.radius * factor * 1.05, dot.radius * factor, dot.index * .7, 0, Math.PI * 2);
  };
  for (const dot of visible) {
    const cell = dot.cell, chosen = dot === active;
    const secondary = !related.has(dot) && !hits.has(dot) && dot.size === 1;
    if (secondary && scale < 1.25) dot.radius = Math.max(3.5, dot.radius * .47);
    const color = colors[plan.fresh.has(cell) && !plan.then.has(cell) ? 'live' : dot.size > 1 ? 'slate' : tone(cell.node)];
    ctx.fillStyle = color; ctx.strokeStyle = color;
    if (!secondary && (chosen || related.has(dot) || scale > .5)) {
      ctx.globalAlpha = chosen ? .19 : .1;
      circle(dot, 1.32); ctx.fill();
    }
    ctx.globalAlpha = secondary ? .52 : 1;
    circle(dot, 1);
    ctx.fillStyle = chosen ? color : colors.paper; ctx.fill();
    ctx.lineWidth = chosen || related.has(dot) ? 1.6 : 1;
    ctx.stroke();
    if (hits.has(dot)) {
      ctx.strokeStyle = colors.iris; ctx.lineWidth = 2;
      circle(dot, 1 + 4 / dot.radius); ctx.stroke();
    }
    ctx.fillStyle = chosen ? colors.paper : color;
    if (dot.size > 1 || (cell.node.seq && dot.radius >= 13)) {
      ctx.font = '600 11px "Segoe UI", sans-serif';
      ctx.fillText(dot.size > 1 ? String(dot.size) : '#' + cell.node.seq, dot.sx, dot.sy, dot.radius * 1.82);
    } else {
      circle(dot, .32); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.font = '500 12px "Segoe UI","Microsoft YaHei UI",sans-serif';
  ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.strokeStyle = colors.paper;
  const occupied: (Point & { w: number })[] = [];
  let attempts = 0;
  const caption = (dot: Dot) => {
    if (dot.size > 1 || scale < .25 || (dot !== active && (scale < .54
      || (!related.has(dot) && !hits.has(dot) && scale < 1.25)))) return;
    if (occupied.length >= 28 || attempts++ >= 72) return;
    const label = labels[dot.cell.index]!, w = Math.min(54, ctx.measureText(label).width / 2) + 4;
    const x = dot.sx;
    if (x - w < area.left + 4 || x + w > area.right - 4) return;
    const y = [dot.sy + dot.radius + 16, dot.sy - dot.radius - 16].find(cy => cy > area.top + 10 && cy < area.bottom - 10
      && occupied.every(rect => Math.abs(x - rect.x) > rect.w + w || Math.abs(cy - rect.y) > 20)
      && visible.every(other => other === dot || Math.abs(x - other.sx) >= w + other.radius || Math.abs(cy - other.sy) > 12 + other.radius));
    if (y === undefined) return;
    occupied.push({ x, y, w });
    ctx.fillStyle = dot === active ? colors.iris : colors.ink;
    ctx.strokeText(label, x, y, 108);
    ctx.fillText(label, x, y, 108);
  };
  for (const dot of related) caption(dot);
  for (const dot of visible) if (!related.has(dot)) caption(dot);
  return { visible, edges: routes.length };
}

function connectCanvas(canvas: HTMLCanvasElement, status: HTMLSpanElement, plan: Plan, zh: boolean, pick: (id: string) => void) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const labels: string[] = [];
  for (const cell of plan.queue) labels[cell.index] = short((cell.node.seq ? '#' + cell.node.seq + ' ' : '') + title(cell.node, zh), 15);
  const layers = new Map<number, Layer>();
  let width = 1, height = 1, pad = 0, fit = 1, ratio = 1;
  let camera: Camera = { x: 0, y: 0, scale: 1 }, painted: Camera | undefined, active = plan.root, previous: Cell | undefined;
  let frame = 0, idle: ReturnType<typeof setTimeout> | undefined, dirty = false;
  let dots: Dot[] = [], span = 0;
  let matches: ReadonlySet<string> | undefined, marked: Layer | undefined;
  const hits = new Set<Dot>();
  let drag: { id: number; x: number; y: number; camera: Camera; moved: boolean } | undefined;
  const redraw = () => {
    const { scale } = camera;
    span = scale < .18 ? 112 : 0;
    if (span) while (span * scale < 38) span *= 2;
    let level = layers.get(span);
    if (!level) {
      level = buildGraphLayer(plan, span);
      layers.set(span, level);
    }
    if (marked !== level) {
      hits.clear();
      if (matches) for (const id of matches) {
        const cell = plan.cells.get(id);
        if (cell) hits.add(level.index[cell.index]!);
      }
      marked = level;
    }
    const scheme = getComputedStyle(canvas).colorScheme;
    const night = scheme === 'dark' || (scheme !== 'light' && matchMedia('(prefers-color-scheme:dark)').matches);
    const drawing = paint(ctx, level, camera, width + 2 * pad, height + 2 * pad, active, previous, plan, labels, night ? dark : light, hits, pad);
    dots = drawing.visible;
    canvas.dataset.lines = String(drawing.edges);
    painted = camera;
    canvas.style.transform = '';
    canvas.dataset.scale = scale.toFixed(5);
    canvas.dataset.center = camera.x.toFixed(2) + ',' + camera.y.toFixed(2);
    canvas.dataset.groups = String(level.points.length);
    canvas.dataset.drawn = String(dots.length);
    status.textContent = span ? zh ? '数字为节点数，点按展开' : 'Select a count to expand'
      : zh ? '只显示可见主分支，完整关联见详情' : 'Visible branches only. All links in details.';
  };
  // Move an overscanned bitmap while dragging. Repaint only on crossing the
  // margin, a substantial zoom change, or after the gesture settles.
  const present = () => {
    frame = 0;
    if (!dirty && painted) {
      const k = camera.scale / painted.scale;
      const dx = (width / 2 + pad) * (1 - k) + (painted.x - camera.x) * camera.scale;
      const dy = (height / 2 + pad) * (1 - k) + (painted.y - camera.y) * camera.scale;
      if (k < 1.5 && dx <= pad && dy <= pad && dx + (width + 2 * pad) * k >= width + pad && dy + (height + 2 * pad) * k >= height + pad) {
        canvas.style.transform = `translate3d(${dx}px,${dy}px,0) scale(${k})`;
        return;
      }
    }
    dirty = false;
    redraw();
  };
  const schedule = (force = false) => {
    dirty ||= force;
    if (!frame) frame = requestAnimationFrame(present);
    clearTimeout(idle);
    if (!force) idle = setTimeout(() => schedule(true), 105);
  };
  const resize = () => {
    const parent = canvas.parentElement!;
    const w = parent.clientWidth, h = parent.clientHeight;
    if (!w || !h || (width === w && height === h && painted)) return;
    const reset = !painted || camera.scale === fit;
    width = w; height = h; pad = Math.min(180, Math.floor(Math.max(w, h) * .23));
    ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil((w + pad * 2) * ratio); canvas.height = Math.ceil((h + pad * 2) * ratio);
    Object.assign(canvas.style, { width: w + pad * 2 + 'px', height: h + pad * 2 + 'px', left: -pad + 'px', top: -pad + 'px' });
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    fit = Math.max(.001, Math.min(1.15, Math.max(1, w - 48) / plan.width, Math.max(1, h - 48) / plan.height));
    if (reset) camera = { x: 0, y: 0, scale: fit };
    redraw();
  };
  const zoom = (factor: number, x = 0, y = 0) => {
    const scale = Math.max(Math.min(fit, .02) * .4, Math.min(6, camera.scale * factor));
    const shift = 1 / camera.scale - 1 / scale;
    camera = { x: camera.x + x * shift, y: camera.y + y * shift, scale };
    schedule();
  };
  const locate = () => {
    camera = { x: active.x, y: active.y, scale: Math.max(.94, camera.scale) };
    schedule(true);
  };
  const local = (e: MouseEvent) => {
    const bounds = canvas.parentElement!.getBoundingClientRect();
    return { x: e.clientX - bounds.left - width / 2, y: e.clientY - bounds.top - height / 2 };
  };
  const hitTest = (e: MouseEvent) => {
    const { x, y } = local(e);
    let closest: Dot | undefined, best = Infinity;
    for (const dot of dots) {
      const dx = (dot.x - camera.x) * camera.scale - x, dy = (dot.y - camera.y) * camera.scale - y;
      const distance = dx * dx + dy * dy;
      if (distance < best && distance <= Math.max(13, dot.radius + 3) ** 2) { best = distance; closest = dot; }
    }
    return closest;
  };
  const controller = new AbortController();
  const options = { signal: controller.signal };
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const { x, y } = local(e);
    const distance = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1);
    zoom(Math.exp(Math.max(-.5, Math.min(.5, -distance * .002))), x, y);
  }, { ...options, passive: false });
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag) return;
    canvas.style.cursor = '';
    canvas.removeAttribute('title');
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, camera, moved: false };
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
  }, options);
  canvas.addEventListener('pointermove', e => {
    if (!drag && e.pointerType === 'mouse' && !frame) {
      const dot = hitTest(e);
      const hint = !dot ? '' : dot.size > 1 ? zh ? '展开 ' + dot.size + ' 个节点' : 'Expand ' + dot.size + ' nodes'
        : short(title(dot.cell.node, zh), 64);
      if (canvas.title !== hint) canvas.title = hint;
      canvas.style.cursor = dot ? 'pointer' : '';
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    camera = { x: drag.camera.x - dx / camera.scale, y: drag.camera.y - dy / camera.scale, scale: camera.scale };
    schedule();
  }, options);
  canvas.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const tap = !drag.moved;
    drag = undefined;
    if (!tap) { schedule(true); return; }
    const closest = hitTest(e);
    if (!closest) return;
    if (closest.size > 1) {
      camera = { x: closest.x, y: closest.y, scale: Math.min(2, Math.max(camera.scale * 2, Math.min(width, height) / (span * 1.6))) };
      schedule(true);
    } else if (closest.cell === active) locate();
    else pick(closest.cell.node.id);
  }, options);
  canvas.addEventListener('lostpointercapture', () => { drag = undefined; }, options);
  canvas.addEventListener('pointercancel', () => { drag = undefined; }, options);
  canvas.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') locate();
    else if (event.key === '+' || event.key === '=') zoom(1.4);
    else if (event.key === '-') zoom(1 / 1.4);
    else if (event.key === 'Home') { camera = { x: 0, y: 0, scale: fit }; schedule(true); }
    else if (event.key.startsWith('Arrow')) {
      const i = plan.queue.indexOf(active), delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
      pick(plan.queue[(i + delta + plan.queue.length) % plan.queue.length]!.node.id);
    } else return;
    event.preventDefault();
  }, options);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas.parentElement!);
  const theme = new MutationObserver(() => schedule(true));
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  resize();
  return {
    zoom, locate,
    fit() { camera = { x: 0, y: 0, scale: fit }; schedule(true); },
    select(cell: Cell) { if (active !== cell) { previous = active; active = cell; locate(); } },
    mark(ids?: ReadonlySet<string>) {
      if (ids !== matches) { matches = ids; marked = undefined; schedule(true); }
    },
    destroy() {
      controller.abort(); observer.disconnect(); theme.disconnect(); cancelAnimationFrame(frame); clearTimeout(idle);
    },
  };
}

export function BotMessageMemoryCanvas({ plan, selected, zh, pick, matched }: Selection) {
  const surface = useRef<HTMLCanvasElement>(null), status = useRef<HTMLSpanElement>(null);
  const runtime = useRef<ReturnType<typeof connectCanvas>>(undefined);
  const choose = useEffectEvent(pick);
  useLayoutEffect(() => {
    const engine = connectCanvas(surface.current!, status.current!, plan, zh, id => choose(id));
    runtime.current = engine;
    return () => { engine?.destroy(); runtime.current = undefined; };
  }, [plan, zh]);
  useLayoutEffect(() => { runtime.current?.select(selected); }, [selected, plan, zh]);
  useLayoutEffect(() => { runtime.current?.mark(matched); }, [matched, plan, zh]);
  return <div className="bmm-graph">
    <div className="bmm-surface"><canvas ref={surface} tabIndex={0} role="group"
      aria-label={zh ? '消息记忆关系图，方向键选择，回车定位' : 'Memory graph. Use arrows to select and Enter to locate.'} /></div>
    <span className="bmm-density" ref={status} />
    <div className="bmm-zoom">
      <button type="button" aria-label={zh ? '缩小' : 'Zoom out'} onClick={() => runtime.current?.zoom(.72)}><BotIcon name="minus" /></button>
      <button type="button" aria-label={zh ? '查看全图' : 'Fit graph'} onClick={() => runtime.current?.fit()}><BotIcon name="frame" /></button>
      <button type="button" aria-label={zh ? '放大' : 'Zoom in'} onClick={() => runtime.current?.zoom(1.4)}><BotIcon name="plus" /></button>
    </div>
    <button type="button" className="bmm-locate" onClick={() => runtime.current?.locate()}>
      <BotIcon name="pin" />{zh ? '定位选中项' : 'Locate selection'}
    </button>
  </div>;
}


const rowHeight = 80;
const isEntry = (cell: Cell) => cell.node.kind === 'note' || tone(cell.node) === 'growth';
const preparation = new Set(['passive', 'thread', 'window', 'history', 'context']);
type TimelineProps = Selection & { question?: string; traceQuery?: string; tools?: React.ReactNode };
export function MemoryTimeline(props: TimelineProps) {
  const { plan, selected, zh } = props;
  const [tab, setTab] = useState<{ selected: Cell; entries: boolean }>();
  const counts = useMemo(() => {
    let entries = 0, steps = 0;
    for (const cell of plan.queue) {
      if (isEntry(cell)) entries++;
      else if (cell.node.kind !== 'tag') steps++;
    }
    return { entries, steps };
  }, [plan]);
  const entries = tab?.selected === selected ? tab.entries : isEntry(selected) || (selected.node.kind === 'tag' && !!counts.entries);
  const stepsTitle = zh ? '本轮步骤' : 'Turn steps';
  const diaryTitle = zh ? '日记与经历' : 'Diary & experience';
  return <div className="bmm-timeview">
    <div className="bmm-time-tabs">
      <button type="button" aria-pressed={!entries} aria-label={stepsTitle} onClick={() => setTab({ selected, entries: false })}>
        {stepsTitle} <small>{counts.steps}</small></button>
      <button type="button" aria-pressed={entries} aria-label={diaryTitle} disabled={!counts.entries} onClick={() => setTab({ selected, entries: true })}>
        {diaryTitle} <small>{counts.entries}</small></button>
      {props.tools}
    </div>
    <TimelineRows key={entries ? 'entries' : 'steps'} {...props} entries={entries} />
  </div>;
}

function TimelineRows({ plan, selected, zh, pick, matched, entries, question, traceQuery }: TimelineProps & { entries: boolean }) {
  const sorted = useMemo(() => {
    const rows = plan.queue.filter(cell => cell.node.kind !== 'tag' && isEntry(cell) === entries)
      .map(cell => ({ cell, date: dateLabel(cell.node, true) }));
    const order = (cell: Cell) => cell === plan.root ? -1 : preparation.has(cell.node.kind) ? 0
      : cell.node.kind === 'trace' ? Infinity : cell.node.seq ?? Number.MAX_SAFE_INTEGER;
    if (entries) rows.sort((a, b) => a.date && b.date ? a.date.localeCompare(b.date) : a.date ? -1 : b.date ? 1 : 0);
    else rows.sort((a, b) => order(a.cell) - order(b.cell));
    return { rows, indices: new Map(rows.map(({ cell }, i) => [cell, i])) };
  }, [plan, entries]);
  const index = sorted.indices.get(selected) ?? -1;
  const previews = useMemo(() => entries ? undefined :
    sorted.rows.map(({ cell }) => timelinePreview(cell, zh, question)), [sorted, entries, zh, question]);
  const { viewport, window } = useMemoryRows(index, rowHeight, sorted);
  return <div className="bmm-scroll" ref={viewport} tabIndex={0} aria-label={zh ? '记忆时间线' : 'Memory timeline'}
    onKeyDown={event => {
      const target = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? sorted.rows.length - 1 : undefined;
      if (target !== undefined) {
        event.preventDefault();
        const row = sorted.rows[target];
        if (row) { event.currentTarget.focus({ preventScroll: true }); pick(row.cell.node.id); }
      }
    }}>
    <ol className="bmm-timeline bmm-virtual" style={{ height: sorted.rows.length * rowHeight }}>
      {sorted.rows.slice(window.first, window.first + window.length).map(({ cell, date }, i) => {
        const { node } = cell, live = plan.fresh.has(cell) && !plan.then.has(cell);
        const label = title(node, zh), preview = previews ? previews[window.first + i] : timelinePreview(cell, zh);
        const clue = node.kind === 'trace' ? traceQuery : node.kind === 'message' ? '' : node.query;
        return <li key={node.id} data-tone={live ? 'live' : tone(node)} data-match={matched?.has(node.id)} aria-posinset={window.first + i + 1}
          aria-setsize={sorted.rows.length} style={{ top: (window.first + i) * rowHeight, height: rowHeight }}>
          <button type="button" aria-pressed={cell === selected} onClick={() => pick(node.id)} data-step={node.id}>
            <span>{node.seq ? '#' + node.seq + ' ' : ''}{live ? zh ? '现在追溯' : 'New trace'
              : preparation.has(node.kind) ? zh ? '准备阶段' : 'Preparation' : kinds[node.kind][zh ? 0 : 1]}</span>
            <strong>{short(label + (clue ? ' · ' + (node.queryPartial ? zh ? '部分线索 ' : 'Partial query ' : '') + clue : ''), 130)}</strong>
            {(date || entries) && <time>{date ?? (zh ? '未标日期' : 'Undated')}</time>}
            {!!preview && <small>{short(preview.replace(/\s+/gu, ' '), 170)}</small>}
          </button>
        </li>;
      })}
    </ol>
  </div>;
}
