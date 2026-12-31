// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotWorkspace } from '../../src/renderer/companion-bot/BotWorkspace';
import { companionSources, sameCompanion } from '../../src/renderer/companion-bot/BotCompanionSource';
import type { DshLauncherState, WorldlineBoxDshLauncherApi } from '../../src/shared/dsh-launcher';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { BotEvent, BotMessage, BotPersonaTemplate, BotRequest, BotResponse, BotSnapshot, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { WorldlineBoxBrowserApi } from '../../src/shared/browser';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const at = '2026-11-02T10:00:00Z';
let root: Root | undefined, host: HTMLDivElement;
const listeners = new Set<(event: BotEvent) => void>();
let snapshots: Record<string, BotSnapshot>, requests: BotRequest[], override: ((request: BotRequest) => Promise<BotResponse> | undefined) | undefined;
let personas: Map<string, BotPersonaTemplate>;
const message = (id: string, conversationId: string, sequence: number, content: string, status: BotMessage['status'] = 'sent'): BotMessage => ({
  id, eventId: `event-${id}`, conversationId, sequence, content, status, senderId: 'alice', senderName: 'Alice', createdAt: at,
});
const snapshot = (messages: BotMessage[], hasMore = false): BotSnapshot => ({
  companions: [{ id: 'alice', name: 'Alice', persona: '温柔认真', createdAt: at }, { id: 'bob', name: 'Bob', persona: '直接简明', createdAt: at }],
  conversations: [{ id: 'a', title: '私聊甲', kind: 'direct', memberIds: ['user', 'alice'], createdAt: at }, { id: 'b', title: '私聊乙', kind: 'direct', memberIds: ['user', 'bob'], createdAt: at }],
  messages, tasks: [], hasMore, runtime: { engine: 'dsh-native', memory: 'vcp-memory', embedding: 'bundled', activeLanes: 1, ready: true, dataRoot: 'test' },
});
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  snapshots = { a: snapshot([message('reply-a', 'a', 1, '甲的原文', 'running')]), b: snapshot([message('reply-b', 'b', 2, '乙的原文')]) };
  personas = new Map(snapshots.a!.companions.map(companion => [companion.id, { id: 'default', name: '默认人格', prompt: companion.persona, builtin: false, isDefault: true, modified: false, charCount: companion.persona.length, updatedAt: at }]));
  requests = []; override = undefined; listeners.clear();
});
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); root = undefined; vi.useRealTimers(); });
function boundLauncherState(): DshLauncherState {
  const runtime = { id: 'runtime-a', version: '0.2.2-rc.1', nodeVersion: '24', platform: 'win32-x64' as const, adapter: 'node-cli-web-v1' as const, source: '', sourceSha256: '0'.repeat(64), contentSha256: '0'.repeat(64), installedAt: '', fileCount: 1, byteLength: 1 };
  return { supported: true, rootPath: 'fixture', runtimes: [runtime], instances: [{ id: 'shared-instance', name: '共享 DSH', runtimeId: runtime.id, profile: 'web', status: 'stopped', isDefault: true, homePath: '', agentsPath: '', workspacePath: '', browserPartition: 'shared', createdAt: at, updatedAt: at }], snapshots: [], packs: [], operations: [] };
}
async function mount(launcherApi: WorldlineBoxDshLauncherApi = { request: async () => ({ ok: true, state: boundLauncherState() }), onChanged: () => () => undefined }, browserApi?: WorldlineBoxBrowserApi, inbox?: WorldlineBoxBotApi['inbox']) {
  const api: WorldlineBoxBotApi = {
    inbox,
    async request(request) {
      requests.push(request); const result = override?.(request); if (result) return result;
      if (request.type === 'state') return { ok: true, snapshot: snapshots[request.conversationId ?? 'a'] };
      if (request.type === 'conversation.open') return { ok: true, conversationId: request.companionId === 'alice' ? 'a' : 'b' };
      if (request.type === 'companion.personas.list' || request.type === 'companion.personas.get' || request.type === 'companion.personas.save') {
        let persona = personas.get(request.companionId)!;
        if (request.type === 'companion.personas.save') {
          persona = { ...persona, name: request.name, prompt: request.prompt, charCount: request.prompt.length, modified: true }; personas.set(request.companionId, persona);
          for (const state of Object.values(snapshots)) state.companions = state.companions.map(companion => companion.id === request.companionId ? { ...companion, persona: request.prompt } : companion);
        }
        const summary = { id: persona.id, name: persona.name, builtin: persona.builtin, isDefault: persona.isDefault, modified: persona.modified, charCount: persona.charCount, updatedAt: persona.updatedAt };
        return { ok: true, personas: { items: [summary], activeId: 'default', limit: 64 }, ...(request.type !== 'companion.personas.list' ? { persona } : {}) };
      }
      return { ok: true };
    },
    onEvent(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<LocaleProvider initialPreference="zh-CN"><BotWorkspace api={api} launcherApi={launcherApi} browserApi={browserApi} onOpenSettings={() => undefined} /></LocaleProvider>));
}
it('retries the visible read receipt on native window focus even when the DOM kept focus', async () => {
  let focus!: (focused: boolean) => void;
  const unsubscribe = vi.fn();
  vi.stubGlobal('worldlinebox', { shell: { onWindowFocusChanged(listener: typeof focus) { focus = listener; return unsubscribe; } } });
  const inbox = vi.fn(async () => ({}));
  snapshots.a!.desktopRead = { conversationId: 'a', through: 9 };
  try {
    await mount(undefined, undefined, inbox);
    inbox.mockClear();
    focus(false);
    expect(inbox).not.toHaveBeenCalled();
    focus(true);
    expect(inbox).toHaveBeenCalledWith('a', 9);
  } finally { vi.unstubAllGlobals(); }
});

const composer = () => host.querySelector<HTMLTextAreaElement>('.bot-composer textarea')!;
it('resolves a companion by source and original name, independently of abbreviated device labels', () => {
  const local = snapshots.a!.companions[0]!;
  const linked = (peer: string, device: string, label = local.name) => ({
    ...local, id: peer + label, name: label + ' · ' + device,
    linked: { peer, device, label, agent: local.id, phone: false, online: true, paused: false, available: true },
  });
  const one = linked('one', 'LAPTOP-1234E703'), two = linked('two', 'DESKTOP-5678E703');
  expect(sameCompanion(local, one)).toBe(false);
  expect(sameCompanion(one, two)).toBe(false);
  expect(sameCompanion(one, linked('one', '改名后的电脑'))).toBe(true);
  expect(sameCompanion(one, linked('one', one.linked.device, 'Bob'))).toBe(false);
  const { devices } = companionSources([local, one, two], true);
  expect(devices.get('one')).not.toBe(devices.get('two'));
  expect(companionSources([two, one], true).devices).toEqual(devices);
});

it('keeps names intact and resolves the device separately for chats, authors and previews', async () => {
  const name = 'Alice · 茶', device = 'LAPTOP-BHKIE703';
  const remote = {
    ...snapshots.a!.companions[0]!, id: 'linked-alice', name: name + ' · ' + device,
    linked: { peer: 'pc-1', agent: 'alice', device, label: name, phone: false, online: true, paused: false, available: true },
  };
  const reply = { ...message('reply-b', 'b', 2, '来自另一台电脑'), senderId: remote.id, senderName: name + ' · 旧设备' };
  snapshots.b!.messages = [reply, { ...message('user-b', 'b', 3, '收到'), senderId: 'user', senderName: name }];
  for (const state of Object.values(snapshots)) {
    state.companions = [{ ...state.companions[0]!, name }, remote];
    state.conversations = [
      { ...state.conversations[0]!, title: name },
      { ...state.conversations[1]!, title: remote.name, memberIds: ['user', remote.id] },
      { id: 'peer', title: name + ' × ' + remote.name, memberIds: ['alice', remote.id], kind: 'peer', createdAt: at },
    ];
    state.conversationActivity = {
      b: { messageId: reply.id, senderId: remote.id, senderName: reply.senderName, sequence: 2, preview: reply.content, updatedAt: at },
      peer: { messageId: 'peer-msg', senderId: remote.id, senderName: reply.senderName, sequence: 1, preview: '你好', updatedAt: at },
    };
  }
  await mount();
  const tags = (selector: string) => [...host.querySelectorAll(selector + ' .bot-companion-source')].map(el => el.getAttribute('title'));
  const remoteSource = '来源：' + device;
  expect(tags('.bot-conversation-title .bot-person-label')).toEqual([remoteSource, '来源：本机']);
  const pair = host.querySelector<HTMLElement>('.bot-conversation-title .bot-peer-summary')!;
  expect(pair.querySelector('strong')?.textContent).toBe(name);
  expect(pair.querySelectorAll('.bot-companion-source')).toHaveLength(1);
  expect([...pair.querySelectorAll('.bot-peer-source bdi')].map(el => el.textContent)).toEqual(['本机','E703']);
  expect(pair.title).toBe(`${name} (本机) × ${name} (${device})`);
  expect(pair.getAttribute('aria-label')).toBe(pair.title);
  expect(pair.closest('.bot-conversation')?.querySelector('.bot-conversation-preview')?.textContent).toBe('你好');
  expect(tags('.bot-conversation-preview')).toEqual([]);
  expect(host.querySelector('.bot-conversation-preview')?.textContent).toBe(reply.content);
  expect(host.querySelector('.bot-chat-title h2')?.textContent).toBe(name);
  expect(tags('.bot-chat-title')).toEqual([remoteSource]);
  expect(host.querySelector('.bot-message-author .bot-author-name')?.textContent).toBe(name);
  expect(tags('.bot-message-author')).toEqual([remoteSource]);
  expect(tags('.from-user')).toEqual([]);
  expect(host.textContent).not.toContain('旧设备');
  expect(host.textContent).not.toContain(remote.name);
  await input(host.querySelector<HTMLInputElement>('.bot-contact-search input')!, 'bhkie');
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(2);
  await input(host.querySelector<HTMLInputElement>('.bot-contact-search input')!, '本机');
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(2);
});

it('uses one title per cross-device chat and keeps long group sender names separate from the preview', async () => {
  const state = snapshots.a!;
  const label = '月见八千代 · 月读管理员', device = 'LAPTOP-BHKIE703';
  const remote = {
    ...state.companions[0]!, id:'linked-yachiyo', name:label + ' · ' + device,
    linked:{peer:'pc-1', agent:'yachiyo', device, label, phone:false, online:true, paused:false, available:true},
  };
  state.companions.push(remote);
  state.conversations.push(
    { id:'pair', kind:'peer', title:'跨设备群聊 · Alice × ' + remote.name, memberIds:['alice',remote.id], createdAt:at },
    { id:'studio', kind:'group', title:'周末创作小组', memberIds:['user','alice','bob',remote.id], createdAt:at },
  );
  state.conversationActivity = {studio:{messageId:'note',sequence:1,senderId:remote.id,senderName:remote.name,preview:'今晚见！',updatedAt:at}};
  snapshots.studio = state;
  await mount();
  const pair = host.querySelector<HTMLElement>('.bot-conversation-title .bot-peer-summary')!;
  expect(pair.querySelector('strong')?.textContent).toBe('Alice');
  expect(pair.querySelector('.bot-peer-more')?.textContent).toBe('+1');
  expect(pair.title).toBe(`跨设备群聊 · Alice (本机) × ${label} (${device})`);
  const group = [...host.querySelectorAll('.bot-conversation')].find(row => row.querySelector('strong')?.textContent === '周末创作小组')!;
  expect(group.querySelector('.bot-conversation-title')?.textContent).not.toContain(label);
  expect(group.querySelector('.bot-conversation-preview bdi')?.getAttribute('title')).toBe(`${label} (${device})`);
  expect(group.querySelector('.bot-conversation-preview span')?.textContent).toBe('今晚见！');
  expect(group.querySelector('.bot-companion-source')).toBeNull();
});

it('offers only the floating avatar shortcut, keeps drafts collapsed on reopen and closes without a meeting', async () => {
  let closed!: (name: string) => void;
  vi.stubGlobal('worldlinebox', { companionCallPet: {
    supported: true, command: vi.fn(), onReady: () => () => undefined, onAnchorChanged: () => () => undefined,
    onClosed(listener: typeof closed) { closed = listener; return () => undefined; },
  } });
  const child = document.createElement('iframe');
  document.body.append(child);
  const open = vi.spyOn(window, 'open').mockReturnValue(child.contentWindow);
  override = input => input.type === 'desktop.open' ? Promise.resolve({ ok: true, conversationId: 'a', snapshot: snapshots.a }) : undefined;
  const command = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  try {
    await mount();
    expect(host.querySelector('.bot-companion-source')).toBeNull();
    await input(composer(), '原来的草稿');
    const desktopButtons = () => [...host.querySelectorAll('.bot-chat-header .bot-desktop-toggle')].map(button => button.textContent);
    expect(desktopButtons()).toEqual(['悬浮球']);
    expect(command('打开悬浮球').querySelector('svg')).toBeTruthy();
    expect(command('打开桌宠')).toBeNull();
    expect(command('打开陪伴设置')).toBeNull();
    await act(() => command('打开悬浮球').click());
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requests.filter(item => item.type === 'desktop.open')).toMatchObject([{ conversationId: 'a', mode:'compact' }]);
    expect(desktopButtons()).toEqual(['关闭桌面伙伴']);
    expect(command('打开陪伴设置')).toBeNull();
    expect(requests.some(item => item.type === 'call.open' || item.type === 'call.reserve')).toBe(false);
    expect(requests.filter(item => item.type === 'desktop.reserve')).toMatchObject([{ conversationId: 'a' }]);
    expect(document.querySelector('.bot-call-window')).toBeNull();
    const anchor = () => child.contentDocument!.querySelector<HTMLButtonElement>('.bot-call-compact-anchor')!;
    const desktopInput = () => child.contentDocument!.querySelector<HTMLTextAreaElement>('.bot-call-input-group textarea')!;
    expect(anchor().getAttribute('aria-expanded')).toBe('false');
    expect(child.contentDocument?.querySelector('.bot-call-duration,.bot-call-live2d')).toBeNull();
    await act(() => anchor().click());
    const expandInput = () => child.contentDocument!.querySelector<HTMLButtonElement>('.bot-pet-chat')!.click();
    expect(child.contentDocument?.querySelector('.bot-call-input-group:not([hidden])')).toBeNull();
    await act(expandInput);
    await input(desktopInput(), '悬浮球的独立草稿');
    expect(desktopInput().value).toBe('悬浮球的独立草稿');
    await act(() => command('关闭Alice的桌面陪伴').click());
    expect(desktopButtons()).toEqual(['悬浮球']);
    await act(() => command('打开悬浮球').click());
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(anchor().getAttribute('aria-expanded')).toBe('false');
    expect(child.contentDocument?.querySelector('.bot-call-input-group:not([hidden])')).toBeNull();
    await act(() => anchor().click());
    await act(expandInput);
    expect(desktopInput().value).toBe('悬浮球的独立草稿');
    expect(requests.filter(item => item.type === 'desktop.open')).toMatchObject([{mode:'compact'}, {mode:'compact'}]);
    expect(composer().value).toBe('原来的草稿');
    await select('私聊乙');
    expect(requests.filter(item => item.type === 'desktop.release')).toHaveLength(1);
    await act(() => closed(open.mock.calls[1]![1]!));
    expect(requests.filter(item => item.type === 'desktop.release')).toMatchObject([
      { conversationId: 'a', endPresence: true }, { conversationId: 'a', endPresence: true },
    ]);
    expect(document.querySelector('.bot-call-window')).toBeNull();
    expect(command('打开悬浮球').disabled).toBe(false);
    open.mockReturnValueOnce(null);
    await act(() => command('打开悬浮球').click());
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requests.filter(item => item.type === 'desktop.release')).toHaveLength(3);
    expect(requests.some(item => item.type === 'call.release')).toBe(false);
    expect(host.querySelector('.bot-error')?.textContent).toContain('暂时无法打开');
    expect(command('打开悬浮球').disabled).toBe(false);
  } finally {
    await act(() => root?.unmount()); root = undefined;
    open.mockRestore(); child.remove(); vi.unstubAllGlobals();
  }
});

it('puts a conversation starter in the current draft without sending it or replacing an existing draft', async () => {
  snapshots.a = snapshot([]);
  snapshots.b = snapshot([]);
  await mount();
  await click('找点灵感');
  const starter = composer().value;
  expect(starter).toContain('主题');
  expect(document.activeElement).toBe(composer());
  expect(host.querySelector('.bot-starters')).toBeNull();
  await select('私聊乙');
  expect(composer().value).toBe('');
  await input(composer(), '自己的草稿');
  expect(host.querySelector('.bot-starters')).toBeNull();
  await select('私聊甲');
  expect(composer().value).toBe(starter);
  expect(sends()).toHaveLength(0);
});

it('restores both muted and unmuted speech across workspace restarts and companion changes', async () => {
  const mute = () => host.querySelector<HTMLButtonElement>('[aria-label="伙伴语音静音"]')!;
  const restart = async () => {
    await act(() => root?.unmount());
    host.remove();
    await mount();
  };
  await mount();
  expect(mute().getAttribute('aria-pressed')).toBe('false');
  await act(() => mute().click());
  await select('私聊乙');
  expect(mute().getAttribute('aria-pressed')).toBe('true');
  await restart();
  expect(mute().getAttribute('aria-pressed')).toBe('true');
  expect(mute().title).toContain('恢复伙伴语音');
  await act(() => mute().click());
  await restart();
  expect(mute().getAttribute('aria-pressed')).toBe('false');
});

it('opens the selected companion’s schedule and settings directly from chat information', async () => {
  const expand = async () => {
    const button = host.querySelector<HTMLButtonElement>('[aria-label="展开聊天信息"]');
    if (button) await act(() => button.click());
  };
  await mount();
  await select('私聊乙');
  await input(composer(), '还没发完的消息');
  await expand();
  override = request => request.type === 'companion.schedule' ? Promise.resolve({
    ok: true, schedule: { enabled: request.command.operation === 'settings' ? request.command.enabled : true, items: [] },
  }) : undefined;
  await click('伙伴日程');
  expect(host.querySelector('.bot-companion-editor')?.getAttribute('aria-label')).toContain('Bob');
  const toggle = host.querySelector<HTMLInputElement>('.bot-schedule-toolbar [role="switch"]')!;
  expect(toggle.checked).toBe(true);
  expect(toggle.parentElement?.textContent).toBe('日程已开启');
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(false);
  expect(toggle.parentElement?.textContent).toBe('日程已关闭');
  await closeEditor();
  await expand();
  await click('伙伴设置');
  expect(host.querySelector('.bot-preferences')).not.toBeNull();
  expect(requests).toContainEqual({ type: 'companion.workspace', companionId: 'bob' });
  await closeEditor();
  expect(composer().value).toBe('还没发完的消息');
});

it('pins multiple chats without switching the open conversation, reorders them on messages and can unpin', async () => {
  for (const state of Object.values(snapshots)) state.conversationActivity = {
    a: { messageId: 'reply-a', sequence: 1, senderName: 'Alice', preview: '旧消息', updatedAt: at },
    b: { messageId: 'reply-b', sequence: 2, senderName: 'Bob', preview: '最新消息', updatedAt: '2026-11-03T10:00:00Z' },
  };
  override = request => {
    if (request.type !== 'conversation.pin') return undefined;
    for (const state of Object.values(snapshots)) state.conversations = state.conversations.map(item => item.id === request.conversationId ? { ...item, pinned: request.pinned } : item);
    return Promise.resolve({ ok: true });
  };
  await mount();
  const chats = () => [...host.querySelectorAll<HTMLButtonElement>('.bot-conversation')];
  const pin = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  expect(pin('置顶聊天 · 私聊甲').querySelector('svg')?.getAttribute('fill')).toBe('none');
  await act(() => pin('置顶聊天 · 私聊甲').click());
  expect(pin('取消置顶聊天 · 私聊甲').querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
  expect(pin('取消置顶聊天 · 私聊甲').title).toBe('已置顶 · 点击取消置顶');
  expect(chats()[0]!.querySelector('strong')?.textContent).toBe('私聊甲');
  expect(host.querySelector('.bot-conversation[aria-current="page"] strong')?.textContent).toBe('私聊乙');
  await act(() => pin('置顶聊天 · 私聊乙').click());
  expect(host.querySelectorAll('.bot-conversation-pin[aria-pressed="true"]')).toHaveLength(2);
  expect(chats()[0]!.querySelector('strong')?.textContent).toBe('私聊乙');
  for (const state of Object.values(snapshots)) state.conversationActivity!.a = { ...state.conversationActivity!.a!, sequence: 3, updatedAt: '2026-11-04T10:00:00Z' };
  await emit({ type: 'changed' }); await act(() => vi.advanceTimersByTimeAsync(100));
  expect(chats()[0]!.querySelector('strong')?.textContent).toBe('私聊甲');
  await act(() => pin('取消置顶聊天 · 私聊甲').click());
  expect(pin('置顶聊天 · 私聊甲').querySelector('svg')?.getAttribute('fill')).toBe('none');
  expect(chats()[0]!.querySelector('strong')?.textContent).toBe('私聊乙');
  expect(requests).toContainEqual({ type: 'conversation.pin', conversationId: 'a', pinned: false });
});

it('keeps pin state unchanged when saving a pin fails', async () => {
  override = request => request.type === 'conversation.pin' ? Promise.resolve({ ok: false, error: '置顶保存失败' }) : undefined;
  await mount();
  await act(() => host.querySelector<HTMLButtonElement>('.bot-conversation-pin')!.click());
  expect(host.querySelectorAll('.bot-conversation-pin[aria-pressed="true"]')).toHaveLength(0);
  expect(host.textContent).toContain('置顶保存失败');
});

it('opens the first chat by recent activity and preserves a later manual selection when activity changes', async () => {
  for (const state of Object.values(snapshots)) state.conversationActivity = {
    a: { messageId: 'reply-a', sequence: 1, senderName: 'Alice', preview: '旧消息', updatedAt: at },
    b: { messageId: 'reply-b', sequence: 2, senderName: 'Bob', preview: '最新消息', updatedAt: at },
  };
  await mount();
  const chats = () => [...host.querySelectorAll<HTMLButtonElement>('.bot-conversation')];
  expect(chats()[0]!.querySelector('strong')?.textContent).toBe('私聊乙');
  expect(chats()[0]!.getAttribute('aria-current')).toBe('page');
  expect(host.querySelector('[data-bot-message="reply-b"]')?.textContent).toContain('乙的原文');
  expect(requests.flatMap(request => request.type === 'state' && request.conversationId ? [request.conversationId] : [])).toEqual(['b']);
  await act(() => chats()[1]!.click());
  expect(chats()[1]!.getAttribute('aria-current')).toBe('page');
  await emit({ type: 'changed' });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(chats()[1]!.getAttribute('aria-current')).toBe('page');
});
it('requires one shared setup before the first chat or call, then unlocks every companion without extra bindings', async () => {
  let state = { ...boundLauncherState(), instances: [] as DshLauncherState['instances'] };
  const launcherRequest = vi.fn<WorldlineBoxDshLauncherApi['request']>(async request => {
    if (request.type === 'companion.environment.create') state = boundLauncherState();
    return { ok: true, state };
  });
  await mount({ request: launcherRequest, onChanged: () => () => undefined });
  expect(composer()).toBeNull(); expect(host.querySelector<HTMLButtonElement>('.bot-call-entry')?.disabled).toBe(true);
  expect(host.querySelector('[data-shared-dsh-setup]')).not.toBeNull();
  expect(launcherRequest.mock.calls.every(([value]) => value.type === 'state')).toBe(true);
  await click('稍后设置'); expect(host.querySelector('[data-shared-dsh-setup]')).toBeNull(); expect(composer()).toBeNull();
  await select('私聊乙'); expect(host.querySelector('[data-shared-dsh-setup]')).toBeNull();
  await click('配置 DSH');
  const runtimeSelect = host.querySelector<HTMLSelectElement>('select[aria-label="选择 DSH 版本"]')!;
  await act(() => { runtimeSelect.value = 'runtime-a'; runtimeSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('创建并共享');
  expect(composer()).not.toBeNull(); expect(host.querySelector('[data-shared-dsh-setup]')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.bot-call-entry')?.disabled).toBe(false);
  await select('私聊甲'); expect(composer()).not.toBeNull(); expect(host.querySelector('[data-shared-dsh-setup]')).toBeNull();
  expect(launcherRequest.mock.calls.filter(([value]) => value.type === 'companion.environment.create')).toHaveLength(1);
  expect(sends()).toHaveLength(0);
});
it('unlocks a group with one installed shared runtime while ignoring missing old private runtimes', async () => {
  snapshots.a!.conversations[0] = { ...snapshots.a!.conversations[0]!, kind: 'group', memberIds: ['user', 'alice', 'bob'] };
  let state = boundLauncherState(); state.instances = [{ ...state.instances[0]!, runtimeId: 'removed-runtime' }];
  const changes = new Set<(value: DshLauncherState) => void>();
  await mount({ request: async () => ({ ok: true, state }), onChanged: listener => { changes.add(listener); return () => changes.delete(listener); } });
  expect(host.textContent).toContain('运行版本不可用'); expect(composer()).toBeNull();
  state = { ...boundLauncherState(), instances: [...boundLauncherState().instances, { ...boundLauncherState().instances[0]!, id: 'bob-old-private', isDefault: false, companionId: 'bob', runtimeId: 'removed-runtime' }] };
  await act(() => changes.forEach(change => change(state)));
  expect(host.querySelector('[data-shared-dsh-setup]')).toBeNull(); expect(composer()).not.toBeNull(); expect(sends()).toHaveLength(0);
  expect(host.textContent).not.toContain('还需绑定');
});
it('shows a disabled companion clearly and re-enables through the shared runtime command before chatting', async () => {
  snapshots.a!.companions[0]!.enabled = false;
  override = request => {
    if (request.type !== 'companion.runtime') return undefined;
    snapshots.a!.companions[0]!.enabled = request.operation === 'start';
    return Promise.resolve({ ok: true, snapshot: snapshots.a });
  };
  await mount();
  expect(host.querySelector('.bot-chat-title-status')?.textContent).toContain('已关闭');
  expect(host.querySelector('.bot-sidebar .bot-contact-status')?.textContent).toBe('已关闭');
  expect(host.querySelector('.bot-composer')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.bot-call-entry')?.disabled).toBe(true);
  await click('启用伙伴');
  expect(requests).toContainEqual({ type: 'companion.runtime', companionId: 'alice', operation: 'start' });
  expect(host.querySelector('.bot-companion-disabled')).toBeNull();
  expect(composer()).not.toBeNull();
});
it('stops a group discussion through a user message without erasing the current composer draft', async () => {
  snapshots.a!.conversations[0] = { ...snapshots.a!.conversations[0]!, kind: 'group', memberIds: ['user', 'alice', 'bob'] };
  await mount(); await input(composer(), '还没发出的草稿'); await click('停止讨论');
  expect(requests).toContainEqual(expect.objectContaining({ type: 'message.send', conversationId: 'a', content: '停止讨论' }));
  expect(composer().value).toBe('还没发出的草稿');
});
const transcript = () => host.querySelector('.bot-transcript')!.textContent!;
async function input(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  await act(() => { Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function select(title: string) {
  if (!host.querySelector('.bot-scroll button.bot-contact strong') || ![...host.querySelectorAll('.bot-scroll button.bot-contact strong')].some(item => item.textContent === title)) {
    await act(() => host.querySelectorAll<HTMLButtonElement>('.bot-sidebar-tabs button')[1]!.click());
  }
  const target = [...host.querySelectorAll<HTMLButtonElement>('.bot-scroll button.bot-contact')].find(button => button.querySelector('strong')?.textContent === title)!;
  await act(async () => target.click());
}
async function click(label: string) {
  const target = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!;
  expect(target, `button ${label}`).toBeDefined(); await act(async () => target.click());
}
async function menuAction(label:string) {
  const target = document.querySelector<HTMLButtonElement>(`button[role="menuitem"][aria-label="${label}"]`);
  expect(target, label).toBeTruthy();
  await act(async () => target!.click());
}
async function add(label:string) {
  await act(() => host.querySelector<HTMLButtonElement>('.bot-sidebar button[aria-label="添加"]')!.click());
  await menuAction(label);
}
const profileCalls = () => requests.filter(request => request.type === 'user.identity');
async function pickProfilePhoto(file: File) {
  const field = host.querySelector<HTMLInputElement>('.bot-profile-photo input[type=file]')!;
  Object.defineProperty(field, 'files', { value: [file], configurable: true });
  const read = FileReader.prototype.readAsDataURL;
  let loaded: Promise<void> | undefined;
  const spy = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (this: FileReader, blob: Blob) {
    loaded = new Promise(resolve => this.addEventListener('loadend', () => resolve()));
    read.call(this, blob);
  });
  try {
    await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })); await loaded; });
  } finally { spy.mockRestore(); }
}
it('only reads the public profile when opened, and leaves an existing portrait untouched on text edits', async () => {
  const photo = 'data:image/webp;base64,AA==';
  override = request => request.type === 'user.identity' ? Promise.resolve({ ok: true, userName: '小宇', userBio: '爱旅行', userAvatar: photo }) : undefined;
  await mount(); await changed(); await select('私聊乙');
  expect(profileCalls()).toHaveLength(0);
  await click('我的资料');
  expect(host.querySelector('.bot-identity-dialog')?.textContent).toContain('当前聊天中的伙伴可以按需查看');
  expect(host.querySelector('.bot-profile-photo img')?.getAttribute('src')).toBe(photo);
  await changed('b');
  await input(host.querySelector<HTMLTextAreaElement>('.bot-identity-dialog textarea')!, '爱散步');
  await click('保存');
  expect(profileCalls()).toEqual([{ type: 'user.identity' }, { type: 'user.identity', name: '小宇', bio: '爱散步' }]);
  expect(host.querySelector('.bot-identity-dialog')).toBeNull();
});
it('validates file type and size locally and only uploads the selected photo on save', async () => {
  vi.useRealTimers();
  override = request => request.type === 'user.identity' ? Promise.resolve({ ok: true, userName: '阿云' }) : undefined;
  await mount(); await click('我的资料');
  await pickProfilePhoto(new File(['hello'], 'fake.png', { type: 'text/plain' }));
  expect(host.querySelector('.bot-identity-dialog [role=alert]')?.textContent).toContain('PNG');
  await pickProfilePhoto(new File([new Uint8Array(2 * 1024 ** 2 + 1)], 'huge.jpeg', { type: 'image/jpeg' }));
  expect(host.querySelector('.bot-identity-dialog [role=alert]')?.textContent).toContain('2 MB');
  expect(host.querySelector('.bot-profile-photo img')).toBeNull();
  await pickProfilePhoto(new File(['png'], 'photo.png', { type: 'image/png' }));
  expect(host.querySelector('.bot-profile-photo img')?.getAttribute('src')).toBe('data:image/png;base64,cG5n');
  expect(profileCalls()).toHaveLength(1);
  await click('保存');
  expect(profileCalls().at(-1)).toEqual({ type: 'user.identity', name: '阿云', bio: '', avatar: 'data:image/png;base64,cG5n' });
});
it('can discard a removal and only clears the saved portrait after confirmation', async () => {
  override = request => request.type === 'user.identity' ? Promise.resolve(request.name
    ? { ok: false, error: '保存失败' } : { ok: true, userName: '阿云', userAvatar: 'data:image/jpeg;base64,AA==' }) : undefined;
  await mount(); await click('我的资料'); await click('移除头像'); await click('取消');
  expect(profileCalls()).toHaveLength(1);
  await click('我的资料'); await click('移除头像');
  expect(host.querySelector('.bot-profile-photo img')).toBeNull();
  await click('保存');
  expect(profileCalls().at(-1)).toMatchObject({ type: 'user.identity', avatar: null });
  expect(host.querySelector('.bot-identity-dialog [role=alert]')?.textContent).toBe('保存失败');
});
async function closeEditor() { await act(() => host.querySelector<HTMLButtonElement>('.bot-editor-close')!.click()); }
async function emit(event: BotEvent) { await act(async () => { listeners.forEach(listener => listener(event)); }); }
async function changed(conversationId = 'a') {
  await emit({ type: 'changed', conversationId });
  await act(async () => { await vi.advanceTimersByTimeAsync(110); });
}
const sends = () => requests.filter((request): request is Extract<BotRequest, { type: 'message.send' }> => request.type === 'message.send');
const rows = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => {
  const number = first + index;
  // Other conversations also use the global sequence; one conversation is not numerically contiguous.
  return message(`m${number}`, 'a', number * 7, `消息 ${number}`);
});
const visibleIds = () => [...host.querySelectorAll<HTMLElement>('[data-bot-message]')].map(element => element.dataset.botMessage);

it('shows partner-initiated groups in the shared chat list and retains participant input', async () => {
  const peer = { id: 'peer', title: 'Alice 和 Bob', kind: 'group' as const, memberIds: ['user', 'bob', 'alice'], createdAt: at, peerConversation: true };
  snapshots.peer = snapshot([{ ...message('alice-peer', 'peer', 1, '一起核对这份清单吧。'), senderId: 'alice', senderName: 'Alice' }, { ...message('bob-peer', 'peer', 2, '好，我来检查遗漏。'), senderId: 'bob', senderName: 'Bob' }]);
  for (const state of Object.values(snapshots)) state.conversations.push(peer);
  await mount();
  expect(host.querySelector('.bot-scroll')?.textContent).toContain(peer.title);
  expect([...host.querySelectorAll('[role="tab"]')].some(button => button.textContent === '伙伴交流')).toBe(false);
  expect(host.querySelector('.bot-peer-avatar')?.children).toHaveLength(2);
  expect([...host.querySelectorAll<HTMLElement>('.bot-scroll .bot-group-portrait')].map(tile => tile.dataset.companionId)).toEqual(['bob', 'alice']);
  await select(peer.title);
  expect(transcript()).toContain('一起核对这份清单吧。'); expect(transcript()).toContain('好，我来检查遗漏。'); expect(transcript()).not.toContain('甲的原文');
  expect(host.querySelector<HTMLTextAreaElement>('.bot-composer textarea')?.disabled).toBe(false);
  expect(host.querySelector('.bot-group-policy')).not.toBeNull();
  expect(host.querySelector('.bot-chat-identity .bot-peer-avatar')?.children).toHaveLength(2);
  expect([...host.querySelectorAll<HTMLElement>('.bot-chat-identity .bot-group-portrait')].map(tile => tile.dataset.companionId)).toEqual(['bob', 'alice']);
  expect(host.querySelector('.bot-group-members-trigger')?.textContent).toContain('3 位成员');
  await act(() => host.querySelector<HTMLButtonElement>('.bot-group-avatar-trigger')!.click());
  expect(document.querySelector('[role="dialog"] .bot-group-members-header h2')?.textContent).toBe('群聊成员');
  await act(() => document.querySelector<HTMLButtonElement>('[aria-label="关闭成员管理"]')!.click());
  expect(document.querySelector('.bot-group-members-backdrop')).toBeNull();
});

it('keeps group admin errors local and refreshes the chat list without rereading a dissolved room', async () => {
  const group = { id: 'group', title: '周末计划', kind: 'group' as const, ownerId: 'user' as const, memberIds: ['user', 'alice', 'bob'], createdAt: at };
  snapshots.group = snapshot([message('group-reply', 'group', 1, '周末见。')]);
  for (const state of Object.values(snapshots)) state.conversations.push(group);
  await mount(); await select(group.title);
  await act(() => host.querySelector<HTMLButtonElement>('.bot-group-members-trigger')!.click());
  await act(() => document.querySelector<HTMLButtonElement>('[aria-label="移除 Bob"]')!.click());
  override = request => request.type === 'conversation.members' ? Promise.resolve({ ok: false, error: '成员保存失败' }) : undefined;
  const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.bot-group-members button')].find(button => button.textContent === text)!;
  await act(() => dialogButton('保存成员').click());
  expect(document.querySelector('.bot-group-members [role="alert"]')?.textContent).toContain('成员保存失败');
  expect(host.querySelector('.bot-error')).toBeNull();
  override = request => {
    if (request.type !== 'conversation.dissolve') return;
    for (const state of Object.values(snapshots)) state.conversations = state.conversations.filter(item => item.id !== group.id);
    return Promise.resolve({ ok: true });
  };
  await act(() => dialogButton('解散群聊').click());
  const priorRequests = requests.length;
  await act(() => document.querySelector<HTMLButtonElement>('.bot-group-dissolve-confirm .is-danger-solid')!.click());
  expect(requests.slice(priorRequests).some(request => request.type === 'conversation.dissolve' && request.conversationId === group.id)).toBe(true);
  expect(requests.slice(priorRequests).some(request => request.type === 'state' && request.conversationId === group.id)).toBe(false);
  expect(host.querySelector('.bot-scroll')?.textContent).not.toContain(group.title);
  expect(document.querySelector('.bot-group-members-backdrop')).toBeNull();
  expect(host.querySelector('.bot-chat-title h2')?.textContent).toBe('私聊甲');
});

it('bounds the chat list to forty rows and searches every conversation beyond the current page', async () => {
  snapshots.a!.conversations.push(...Array.from({ length: 85 }, (_, index) => ({ id: `old-${index}`, title: `历史群聊${index}`, kind: 'group' as const, memberIds: ['user', 'alice'], createdAt: at })));
  await mount();
  expect(host.querySelector('.bot-sidebar .bot-settings')).toBeNull();
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(40);
  expect(host.querySelector('.bot-sidebar-pagination')?.textContent).toContain('1 / 3');
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="下一页聊天"]')!.click());
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(40);
  expect(host.querySelector('.bot-sidebar-pagination')?.textContent).toContain('2 / 3');
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="下一页聊天"]')!.click());
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(7);
  await input(host.querySelector<HTMLInputElement>('.bot-contact-search input')!, '历史群聊84');
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(1);
  expect(host.querySelector('.bot-scroll')?.textContent).toContain('历史群聊84');
  expect(host.querySelector('.bot-sidebar-pagination')).toBeNull();
  await input(host.querySelector<HTMLInputElement>('.bot-contact-search input')!, '');
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(7);
});

it('keeps concurrent conversation streams in their own transcript and retires completed overlays', async () => {
  await mount();
  await emit({ type: 'text', conversationId: 'b', messageId: 'reply-a', text: '另一会话不能覆盖' });
  expect(transcript()).toContain('甲的原文'); expect(transcript()).not.toContain('不能覆盖');
  await emit({ type: 'text', conversationId: 'a', messageId: 'reply-a', text: '当前真实流' }); expect(transcript()).toContain('当前真实流');
  await select('私聊乙'); expect(transcript()).toContain('乙的原文'); expect(transcript()).not.toContain('当前真实流');
  await select('私聊甲'); snapshots.a = snapshot([message('reply-a', 'a', 1, '正式最终正文')]); await changed();
  await emit({ type: 'text', conversationId: 'a', messageId: 'reply-a', text: '迟到流帧' });
  expect(transcript()).toContain('正式最终正文'); expect(transcript()).not.toContain('迟到');
  snapshots.a = snapshot([message('reply-a', 'a', 1, '', 'queued')]); await changed();
  expect(transcript()).toContain('等待处理'); expect(transcript()).not.toContain('当前真实流');
});


it('ignores an old snapshot that resolves after the user has switched conversations', async () => {
  await mount(); const old = deferred<BotResponse>();
  override = request => request.type === 'state' && request.conversationId === 'a' ? old.promise : undefined;
  await changed(); await select('私聊乙'); expect(transcript()).toContain('乙的原文');
  await act(() => old.resolve({ ok: true, snapshot: snapshot([message('old', 'a', 1, '迟到甲快照')]) }));
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊乙'); expect(transcript()).toContain('乙的原文'); expect(transcript()).not.toContain('迟到甲');
});
it('keeps the host-reported reply stage visible alongside streamed text and renders measured terminal timing', async () => {
  snapshots.a = snapshot([{ ...message('phase-a', 'a', 1, '', 'running'), progress: { phase: 'preparing-context', detail: '正在准备这段聊天的上下文' } }]);
  await mount(); expect(transcript()).toContain('准备上下文');
  snapshots.a = snapshot([{ ...message('phase-a', 'a', 1, '', 'running'), progress: { phase: 'waiting-model' } }]); await changed();
  expect(transcript()).toContain('等待模型'); expect(transcript()).not.toContain('准备上下文');
  await emit({ type: 'text', conversationId: 'a', messageId: 'phase-a', text: '真实生成中的正文' });
  expect(transcript()).toContain('真实生成中的正文'); expect(host.querySelector('.bot-message-author time + .bot-reply-progress')?.textContent).toContain('等待模型响应');
  snapshots.a = snapshot([{ ...message('phase-a', 'a', 1, '真实生成中的正文', 'running'), progress: { phase: 'using-tool', toolName: 'memory_history', detail: 'DO NOT DISPLAY {keyword: private}' } }]); await changed();
  expect(host.querySelector('.bot-message-text')?.textContent).toContain('真实生成中的正文');
  expect(host.querySelector('.bot-reply-progress')?.textContent).toContain('查找聊天记录');
  expect(transcript()).not.toContain('DO NOT DISPLAY');
  snapshots.a = snapshot([{ ...message('phase-a', 'a', 1, '真实生成中的正文', 'running'), progress: { phase: 'generating' } }]); await changed();
  expect(host.querySelector('.bot-reply-progress')?.textContent).toContain('正在生成回复');
  snapshots.a = snapshot([{ ...message('phase-a', 'a', 1, '真实最终正文'), timing: { elapsedMs: 4300, prepareMs: 200 } }]); await changed();
  expect(host.querySelector('.bot-message-duration')?.textContent).toContain('用时 4.3 秒');
  expect(transcript()).toContain('真实最终正文'); expect(transcript()).not.toContain('真实生成中的正文');
  expect(host.querySelector('.bot-reply-progress')).toBeNull();
});

it('ticks only the active reply clock without rendering the 400-message transcript and stops after cancellation', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at) + 2000);
  snapshots.a = snapshot([...rows(1, 399), { ...message('active-last', 'a', 4000, '已收到的部分回复', 'running'), progress: { phase: 'compacting-context' } }]);
  await mount();
  const dates = vi.spyOn(Date.prototype, 'toLocaleTimeString');
  try {
    expect(host.querySelector('.bot-reply-progress')?.textContent).toContain('已用 2 秒');
    now.mockReturnValue(Date.parse(at) + 5000); await act(() => vi.advanceTimersByTime(3000));
    expect(host.querySelector('.bot-reply-progress')?.textContent).toContain('已用 5 秒');
    expect(dates.mock.calls.length).toBe(0); expect(visibleIds()).toHaveLength(400);
    expect(host.querySelector('[data-bot-message="active-last"] .bot-message-text')?.textContent).toContain('已收到的部分回复');
    snapshots.a = snapshot([{ ...message('active-last', 'a', 4000, '已收到的部分回复', 'cancelled') }]);
    await click('停止'); expect(requests).toContainEqual({ type: 'reply.cancel', messageId: 'active-last' });
    expect(host.querySelector('.bot-reply-progress')).toBeNull();
    dates.mockClear(); await act(() => vi.advanceTimersByTime(3000)); expect(dates.mock.calls.length).toBe(0);
  } finally { dates.mockRestore(); now.mockRestore(); }
});
it('does not let a slow contact-open request undo the later contact selection', async () => {
  await mount(); const old = deferred<BotResponse>();
  override = request => request.type === 'conversation.open' && request.companionId === 'alice' ? old.promise : undefined;
  await select('Alice'); await select('Bob');
  await act(() => old.resolve({ ok: true, conversationId: 'a' }));
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊乙'); expect(transcript()).toContain('乙的原文');
});
it('automatically steers composer messages into the displayed topic without a queue click', async () => {
  snapshots.a!.chatRuntime = { topic:{ id:'active', conversationId:'a', title:'当前任务', createdAt:at, updatedAt:at },
    running:[{ topicId:'active', messageId:'reply-a', companionId:'alice', companionName:'Alice' }], queued:[], hiddenMessageIds:[] };
  await mount();
  expect(composer().placeholder).toContain('补充');
  await input(composer(), '不需要安装插件'); await click('发送 ↑');
  expect(sends()).toEqual([expect.objectContaining({ content:'不需要安装插件', delivery:'steer', topicId:'active' })]);
  const extra = { ...message('extra','a',2,'不需要安装插件'), senderId:'user', senderName:'我' };
  snapshots.a!.messages.push({ ...extra, guidancePending:true });
  await changed();
  expect(host.querySelector('.bot-input-queue')).toBeNull();
  expect(host.querySelector('.bot-input-kind')?.textContent).toContain('正在追加');
  snapshots.a!.messages[1] = { ...extra, guidance:true };
  await changed();
  expect(host.querySelector('.bot-input-kind')?.textContent).toBe('补充');
  expect(host.querySelector('.bot-input-queue')).toBeNull();
});
it('summarizes all running private topics with just the newest note while keeping an idle topic ready for a new message', async () => {
  const turns = ['任务甲','任务乙','任务丙','任务丁'].map((preview, index) => ({
    conversationId:'a', companionId:'alice', topicId:'topic-'+index, replyId:'reply-'+index,
    sourceId:'source-'+index, sourceSequence:index+1, preview, state:'running' as const,
  }));
  snapshots.a!.chatTurns = turns;
  snapshots.a!.chatRuntime = { apps:['box'], topic:{ id:'idle', conversationId:'a', title:'新话题', createdAt:at, updatedAt:at },
    running:turns.map(turn=>({topicId:turn.topicId,messageId:turn.replyId,companionId:turn.companionId,companionName:'Alice'})),
    queued:[], hiddenMessageIds:[] };
  await mount();
  const expand = host.querySelector<HTMLButtonElement>('[aria-label="展开聊天信息"]');
  if (expand) await act(() => expand.click());
  expect([...host.querySelectorAll('.bot-context-work-turn strong')].map(el=>el.textContent)).toEqual(['任务丁']);
  expect(host.querySelector('.bot-context-work-stats')?.textContent).toContain('共 4 项进行中 4');
  expect(composer().placeholder).not.toContain('补充');
  expect(host.querySelector('.bot-input-queue')).toBeNull();
  await act(() => host.querySelectorAll<HTMLButtonElement>('.bot-context-work-turn')[0]!.click());
  expect(host.querySelectorAll('.bwork-turn-note')).toHaveLength(4);
  expect(host.querySelector('.bwork-notebook-entry.is-focused .bwork-turn-note')?.textContent).toContain('任务丁');
  await act(() => { host.querySelector('dialog.bwork-window')!.dispatchEvent(new Event('cancel', {bubbles:true})); });
  await input(composer(), '任务戊'); await click('发送 ↑');
  expect(sends()[0]).toMatchObject({content:'任务戊', topicId:'idle', delivery:'steer'});
});
it.each(['direct', 'group'] as const)('leaves recall to VCP in the %s chat composer', async kind => {
  if (kind === 'group') snapshots.a!.conversations[0] = { ...snapshots.a!.conversations[0]!, kind, memberIds: ['user', 'alice', 'bob'] };
  snapshots.a!.chatRuntime = { topic: { id: 'current', conversationId: 'a', title: '观鸟', createdAt: at, updatedAt: at },
    running: [], queued: [], hiddenMessageIds: [] };
  await mount();
  const controls = host.querySelector('.bot-topic-controls')!;
  expect(controls.textContent).toContain('压缩');
  expect(controls.textContent).not.toContain('本轮记忆');
  expect(controls.querySelector('.bot-context-meter')).not.toBeNull();
  await input(composer(), '还记得我们约好在哪里集合吗？'); await click('发送 ↑');
  expect(sends()[0]).toMatchObject({ topicId: 'current', delivery: 'steer' });
  expect(sends()[0]).not.toHaveProperty('memoryScope');
});
it('retains failed drafts and reuses the ingress ID when retrying an uncertain send', async () => {
  await mount(); let attempts = 0;
  override = request => request.type === 'message.send' ? Promise.resolve(++attempts === 1 ? { ok: false, error: '连接中断' } : { ok: true }) : undefined;
  await input(composer(), '需要可靠投递'); await click('发送 ↑');
  expect(composer().value).toBe('需要可靠投递'); expect(host.querySelector('[role="alert"]')?.textContent).toContain('连接中断');
  await click('发送 ↑'); expect(composer().value).toBe(''); expect(sends()[1]).toEqual(sends()[0]);
  await input(composer(), '需要可靠投递'); await click('发送 ↑'); expect(sends()[2]?.requestId).not.toBe(sends()[1]?.requestId);
});
it('preserves newer drafts in both conversations when an earlier send completes', async () => {
  await mount(); const sent = deferred<BotResponse>();
  override = request => request.type === 'message.send' ? sent.promise : undefined;
  await input(composer(), '已发送甲'); await click('发送 ↑');
  await input(composer(), '甲的新草稿'); await select('私聊乙'); await input(composer(), '乙的草稿');
  await act(() => sent.resolve({ ok: true }));
  expect(composer().value).toBe('乙的草稿'); expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊乙');
  await select('私聊甲'); expect(composer().value).toBe('甲的新草稿');
});
it('does not send Enter during IME composition or Shift Enter but sends a normal Enter', async () => {
  await mount(); await input(composer(), '中文输入');
  await act(() => { composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); });
  await act(() => { composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })); });
  await act(() => { composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); });
  expect(sends()).toHaveLength(0);
  await act(() => { composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(sends()).toHaveLength(1); expect(sends()[0]?.conversationId).toBe('a');
});
it('shows a failed turn as a centered system event with diagnostics and the original session behind details', async () => {
  snapshots.a = snapshot([{
    ...message('failed', 'a', 1, '  ', 'failed'),
    error:'DSH 正在启动，本次消息未发送。请在电脑启动器确认共享 DSH 已就绪后重新发送。',
    execution:{status:'failed', sessionId:'dsh-session', followup:'continued', steps:[]},
  }]);
  await mount();
  const row = host.querySelector<HTMLElement>('[data-bot-message="failed"]')!;
  expect(row.matches('.bot-system-event[aria-label="系统通知"]')).toBe(true);
  expect(row.querySelector('.bot-message-avatar,.bot-message-author,.bot-message-bubble,.bot-message-actions,.bot-error-notice')).toBeNull();
  expect(row.textContent).toContain('当时 DSH 正在启动，消息未发出');
  expect(row.textContent).toContain('已继续');
  expect(row.textContent).not.toContain('Alice');
  expect(row.textContent).not.toContain('继续执行');
  await act(() => row.querySelector<HTMLButtonElement>('.bot-notice-toggle')!.click());
  expect(row.textContent).toContain('错误详情');
  expect(row.textContent).toContain('查看当前实例日志');
  expect(row.textContent).not.toContain('重新发送');
  expect(row.querySelector('[title="在 DSH 工作台查看会话"]')).not.toBeNull();
  await act(() => row.querySelector<HTMLButtonElement>('.bot-notice-toggle')!.click());
  expect(row.querySelector('.bot-notice-details')).toBeNull();
});

it('continues the original task from a notice and drops cancelled edits without touching the composer', async () => {
  snapshots.a = snapshot([{
    ...message('stopped', 'a', 1, '', 'cancelled'),
    execution:{status:'cancelled', interruption:{state:'ready'}, steps:[]},
  }]);
  await mount();
  await input(composer(), '其他话题的草稿');
  await click('补充要求');
  await input(host.querySelector<HTMLTextAreaElement>('.bot-notice-input textarea')!, '取消这条补充');
  await click('取消补充');
  await click('继续执行');
  expect(requests.filter(r=>r.type==='execution.continue')).toEqual([
    {type:'execution.continue',messageId:'stopped',text:'继续',requestId:expect.any(String)},
  ]);
  expect(composer().value).toBe('其他话题的草稿');
  expect(host.querySelector('.bot-notice-continue')).toBeNull();
});

it('leaves a partial reply in the chat and requires fresh instructions on its separate notice', async () => {
  snapshots.a = snapshot([{
    ...message('partial', 'a', 1, '已经整理了前三项', 'failed'),
    execution:{status:'failed', followup:'new-instruction', steps:[]},
  }]);
  await mount();
  const row=host.querySelector('[data-bot-message="partial"]')!;
  expect(row.querySelector('.bot-message-text')?.textContent).toContain('已经整理了前三项');
  const notice=row.nextElementSibling!;
  expect(notice.getAttribute('data-notice-for')).toBe('partial');
  expect(notice.querySelector('.bot-message-author,.bot-message-bubble')).toBeNull();
  const button=notice.querySelector<HTMLButtonElement>('.bot-notice-continue')!;
  expect(button.disabled).toBe(true);
  await input(notice.querySelector('textarea')!, '继续');
  expect(button.disabled).toBe(true);
  await input(notice.querySelector('textarea')!, '只整理剩下两项');
  await act(async()=>button.click());
  expect(requests).toContainEqual(expect.objectContaining({type:'execution.continue',messageId:'partial',text:'只整理剩下两项'}));
});

it('keeps the checkpoint trace readable without duplicating continuation controls', async () => {
  snapshots.a = snapshot([{
    ...message('limit', 'a', 1, '', 'failed'),
    execution:{status:'failed', continuation:{checkpoint:13}, steps:[]},
  }]);
  await mount();
  const row=host.querySelector('[data-bot-message="limit"]')!;
  await act(() => row.querySelector<HTMLButtonElement>('.bot-notice-toggle')!.click());
  expect(row.querySelector('.bot-execution-status')?.textContent).toBe('等待继续');
  expect(row.querySelector('.bot-execution-continuation,.bot-message-bubble')).toBeNull();
  expect(row.querySelectorAll('.bot-notice-continue')).toHaveLength(1);
});

it('stops exactly the selected reply and shows the durable cancelled outcome', async () => {
  await mount();
  override = request => {
    if (request.type !== 'reply.cancel') return;
    snapshots.a = snapshot([message('reply-a', 'a', 1, '', 'cancelled')]); return Promise.resolve({ ok: true });
  };
  await click('停止'); expect(requests.find(request => request.type === 'reply.cancel')).toEqual({ type: 'reply.cancel', messageId: 'reply-a' });
  expect(transcript()).toContain('已停止'); expect(host.querySelector('.bot-stop')).toBeNull();
});
it('keeps loaded earlier pages through refreshes and deduplicates overlap without replacing newer messages', async () => {
  snapshots.a = snapshot([message('m3', 'a', 3, '第三条'), message('m4', 'a', 4, '第四条')], true);
  await mount();
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot([
    message('m1', 'a', 1, '第一条'), message('m2', 'a', 2, '第二条'), message('m3', 'a', 3, '过期第三条'),
  ], false) }) : undefined;
  await click('查看更早消息');
  expect(host.querySelectorAll('.bot-message')).toHaveLength(4); expect(transcript()).not.toContain('过期');
  expect(requests.find(request => request.type === 'state' && request.before)).toEqual({ type: 'state', surface: 'chat', conversationId: 'a', before: 3 });
  snapshots.a = snapshot([message('m3', 'a', 3, '第三条'), message('m4', 'a', 4, '最新第四条')], true); await changed();
  expect(host.querySelectorAll('.bot-message')).toHaveLength(4); expect(transcript()).toContain('第一条'); expect(transcript()).toContain('最新第四条');
  expect(host.querySelector('.bot-earlier')).toBeNull();
});
it('bounds a long live conversation while preserving access to evicted messages and the latest reply', async () => {
  snapshots.a = snapshot(rows(1, 80)); await mount();
  for (const end of [128, 192, 256, 320, 384, 448, 512, 560]) {
    const page = rows(end - 79, end); page.at(-1)!.status = 'running'; snapshots.a = snapshot(page, true);
    await changed(); await emit({ type: 'text', conversationId: 'a', messageId: `m${end}`, text: `实时回复 ${end}` });
    expect(visibleIds().length).toBeLessThanOrEqual(400); expect(transcript()).toContain(`实时回复 ${end}`);
  }
  expect(visibleIds()).toHaveLength(400); expect(visibleIds()[0]).toBe('m161'); expect(visibleIds().at(-1)).toBe('m560');
  snapshots.a = snapshot(rows(481, 560), true); await changed(); expect(transcript()).not.toContain('实时回复');
  override = request => request.type === 'state' && request.before
    ? Promise.resolve({ ok: true, snapshot: snapshot(rows(81, 160), true) }) : undefined;
  await click('查看更早消息');
  expect(requests.filter(request => request.type === 'state' && request.before).at(-1)).toEqual({ type: 'state', surface: 'chat', conversationId: 'a', before: 161 * 7 });
  expect(visibleIds()).toHaveLength(400); expect(visibleIds()[0]).toBe('m81'); expect(visibleIds().at(-1)).toBe('m480');
  await changed(); expect(visibleIds().at(-1)).toBe('m480');
  await click('回到最新'); expect(visibleIds()).toHaveLength(80); expect(visibleIds()[0]).toBe('m481'); expect(visibleIds().at(-1)).toBe('m560');
});
it('drops an erased conversation from a historical viewport instead of retaining cached old messages', async () => {
  snapshots.a = snapshot([message('m3','a',3,'旧的最近消息')],true);
  await mount();
  override = request => request.type === 'state' && request.before ? Promise.resolve({ok:true,snapshot:snapshot([message('m1','a',1,'旧的早期消息')])}) : undefined;
  await click('查看更早消息');
  expect(transcript()).toContain('旧的早期消息');
  snapshots.a = snapshot([]);
  await emit({type:'data-cleared',companionId:'alice'});
  expect(host.querySelectorAll('.bot-message')).toHaveLength(0);
  expect(transcript()).not.toContain('旧的');
});
it('resets to the incoming page after an inactive gap instead of joining disconnected history', async () => {
  snapshots.a = snapshot(rows(1, 80)); await mount();
  snapshots.a = snapshot(rows(801, 880), true); await changed();
  expect(visibleIds()).toHaveLength(80); expect(visibleIds()[0]).toBe('m801'); expect(visibleIds()).not.toContain('m80');
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot(rows(721, 800), true) }) : undefined;
  await click('查看更早消息'); expect(visibleIds()).toHaveLength(160); expect(visibleIds()[0]).toBe('m721'); expect(visibleIds().at(-1)).toBe('m880');
  expect(requests.filter(request => request.type === 'state' && request.before).at(-1)).toMatchObject({ before: 801 * 7 });
});
it('keeps the full current topic title available on hover when its label is ellipsized', async () => {
  const title = 'C:\\Users\\example\\project\\' + '项目开发与回顾'.repeat(20);
  const topic = { id:'long-title', conversationId:'a', title, createdAt:at, updatedAt:at };
  snapshots.a!.chatRuntime = { topic, running:[], queued:[], hiddenMessageIds:[] };
  await mount();
  const label = host.querySelector('.bot-topic-current > span');
  expect(label?.textContent).toBe(title);
  expect(label?.getAttribute('title')).toBe(title);
});
it('switches the send destination without unmounting messages while the new topic state loads', async () => {
  const original = { id:'old', conversationId:'a', title:'原话题', createdAt:at, updatedAt:at };
  const fresh = { ...original, id:'fresh', title:'新话题' };
  const state = snapshots.a!;
  state.messages = [{ ...message('prior-reply', 'a', 1, '前面讨论过的内容'), topic:original }];
  state.chatRuntime = { topic:original, running:[], queued:[], hiddenMessageIds:[] };
  await mount();
  const originalRow = host.querySelector('[data-bot-message="prior-reply"]');
  expect(originalRow).not.toBeNull();
  const refresh = deferred<BotResponse>();
  let waiting = false;
  override = request => {
    if (request.type === 'topic.new' || request.type === 'topic.select') {
      const topic = request.type === 'topic.new' ? fresh : original;
      snapshots.a = { ...state, chatRuntime:{ ...state.chatRuntime!, topic } };
      waiting = request.type === 'topic.new';
      return Promise.resolve({ok:true, topic});
    }
    if (waiting && request.type === 'state') return refresh.promise;
  };
  await input(composer(), '新话题的问题');
  await click('新话题');
  expect(host.querySelector('.bot-topic-current')?.textContent).toBe('新话题');
  expect(host.querySelector('[data-bot-message="prior-reply"]')).toBe(originalRow);
  waiting = false;
  await act(() => refresh.resolve({ok:true, snapshot:snapshots.a}));
  await click('发送 ↑');
  expect(sends().at(-1)).toMatchObject({topicId:fresh.id,content:'新话题的问题'});
  await act(() => host.querySelector<HTMLButtonElement>('.bot-message-topic')!.click());
  expect(host.querySelector('.bot-topic-current')?.textContent).toBe('原话题');
  expect(host.querySelector('[data-bot-message="prior-reply"]')).toBe(originalRow);
  await input(composer(), '接着上次的内容'); await click('发送 ↑');
  expect(sends().at(-1)).toMatchObject({topicId:original.id,content:'接着上次的内容'});
});
it('updates loaded history without appending a newer page or moving the reader, then jumps to the actual latest page', async () => {
  snapshots.a = snapshot(rows(81, 160), true); await mount();
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot(rows(1, 80), false) }) : undefined;
  await click('查看更早消息');
  const log = host.querySelector<HTMLElement>('.bot-transcript')!; log.scrollTop = 123;
  const latest = rows(141, 220); latest.find(item => item.id === 'm150')!.content = '已有消息的最终更正'; snapshots.a = snapshot(latest, true);
  await emit({ type: 'text', conversationId: 'a', messageId: 'm220', text: '历史窗口外的流式消息' }); await changed();
  expect(visibleIds()).toHaveLength(160); expect(visibleIds()).not.toContain('m161'); expect(transcript()).toContain('已有消息的最终更正');
  expect(transcript()).not.toContain('历史窗口外的流式消息'); expect(host.querySelector('.bot-jump-latest')?.textContent).toContain('有新消息'); expect(log.scrollTop).toBe(123);
  expect(host.querySelector('.bot-earlier')).toBeNull();
  await click('回到最新'); expect(visibleIds()).toHaveLength(80); expect(visibleIds()[0]).toBe('m141'); expect(visibleIds().at(-1)).toBe('m220');
  expect(host.querySelector('.bot-jump-latest')).toBeNull(); expect(host.querySelector('.bot-earlier')).not.toBeNull();
});
it('keeps the reader in place during streaming and new messages, then follows after an explicit return or scrolling down', async () => {
  const active = { ...message('m40', 'a', 280, ''), status: 'running' as const };
  snapshots.a = snapshot([...rows(1, 39), active]);
  await mount();
  const log = host.querySelector<HTMLElement>('.bot-transcript')!;
  let height = 1000, top = 700;
  Object.defineProperties(log, {
    clientHeight: { get: () => 300 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 300); } },
  });
  const scrollTo = (value: number) => act(() => { log.scrollTop = value; log.dispatchEvent(new Event('scroll')); });
  const badge = () => host.querySelector('.bot-jump-latest')?.textContent;
  await scrollTo(240);
  expect(badge()).toBe('回到最新');
  await changed();
  expect(top).toBe(240);
  expect(badge()).toBe('回到最新');
  height = 1300;
  await emit({ type: 'text', conversationId: 'a', messageId: active.id, text: '进行中的正文' });
  expect(transcript()).toContain('进行中的正文');
  expect(top).toBe(240);
  expect(badge()).toContain('有新消息');
  snapshots.a = snapshot([...rows(1, 39), { ...active, status: 'sent', content: '最终正文' }, message('m41', 'a', 287, '新消息正文')]);
  await changed();
  expect(transcript()).toContain('新消息正文');
  expect(top).toBe(240);
  await click('回到最新');
  expect(top).toBe(1000);
  expect(badge()).toBeUndefined();
  await scrollTo(860);
  await scrollTo(1000);
  expect(badge()).toBeUndefined();
  height = 1450;
  snapshots.a = snapshot([...snapshots.a!.messages, message('m42', 'a', 294, '后续消息')]);
  await changed();
  expect(top).toBe(1150);
  expect(badge()).toBeUndefined();
});
it('keeps the current rows when a burst replaces the live page while the reader is away from the bottom', async () => {
  snapshots.a = snapshot(rows(1, 80));
  await mount();
  const log = host.querySelector<HTMLElement>('.bot-transcript')!;
  Object.defineProperties(log, { clientHeight: { value: 300 }, scrollHeight: { value: 1000 } });
  await act(() => { log.scrollTop = 240; log.dispatchEvent(new Event('scroll')); });
  snapshots.a = snapshot(rows(161, 240), true);
  await changed();
  expect(visibleIds().at(-1)).toBe('m80');
  expect(log.scrollTop).toBe(240);
  expect(host.querySelector('.bot-jump-latest')?.textContent).toContain('有新消息');
  await click('回到最新');
  expect(visibleIds().at(-1)).toBe('m240');
  expect(host.querySelector('.bot-jump-latest')).toBeNull();
});
it('rejects a late earlier-page response after jumping to latest and a late jump after switching conversations', async () => {
  snapshots.a = snapshot(rows(101, 180), true); await mount();
  const oldPage = deferred<BotResponse>();
  override = request => request.type === 'state' && request.before ? oldPage.promise : undefined;
  await click('查看更早消息'); snapshots.a = snapshot(rows(501, 580), true); await click('回到最新');
  await act(() => oldPage.resolve({ ok: true, snapshot: snapshot(rows(21, 100), true) }));
  expect(visibleIds()).toHaveLength(80); expect(visibleIds()[0]).toBe('m501');
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot(rows(421, 500), true) }) : undefined;
  await click('查看更早消息'); const lateJump = deferred<BotResponse>();
  override = request => request.type === 'state' && request.conversationId === 'a' && !request.before ? lateJump.promise : undefined;
  await click('回到最新'); await select('私聊乙');
  await act(() => lateJump.resolve({ ok: true, snapshot: snapshot(rows(901, 980), true) }));
  expect(visibleIds()).toEqual(['reply-b']); expect(transcript()).toContain('乙的原文'); expect(transcript()).not.toContain('正在读取最新');
  expect([...host.querySelectorAll('button')].some(button => button.textContent === '回到最新')).toBe(false);
});
it('preserves the same visible message when prepending a page drops the old tail at the window limit', async () => {
  snapshots.a = snapshot(rows(721, 800), true); await mount();
  override = request => {
    if (request.type !== 'state' || !request.before) return;
    const last = request.before / 7 - 1; return Promise.resolve({ ok: true, snapshot: snapshot(rows(last - 79, last), true) });
  };
  for (let page = 0; page < 4; page++) await click('查看更早消息');
  expect(visibleIds()).toHaveLength(400); expect(visibleIds()[0]).toBe('m401');
  const log = host.querySelector<HTMLElement>('.bot-transcript')!; log.scrollTop = 40;
  const rect = (top: number, height: number): DOMRect => ({ top, bottom: top + height, left: 0, right: 300, x: 0, y: top, width: 300, height, toJSON: () => ({}) });
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === log) return rect(0, 100);
    if (this.dataset.botMessage) return rect(visibleIds().indexOf(this.dataset.botMessage) * 20 - log.scrollTop, 20);
    return rect(0, 0);
  });
  try {
    expect(host.querySelector<HTMLElement>('[data-bot-message="m403"]')!.getBoundingClientRect().top).toBe(0);
    await click('查看更早消息');
    expect(visibleIds()).toHaveLength(400); expect(visibleIds()[0]).toBe('m321'); expect(visibleIds().at(-1)).toBe('m720');
    expect(log.scrollTop).toBe(1640); expect(host.querySelector<HTMLElement>('[data-bot-message="m403"]')!.getBoundingClientRect().top).toBe(0);
  } finally { bounds.mockRestore(); }
});
it('jumps out of history after a successful send in the same conversation but preserves a later selection', async () => {
  snapshots.a = snapshot(rows(81, 160), true); await mount();
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot(rows(1, 80)) }) : undefined;
  await click('查看更早消息'); await input(composer(), '自己的新消息');
  snapshots.a = snapshot([...rows(82, 160), { ...message('new-user', 'a', 1127, '自己的新消息'), senderId: 'user' }], true);
  await click('发送 ↑'); expect(composer().value).toBe(''); expect(visibleIds()).toHaveLength(80); expect(visibleIds().at(-1)).toBe('new-user');
  await click('查看更早消息'); const sent = deferred<BotResponse>();
  override = request => request.type === 'message.send' ? sent.promise : undefined;
  await input(composer(), '发送中'); await click('发送 ↑'); await select('私聊乙');
  await act(() => sent.resolve({ ok: true }));
  expect(visibleIds()).toEqual(['reply-b']); expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊乙');
});
it('does not lose a successful send or refresh notification that arrives while a latest-page request is in flight', async () => {
  snapshots.a = snapshot(rows(81, 160), true); await mount();
  override = request => request.type === 'state' && request.before ? Promise.resolve({ ok: true, snapshot: snapshot(rows(1, 80)) }) : undefined;
  await click('查看更早消息');
  const jump = deferred<BotResponse>(), olderLatest = snapshot(rows(141, 220), true); let firstLatest = true;
  override = request => {
    if (request.type === 'state' && request.conversationId === 'a' && !request.before && firstLatest) { firstLatest = false; return jump.promise; }
    if (request.type === 'message.send') {
      snapshots.a = snapshot([...rows(142, 220), { ...message('own-latest', 'a', 221 * 7, request.content), senderId: 'user' }], true);
      return Promise.resolve({ ok: true });
    }
  };
  await click('回到最新'); await input(composer(), '跳转期间发送'); await click('发送 ↑'); await changed();
  await act(() => jump.resolve({ ok: true, snapshot: olderLatest }));
  expect(composer().value).toBe(''); expect(visibleIds().at(-1)).toBe('own-latest'); expect(transcript()).toContain('跳转期间发送');
  expect(visibleIds().length).toBeLessThanOrEqual(400); expect(transcript()).not.toContain('正在读取最新消息');
});

it('opens the standalone memory workspace and closes it before changing audience', async () => {
  await mount();
  override = request => request.type === 'memory.catalog' ? Promise.resolve({ ok: true, memory: { items: [], tags: [], total: 0 } }) : undefined;
  await click('记忆');
  expect(host.querySelector('.bot-memory-workspace[role="dialog"]')).not.toBeNull();
  expect(host.querySelector('.bot-detail')).toBeNull();
  expect(requests.find(request => request.type === 'memory.catalog')).toMatchObject({ conversationId: 'a', companionId: 'alice', limit: 24 });
  await select('私聊乙'); expect(host.querySelector('.bot-memory-workspace')).toBeNull();
});

it('reuses a pending or freshly read journal after closing, and keeps its page visible during revalidation', async () => {
  await mount();
  const first = deferred<BotResponse>(), refresh = deferred<BotResponse>();
  let count = 0;
  override = request => request.type === 'memory.catalog' ? (++count === 1 ? first : refresh).promise : undefined;
  const close = () => act(() => host.querySelector<HTMLButtonElement>('.bot-memory-close')!.click());
  const page = (content: string) => ({ ok: true, memory: { items: [{ id: 'n', content, tags: [], indexState: 'indexed' }], tags: [], total: 1 } });
  const now = vi.spyOn(Date, 'now');
  try {
    await click('记忆'); await close(); await click('记忆');
    expect(count).toBe(1);
    await act(() => first.resolve(page('第一篇日记')));
    await close(); await click('记忆');
    expect(count).toBe(1); expect(host.textContent).toContain('第一篇日记');
    await close();
    now.mockReturnValue(Date.now() + 31_000);
    await click('记忆');
    expect(count).toBe(2); expect(host.querySelector('.bot-memory-list')?.textContent).toContain('第一篇日记');
    await act(() => refresh.resolve(page('更新后的目录')));
    expect(host.querySelector('.bot-memory-list')?.textContent).toContain('更新后的目录');
    await emit({ type: 'data-cleared', companionId: 'alice' });
    expect(host.querySelector('.bot-memory-workspace')).toBeNull();
    await click('记忆'); expect(count).toBe(3);
  } finally { now.mockRestore(); }
});

it.each([['dream','night'], ['organize','idle']] as const)('accepts consecutive questions while a running background %s refresh is outstanding', async (kind, trigger) => {
  const pending = deferred<BotResponse>();
  const job = { id: 'background-memory', kind, trigger, status: 'running', phase: 'planning', automatic: true, createdAt: at, updatedAt: at, elapsedMs: 1200 };
  let reads = 0;
  override = request => {
    if (request.type === 'memory.maintenance.list') return ++reads === 1 ? Promise.resolve({ ok: true, memory: { items: [job] } }) : pending.promise;
    if (request.type === 'memory.catalog') return Promise.resolve({ ok: true, memory: { items: [], tags: [] } });
    if (request.type === 'memory.maintenance.settings.get') return Promise.resolve({ ok: true, memory: { enabled: true, nextEligibleAt: at, lastActivityAt: at } });
  };
  await mount();
  await input(composer(), '周末');
  await click('记忆'); await click('整理与梦境');
  expect(host.querySelector('[data-maintenance-job="background-memory"] [data-state="running"]')).not.toBeNull();
  expect(host.querySelector('[data-maintenance-job="background-memory"] strong')?.textContent).toBe(trigger === 'idle' ? '闲时整理' : '夜间梦境');
  await emit({ type: 'changed', conversationId: 'a' });
  await act(() => vi.advanceTimersByTimeAsync(550));
  expect(reads).toBe(2);
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="关闭记忆工作台"]')!.click());
  expect(composer().value).toBe('周末');
  for (const question of ['周末几点见面？', '我们在哪里集合？']) {
    await input(composer(), question); await changed('a');
    expect(composer().value).toBe(question);
    expect(composer().disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('.bot-send')!.disabled).toBe(false);
    await click('发送 ↑');
    expect(composer().value).toBe('');
  }
  expect(sends().map(send => [send.conversationId, send.content])).toEqual([['a', '周末几点见面？'], ['a', '我们在哪里集合？']]);
  expect(new Set(sends().map(send => send.requestId)).size).toBe(2);
  await act(() => pending.resolve({ ok: true, memory: { items: [job] } }));
});

it('only signals active chat input, throttles edits and sends no draft content', async () => {
  await mount(); await changed('a');
  const pulses = () => requests.filter(request => request.type === 'chat.activity');
  expect(pulses()).toEqual([]);
  await act(() => composer().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await input(composer(), '我的私人草稿'); await input(composer(), '我的私人草稿一');
  await act(() => composer().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await changed('a');
  expect(pulses()).toEqual([{ type: 'chat.activity', conversationId: 'a' }]);
  await select('私聊乙'); await changed('b');
  expect(pulses()).toHaveLength(1);
  await input(composer(), '另一场对话');
  expect(pulses().at(-1)).toEqual({ type: 'chat.activity', conversationId: 'b' });
  expect(sends()).toHaveLength(0);
});

it('creates groups with the explicitly selected participation policy', async () => {
  await mount(); await add('新群聊');
  const form = host.querySelector<HTMLFormElement>('.bot-modal')!;
  const title = form.querySelector<HTMLInputElement>('input:not([type=checkbox])')!;
  await act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '讨论组'); title.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => form.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  const policy = form.querySelector<HTMLSelectElement>('select')!;
  expect(policy.value).toBe('automatic');
  await act(() => { policy.value = 'mentions'; policy.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('创建');
  expect(requests.find(request => request.type === 'conversation.create')).toEqual({ type: 'conversation.create', title: '讨论组', kind: 'group', memberIds: ['alice'], participationMode: 'mentions' });
});

it('keeps long persona edits local instead of rendering the 400-message transcript on each keystroke', async () => {
  snapshots.a = snapshot(rows(1, 400)); await mount(); await click('角色卡');
  const field = host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!;
  const dates = vi.spyOn(Date.prototype, 'toLocaleTimeString');
  try {
    const longPersona = '认真表达，保留自己的边界与真实经历。\n'.repeat(1000);
    await input(field, longPersona);
    await input(field, longPersona + '新的约定😀');
    expect(dates.mock.calls.length).toBe(0);
    await click('保存修改');
    expect(requests.find(request => request.type === 'companion.personas.save')).toEqual({ type: 'companion.personas.save', companionId: 'alice', id: 'default', name: '默认人格', prompt: longPersona + '新的约定😀', activate: false });
    expect(host.querySelector('textarea[name=persona]')).toBe(field);
  } finally { dates.mockRestore(); }
});

it('preserves the full 24000-character persona through refresh, IME composition and a failed save', async () => {
  await mount(); await click('角色卡');
  const dialog = host.querySelector<HTMLElement>('.bot-modal')!, field = dialog.querySelector('textarea')!;
  const persona = '设'.repeat(23998) + '😀';
  expect(field.maxLength).toBe(24000); expect(dialog.querySelector<HTMLInputElement>('input[name=templateName]')?.maxLength).toBe(80);
  await input(field, persona); await changed(); expect(field.value).toBe(persona);
  await act(() => field.dispatchEvent(new Event('compositionstart', { bubbles: true })));
  await click('保存修改');
  expect(field.form).toBeNull();
  expect(requests.filter(request => request.type === 'companion.personas.save')).toHaveLength(0);
  await act(() => field.dispatchEvent(new Event('compositionend', { bubbles: true })));
  let attempts = 0;
  override = request => request.type === 'companion.personas.save' && ++attempts === 1 ? Promise.resolve({ ok: false, error: '请重试保存' }) : undefined;
  await click('保存修改'); expect(field.value).toBe(persona); expect(dialog.querySelector('[role=alert]')?.textContent).toContain('请重试保存');
  await click('保存修改'); expect(host.querySelector('.bot-modal')).toBe(dialog); expect(field.value).toBe(persona);
  expect(dialog.textContent).toContain('已保存并启用');
  expect(requests.filter(request => request.type === 'companion.personas.save')).toEqual([
    { type: 'companion.personas.save', companionId: 'alice', id: 'default', name: '默认人格', prompt: persona, activate: false },
    { type: 'companion.personas.save', companionId: 'alice', id: 'default', name: '默认人格', prompt: persona, activate: false },
  ]);
});

it('discards cancelled drafts and separates existing companions, new companions and new groups', async () => {
  await mount(); await click('角色卡'); await input(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!, '不应保存的Alice草稿'); await closeEditor();
  expect(requests.some(request => ['companion.update', 'companion.create', 'companion.personas.save'].includes(request.type))).toBe(false);
  await select('私聊乙'); await click('角色卡'); expect(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!.value).toBe('直接简明'); await closeEditor();
  await add('新伙伴');
  expect(host.querySelector<HTMLInputElement>('.bot-modal input[name=name]')!.value).toBe(''); expect(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!.value).toBe('');
  await input(host.querySelector<HTMLInputElement>('.bot-modal input[name=name]')!, '新名字'); await input(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!, '新伙伴草稿'); await click('取消');
  await add('新群聊'); expect(host.querySelector<HTMLInputElement>('.bot-modal input:not([type=checkbox])')!.value).toBe(''); expect(host.querySelector('.bot-modal textarea')).toBeNull();
  expect([...host.querySelectorAll<HTMLInputElement>('.bot-modal input[type=checkbox]')].some(input => input.checked)).toBe(false);
  await click('取消'); await click('角色卡'); expect(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!.value).toBe('直接简明');
});

it('does not close or replace a newer group draft when a cancelled editor save finishes late', async () => {
  await mount(); const pending = deferred<BotResponse>();
  override = request => request.type === 'companion.update' ? pending.promise : undefined;
  await click('角色卡'); await click('基本资料'); await input(host.querySelector<HTMLInputElement>('.bot-editor-basics input[name=name]')!, 'Alice 的新名字'); await click('保存资料');
  expect(host.querySelector<HTMLButtonElement>('.bot-sheet-heading button[type=submit]')!.disabled).toBe(true);
  await closeEditor(); await add('新群聊');
  await input(host.querySelector<HTMLInputElement>('.bot-modal input:not([type=checkbox])')!, '后打开的群');
  await act(async () => host.querySelector<HTMLInputElement>('.bot-modal input[type=checkbox]')!.click());
  await act(() => pending.resolve({ ok: true }));
  expect(host.querySelector('.bot-modal h2')?.textContent).toBe('新群聊'); expect(host.querySelector<HTMLInputElement>('.bot-modal input:not([type=checkbox])')!.value).toBe('后打开的群');
  await click('创建');
  expect(requests.find(request => request.type === 'companion.update')).toEqual({ type: 'companion.update', companionId: 'alice', name: 'Alice 的新名字' });
  expect(requests.find(request => request.type === 'conversation.create')).toEqual({ type: 'conversation.create', title: '后打开的群', kind: 'group', memberIds: ['alice'], participationMode: 'automatic' });
});

it('does not refresh or replace a newer group draft when a closed persona template save finishes late', async () => {
  await mount(); const pending = deferred<BotResponse>();
  override = request => request.type === 'companion.personas.save' ? pending.promise : undefined;
  await click('角色卡'); await input(host.querySelector<HTMLTextAreaElement>('.bot-modal textarea')!, '仅Alice的新设定'); await click('保存修改');
  expect(host.querySelector<HTMLButtonElement>('.bot-personas__editor-footer .bot-editor-primary')!.disabled).toBe(true);
  await closeEditor(); await add('新群聊');
  await input(host.querySelector<HTMLInputElement>('.bot-modal input:not([type=checkbox])')!, '另一个新群草稿');
  const before = requests.filter(request => request.type === 'state').length;
  await act(() => pending.resolve({ ok: true }));
  expect(requests.filter(request => request.type === 'state')).toHaveLength(before);
  expect(host.querySelector('.bot-modal h2')?.textContent).toBe('新群聊'); expect(host.querySelector<HTMLInputElement>('.bot-modal input:not([type=checkbox])')!.value).toBe('另一个新群草稿');
  expect(requests.find(request => request.type === 'companion.personas.save')).toEqual({ type: 'companion.personas.save', companionId: 'alice', id: 'default', name: '默认人格', prompt: '仅Alice的新设定', activate: false });
});

it('changes only the originating group policy and ignores its late completion after switching chats', async () => {
  snapshots.a!.conversations[0] = { ...snapshots.a!.conversations[0]!, kind: 'group', memberIds: ['user', 'alice', 'bob'] };
  await mount(); const pending = deferred<BotResponse>();
  override = request => request.type === 'conversation.policy' ? pending.promise : undefined;
  const policy = host.querySelector<HTMLSelectElement>('.bot-group-policy select')!;
  expect(policy.value).toBe('automatic');
  await act(() => { policy.value = 'all'; policy.dispatchEvent(new Event('change', { bubbles: true })); });
  await select('私聊乙'); const previousStates = requests.filter(request => request.type === 'state').length;
  await act(() => pending.resolve({ ok: true }));
  expect(requests.find(request => request.type === 'conversation.policy')).toEqual({ type: 'conversation.policy', conversationId: 'a', participationMode: 'all' });
  expect(requests.filter(request => request.type === 'state')).toHaveLength(previousStates);
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊乙');
});


it('keeps accepted steering before the same reply during streaming, after settlement and after reopening', async () => {
  const input = (id: string, sequence: number) => ({ ...message(id, 'a', sequence, id), senderId: 'user', senderName: '我' });
  const reply = { ...message('reply-a', 'a', 2, '执行中', 'running'), guidedAfter: { sequence: 5, at } };
  snapshots.a!.messages = [input('request', 1), reply, input('guide-1', 3), input('guide-2', 5)];
  const order = () => [...host.querySelectorAll('[data-bot-message]')].map(item => item.getAttribute('data-bot-message'));
  const expected = ['request', 'guide-1', 'guide-2', 'reply-a'];
  await mount();
  expect(order()).toEqual(expected);
  snapshots.a!.messages[1] = { ...reply, status: 'sent', content: '回复完成' };
  await changed();
  expect(order()).toEqual(expected);
  await select('私聊乙');
  await select('私聊甲');
  expect(order()).toEqual(expected);
});

it('interleaves posted updates, permissions, guidance, questions and answers without moving the final reply on reload', async () => {
  const question = { id: 'ask', text: '确认登录了吗？' };
  const user = (id:string, sequence:number) => ({ ...message(id, 'a', sequence, id), senderId:'user', senderName:'我' });
  const reply: BotMessage = { ...message('reply-a', 'a', 2, '打开登录页', 'running'), guidedAfter: { sequence: 3, at },
    execution: { status:'running', sessionId:'dsh', steps:[], question },
    parts: [{ id:'part1', kind:'text', sequence:8, text:'找到插件' }, { id:'part2', kind:'text', sequence:10, text:'打开登录页' }],
    turnEvents: [
      { at, afterSequence:2, kind:'part', id:'part1' },
      { at, afterSequence:2, kind:'approval', id:'permission', action:'plugin.install', subject:'dsh-bili-scroll', instance:'我的 DSH' },
      { at, afterSequence:2, kind:'decision', id:'permission', outcome:'allowed', via:'agent' },
      { at, afterSequence:4, kind:'part', id:'part2' },
      { at, afterSequence:4, kind:'question', ...question },
    ] };
  snapshots.a!.messages = [user('request',1), reply, { ...user('guide',3), guidance:true }];
  snapshots.a!.pendingQuestions = [{ ...question, conversationId:'a', messageId:'reply-a', companionId:'alice' }];
  const order = () => [...host.querySelectorAll<HTMLElement>('.bot-transcript article')].map(el=>el.dataset.botTurn ?? el.dataset.botMessage);
  const prefix = ['request','progress','approval','guide','progress','question'];
  await mount();
  expect(order()).toEqual([...prefix,'reply-a']);
  expect(host.querySelector('[data-bot-message="guide"] .bot-input-kind')?.textContent).toBe('补充');
  expect(host.querySelector('[data-bot-turn="approval"]')?.textContent).toContain('已允许');
  const notice=host.querySelector<HTMLDetailsElement>('[data-bot-turn="approval"] details')!;
  expect(notice.open).toBe(false);
  expect(notice.querySelector('summary .bot-avatar')).toBeTruthy();
  expect(notice.querySelector('summary')?.textContent).toContain('dsh-bili-scroll');
  expect(notice.querySelector('summary')?.textContent).not.toContain('自动审批');
  await act(()=>notice.querySelector('summary')!.click());
  expect(notice.open).toBe(true);
  expect(notice.textContent).toContain('自动审批');
  expect(host.querySelector('.bot-transcript')?.textContent?.match(/打开登录页/g)).toHaveLength(1);
  expect(host.querySelector('.bot-question-link')).toBeNull();
  await input(composer(), '原来的草稿');
  await act(()=>host.querySelector<HTMLButtonElement>('[data-bot-turn="question"] button')!.click());
  expect(document.querySelector('.bot-question-popover')).toBeNull();
  await input(host.querySelector<HTMLTextAreaElement>('.bot-question-reply textarea')!, '扫好了');
  await act(()=>host.querySelector<HTMLButtonElement>('.bot-question-reply button[type=submit]')!.click());
  expect(requests).toContainEqual({type:'execution.answer', messageId:'reply-a', questionId:'ask', text:'扫好了'});
  expect(composer().value).toBe('原来的草稿');
  expect(sends()).toHaveLength(0);
  snapshots.a!.pendingQuestions = [];
  snapshots.a!.messages[1] = { ...reply, execution:{status:'running',steps:[]}, progress:{phase:'generating'},
    turnEvents:[...reply.turnEvents!,{at, afterSequence:4, kind:'answer', id:'ask', text:'扫好了'}] };
  await changed();
  await emit({type:'text', messageId:'reply-a', conversationId:'a', text:'正在检查登录'});
  expect(order()).toEqual([...prefix,'answer','reply-a']);
  expect(host.querySelector('[data-bot-message="reply-a"] .bot-message-text')?.textContent).toContain('正在检查登录');
  snapshots.a!.messages[1] = {...snapshots.a!.messages[1]!, status:'sent', execution:{status:'succeeded',steps:[]},
    content:'找到插件\n\n打开登录页\n\n已完成', parts:[...reply.parts!,{kind:'text',id:'part3',sequence:12,text:'已完成'}],
    turnEvents:[...snapshots.a!.messages[1]!.turnEvents!,{at,afterSequence:4,kind:'part',id:'part3'}]};
  await changed();
  for (const reload of [false,true]) {
    if (reload) { await select('私聊乙'); await select('私聊甲'); }
    expect(order()).toEqual([...prefix,'answer','reply-a']);
    expect(host.querySelector('[data-bot-turn="question"]')?.textContent).toContain('已回答');
    expect(host.querySelector('[data-bot-turn="question"] button')).toBeNull();
    expect(host.querySelector('[data-bot-turn="answer"] .bot-message-text')?.textContent).toBe('扫好了');
    expect(host.querySelector('[data-bot-message="reply-a"] .bot-message-text')?.textContent).toBe('已完成');
  }
});

it('shows simultaneous native review, permission and input requests and withdraws each independently', async () => {
  const common = {kind:'approval' as const,messageId:'reply-a',conversationId:'a',companionId:'alice',sequence:1};
  snapshots.a!.pendingActions = [
    {...common,id:'input',text:'请求回复',nativeIntent:'reply'},
    {...common,id:'plan',text:'计划审核',nativeIntent:'plan'},
    {...common,id:'permission',text:'文件管理器'},
  ];
  await mount();
  expect(host.querySelectorAll('.bot-native-approval')).toHaveLength(3);
  expect(host.querySelector('.bot-native-requests')?.textContent).toContain('等待你审核计划');
  expect(host.querySelector('.bot-native-requests')?.textContent).toContain('等待你在 DSH 中回复');
  await click('前往回复');
  expect(requests).toContainEqual({type:'execution.workbench',messageId:'reply-a'});
  snapshots.a!.pendingActions = snapshots.a!.pendingActions.slice(2);
  await changed();
  expect(host.querySelectorAll('.bot-native-approval')).toHaveLength(1);
  expect(host.querySelector('.bot-native-approval')?.textContent).toContain('文件管理器');
});

it('keeps CUA consent actionable above the composer until DSH withdraws the matching prompt', async () => {
  snapshots.a!.pendingActions = [{kind:'approval',id:'consent',messageId:'reply-a',conversationId:'a',
    companionId:'alice',sequence:1,text:'画图',scope:'application'}];
  await mount();
  expect(host.querySelector('.bot-native-approval')?.textContent).toContain('画图');
  await click('允许本会话');
  expect(requests).toContainEqual({type:'execution.approval',messageId:'reply-a',approvalId:'consent',approved:true});
  snapshots.a!.pendingActions = []; await changed();
  expect(host.querySelector('.bot-native-approval')).toBeNull();
});

it('keeps long progress compact and only opens a currently pending DSH permission in the workbench', async () => {
  const parts = ['开始准备','检查插件','检查版本'].map((text,sequence) => ({kind:'text' as const,id:'p'+sequence,sequence,text}));
  const approval = { kind:'approval' as const, id:'confirm', at, afterSequence:1, tool:'open' };
  snapshots.a!.messages[0] = { ...message('reply-a','a',1,'检查版本','running'), parts, execution:{status:'running',steps:[],sessionId:'dsh'},
    turnEvents:[...parts.map(part => ({kind:'part' as const,id:part.id,at,afterSequence:1})),approval] };
  snapshots.a!.pendingActions = [{ kind:'approval', id:'confirm', conversationId:'a', messageId:'reply-a', companionId:'alice', text:'open', sequence:1 }];
  await mount();
  expect(host.querySelectorAll('[data-bot-turn="progress"]')).toHaveLength(1);
  expect(transcript()).not.toContain('开始准备');
  expect(transcript()).toContain('检查版本');
  await click('展开此前进展');
  expect(transcript()).toContain('开始准备');
  await click('前往确认');
  expect(requests.at(-1)).toEqual({type:'execution.workbench',messageId:'reply-a'});
  snapshots.a!.pendingActions = [];
  await changed();
  expect(host.querySelector('[data-bot-turn="approval"] button')).toBeNull();
  expect(host.querySelector('[data-bot-turn="approval"]')?.textContent).toContain('已结束');
});

it('keeps the far-right sidebar control and removes live controls once the final body is available', async () => {
  snapshots.a!.messages[0] = { ...snapshots.a!.messages[0]!, content: '', execution: { sessionId: 'new-session', status: 'running', steps: [{ id: '1', type: 'tool_call', summary: '正在查询', toolName: 'search', at }] } };
  await mount();
  expect(host.querySelector('.bot-chat-header .bot-context-toggle,.bot-chat-tasks')).toBeNull();
  expect(host.querySelector('.bot-execution-toggle')?.textContent).toContain('正在查询');
  await act(() => host.querySelector<HTMLButtonElement>('[title="在 DSH 工作台查看会话"]')!.click());
  expect(requests.at(-1)).toEqual({type:'execution.workbench', messageId:'reply-a'});
  expect(host.querySelector('.bot-message-actions [title="复制"]')).toBeNull();
  const expand = host.querySelector<HTMLButtonElement>('[aria-label="展开聊天信息"]');
  if (expand) await act(() => expand.click());
  expect(host.querySelectorAll('[aria-label="收起聊天信息"]')).toHaveLength(1);
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="收起聊天信息"]')!.click());
  expect(host.querySelector('.bot-chat-context')).toBeNull();
  expect(host.querySelectorAll('[aria-label="展开聊天信息"]')).toHaveLength(1);
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="展开聊天信息"]')!.click());
  expect(host.querySelector('.bot-chat-context')).not.toBeNull();
  snapshots.a!.messages[0] = { ...snapshots.a!.messages[0]!, status: 'sent', content: '查询完成。', execution: { ...snapshots.a!.messages[0]!.execution!, status: 'succeeded' } }; await changed();
  expect(host.querySelector('.bot-execution-toggle,.bot-message-progress')).toBeNull();
  expect(host.querySelector('.bot-message-text')?.textContent).toBe('查询完成。');
  await act(() => host.querySelector<HTMLButtonElement>('[title="查看执行过程"]')!.click());
  expect(host.querySelector('.bot-execution-toggle')?.getAttribute('aria-expanded')).toBe('true');
  await act(() => host.querySelector<HTMLButtonElement>('[title="查看执行过程"]')!.click());
  await act(() => host.querySelector<HTMLButtonElement>('[title="在 DSH 工作台查看会话"]')!.click());
  expect(requests.at(-1)).toEqual({type:'execution.workbench', messageId:'reply-a'});
});

it('routes the transcript question shortcut to the exact native execution without sending a new chat message', async () => {
  snapshots.a!.messages[0] = { ...snapshots.a!.messages[0]!, content: '', execution: { sessionId: 'session-with-question', status: 'running', steps: [], question: { id: 'question-a', text: '要保存到哪里？' } } };
  await mount(); await click('查看问题并回复');
  await input(document.querySelector<HTMLTextAreaElement>('.bot-question-popover textarea')!, '当前工作区');
  await act(()=>document.querySelector<HTMLButtonElement>('.bot-question-popover button[type=submit]')!.click());
  expect(requests).toContainEqual({ type: 'execution.answer', messageId: 'reply-a', questionId: 'question-a', text: '当前工作区' });
  expect(host.querySelector('.bot-pending-count')).toBeNull();
  expect(sends()).toHaveLength(0);
});

async function showReminderPanel() {
  await act(()=>host.querySelector<HTMLButtonElement>('.bot-notification-trigger')!.click());
}
const reminderButtons = () => [...host.querySelectorAll<HTMLButtonElement>('.bot-notification-list button')];
const rightClick = async (node:Element)=>act(()=>{node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:80}));});
const directorySection=(label:string)=>host.querySelector<HTMLElement>(`.bot-directory-section[aria-label="${label}"]`)!;
const directoryName=()=>host.querySelector<HTMLInputElement>('.bot-directory-dialog input')!;
const submitDirectory=()=>act(()=>host.querySelector<HTMLButtonElement>('.bot-directory-dialog button[type=submit]')!.click());

it('organizes personal contacts, preserves drafts and handles duplicate names, stale responses and ungrouping',async()=>{
  const state=snapshots.a!;
  state.contactGroups=[{id:'friends',name:'朋友',companionIds:['alice']}];
  let fail=true;
  override=request=>{
    if(request.type==='contacts.create'){
      if (fail) { fail=false;return Promise.resolve({ok:false,error:'暂时无法保存'}); }
      state.contactGroups=[...state.contactGroups!,{id:'family',name:request.name,companionIds:[]}];
    } else if(request.type==='contacts.move'){
      state.contactGroups=state.contactGroups!.map(group=>({...group,companionIds:group.id===request.groupId?[request.companionId]:group.companionIds.filter(id=>id!==request.companionId)}));
    } else if(request.type==='contacts.rename'){
      state.contactGroups=state.contactGroups!.map(group=>group.id===request.id?{...group,name:request.name}:group);
    } else if(request.type==='contacts.delete'){
      state.contactGroups=state.contactGroups!.filter(group=>group.id!==request.id);
    } else return;
    return Promise.resolve({ok:true,snapshot:{...state,messages:[],conversations:[]}});
  };
  await mount(); await input(composer(),'留着这条草稿');
  expect([...host.querySelectorAll('[role=tab]')].map(tab=>tab.textContent)).toEqual(['消息','通讯录']);
  await add('新建分组');
  for(const invalid of ['未分组','朋友']){
    await input(directoryName(),invalid); await submitDirectory();
    expect(host.querySelector('.bot-directory-dialog [role=alert]')).toBeTruthy();
  }
  expect(requests.some(item=>item.type==='contacts.create')).toBe(false);
  await input(directoryName(),' 家人 '); await submitDirectory();
  expect(directoryName().value).toBe(' 家人 ');
  expect(host.querySelector('.bot-directory-dialog [role=alert]')?.textContent).toBe('暂时无法保存');
  await submitDirectory();
  expect(directorySection('朋友').textContent).toContain('Alice');
  expect(directorySection('未分组').textContent).toContain('Bob');
  await rightClick(directorySection('未分组').querySelector('.bot-contact')!);
  await menuAction('移动到分组');
  await menuAction('家人');
  expect(requests.at(-1)).toEqual({type:'contacts.move',companionId:'bob',groupId:'family'});
  expect(directorySection('家人').textContent).toContain('Bob');
  expect(directorySection('未分组')).toBeNull();
  await rightClick(directorySection('家人').querySelector('.bot-directory-title')!);
  await menuAction('重命名分组');
  await input(directoryName(),'特别关心');await submitDirectory();
  expect(requests.at(-1)).toEqual({type:'contacts.rename',id:'family',name:'特别关心'});
  expect(directorySection('特别关心').textContent).toContain('Bob');
  await act(()=>directorySection('特别关心').querySelector<HTMLButtonElement>('button[aria-haspopup=menu]')!.click());
  await menuAction('删除分组');
  expect(requests.some(item=>item.type==='contacts.delete')).toBe(false);
  await submitDirectory();
  expect(requests.at(-1)).toEqual({type:'contacts.delete',id:'family'});
  expect(directorySection('未分组').textContent).toContain('Bob');
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊甲');
  expect(composer().value).toBe('留着这条草稿');
  expect(transcript()).toContain('甲的原文');
  expect(requests.some(item=>item.type==='conversation.open'||item.type==='message.send')).toBe(false);
});

it('lists group chats including archived rooms, excludes peers and dissolved rooms, and manages membership in place',async()=>{
  const room={id:'c',title:'回声社',kind:'group' as const,createdAt:at,memberIds:['user','alice','bob'],archived:true};
  snapshots.a!.conversations.push(room,{...room,id:'d',title:'已解散',dissolvedAt:at},{...room,id:'e',kind:'peer',title:'伙伴私聊'});
  snapshots.c={...snapshots.a!,messages:[]};
  await mount();await click('通讯录');
  const groups=directorySection('群聊');
  expect(groups.querySelector('.bot-directory-title')?.textContent).toBe('群聊1');
  expect(groups.querySelector('.bot-directory-room')).toBeNull();
  await act(()=>groups.querySelector<HTMLButtonElement>('.bot-directory-title')!.click());
  expect(groups.textContent).toContain('已归档');
  await act(()=>groups.querySelector<HTMLButtonElement>('button[aria-label="管理群聊 · 回声社"]')!.click());
  expect(document.querySelector('.bot-group-members-header p')?.textContent).toBe('回声社');
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊甲');
  await act(()=>document.querySelector<HTMLButtonElement>('[aria-label="关闭成员管理"]')!.click());
  await act(()=>groups.querySelector<HTMLButtonElement>('.bot-contact')!.click());
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('回声社');
  expect(host.querySelector<HTMLSelectElement>('[aria-label="聊天类型"]')?.value).toBe('archived');
  expect(requests.some(item=>item.type==='conversation.archive')).toBe(false);
});

it('pages contacts per section and finds a member or a whole contact group through collapsed headings',async()=>{
  const people=Array.from({length:87},(_,i)=>({id:`extra-${i}`,name:`伙伴${i}`,persona:'',createdAt:at}));
  snapshots.a!.companions.push(...people);
  snapshots.a!.contactGroups=[{id:'team',name:'编辑部',companionIds:people.map(person=>person.id)}];
  await mount();await click('通讯录');
  const team=directorySection('编辑部');
  expect(team.querySelectorAll('.bot-contact-row')).toHaveLength(40);
  await act(()=>team.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click());
  expect(team.textContent).toContain('伙伴40');
  await act(()=>team.querySelector<HTMLButtonElement>('.bot-directory-title')!.click());
  expect(team.querySelector('.bot-contact-row')).toBeNull();
  const search=host.querySelector<HTMLInputElement>('.bot-contact-search input')!;
  await input(search,'伙伴８６');
  expect(directorySection('编辑部').querySelectorAll('.bot-contact-row')).toHaveLength(1);
  expect(directorySection('编辑部').textContent).toContain('伙伴86');
  await input(search,'编辑部');
  expect(directorySection('编辑部').querySelectorAll('.bot-contact-row')).toHaveLength(40);
  expect(directorySection('未分组')).toBeNull();
  await input(search,'');
  expect(directorySection('编辑部').querySelector('.bot-contact-row')).toBeNull();
});

it('keeps the chat summary local, counts the full inbox on the bell, and answers an older question in its own chat', async () => {
  const question = {id:'other', conversationId:'b', companionId:'bob', messageId:'older', text:'选择日期？'};
  const approval = {kind:'approval' as const,id:'mine', conversationId:'a', companionId:'alice', messageId:'reply-a', sequence:1, text:'write'};
  const memory = {id:'job',jobId:'job',conversationId:'b',companionId:'bob',kind:'dream' as const,title:'梦境建议',createdAt:at,count:3,candidateId:'one'};
  for (const state of Object.values(snapshots)) {
    state.pendingActions = [{...question,kind:'question',sequence:8},approval];
    state.memoryApprovals = [memory];
  }
  snapshots.b!.pendingQuestions = [question];
  snapshots.b!.messages = [message('plain','b',100,'你喜欢今天的天气吗？')];
  override = request => request.type === 'state' && request.conversationId === 'b' && request.before === 9
    ? Promise.resolve({ok:true,snapshot:{...snapshots.b!,messages:[message('older','b',8,'','running')],pendingActions:undefined,memoryApprovals:undefined}}) : undefined;
  await mount();
  const expand = host.querySelector<HTMLButtonElement>('[aria-label="展开聊天信息"]');
  if (expand) await act(()=>expand.click());
  expect(host.querySelector('.bot-chat-context')?.textContent).not.toContain('Bob');
  expect(host.querySelector('.bot-chat-context .bot-pending-count')).toBeNull();
  expect(reminderButtons()).toHaveLength(0);
  await showReminderPanel();
  expect(reminderButtons().map(item => item.title)).toEqual(['Alice · DSH 授权 · write','Bob · 待回复 · 选择日期？','Bob · 待审阅 · 梦境建议 · 3 项']);
  expect(host.querySelector('.bot-notification-trigger .bot-pending-count')?.textContent).toBe('5');
  await act(() => reminderButtons()[0]!.click());
  expect(reminderButtons()).toHaveLength(0);
  expect(requests.filter(item => item.type === 'execution.workbench')).toEqual([{type:'execution.workbench',messageId:'reply-a'}]);
  await showReminderPanel();
  await act(() => reminderButtons()[1]!.click());
  expect(visibleIds()).toContain('older');
  expect(document.querySelector('.bot-question-popover .bot-question-text')?.textContent).toContain(question.text);
  await input(document.querySelector<HTMLTextAreaElement>('.bot-question-popover textarea')!, '周六');
  await act(() => document.querySelector<HTMLButtonElement>('.bot-question-popover [type=submit]')!.click());
  expect(requests.at(-1)).toMatchObject({type:'execution.answer',questionId:'other',messageId:'older',text:'周六'});
  expect(host.querySelector('.bot-pending-count')?.textContent).toBe('4');
  snapshots.b!.pendingActions = []; snapshots.b!.pendingQuestions = []; snapshots.b!.memoryApprovals = [];
  await changed('b');
  expect(host.querySelector('.bot-notifications,.bot-pending-count')).toBeNull();
  expect(sends()).toEqual([]);
});
it('filters by contact across chats, leaves the open chat untouched, and removes obsolete requests while open',async()=>{
  snapshots.a!.pendingActions=['alice','bob'].map((id,i)=>({kind:'question',id,companionId:id,conversationId:i?'b':'a',sequence:i+1,messageId:'reply-'+id,text:'Ask '+id}));
  await mount();
  await act(()=>host.querySelectorAll<HTMLButtonElement>('.bot-sidebar-tabs button')[1]!.click());
  const contact=host.querySelector<HTMLButtonElement>('[aria-label="查看Bob的通知"]')!;
  await act(()=>contact.click());
  expect(reminderButtons().map(item=>item.title)).toEqual(['Bob · 待回复 · Ask bob']);
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe('私聊甲');
  await act(()=>host.querySelector<HTMLButtonElement>('.bot-notifications header button')!.click());
  expect(reminderButtons()).toHaveLength(2);
  snapshots.a!.pendingActions=[];
  await changed('a');
  expect(reminderButtons()).toHaveLength(0);
  expect(host.querySelector('.bot-notifications')?.textContent).toContain('暂无需要处理');
  expect(host.querySelector('.bot-contact-notifications')).toBeNull();
});
it('quotes a selected excerpt into the current draft and never sends it on its own',async()=>{
  snapshots.a!.messages[0]=message('reply-a','a',1,'第一句。第二句。');
  await mount();
  await input(composer(),'我的想法');
  const text=host.querySelector('.bot-message-text p') ?? host.querySelector('.bot-message-text')!;
  const range=document.createRange();
  range.setStart(text.firstChild!,4);range.setEnd(text.firstChild!,8);
  window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
  await rightClick(text);
  expect(document.querySelector('[role=menu]')?.textContent).toContain('复制选中文字');
  await menuAction('引用到输入框');
  expect(composer().value).toBe('> Alice\n> 第二句。\n\n我的想法');
  expect(sends()).toEqual([]);
  await select('私聊乙');
  expect(composer().value).toBe('');
  await select('私聊甲');
  expect(composer().value).toContain('第二句。');
});
it('does not open an already decided DSH request after refreshing the target chat', async () => {
  snapshots.a!.pendingActions = [{kind:'approval',id:'stale',conversationId:'b',companionId:'bob',messageId:'reply-b',sequence:2,text:'write'}];
  snapshots.b!.pendingActions = [];
  await mount(); await showReminderPanel(); await act(() => reminderButtons()[0]!.click());
  expect(requests.filter(item => item.type === 'execution.workbench')).toHaveLength(0);
  expect(host.querySelector('.bot-notifications,.bot-pending-count')).toBeNull();
});
it('opens the pending memory job under the owning group member without requesting a different diary', async () => {
  for (const state of Object.values(snapshots)) {
    state.conversations[1] = {...state.conversations[1]!,kind:'group',memberIds:['user','alice','bob']};
    state.memoryApprovals = [{id:'job',jobId:'job',conversationId:'b',companionId:'bob',kind:'organize',title:'记忆整理',createdAt:at,count:1,candidateId:'one'}];
  }
  await mount(); await showReminderPanel(); await act(() => reminderButtons()[0]!.click());
  expect(requests.filter(item => item.type === 'memory.maintenance.get')).toEqual([
    {type:'memory.maintenance.get',conversationId:'b',companionId:'bob',jobId:'job'},
  ]);
  expect(requests.some(item => item.type === 'memory.catalog' || item.type === 'memory.maintenance.review')).toBe(false);
});
it('keeps group question drafts and submissions independent across room switches and transcript pages', async () => {
  const questions = [
    {id:'q-alice', messageId:'older-reply', conversationId:'a', companionId:'alice', text:'选择**颜色**？'},
    {id:'q-bob', messageId:'other-reply', conversationId:'a', companionId:'bob', text:'保存到哪个目录？'},
  ];
  snapshots.a!.conversations[0] = {...snapshots.a!.conversations[0]!, kind:'group', memberIds:['user','alice','bob']};
  snapshots.a!.pendingQuestions = questions;
  snapshots.b!.pendingQuestions = [];
  await mount();
  const choose = async (index:number) => act(()=>host.querySelectorAll<HTMLButtonElement>('.bot-question-people button')[index]!.click());
  const field = () => document.querySelector<HTMLTextAreaElement>('.bot-question-popover textarea')!;
  const submit = async () => act(()=>document.querySelector<HTMLButtonElement>('.bot-question-popover [type=submit]')!.click());
  expect(visibleIds()).not.toContain('older-reply');
  expect(host.querySelector('.bot-question-dock [role=status]')?.textContent).toContain('2');
  await choose(0); expect(document.querySelector('.bot-question-text strong')?.textContent).toBe('颜色');
  await input(field(), '蓝色');
  await choose(1); expect(field().value).toBe(''); await input(field(), '工作目录');
  await select('私聊乙'); expect(host.querySelector('.bot-question-dock')).toBeNull();
  await select('私聊甲'); await choose(1); expect(field().value).toBe('工作目录');
  const pending = deferred<BotResponse>();
  override = r => r.type === 'execution.answer' && r.questionId === 'q-bob' ? pending.promise : undefined;
  await submit();
  await choose(0); expect(field().value).toBe('蓝色');
  await choose(1); expect(field().disabled).toBe(true);
  await act(()=>pending.resolve({ok:false,error:'连接中断'}));
  expect(field().value).toBe('工作目录');
  expect(document.querySelector('.bot-question-popover [role=alert]')?.textContent).toBe('连接中断');
  override = undefined;
  await submit();
  expect(requests.at(-1)).toEqual({type:'execution.answer',messageId:'other-reply',questionId:'q-bob',text:'工作目录'});
  await choose(0); expect(field().value).toBe('蓝色');
  expect(sends()).toHaveLength(0);
});

it('keeps historical app metadata out of message bubbles and independent of the current topic', async () => {
  snapshots.a!.messages = [
    { ...message('with-apps', 'a', 1, '这是什么界面'), senderId: 'user', apps: ['music', 'video', 'browser', 'asset-manager', 'music'] },
    { ...message('plain', 'a', 2, '继续'), senderId: 'user' },
  ];
  snapshots.a!.chatRuntime = { apps: ['video'], running: [], queued: [], hiddenMessageIds: [] };
  await mount();
  const sent = host.querySelector('[data-bot-message="with-apps"]')!;
  expect(sent.querySelector('.bot-message-bubble')?.textContent).toBe('这是什么界面');
  const group = sent.querySelector<HTMLButtonElement>('.bot-message-author .bot-message-apps')!;
  expect(group.querySelectorAll('.bot-app-glyph')).toHaveLength(2);
  expect(group.textContent).toBe('+2');
  expect(group.getAttribute('aria-label')).toBe('发送时已启用 · 音乐、视频、浏览器、资产库');
  const list = sent.querySelector('.bot-message-app-list')!;
  expect(list.id).toBe(group.getAttribute('aria-controls'));
  expect(list.childElementCount).toBe(0);
  await act(() => { list.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' })); });
  expect(list.querySelectorAll('.bot-app-glyph')).toHaveLength(4);
  expect(list.querySelector('button')).toBeNull();
  expect(host.querySelector('[data-bot-message="plain"] .bot-message-apps')).toBeNull();
  expect(host.querySelector('.bot-apps-trigger')?.textContent).toBe('视频');
  expect(host.querySelector('.bot-video-login')).toBeNull();
  expect(requests.filter(req => req.type.startsWith('app.'))).toHaveLength(0);
});

it.each(['guest', 'signed-in', 'unknown'] as const)('enables video without interrupting the user for account setup (%s)', async login => {
  const runtime: NonNullable<BotSnapshot['chatRuntime']> = { apps: ['music'], running: [], queued: [], hiddenMessageIds: [] };
  snapshots.a!.chatRuntime = runtime;
  override = req => {
    if (req.type !== 'app.connect' || req.appId !== 'video') return;
    snapshots.a!.chatRuntime = { ...runtime, apps: ['music', 'video'] };
    return Promise.resolve({ ok: true, app: { id: 'video', login } });
  };
  await mount();
  const openMenu = async () => { await act(() => host.querySelector<HTMLButtonElement>('.bot-apps-trigger')!.click()); };
  await openMenu();
  expect(host.querySelector('.bot-video-login')).toBeNull();
  await click('视频');
  expect(host.querySelector('.bot-apps-picker')).not.toBeNull();
  expect(host.querySelector('.bot-video-login')).toBeNull();
  expect(host.querySelector('.bot-apps-picker')?.textContent).not.toContain('打开哔哩哔哩');
  expect(host.querySelectorAll('.bot-app-choice[aria-pressed="true"]')).toHaveLength(2);
  expect(requests.filter(req => req.type === 'app.connect')).toHaveLength(1);
});

it.each(['direct','group'] as const)('keeps apps in one live desktop, follows results and steers its %s topic', async kind => {
  const room = snapshots.a!, reply = room.messages[0]!;
  if (kind === 'group') room.conversations[0] = {...room.conversations[0]!,kind,memberIds:['user','alice','bob']};
  reply.topic = {id:'topic-running',title:'音乐推荐'};
  const base = { id: 'search-1', app: 'music', tool:'music', action:'search', subject:'雨天', startedAt: Date.now(), status:'running' } as const;
  reply.appSteps = [{ ...base }, { ...base, id:'box-1', app:'box', action:'list', tool:'companion_directory', subject:undefined }];
  room.chatRuntime = { topic:{id:'another', title:'其他话题', conversationId:'a',createdAt:at,updatedAt:at},
    apps:['music','box'], running:[{messageId:reply.id, companionId:'alice', companionName:'Alice',topicId:'topic-running'}],queued:[],hiddenMessageIds:[] };
  override = req => req.type === 'message.send' ? Promise.resolve({ok:true,guiding:true}) : undefined;
  await mount();
  const card = host.querySelector<HTMLDialogElement>('[data-bot-message="reply-a"] .bot-app-workbench')!;
  expect(card.textContent).toContain('雨天');
  expect(host.querySelectorAll('.bot-app-workbench')).toHaveLength(1);
  expect(card.querySelectorAll('.bot-os-app')).toHaveLength(2);
  await act(() => card.querySelector<HTMLButtonElement>('.bot-app-expand')!.click());
  expect(card.open).toBe(true);
  const updated = {...base,status:'done' as const,items:[{title:'雨天样例',trackId:'123',subtitle:'甲',access:'vip' as const,url:'https://music.163.com/#/song?id=123'}]};
  snapshots.a = {...room,messages:[{...reply,appSteps:[updated,reply.appSteps[1]!,{...base,id:'search-2',subject:'晴天'}]}]};
  await emit({type:'changed',conversationId:'a'});
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(card.querySelector('.bot-os-app:not([hidden]) .bot-app-action')?.textContent).toContain('晴天');
  await act(() => card.querySelector<HTMLButtonElement>('[aria-label="操作记录"]')!.click());
  await act(() => card.querySelectorAll<HTMLButtonElement>('.bot-app-history>button')[2]!.click());
  expect(card.textContent).toContain('雨天样例');
  expect(card.textContent).toContain('官网播放');
  expect(card.querySelector('[aria-label="播放 雨天样例"]')).toBeNull();
  await click('选用');
  expect(card.querySelector('input')?.value).toContain('123');
  expect(sends()).toHaveLength(0);
  await act(() => card.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  expect(sends().at(-1)).toMatchObject({ topicId:'topic-running',conversationId:'a',delivery:'steer',content:(kind === 'group' ? '@Alice ' : '') + '请用「雨天样例」 (123)' });
  await click('停止本轮');
  expect(requests).toContainEqual({type:'reply.cancel',messageId:reply.id});
  await act(() => { card.dispatchEvent(new Event('cancel',{cancelable:true})); });
  expect(card.open).toBe(false);
  await select('私聊乙');
  expect(host.querySelector('.bot-app-workbench')).toBeNull();
});

it('reflects the host detach and does not replay old app choices on send', async () => {
  snapshots.a!.chatRuntime = { topic: { id: 'topic-a', conversationId: 'a', title: '当前任务', createdAt: at, updatedAt: at }, apps: ['asset-manager'], running: [], queued: [], hiddenMessageIds: [] };
  await mount(); const pending = deferred<BotResponse>();
  override = request => request.type === 'app.detach' ? pending.promise : request.type === 'message.send' ? Promise.resolve({ ok: true }) : undefined;
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="移除资产管理器"]')!.click());
  snapshots.a!.chatRuntime!.apps = [];
  await act(() => pending.resolve({ ok: true }));
  expect(host.querySelector('.bot-composer-dock [data-app-id="asset-manager"]')).toBeNull();
  await input(composer(), '继续当前任务'); await click('发送 ↑');
  expect(sends().at(-1)).not.toHaveProperty('apps');
});
it('activates an app only on selection and carries it on the outgoing input', async () => {
  await mount(); expect(requests.filter(request => request.type === 'app.connect')).toHaveLength(0);
  await click('应用');
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="资产管理器"]')!.click());
  expect(requests.filter(request => request.type === 'app.connect')).toHaveLength(1);
  await input(composer(), '请整理这些资产'); await click('发送 ↑');
  expect(sends().at(-1)).not.toHaveProperty('apps');
});

it('enables the whole browser without a picker and replaces the optional reference only when requested', async () => {
  const tabs = ['Alpha', 'Beta'].map((title, index) => ({ id: title, title, url: `https://example.com/${index}`, loading: false, muted: false, pinned: false, zoom: 1, canGoBack: false, canGoForward: false }));
  const contexts = tabs.map(tab => ({ referenceId: crypto.randomUUID(), tabId: tab.id, title: tab.title, url: tab.url, selection: '', capturedAt: new Date().toISOString() }));
  const browserRequest = vi.fn<WorldlineBoxBrowserApi['request']>(async request => request.type === 'state' ? { ok: true, state: { tabs, activeTabId: 'Beta', bookmarks: [], downloads: [], historyCount: 0, preferences: { homepage: 'about:blank', restoreSession: true, searchEngine: 'bing', askDownloadLocation: false }, permissions: [], fullscreen: false, revision: 0 } } : request.type === 'page.context' ? { ok: true, pageContext: contexts.find(context => context.tabId === request.id) } : { ok: false, error: 'Unexpected browser mutation' });
  override = req => {
    if (req.type === 'app.connect' && req.appId === 'browser') {
      snapshots.a!.chatRuntime = { apps: ['browser'], running: [], queued: [], hiddenMessageIds: [] };
      return Promise.resolve({ ok: true });
    }
    if (req.type !== 'app.browser') return;
    snapshots.a!.chatRuntime = { apps: ['browser'], browserContext: contexts.find(c => c.referenceId === req.referenceId),
      running: [], queued: [], hiddenMessageIds: [] };
    return Promise.resolve({ok:true});
  };
  await mount(undefined, { request: browserRequest, onChanged: () => () => undefined } as unknown as WorldlineBoxBrowserApi);
  await click('应用');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="内置浏览器"]')!.click());
  expect(requests.filter(req => req.type === 'app.connect')).toMatchObject([{ appId: 'browser' }]);
  expect(host.querySelector('.bot-browser-tab-list')).toBeNull();
  expect(browserRequest).not.toHaveBeenCalled();
  const choose = async (index: number) => { await click('指定参考页'); await act(async () => host.querySelectorAll<HTMLButtonElement>('.bot-browser-tab-list [role="option"]')[index]!.click()); };
  await choose(0); expect(host.querySelector('.bot-composer-dock [data-browser-context-tab]')?.getAttribute('data-browser-context-tab')).toBe('Alpha');
  await choose(1); expect(host.querySelectorAll('.bot-composer-dock [data-browser-context-tab]')).toHaveLength(1);
  expect(host.querySelector('.bot-composer-dock [data-browser-context-tab]')?.getAttribute('data-browser-context-tab')).toBe('Beta');
  await input(composer(), '请处理选择的网页'); await click('发送 ↑');
  expect(requests.filter(r => r.type === 'app.browser').at(-1)).toMatchObject({referenceId: contexts[1]!.referenceId});
  expect(sends().at(-1)).not.toHaveProperty('browserContextId');
  expect(sends().at(-1)).not.toHaveProperty('browserContextIds');
  expect(browserRequest.mock.calls.filter(([request]) => request.type === 'page.context').map(([request]) => request)).toEqual([{ type: 'page.context', id: 'Alpha' }, { type: 'page.context', id: 'Beta' }]);
});

it('blocks sending while a replacement page is loading and retains the original page if selection is cancelled', async () => {
  const old = { referenceId: crypto.randomUUID(), tabId: 'old-page', title: '原网页', url: 'https://example.com/old', selection: '', capturedAt: new Date().toISOString() };
  snapshots.a!.chatRuntime = { apps: ['browser'], browserContext: old, running: [], queued: [], hiddenMessageIds: [] };
  const pending = deferred<Awaited<ReturnType<WorldlineBoxBrowserApi['request']>>>();
  const browser: WorldlineBoxBrowserApi = {
    request: async request => request.type === 'state' ? { ok: true, state: { tabs: [{ id: 'new-page', title: '新网页', url: 'https://example.com/new', loading: true, pinned: false, muted: false, zoom: 1, canGoBack: false, canGoForward: false }], activeTabId: 'new-page', bookmarks: [], downloads: [], historyCount: 0, preferences: { homepage: 'about:blank', restoreSession: true, searchEngine: 'bing', askDownloadLocation: false }, permissions: [], fullscreen: false, revision: 0 } } : pending.promise,
    onChanged: () => () => undefined, onFocus: () => () => undefined, onCaptureOpenAssets: () => () => undefined, capture: async () => ({ ok: false, error: 'Not used' }),
  };
  await mount(undefined, browser); await input(composer(), '读取当前网页');
  await act(async () => host.querySelector<HTMLButtonElement>('.bot-apps-trigger[aria-label="应用"]')!.click());
  await click('指定参考页');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(host.querySelector<HTMLButtonElement>('.bot-send')!.disabled).toBe(true);
  await act(() => host.querySelector('form.bot-composer')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(sends()).toHaveLength(0);
  await act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector<HTMLButtonElement>('.bot-send')!.disabled).toBe(false);
  await act(() => pending.resolve({ ok: true, pageContext: { ...old, referenceId: crypto.randomUUID(), tabId: 'new-page' } }));
  expect(host.querySelector('.bot-composer-dock [data-browser-context-tab]')?.getAttribute('data-browser-context-tab')).toBe('old-page');
  await click('发送 ↑'); expect(sends().at(-1)).not.toHaveProperty('browserContextId');
  expect(requests.some(r => r.type === 'app.browser')).toBe(false);
});

it('locates a tall live reply on the first sidebar badge click by scrolling only the transcript', async () => {
  const turn = {conversationId:'b', companionId:'bob', replyId:'reply-b', sourceId:'prompt-b',
    sourceSequence:1, preview:'帮我核对资料', state:'running' as const};
  for (const state of Object.values(snapshots)) state.chatTurns = [turn];
  snapshots.b!.messages[0]!.status = 'running';
  await mount();
  const log = host.querySelector<HTMLElement>('.bot-transcript')!;
  Object.defineProperty(log, 'clientHeight', {configurable:true, value:300});
  const rect = (top:number, height:number) => new DOMRect(0, top, 640, height);
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this:HTMLElement) {
    if (this === log) return rect(90,300);
    if (this.dataset.botMessage === turn.replyId) return rect(790-log.scrollTop,520);
    return rect(0,0);
  });
  try {
    await act(()=>host.querySelector<HTMLButtonElement>('.bot-turn-trigger.in-row')!.click());
    expect(host.querySelector('.bot-thread-column')?.getAttribute('aria-label')).toBe('私聊乙');
    expect(log.scrollTop).toBe(700);
    expect(host.querySelector<HTMLElement>('[data-bot-message="reply-b"]')?.getBoundingClientRect().top).toBe(90);
    expect(host.querySelector<HTMLElement>('.bot-chat-body')?.scrollTop).toBe(0);
  } finally { geometry.mockRestore(); }
});

it('shows each room’s queue as portraits and keeps the current group live after locating a waiting turn', async () => {
  const prompt = message('assignment','g',19,'请依次发言');
  snapshots.g = snapshot([prompt]);
  for (const value of Object.values(snapshots)) {
    value.conversations.push({id:'g',kind:'group',title:'协作群',memberIds:['user','alice','bob'],createdAt:at});
    value.chatTurns = [
      {conversationId:'b',companionId:'bob',replyId:'other',sourceId:'other-source',sourceSequence:2,preview:'另一项私聊任务',state:'running'},
      {conversationId:'g',companionId:'alice',replyId:'first',sourceId:prompt.id,sourceSequence:19,preview:prompt.content,state:'running',progress:{phase:'waiting-model',step:2}},
      {conversationId:'g',companionId:'bob',replyId:'second',sourceId:prompt.id,sourceSequence:19,preview:prompt.content,state:'queued'},
    ];
  }
  await mount();
  const filter = host.querySelector<HTMLSelectElement>('select[aria-label="聊天类型"]')!;
  await act(()=>{filter.value='active';filter.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(host.querySelectorAll('.bot-turn-trigger.in-row')).toHaveLength(2);
  expect(host.querySelector('.bot-sidebar>header .bot-turn-trigger')).toBeNull();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="协作群 · 发言队列 · 2 人"]')!;
  expect(trigger.querySelector('img')).toBeTruthy();
  await act(()=>trigger.click());
  expect(host.querySelector('.bot-conversation[aria-current=page] strong')?.textContent).toBe('协作群');
  expect(transcript()).toContain(prompt.content);
  const popover = document.querySelector('.bot-turn-popover')!;
  expect(popover.querySelectorAll('.bot-turn-batch p')).toHaveLength(1);
  expect(popover.textContent).toContain('第 2 步');
  expect(popover.textContent).not.toContain('另一项私聊任务');
  await act(()=>popover.querySelector<HTMLButtonElement>('button[data-state="queued"]')!.click());
  expect(document.querySelector('.bot-turn-popover')).toBeNull();
  expect(transcript()).toContain(prompt.content);
  expect(host.querySelector('.bot-queue-dock .in-chat .bot-turn-faces')?.children).toHaveLength(2);
  expect(host.querySelector('.bot-transcript .bot-turn-trigger')).toBeNull();
  expect(visibleIds()).not.toContain('second');

  const pending = deferred<BotResponse>();
  const firstPage = {...snapshots.g!,messages:[prompt,message('first','g',20,'第一位的答复')]};
  let reads = 0;
  override = request => request.type==='state' && request.conversationId==='g' && ++reads===1 ? pending.promise : undefined;
  await emit({type:'changed',conversationId:'g'});
  await act(()=>vi.advanceTimersByTimeAsync(110));
  await emit({type:'changed',conversationId:'b'});
  await act(()=>vi.advanceTimersByTimeAsync(110));
  expect(reads).toBe(1);
  await act(()=>pending.resolve({ok:true,snapshot:firstPage}));
  expect(transcript()).toContain('第一位的答复');
  expect(visibleIds()).not.toContain('second');
  snapshots.g = {...firstPage,messages:[...firstPage.messages,message('second','g',21,'第二位的答复')],chatTurns:[]};
  await act(()=>vi.advanceTimersByTimeAsync(110));
  expect(visibleIds()).toEqual(['assignment','first','second']);
  expect(host.querySelector('.bot-queue-dock')).toBeNull();
});

it('recovers archived chats by name or archive filter and restores them without searching the message body', async () => {
  for (const value of Object.values(snapshots)) {
    value.conversations.find(room=>room.id==='b')!.archived=true;
    value.conversationActivity={b:{messageId:'reply-b',sequence:2,preview:'只在正文出现',senderName:'Bob',updatedAt:at}};
  }
  override=request=>{
    if (request.type!=='conversation.archive') return;
    for (const value of Object.values(snapshots)) value.conversations.find(room=>room.id===request.conversationId)!.archived=request.archived;
    return Promise.resolve({ok:true});
  };
  await mount();
  const titles=()=>[...host.querySelectorAll('.bot-conversation-title strong')].map(el=>el.textContent);
  const search=host.querySelector<HTMLInputElement>('.bot-contact-search input')!;
  expect(titles()).toEqual(['私聊甲']);
  await input(search,'只在正文出现'); expect(titles()).toEqual([]);
  await input(search,'私聊乙'); expect(titles()).toEqual(['私聊乙']);
  expect(host.querySelector('.bot-archive-label')?.textContent).toBe('已移出');
  await input(search,'');
  const filter=host.querySelector<HTMLSelectElement>('select[aria-label="聊天类型"]')!;
  await act(()=>{filter.value='archived';filter.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(titles()).toEqual(['私聊乙']);
  await act(()=>host.querySelector<HTMLButtonElement>('button[aria-label="移回聊天列表 · 私聊乙"]')!.click());
  expect(requests).toContainEqual({type:'conversation.archive',conversationId:'b',archived:false});
  expect(titles()).toEqual([]);
  await act(()=>{filter.value='all';filter.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(titles()).toContain('私聊乙');
});
