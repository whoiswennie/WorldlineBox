// @vitest-environment happy-dom
import { act } from 'react';
import { z } from 'zod';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BotMemoryWorkspace } from '../../src/renderer/companion-bot/BotMemoryWorkspace';
import type { BotCompanion, BotResponse, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { BotMemoryCatalogItem, BotMemoryRecallReport, BotMemoryWorkspaceRequest } from '../../src/shared/companion-bot-memory';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const at = '2026-11-03T03:00:00Z', checksum = 'a'.repeat(32);
const companions: BotCompanion[] = [{ id: 'alice', name: 'Alice', persona: '认真', createdAt: at }, { id: 'bob', name: 'Bob', persona: '活泼', createdAt: at }];
const note = (id = '1', content = '晚上喝麦茶'): BotMemoryCatalogItem => ({ id: id.repeat(64), content, checksum, tags: ['日常'], indexState: 'indexed', createdAt: at });
const first = note();
let root: Root | undefined, host: HTMLDivElement, requests: BotMemoryWorkspaceRequest[], api: WorldlineBoxBotApi;
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); root = undefined; vi.useRealTimers(); });
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) }; }
async function mount(handler: (request: BotMemoryWorkspaceRequest) => Promise<BotResponse> | undefined = () => undefined, conversationId = 'private-a') {
  requests = [];
  api = { onEvent: () => () => undefined, async request(input) {
    const request = input as BotMemoryWorkspaceRequest; requests.push(request);
    const handled = handler(request); if (handled) return handled;
    if (request.type === 'memory.catalog') return { ok: true, memory: { items: [first], tags: [{ name: '日常', count: 1 }], total: 1 } };
    if (request.type === 'memory.note') return { ok: true, memory: { ...first, id: request.id, content: '晚上喝麦茶。完整原文，与列表预览不同。' } };
    return { ok: true };
  } };
  host = document.createElement('div'); host.className = 'bot-workspace'; document.body.append(host); root = createRoot(host);
  await render(conversationId);
}
async function render(conversationId = 'private-a', onClose = () => undefined) {
  await act(() => root!.render(<BotMemoryWorkspace api={api} conversationId={conversationId} companions={companions} locale="zh-CN" title={conversationId} onClose={onClose} />));
}
async function click(text: string) { const button = [...host.querySelectorAll<HTMLElement>('button,summary')].find(item => item.textContent?.trim() === text || item.getAttribute('aria-label') === text)!; expect(button, text).toBeDefined(); await act(async () => button.click()); }
async function fill(label: string, text: string) {
  const element = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
  expect(element, label).toBeDefined();
  await act(() => { const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, text); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function owner(value: string) { const select = host.querySelector<HTMLSelectElement>('[aria-label="伙伴"]')!; await act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); }); }
async function openFirst() { await act(() => host.querySelector<HTMLButtonElement>('.bot-memory-row-open')!.click()); }
const report = (overrides: Partial<BotMemoryRecallReport> = {}): BotMemoryRecallReport => ({ requestId: 'recall-1', query: '周末最后的安排', mode: 'passive', createdAt: at, totalMs: 12.34, stages: [{ name: 'RAG', status: 'ok' }], hits: [
  { rank: 2, text: '原第二顺位，原模块先返回', score: 0.23, scores: { rerank: 0.456 } }, { rank: 1, text: '原第一顺位，原模块后返回', source: '日记原件', date: at },
], ...overrides });

it('shows topic history receipts independently of companion-authored diaries', async () => {
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [], tags: [], total: 0,
    activity: { originals: { archived: 18, pending: 0 } } } }) : undefined);
  expect(host.textContent).toContain('已保留 18 条原话');
  expect(host.textContent).toContain('伙伴还没有写日记');
  expect(host.textContent).not.toContain('换个关键词');
  expect(requests.every(request => request.type === 'memory.catalog' && request.limit === 24)).toBe(true);
});
it('quietly refreshes pending history at a bounded rate and cancels polling on unmount', async () => {
  vi.useFakeTimers();
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [first], tags: [], total: 1,
    activity: { originals: { archived: 18, pending: 1 } } } }) : undefined);
  expect(host.textContent).toContain('1 条原话正在等待保留。');
  const row = host.querySelector('.bot-memory-row');
  for (let i = 0; i < 15; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(requests.filter(request => request.type === 'memory.catalog')).toHaveLength(13);
  expect(host.querySelector('.bot-memory-row')).toBe(row);
  expect(host.querySelector('.bot-memory-list')?.getAttribute('aria-busy')).toBe('false');
  await act(() => root!.unmount()); root = undefined;
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(requests).toHaveLength(13);
});
it('stops quiet catalog refresh when real receipts show the queue has completed', async () => {
  vi.useFakeTimers(); let count = 0;
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [], tags: [], total: 0,
    activity: { originals: { archived: 18, pending: ++count === 1 ? 1 : 0 } } } }) : undefined);
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(host.textContent).not.toContain('条原话正在等待保留');
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(count).toBe(2);
});

it('keeps the current note mounted during a slow refresh and allows Escape after focus loss', async () => {
  const slowRefresh = deferred<BotResponse>();
  let catalogRequests = 0;
  await mount(request => request.type === 'memory.catalog'
    ? ++catalogRequests === 1
      ? Promise.resolve({ ok: true, memory: { items: [first], tags: [], total: 1,
        activity: { originals: { archived: 18, pending: 0 } } } })
      : slowRefresh.promise
    : undefined);
  const close = vi.fn();
  await render('private-a', close);
  await openFirst();
  const row = host.querySelector('.bot-memory-row');
  await click('刷新状态');
  expect(host.querySelector('.bot-memory-row')).toBe(row);
  expect(host.querySelector('.bot-memory-list')?.getAttribute('aria-busy')).toBe('true');
  expect(host.textContent).toContain('完整原文，与列表预览不同');
  await act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(close).toHaveBeenCalledOnce();
  await act(() => slowRefresh.resolve({ ok: false, error: '读取暂时不可用' }));
  expect(host.querySelector('.bot-memory-row')).toBe(row);
  expect(host.textContent).toContain('读取暂时不可用');
});

it('keeps the memory workspace open when Escape belongs to Chinese input composition', async () => {
  await mount(); let closed = 0; await render('private-a', () => { closed++; });
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
  expect(closed).toBe(0);
  await act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(closed).toBe(1);
});

it.each(['create', 'edit'] as const)('retries a failed catalog read without saving or replacing a draft in %s mode', async mode => {
  const pending = deferred<BotResponse>();
  let reads = 0;
  await mount(request => request.type === 'memory.catalog' && request.query && ++reads === 1 ? pending.promise : undefined);
  if (mode === 'edit') { await openFirst(); await click('编辑日记'); }
  else await click('新日记');
  await fill('日记正文', '未保存的草稿');
  await fill('筛选日记', '关键词');
  await click('筛选');
  await act(() => pending.resolve({ ok: false, error: '目录暂不可用' }));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('目录暂不可用');
  await act(() => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(requests.at(-1)).toMatchObject({ type: 'memory.catalog', query: '关键词' });
  expect(requests.some(request => request.type === 'memory.remember' || request.type === 'memory.update')).toBe(false);
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('未保存的草稿');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('keeps the draft and selected checksums when inspecting sources and guards against switching author', async () => {
  await mount();
  await act(() => host.querySelector<HTMLInputElement>('.bot-memory-row>input')!.click());
  await click('整理选中日记');
  await fill('日记正文', '新整理的体验'); await fill('标签，用逗号分隔', '体验');
  await openFirst();
  expect(host.querySelector('.bot-memory-fulltext')?.textContent).toContain('完整原文');
  await click('返回整理草稿');
  await owner('bob');
  expect(host.textContent).toContain('放弃草稿');
  await click('继续编辑');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('新整理的体验');
  expect(host.querySelector<HTMLInputElement>('[aria-label="标签，用逗号分隔"]')?.value).toBe('体验');
  expect(host.querySelector<HTMLButtonElement>('.bot-memory-submit')?.disabled).toBe(false);
  await owner('bob'); await click('放弃草稿');
  expect(host.querySelector<HTMLSelectElement>('[aria-label="伙伴"]')!.value).toBe('bob');
  expect(host.textContent).not.toContain('新整理的体验');
});
it('isolates an organization draft from the original note and its tags', async () => {
  await mount(); await openFirst();
  await act(() => host.querySelector<HTMLInputElement>('.bot-memory-row>input')!.click());
  await click('整理选中日记');
  await fill('日记正文', '未提交的整理结果'); await fill('标签，用逗号分隔', '整理');
  await click('整理选中日记');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('未提交的整理结果');
  await click('取消'); await click('编辑日记');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('晚上喝麦茶。完整原文，与列表预览不同。');
  expect(host.querySelector<HTMLInputElement>('[aria-label="标签，用逗号分隔"]')?.value).toBe('日常');
  expect(requests.some(request => request.type === 'memory.organize' || request.type === 'memory.update')).toBe(false);
});

it('opens the scoped organization and dreams tab without discarding an unsaved journal draft', async () => {
  await mount(request => request.type === 'memory.maintenance.list' ? Promise.resolve({ ok: true, memory: { items: [] } })
    : request.type === 'memory.maintenance.settings.get' ? Promise.resolve({ ok: true, memory: { enabled: false, kind: 'organize', intervalHours: 24, idleMinutes: 30, minNotes: 4, autoApply: 'never', nextEligibleAt: at, lastActivityAt: at } }) : undefined);
  await click('新日记'); await fill('日记正文', '还没有保存的完整草稿😀');
  await click('整理与梦境'); expect(host.querySelector('[aria-label="整理与梦境"]')).not.toBeNull();
  expect(requests.find(request => request.type === 'memory.maintenance.list')).toMatchObject({ conversationId: 'private-a', companionId: 'alice', limit: 20 });
  await click('日记'); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('还没有保存的完整草稿😀');
  expect(requests.some(request => request.type === 'memory.remember' || request.type === 'memory.maintenance.review')).toBe(false);
});

it('wraps keyboard focus around visible maintenance controls while collapsed settings remain excluded', async () => {
  await mount(request => request.type === 'memory.maintenance.list' ? Promise.resolve({ ok: true, memory: { items: [] } })
    : request.type === 'memory.maintenance.settings.get' ? Promise.resolve({ ok: true, memory: { enabled: true, kind: 'organize', intervalHours: 24, idleMinutes: 15, minNotes: 12, autoApply: 'never', nextEligibleAt: at, lastActivityAt: at } }) : undefined);
  await click('整理与梦境');
  const summary = host.querySelector<HTMLElement>('.bot-maintenance-settings > summary')!;
  expect(summary).not.toBeNull();
  expect(summary.closest('details')?.open).toBe(false);
  expect(requests.some(request => request.type === 'memory.maintenance.settings.get')).toBe(false);
  const lastControl = host.querySelector<HTMLButtonElement>('.bot-maintenance-submit button')!;
  expect(lastControl.textContent).toBe('生成整理方案');
  expect(requests.some(request => request.type === 'memory.maintenance.run')).toBe(false);
  const firstControl = host.querySelector<HTMLElement>('.bot-memory-tabs button')!;
  lastControl.focus();
  const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  await act(() => lastControl.dispatchEvent(forward));
  expect(forward.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(firstControl);
  const reverse = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
  await act(() => firstControl.dispatchEvent(reverse));
  expect(reverse.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(lastControl);
});

it('opens a full note on demand and replaces server pages rather than accumulating the entire library', async () => {
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: request.cursor ? [note('2', '下一页')] : [first], tags: [{ name: '日常', count: 90 }], total: 90, nextCursor: request.cursor ? undefined : 'cursor-2' } }) : undefined);
  expect(requests[0]).toMatchObject({ type: 'memory.catalog', conversationId: 'private-a', companionId: 'alice', limit: 24 });
  expect(requests.some(item => item.type === 'memory.note')).toBe(false);
  await openFirst(); expect(host.querySelector('.bot-memory-fulltext')?.textContent).toContain('完整原文');
  await click('下一页'); expect(host.querySelectorAll('[data-memory-note]')).toHaveLength(1); expect(host.querySelector('.bot-memory-list')?.textContent).not.toContain('晚上喝麦茶');
  expect(requests.filter(item => item.type === 'memory.catalog').at(-1)).toMatchObject({ cursor: 'cursor-2', limit: 24 });
  await fill('筛选日记', '新关键词'); await click('筛选');
  expect(requests.filter(item => item.type === 'memory.catalog').at(-1)).toMatchObject({ query: '新关键词', cursor: undefined });
});
it('keeps edits visible after a CAS conflict and never reports a pending index receipt as saved', async () => {
  let attempt = 0;
  await mount(request => request.type === 'memory.update' ? Promise.resolve(++attempt === 1 ? { ok: false, error: 'MEMORY_CONFLICT stale checksum' } : { ok: true, memory: { id: first.id, checksum, state: 'pending' } }) : undefined);
  await openFirst(); await click('编辑日记'); await fill('日记正文', '新的、尚未确认的修改'); await click('保存修改');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('发生变化');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('新的、尚未确认的修改');
  expect(requests.find(item => item.type === 'memory.update')).toMatchObject({ id: first.id, expectedChecksum: checksum, content: '新的、尚未确认的修改', tags: ['日常'] });
  await click('保存修改'); expect(host.querySelector('[role="alert"]')?.textContent).toContain('未取得完整'); expect(host.textContent).not.toContain('修改已保存');
});
it('creates from an empty catalog only after indexed receipts and reuses the same request ID after a lost or pending response', async () => {
  const created = note('3', '本地草稿\n下雨时去看展。'); let attempts = 0, committed = false;
  await mount(request => {
    if (request.type === 'memory.catalog') return Promise.resolve({ ok: true, memory: { items: committed ? [created] : [], tags: [], total: committed ? 1 : 0 } });
    if (request.type === 'memory.note') return Promise.resolve({ ok: true, memory: created });
    if (request.type !== 'memory.remember') return undefined;
    if (++attempts === 1) return Promise.reject(new Error('Response connection lost'));
    if (attempts === 2) return Promise.resolve({ ok: true, memory: { receipts: [{ id: created.id, checksum, state: 'pending' }], indexed: 0, pending: 1, uncertain: 0 } });
    committed = true; return Promise.resolve({ ok: true, memory: { receipts: [{ id: created.id, checksum, state: 'indexed' }], indexed: 1, pending: 0, uncertain: 0 } });
  });
  await click('新日记'); await fill('日记正文', created.content!); await fill('标签，用逗号分隔', '本地测试,计划'); await click('保存日记');
  expect(host.querySelector('.bot-memory-editor .bot-text-field__count')?.textContent).toBe(`${created.content!.length} / 24000`);
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe(created.content);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Response connection lost'); expect(host.querySelector('[role="status"]')).toBeNull();
  await click('保存日记'); expect(host.querySelector('[role="alert"]')?.textContent).toContain('未取得完整'); expect(host.querySelector('[role="status"]')).toBeNull();
  await click('保存日记');
  const writes = requests.filter(item => item.type === 'memory.remember'); expect(writes).toHaveLength(3);
  expect(writes[0]).toMatchObject({ conversationId: 'private-a', companionId: 'alice', content: created.content, tags: ['本地测试', '计划'] });
  expect(writes[0]!.requestId).toMatch(/^[a-f0-9-]{36}$/i); expect(new Set(writes.map(item => item.requestId)).size).toBe(1);
  expect(host.querySelector('[role="status"]')?.textContent).toContain('新日记已保存，索引已确认');
  expect(host.querySelector('.bot-memory-fulltext')?.textContent).toContain('下雨时去看展');
  expect(host.querySelectorAll('[data-memory-note]')).toHaveLength(1); expect(host.querySelector('[aria-label="日记正文"]')).toBeNull();
});
it('cancels a new note without submitting, never accepts withdrawn receipts, and renews the request ID after draft changes', async () => {
  await mount(request => request.type === 'memory.remember' ? Promise.resolve({ ok: true, memory: {
    withdrawn: true, receipts: [{ id: '3'.repeat(64), checksum, state: 'indexed' }], indexed: 1,
  } }) : undefined);
  await click('新日记'); await fill('日记正文', '取消的草稿'); await click('取消');
  expect(requests.some(item => item.type === 'memory.remember')).toBe(false);
  await click('新日记'); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('');
  await fill('日记正文', '需要确认的事实'); await click('保存日记');
  expect(host.querySelector('[role="status"]')).toBeNull(); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('需要确认的事实');
  await fill('日记正文', '已经更正的事实'); await click('保存日记');
  await fill('标签，用逗号分隔', '更正'); await click('保存日记');
  const writes = requests.filter(item => item.type === 'memory.remember'); expect(writes).toHaveLength(3);
  expect(new Set(writes.map(item => item.requestId)).size).toBe(3);
  await click('取消'); await click('新日记'); await fill('日记正文', '已经更正的事实'); await click('保存日记');
  expect(new Set(requests.filter(item => item.type === 'memory.remember').map(item => item.requestId)).size).toBe(4);
});
it('waits for the real withdrawal receipt and leaves a failed forget available to retry', async () => {
  const pending = deferred<BotResponse>(); let attempts = 0;
  await mount(request => request.type === 'memory.forget' ? ++attempts === 1 ? pending.promise : Promise.resolve({ ok: true, memory: { forgotten: true, id: first.id } }) : undefined);
  await openFirst(); await click('更多操作'); await click('忘记这条记忆'); expect(requests.some(item => item.type === 'memory.forget')).toBe(false); await click('确认忘记');
  expect(host.textContent).not.toContain('这条记忆已撤回'); expect(host.querySelector('.bot-memory-fulltext')).not.toBeNull();
  await act(() => pending.resolve({ ok: false, error: '索引删除未确认' })); expect(host.textContent).toContain('索引删除未确认');
  await click('确认忘记'); expect(host.textContent).toContain('这条记忆已撤回');
});
it('organizes only selected checksummed originals and waits for indexed and archived receipts', async () => {
  const notes = [first, note('2', '周五去公园')], pending = deferred<BotResponse>();
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: notes, tags: [], total: 2 } }) : request.type === 'memory.organize' ? pending.promise : undefined);
  for (const checkbox of [...host.querySelectorAll<HTMLInputElement>('.bot-memory-row>input')]) await act(() => checkbox.click());
  await click('整理选中日记'); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('');
  await fill('日记正文', '保留日期与各自观点的整理正文'); await click('保存并归档原记录');
  const mutation = requests.find(item => item.type === 'memory.organize'); expect(mutation).toMatchObject({ sources: notes.map(item => ({ id: item.id, expectedChecksum: item.checksum })), content: '保留日期与各自观点的整理正文' });
  expect(JSON.stringify(mutation)).not.toContain('path'); expect(host.textContent).not.toContain('原记录已归档');
  await act(() => pending.resolve({ ok: true, memory: { id: '3'.repeat(64), checksum, state: 'indexed', archived: [first.id] } }));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('未取得完整'); expect(host.textContent).not.toContain('原记录已归档');
});
it('caps organization selection at twenty without rendering additional pages', async () => {
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: Array.from({ length: 21 }, (_, i) => ({ ...note(), id: String(i), content: `日记${i}` })), tags: [] } }) : undefined);
  const choices = [...host.querySelectorAll<HTMLInputElement>('.bot-memory-row>input')];
  for (const checkbox of choices.slice(0, 20)) await act(() => checkbox.click());
  expect(choices[20]!.disabled).toBe(true); expect(host.querySelector('.bot-memory-selection')?.textContent).toContain('20/20');
});
it('discards late catalog and full-note responses when the selected companion changes', async () => {
  const oldNote = deferred<BotResponse>(), oldList = deferred<BotResponse>();
  await mount(request => request.type === 'memory.catalog' && request.companionId === 'bob' && request.conversationId === 'private-a' ? oldList.promise : request.type === 'memory.note' ? oldNote.promise : undefined);
  await openFirst(); await owner('bob'); expect(host.querySelector('.bot-memory-fulltext')).toBeNull();
  await act(() => oldNote.resolve({ ok: true, memory: { ...first, content: 'Alice私聊旧请求不能串入' } })); expect(host.textContent).not.toContain('不能串入');
  await render('group-b'); await act(() => oldList.resolve({ ok: true, memory: { items: [{ ...first, content: '旧群的秘密' }], tags: [] } }));
  expect(host.textContent).not.toContain('旧群的秘密');
});
it('displays original ranks and scores without sorting or inventing missing stage measurements', async () => {
  await mount(request => request.type === 'memory.recall' ? Promise.resolve({ ok: true, memory: report() }) : undefined);
  await click('召回试查'); await fill('想回想什么？', '周末最后的安排'); await click('开始试查');
  expect(host.querySelector('.bot-memory-recall-query .bot-text-field__count')?.textContent).toBe('7 / 4000');
  const hits = [...host.querySelectorAll('.bot-memory-hit')]; expect(hits[0]?.textContent).toContain('原第二顺位'); expect(hits[1]?.textContent).toContain('原第一顺位');
  expect(hits[0]?.textContent).toContain('0.23'); expect(hits[0]?.textContent).not.toContain('23%'); expect(hits[1]?.textContent).toContain('未提供');
  expect(host.querySelector('.bot-memory-stages')?.textContent).toContain('未提供'); expect(host.textContent).toContain('不能相加为总耗时');
  await click('原话关键词'); await fill('想回想什么？', '周末'); await click('开始试查');
  expect(requests.filter(item => item.type === 'memory.recall').at(-1)).toMatchObject({ query: '周末', mode: 'history' });
});
it('shows dated evidence, later corrections and degraded coverage in the memory thread trial', async () => {
  const query = '回顾一下我们开发游戏的过程';
  const trace = report({ query, mode: 'thread', stages: [], presentation: 'chronological',
    thread: { status: 'partial', truncated: true, degraded: true, probes: 3 },
    hits: [{ rank: 1, source: 'a'.repeat(64), text: '计划周五试玩', date: '2026-12-01',
      threadSource: { eventId: 'event-1', messageIds: ['message-1'], messageCount: 1, chunkId: 120 } },
    { rank: 2, source: 'b'.repeat(64), text: '后来延期到周日', date: '2026-12-02' }] });
  await mount(request => request.type === 'memory.recall' ? Promise.resolve({ ok: true, memory: request.query === query ? trace
    : report({ mode: 'thread', presentation: 'unavailable', thread: { status: 'unavailable', reason: 'memory-thread-unsupported' }, hits: [] }) })
    : request.type === 'memory.recall.records' ? Promise.resolve({ ok: true, memory: { reports: [trace] } }) : undefined);
  await click('召回试查'); await click('记忆脉络'); await click(query); await click('开始试查');
  expect(requests.at(-1)).toMatchObject({ type: 'memory.recall', mode: 'thread', query, conversationId: 'private-a' });
  const hits = host.querySelectorAll('.bot-memory-hit');
  expect(hits[0]?.querySelector('time')?.textContent).toBe('2026-12-01');
  expect(hits[0]?.querySelector('details')?.textContent).toContain('message-1');
  expect(hits[1]?.textContent).toContain('后来延期到周日');
  expect(host.textContent).toContain('降级检索');
  expect(host.textContent).toContain('仅展示部分片段');
  await fill('想回想什么？', '索引不可用'); await click('开始试查');
  expect(host.textContent).toContain('当前索引不支持记忆脉络');
  expect(host.textContent).not.toContain('这次没有返回匹配记录');
  expect(host.textContent).not.toContain('后来延期到周日');
  await click('最近5次试查');
  await act(() => host.querySelector<HTMLButtonElement>('.bot-memory-recall-records div button')!.click());
  expect(host.textContent).toContain('后来延期到周日');
});
it('shows a matching DeepMemo transcript directly, and only shows no matches for its confirmed empty result', async () => {
  const evidence = '[回忆片段1]:\n主题: 周末行程\n小林: 北门集合。';
  await mount(request => request.type === 'memory.recall' ? Promise.resolve({ ok: true, memory: report({ query: request.query, mode: 'history', hits: [],
    presentation: request.query === '北门' ? 'formatted' : 'empty', evidence: request.query === '北门' ? evidence : undefined }) }) : undefined);
  await click('召回试查'); await click('原话关键词'); await fill('想回想什么？', '北门'); await click('开始试查');
  expect(host.querySelector('.bot-memory-recall-output article h4')?.textContent).toContain('原话来源 · VCPChat DeepMemo');
  expect(host.querySelector('.bot-memory-recall-output article pre')?.textContent).toBe(evidence);
  expect(host.querySelector('.bot-memory-result-heading h3 span')).toBeNull(); expect(host.querySelector('.bot-memory-rank')).toBeNull();
  expect(host.textContent).not.toContain('这次没有返回匹配记录');
  await fill('想回想什么？', '不相关'); await click('开始试查'); expect(host.textContent).toContain('这次没有返回匹配记录');
});
it('keeps many localized recall measurements compact and the original diagnostic records intact', async () => {
  const stages = [
    { name: 'host.context.prepare', durationMs: 2.06, status: 'completed', id: 1 },
    { name: 'host.preprocess', durationMs: 45.35, status: 'completed', parentId: 1 },
    { name: 'host.start', durationMs: 0.38, status: 'completed' },
    { name: 'host.start', durationMs: 0.19, status: 'completed' },
    { name: 'plugin.RAGDiaryPlugin.processMessages', durationMs: 44.6, status: 'completed', source: 'original/plugin.js#processMessages' },
    { name: 'embedding.query-cache-or-provider', durationMs: 32.01, status: 'completed' },
    { name: 'knowledge.river-query', durationMs: 8.91, status: 'completed' },
    { name: 'index.load', durationMs: 0.05, status: 'completed' },
    { name: 'native.memo-observation', durationMs: 1.63, status: 'completed' },
    { name: 'native.river', durationMs: 4.81, status: 'completed' },
    { name: 'retrieval.deduplicate', durationMs: 1.01, status: 'completed' },
    { name: 'future.' + 'extension'.repeat(80), status: 'new_unrecognized_state' },
  ];
  await mount(request => request.type === 'memory.recall' ? Promise.resolve({ ok: true, memory: report({ totalMs: 51.66, stages }) }) : undefined);
  await click('召回试查'); await fill('想回想什么？', '召回查询'); await click('开始试查');
  const diagnostic = host.querySelector<HTMLDetailsElement>('.bot-memory-diagnostics')!;
  expect(diagnostic.open).toBe(false); expect(diagnostic.querySelector('summary')?.textContent).toContain('12 个阶段');
  expect(host.querySelector('.bot-memory-result-heading')?.textContent).toContain('51.66 毫秒');
  const rows = [...host.querySelectorAll('.bot-memory-stage')];
  expect(rows).toHaveLength(12);
  expect(rows.map(item => item.querySelector('.bot-memory-stage-name')?.textContent)).toEqual([
    '上下文准备', '记忆预处理', '运行时就绪检查', '运行时就绪检查', '日记自动召回', '查询向量准备',
    '关联记忆查询', '日记索引加载', '记忆线索分析', '原生关联检索', '召回结果去重', '扩展处理阶段',
  ]);
  expect(rows[0]?.textContent).toContain('已完成'); expect(rows[0]?.textContent).toContain('2.06 毫秒');
  expect(rows.at(-1)?.textContent).toContain('未识别状态'); expect(rows.at(-1)?.textContent).toContain('未提供');
  expect(host.querySelector('.bot-memory-stages')?.textContent).not.toMatch(/host\.|plugin\.|completed|unrecognized/);
  const original = host.querySelector<HTMLDetailsElement>('.bot-memory-stage-raw')!;
  expect(original.open).toBe(false); expect(JSON.parse(original.querySelector('pre')!.textContent!)).toEqual(stages);
  expect(diagnostic.textContent).toContain('不能相加为总耗时');
});
it('opens a verified original and invalidates reports, hits and late original reads only in the affected scope', async () => {
  let emit!:Parameters<WorldlineBoxBotApi['onEvent']>[0], opened=0;
  const late=deferred<BotResponse>(), archive=deferred<BotResponse>();
  const trace=report({mode:'thread',query:'周五在哪里？',thread:{status:'complete',truncated:false,degraded:false,probes:1},
    hits:[{rank:1,text:'旧摘录',source:first.id,threadSource:{messageIds:[],messageCount:0,eventId:'earlier',checksum}}]});
  const entry={ ...first,content:'核对用原文',sourceEventId:'earlier' };
  await mount(req=>req.type==='memory.recall' ? Promise.resolve({ok:true,memory:trace}) :
    req.type==='memory.recall.records' ? archive.promise :
    req.type==='memory.note' ? ++opened===1 ? Promise.resolve({ok:true,memory:entry}) : late.promise : undefined);
  api.onEvent=fn=>{ emit=fn;return ()=>{}; };
  await render('other');await render();
  await click('召回试查'); await click('记忆脉络');
  await fill('想回想什么？',trace.query); await click('开始试查');
  await click('查看日记原文');expect(host.textContent).toContain('核对用原文');
  await act(()=>emit({type:'memory-invalidated',conversationId:'private-a',companionId:'bob'}));
  expect(host.textContent).toContain('核对用原文');
  await click('收起原文'); await click('查看日记原文');
  await act(()=>host.querySelector<HTMLButtonElement>('.bot-memory-recall-records>button')!.click());
  await act(()=>emit({type:'memory-invalidated',conversationId:'private-a',companionId:'alice'}));
  expect(host.textContent).not.toContain('旧摘录');
  await act(()=>{late.resolve({ok:true,memory:entry});archive.resolve({ok:true,memory:{reports:[trace]}});});
  expect(host.textContent).not.toContain('核对用原文');
  expect(host.querySelector('.bot-memory-recall-records div button')).toBeNull();
});
it('loads recent reports only on demand and retires an old recall on a new query or owner', async () => {
  const pending = deferred<BotResponse>();
  await mount(request => request.type === 'memory.recall' ? pending.promise : request.type === 'memory.recall.records' ? Promise.resolve({ ok: true, memory: { reports: [report({ query: '之前的查询' })] } }) : undefined);
  await click('召回试查'); expect(requests.some(item => item.type === 'memory.recall.records')).toBe(false);
  await fill('想回想什么？', '旧查询'); await click('开始试查'); await fill('想回想什么？', '新的查询');
  await act(() => pending.resolve({ ok: true, memory: report({ hits: [{ rank: 1, text: '旧查询的敏感记录' }] }) })); expect(host.textContent).not.toContain('敏感记录');
  await click('最近5次试查'); expect(requests.filter(item => item.type === 'memory.recall.records').at(-1)).toMatchObject({ limit: 5 }); expect(host.textContent).toContain('之前的查询');
  await owner('bob'); expect(host.textContent).not.toContain('之前的查询');
});
it('opens companion learning inline in a private chat and keeps a journal draft and selection', async () => {
  await mount();
  const privateRoom = <BotMemoryWorkspace api={api} companions={[companions[0]!]} conversationId="private-a" locale="zh-CN" title="私聊" showPresence onClose={() => {}} />;
  await act(() => root!.render(privateRoom));
  await act(() => host.querySelector<HTMLInputElement>('.bot-memory-row input')!.click());
  await click('新日记');
  await fill('日记正文', '还没写完的观察');
  const before = requests.length;
  await click('日常经历');
  const learning = host.querySelector('section[aria-label="日常经历"]');
  expect(learning).not.toBeNull();
  expect(host.querySelectorAll('[role="dialog"],dialog')).toHaveLength(1);
  expect(host.querySelector('.bot-memory-library')).toBeNull();
  const loads = requests.slice(before);
  expect(loads.map(req => req.type)).toEqual(expect.arrayContaining(['presence.learning.observations', 'presence.learning.days']));
  expect(loads.every(req => req.type.startsWith('presence.learning.') && req.conversationId === 'private-a' && req.companionId === companions[0]!.id)).toBe(true);
  await click('日记');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('还没写完的观察');
  expect(host.querySelector<HTMLInputElement>('.bot-memory-row input')?.checked).toBe(true);
});

it('removes a withdrawn learning journal from the open note, organization selection and cached catalog', async () => {
  let withdrawn = false;
  const entry = { ...first, content: '手记的原始内容', tags: ['陪伴手记'] };
  await mount();
  const learningApi: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    async request(input) {
      switch (input.type) {
        case 'memory.catalog':
        case 'presence.learning.diaries': return { ok: true, memory: { items: withdrawn ? [] : [entry], tags: [] } };
        case 'memory.note': return { ok: true, memory: entry };
        case 'presence.learning.days': return { ok: true, presenceDays: [] };
        case 'presence.learning.observations': return { ok: true, presenceObservations: { items: [], batches: [] } };
        case 'memory.forget': withdrawn = true; return { ok: true, memory: { id: entry.id, forgotten: true } };
        default: throw Error('Unexpected learning request ' + input.type);
      }
    },
  };
  await act(() => root!.render(<BotMemoryWorkspace api={learningApi} companions={[companions[0]!]} conversationId="private-a" locale="zh-CN" title="私聊" showPresence onClose={() => {}} />));
  await openFirst();
  await act(() => host.querySelector<HTMLInputElement>('.bot-memory-row input')!.click());
  await click('日常经历');
  await act(() => host.querySelector<HTMLButtonElement>('.obs-heading [aria-label="更多"]')!.click());
  await click('手记与回顾');
  await act(async () => host.querySelector<HTMLButtonElement>('.journal-row')!.click());
  await click('撤回手记'); await click('确认撤回');
  expect(withdrawn).toBe(true);
  await click('日记');
  expect(host.querySelector('.bot-memory-fulltext')).toBeNull();
  expect(host.querySelector('.bot-memory-selection')).toBeNull();
  expect(host.querySelector('.bot-memory-row')).toBeNull();
  expect(host.textContent).not.toContain(entry.content);
});

it('only exposes companion learning with a private room and a single owner', async () => {
  await mount();
  expect(host.textContent).not.toContain('日常经历');
  const show = (members: BotCompanion[], enabled: boolean, conversationId: string) => act(() =>
    root!.render(<BotMemoryWorkspace api={api} companions={members} conversationId={conversationId} locale="en" title={conversationId} showPresence={enabled} onClose={() => {}} />));
  await show(companions, true, 'group');
  expect(host.textContent).not.toContain('Experiences');
  await show([companions[0]!], true, 'direct');
  await click('Experiences');
  const before = requests.length;
  await show([companions[0]!], false, 'group-one-member');
  expect(host.textContent).not.toContain('Experiences');
  expect(host.querySelector('.bot-memory-library')).not.toBeNull();
  expect(requests.slice(before).some(req => req.type.startsWith('presence.'))).toBe(false);
});

it('closes with Escape and restores the previous keyboard focus', async () => {
  const trigger = document.createElement('button'); document.body.append(trigger); trigger.focus(); let closed = false;
  await mount(); await render('private-a', () => { closed = true; });
  await act(() => host.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(closed).toBe(true); await act(() => root!.unmount()); root = undefined; expect(document.activeElement).toBe(trigger); trigger.remove();
});
it('uses a visible edit label and an SVG action menu that closes before the dialog on Escape', async () => {
  let closed = false;
  await mount(); await render('private-a', () => { closed = true; }); await openFirst();
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="编辑日记"]')!;
  expect(edit.textContent).toBe('编辑'); expect(edit.querySelector('svg')).not.toBeNull();
  const menu = host.querySelector<HTMLDetailsElement>('.bot-memory-more')!;
  const trigger = menu.querySelector('summary')!;
  expect(trigger.textContent).toBe(''); expect(trigger.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16');
  await click('更多操作'); expect(menu.open).toBe(true);
  expect(menu.querySelector('[role="menuitem"]')?.textContent).toBe('忘记这条记忆');
  await act(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(menu.open).toBe(false); expect(closed).toBe(false); expect(document.activeElement).toBe(trigger);
});
it.each([
  ['知夏说，走过广场往右拐，就能拍到整个钟楼。我想把等钟响的人也拍进去。', ''],
  ['风停了，钟楼那边已经有人在等', ''],
  ['夜里开始下雨了。\n\n街上只剩最后一盏灯。', ''],
  ['A walk in the square.\nWe waited for the bell.', ''],
  ['# 第一次听到钟声。', '第一次听到钟声。'],
  ['钟楼旁边的广场\n\n晚饭后去广场走了走。', '钟楼旁边的广场'],
])('distinguishes a journal heading from ordinary prose in the preview and full text of %s', async (content, title) => {
  const item = { ...first, content };
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [item], tags: [] } })
    : request.type === 'memory.note' ? Promise.resolve({ ok: true, memory: item }) : undefined);
  for (const selector of ['.bot-memory-excerpt', '.bot-memory-fulltext']) {
    if (selector === '.bot-memory-fulltext') await openFirst();
    const article = host.querySelector(selector)!;
    expect(article.querySelector('h3')?.textContent ?? '').toBe(title);
    const body = title ? content.slice(content.split('\n')[0]!.length).trim() : content;
    expect([...article.querySelectorAll('p')].map(p => p.textContent).join('\n\n')).toBe(body);
  }
});

it('keeps archived originals readable and disables every editing or selection control', async () => {
  const archived = { ...first, indexState: 'archived', content: '归档的原始标题\n第一段事实。\n\n第二段仍需保留。' };
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [archived], tags: [], total: 1 } })
    : request.type === 'memory.note' ? Promise.resolve({ ok: true, memory: archived }) : undefined);
  expect(host.querySelector<HTMLInputElement>('.bot-memory-row>input')?.disabled).toBe(true);
  await openFirst(); expect(host.querySelector('.bot-memory-fulltext h3')?.textContent).toBe('归档的原始标题');
  expect([...host.querySelectorAll('.bot-memory-fulltext p')].map(item => item.textContent)).toEqual(['第一段事实。', '第二段仍需保留。']);
  expect(host.querySelector('.bot-memory-note-meta')?.textContent).toContain('已归档');
  expect(host.querySelector<HTMLButtonElement>('[aria-label="编辑日记"]')?.disabled).toBe(true);
  expect([...host.querySelectorAll('button')].some(item => item.textContent === '忘记这条记忆')).toBe(false);
  expect(host.querySelector('.bot-memory-scope')).toBeNull(); expect(host.querySelector('.bot-memory-heading')?.textContent).not.toContain('VCP MEMORY');
});
it('validates the actual twelve-tag and sixty-four-character limits before issuing a mutation', async () => {
  await mount(); await openFirst(); await click('编辑日记');
  await fill('标签，用逗号分隔', Array.from({ length: 13 }, (_, index) => `标签${index}`).join(',')); await click('保存修改');
  expect(requests.some(item => item.type === 'memory.update')).toBe(false); expect(host.querySelector('[role="alert"]')?.textContent).toContain('12个标签');
  await fill('标签，用逗号分隔', '长'.repeat(65)); await click('保存修改');
  expect(requests.some(item => item.type === 'memory.update')).toBe(false); expect(host.querySelector('[role="alert"]')?.textContent).toContain('64个字符');
});
it('allows selection only for confirmed indexed or pending source versions', async () => {
  const states = ['indexed', 'pending', 'unknown', 'partial', 'writing', 'archived'];
  await mount(request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: states.map((indexState, index) => ({ ...first, id: String(index).repeat(64), indexState })), tags: [] } }) : undefined);
  const controls = [...host.querySelectorAll<HTMLInputElement>('.bot-memory-row>input')];
  expect(controls.map(item => item.disabled)).toEqual([false, false, true, true, true, true]);
  expect(host.textContent).toContain('结果待核实'); expect(host.textContent).toContain('部分完成'); expect(host.textContent).toContain('写入中');
});

it('keeps a single save status while verifying the changed file and never replays its old excerpt', async () => {
  let saved = false;
  const reload = deferred<BotResponse>();
  const updated = {...first, content:'下次尝试冷泡麦茶', checksum:'b'.repeat(32)};
  await mount(request => {
    if (request.type === 'memory.update') {
      saved = true;
      return Promise.resolve({ok:true, memory:{id:first.id,checksum:updated.checksum,state:'indexed'}});
    }
    if (request.type === 'memory.note' && saved) return reload.promise;
    if (request.type === 'memory.catalog' && saved) return Promise.resolve({ok:true,memory:{items:[updated],tags:[]}});
  });
  await openFirst(); await click('编辑日记'); await fill('日记正文', updated.content!); await click('保存修改');
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
  const reading = host.querySelector('.bot-memory-reading')!;
  expect(reading.textContent).toContain('修改已保存');
  expect(reading.textContent).not.toContain(first.content);
  await act(async () => reload.resolve({ok:true,memory:updated}));
  expect(reading.textContent).toContain(updated.content);
});

const diaryRooms = [
  { id: 'private-a', kind: 'direct', title: '大肥鱼' },
  { id: 'peer-a', kind: 'peer', title: '大肥鱼 × 纳西妲' },
  { id: 'group-a', kind: 'group', title: '植物观察小组' },
] as const;
const homeDiary = { ...first, conversationId: 'private-a', content: '今天的散步路线' };
// VCP keys are ledger-local. These independent notes deliberately share an ID.
const peerDiary = { ...first, conversationId: 'peer-a', content: '知夏发现了新的水生植物' };
const groupDiary = { ...note('3', '下次观察定在星期六'), conversationId: 'group-a' };
const diaryCatalog = (items = [homeDiary, peerDiary, groupDiary]) => ({
  items, conversations: diaryRooms, total: items.length, tags: [{ name: '日常', count: items.length }],
  activity: { originals: { archived: 7, pending: 0 } },
});
async function privateJournal(locale: 'en' | 'zh-CN' = 'zh-CN') {
  await act(() => root!.render(<BotMemoryWorkspace api={api} companions={[companions[0]!]} conversationId="private-a"
    locale={locale} title="私聊" showPresence onClose={() => {}} />));
}
async function filterBy(label: string, value: string) {
  const control = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  await act(() => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); });
}

it('browses all author journals from a private chat with source labels, isolated same-ID reads and local writes', async () => {
  const remote = deferred<BotResponse>();
  let removed = false;
  await mount(request => {
    if (request.type === 'memory.catalog' && request.allConversations)
      return Promise.resolve({ ok: true, memory: diaryCatalog(removed ? [peerDiary] : [homeDiary, peerDiary, groupDiary]) });
    if (request.type === 'memory.note') return request.sourceConversationId ? remote.promise : Promise.resolve({ ok: true, memory: homeDiary });
    if (request.type === 'memory.forget') {
      removed = true;
      return Promise.resolve({ ok: true, memory: { forgotten: true, id: homeDiary.id } });
    }
  });
  expect(requests[0]).not.toHaveProperty('allConversations');
  expect(host.querySelector('[aria-label="日记来源"]')).toBeNull();
  await privateJournal();
  expect(requests.at(-1)).toMatchObject({ type: 'memory.catalog', allConversations: true, conversationId: 'private-a', companionId: 'alice', limit: 24 });
  expect(requests.some(req => req.type === 'memory.note')).toBe(false);
  expect(host.querySelector('.bot-memory-activity')?.textContent).toContain('当前私聊 · 已保留 7 条原话');
  for (const area of ['.bot-memory-list', '.bot-memory-digest']) {
    expect([...host.querySelectorAll(area + ' .bot-memory-origin')].map(node => node.textContent))
      .toEqual(['当前私聊', '伙伴私聊 · 大肥鱼 × 纳西妲', '群聊 · 植物观察小组']);
  }
  expect(host.querySelectorAll('.bot-memory-row>input')).toHaveLength(1);
  const peer = host.querySelector<HTMLButtonElement>('[data-memory-conversation="peer-a"] button')!;
  await act(() => peer.click());
  expect(requests.at(-1)).toEqual({ type: 'memory.note', id: first.id, conversationId: 'private-a', companionId: 'alice', sourceConversationId: 'peer-a' });
  expect(host.querySelector('.bot-memory-loading-note')?.textContent).toContain(peerDiary.content);
  expect(host.querySelectorAll('.bot-memory-row.is-active')).toHaveLength(1);
  await openFirst();
  expect(requests.at(-1)).toEqual({ type: 'memory.note', id: first.id, conversationId: 'private-a', companionId: 'alice' });
  await act(() => remote.resolve({ ok: true, memory: peerDiary }));
  expect(host.querySelector('.bot-memory-fulltext')?.textContent).toBe(homeDiary.content);
  await act(() => peer.click());
  expect(host.querySelector('.bot-memory-fulltext')?.textContent).toBe(peerDiary.content);
  expect(host.querySelector('.bot-memory-note-meta')?.textContent).toContain('伙伴私聊 · 大肥鱼 × 纳西妲只读');
  expect(host.querySelector('.bot-memory-edit,.bot-memory-more')).toBeNull();
  await click('重新读取');
  expect(requests.at(-1)).toMatchObject({ type: 'memory.note', sourceConversationId: 'peer-a' });
  await openFirst();
  await click('更多操作'); await click('忘记这条记忆'); await click('确认忘记');
  expect(requests.find(req => req.type === 'memory.forget')).toEqual({ type: 'memory.forget', conversationId: 'private-a', companionId: 'alice', id: homeDiary.id, expectedChecksum:homeDiary.checksum });
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(peerDiary.content);
  expect(host.querySelector('.bot-memory-row>input')).toBeNull();
});

it('combines room, tag and text filtering, resets cursors and selection, and keeps the selector when no notes match', async () => {
  await mount(request => {
    if (request.type !== 'memory.catalog' || !request.allConversations) return;
    const items = request.sourceConversationId ? [] : [homeDiary];
    return Promise.resolve({ ok: true, memory: { ...diaryCatalog(items), tags: items.length ? [{ name: '日常', count: 1 }] : [], nextCursor: !request.cursor && items.length ? 'page-2' : undefined } });
  });
  await privateJournal();
  await fill('筛选日记', '植物'); await click('筛选'); await filterBy('标签', '日常');
  await act(() => host.querySelector<HTMLInputElement>('.bot-memory-row>input')!.click());
  await click('下一页');
  expect(requests.at(-1)).toMatchObject({ cursor: 'page-2' });
  await filterBy('日记来源', 'group-a');
  expect(requests.at(-1)).toMatchObject({ type: 'memory.catalog', allConversations: true, sourceConversationId: 'group-a', cursor: undefined, query: '植物', tag: '日常' });
  expect(host.querySelector('.bot-memory-selection')).toBeNull();
  expect(host.querySelector('.bot-memory-list')?.textContent).toContain('还没有匹配的日记');
  expect(host.querySelector('[aria-label="新日记"]')).toBeNull();
  expect(host.querySelectorAll('[aria-label="日记来源"] option')).toHaveLength(4);
  expect(host.querySelector<HTMLSelectElement>('[aria-label="标签"]')?.value).toBe('日常');
  await click('查看全部会话');
  expect(host.querySelector('[aria-label="新日记"]')).not.toBeNull();
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(homeDiary.content);
  await click('新日记'); await fill('日记正文', '在当前私聊记录');
  expect(host.querySelector<HTMLSelectElement>('[aria-label="日记来源"]')?.disabled).toBe(true);
});

it('keeps other rooms readable on a partial failure, retries and withdraws a retired audience from the reader', async () => {
  let retry = false;
  await mount(request => {
    if (request.type === 'memory.catalog' && request.allConversations) return Promise.resolve({ ok: true, memory: retry
      ? { ...diaryCatalog([homeDiary]), conversations: [diaryRooms[0]] }
      : { ...diaryCatalog([peerDiary]), unavailableCount: 1 } });
    if (request.type === 'memory.note') return Promise.resolve({ ok: true, memory: peerDiary });
  });
  await privateJournal();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('有 1 个会话的日记暂时无法读取');
  await click('阅读全文');
  expect(host.querySelector('.bot-memory-fulltext')?.textContent).toBe(peerDiary.content);
  retry = true;
  await click('重试');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).not.toContain(peerDiary.content);
  expect(host.textContent).not.toContain(diaryRooms[1].title);
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(homeDiary.content);
});

it('drops stale cross-room note replies after filtering and refuses a mismatched full-note source', async () => {
  const delayed = deferred<BotResponse>();
  await mount(request => {
    if (request.type === 'memory.catalog' && request.allConversations) return Promise.resolve({ ok: true, memory: diaryCatalog(request.sourceConversationId ? [groupDiary] : [peerDiary]) });
    if (request.type === 'memory.note') return request.sourceConversationId === 'peer-a' ? delayed.promise
      : Promise.resolve({ ok: true, memory: { ...groupDiary, content: '错误范围中的私密内容', conversationId: 'private-a' } });
  });
  await privateJournal('en');
  await openFirst();
  await filterBy('Journal source', 'group-a');
  await act(() => delayed.resolve({ ok: true, memory: peerDiary }));
  expect(host.textContent).not.toContain(peerDiary.content);
  await openFirst();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('complete receipt');
  expect(host.textContent).not.toContain('错误范围中的私密内容');
  expect(host.querySelector('.bot-memory-more,.bot-memory-edit,.bot-memory-row>input')).toBeNull();
  await click('Reload note');
  expect(requests.at(-1)).toMatchObject({ type: 'memory.note', sourceConversationId: 'group-a' });
});

it('revalidates room membership before displaying cached peer excerpts and ignores late replies after a room disappears', async () => {
  vi.useFakeTimers();
  const refreshed = deferred<BotResponse>(), lateNote = deferred<BotResponse>();
  let requestCount = 0;
  await mount(request => {
    if (request.type === 'memory.catalog' && request.allConversations) {
      requestCount++;
      if (requestCount === 2) return refreshed.promise;
      return Promise.resolve({ ok: true, memory: requestCount === 1 ? diaryCatalog([peerDiary])
        : { ...diaryCatalog([homeDiary]), conversations: [diaryRooms[0]] } });
    }
    if (request.type === 'memory.note') return lateNote.promise;
  });
  let emit: Parameters<WorldlineBoxBotApi['onEvent']>[0];
  api.onEvent = listener => { emit = listener; return () => {}; };
  await privateJournal();
  expect(host.textContent).toContain(peerDiary.content);
  await render('other-room');
  await privateJournal();
  expect(requestCount).toBe(2);
  expect(host.textContent).not.toContain(peerDiary.content);
  expect(host.textContent).not.toContain(diaryRooms[1].title);
  await act(() => refreshed.resolve({ ok: true, memory: diaryCatalog([peerDiary]) }));
  await openFirst();
  await act(async () => {
    emit({ type: 'changed', conversationId: 'peer-a' });
    emit({ type: 'changed', conversationId: 'peer-a' });
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(requestCount).toBe(3);
  await act(() => lateNote.resolve({ ok: true, memory: peerDiary }));
  expect(host.textContent).not.toContain(peerDiary.content);
  expect(host.querySelector('.bot-memory-fulltext')).toBeNull();
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(homeDiary.content);
});

it('keeps unscoped and unknown catalog records out of a multi-conversation library', async () => {
  await mount(request => request.type === 'memory.catalog' && request.allConversations ? Promise.resolve({
    ok: true, memory: { ...diaryCatalog(), items: [first, { ...peerDiary, conversationId: 'unlisted-room' }] },
  }) : undefined);
  await privateJournal();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('未取得完整');
  expect(host.querySelector('.bot-memory-row,.bot-memory-digest')).toBeNull();
  expect(requests.some(request => request.type === 'memory.note')).toBe(false);
});


// A hot renderer reload leaves the old strictObject in preload and main. In
// particular, an unexpected key with value undefined still fails validation.
const oldCatalogRequest = z.strictObject({
  type: z.literal('memory.catalog'), conversationId: z.string(), companionId: z.string(),
  query: z.string().optional(), tag: z.string().optional(), cursor: z.string().optional(), limit: z.number().int().min(1).max(60).optional(),
});
const invalidRequest = '伙伴请求格式不正确。';
const privateWarning = '当前仅显示这段私聊的日记，重启应用后可查看其他会话。';

it('works with an older strict preload, carries only local cursors and restores all conversations after an upgrade', async () => {
  let upgraded = false;
  await mount(request => {
    if (request.type !== 'memory.catalog') return;
    if (upgraded && request.allConversations) return Promise.resolve({ ok: true, memory: diaryCatalog([peerDiary]) });
    const parsed = oldCatalogRequest.safeParse(request);
    if (!parsed.success) return Promise.resolve({ ok: false, error: invalidRequest });
    const { query, cursor } = parsed.data;
    const items = query ? [] : cursor ? [note('2', '下一页的私聊日记')] : [first];
    return Promise.resolve({ ok: true, memory: {
      items, total: query ? 0 : 2, tags: [{ name: '日常', count: 2 }], nextCursor: query || cursor ? undefined : 'private-page-2',
      activity: { originals: { archived: 0, pending: 0 } },
    } });
  });
  requests.length = 0;
  await privateJournal();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ type: 'memory.catalog', allConversations: true });
  expect(oldCatalogRequest.safeParse(requests[1]).success).toBe(true);
  expect(host.textContent).toContain(privateWarning);
  expect(host.textContent).not.toContain(invalidRequest);
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(first.content);
  await click('下一页');
  expect(requests).toHaveLength(3);
  expect(oldCatalogRequest.parse(requests.at(-1)).cursor).toBe('private-page-2');
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain('下一页的私聊日记');
  expect(host.textContent).toContain(privateWarning);
  await filterBy('标签', '日常');
  await fill('筛选日记', '街区'); await click('筛选');
  expect(oldCatalogRequest.parse(requests.at(-1))).toMatchObject({ query: '街区', tag: '日常', cursor: undefined });
  expect(host.textContent).toContain(privateWarning);
  expect(host.textContent).not.toMatch(/还没有匹配|还没有写日记|写下第一篇日记|0 篇日记|已保留 0 条原话/u);
  expect(host.querySelector('.bot-memory-empty,[role="alert"],[aria-label="日记来源"]')).toBeNull();
  upgraded = true;
  await click('重试');
  expect(requests.at(-1)).toMatchObject({ type: 'memory.catalog', allConversations: true, query: '街区', tag: '日常' });
  expect(host.textContent).not.toContain(privateWarning);
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain(peerDiary.content);
  expect(host.querySelector('[aria-label="日记来源"]')).not.toBeNull();
});

it.each([invalidRequest, '日记索引不可用', '伙伴请求格式不正确。其他错误'])('shows a single retryable error without claiming an empty library for %s', async error => {
  let failed = true;
  await mount(request => {
    if (request.type !== 'memory.catalog') return;
    return Promise.resolve(failed ? { ok: false, error } : { ok: true, memory: diaryCatalog() });
  });
  expect(requests).toHaveLength(1); // No downgrade on a normal, scoped request.
  requests.length = 0;
  await privateJournal();
  expect(requests).toHaveLength(error === invalidRequest ? 2 : 1);
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(error);
  expect(host.querySelector('.bot-memory-empty,.bot-memory-digest,.bot-memory-library-heading small')).toBeNull();
  expect(host.textContent).not.toContain(privateWarning);
  failed = false;
  await click('重试');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelectorAll('.bot-memory-row')).toHaveLength(3);
});

it('never retries a merged cursor, another conversation filter or another conversation note as a private read', async () => {
  await mount(request => {
    if (request.type === 'memory.note' || request.type === 'memory.catalog' && (request.sourceConversationId || request.cursor))
      return Promise.resolve({ ok: false, error: invalidRequest });
    if (request.type === 'memory.catalog' && request.allConversations)
      return Promise.resolve({ ok: true, memory: { ...diaryCatalog([peerDiary]), nextCursor: 'all-page-2' } });
  });
  await privateJournal();
  requests.length = 0;
  await openFirst();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ type: 'memory.note', sourceConversationId: 'peer-a' });
  expect(host.querySelector('.bot-memory-fulltext')).toBeNull();
  await click('下一页');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ type: 'memory.catalog', allConversations: true, cursor: 'all-page-2' });
  expect(host.textContent).not.toContain(privateWarning);
  await click('上一页');
  requests.length = 0;
  await filterBy('日记来源', 'peer-a');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ type: 'memory.catalog', allConversations: true, sourceConversationId: 'peer-a' });
  expect(host.textContent).not.toContain(privateWarning);
  expect(host.querySelector('.bot-memory-row,.bot-memory-empty')).toBeNull();
});
