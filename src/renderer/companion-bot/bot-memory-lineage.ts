import type { BotMemoryGraph, BotMemoryGraphEdge } from '../../shared/companion-memory-graph';
import { dateLabel, isQueryStep, statuses, title, tone, type Entry } from './bot-memory-graph-layout';
import { evidenceSummary } from './bot-memory-evidence';

type Hue = ReturnType<typeof tone>;
type Family = 'root' | 'step' | 'run' | 'note' | 'fold' | 'later';
export type LineageNode = {
  key: string;
  family: Family;
  hue: Hue;
  entry?: Entry;
  steps: Entry[];
  children: LineageNode[];
  parents: LineageNode[];
  // The first parent determines placement. Other sources are retained.
  count: number;
  day?: string;
  ordinal?: number;
  multiple?: number;
  repeated?: number;
  followUp?: boolean;
  edge?: BotMemoryGraphEdge['kind'];
};

const isLater = (n: Entry) => n.kind === 'dream' || n.kind === 'review' || n.kind === 'growth';
const validHit = (n: Entry) => n.activity !== 'catalog' && n.status !== 'failed' && n.status !== 'unavailable';
const isInput = (e: BotMemoryGraphEdge) => e.kind === 'queried' || e.kind === 'retrieved' || e.kind === 'written';
function node(key: string, family: Family, hue: Hue, entry?: Entry): LineageNode {
  return { key, family, hue, entry, steps: [], children: [], parents: [], count: 0 };
}
function stepColor(n: Entry): Hue {
  if (n.activity === 'thread' || n.kind === 'thread' || n.kind === 'window') return 'blue';
  if (n.kind === 'write' || n.kind === 'suggestion') return 'gold';
  if (n.kind === 'tool') return 'live';
  return tone(n);
}

/** Build a spanning tree from attested sources, preserving joins separately.
 * Sequence and date determine sibling order only. They are not descent edges. */
export function memoryLineage(graph: BotMemoryGraph, includeLater = false, sharedOnly = false) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const root = node(graph.root, 'root', 'iris', byId.get(graph.root));
  const steps = new Map<string, Entry>();
  const inputs = new Map<string, Set<Entry>>();
  const edges = graph.edges.filter(e => e.via !== 'trace' && e.from !== 'trace' && e.to !== 'trace' && e.from !== e.to);
  for (const edge of edges) {
    if (edge.from !== graph.root || (!isInput(edge) && edge.kind !== 'proposed')) continue;
    const target = byId.get(edge.to);
    if (target && !['tag','note','trace','message'].includes(target.kind) && !isLater(target)) steps.set(target.id, target);
  }
  for (const edge of edges) {
    if (!isInput(edge)) continue;
    const parent = steps.get(edge.from), child = byId.get(edge.to);
    if (child?.kind !== 'note' || (edge.from !== graph.root && (!parent || !validHit(parent)))) continue;
    const hits = inputs.get(edge.from) ?? new Set<Entry>();
    hits.add(child); inputs.set(edge.from, hits);
  }
  if (sharedOnly) {
    const frequency = new Map<Entry, number>();
    for (const [id, hits] of inputs) if (id !== graph.root) {
      for (const entry of hits) frequency.set(entry, (frequency.get(entry) ?? 0) + 1);
    }
    for (const [id, hits] of inputs) {
      for (const entry of hits) if ((frequency.get(entry) ?? 0) < 2) hits.delete(entry);
      if (!hits.size) inputs.delete(id);
    }
  }
  const order = (step: Entry) => step.seq ?? (step.kind === 'tool' ? Infinity : 0);
  const ordered = [...steps.values()].sort((a,b) => order(a) - order(b));
  const material = ordered.filter(s => inputs.has(s.id) || (!sharedOnly && validHit(s) &&
    (s.kind !== 'tool' || s.activity === 'semantic' || s.activity === 'windows')));
  // Directory metadata and unsuccessful calls remain visible in the timeline.
  // When there is nothing else to show, retain their status without any notes.
  const shown = sharedOnly || material.length || inputs.has(graph.root) ? material : ordered;
  const runs: Entry[][] = [];
  for (const step of shown) {
    const prev = runs.at(-1), first = prev?.[0];
    const together = first && first.kind === 'tool' && step.kind === first.kind && first.activity === step.activity
      && first.title === step.title && (first.activity === 'read' || isQueryStep(first) || shown.length > 6);
    if (prev && together) prev.push(step); else runs.push([step]);
  }
  const direct = new Map<string, LineageNode>([[graph.root, root]]);
  const sources = new Map<string, Set<Entry>>();
  const notes = new Map<string, LineageNode>();
  const attach = (parent: LineageNode, child: LineageNode, kind?: LineageNode['edge']) => {
    if (child === parent || child.parents.includes(parent)) return;
    if (!child.parents.length) { parent.children.push(child); child.edge = kind; }
    child.parents.push(parent);
  };
  const register = (step: Entry, parent: LineageNode) => {
    direct.set(step.id, parent);
    const hits = inputs.get(step.id);
    if (!hits) return;
    if (parent.family === 'step') parent.count = hits.size;
    for (const entry of hits) {
      let item = notes.get(entry.id);
      if (!item) {
        item = node(entry.id, 'note', parent.hue, entry);
        item.day = dateLabel(entry);
        notes.set(entry.id, item);
      }
      if (step !== root.entry) {
        const refs = sources.get(entry.id) ?? new Set<Entry>();
        if (refs.size && parent.family === 'step') parent.repeated = (parent.repeated ?? 0) + 1;
        refs.add(step); sources.set(entry.id, refs);
      }
      attach(parent, item);
    }
  };
  register(root.entry!, root);
  for (const run of runs) {
    const first = run[0]!;
    const parent = node(first.id, run.length > 1 ? 'run' : 'step', stepColor(first), first);
    parent.steps = run; attach(root, parent);
    // Repeated page reads share a heading. Separate trace calls still have
    // their own children, so the next fork follows the actual trace receipts.
    const split = run.length > 1 && isQueryStep(first);
    if (split) parent.key = 'run/' + first.id;
    const unique = new Set<Entry>();
    for (const step of run) {
      const branch = split ? node(step.id, 'step', parent.hue, step) : parent;
      if (split) { branch.steps = [step]; attach(parent, branch); }
      register(step, branch);
      for (const item of inputs.get(step.id) ?? []) unique.add(item);
    }
    parent.count = unique.size;
    if (parent.family === 'run') parent.repeated = [...unique].filter(entry => {
      const firstSource = sources.get(entry.id)?.values().next().value;
      return firstSource && !run.includes(firstSource);
    }).length;
  }

  // A verified expansion takes precedence over the flat list of returned hits.
  // Never attach a child to one of its descendants, even with cyclic data.
  const move = (parent: LineageNode, child: LineageNode, edge: BotMemoryGraphEdge) => {
    if (parent === child) return;
    if (child.children.length) {
      for (let p: LineageNode | undefined = parent; p; p = p.parents[0]) if (p === child) return;
    }
    if (child.edge) { attach(parent, child); return; }
    // A note also found by passive retrieval should branch under the call
    // which actually expanded it. Keep that passive receipt as a join.
    const via = edge.via && direct.get(edge.via);
    if (via && !parent.edge && !via.edge && parent.parents[0] !== via && parent.parents.includes(via)) {
      parent.parents = [via, ...parent.parents.filter(p => p !== via)];
      parent.hue = via.hue;
      via.children.push(parent);
    }
    const replaced = via || child.parents[0];
    child.parents = child.parents.filter(p => p !== replaced && p !== parent);
    child.parents.unshift(parent); child.edge = edge.kind;
    if (via) child.hue = via.hue;
    parent.children.push(child);
  };
  for (const e of edges) {
    if (e.kind !== 'expanded' && e.kind !== 'derived') continue;
    const parent = notes.get(e.from), child = notes.get(e.to) ?? direct.get(e.to);
    if (!parent || !child || child === root || child.family === 'run') continue;
    if (e.via && (!inputs.get(e.via)?.has(parent.entry!) || !inputs.get(e.via)?.has(child.entry!))) continue;
    move(parent, child, e);
  }
  // Remove moved items once per branch, including very wide hit lists.
  const seen = new Set<LineageNode>([root, ...direct.values(), ...notes.values()]);
  for (const item of seen) item.children = item.children.filter(c => c.parents[0] === item);
  const relationships = edges.filter(e => ['derived','proposed','related','written'].includes(e.kind));
  const later = relationships.some(e => (e.from === graph.root || notes.has(e.from)) &&
    byId.has(e.to) && isLater(byId.get(e.to)!));
  const changes = new Map<LineageNode, LineageNode[]>();
  if (includeLater && later) {
    const next = new Map<string, BotMemoryGraphEdge[]>();
    for (const e of relationships) {
      const list = next.get(e.from) ?? [];
      list.push(e); next.set(e.from, list);
    }
    const future = new Map<string, LineageNode>();
    const queue = [root, ...notes.values()];
    // The follow-up view starts at the source diaries, not at tool calls.
    for (const item of queue) item.children = [];
    for (const source of queue) for (const edge of next.get(source.key) ?? []) {
      const record = byId.get(edge.to);
      if (!record || (!isLater(record) && !(source.family === 'later' && edge.kind === 'written' && record.kind === 'note'))) continue;
      if (notes.has(record.id)) continue;
      let item = future.get(record.id);
      if (!item) {
        item = node(record.id, 'later', 'growth', record);
        item.day = dateLabel(record); future.set(item.key, item); queue.push(item);
      }
      attach(source, item, edge.kind);
      if (source.family === 'note') {
        const list = changes.get(source) ?? [];
        list.push(item); changes.set(source, list);
      }
    }
    root.followUp = true;
    for (const source of changes.keys()) {
      source.edge = 'related';
      source.count = changes.get(source)!.length;
      root.children.push(source);
    }
  }
  const duplicates = new Map<string, LineageNode[]>();
  let shared = 0;
  for (const item of notes.values()) {
    item.multiple = sources.get(item.key)?.size ?? 0;
    if (item.multiple > 1) shared++;
    const key = JSON.stringify([item.entry!.title, item.day]);
    const siblings = duplicates.get(key) ?? [];
    siblings.push(item); duplicates.set(key, siblings);
  }
  for (const list of duplicates.values()) if (list.length > 1) list.forEach((item, i) => { item.ordinal = i + 1; });
  for (const item of seen) sortDates(item.children);

  // A shared entry has one location in the overview. When opening a call,
  // restore all of its receipts, even those placed under a different call.
  function focus(item: LineageNode) {
    if (includeLater) {
      if (item.family === 'note') return { ...item, children: changes.get(item) ?? [] };
      if (item.family === 'fold' && item.children.every(n => n.family === 'note')) {
        const placed = new Set<LineageNode>();
        return { ...item, children: item.children.map(n => {
          const children = (changes.get(n) ?? []).filter(child => !placed.has(child));
          for (const child of children) placed.add(child);
          return { ...n, children };
        }) };
      }
    }
    if (item.family !== 'step' && item.family !== 'run') return item;
    const branches = item.family === 'run' && item.entry && isQueryStep(item.entry) ? item.children : [item];
    const included = new Set<LineageNode>([item]);
    for (const n of included) for (const child of n.children) included.add(child);
    const missing = new Map<LineageNode, LineageNode>();
    for (const branch of branches) for (const step of branch.steps) for (const hit of inputs.get(step.id) ?? []) {
      const note = notes.get(hit.id)!;
      if (!included.has(note) && !missing.has(note)) missing.set(note, branch);
    }
    if (!missing.size) return item;
    const extra = new Map<LineageNode, LineageNode[]>();
    for (const [note, owner] of missing) {
      const parent = note.parents[0];
      const placement = parent && missing.get(parent) === owner ? parent : owner;
      const children = extra.get(placement) ?? [];
      children.push({ ...note, hue: owner.hue, children: [] });
      extra.set(placement, children);
    }
    // Limit restored hits to this call's evidence. Other calls may have
    // expanded a common note with additional descendants of their own.
    for (const [parent, children] of extra) for (const child of children) {
      child.children = extra.get(notes.get(child.key)!) ?? [];
      if (parent.family !== 'note') child.edge = undefined;
    }
    const complete = branches.map(branch => {
      const children = [...branch.children];
      for (const note of extra.get(branch) ?? []) children.push(note);
      sortDates(children);
      return { ...branch, children };
    });
    return branches[0] === item ? complete[0]! : { ...item, children: complete };
  }
  return { root, sources, inputs, focus, later, shared, first: ordered[0], total: notes.size };
}

function sortDates(children: LineageNode[]) {
  if (children.length > 1 && children.every(c => c.family === 'note')) {
    children.sort((a,b) => (a.day ?? '').localeCompare(b.day ?? ''));
  }
}

export type Position = { item: LineageNode; x: number; depth: number; parent?: Position; folded: boolean };
export type Strand = { from: Position; to: Position; shared: boolean };
function pack(items: LineageNode[], slots: number, parent: LineageNode) {
  if (items.length <= slots) return items;
  const result: LineageNode[] = [];
  // Prefer calendar boundaries. The fallback also works for thousands of
  // records on one day and makes every drill-down strictly smaller.
  let start = 0;
  for (let parts = slots; parts > 0; parts--) {
    const size = Math.ceil((items.length - start) / parts);
    let end = start + size;
    if (parts > 1 && items[end]?.day) {
      const drift = Math.min(48, Math.floor(size * .55));
      for (let d = 0; d <= drift; d++) {
        const ix = [end - d, end + d].find(i => i > start && i <= items.length - parts + 1 && items[i - 1]?.day !== items[i]?.day);
        if (ix !== undefined) { end = ix; break; }
      }
    }
    if (end === start + 1) result.push(items[start]!);
    else {
      const group = node('fold/' + items[start]!.key + '/' + (end - start), 'fold', parent.hue);
      group.children = items.slice(start, end); group.count = end - start;
      if (group.children.every(c => c.family === 'step' || c.family === 'run')) group.hue = items[start]!.hue;
      result.push(group);
    }
    start = end;
  }
  return result;
}

/** Reserve horizontal space by visible descendants. Traversal depth and the
 * number of rendered tips are bounded independently of the input graph. */
export function layoutLineage(root: LineageNode, columns: number, maxDepth = 3) {
  const points: Position[] = [], strands: Strand[] = [];
  const visible = new Map<string, Position>();
  // Stop counting as soon as a subtree is wider than the entire viewport.
  const demand = (n: LineageNode, level: number): number => {
    if (level >= maxDepth || !n.children.length || n.family === 'fold' && !root.followUp) return 1;
    let needed = 0;
    for (const c of n.children) {
      needed += demand(c, level + 1);
      if (needed >= columns) break;
    }
    return needed;
  };
  let depth = 0, tips = 0;
  const visit = (item: LineageNode, level: number, budget: number, parent?: Position) => {
    const here: Position = { item, depth: level, x: 0, parent, folded: false };
    points.push(here); visible.set(item.key, here);
    depth = Math.max(level, depth);
    if (parent) strands.push({ from: parent, to: here, shared: false });
    const grouped = item.family === 'fold' && level === 1 && (
      root.followUp && item.children.every(n => n.family === 'note') ||
      item.children.every(n => n.family === 'step' || n.family === 'run')
    );
    if (!item.children.length || level >= maxDepth || item.family === 'fold' && level > 0 && !grouped) {
      here.x = tips++; here.folded = !!item.children.length;
      return here;
    }
    const records = grouped ? item.children.flatMap(n => n.children) : item.children;
    if (grouped) sortDates(records);
    const slots = item.followUp && records.length > budget ? Math.max(2, Math.floor(budget / 2)) : budget;
    const children = pack(records, slots, item);
    if (grouped) {
      here.folded = true;
      if (!children.length) { here.x = tips++; return here; }
      if (root.followUp) for (const child of children) if (child.family === 'fold') child.hue = 'growth';
    }
    const allocations = children.map(() => 1);
    const limits = children.map(c => demand(c, level + 1));
    const weights = limits.map(size => Math.sqrt(size));
    for (let i = children.length; i < budget; i++) {
      let best = -1, value = 0;
      for (let j = 0; j < children.length; j++) {
        if (allocations[j]! >= limits[j]!) continue;
        if (weights[j]! / allocations[j]! > value) { best = j; value = weights[j]! / allocations[j]!; }
      }
      if (best < 0) break;
      allocations[best]!++;
    }
    const firstTip = tips;
    children.forEach((child,i) => visit(child, level + 1, allocations[i]!, here));
    here.x = (firstTip + tips - 1) / 2;
    return here;
  };
  visit(root, 0, Math.max(2, columns));
  for (const p of points) if (p.item.family === 'fold' && p.parent) {
    for (const hidden of p.item.children) if (!visible.has(hidden.key)) visible.set(hidden.key, p);
  }
  for (const point of points) {
    const joins = new Set<Position>();
    const items = point.item.family === 'fold' ? point.item.children : [point.item];
    for (const child of items) for (const parent of child.parents) {
      const other = visible.get(parent.key);
      if (other && point.parent && other !== point.parent && other !== point) joins.add(other);
    }
    for (const from of joins) strands.push({ from, to: point, shared: true });
  }
  return { points, strands, depth, tips };
}

export function lineageLabel(item: LineageNode, zh: boolean): [string,string] {
  const n = item.entry;
  const count = (amount: number) => zh ? amount + ' 篇' : amount + (amount === 1 ? ' entry' : ' entries');
  const day = (v: string) => zh ? Number(v.slice(5,7)) + '月' + Number(v.slice(8,10)) + '日' : v.slice(5).replace('-', '/');
  if (item.family === 'root') return [item.followUp ? zh ? '梦境与成长' : 'Reflections' : zh ? '本轮对话' : 'This turn', ''];
  if (item.family === 'fold') {
    const first = item.children[0]!, last = item.children.at(-1)!;
    if (item.children.every(c => c.family === 'step' || c.family === 'run')) {
      const start = first.steps[0]?.seq, end = last.steps.at(-1)?.seq;
      const order = start && end ? '#' + start + '–' + end : zh ? item.count + ' 项' : item.count + ' steps';
      const a = title(first.entry!, zh), b = title(last.entry!, zh);
      if (first.entry?.query && isQueryStep(first.entry)) return [first.entry.query, order];
      return [a === b ? a : a + ' · ' + b, order];
    }
    if (item.children.every(c => c.family === 'later')) {
      const same = item.children.every(c => c.entry?.title === first.entry?.title);
      return [same ? title(first.entry!, zh) : zh ? '关联记录' : 'Linked records', zh ? item.count + ' 条' : item.count + ' records'];
    }
    if (item.children.every(c => c.family === 'note')) {
      const start = first.day, end = last.day;
      const range = start && end ? start === end ? day(start)
        : start.slice(0,4) !== end.slice(0,4) ? start.slice(0,4) + ' – ' + end.slice(0,4)
        : zh && start.slice(0,7) === end.slice(0,7) ? Number(start.slice(5,7)) + '月' + Number(start.slice(8)) + '–' + Number(end.slice(8)) + '日'
        : day(start) + ' – ' + day(end) : zh ? '日记' : 'Entries';
      return [range, zh ? item.count + ' 篇日记' : count(item.count)];
    }
    return [zh ? '展开分支' : 'Open branch', zh ? item.count + ' 项' : item.count + ' items'];
  }
  if (item.family === 'note' || item.family === 'later') {
    const when = item.day ? day(item.day) : '';
    return [title(n!, zh), [when,item.ordinal && '№ ' + item.ordinal].filter(Boolean).join(' · ')];
  }
  const label = n!.activity === 'thread' ? zh ? '记忆追溯' : 'Trace' : title(n!, zh);
  const calls = item.steps.length;
  const seq = n!.seq;
  if (n!.kind === 'recent') return [label, [seq && '#' + seq, evidenceSummary(n!, zh)].filter(Boolean).join(' · ')];
  if (n!.status && n!.status !== 'ok') return [label, statuses[n!.status][zh ? 0 : 1]!];
  const amount = item.count ? count(item.count) : n!.count !== undefined ? (zh ? n!.count + ' 条' : n!.count + ' records') : '';
  const tally = item.repeated ? zh ? amount + ' · ' + item.repeated + ' 篇重合' : amount + ' · ' + item.repeated + ' shared' : amount;
  if (item.family === 'run') {
    const last = item.steps.at(-1)?.seq;
    const order = seq && last && last - seq === calls - 1 ? '#' + seq + '–' + last
      : seq && last && calls === 2 ? '#' + seq + ' / #' + last : zh ? calls + ' 次' : calls + ' calls';
    if (isQueryStep(n!) && !item.count) return [label, zh ? calls + ' 次检索' : calls + ' calls'];
    return [label, item.repeated && n!.activity === 'read' ? tally : [order,amount].filter(Boolean).join(' · ')];
  }
  if (n!.query && isQueryStep(n!)) return [n!.query, [seq && '#' + seq, amount].filter(Boolean).join(' · ')];
  if (n!.activity === 'thread' && seq) return [zh ? '第 ' + seq + ' 步' : 'Step ' + seq, tally];
  return [label, [seq && '#' + seq, amount].filter(Boolean).join(' · ')];
}
