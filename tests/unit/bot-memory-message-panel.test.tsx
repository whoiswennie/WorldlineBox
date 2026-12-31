// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotEvent, BotRequest, BotResponse, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { BotMemoryGraph } from '../../src/shared/companion-memory-graph';
import { BotMessageMemoryPanel } from '../../src/renderer/companion-bot/BotMessageMemoryPanel';
import { arrange } from '../../src/renderer/companion-bot/bot-memory-graph-layout';
import { buildGraphLayer, focusRoutes } from '../../src/renderer/companion-bot/BotMessageMemoryCanvas';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
type Read = Extract<BotRequest, { type: 'memory.graph' }>;
type DshRead = Extract<BotRequest, { type: 'memory.dshContext' }>;
const createdAt = '2026-04-03T11:00:00.000Z';
const companions = ['alice','bob'].map(id => ({ id, name: id, persona: 'test', createdAt }));
const noteId = 'a'.repeat(64);
const graph = (): BotMemoryGraph => ({
  root: 'root', recorded: true, toolsRecorded: true, partial: false, revision: '7', query: '游戏如何改版？',
  nodes: [
    { id: 'root', kind: 'message', title: '本轮对话', date: createdAt },
    { id: 'passive', kind: 'passive', title: '被动召回', count: 2 },
    { id: 'second', kind: 'note', title: '改版', date: '2026-03-07' },
    { id: 'first', kind: 'note', title: '初稿', noteId, excerpt: '很长的日记正文'.repeat(45), date: '2026-02-01', score: 0 },
    { id: 'tag', kind: 'tag', title: '游戏', count: 2 },
  ],
  edges: [
    { from: 'root', to: 'passive', kind: 'retrieved' },
    { from: 'passive', to: 'first', kind: 'retrieved' },
    { from: 'passive', to: 'second', kind: 'retrieved' },
    { from: 'first', to: 'tag', kind: 'tagged' },
    { from: 'second', to: 'tag', kind: 'tagged' },
  ],
});
function trace() {
  const memory = graph();
  memory.trace = { status: 'partial', degraded: true };
  memory.nodes.push({ id: 'now', kind: 'trace', title: '现在追溯', count: 1 });
  memory.edges.push({ from: 'root', to: 'now', kind: 'queried' }, { from: 'now', to: 'first', kind: 'retrieved' });
  return memory;
}
function pending() {
  let release!: (result: BotResponse) => void;
  const promise = new Promise<BotResponse>(resolve => { release = resolve; });
  return { promise, release };
}
async function fixture(read: (request: Read) => Promise<BotResponse>, locale: 'zh-CN' | 'en' = 'zh-CN', initialCompanionId?: string,
  dshRead: (request: DshRead) => Promise<BotResponse> = async () => ({ ok: true, dshContext: { source: 'dsh-native-context', sessionId: '', state: 'empty', sampledAt: createdAt, entries: [], totalEntries: 0 } })) {
  const host = document.createElement('div');
  host.className = 'bot-workspace';
  document.body.append(host);
  const root = createRoot(host), close = vi.fn(), open = vi.fn(), requests: Read[] = [], dshRequests: DshRead[] = [];
  const listeners = new Set<(event: BotEvent) => void>();
  const api: WorldlineBoxBotApi = {
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async request(request) {
      if (request.type === 'memory.graph') {
        requests.push(request);
        return read(request);
      }
      if (request.type === 'memory.dshContext') {
        dshRequests.push(request);
        return dshRead(request);
      }
      throw Error('Unexpected request');
    },
  };
  onTestFinished(async () => { await act(() => root.unmount()); host.remove(); });
  await act(() => root.render(<BotMessageMemoryPanel api={api} companions={companions} initialCompanionId={initialCompanionId} onOpenMemory={open}
    locale={locale} messageId="turn" conversationId="room" onClose={close} />));
  await act(() => host.querySelector<HTMLButtonElement>('[data-view="sources"]')!.click());
  await act(() => host.querySelector<HTMLButtonElement>('[data-view="graph"]')!.click());
  const emit = (event: BotEvent) => act(async () => { for (const listener of listeners) listener(event); });
  const click = (text: string) => act(async () => {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent.trim() === text || item.getAttribute('aria-label') === text);
    expect(button, text).toBeDefined();
    button!.click();
  });
  const pick = (id: string) => act(async () => {
    host.querySelector(`[data-cell="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  return { host, requests, dshRequests, open, close, emit, click, pick };
}

it('preserves the shared tag loop without inventing edges and keeps long text off the graph', async () => {
  const memory = graph();
  memory.edges.push(memory.edges[0]!, { from: 'first', to: 'first', kind: 'related' }, { from: 'first', to: 'missing', kind: 'related' });
  const { host, click, pick, open, requests } = await fixture(async () => ({ ok: true, memory }));
  expect(requests).toEqual([{ type: 'memory.graph', conversationId: 'room', messageId: 'turn', companionId: 'alice' }]);
  expect(host.querySelectorAll('[data-cell]')).toHaveLength(5);
  expect(host.querySelectorAll('[data-edge]')).toHaveLength(5);
  expect(host.querySelectorAll('[data-to="tag"]')).toHaveLength(2);
  expect(host.querySelector('[data-from="first"][data-to="second"]')).toBeNull();
  await pick('first');
  expect(host.querySelector('.bmm-plane')?.textContent).not.toContain('很长的日记正文');
  expect(host.querySelector<HTMLDetailsElement>('.bmm-excerpt')?.open).toBe(false);
  expect(host.querySelector('.bmm-facts')?.textContent).toContain('原始分数 0');
  await click('打开日记');
  expect(open).toHaveBeenLastCalledWith('alice', 'archive', noteId, undefined);
  await pick('tag');
  await click('语义校准');
  expect(open).toHaveBeenLastCalledWith('alice', 'riverFix', undefined, '游戏');
  await click('时间线');
  const rows = host.querySelectorAll('.bmm-timeline li');
  expect(rows[0]?.textContent).toContain('初稿');
  expect(rows[1]?.textContent).toContain('改版');
  expect(rows).toHaveLength(2);
  expect(requests).toHaveLength(1);
});

it('shows the native DSH context as a chronological flow with injected detail on the right', async () => {
  const memory = graph();
  memory.dshContext = { source: 'dsh-native-context', sessionId: 'wlb-bot-test', state: 'ready', sampledAt: createdAt, totalEntries: 4, entries: [
    { id: 'd1', sequence: 10, at: createdAt, role: 'context', kind: 'daily-experience', title: '注入的日常经历', text: '今天用户在整理桌面。', source: 'runtime-context · vcp-memory' },
    { id: 'd2', sequence: 10, at: createdAt, role: 'context', kind: 'topic-context', title: '当前话题背景', text: '正在播放之前的歌曲。', source: 'worldlinebox-bot · topic-bootstrap' },
    { id: 'd3', sequence: 11, at: createdAt, role: 'user', kind: 'message', title: '用户消息', text: '继续播放' },
    { id: 'd4', sequence: 12, at: createdAt, role: 'assistant', kind: 'message', title: '伙伴回复', text: '好的' },
  ] };
  const { host, click } = await fixture(async () => ({ ok: true, memory }));
  await click('DSH上下文');
  expect(host.querySelectorAll('.bmm-dsh-context-flow li')).toHaveLength(4);
  expect(host.querySelector('.bmm-dsh-context-flow')?.textContent).toContain('注入的日常经历');
  await act(() => host.querySelectorAll<HTMLButtonElement>('.bmm-dsh-context-flow button')[1]!.click());
  expect(host.querySelector('.bmm-dsh-context-copy')?.textContent).toBe('正在播放之前的歌曲。');
  expect(host.querySelector('.bmm-dsh-details')?.textContent).toContain('worldlinebox-bot · topic-bootstrap');
});

it('leaves the local memory view independent of the native DSH context read', async () => {
  const context = { source: 'dsh-native-context' as const, sessionId: 'wlb-bot-test', state: 'ready' as const, sampledAt: createdAt, totalEntries: 1,
    entries: [{ id: 'd1', sequence: 1, at: createdAt, role: 'context' as const, kind: 'memory' as const, title: '请求上下文', text: '只在打开 DSH 上下文后读取。' }] };
  const { host, click, requests, dshRequests } = await fixture(async () => ({ ok: true, memory: graph() }), 'zh-CN', undefined,
    async () => ({ ok: true, dshContext: context }));
  expect(requests).toHaveLength(1);
  expect(dshRequests).toHaveLength(0);
  await click('DSH上下文');
  expect(dshRequests).toEqual([{ type: 'memory.dshContext', conversationId: 'room', messageId: 'turn', companionId: 'alice' }]);
  expect(host.querySelector('.bmm-dsh-context-flow')?.textContent).toContain('只在打开 DSH 上下文后读取。');
});

it('keeps a user-triggered trace distinct from the original graph and clears it on request', async () => {
  const { host, click, requests, pick } = await fixture(async input => ({ ok: true, memory: input.traceQuery ? trace() : graph() }));
  expect(host.querySelector('.bmm-query')).toBeNull();
  await click('补查当前记忆');
  expect(requests).toHaveLength(1);
  await click('现在追溯');
  expect(requests[1]?.traceQuery).toBe('游戏如何改版？');
  expect(host.querySelectorAll('[data-live="true"]')).toHaveLength(2);
  expect(host.querySelector('.bmm-status')?.textContent).toContain('补查结果不完整 · 降级检索');
  await pick('first');
  expect(host.querySelector('.bmm-kind')?.textContent).toContain('两次均命中');
  await pick('tag');
  expect(host.querySelector('.bmm-kind')?.textContent).not.toContain('两次均命中');
  await click('回到当时');
  expect(requests[2]).not.toHaveProperty('traceQuery');
  expect(host.querySelector('[data-cell="now"]')).toBeNull();
});

it('shows verified previews and keeps results scoped to the selected call, including shared excerpts and empty calls', async () => {
  const memory = graph();
  memory.nodes[3]!.citations = [{ kind: 'passive', excerpt: '最初玩法' },
    { kind: 'tool', seq: 1, excerpt: '桥面调试', score: 0, rank: 2 }, { kind: 'tool', seq: 3, excerptRef: 1, rank: 1 }];
  memory.nodes.push({ id: 'h', kind: 'history', title: '历史上下文', count: 7, previews: [
    { role: 'user', date: createdAt, excerpt: '我做过一个角色动画' }] },
    { id: 'ctx', kind: 'context', title: '系统参考', count: 1, feedback: 'snapshot' },
    ...[1,2,3].map(seq => ({ id: 'q' + seq, kind: 'tool' as const, title: '语义查询', seq,
      count: seq === 2 ? 0 : 1, query: '游戏测试' + seq, tool: 'memory_search' })));
  for (const to of ['h','ctx','q1','q2','q3']) memory.edges.push({ from: memory.root, to, kind: 'queried' });
  for (const from of ['q1','q3']) memory.edges.push({ from, to: 'first', kind: 'queried' });
  const { host, click, requests } = await fixture(async () => ({ ok: true, memory }));
  await click('时间线');
  const step = (id: string) => host.querySelector<HTMLButtonElement>('[data-step="' + id + '"]')!;
  expect(step('root').textContent).toContain(memory.query);
  expect(step('passive').textContent).toContain('最初玩法');
  expect(step('h').textContent).toContain('我做过一个角色动画');
  expect(step('ctx').textContent).toContain('载入 1 项系统参考');
  await act(() => step('h').click());
  expect(host.querySelector('.bmm-previews')?.textContent).toContain('可核对 1 / 7');
  for (const seq of [1,2,3]) {
    await act(() => step('q' + seq).click());
    const feedback = host.querySelector('.bmm-returned')!;
    expect(host.querySelector('.bmm-clue')?.textContent).toContain('游戏测试' + seq);
    expect(host.querySelector('.bmm-facts')?.textContent).toContain('memory_search');
    expect(feedback.textContent).toContain(seq === 2 ? '这次没有命中' : '桥面调试');
    expect(feedback.textContent).not.toContain('最初玩法');
    expect(feedback.textContent).not.toContain('很长的日记正文');
  }
  expect(requests).toHaveLength(1);
});

it.each(['zh-CN','en'] as const)('shows on-demand recent activity and source times in call order without chat or media excerpts (%s)', async locale => {
  const memory = graph(), zh = locale === 'zh-CN';
  const label = zh ? '近期经历' : 'Recent activity';
  const times = [5, 4, 3, 2, 1].map(min => new Date(Date.parse(createdAt) - min * 60_000).toISOString());
  const base = { kind:'recent', tool:'memory_experience', status:'ok', date:createdAt, from:times[0], to:createdAt } as const;
  memory.nodes.push({ ...base, id:'overview', seq:1, operation:'overview', title:'浏览时段', count:2, periods:[
    { kind:'presence', status:'queued', from:times[1]!, to:times[3]! },
    { kind:'conversation', status:'open', from:times[0]!, to:times[1]! },
  ] }, { ...base, id:'recent', seq:2, operation:'read', title:'查阅经历', count:5, audioPending:true, feedback:'partial', recent:[
      { kind:'screen', date:times[1]! }, { kind:'chat', date:times[0]!, role:'user' },
      { kind:'audio', date:times[2]! }, { kind:'observation', date:times[3]! }, {kind:'event', date:times[4]!},
    ] });
  for (const item of memory.nodes.at(-1)!.recent!) Object.assign(item, { excerpt:'PRIVATE_' + item.kind });
  memory.edges.push({ from:'root', to:'recent', kind:'queried' }, { from:'root', to:'overview', kind:'queried' },
    { from:'overview', to:'recent', kind:'followed' });
  const { host, click, pick, requests } = await fixture(async () => ({ ok:true, memory }), locale);
  await click(zh ? '记忆系谱' : 'Lineage');
  expect(host.querySelector('[data-cell="recent"]')?.textContent).toContain(zh ? '查阅经历' : 'Read activity');
  expect(host.querySelector('[data-cell="overview"]')?.textContent).toContain(zh ? '列出 2 个时段' : 'Listed 2 time slots');
  await pick('overview');
  expect(host.querySelector('.bmm-recent')?.textContent).toContain(zh ? '桌面陪伴 · 已排队' : 'Desktop · Queued');
  expect(host.querySelector('.bmm-recent')?.textContent).toContain(zh ? '聊天 · 待整理' : 'Chat · Unprocessed');
  await click(zh ? '返回系谱图' : 'Back to lineage');
  await pick('recent');
  expect(host.querySelector('.bmt-drawer .bmm-kind')?.textContent).toContain(label);
  expect(host.querySelector('.bmt-drawer .bmm-facts')?.textContent).toContain('memory_experience');
  expect(host.querySelector('.bmt-drawer .bmm-clue')?.textContent).toContain(zh ? '涉及时段' : 'Time span');
  expect([...host.querySelectorAll('.bmm-recent time')].map(t => t.getAttribute('datetime'))).toEqual(times);
  expect(host.querySelector('.bmm-recent')?.textContent).toContain(zh ? '聊天 · 我' : 'Chat · You');
  expect(host.querySelector('.bmm-recent')?.textContent).toContain(zh ? '日程' : 'Schedule');
  expect(host.textContent).not.toContain('PRIVATE_');
  await click(zh ? '返回系谱图' : 'Back to lineage');
  await click(zh ? '时间线' : 'Timeline');
  expect([...host.querySelectorAll('[data-step]')].map(b => b.getAttribute('data-step'))).toEqual(['root','passive','overview','recent']);
  const step = host.querySelector<HTMLButtonElement>('[data-step="recent"]')!;
  expect(step.textContent).toContain('#2 ' + label);
  expect(step.textContent).toContain(zh ? '电脑音轨 1' : 'System audio 1');
  expect(step.textContent).toContain(zh ? '音轨仍在转写' : 'Audio transcription pending');
  expect(step.textContent).not.toContain('PRIVATE_');
  await act(() => step.click());
  await click(label);
  expect(host.querySelector('.bmm-filter-summary')?.textContent).toContain(zh ? '陪伴观察 1' : 'Observation 1');
  await click(zh ? '来源对照' : 'Sources');
  expect(host.querySelector('.bms-open')).toBeNull();
  await click(zh ? '在时间线查看近期经历' : 'See recent activity in the timeline');
  expect(host.querySelector('[data-step="recent"]')?.getAttribute('aria-pressed')).toBe('true');
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const filter = (value:string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles:true }));
  });
  await filter('read screen 电脑音轨 ' + host.querySelector('.bmm-recent time')!.textContent);
  expect(host.querySelector('[data-step="recent"]')).toBeTruthy();
  await filter('PRIVATE_');
  expect(host.querySelector('[data-step="recent"]')).toBeNull();
  expect(requests).toHaveLength(1);
});

it.each(['zh-CN','en'] as const)('keeps submitted and pending summaries distinct from completed diary writes (%s)', async locale => {
  const memory = graph(), zh = locale === 'zh-CN';
  const base = { kind:'recent', tool:'memory_experience', date:createdAt, operation:'organize', title:'申请整理' } as const;
  memory.nodes.push({ ...base, id:'submitted', seq:1, status:'ok', feedback:'requested', count:1 },
    { ...base, id:'pending', seq:2, status:'pending', count:0 });
  memory.edges.push({ from:'root', to:'submitted', kind:'queried' }, { from:'root', to:'pending', kind:'queried' });
  const { host, click, pick } = await fixture(async () => ({ ok:true, memory }), locale);
  await click(zh ? '记忆系谱' : 'Lineage');
  const submitted = zh ? '已申请整理' : 'Summary requested', waiting = zh ? '当时仍在等待整理' : 'Summary still pending at the time';
  expect(host.querySelector('[data-cell="submitted"]')?.textContent).toContain(submitted);
  expect(host.querySelector('[data-cell="pending"]')?.textContent).toContain(waiting);
  await pick('submitted');
  expect(host.querySelector('.bmt-drawer')?.textContent).toContain(zh ? '日记是否生成需另行核实' : 'Diary creation is still unconfirmed');
  expect(host.querySelector('.bmt-drawer .bmm-go')).toBeNull();
  await click(zh ? '返回系谱图' : 'Back to lineage');
  await click(zh ? '时间线' : 'Timeline');
  expect(host.querySelector('[data-step="submitted"]')?.textContent).toContain(submitted);
  expect(host.querySelector('[data-step="pending"]')?.textContent).toContain(waiting);
  expect(host.textContent).not.toContain(zh ? '已写入' : 'Saved ');
});

it('compares original and fresh hits by note identity without treating a listing or a tag as a read', async () => {
  const memory = trace();
  memory.nodes[3]!.traceHits = [{ excerpt: '补查内容' }];
  memory.nodes.push({ id: 'list', kind: 'tool', activity: 'catalog', title: '浏览日记' },
    { id: 'listed', kind: 'note', title: '目录项', traceHits: [{ excerpt: '这次找到' }] });
  memory.edges.push({ from: 'root', to: 'list', kind: 'queried' }, { from: 'list', to: 'listed', kind: 'queried' },
    { from: 'listed', to: 'tag', kind: 'tagged' }, { from: 'now', to: 'listed', kind: 'retrieved' });
  const { host, click, requests } = await fixture(async () => ({ ok: true, memory }));
  await click('来源对照');
  expect(host.querySelector('.bmm-plane,canvas')).toBeNull();
  expect(host.querySelectorAll('.bms-open')).toHaveLength(3);
  await click('仅补查');
  expect(host.querySelectorAll('.bms-open')).toHaveLength(1);
  expect(host.querySelector('.bms-preview')?.textContent).toBe('这次找到');
  await click('两次都有');
  expect(host.querySelector('.bms-title strong')?.textContent).toBe('初稿');
  expect(host.querySelector('.bmm-hits[open] p')?.textContent).toContain('补查内容');
  await act(() => host.querySelector<HTMLButtonElement>('.bms-path button')!.click());
  expect(host.querySelector('.bmm-timeline [aria-pressed=true] strong')?.textContent).toBe('被动召回');
  expect(requests).toHaveLength(1);
});

it('removes invalidated evidence immediately and ignores late results and unrelated events', async () => {
  const delayed = pending(), refreshed = pending();
  let count = 0;
  const { host, click, emit, close, requests } = await fixture(async input => input.traceQuery ? delayed.promise
    : ++count === 1 ? { ok: true, memory: graph() } : refreshed.promise);
  await click('补查当前记忆');
  await click('现在追溯');
  await emit({ type: 'memory-invalidated', conversationId: 'other', companionId: 'alice' });
  expect(requests).toHaveLength(2);
  await emit({ type: 'memory-invalidated', conversationId: 'room', companionId: 'alice' });
  expect(host.textContent).not.toContain('初稿');
  expect(requests[2]).not.toHaveProperty('traceQuery');
  await act(() => delayed.release({ ok: true, memory: trace() }));
  expect(host.querySelector('[data-cell]')).toBeNull();
  await act(() => refreshed.release({ ok: false, error: 'private path' }));
  expect(host.textContent).not.toContain('private path');
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await emit({ type: 'data-cleared', companionId: 'alice' });
  expect(close).toHaveBeenCalledOnce();
});

it('selects an actual reply owner only before manual selection, and handles Escape', async () => {
  const { host, requests, close } = await fixture(async input => ({ ok: true, memory: input.companionId === 'alice'
    ? { ...graph(), recorded: false, replyCompanionIds: ['bob'] } : graph() }), 'en');
  expect(requests.map(request => request.companionId)).toEqual(['alice', 'bob']);
  expect(host.querySelector('[data-cell="passive"]')?.textContent).toContain('Passive recall');
  const select = host.querySelector('select')!;
  await act(() => { select.value = 'alice'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(() => host.querySelector<HTMLButtonElement>('[data-view="sources"]')?.click());
  expect(requests.map(request => request.companionId)).toEqual(['alice', 'bob', 'alice']);
  expect(host.textContent).toContain('No recorded recall');
  await act(() => host.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(close).toHaveBeenCalledOnce();
});

it('retains a manually chosen companion after returning from the workbench, including an older receipt', async () => {
  const memory = graph();
  memory.recorded = false;
  memory.replyCompanionIds = ['bob'];
  memory.nodes.push({ id: 'legacy', kind: 'tool', title: '记忆回执' }, { id: 'growth', kind: 'tool', title: '成长反思' });
  memory.edges.push({ from: memory.root, to: 'legacy', kind: 'queried' }, { from: memory.root, to: 'growth', kind: 'queried' });
  const { host, requests, pick } = await fixture(async () => ({ ok: true, memory }), 'en', 'alice');
  expect(requests.map(r => r.companionId)).toEqual(['alice']);
  await pick('legacy');
  expect(host.querySelector('.bmm-details')?.textContent).toContain('only the current entry');
  await pick('growth');
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('Growth reflection');
});

it('distinguishes proposed links and pending writes from confirmed changes', async () => {
  const memory = graph();
  memory.nodes.push({ id: 'proposed', kind: 'suggestion', title: '校准建议', status: 'ok' },
    { id: 'pending', kind: 'write', title: '更新日记', status: 'pending' });
  memory.edges.push({ from: 'root', to: 'proposed', kind: 'proposed' }, { from: 'root', to: 'pending', kind: 'queried' });
  const { host, pick, click, open } = await fixture(async () => ({ ok: true, memory }));
  await pick('proposed');
  expect(host.querySelector('.bmm-hint')?.textContent).toContain('是否发布请在语义校准中核对');
  await click('语义校准');
  expect(open).toHaveBeenCalledWith('alice', 'riverFix', undefined, memory.query);
  await pick('pending');
  expect(host.querySelector('.bmm-hint')?.textContent).toContain('当时的调用尚未确认');
});

it('supports keyboard navigation on a small SVG graph and resets the camera without another read', async () => {
  const { host, click, requests } = await fixture(async () => ({ ok: true, memory: graph() }));
  await act(() => host.querySelector('[data-cell="root"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(host.querySelector('[data-cell="passive"]')?.getAttribute('aria-pressed')).toBe('true');
  await click('查看全图');
  expect(host.querySelector('.bmm-plane')?.getAttribute('viewBox')).not.toContain('NaN');
  expect(requests).toHaveLength(1);
});

it('uses a focused canvas for busy hubs and virtualizes long timelines with keyboard navigation', async () => {
  const memory = graph();
  for (let i = 0; i < 75; i++) {
    memory.nodes.push({ id: 'row' + i, kind: 'note', title: '记录' + i, date: '2026-02-02' });
    memory.edges.push({ from: 'passive', to: 'row' + i, kind: 'retrieved' });
  }
  const { host, click, requests } = await fixture(async () => ({ ok: true, memory }));
  expect(host.querySelector('.bmm-surface canvas')).toBeTruthy();
  expect(host.querySelector('.bmm-plane')).toBeNull();
  await click('时间线');
  expect(host.querySelectorAll('.bmm-timeline button')).toHaveLength(2);
  await click('日记与经历');
  expect(host.querySelectorAll('.bmm-timeline button').length).toBeLessThan(20);
  expect(host.querySelector('.bmm-timeline li')?.getAttribute('aria-setsize')).toBe('77');
  await act(() => host.querySelector('.bmm-scroll')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('改版');
  await act(() => host.querySelector('.bmm-scroll')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(host.querySelector('.bmm-details h3')?.textContent).toBe('初稿');
  expect(requests).toHaveLength(1);
});

it('separates call order from entry dates and distinguishes new expansion evidence from turn evidence', async () => {
  const memory = trace();
  memory.nodes.push(
    { id: 'tool2', kind: 'tool', title: '语义查询', seq: 2, date: '2026-03-01' },
    { id: 'tool1', kind: 'tool', title: '阅读日记', query: '游戏试玩', seq: 1, date: '2026-04-01' },
    { id: 'later', kind: 'growth', title: '成长记录', date: '2026-06-22' },
    { id: 'review', kind: 'review', title: '整理审阅', status: 'unavailable', date: '2026-05-12' },
    { id: 'dream', kind: 'dream', title: '梦境候选', date: '2026-06-10' },
    { id: 'new', kind: 'note', title: '后续测试', date: '2026-06-30' },
  );
  memory.edges.push(
    { from: 'root', to: 'tool1', kind: 'queried' }, { from: 'root', to: 'tool2', kind: 'queried' },
    { from: 'tool1', to: 'tool2', kind: 'followed' }, { from: 'first', to: 'new', kind: 'expanded', via: 'trace' },
  );
  const { host, pick, click, open } = await fixture(async () => ({ ok: true, memory }));
  await pick('tool1');
  expect(host.querySelector('[data-cell="tool2"]')?.getAttribute('data-muted')).toBe('true');
  expect(host.querySelector('[data-edge="expanded"]')?.getAttribute('data-live')).toBe('true');
  await click('召回试查');
  expect(open).toHaveBeenCalledWith('alice', 'recall', undefined, '游戏试玩');
  await pick('new');
  expect(host.querySelector('.bmm-kind')?.textContent).toContain('现在补查');
  await pick('review');
  expect(host.querySelector('.bmm-kind')?.textContent).toContain('已拒绝');
  await click('时间线');
  const rows = () => [...host.querySelectorAll('.bmm-timeline strong')].map(el => el.textContent);
  expect(rows()).toEqual(['初稿', '改版', '整理审阅', '梦境候选', '成长记录', '后续测试']);
  await click('本轮步骤');
  expect(rows()).toEqual(['本轮对话', '被动召回', '阅读日记 · 游戏试玩', '语义查询', '现在追溯 · 游戏如何改版？']);
});

it('retains the historical summary and deduplicates fresh trace excerpts without discarding probe positions', async () => {
  const memory = trace();
  memory.nodes[3]!.traceHits = [{ excerpt: '追溯内容', probeOrder: 2 }, { excerpt: '追溯内容', probeOrder: 3, score: 0 }];
  memory.nodes[2]!.excerpt = '相同片段';
  memory.nodes[2]!.traceHits = [{ excerpt: '相同片段' }];
  const { host, pick } = await fixture(async () => ({ ok: true, memory }));
  await pick('first');
  expect(host.querySelector('.bmm-info')?.textContent).toContain('原记录摘要');
  expect(host.querySelector('.bmm-info')?.textContent).toContain('很长的日记正文');
  const hits = host.querySelector<HTMLDetailsElement>('.bmm-hits')!;
  expect(hits.open).toBe(false);
  expect(hits.querySelectorAll('p')).toHaveLength(1);
  expect(hits.textContent).toContain('本次追溯片段 · 1');
  expect(hits.textContent).toContain('入选次序 #2');
  expect(hits.textContent).toContain('入选次序 #3 · 得分 0');
  await pick('second');
  expect(host.querySelectorAll('.bmm-excerpt p')).toHaveLength(1);
});

it('keeps citations collapsed and archived entries read-only, with translated step names', async () => {
  const memory = graph();
  Object.assign(memory.nodes[3]!, { archived: true, citations: [{ kind: 'thread', rank: 1, probeOrder: 2,
    channel: 'BM25', score: 0, matchedTags: ['游戏'] }, { kind: 'tool', seq: 5, excerpt: '主动调用的不同片段' }] });
  const { host, pick } = await fixture(async () => ({ ok: true, memory }), 'en');
  await pick('first');
  expect(host.querySelector('.bmm-go')).toBeNull();
  expect(host.querySelector('.bmm-kind')?.textContent).toContain('Archived');
  const cites = host.querySelector<HTMLDetailsElement>('.bmm-cites')!;
  expect(cites.open).toBe(false);
  expect(cites.textContent).toContain('Memory thread #1 · BM25');
  expect(cites.textContent).toContain('Selection order #2');
  expect(cites.textContent).toContain('Score 0');
  expect(cites.textContent).toContain('Tool call #5');
  expect(cites.querySelector('p')?.textContent).toBe('主动调用的不同片段');
});

it('lays out a 5,000-node chain without recursion and keeps bubble counts distinct from semantic relationships', () => {
  const memory = graph();
  memory.nodes = [memory.nodes[0]!];
  memory.edges = [];
  for (let i = 1; i < 5000; i++) {
    memory.nodes.push({ id: String(i), kind: 'note', title: String(i) });
    memory.edges.push({ from: i === 1 ? 'root' : String(i - 1), to: String(i), kind: 'retrieved' });
  }
  for (let i = 1; i < 5000; i++) {
    memory.edges.push({ from: String(i), to: String(i === 1 ? 4999 : i - 1), kind: 'expanded' });
  }
  memory.edges.push({ from: '1', to: '3', kind: 'related' }, { from: '3', to: '1', kind: 'related' });
  const plan = arrange(memory);
  expect(plan.dense).toBe(true);
  expect(plan.queue).toHaveLength(5000);
  expect(plan.links).toHaveLength(10000);
  const layer = buildGraphLayer(plan, 900);
  expect(layer.points.length).toBeLessThan(250);
  expect(layer.points.reduce((sum, p) => sum + p.size, 0)).toBe(5000);
  expect(buildGraphLayer(plan, 0).points).toHaveLength(5000);
  const group = layer.points.find(p => p.size > 1)!;
  const area = { left: -100, top: -100, right: 100, bottom: 100 };
  expect(focusRoutes(layer, group.cell, undefined, area, layer.points)).toHaveLength(0);
});

it('renders only visible primary branches and discloses a cross-link when selecting both endpoints', () => {
  const memory = graph();
  for (let i = 0; i < 200; i++) {
    memory.nodes.push({ id: 'child' + i, kind: 'note', title: 'entry' });
    memory.edges.push({ from: 'passive', to: 'child' + i, kind: 'retrieved' });
  }
  memory.edges.push({ from: 'passive', to: 'tag', kind: 'related' });
  const plan = arrange(memory), layer = buildGraphLayer(plan, 0), active = plan.cells.get('passive')!;
  const area = { left: -310, top: -310, right: 310, bottom: 310 };
  for (const point of layer.points) {
    point.sx = point.x;
    point.sy = point.y;
    point.radius = 12;
  }
  const center = layer.index[active.index]!;
  center.sx = 0; center.sy = 0;
  const parent = layer.index[plan.root.index]!;
  parent.sx = -85;
  const tag = plan.cells.get('tag')!, cross = layer.index[tag.index]!;
  cross.sx = 85; cross.sy = 0;
  const primary = focusRoutes(layer, active, undefined, area, layer.points);
  expect(primary.length).toBeGreaterThan(1);
  expect(primary.length).toBeLessThanOrEqual(5);
  expect(primary.every(route => route.link.kind === 'retrieved')).toBe(true);
  const pair = focusRoutes(layer, active, tag, area, layer.points);
  expect(pair[0]?.link.kind).toBe('related');
  expect(pair.length).toBeLessThanOrEqual(6);
  expect(pair.every(({ from, to }) => [from,to].every(dot => Math.abs(dot.sx) < 298 && Math.abs(dot.sy) < 298))).toBe(true);
  cross.sx = 320;
  expect(focusRoutes(layer, active, tag, area, layer.points).some(route => route.pair)).toBe(false);
  pair.forEach(route => expect(plan.links.includes(route.link)).toBe(true));
});
