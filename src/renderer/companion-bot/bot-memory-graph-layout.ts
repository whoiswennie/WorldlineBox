import type { BotMemoryGraph, BotMemoryGraphNode, BotMemoryGraphEdge } from '../../shared/companion-memory-graph';
import { exactLocalTime, localDay } from './bot-date';

export type Entry = BotMemoryGraphNode;
export const isQueryStep = (n: Entry) => n.kind === 'tool' &&
  (n.activity === 'semantic' || n.activity === 'thread' || n.activity === 'windows' || n.title === '语义查询');
export type Point = { x: number; y: number };
export type Cell = Point & { node: Entry; children: Cell[]; links: Link[]; primary?: Link; radius: number; index: number; weight: number };
export type Link = { start: Cell; end: Cell; kind: BotMemoryGraphEdge['kind']; live: boolean; via?: string };
export const kinds: Record<Entry['kind'], [string, string]> = {
  dream: ['梦境', 'Dream'], review: ['整理审阅', 'Review'],
  growth: ['后续成长', 'Later growth'],
  message: ['这条消息', 'Message'], passive: ['被动召回', 'Passive recall'], thread: ['记忆脉络', 'Memory thread'],
  window: ['正文补查', 'Text search'], history: ['历史上下文', 'Chat history'], recent: ['近期经历', 'Recent activity'], context: ['系统参考', 'Context'],
  tool: ['工具调用', 'Tool call'], write: ['日记写入', 'Diary change'], note: ['日记', 'Diary'],
  tag: ['共同标签', 'Shared tag'], suggestion: ['校准建议', 'Suggestion'], trace: ['现在追溯', 'New trace'],
};
export const edgeNames: Record<Link['kind'], [string, string]> = {
  followed: ['调用顺序', 'Call order'], expanded: ['扩展', 'Expanded'],
  retrieved: ['召回', 'Retrieved'], derived: ['来自', 'Derived'], queried: ['查找', 'Queried'],
  written: ['写入', 'Written'], related: ['关联', 'Related'], tagged: ['标签', 'Tagged'], proposed: ['建议', 'Proposed'],
};
export const statuses = { ok: ['已完成', 'Completed'], pending: ['处理中', 'Pending'], failed: ['未完成', 'Failed'], unavailable: ['不可用', 'Unavailable'] };
export const names: Record<string, string> = { 本轮对话: 'This turn', 被动召回: 'Passive recall', 记忆脉络: 'Memory thread',
  正文补查: 'Text search', 历史上下文: 'Chat history', 系统参考: 'Context', 写入日记: 'Save entry',
  近期经历: 'Recent activity', 浏览时段: 'Browse time slots', 查阅经历: 'Read activity', 申请整理: 'Request summary',
  更新日记: 'Edit entry', 整理日记: 'Organize', 校准建议: 'Suggestion', 现在追溯: 'New trace',
  语义查询: 'Semantic search', 查找原话: 'Find messages', 回读对话: 'Read messages', 浏览日记: 'Browse entries',
  阅读日记: 'Read entry', 核对引文: 'Check citation', 记忆探索: 'Explore', 语义组: 'Semantic groups',
  遗忘: 'Forget', 记忆维护: 'Maintenance', 主动追溯: 'Trace history', 正文查找: 'Find text', 几何诊断: 'Geometry',
  联想日记: 'Associated entries', 月度时间线: 'Monthly timeline', 训练状态: 'Training', 短期记忆: 'Recent memory',
  全文查询: 'Full text', 记忆回执: 'Memory receipt', 成长反思: 'Growth reflection', 上下文分析: 'Context analysis',
  语义子图: 'Semantic subgraph', 关联路径: 'Link paths', 记忆库: 'Memory libraries', 文档列表: 'Documents',
  标签查询: 'Tag query', 语义导航: 'Semantic navigation', 经历日记: 'Experience diary', 每日回顾: 'Daily review', 成长记录: 'Growth record',
  梦境: 'Dream', 梦境候选: 'Dream candidate', 整理建议: 'Organization proposal', 日记整理: 'Diary organization', 整理审阅: 'Organization review' };
export function title(node: Entry, zh: boolean) {
  const label = node.title.replace(/\s+/gu, ' ').trim();
  return (!zh && node.kind !== 'note' && node.kind !== 'tag' && Object.hasOwn(names, label) ? names[label] : label)
    || kinds[node.kind][zh ? 0 : 1];
}
export function short(text: string, limit: number) {
  let length = 0, value = '';
  for (const ch of text) {
    length += ch.codePointAt(0)! > 255 ? 2 : 1;
    if (length > limit) return value.trimEnd() + '…';
    value += ch;
  }
  return value;
}
export function dateLabel(node: Pick<Entry, 'date'>, full = false) {
  if (!node.date) return;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(node.date)) return node.date;
  const date = new Date(node.date);
  if (Number.isFinite(date.getTime())) return full ? exactLocalTime(date) : localDay(date);
}
export function tone(node: Entry) {
  if (node.kind === 'growth' || node.kind === 'dream' || node.kind === 'review') return 'growth';
  if (node.kind === 'trace') return 'live';
  if (node.kind === 'tag' || node.kind === 'suggestion') return 'gold';
  if (node.kind === 'note' || node.kind === 'write') return 'blue';
  if (node.kind === 'history' || node.kind === 'tool' || node.kind === 'context') return 'slate';
  return 'iris';
}

/** Like VCPChat's memo-graph, derive a breadth-first tree only for layout.
 * Keep the actual edges, including shared diaries and tags, for drawing. */
export function arrange(graph: BotMemoryGraph) {
  const cells = new Map<string, Cell>();
  for (const node of graph.nodes) {
    if (cells.has(node.id)) continue;
    const radius = node.id === graph.root ? 35 : node.kind === 'tag' ? 13 : node.kind === 'note' ? 19 : 24;
    cells.set(node.id, { node, x: 0, y: 0, radius, children: [], links: [], weight: 1, index: cells.size });
  }
  const root = cells.get(graph.root)!;
  const seen = new Set<string>(), links: Link[] = [];
  const outgoing = new Map<Cell, Cell[]>(), neighbors = new Map<Cell, Cell[]>();
  const add = (map: Map<Cell, Cell[]>, a: Cell, b: Cell) => {
    const list = map.get(a);
    if (list) list.push(b); else map.set(a, [b]);
  };
  for (const edge of graph.edges) {
    const start = cells.get(edge.from), end = cells.get(edge.to), key = JSON.stringify([edge.from, edge.to, edge.kind, edge.via]);
    if (!start || !end || start === end || seen.has(key)) continue;
    seen.add(key);
    const live = end.node.kind === 'trace' || start.node.kind === 'trace' || edge.via === 'trace';
    const link = { start, end, kind: edge.kind, live, via: edge.via };
    links.push(link);
    start.links.push(link); end.links.push(link);
    // Only a recorded incoming edge can act as the primary branch. Shared
    // tags and chronological neighbors do not imply a parent-child relation.
    if (!end.primary && end !== root && edge.kind !== 'followed' && edge.kind !== 'related' && edge.kind !== 'tagged') {
      end.primary = link;
    }
    if (!live && edge.kind !== 'followed') add(outgoing, start, end);
    add(neighbors, start, end);
    add(neighbors, end, start);
  }
  // A shared entry is still historical when a second, present-day probe finds it.
  const then = new Set([root]);
  for (const cell of then) for (const next of outgoing.get(cell) ?? []) then.add(next);
  const fresh = new Set([...cells.values()].filter(c => c.node.kind === 'trace'));
  for (const link of links) {
    if (link.live && link.end !== root) fresh.add(link.end);
  }
  const queue = [root], placed = new Set(queue);
  for (const cell of queue) for (const next of neighbors.get(cell) ?? []) {
    if (placed.has(next)) continue;
    placed.add(next);
    cell.children.push(next);
    queue.push(next);
  }
  // A handful of shared tags can turn even a short turn into a dense web.
  // Switch to the focused canvas before the SVG's all-edge view is crowded.
  const dense = cells.size > 32 || links.length > 45 || [...cells.values()].some(cell => cell.links.length > 12);
  if (dense) {
    // Reserve neighboring slots for a small sample of each primary branch.
    // Navigation stays in breadth-first order even when large branches have
    // their remaining members placed farther out. Every slot is unique.
    for (const cell of cells.values()) if (!placed.has(cell)) queue.push(cell);
    const spatial = queue.slice(0, 7), slotted = new Set(spatial);
    const neighborsOf = (cell: Cell) => {
      let count = 0;
      for (const child of cell.children) {
        if (slotted.has(child) || child.primary?.start !== cell) continue;
        slotted.add(child); spatial.push(child);
        if (++count === 2) break;
      }
    };
    for (const first of queue.slice(1, 7)) neighborsOf(first);
    for (const cell of queue) {
      if (slotted.has(cell)) continue;
      slotted.add(cell); spatial.push(cell);
      neighborsOf(cell);
    }
    let radius = 0, index = 1;
    while (index < spatial.length) {
      const count = Math.min(++radius * 6, spatial.length - index);
      for (let i = 0; i < count; i++) {
        const cell = spatial[index++]!, angle = (i + .37 * radius) * Math.PI * 2 / count;
        cell.x = Math.cos(angle) * radius * 148;
        cell.y = Math.sin(angle) * radius * 108;
      }
    }
    const right = radius * 148 + 90, bottom = radius * 108 + 82;
    return { root, cells, links, then, fresh, queue, dense,
      left: -right, top: -bottom, width: right * 2, height: bottom * 2 };
  }
  for (const cell of [...queue].reverse()) {
    if (cell.children.length) cell.weight = Math.sqrt(cell.children.reduce((n, child) => n + child.weight ** 2, 0));
  }
  const branch = (cell: Cell, angle: number) => {
    const count = cell.children.length;
    if (!count) return;
    const span = cell === root ? Math.PI * 2 : Math.min(2.75, count * .78);
    const total = cell.children.reduce((sum, next) => sum + next.weight, 0);
    let cursor = cell === root ? -.28 - span * cell.children[0]!.weight / (2 * total) : angle - span / 2;
    for (const child of cell.children) {
      const sector = span * child.weight / total, theta = cursor + sector / 2;
      cursor += sector;
      const r = Math.max(cell === root ? 154 : 129, 85 * count / span) + 12 * Math.sin(child.index * 2.4);
      child.x = cell.x + r * Math.cos(theta) * 1.18;
      child.y = cell.y + r * Math.sin(theta) * .94;
      branch(child, theta);
    }
  };
  branch(root, 0);
  // Isolated evidence remains selectable, without drawing a synthetic parent.
  const bottom = Math.max(...queue.map(c => c.y));
  let orphan = 0;
  for (const cell of cells.values()) if (!placed.has(cell)) {
    cell.x = (orphan % 5 - 2) * 135;
    cell.y = bottom + 120 * (1 + Math.floor(orphan++ / 5));
    queue.push(cell);
  }
  // A small, bounded collision pass keeps short labels legible with no
  // continuous animation, even when many notes use the same handful of tags.
  for (let pass = 0; pass < 16; pass++) {
    let moved = false;
    for (let i = 1; i < queue.length; i++) for (let j = 0; j < i; j++) {
      const a = queue[i]!, b = queue[j]!, x = a.x - b.x, y = a.y - b.y;
      const dx = 124 - Math.abs(x), dy = a.radius + b.radius + 47 - Math.abs(y);
      if (dx <= 0 || dy <= 0) continue;
      moved = true;
      const shift = (Math.min(dx, dy) + 1) * (b === root ? 1 : .5);
      if (dx < dy) { a.x += Math.sign(x || 1) * shift; if (b !== root) b.x -= Math.sign(x || 1) * shift; }
      else { a.y += Math.sign(y || 1) * shift; if (b !== root) b.y -= Math.sign(y || 1) * shift; }
    }
    if (!moved) break;
  }
  const ys = queue.map(c => c.y);
  if (queue.length > 20) {
    const spread = queue.map(c => c.x);
    const wider = Math.min(1.43, Math.max(1, 1.48 * (Math.max(...ys) - Math.min(...ys))
      / Math.max(1, Math.max(...spread) - Math.min(...spread))));
    for (const c of queue) c.x *= wider;
  }
  const xs = queue.map(c => c.x);
  const left = Math.min(...xs) - 82, top = Math.min(...ys) - 72;
  return { root, cells, links, then, fresh, queue, dense, left, top, width: Math.max(...xs) + 82 - left, height: Math.max(...ys) + 96 - top };
}
export type Plan = ReturnType<typeof arrange>;
export type Selection = { plan: Plan; selected: Cell; pick(id: string): void; zh: boolean; matched?: ReadonlySet<string> };
