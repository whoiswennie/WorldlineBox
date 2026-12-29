// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BotMemoryWorkspace } from '../../src/renderer/companion-bot/BotMemoryWorkspace';
import type { BotMemoryWorkspaceRequest } from '../../src/shared/companion-bot-memory';
import type { BotCompanion, BotResponse, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { riverFixInput, type RiverFixInput, type RiverFixReport } from '../../src/shared/companion-river-fix';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const hash = 'a'.repeat(64), updated = 'b'.repeat(64), candidate = 'c'.repeat(64);
const at = '2026-01-04T09:00:00Z', file = { path: 'routes.md', hash };
const text = 'Title: Routes\nLink: A → B [1]';
const companions: BotCompanion[] = [{ id: 'alice', name: 'Alice', persona: '', createdAt: at }, { id: 'bob', name: 'Bob', persona: '', createdAt: at }];
const status: RiverFixReport = { command: 'Status', files: [file], generation: 7, state: 'pending', active: 2, edges: 3, dormant: 1,
  tags: ['A', 'B'], missing: 0, suggestions: [{ id: updated, text, reason: 'Suggested route', query: 'Which route?', createdAt: at }] };
const compare: RiverFixReport = { command: 'Compare', canApply: true, checked: ['Probe', 'Search'], candidate, generation: 7,
  hits: [{ chunkId: 19, rank: 1, oldRank: 2, oldScore: -0.25, score: 0.48, oldGenusGate: 0.1, genusGate: 0.5, oldWitnesses: 1, witnesses: 4, text: 'Matched excerpt' }] };
type Request = { input: RiverFixInput; companionId: string; conversationId: string };
let root: Root, host: HTMLDivElement, requests: Request[], api: WorldlineBoxBotApi;
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
function success(memory: RiverFixReport): BotResponse { return { ok: true, memory }; }
function last() { return requests.at(-1)?.input; }
async function render(id = 'thread-a', locale: 'zh-CN' | 'en' = 'zh-CN') {
  await act(() => root.render(<BotMemoryWorkspace api={api} conversationId={id} companions={companions} locale={locale} title={id} onClose={() => undefined} />));
}
async function mount(handler: (request: Request) => BotResponse | Promise<BotResponse> | undefined = () => undefined, locale: 'zh-CN' | 'en' = 'zh-CN',
  journal?: (request: Extract<BotMemoryWorkspaceRequest, { type: 'memory.catalog' | 'memory.note' }>) => BotResponse | Promise<BotResponse>) {
  requests = [];
  api = { onEvent: () => () => undefined, async request(request) {
    if (journal && (request.type === 'memory.catalog' || request.type === 'memory.note')) return journal(request);
    if (request.type !== 'memory.riverFix') return { ok: true, memory: { items: [], tags: [] } };
    requests.push(request); expect(riverFixInput.parse(request.input)).toEqual(request.input);
    const handled = handler(request);
    if (handled) return handled;
    switch (request.input.command) {
      case 'Status': return success(status);
      case 'Read': return success({ command: 'Read', ...file, text });
      case 'Refresh': return success({ command: 'Refresh', generation: 7, candidate, expires: Date.now() + 60_000, ready: true, edges: 2 });
      case 'Compare': return success(compare);
      default: return success({ command: request.input.command });
    }
  } };
  host = document.createElement('div'); host.className = 'bot-workspace'; document.body.append(host);
  root = createRoot(host); await render('thread-a', locale);
  expect(requests).toHaveLength(0);
  await click(locale === 'en' ? 'Calibration' : '语义校准');
}
function button(name: string) {
  const result = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name);
  expect(result, name).toBeDefined();
  return result!;
}
async function click(name: string) {
  const element = button(name);
  expect(element.disabled, name).toBe(false);
  await act(() => element.click());
}
function field(label: string) {
  const value = [...host.querySelectorAll('label')].find(item => item.firstChild?.textContent === label)?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')
    ?? host.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]');
  expect(value, label).toBeDefined();
  return value!;
}
async function fill(label: string, text: string) {
  const input = field(label);
  await act(() => {
    Object.getOwnPropertyDescriptor(input.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function verify() {
  await click('A/B 验证');
  expect(button('运行 A/B 验证').disabled).toBe(true);
  await click('刷新候选'); await fill('验证问题', 'Which route?'); await click('运行 A/B 验证');
  expect(last()).toEqual({ command: 'Compare', candidate, query: 'Which route?' });
}

const entry = { id: hash, checksum: '9'.repeat(32), indexState: 'indexed', tags: ['环境音', '游戏/音效', 'A→B'], content: '石桥上的脚步声', createdAt: at };
const measured = {
  chunkId: 19, id: hash, checksum: entry.checksum, date: '2026-01-04', excerpt: '石桥上的脚步声', tracks: [],
  edges: [
    { from: '已发布', to: '游戏音效', distance: .01, existing: 0 },
    { from: '不相关', to: '其他', distance: .15 },
    { from: '环境音', to: '游戏音效', distance: .3 },
    { from: '注入→标签', to: '游戏音效', distance: .05 },
  ],
};
const guideStatus: RiverFixReport = { command: 'Status', generation: 7, files: [], tags: ['游戏音效'], suggestions: [] };
const guideFile = { path: '环境音 → 游戏音效.md', hash: updated };
const guideText = 'Title: 环境音 → 游戏音效\nLink: 环境音 → 游戏音效 [1]';
const guidedReport = { ...compare, hits: [{ ...compare.hits![0]!, noteId: hash, checksum: entry.checksum }] };
const geometryResponse = () => success({ command: 'Geometry', geometry: { rows: [measured], pairs: 4 } });
const journalResponse = (request: { type: string }): BotResponse => ({ ok: true, memory: request.type === 'memory.note' ? entry : { items: [entry], tags: [] } });
async function selectPassage() {
  await click('游戏音效');
  expect(field('诊断问题').value).toBe('游戏音效');
  await click('查找记忆');
  const passage = host.querySelector<HTMLButtonElement>('.bot-cal-options button')!;
  expect(passage.textContent).toContain('石桥上的脚步声');
  await act(() => passage.click());
}

it('starts from scoped memories, selects a measured link and runs both checks before a separate publication', async () => {
  let saved = false;
  await mount(({ input }) => {
    if (input.command === 'Status') return success({ ...guideStatus, files: saved ? [guideFile] : [] });
    if (input.command === 'Geometry') return geometryResponse();
    if (input.command === 'Write') { saved = true; return success({ command: 'Write', ...guideFile, staged: true }); }
    if (input.command === 'Compare') return success(guidedReport);
  }, 'zh-CN', request => {
    expect(request).toMatchObject({ conversationId: 'thread-a', companionId: 'alice' });
    expect(request).not.toHaveProperty('allConversations');
    return journalResponse(request);
  });
  expect(button('引导校准').getAttribute('aria-pressed')).toBe('true');
  expect(host.textContent).not.toContain('文件名');
  expect(host.querySelector('.bot-rf-files')).toBeNull();
  expect(host.textContent).toContain(entry.content);
  expect(requests).toHaveLength(1);
  await selectPassage();
  const pairs = host.querySelector<HTMLSelectElement>('.bot-cal-picked select')!;
  expect([...pairs.options].map(o => o.textContent)).toEqual(['环境音 → 游戏音效', '不相关 → 其他']);
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry']);
  await click('保存草稿并验证');
  expect(requests[2]?.input).toEqual({ command: 'Write', path: guideFile.path, text: guideText });
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry', 'Write', 'Status', 'Refresh', 'Compare']);
  expect(last()).toEqual({ command: 'Compare', candidate, query: '游戏音效' });
  expect(host.textContent).toContain('选中的记忆从第 2 位变为第 1 位');
  await click('换个问题验证'); await fill('新验证问题', '游戏里的脚步声'); await click('重新验证');
  expect(last()).toEqual({ command: 'Compare', candidate, query: '游戏里的脚步声' });
  expect(requests.filter(r => r.input.command === 'Write')).toHaveLength(1);
  expect(host.textContent).toContain('选中的记忆从第 2 位变为第 1 位');
  await click('发布到当前会话'); await click('取消');
  expect(last()?.command).toBe('Compare');
  await click('发布到当前会话'); await click('确认发布');
  expect(requests.at(-2)?.input).toEqual({ command: 'Apply', candidate, generation: 7, confirm: true });
});

it('rechecks an AI suggestion and retains its reviewed weight when testing it directly', async () => {
  const suggestion = { id: updated, text: 'Title: 伙伴建议\nLink: 环境音 → 游戏音效 [1.25]', reason: '两件事有关',
    query: '聊聊游戏音效', noteId: hash, checksum: entry.checksum, createdAt: at };
  let saved = false;
  await mount(({ input }) => {
    if (input.command === 'Status') return success({ ...guideStatus, suggestions: [suggestion], files: saved ? [guideFile] : [] });
    if (input.command === 'Write') { saved = true; return success({ command: 'Write', ...guideFile, staged: true }); }
    if (input.command === 'Compare') return success(guidedReport);
  }, 'zh-CN', journalResponse);
  await act(() => host.querySelector<HTMLElement>('.bot-rf-suggestion summary')!.click());
  await click('保存建议并验证');
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Status', 'Write', 'Status', 'Refresh', 'Compare']);
  expect(requests[2]?.input).toEqual({ command: 'Write', path: guideFile.path, text: suggestion.text });
  expect(last()).toEqual({ command: 'Compare', candidate, query: suggestion.query });
  expect(host.textContent).toContain('选中的记忆从第 2 位变为第 1 位');
});

it('does not continue a guided save after the selected conversation changes', async () => {
  let finish!: (r: BotResponse) => void;
  const note = new Promise<BotResponse>(resolve => { finish = resolve; });
  await mount(({ input }) => input.command === 'Geometry' ? geometryResponse() : success(guideStatus),
    'zh-CN', request => request.type === 'memory.note' ? note : journalResponse(request));
  await selectPassage(); await click('保存草稿并验证');
  await render('thread-b');
  await act(async () => finish({ ok: true, memory: entry }));
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry', 'Status']);
  expect(field('诊断问题').value).toBe('');
});

it('picks words across journal pages, defaults the question, keeps the tag spelling and never overwrites another file', async () => {
  const other = { ...entry, id: updated, tags: ['关卡'], content: '重新试跑关卡。' };
  const notes: string[] = [];
  await mount(({ input }) => input.command === 'Status' ? success(guideStatus) : input.command === 'Write' ?
    { ok: false, error: 'RF_FILE_CONFLICT' } : undefined, 'zh-CN', request => {
    if (request.type === 'memory.note') {
      notes.push(request.id); return { ok: true, memory: request.id === hash ? entry : other };
    }
    return { ok: true, memory: request.cursor ? { items: [other], tags: [] } : { items: [entry], tags: [], nextCursor: 'next' } };
  });
  expect(host.textContent).not.toContain('A→B');
  await click('游戏/音效'); await click('下一页'); await click('关卡'); await click('对调');
  expect(host.textContent).toContain('用这个问题验证 · 游戏/音效');
  await click('保存草稿并验证');
  expect(notes).toEqual([updated, hash]);
  expect(last()).toEqual({ command: 'Write', path: '关卡 → 游戏_音效.md', text: 'Title: 关卡 → 游戏/音效\nLink: 关卡 → 游戏/音效 [1]' });
  expect(host.textContent).toContain('RF_FILE_CONFLICT');
  expect(requests).toHaveLength(2);
});

it('rechecks the source before writing, and drops a previous selection when the question changes', async () => {
  await mount(({ input }) => input.command === 'Geometry' ? geometryResponse() : success(guideStatus), 'zh-CN',
    request => request.type === 'memory.note' ? { ok: true, memory: { ...entry, checksum: '0'.repeat(32) } } : journalResponse(request));
  await selectPassage(); await click('保存草稿并验证');
  expect(host.textContent).toContain('RF_SOURCE_CHANGED');
  expect(last()?.command).toBe('Geometry');
  await fill('诊断问题', '另一个问题');
  expect(host.querySelector('.bot-cal-review')).toBeNull();
  expect(host.querySelector('.bot-cal-options')).toBeNull();
});

it('reuses an unchanged saved link, never claims a different revision improved and rejects partial validation', async () => {
  await mount(({ input }) => {
    if (input.command === 'Status') return success({ ...guideStatus, files: [guideFile] });
    if (input.command === 'Geometry') return geometryResponse();
    if (input.command === 'Read') return success({ command: 'Read', ...guideFile, text: guideText });
    if (input.command === 'Compare') return success({ ...guidedReport, checked: ['Probe'], hits: [{ ...guidedReport.hits[0]!, checksum: '0'.repeat(32) }] });
  }, 'zh-CN', journalResponse);
  await selectPassage(); await click('验证已有草稿');
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry', 'Read', 'Status', 'Refresh', 'Compare']);
  expect(host.textContent).toContain('未能确认选中的记忆');
  expect(button('发布到当前会话').disabled).toBe(true);
  expect(host.textContent).not.toContain('删除本次草稿');
});

it('retains the draft and stops before verification if the file set changed during saving', async () => {
  let saved = false;
  await mount(({ input }) => {
    if (input.command === 'Status') return success({ ...guideStatus, files: saved ? [guideFile, file] : [] });
    if (input.command === 'Geometry') return geometryResponse();
    if (input.command === 'Write') { saved = true; return success({ command: 'Write', ...guideFile, staged: true }); }
  }, 'zh-CN', journalResponse);
  await selectPassage(); await click('保存草稿并验证');
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry', 'Write', 'Status']);
  expect(host.textContent).toContain('RF_PREVIEW_STALE');
  expect(host.textContent).toContain('草稿已保存');
  expect(button('发布补丁').disabled).toBe(true);
});

it('opens for the current companion only, ignores stale reads and requires authorization after a scope change', async () => {
  let finish!: (result: BotResponse) => void;
  const deferred = new Promise<BotResponse>(resolve => { finish = resolve; });
  await mount(request => request.input.command === 'Read' ? deferred : request.companionId === 'bob' ? { ok: false, error: 'Denied' } : undefined);
  expect(requests[0]).toMatchObject({ conversationId: 'thread-a', companionId: 'alice', input: { command: 'Status' } });
  await click(file.path);
  const owner = host.querySelector<HTMLSelectElement>('[aria-label="伙伴"]')!;
  await act(() => { owner.value = 'bob'; owner.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(requests.at(-1)).toMatchObject({ companionId: 'bob', input: { command: 'Status' } });
  await act(async () => finish(success({ command: 'Read', ...file, text: 'PRIVATE' })));
  expect(host.textContent).toContain('Denied');
  expect(host.textContent).not.toContain('PRIVATE');
  expect(host.querySelector('.bot-rf-body')).toBeNull();
});

it('writes a generated link, reopens the real file, saves and deletes only with its latest hash', async () => {
  await mount(({ input }) => {
    if (input.command === 'Write' || input.command === 'Edit') return success({ command: input.command, path: input.path, hash: updated, staged: true });
  });
  await click('关系编辑');
  await fill('文件名', 'new'); await fill('起点标签', 'a'); await fill('终点标签', 'b'); await fill('权重', '2.1');
  expect(button('添加关系').disabled).toBe(true);
  await fill('权重', '0.5'); await click('添加关系');
  expect(field('关系声明').value).toBe('Title: new\nLink: a → b [0.5]');
  await click('日记'); await click('语义校准');
  expect(field('文件名').value).toBe('new');
  await click('保存关系文件');
  expect(requests.at(-2)?.input).toEqual({ command: 'Write', path: 'new.md', text: 'Title: new\nLink: a → b [0.5]' });
  await click(file.path); expect(field('关系声明').value).toBe(text); expect(field('文件名').readOnly).toBe(true);
  await fill('关系声明', text + '\nReason: Test'); await click('保存关系文件');
  expect(requests.at(-2)?.input).toEqual({ command: 'Edit', path: file.path, expectedHash: hash, text: text + '\nReason: Test' });
  await click('删除文件'); await click('取消');
  expect(last()?.command).toBe('Status');
  await click('删除文件'); await click('确认删除');
  expect(requests.at(-2)?.input).toEqual({ command: 'Delete', path: file.path, expectedHash: updated, confirm: true });
});

it('shows measured comparisons and requires distinct confirmation to publish and revoke', async () => {
  let active = false;
  await mount(({ input }) => {
    if (input.command === 'Apply') active = true;
    if (input.command === 'Revoke') active = false;
    if (active && input.command === 'Status') return success({ ...status, generation: 8, activeCandidate: candidate });
  });
  await click('标签与诊断'); expect(host.querySelector('.bot-rf-tags')?.textContent).toContain('AB');
  await verify();
  expect(host.textContent).toContain('Matched excerpt');
  expect(host.textContent).toContain('A #2 → B #1');
  expect([...host.querySelectorAll('.bot-rf-metric output')].map(item => item.textContent)).toEqual(['-0.25', '0.48', '0.1', '0.5', '1', '4']);
  await click('发布补丁'); expect(last()?.command).toBe('Compare');
  await click('确认发布'); expect(requests.at(-2)?.input).toEqual({ command: 'Apply', candidate, generation: 7, confirm: true });
  expect(button('发布补丁').disabled).toBe(true);
  await click('撤销当前补丁'); await click('确认撤销');
  expect(requests.at(-2)?.input).toEqual({ command: 'Revoke', candidate, generation: 8, confirm: true });
});

it('blocks stale, incomplete, edited and expired comparisons, including a pending confirmation', async () => {
  vi.useFakeTimers();
  let report = { ...compare, checked: ['Probe'] };
  await mount(({ input }) => input.command === 'Compare' ? success(report) : undefined);
  await verify(); expect(button('发布补丁').disabled).toBe(true);
  report = { ...compare, checked: ['Probe', 'Search'], generation: 6 };
  await click('运行 A/B 验证'); expect(button('发布补丁').disabled).toBe(true);
  report = { ...report, generation: 7 };
  await verify(); expect(button('发布补丁').disabled).toBe(false);
  await fill('验证问题', 'New query'); expect(button('发布补丁').disabled).toBe(true);
  await click('运行 A/B 验证'); await click('发布补丁');
  await act(async () => { await vi.advanceTimersByTimeAsync(60001); });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(button('发布补丁').disabled).toBe(true);
  expect(button('运行 A/B 验证').disabled).toBe(true);
  expect(requests.some(request => request.input.command === 'Apply')).toBe(false);
});

it('lets the user explicitly split mixed arrows and multiple origins without rewriting a literal tag on save', async () => {
  await mount();
  await click('关系编辑');
  const input = 'Title: 地点\nLink: 起点甲∪起点乙→集合点↔东门 [1.25]';
  await fill('关系声明', input);
  expect(field('关系声明').value).toBe(input);
  await click('拆分为多条关系');
  expect(field('关系声明').value).toBe('Title: 地点\nLink: 起点甲 → 集合点 [1.25]\nLink: 起点乙 → 集合点 [1.25]\nLink: 集合点 ↔ 东门 [1.25]');
  expect(last()).toEqual({ command: 'Status' });
});

it('keeps AI proposals as uncommitted drafts and preserves edited content on a conflict', async () => {
  await mount(({ input }) => input.command === 'Edit' ? { ok: false, error: 'RF_FILE_CONFLICT' } : undefined, 'en');
  const details = host.querySelector<HTMLDetailsElement>('.bot-rf-suggestion')!;
  await act(() => { details.open = true; });
  await click('Use as draft'); expect(field('Link declarations').value).toBe(text);
  await click('A/B validation'); expect(field('Test question').value).toBe('Which route?');
  expect(button('Refresh candidate').disabled).toBe(true); expect(requests).toHaveLength(1);
  await click(file.path); await click('Discard edits'); await fill('Link declarations', text + '\n# edited'); await click('Save link file');
  expect(host.textContent).toContain('RF_FILE_CONFLICT');
  expect(field('Link declarations').value).toContain('# edited');
  await click('Dismiss'); await click('Confirm dismissal');
  expect(requests.at(-2)?.input).toEqual({ command: 'Dismiss', id: updated });
});

it('selects a measured passage, previews one edge and opens a draft without modifying live links', async () => {
  const geometry: RiverFixReport['geometry'] = {
    pairs: 2, algorithm: 'memo-lab-v1', mixingCap: 0.5, confidence: 0.8,
    rows: [
      { chunkId: 20, id: hash, checksum: hash, date: at, excerpt: 'No edges', tracks: [null, null, { rank: 4, score: 0.25 }, null], edges: [] },
      { chunkId: 21, id: updated, checksum: updated, date: at, excerpt: 'With axes',
        tracks: [{ rank: 2, score: 0.3 }, null, { rank: 1, score: 0.8 }, { rank: 1, score: 0.83 }],
        genusGate: 0.25, differentia: 0.5, edges: [
          { from: 'A', to: 'B', distance: 0.2, existing: 0 },
          { from: 'B', to: 'A', distance: 0.3, axes: [{ raw: 0.5, live: 0.52, endpoint: 0.72 }] },
        ] },
    ],
  };
  await mount(({ input }) => input.command === 'Geometry' ? success({ command: 'Geometry', geometry }) : undefined);
  await click('标签与诊断'); await fill('诊断问题', 'Which route?'); await click('分析排名');
  expect(last()).toEqual({ command: 'Geometry', query: 'Which route?' });
  await fill('筛选源标签', 'B'); await fill('筛选目标标签', 'A'); await click('分析排名');
  expect(last()).toEqual({ command: 'Geometry', query: 'Which route?', fromTag: 'B', toTag: 'A' });
  const [empty, measured] = host.querySelectorAll<HTMLButtonElement>('button.bot-geo-row');
  expect(measured?.getAttribute('aria-pressed')).toBe('true');
  await act(() => empty!.click());
  expect(host.textContent).toContain('缺少可测量');
  await act(() => measured!.click());
  expect(host.textContent).toContain('已发布同向关系');
  expect(host.querySelector('.bot-geo-preview button')).toBeNull();
  const edge = host.querySelector<HTMLSelectElement>('.bot-geo-preview select')!;
  await act(() => { edge.value = '1'; edge.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('Δ 查询混合项 0.1500');
  await fill('单向残差传递权重', '0.5');
  expect(host.textContent).toContain('试算属门 0.5000');
  expect(host.textContent).toContain('Δ 查询混合项 0.0500');
  await click('用这条关系起草');
  expect(field('关系声明').value).toBe('Title: Which route?\nLink: B → A [0.50]');
  await fill('文件名', 'test'); expect(button('保存关系文件').disabled).toBe(false);
  await click('A/B 验证'); expect(field('验证问题').value).toBe('Which route?');
  expect(button('发布补丁').disabled).toBe(true);
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Geometry', 'Geometry']);
});

it('distinguishes process training state from current asset compatibility and exposes measured changes on demand', async () => {
  await mount(({ input, conversationId }) => input.command === 'Status' ? success({
    ...status, diff: { added: 6, removed: 3, changed: 2, vectors: 8 },
    training: conversationId === 'thread-a' ? { status: 'idle', compatible: true, nodes: 125, edges: 455, graph: '123abc' } :
      { status: 'failed', compatible: false, attempts: 3, failedPhase: 'warped-chunks', finishedAt: at },
  }) : undefined);
  await click('标签与诊断');
  const details = host.querySelector<HTMLDetailsElement>('.bot-rf-training')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')?.textContent).toContain('本进程当前无训练 · V9/V10 匹配');
  expect(host.querySelector('.bot-rf-tags')?.closest('details')?.open).toBe(false);
  await act(() => details.querySelector('summary')!.click());
  expect(details.open).toBe(true);
  expect(details.textContent).toContain('图节点125');
  expect(details.textContent).toContain('图边455');
  expect(details.textContent).toContain('图签名123abc');
  expect(details.textContent).toContain('新增 6 条关系，移除 3 条，变更 2 条，向量差异 8 个');
  await render('thread-b', 'en'); await click('Tags & diagnostics');
  expect(host.textContent).toContain('Training failed · V9/V10 incompatible');
  expect(host.textContent).toContain('Transforming passage vectors');
  expect(host.textContent).not.toContain('123abc');
  expect(requests.map(r => r.input.command)).toEqual(['Status', 'Status']);
});

async function openLocal() {
  await click('标签与诊断');
  const details = host.querySelector<HTMLDetailsElement>('.bot-rf-local')!;
  expect(details.open).toBe(false);
  await act(() => details.querySelector('summary')!.click());
}

it('requires an unexpired preview and explicit confirmation before repairing tags, then invalidates the A/B result', async () => {
  vi.useFakeTimers();
  const summary = { scanned: 13, total: 18, affected: 4, added: 2, removed: 3, positions: 4, vectorsAdded: 5, vectorsRemoved: 6, orphans: 7, missing: 1, ignored: 4 };
  let permit = false;
  await mount(({ input }) => input.command === 'Scan' ? success({ command: 'Scan',
    scan: permit ? { ...summary, token: hash, expires: Date.now() + 2000 } : summary }) : undefined);
  await verify();
  await openLocal();
  expect(button('按预览修复').disabled).toBe(true);
  await click('检查标签');
  expect(host.textContent).toContain('已检查文件13 / 18');
  expect(host.textContent).toContain('移除向量6');
  expect(host.textContent).toContain('缺失文件1');
  expect(button('按预览修复').disabled).toBe(true);
  permit = true;
  await click('检查标签'); await click('按预览修复');
  expect(last()?.command).toBe('Scan');
  await act(async () => { await vi.advanceTimersByTimeAsync(2001); });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.textContent).toContain('修复预览已过期');
  expect(button('按预览修复').disabled).toBe(true);
  await click('检查标签'); await click('按预览修复'); await click('确认修复');
  expect(requests.at(-2)?.input).toEqual({ command: 'Repair', token: hash, confirm: true });
  expect(last()?.command).toBe('Status');
  expect(button('按预览修复').disabled).toBe(true);
  await click('A/B 验证');
  expect(button('发布补丁').disabled).toBe(true);
  expect(host.textContent).not.toContain('Matched excerpt');
});

it('allows training only for the current generation without an active patch and distinguishes compatible empty graphs', async () => {
  let current: RiverFixReport = { ...status, activeCandidate: candidate };
  await mount(({ input }) => {
    if (input.command === 'Status') return success(current);
    if (input.command === 'Train') {
      current = { ...current, training: { status: 'queued' } };
      return success({ command: 'Train', queued: true });
    }
  });
  await openLocal();
  expect(button('启动本地训练').disabled).toBe(true);
  current = { ...status, generation: undefined };
  await click('重新读取状态');
  expect(button('启动本地训练').disabled).toBe(true);
  current = { ...status, generation: 0, training: { status: 'idle', compatible: true, nodes: 0, edges: 0 } };
  await click('重新读取状态');
  expect(host.querySelector('.bot-rf-training summary')?.textContent).toContain('V9/V10 匹配 · 空图，0 个节点');
  await click('启动本地训练'); await click('取消');
  expect(last()?.command).toBe('Status');
  await click('启动本地训练'); await click('确认训练');
  expect(requests.at(-2)?.input).toEqual({ command: 'Train', generation: 0, confirm: true });
  expect(last()?.command).toBe('Status');
  expect(host.textContent).toContain('训练任务已入队');
  expect(button('启动本地训练').disabled).toBe(true);
  expect(requests.some(r => r.input.command === 'Apply')).toBe(false);
});

it('keeps a sparse graph and the last failing phase visible after restart despite an idle local queue', async () => {
  await mount(({ input }) => input.command === 'Status' ? success({
    ...status, generation: 0, files: [],
    index: { saved: 3, indexed: 3, chunks: 4, vectorChunks: 4, vectorReady: true, waitingForTags: true },
    training: { status: 'idle', compatible: true, nodes: 0, graphReady: false, edges: 0, graph: 'a12345678900',
      lastFailure: { failedPhase: 'warped-tags', finishedAt: at, reason: 'insufficient-joint-coverage', recovered: false } },
  }) : undefined);
  expect(host.textContent).toContain('原文已保存 3 篇');
  expect(host.textContent).toContain('已索引 4 个片段');
  expect(host.textContent).toContain('向量可用 4/4');
  expect(host.textContent).toContain('关系图未就绪');
  expect(host.textContent).toContain('上次训练失败 · 标签向量变换');
  expect(host.textContent).toContain('无需反复训练');
  await openLocal();
  expect(button('启动本地训练').disabled).toBe(true);
  expect(requests.map(r => r.input.command)).toEqual(['Status']);
});

it('shows the retained release on a changed graph, compares both questions and still requires a new explicit publication', async () => {
  const original = '游戏音效设计', control = '阳台的薄荷怎么养？';
  let current: RiverFixReport = { ...status, generation: 7, state: 'pending', activeCandidate: updated, baseMismatch: true,
    training: { status: 'idle', compatible: true, graphReady: true, graph: 'aaaabbbbcccc', nodes: 16, edges: 74 },
    release: { loaded: false, graph: 'ddddaaaabbbb', validatedAt: at, query: original } };
  await mount(({ input }) => {
    if (input.command === 'Status') return success(current);
    if (input.command === 'Compare') return success({ ...compare,
      control: { total: 1, hits: [{ ...compare.hits![0]!, text: 'Control excerpt', rank: 2 }] } });
    if (input.command === 'Apply') {
      current = { ...current, generation: 8, baseMismatch: false, activeCandidate: candidate, state: 'consistent',
        release: { graph: 'aaaabbbbcccc', loaded: true, query: original, validatedAt: at } };
      return success({ command: 'Apply', generation: 8 });
    }
  });
  expect(host.textContent).toContain('已发布，当前图未加载');
  expect(host.textContent).toContain('发布时的图 ddddaaaabbbb');
  expect(host.textContent).toContain('当前图 aaaabbbbcccc');
  expect(host.textContent).toContain('上次验证通过');
  expect(host.textContent).not.toContain('校准已发布');
  await click('在新图上重新验证');
  expect(field('上次验证原题').value).toBe(original);
  expect(field('上次验证原题').readOnly).toBe(true);
  await click('刷新候选');
  expect(button('运行 A/B 验证').disabled).toBe(true);
  await fill('无关对照问题', original);
  expect(button('运行 A/B 验证').disabled).toBe(true);
  await fill('无关对照问题', control);
  await click('运行 A/B 验证');
  expect(last()).toEqual({ command: 'Compare', candidate, query: original, controlQuery: control });
  expect(host.textContent).toContain('Control excerpt');
  await fill('无关对照问题', control + '请举例');
  expect(button('发布补丁').disabled).toBe(true);
  await click('运行 A/B 验证'); await click('发布补丁');
  expect(host.textContent).toContain('验证原题将保存在本机');
  await click('取消');
  expect(requests.some(item => item.input.command === 'Apply')).toBe(false);
  await click('发布补丁'); await click('确认发布');
  expect(requests.at(-2)?.input).toEqual({ command: 'Apply', candidate, generation: 7, confirm: true });
  expect(host.textContent).toContain('校准已发布');
  expect(host.textContent).not.toContain('已发布，当前图未加载');
});

it('drops the pending confirmation during a threshold rebuild and accepts hand entry for older releases without a test question', async () => {
  vi.useFakeTimers();
  let current: RiverFixReport = { ...status, activeCandidate: updated, training: { status: 'idle', scheduled: true, graph: 'aaaabbbbcccc' } };
  await mount(({ input }) => input.command === 'Status' ? success(current) : undefined);
  await verify(); await click('发布补丁');
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
  current = { ...current, baseMismatch: true, training: { status: 'completed', graph: 'ddddaaaabbbb', graphReady: true },
    release: { loaded: false, graph: 'aaaabbbbcccc' } };
  await act(async () => { await vi.advanceTimersByTimeAsync(3600); });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.textContent).toContain('没有保存可用的原题');
  expect(field('上次验证原题').readOnly).toBe(false);
  expect(button('发布补丁').disabled).toBe(true);
  expect(requests.some(item => item.input.command === 'Apply')).toBe(false);
});
