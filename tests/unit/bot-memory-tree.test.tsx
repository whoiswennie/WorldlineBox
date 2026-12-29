// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotRequest, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { BotMemoryGraph } from '../../src/shared/companion-memory-graph';
import { BotMessageMemoryPanel } from '../../src/renderer/companion-bot/BotMessageMemoryPanel';
import { memoryLineage, layoutLineage } from '../../src/renderer/companion-bot/bot-memory-lineage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const date = '2026-03-05T11:00:00.000Z';
const avatar = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E';
function sample(size = 4): BotMemoryGraph {
  const graph: BotMemoryGraph = {
    revision: 'test', recorded: true, partial: false, toolsRecorded: true, root: 'turn', query: '这关的桥怎么改的？',
    nodes: [
      { id: 'turn', kind: 'message', title: '本轮对话', date },
      { id: 'auto', kind: 'passive', title: '被动召回' },
      { id: 'thread', kind: 'thread', title: '记忆脉络' },
      { id: 'search', kind: 'tool', title: '主动追溯', activity: 'thread', seq: 1 },
      { id: 'other', kind: 'note', title: '间接关联' },
      { id: 'dream', kind: 'dream', title: '后续梦境' },
    ],
    edges: [
      { from: 'turn', to: 'auto', kind: 'retrieved' },
      { from: 'turn', to: 'thread', kind: 'retrieved' },
      { from: 'turn', to: 'search', kind: 'queried' },
      { from: 'thread', to: 'n0', kind: 'retrieved' },
      { from: 'search', to: 'n0', kind: 'queried' },
      { from: 'n0', to: 'other', kind: 'derived' },
      { from: 'n0', to: 'dream', kind: 'related' },
      { from: 'other', to: 'n0', kind: 'related' },
    ],
  };
  for (let i = 0; i < size; i++) {
    graph.nodes.push({ id: 'n' + i, kind: 'note', title: '石桥 ' + i, excerpt: '正文只在详情里出现', date });
    graph.edges.push({ from: 'auto', to: 'n' + i, kind: 'retrieved' });
  }
  return graph;
}
async function mount(memory: BotMemoryGraph) {
  const host = document.createElement('div');
  host.className = 'bot-workspace';
  document.body.append(host);
  const root = createRoot(host);
  const requests: BotRequest[] = [];
  const open = vi.fn(), close = vi.fn();
  const api: WorldlineBoxBotApi = {
    onEvent() { return () => undefined; },
    async request(request) { requests.push(request); return { ok: true, memory }; },
  };
  onTestFinished(async () => { await act(() => root.unmount()); host.remove(); });
  await act(async () => root.render(<BotMessageMemoryPanel api={api} companions={[{ id: 'a', name: '小桥', avatar, persona: '', createdAt: date }]}
    onOpenMemory={open} locale="zh-CN" messageId="turn" conversationId="room" onClose={close} />));
  const click = (selector: string) => act(async () => {
    const button = host.querySelector<HTMLButtonElement>(selector)!;
    expect(button, selector).toBeTruthy();
    button.focus(); button.click();
  });
  return { host, click, requests, open, close };
}

it('defaults to a bounded tree, reads one record and never requests a new search during inspection', async () => {
  const { host, requests, click, close } = await mount(sample(5000));
  expect(host.querySelector('[data-view="tree"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector<HTMLImageElement>('.bmt-origin .bot-avatar img')?.src).toBe(avatar);

  expect(host.querySelectorAll('.bmt-point').length).toBeLessThan(36);
  expect(host.querySelectorAll('.bmt-strands path').length).toBeGreaterThan(3);
  expect(host.querySelector('canvas,.bmm-plane,input,.bmm-details,.bmt-pages')).toBeNull();
  expect(host.textContent).not.toMatch(/正文只在|间接关联|后续梦境|现在追溯/);
  for (let i = 0; i < 6 && !host.querySelector('[data-cell=n0]'); i++) {
    await click('.bmt-point[data-family=fold] button[data-folded=true]');
    expect(host.querySelectorAll('.bmt-point').length).toBeLessThan(36);
  }
  await click('[data-cell=n0]');
  expect(host.querySelector('.bmt-drawer .bmm-info h3')?.textContent).toBe('石桥 0');
  expect(host.querySelector('details')?.open).toBe(false);
  expect(host.querySelector('.bmm-neighbors')).toBeNull();
  expect(host.querySelectorAll('.bmt-sources button')).toHaveLength(3);
  expect(host.querySelector('.bmt-sources')?.textContent).toContain('#1 主动追溯');
  await act(() => {
    host.querySelector('.bmt-drawer')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector('.bmt-drawer')).toBeNull();
  await click('.bmt-meta button:last-of-type');
  expect(host.querySelector('.bmt-origin')).toBeTruthy();
  expect(requests).toEqual([{ type: 'memory.graph', companionId: 'a', conversationId: 'room', messageId: 'turn' }]);
});

it('shows each original query with just its returned chunks, preserving order and shared diary hits', async () => {
  const g = sample(0);
  g.nodes.splice(1); g.edges = [];
  const steps = Array.from({ length: 11 }, (_, i) => ({
    id: 's' + i, kind: 'tool' as const, title: '语义查询', activity: 'semantic' as const,
    seq: i + 1, query: '石桥关卡 ' + (i + 1), count: 8,
  }));
  for (const step of steps) {
    g.nodes.push(step);
    g.edges.push({ from:'turn', to:step.id, kind:'queried' });
  }
  for (let i = 7; i >= 1; i--) {
    const id = 'n' + i;
    g.nodes.push({ id, kind:'note', title:'关卡日记 ' + i, noteId:id, date, excerpt:'其余步骤的摘要',
      citations: steps.flatMap(({ seq }) => [
        { kind:'tool' as const, seq, rank:i, excerpt:'第' + seq + '次命中 · 石桥关卡片段' + i, score:0.85 },
        ...(i === 1 ? [{ kind:'tool' as const, seq, rank:8, excerptRef:0 }] : []),
      ]) });
    for (const step of steps) g.edges.push({ from:step.id, to:id, kind:'queried' });
  }
  const { host, click, requests, open } = await mount(g);
  await click('.bmt-point[data-family=run] button');
  expect(host.querySelectorAll('.bmq-call')).toHaveLength(11);
  expect(host.querySelector('.bmq-query strong')?.textContent).toBe('石桥关卡 1');
  const shown = () => [...host.querySelectorAll('.bmq-snippet')].map(el => el.textContent);
  expect(shown()).toEqual([1,2,3].map(i => '第1次命中 · 石桥关卡片段' + i));
  await click('.bmq-more');
  expect(shown()).toHaveLength(8);
  expect(shown().at(-1)).toBe(shown()[0]);
  await click('.bmq-list > header button');
  expect(shown()).toEqual([]);
  await click('.bmq-call:nth-child(9) .bmq-query');
  expect(shown()).toEqual([1,2,3].map(i => '第9次命中 · 石桥关卡片段' + i));
  await click('.bmq-hit');
  expect(host.querySelector('.bmq-actions')?.textContent).toContain('0.8500');
  await click('.bmq-actions button');
  expect(open).toHaveBeenCalledWith('a','archive','n1',undefined);
  await click('.bmq-call > footer button:last-child');
  expect(host.querySelector('.bmm-info .bmq-snippet')?.textContent).toBe('第9次命中 · 石桥关卡片段1');
  expect(requests).toHaveLength(1);
});

it('distinguishes a missing excerpt from an empty search without borrowing a passive hit', async () => {
  const g = sample(0);
  g.nodes.splice(1); g.edges = [];
  g.nodes.push({ id:'n', kind:'note', title:'关卡日记', excerpt:'其他调用的片段',
    citations:[{ kind:'passive', excerptRef:-1 }, { kind:'tool', seq:1, rank:1 }] });
  for (const seq of [1,2]) {
    const id = 's' + seq;
    g.nodes.push({ id, seq, kind:'tool', title:'语义查询', activity:'semantic', count:seq === 1 ? 1 : 0 });
    g.edges.push({ from:'turn', to:id, kind:'queried' });
  }
  g.edges.push({ from:'s1', to:'n', kind:'queried' });
  const { host, click } = await mount(g);
  await click('.bmt-point[data-family=run] button');
  expect(host.querySelector('.bmq-snippet')?.textContent).toBe('未留存本次命中片段');
  expect(host.querySelector('.bmq-list')?.textContent).not.toContain('其他调用的片段');
  await click('.bmq-call:nth-child(2) .bmq-query');
  expect(host.querySelector('.bmq-empty')?.textContent).toBe('这次没有命中');
});

it('keeps fresh traces, indirect links, orphan tools and later reviews out of historical branches', () => {
  const graph = sample();
  graph.nodes.push({ id: 'trace', kind: 'trace', title: '现在追溯' }, { id: 'orphan', kind: 'tool', title: '语义查询' });
  graph.edges.push({ from: 'turn', to: 'trace', kind: 'queried' }, { from: 'trace', to: 'other', kind: 'retrieved' },
    { from: 'auto', to: 'other', kind: 'expanded', via: 'trace' }, { from: 'auto', to: 'n0', kind: 'retrieved' });
  const { root, sources, total, shared, later } = memoryLineage(graph);
  expect(total).toBe(4);
  expect(shared).toBe(1);
  expect(root.children.map(n => n.key)).toEqual(['auto', 'thread', 'search']);
  expect(sources.get('n0')?.size).toBe(3);
  const layout = layoutLineage(root, 9);
  expect(layout.points.filter(p => p.item.key === 'n0')).toHaveLength(1);
  expect(layout.strands.filter(s => s.shared)).toHaveLength(2);
  expect(later).toBe(true);
});

it('moves to recorded steps, related changes and local filters without invoking a retriever', async () => {
  const { host, click, requests, open } = await mount(sample());
  await click('.bmt-sequence');
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('被动召回');
  await click('[data-view="tree"]');
  await click('.bmt-footer button:nth-child(2)');
  expect(host.querySelector('path[data-from=n0][data-to=dream]')).toBeTruthy();
  await click('[data-cell=dream]');
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('后续梦境');
  await click('.bmt-drawer>button');
  await click('.bmt-footer button[aria-pressed]');
  expect(host.querySelector('[data-cell=dream]')).toBeNull();
  await click('.bmt-search');
  expect(host.querySelector('input[type=search]')).toBeTruthy();
  await click('[data-view="tree"]');
  await click('.bmt-footer button:first-child');
  expect(open).toHaveBeenCalledWith('a', 'archive', undefined, undefined);
  expect(requests).toHaveLength(1);
});

it('keeps catalogue pages and failed calls in the sequence without counting them as reads', async () => {
  const graph = sample();
  graph.nodes.push({ id: 'list', kind: 'tool', activity: 'catalog', title: '浏览日记', seq: 2 },
    { id: 'read', kind: 'tool', activity: 'read', title: '阅读日记', seq: 3 },
    { id: 'failed', kind: 'tool', activity: 'read', title: '阅读日记', status: 'failed', seq: 4 });
  for (const id of ['list','read','failed']) graph.edges.push({ from: 'turn', to: id, kind: 'queried' });
  graph.edges.push({ from: 'list', to: 'other', kind: 'queried' }, { from: 'list', to: 'n3', kind: 'queried' },
    { from: 'read', to: 'n3', kind: 'queried' }, { from: 'failed', to: 'other', kind: 'queried' });
  const { host, click } = await mount(graph);
  expect(host.querySelector('[data-cell=list],[data-cell=failed]')).toBeNull();
  expect(host.querySelectorAll('[data-cell=n3]')).toHaveLength(1);
  await click('[data-cell=n3]');
  expect(host.querySelector('.bmt-sources')?.textContent).toContain('#3 阅读日记');
  expect(host.querySelector('.bmt-sources')?.textContent).not.toContain('#2');
  await click('.bmt-sources button:last-child');
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('阅读日记');
  expect(host.querySelector('.bmm-timeline')?.textContent).toContain('浏览日记');
});

it('renders an honest empty state for a missing turn even when a separate probe has hits', async () => {
  const graph = sample();
  graph.recorded = false;
  graph.nodes[0]!.query = '当时的问题';
  graph.trace = { status: 'complete' };
  graph.query = '后来填入的查询';
  graph.nodes.push({ id: 'trace', title: '现在追溯', kind: 'trace' });
  graph.edges = [{ from: 'turn', to: 'trace', kind: 'queried' }, { from: 'trace', to: 'n0', kind: 'retrieved' }];
  const { host, requests } = await mount(graph);
  expect(host.textContent).toContain('未留存本轮召回明细');
  expect(host.textContent).toContain('当时的问题');
  expect(host.textContent).not.toContain('后来填入的查询');
  expect(host.querySelector('.bmt-chart')).toBeNull();
  expect(requests).toHaveLength(1);
});

it('retains verified generations, handles cycles and opens a deeper subtree without a round trip', async () => {
  const graph = sample(7);
  for (let i = 1; i <= 6; i++) graph.edges.push({ from:'n' + (i - 1), to:'n' + i, kind:'expanded', via:'auto' });
  graph.edges.push({ from:'n6', to:'n0', kind:'expanded', via:'auto' });
  const { host, click, requests } = await mount(graph);
  expect(host.querySelector('path[data-from=n0][data-to=n1][data-edge=expanded]')).toBeTruthy();
  expect(host.querySelector('[data-cell=n2]')).toBeNull();
  await click('[data-cell=n1]');
  expect(host.querySelector('[data-cell=n4]')).toBeTruthy();
  await click('[data-cell=n4]');
  expect(host.querySelector('[data-cell=n6]')).toBeTruthy();
  expect(host.querySelector('[data-cell=n0]')).toBeNull();
  await click('.bmt-meta button:first-child');
  expect(host.querySelector('[data-cell=n1]')).toBeTruthy();
  expect(requests).toHaveLength(1);
});

it('restores all shared hits when drilling into a later call without inventing a descent from sequence alone', async () => {
  const graph = sample();
  graph.nodes.push({ id:'later', kind:'tool', activity:'thread', title:'主动追溯', seq:2 });
  graph.edges.push({ from:'turn', to:'later', kind:'queried' }, { from:'search', to:'later', kind:'followed' },
    { from:'later', to:'n1', kind:'queried' }, { from:'later', to:'n2', kind:'queried' },
    { from:'n0', to:'n2', kind:'expanded', via:'later' });
  const { host, click, requests } = await mount(graph);
  expect(host.querySelector('path[data-from=search][data-to=later],path[data-from=n0][data-to=n2]')).toBeNull();
  await click('[data-cell=later]');
  expect(host.querySelectorAll('.bmt-point[data-family=note]')).toHaveLength(2);
  expect(host.querySelector('path[data-from=later][data-to=n2]')).toBeTruthy();
  await click('[data-cell=n2]');
  expect(host.querySelector('.bmt-sources')?.textContent).toContain('#2 主动追溯');
  expect(requests).toHaveLength(1);
});

it('filters by shared sources locally and keeps a verified expansion on its originating branch', async () => {
  const graph = sample();
  graph.edges.push({ from: 'thread', to: 'n1', kind: 'retrieved' },
    { from: 'n0', to:'n1', kind: 'expanded', via: 'thread' });
  const { host, click, requests } = await mount(graph);
  expect(host.querySelector('path[data-from=thread][data-to=n0][data-edge=branch]')).toBeTruthy();
  expect(host.querySelector('path[data-from=n0][data-to=n1][data-edge=expanded]')).toBeTruthy();
  await click('.bmt-shared');
  expect(host.querySelector('.bmt-meta')?.textContent).toContain('2 篇有多个来源');
  expect(host.querySelectorAll('.bmt-point[data-family=note]')).toHaveLength(2);
  expect(host.querySelector('[data-cell=n2]')).toBeNull();
  await click('.bmt-meta button');
  await click('[data-cell=search]');
  expect(host.querySelector('[data-cell=n0]')).toBeTruthy();
  expect(host.querySelector('[data-cell=n1]')).toBeNull();
  expect(requests).toHaveLength(1);
});

it('connects dreams to all their source entries, even when a date group obscures the primary source', () => {
  const graph = sample(30);
  graph.nodes.push({ id: 'review', kind: 'review', title: '整理审阅' });
  graph.edges.push({ from: 'dream', to: 'review', kind: 'derived' });
  for (let i = 1; i < 30; i++) graph.edges.push({ from: 'n' + i, to: 'dream', kind:'related' });
  const { root, focus } = memoryLineage(graph, true);
  const groups = layoutLineage(root, 8);
  const last = groups.points.filter(p => p.item.family === 'fold' && p.depth === 1).at(-1)!;
  const view = layoutLineage(focus(last.item), 9);
  expect(view.points.filter(p => p.item.key === 'dream')).toHaveLength(1);
  expect(view.points.filter(p => p.item.key === 'review')).toHaveLength(1);
  expect(view.strands.filter(s => s.to.item.key === 'dream')).toHaveLength(last.item.count);
});
