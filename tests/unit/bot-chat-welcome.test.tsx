// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotChatWelcomeHint } from '../../src/renderer/companion-bot/BotChatWelcomeHint';
import type { DshLauncherState } from '../../src/shared/dsh-launcher';
import { botUiSharedLauncher } from '../fixtures/bot-ui-shared-launcher';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root, state: DshLauncherState;
const openLauncher = vi.fn(), openSettings = vi.fn();
const getConfig = vi.fn();
const ready = { ok: true, value: { model: 'fixture', hasKey: true, apiFormat: 'openai_chat' } };
beforeEach(async () => {
  const fixture = await botUiSharedLauncher().request({ type: 'state' });
  if (!fixture.ok || !fixture.state) throw Error('Missing fixture');
  state = fixture.state;
  state.instances[0]!.status = 'running';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('worldlinebox', { llm: { getConfig: getConfig.mockResolvedValue(ready) } });
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function render(extra: Partial<ComponentProps<typeof BotChatWelcomeHint>> = {}) {
  await act(async () => root.render(<BotChatWelcomeHint zh active direct drafting={false} state={state}
    onOpenLauncher={openLauncher} onOpenSettings={openSettings} {...extra} />));
}

it('guides installation, binding and startup in order without querying a provider', async () => {
  await render({ state: { ...state, runtimes: [], instances: [] } });
  expect(host.textContent).toContain('获取运行版本');
  host.querySelector('button')!.click();
  expect(openLauncher).toHaveBeenCalledOnce();
  await render({ state: { ...state, instances: [] } });
  expect(host.textContent).toContain('配置 DSH');
  state.instances[0]!.status = 'stopped';
  await render();
  expect(host.textContent).toContain('DSH 未启动');
  state.instances[0]!.status = 'running';
  state.executionReadiness = { instanceId: state.instances[0]!.id, status: 'warming', updatedAt: '' };
  await render();
  expect(host.textContent).toContain('先写好消息');
  expect(getConfig).not.toHaveBeenCalled();
});

it('links to global model settings for a missing credential and checks again on return', async () => {
  getConfig.mockResolvedValueOnce({ ok: true, value: { ...ready.value, hasKey: false } });
  await render();
  expect(host.textContent).toContain('API 密钥');
  host.querySelector('button')!.click();
  expect(openSettings).toHaveBeenCalledOnce();
  await render({ active: false });
  expect(host.textContent).toBe('');
  await render();
  expect(host.textContent).toContain('编辑后再发送');
  await render({ drafting: true });
  expect(host.textContent).toContain('Shift + Enter');
  await render({ direct: false });
  expect(host.textContent).toContain('@');
  expect(getConfig).toHaveBeenCalledTimes(2);
});

it('ignores a late settings read from a covered view and handles an incompatible model in English', async () => {
  let resolve!: (result: typeof ready) => void;
  getConfig.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render();
  await render({ active: false });
  getConfig.mockResolvedValueOnce({ ok: true, value: { ...ready.value, apiFormat: 'other' } });
  await render({ zh: false });
  await act(async () => resolve(ready));
  expect(host.textContent).toContain('OpenAI Chat Completions');
  expect(host.querySelector('button')?.textContent).toContain('Model settings');
});

it('keeps starter guidance on a failed read instead of presenting an incorrect setup warning', async () => {
  getConfig.mockRejectedValueOnce(Error('Fixture unavailable'));
  await render();
  expect(host.textContent).toContain('开场白');
  expect(host.querySelector('button')).toBeNull();
});
