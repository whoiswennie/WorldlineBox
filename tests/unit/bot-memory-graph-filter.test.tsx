// @vitest-environment happy-dom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import type { BotMemoryGraph, BotMemoryGraphNode } from '../../src/shared/companion-memory-graph';
import { focusMemoryGraph, useMessageMemoryFilter } from '../../src/renderer/companion-bot/BotMemoryGraphFilter';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const graph: BotMemoryGraph = {
  revision: 'one', root: 'root', recorded: true, partial: false, toolsRecorded: true,
  nodes: [
    { id: 'root', kind: 'message', title: '问题' },
    { id: 'read', kind: 'passive', title: '语义查询', query: '使用了哪一代菜单', seq: 1 },
    { id: 'note', kind: 'note', title: 'Ｒｉｖｅｒ 游戏菜单', date: '2026-02-03', tags: ['开发', '名称'], traceHits: [{ excerpt: '本次补查片段' }],
      excerpt: '原来叫作开场按钮', citations: [{ kind: 'passive', channel: 'BM25', excerpt: '第二条历史引文', matchedTags: ['主画面'] },
        { kind: 'tool', seq: 7, excerpt: '另一次查询' }] },
    { id: 'tag', kind: 'tag', title: '开发' },
    { id: 'trace', kind: 'trace', title: '回读对话' },
    { id: 'other', kind: 'tool', title: '无关工具', query: '材料' },
    { id: 'growth', kind: 'growth', title: '习惯变化' },
    { id: 'review', kind: 'review', title: '合并计划' },
    { id: 'dream', kind: 'dream', title: '一次梦境' },
  ],
  edges: [
    { from: 'root', to: 'trace', kind: 'queried' }, { from: 'trace', to: 'note', kind: 'retrieved' },
    { from: 'root', to: 'read', kind: 'queried' }, { from: 'read', to: 'note', kind: 'expanded' },
    { from: 'note', to: 'tag', kind: 'tagged' }, { from: 'root', to: 'other', kind: 'queried' },
    { from: 'other', to: 'read', kind: 'followed' }, { from: 'note', to: 'growth', kind: 'derived' },
    { from: 'review', to: 'root', kind: 'related' }, { from: 'root', to: 'dream', kind: 'written' },
  ],
};
let root: Root | undefined, host: HTMLDivElement, last: ReturnType<typeof useMessageMemoryFilter>;
function Harness({ data, zh }: { data: BotMemoryGraph; zh: boolean }) {
  const [selected, pick] = useState(data.root);
  const result = useMessageMemoryFilter(data, zh, selected, pick);
  useLayoutEffect(() => { last = result; }, [result]);
  return <div data-current={selected}>{result.controls}</div>;
}
async function render(data = graph, zh = true) {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host); root = createRoot(host);
  }
  await act(() => root!.render(<Harness data={data} zh={zh} />));
}
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); root = undefined; });
const input = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const button = (name: string) => [...host.querySelectorAll('button')].find(btn => btn.getAttribute('aria-label') === name || btn.textContent?.trim() === name)!;
async function click(name: string) {
  expect(button(name), name).toBeDefined();
  await act(() => button(name).click());
}
async function fill(text: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, shiftKey });
  await act(() => { input().dispatchEvent(event); });
  return event.defaultPrevented;
}

it('indexes localized labels, clues, dates, excerpts and citation tags without changing the graph on plain search', async () => {
  await render();
  expect(last.filtered).toBe(graph);
  expect(button('后续成长').textContent).toContain('1');
  expect(button('整理审阅').textContent).toContain('1');
  expect(button('梦境').textContent).toContain('1');
  await fill('RIVER，主画面 开场按钮 开发 2026年2月3日 BM25');
  expect([...last.matched]).toEqual(['note']);
  expect(last.filtered).toBe(graph);
  await fill('2026年2月');
  expect([...last.matched]).toEqual(['note']);
  await fill('补查片段 开发');
  expect([...last.matched]).toEqual(['note']);
  await fill('第二条历史引文');
  expect([...last.matched]).toEqual(['note']);
  await fill('另一次查询 #7');
  expect([...last.matched]).toEqual(['note']);
  await fill('语义查询  哪一代 #1');
  expect([...last.matched]).toEqual(['read']);
  await fill('passive recall');
  expect([...last.matched]).toEqual(['read']);
  await click('分类摘要');
  expect(host.querySelector('.bmm-filter-types')).toBeNull();
  expect(last.filtered).toBe(graph);
});

it('navigates and wraps between hits without changing layout, then restores all branches with Escape', async () => {
  await render();
  await fill('开发');
  expect([...last.matched]).toEqual(['note','tag']);
  expect(await press('Enter')).toBe(true);
  expect(host.firstElementChild?.getAttribute('data-current')).toBe('note');
  await click('仅看匹配');
  const focused = last.filtered;
  expect(focused?.nodes.map(n => n.id)).toEqual(['root','read','note','tag','trace']);
  expect(focused?.edges).toEqual(graph.edges.slice(0,5));
  expect(last.matched.has('trace')).toBe(false);
  await click('下一处匹配');
  expect(host.firstElementChild?.getAttribute('data-current')).toBe('tag');
  await press('Enter');
  expect(host.firstElementChild?.getAttribute('data-current')).toBe('note');
  await press('Enter', true);
  expect(host.firstElementChild?.getAttribute('data-current')).toBe('tag');
  expect(last.filtered).toBe(focused);
  await fill('');
  await fill('开发');
  expect(last.filtered).toBe(graph);
  await click('仅看匹配');
  expect(await press('Escape')).toBe(true);
  expect(last.filtered).toBe(graph);
  expect(last.active).toBe(false);
  expect(await press('Escape')).toBe(false);
});

it('applies a category and search together, retains only the anchor if empty and resets on a graph change', async () => {
  await render(graph, false);
  await click('Review');
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root', 'review']);
  expect(last.filtered?.edges).toEqual([{ from: 'review', to: 'root', kind: 'related' }]);
  await fill('no such entry');
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root']);
  expect(last.filtered?.edges).toEqual([]);
  expect(button('Next match').disabled).toBe(true);
  expect(host.textContent).toContain('No matches');
  await click('Reset filters');
  expect(last.filtered).toBe(graph);
  await click('Diary');
  await fill('2026/2/3');
  expect([...last.matched]).toEqual(['note']);
  const other = { ...graph, revision: 'two' };
  await render(other, false);
  expect(input().value).toBe('');
  expect(last.active).toBe(false);
  expect(last.filtered).toBe(other);
  await render(graph, false);
  expect(last.filtered).toBe(graph);
});

it('summarizes only matching diaries, deduplicates tags per diary and never repeats raw excerpts', async () => {
  const data: BotMemoryGraph = { ...graph, nodes: [...graph.nodes,
    { id: 'first', kind: 'note', title: '设计', date: '2025-08-01', excerpt: '不应摘录正文', tags: ['开发','开发','界面','陪伴手记'] },
    { id: 'unrelated', kind: 'note', title: '其他', date: '2027-03-04', tags: ['日记','节日'] },
  ] };
  await render(data);
  const summary = () => host.querySelector('.bmm-filter-summary span')?.textContent;
  expect(summary()).toBeUndefined();
  await click('日记');
  expect(summary()).toBe('日记 3 篇 · 2025-08-01 – 2027-03-04 · 标签 开发 ×2、名称、界面');
  await fill('开发');
  expect(summary()).toBe('日记 2 篇 · 2025-08-01 – 2026-02-03 · 标签 开发 ×2、名称、界面');
  await render(data, false);
  expect(summary()).toBe('Entries 2 · 2025-08-01 – 2026-02-03 · Tags 开发 ×2, 名称, 界面');
  await fill('unavailable query');
  expect(summary()).toBeUndefined();
});

it('distinguishes dream candidates, tool failures and unverified writes from linked, verified writes', async () => {
  const data: BotMemoryGraph = { ...graph, nodes: [...graph.nodes,
    { id: 'thread-call', kind: 'tool', title: '主动追溯', status: 'failed' },
    { id: 'candidate', kind: 'dream', title: '梦境候选', status: 'pending' },
    { id: 'ok', kind: 'write', title: '写入日记', status: 'ok' },
    { id: 'without-receipt', kind: 'write', title: '写入日记', status: 'ok' },
    { id: 'pending', kind: 'write', title: '写入日记', status: 'pending' },
    { id: 'failed', kind: 'write', title: '写入日记', status: 'failed' },
  ], edges: [...graph.edges, { from: 'ok', to: 'note', kind: 'written' }] };
  await render(data);
  const summary = () => host.querySelector('.bmm-filter-summary span')?.textContent;
  await click('工具调用');
  expect(summary()).toBe('工具调用 2 · 主动追溯 1 · 失败 1');
  await click('梦境');
  expect(summary()).toBe('梦境 1 · 候选 1');
  await click('日记写入');
  expect(summary()).toBe('日记写入 4 · 已核实 1 · 待确认 1 · 失败 1 · 未核实 1');
  await click('仅看匹配');
  expect(summary()).toContain('已核实 1');
});

it('keeps real edge directions and does not invent links to disconnected matches', () => {
  const detached: BotMemoryGraphNode = { id: 'detached', kind: 'tool', title: 'Separate' };
  const subset = focusMemoryGraph({ ...graph, nodes: [...graph.nodes,detached], edges: [...graph.edges,
    { from: 'detached', to: 'absent', kind: 'derived' }] }, new Set(['detached','absent']));
  expect(subset.nodes.map(n => n.id)).toEqual(['root','detached']);
  expect(subset.edges).toEqual([]);
});

it('includes direct step results and dream/tag sources without following call order or arbitrary related notes', async () => {
  const data: BotMemoryGraph = { ...graph, query: '另一次追溯的关键线索', trace: { status: 'complete' }, nodes: [
    ...graph.nodes, { id: 'leaf', kind: 'note', title: '叶子' }, { id: 'next', kind: 'note', title: '更远' },
  ], edges: [
    ...graph.edges, { from: 'other', to: 'leaf', kind: 'queried' }, { from: 'leaf', to: 'next', kind: 'related' },
    { from: 'leaf', to: 'dream', kind: 'related' }, { from: 'trace', to: 'leaf', kind: 'retrieved' },
  ] };
  await render(data);
  await click('工具调用');
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root', 'other', 'leaf']);
  await click('梦境');
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root', 'other', 'dream', 'leaf']);
  await click('共同标签');
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root', 'read', 'note', 'tag']);
  await click('现在追溯');
  await fill('另一次 线索');
  expect([...last.matched]).toEqual(['trace']);
  expect(last.filtered?.nodes.map(n => n.id)).toEqual(['root', 'read', 'note', 'trace', 'other', 'leaf']);
});

it('keeps expansion witnesses and does not mistake a fresh trace shortcut for the historical path', () => {
  const data: BotMemoryGraph = { ...graph, nodes: [...graph.nodes,
    { id: 'source', kind: 'note', title: '历史起点' }, { id: 'middle', kind: 'note', title: '中间证据' },
    { id: 'child', kind: 'note', title: '扩展项' }, { id: 'answer', kind: 'note', title: '下游' },
  ], edges: [
    ...graph.edges, { from: 'root', to: 'source', kind: 'written' },
    { from: 'source', to: 'child', kind: 'expanded', via: 'trace' },
    { from: 'note', to: 'middle', kind: 'derived' },
    { from: 'middle', to: 'child', kind: 'expanded', via: 'other' },
    { from: 'child', to: 'answer', kind: 'derived' },
    { from: 'answer', to: 'root', kind: 'expanded', via: 'unknown' },
  ] };
  const direct = focusMemoryGraph(data, new Set(['child']));
  expect(direct.nodes.map(node => node.id)).toEqual(['root','read','note','trace','other','source','middle','child']);
  expect(direct.edges.filter(edge => edge.via).map(edge => edge.via)).toEqual(['trace','other']);
  const indirect = focusMemoryGraph(data, new Set(['answer']));
  expect(indirect.nodes.map(node => node.id)).toEqual(['root','read','note','other','middle','child','answer']);
  expect(indirect.edges.filter(edge => edge.via).map(edge => edge.via)).toEqual(['other']);
});

it('filters a ten-thousand node chain with cycles iteratively and keeps the original entry objects', () => {
  const nodes: BotMemoryGraphNode[] = [{ id: '0', title: 'root', kind: 'message' }];
  const edges: BotMemoryGraph['edges'] = [];
  for (let i = 1; i <= 10_000; i++) {
    nodes.push({ id: String(i), kind: 'note', title: 'item ' + i });
    edges.push({ from: String(i - 1), to: String(i), kind: 'expanded' });
  }
  edges.push({ from: '9980', to: '0', kind: 'related' });
  const source = { ...graph, root: '0', nodes, edges };
  const subset = focusMemoryGraph(source, new Set(nodes.slice(100, 9990).map(n => n.id)));
  expect(subset.nodes).toHaveLength(9990);
  expect(subset.nodes.at(-1)).toBe(nodes[9989]);
  expect(subset.edges).toHaveLength(9990);
  expect(source.nodes).toHaveLength(10_001);
});
