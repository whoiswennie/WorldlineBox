// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useBotPushToTalk } from '../../src/renderer/companion-bot/useBotPushToTalk';
import { VoiceRecorder } from '../../src/renderer/companion-bot/voice-recorder';
import { BOT_NO_SPEECH_NOTICE_MS, type BotPushToTalkEvent } from '../../src/shared/companion-push-to-talk';
import type { LocalSpeechResponse } from '../../src/shared/local-speech';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
afterEach(async () => {
  await act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const request = vi.fn<() => Promise<LocalSpeechResponse>>().mockResolvedValue({ ok: true });
  vi.stubGlobal('worldlinebox', { localSpeech: { request } });
  const start = vi.spyOn(VoiceRecorder.prototype, 'start').mockImplementation(async () => ({
    startedAt: 0, finished: Promise.resolve({ seconds: 1, wave: new Uint8Array(64) }),
  }));
  const target = { start: vi.fn(), send: vi.fn().mockResolvedValue({ ok: true }) };
  let receive: (event: BotPushToTalkEvent) => void;
  const subscribe = (listener: typeof receive) => { receive = listener; return () => undefined; };
  let state: ReturnType<typeof useBotPushToTalk>;
  function Test() {
    state = useBotPushToTalk(subscribe, 'meeting', () => target, 'zh-CN');
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(() => root.render(<Test />));
  return { state: () => state, start, request, send: target.send,
    press: () => act(() => receive('press')), release: () => act(() => receive('release')) };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('clears an early release without waiting for microphone access or disturbing the next recording', async () => {
  const ui = await mount();
  let finishStartup!: () => void;
  ui.start.mockImplementationOnce(() => new Promise(resolve => { finishStartup = () => resolve(undefined); }));
  await ui.press();
  expect(ui.state().starting).toBe(true);
  expect(ui.state().recording).toBe(false);
  await ui.release();
  expect(ui.state().pending).toBe(0);
  await ui.press();
  await act(() => finishStartup());
  expect(ui.state().recording).toBe(true);
  expect(ui.state().failure).toBeUndefined();
  expect(ui.request).not.toHaveBeenCalled();
});

it('clears a microphone startup failure even without a release event', async () => {
  const ui = await mount();
  ui.start.mockRejectedValueOnce(Error('当前环境无法录音。'));
  await ui.press();
  expect(ui.state().failure?.message).toBe('当前环境无法录音。');
  expect(ui.state().pending).toBe(0);
  await wait(BOT_NO_SPEECH_NOTICE_MS);
  expect(ui.state().failure).toBeUndefined();
});

it.each(['录音太短，请至少说一句话。', 'Unable to decode audio data'])('expires recording errors without sending anything: %s', async message => {
  const ui = await mount();
  let fail!: (error: Error) => void;
  ui.start.mockResolvedValueOnce({ startedAt: 0, finished: new Promise((_, reject) => { fail = reject; }) });
  await ui.press();
  expect(ui.state().recording).toBe(true);
  await ui.release();
  await act(() => fail(Error(message)));
  expect(ui.state().failure?.message).toBe(message);
  await wait(BOT_NO_SPEECH_NOTICE_MS);
  expect(ui.state().failure).toBeUndefined();
  expect(ui.state().pending).toBe(0);
  expect(ui.request).not.toHaveBeenCalled();
  expect(ui.send).not.toHaveBeenCalled();
});

it('ignores a late recognition error from an older clip and clears the latest error on the next press', async () => {
  const ui = await mount();
  let complete!: (result: LocalSpeechResponse) => void;
  ui.request.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  await ui.press(); await ui.release();
  await ui.press();
  await act(() => complete({ ok: false, error: '旧录音解码失败' }));
  expect(ui.state().failure).toBeUndefined();
  ui.request.mockResolvedValueOnce({ ok: false, error: '识别失败' });
  await ui.release();
  expect(ui.state().failure?.message).toBe('识别失败');
  await ui.press();
  expect(ui.state().failure).toBeUndefined();
  await ui.release();
  expect(ui.state().failure?.message).toContain('没有识别到语音');
  await wait(BOT_NO_SPEECH_NOTICE_MS);
  expect(ui.state().failure).toBeUndefined();
  expect(ui.send).not.toHaveBeenCalled();
});

it('retains the transcript and request id for retry when sending failed', async () => {
  const ui = await mount();
  ui.request.mockResolvedValueOnce({ ok: true, transcript: { text: '你好', engine: 'sensevoice-int8-cpu', audioSeconds: 1 } });
  ui.send.mockResolvedValueOnce({ ok: false, error: '未发送' });
  await ui.press(); await ui.release();
  await wait(BOT_NO_SPEECH_NOTICE_MS * 2);
  expect(ui.state().failure?.message).toBe('未发送');
  await act(() => ui.state().failure!.retry!());
  expect(ui.send).toHaveBeenCalledTimes(2);
  expect(ui.send.mock.calls[1]).toEqual(ui.send.mock.calls[0]);
  expect(ui.state().failure).toBeUndefined();
});
