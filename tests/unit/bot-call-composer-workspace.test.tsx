// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { botUiSharedLauncher } from '../fixtures/bot-ui-shared-launcher';
import { BotWorkspace } from '../../src/renderer/companion-bot/BotWorkspace';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { BotRequest, BotResponse, BotSnapshot } from '../../src/shared/companion-bot';
import type { BotMediaRef } from '../../src/shared/companion-bot-media';
import type { BotPushToTalkTarget, useBotPushToTalk } from '../../src/renderer/companion-bot/useBotPushToTalk';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const call = vi.hoisted(() => ({
  target: undefined as undefined | (() => BotPushToTalkTarget | undefined),
  noop: () => undefined,
}));
vi.mock('../../src/renderer/companion-bot/useBotPushToTalk', () => ({ useBotPushToTalk: (...[, , pick]: Parameters<typeof useBotPushToTalk>) => {
  call.target = pick;
  return { recording: false, pending: 0 };
} }));
vi.mock('../../src/renderer/companion-bot/BotLive2DStage', () => ({ BotLive2DStage: () => null }));
const at = '2026-11-05T00:00:00Z';
const file: BotMediaRef = { id: 'pending-file', name: '待发送文档.txt', kind: 'file', mimeType: 'text/plain', size: 12, url: 'worldlinebox://bot-media/public/pending-file' };
const sticker: BotMediaRef = { id: 'selected-sticker', name: '鲸鱼表情包', kind: 'sticker', mimeType: 'image/webp', size: 12, url: 'worldlinebox://bot-media/public/selected-sticker' };
let root: Root | undefined, host: HTMLDivElement, requests: BotRequest[], snapshot: BotSnapshot;
let respond: (request: BotRequest) => BotResponse | Promise<BotResponse> | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }); vi.clearAllMocks(); localStorage.clear(); requests = []; respond = () => undefined;
  snapshot = { companions: [{ id: 'alice', name: 'Alice', persona: '', createdAt: at }], conversations: [{ id: 'room', kind: 'direct', title: 'Alice', memberIds: ['user', 'alice'], createdAt: at }], messages: [], tasks: [], hasMore: false,
    runtime: { engine: 'dsh-native', memory: 'vcp-memory', embedding: 'bundled', activeLanes: 1, ready: true, dataRoot: 'isolated-test' } };
  vi.stubGlobal('Audio', class { loop = false; volume = 0; muted = false; play = async () => undefined; pause() {} removeAttribute() {} load() {} });
});
afterEach(async () => { await act(() => root?.unmount()); root = undefined; host?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });
async function mount(imported: BotMediaRef[] = [file]) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const api = { async request(input: BotRequest): Promise<BotResponse> {
    requests.push(input); const custom = respond(input); if (custom) return custom;
    if (input.type === 'call.open') return { ok: true, conversationId: 'meeting', snapshot: { ...snapshot, messages: [] } };
    if (input.type === 'state') return { ok: true, snapshot };
    return { ok: true, replyMessageIds: ['original-reply'] };
  }, onEvent: () => () => undefined };
  const mediaApi = { getDroppedFilePaths: (files: File[]) => files.map(item => item.name), async request(input: { type: string }) {
    if (input.type === 'files.pick' || input.type === 'files.import') return { ok: true, media: imported };
    if (input.type === 'packs.list') return { ok: true, packs: [{ id: 'whale', name: '鲸鱼', builtin: true, count: 1 }] };
    return { ok: true, media: [sticker] };
  } };
  await act(async () => root!.render(<LocaleProvider initialPreference="zh-CN"><BotWorkspace launcherApi={botUiSharedLauncher()} api={api} mediaApi={mediaApi} onOpenSettings={call.noop} /></LocaleProvider>));
}
const input = () => document.querySelector<HTMLTextAreaElement>('.bot-composer textarea')!;
async function type(value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value); input().dispatchEvent(new Event('input', { bubbles: true })); }); }
async function click(label: string, scope: ParentNode = document) {
  const target = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)!;
  expect(target, label).toBeDefined(); await act(async () => target.click());
}
async function connect() { await act(async () => host.querySelector<HTMLButtonElement>('.bot-call-entry')!.click()); await click('接通'); }
const sends = () => requests.filter((request): request is Extract<BotRequest, { type: 'message.send' }> => request.type === 'message.send');

it('keeps private-chat drafts separate and retries a failed meeting attachment send with the same intent', async () => {
  let fail = true; respond = input => input.type === 'message.send' && fail ? { ok: false, error: '会面暂未受理' } : undefined;
  await mount(); await type('普通私聊草稿'); await connect();
  expect(host.querySelector('.bot-composer')).toBeNull();
  await click('展开会面输入'); expect(input().value).toBe('');
  await type('会面消息'); await click('添加文件');
  await click('发送 ↑'); const original = sends()[0]!;
  expect(original).toMatchObject({ conversationId: 'meeting', content: '会面消息', attachmentIds: [file.id] });
  expect(document.querySelector('.bot-call-send-error p')?.textContent).toBe('会面暂未受理');
  expect(document.querySelector('.bot-call-send-error')?.textContent).toContain('错误详情');
  expect(input().value).toBe('会面消息');
  fail = false; await click('发送 ↑');
  expect(sends()).toHaveLength(2); expect(sends()[1]).toEqual(original);
  expect(input().value).toBe('');
  await type('下次会面草稿'); await click('挂断');
  expect(input().value).toBe('普通私聊草稿');
  await connect(); expect(input().value).toBe('下次会面草稿');
});

it('sends the local voice transcript to the meeting and leaves typed text and attachments intact', async () => {
  await mount(); await connect(); await click('展开会面输入');
  await type('稍后再发的草稿'); await click('添加文件');
  await act(async () => { await call.target!()!.send('语音识别内容', 'voice-receipt'); });
  expect(sends()[0]).toMatchObject({ type: 'message.send', conversationId: 'meeting', content: '语音识别内容', requestId: 'voice-receipt', delivery: 'steer' });
  expect(requests.some(request => request.type === 'call.interrupt')).toBe(false);
  expect(sends()[0]?.attachmentIds).toBeUndefined(); expect(input().value).toBe('稍后再发的草稿');
  expect(document.querySelector('.bot-call-composer-host')?.textContent).toContain(file.name);
});

it('adds both typed and spoken follow-ups to a pending meeting reply without stopping it', async () => {
  snapshot.chatRuntime = { topic:{ id:'painting', conversationId:'meeting', title:'画图', createdAt:at, updatedAt:at },
    running:[{ topicId:'painting', messageId:'original-reply', companionId:'alice', companionName:'Alice' }], queued:[], hiddenMessageIds:[] };
  await mount(); await connect(); await click('展开会面输入');
  await type('先画背景'); await click('发送 ↑');
  await type('加上一辆自行车'); await click('发送 ↑');
  await act(async () => { await call.target!()!.send('用蓝色', 'follow-up'); });
  expect(sends()).toHaveLength(3);
  for (const send of sends()) expect(send).toMatchObject({ topicId:'painting', surface:'call', delivery:'steer' });
  expect(requests.some(request => request.type === 'call.interrupt')).toBe(false);
});

it('binds a held voice gesture to a connected meeting and drops its late transcript after redial', async () => {
  await mount();
  expect(call.target?.()).toBeUndefined();
  await act(async () => host.querySelector<HTMLButtonElement>('.bot-call-entry')!.click());
  expect(call.target?.()).toBeUndefined();
  await click('接通');
  const firstCall = call.target?.();
  expect(firstCall).toBeDefined();
  await click('展开会面输入');
  await click('挂断');
  expect(call.target?.()).toBeUndefined();
  await connect();
  await expect(firstCall!.send('前一次通话迟到的结果', 'old-utterance')).resolves.toMatchObject({ ok: false });
  expect(sends()).toHaveLength(0);
});

it('shows a bounded attachment list, previews images and removes individual files in ordinary chat and meetings', async () => {
  const image: BotMediaRef = { ...sticker, kind: 'file', name: '参考图.webp', previewUrl: 'data:image/webp;base64,AA==' };
  const imports = [image, file, { ...file, id: 'last', name: '最后的会议资料.txt' }];
  await mount(imports);
  for (const meeting of [false, true]) {
    if (meeting) { await connect(); await click('展开会面输入'); }
    await click('添加文件');
    const draft = document.querySelector<HTMLElement>('.bot-draft-attachments')!;
    expect(draft.querySelectorAll('li')).toHaveLength(2);
    await click('查看全部 3 个附件', draft);
    expect(draft.querySelectorAll('li')).toHaveLength(2);
    const explorer = document.querySelector<HTMLElement>('.bot-attachment-explorer')!;
    expect(explorer.querySelectorAll('[role=listitem]')).toHaveLength(3);
    await click('预览 参考图.webp', explorer);
    expect(document.querySelector('.bot-attachment-viewer[aria-label="参考图.webp"]')).not.toBeNull();
    await click('关闭预览');
    await click('移除 最后的会议资料.txt', explorer);
    expect(explorer.textContent).not.toContain('最后的会议资料.txt');
    await click('关闭附件列表', explorer);
    expect(draft.querySelectorAll('li')).toHaveLength(2);
    expect(draft.textContent).not.toContain('最后的会议资料.txt');
  }
});
