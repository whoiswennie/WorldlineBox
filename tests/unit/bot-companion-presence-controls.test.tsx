// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BotCompanionPresence } from '../../src/renderer/companion-bot/BotCompanionPresence';
import { BotMeetingObservations, BotMeetingSession } from '../../src/renderer/companion-bot/call-pet';
import type { BotMediaRequest, BotMediaResponse, BotPresenceActivity, BotPresenceStatus, WorldlineBoxBotMediaApi } from '../../src/shared/companion-bot-media';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanup: (() => void)[] = [];
afterEach(async () => {
  await act(() => { cleanup.splice(0).forEach(run => run()); });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(failLive = false, unsupportedLoopback = false) {
  const controls = document.createElement('div'), status = document.createElement('div'), host = document.createElement('div');
  const root = createRoot(host);
  const requests: BotMediaRequest[] = [];
  const tracks: { enabled: boolean; stop: ReturnType<typeof vi.fn> }[] = [];
  const displayMedia = vi.fn(async (constraints: DisplayMediaStreamOptions) => {
    expect(constraints.video).toBeTruthy();
    if (unsupportedLoopback && constraints.audio) throw new DOMException('Loopback unavailable','NotSupportedError');
    if (failLive && tracks.length) throw Error('Screen permission denied');
    const video = { enabled: true, stop: vi.fn(), addEventListener: vi.fn() };
    tracks.push(video);
    return { getAudioTracks: () => [], getTracks: () => [video], getVideoTracks: () => [video] };
  });
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: displayMedia } });
  cleanup.push(() => {
    root.unmount();
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  });
  let presence: BotPresenceStatus = { capture: 'screen', cycle: 1, vision: true, thinking: false };
  const request = async (input: BotMediaRequest): Promise<BotMediaResponse> => {
    requests.push(input);
    if (input.type === 'desktop.presence.start') presence = { capture: 'screen', cycle: 1, vision: true, thinking: false,
      daily: input.energy === 'daily' ? { pending: 2, organized: 3 } : undefined };
    return { ok: true, presence };
  };
  let receive: ((activity: BotPresenceActivity) => void) | undefined;
  const api: WorldlineBoxBotMediaApi = { request, getDroppedFilePaths: () => [],
    onPresenceActivity: listen => { receive = listen; return () => { receive = undefined; }; } };
  const openObservations = vi.fn();
  await act(() => root.render(<BotMeetingSession.Provider value={crypto.randomUUID()}><BotMeetingObservations.Provider value={openObservations}>
    <BotCompanionPresence api={api} conversationId="room" surface="pet" petName="哈灵" meeting zh
      controlsTarget={controls} statusTarget={status} onStarted={() => undefined} />
  </BotMeetingObservations.Provider></BotMeetingSession.Provider>));
  const select = controls.querySelector<HTMLButtonElement>('[role=combobox]')!;
  const start = () => act(() => controls.querySelector<HTMLButtonElement>('.bot-presence-settings > button')!.click());
  const change = async (value: string) => {
    await act(() => select.click());
    await act(() => controls.querySelector<HTMLButtonElement>(`[role=option][id$="${value}"]`)!.click());
  };
  const update = (fields: Partial<BotPresenceStatus>) => act(() => {
    const scope = requests.findLast(req => req.type === 'desktop.presence.start')!;
    presence = { ...presence, ...fields, cycle: presence.cycle + 1 };
    receive?.({ ...scope, status: presence });
  });
  return { controls, status, requests, tracks, displayMedia, select, start, change, update, motion: () => update({capture:'video'}), openObservations };
}

it('requests only the shared display and its system audio in both modes and releases the old stream before switching', async () => {
  const ui = await mount();
  expect(ui.select.textContent).toBe('朝夕相伴');
  await act(() => ui.select.click());
  expect([...ui.controls.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual(['朝夕相伴', '此刻同频']);
  await act(() => { ui.select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(ui.select.getAttribute('aria-expanded')).toBe('false');
  await ui.start();
  expect(ui.displayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: true }));
  expect(ui.tracks[0]?.enabled).toBe(false);
  expect(ui.controls.textContent).toContain('今日已出稿 3 批 · 未出稿 2 批');
  expect(ui.status.textContent).not.toMatch(/出稿|观察记录/);
  expect(ui.status.querySelectorAll('[role=status] svg')).toHaveLength(1);
  await act(() => ui.select.click());
  await ui.update({ screenshot: 'capturing' });
  expect(ui.select.getAttribute('aria-expanded')).toBe('true');
  await act(() => ui.controls.querySelector<HTMLButtonElement>('[role=option][id$="live"]')!.click());
  expect(ui.select.textContent).toBe('此刻同频');
  expect(ui.tracks[0]?.stop).toHaveBeenCalledTimes(1);
  expect(ui.displayMedia).toHaveBeenLastCalledWith(expect.objectContaining({ audio: true }));
  expect(ui.requests.filter(req => req.type !== 'desktop.presence.status').map(req => req.type)).toEqual([
    'desktop.presence.start', 'desktop.presence.remember', 'desktop.cancel', 'desktop.presence.start', 'desktop.presence.remember',
  ]);
  expect(ui.status.textContent).not.toContain('未出稿');
  expect(ui.controls.textContent).toContain('查看心跳事件线');
  await act(() => ui.status.querySelector<HTMLButtonElement>('button[aria-label="结束陪伴"]')!.click());
  expect(ui.tracks[1]?.stop).toHaveBeenCalledTimes(1);
  expect(ui.requests.slice(-2).map(req => req.type)).toEqual(['desktop.presence.forget', 'desktop.cancel']);
});

it('keeps the records entry in settings before, during and after collection', async () => {
  const ui = await mount();
  const entry = (root:Element) => [...root.querySelectorAll('button')].find(button => button.textContent === '观察记录')!;
  await act(() => entry(ui.controls).click());
  expect(ui.displayMedia).not.toHaveBeenCalled();
  await ui.start();
  expect(entry(ui.status)).toBeUndefined();
  await act(() => entry(ui.controls).click());
  expect(ui.tracks[0]!.stop).not.toHaveBeenCalled();
  await act(() => ui.status.querySelector<HTMLButtonElement>('button[aria-label="结束陪伴"]')!.click());
  await act(() => entry(ui.controls).click());
  expect(ui.openObservations).toHaveBeenCalledTimes(3);
  expect(ui.displayMedia).toHaveBeenCalledOnce();
});

it('keeps daily activity icon-only and labels it for assistive technology', async () => {
  const ui = await mount();
  await ui.start();
  const check = (id: string, label: string) => {
    expect(ui.status.textContent).toBe('');
    const activity = ui.status.querySelector('[role=status]');
    expect(activity?.querySelectorAll('svg')).toHaveLength(1);
    expect(activity?.getAttribute('data-activity')).toBe(id);
    expect(activity?.getAttribute('aria-label')).toBe(label);
  };
  check('waiting', '等待下次截图');
  await ui.update({ screenshot: 'capturing' }); check('capturing', '正在截图');
  await ui.update({ screenshot: 'just-captured' }); check('just-captured', '刚刚已截图');
  await ui.update({ screenshot: undefined, waitingForPartner: true }); check('chat', '观察暂停 · 等待交流结束');
  await act(() => ui.status.querySelector<HTMLButtonElement>('button[aria-label="暂停陪伴"]')!.click());
  check('paused', '陪伴已暂停');
  await ui.change('live');
  expect(ui.status.textContent).toContain('陪伴已暂停');
});

it('shows one icon and one current message in live mode through capture, preparation, chat and pause', async () => {
  const ui = await mount();
  await ui.change('live');
  await ui.start();
  const check = (message: string) => {
    expect(ui.status.querySelectorAll('[role=status] svg')).toHaveLength(1);
    expect(ui.status.querySelectorAll('[data-activity]')).toHaveLength(1);
    expect(ui.status.querySelector('[data-activity]')?.textContent).toBe(message);
    expect(ui.status.textContent).not.toMatch(/出稿|观察记录/);
  };
  check('我在旁边陪你，这会儿没看屏幕');
  await ui.update({ screenshot: 'capturing' }); check('让我截一张，记住这一刻');
  await ui.update({ screenshot: 'just-captured', phase: 'preparing' }); check('截好啦，刚才的画面我留住了');
  await ui.update({ screenshot: undefined }); check('我在整理刚才看到的画面');
  await ui.update({ waitingForPartner: true }); check('哈灵正专心和你聊天，先不看屏幕');
  await act(() => ui.status.querySelector<HTMLButtonElement>('button[aria-label="暂停陪伴"]')!.click());
  check('陪伴已暂停');
  expect(ui.requests.some(req => req.type === 'desktop.presence.forget')).toBe(true);
});

it('shows the capture error and cancels both scopes when a switch cannot obtain the new stream', async () => {
  const ui = await mount(true);
  await ui.start();
  await ui.change('live');
  expect(ui.status.querySelector('[role="alert"]')?.textContent).toContain('Screen permission denied');
  expect(ui.tracks[0]?.stop).toHaveBeenCalledTimes(1);
  expect(ui.requests.filter(req => req.type === 'desktop.cancel')).toHaveLength(2);
  expect(ui.status.querySelector('.bot-presence-status')).toBeNull();
  expect(ui.controls.textContent).toContain('开始陪伴');
});

it('reuses the authorized meeting for visual capture when the device cannot provide loopback audio', async () => {
  const ui = await mount(false,true); await ui.start();
  expect(ui.displayMedia.mock.calls.map(([constraints]) => constraints.audio)).toEqual([true,false]);
  expect(ui.requests.filter(request => request.type === 'desktop.presence.visual-fallback')).toHaveLength(1);
  expect(ui.controls.textContent).toContain('当前共享没有电脑音轨');
  expect(ui.tracks[0]?.enabled).toBe(false);
});

it('stops the old tracks on a mode switch and admits the authorized tail before cancelling its scope', async () => {
  const started = vi.fn(), stopped = vi.fn();
  class Recorder {
    static isTypeSupported() { return true; }
    state = 'inactive';
    onstart?: () => void;
    onstop?: () => void;
    ondataavailable?: (event: { data: Blob }) => void;
    start() {
      started();
      this.state = 'recording';
      this.onstart?.();
    }
    stop() {
      stopped();
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([new Uint8Array(64)]) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder);
  const ui = await mount();
  await ui.start();
  await ui.motion();
  expect(started).toHaveBeenCalledTimes(1);
  expect(ui.tracks[0]?.enabled).toBe(true);
  expect(ui.status.querySelector('[data-activity="recording"]')).not.toBeNull();
  await ui.change('live');
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(ui.status.querySelector('[data-activity="recording"]')).toBeNull();
  expect(ui.tracks[0]?.stop).toHaveBeenCalledTimes(1);
  const saved = ui.requests.findIndex(req => req.type === 'desktop.presence.clip');
  expect(saved).toBeGreaterThan(0);
  expect(saved).toBeLessThan(ui.requests.findIndex(req => req.type === 'desktop.cancel'));
});
