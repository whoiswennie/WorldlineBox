import { expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';

it('only projects a diary page when its own tool result remains in the native context', async () => {
  const bridgePath = '../../resources/dsh-bridge/index.js', { projectDiaryFrames } = await import(bridgePath);
  const page = { marker: 'selected-page', text: 'private page', images: [{ name: 'frame.jpg', data: 'frame-bytes' }] };
  const frames = new Map([['journal', { marker: 'original', text: 'original input', images: [], page }]]);
  const compacted = { messages: [{ role: 'user', content: 'summarize the previous turn' }] };
  expect(projectDiaryFrames(compacted, 'journal', frames)).toBe(compacted);
  const current = { messages: [{ role: 'toolResult', content: [{ type: 'text', text: page.marker }] }] };
  expect(projectDiaryFrames(current, 'another-session', frames)).toBe(current);
  expect(projectDiaryFrames(current, 'journal', frames).messages[0].content).toHaveLength(2);
  expect(current.messages[0]!.content).toHaveLength(1);
  const anchor = { role: 'user', content: '[worldlinebox-diary-frame:journal:completed]' };
  expect(() => projectDiaryFrames({ messages: [anchor] }, 'journal', new Map())).toThrow('restored');
  const ended = { role: 'assistant', content: [{ type: 'text', text: '我看到你的进展了。' }], stopReason: 'stop' };
  const old = projectDiaryFrames({ messages: [anchor, ended] }, 'journal', new Map());
  expect(old.messages[0].content).toEqual([{ type: 'text', text: '先前的一次陪伴观察已结束。' }]);
  expect(old.messages[1]).toBe(ended);
});

it('registers the companion preset during direct CLI startup even without a Host token', async () => {
  const previous = process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN;
  delete process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN;
  const list = vi.fn(async () => [{ id: 'worldlinebox-companion-v2' }]), effect = vi.fn();
  try {
    const bridgePath = '../../resources/dsh-bridge/index.js', bridge = await import(bridgePath);
    await bridge.apply({ agentPresets: { list }, effect, on: vi.fn() });
    expect(list).toHaveBeenCalledOnce(); expect(effect).toHaveBeenCalledOnce();
  } finally { if (previous !== undefined) process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN = previous; }
});

it('recovers only missing ephemeral Workbench routes using an actually registered native default', async () => {
  const bridgePath = '../../resources/dsh-bridge/index.js', bridge = await import(bridgePath);
  const select = vi.fn(), fallback = { provider: 'native', model: 'configured-native-model' };
  let current = { provider: 'worldlinebox-bot-old', model: 'old' }, providers = [{ id: 'native' }];
  const ctx = { llm: { listProviders: () => providers }, get: () => ({ currentSelection: () => fallback }) };
  const agent = { model: { current: () => current, select } };
  bridge.restoreWorkbenchModel(ctx, agent); expect(select).toHaveBeenCalledExactlyOnceWith(fallback);
  select.mockClear(); providers.push({ id: current.provider }); bridge.restoreWorkbenchModel(ctx, agent); expect(select).not.toHaveBeenCalled();
  providers = []; bridge.restoreWorkbenchModel(ctx, agent); expect(select).not.toHaveBeenCalled();
  current = { provider: 'user-selected-provider', model: 'manual' }; providers = [{ id: 'native' }];
  bridge.restoreWorkbenchModel(ctx, agent); expect(select).not.toHaveBeenCalled();
});

it.each([false, true])('discovers the 0.4 companion scope with getAll even when a plugin defines schemas (%s)', async extraMethod => {
  const previous = process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN, token = 'c'.repeat(64);
  process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN = token;
  const disposers: Array<() => unknown> = [], created: string[] = [];
  let port = 0;
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(((value: string | Uint8Array) => {
    const match = /^WORLDLINEBOX_DSH_BRIDGE_READY (\d+)/u.exec(String(value)); if (match) port = Number(match[1]); return true;
  }) as typeof process.stdout.write);
  const agent = { status: 'idle', session: { id: 'discovery', seq: 0 }, ctx: { get: () => undefined } };
  const readTools = vi.fn(() => [{ name: 'actual_scoped_tool', parameters: { private: true } }]);
  const schemas = vi.fn(() => []);
  const ctx = { loader: { await: async () => undefined }, tools: { guard: () => () => undefined, getAll: readTools, ...(extraMethod && { schemas }) },
    workspaceRegistry: {}, agents: { get: () => agent }, agentPresets: { defaultId: 'standard', list: async () => [{ id: 'standard' }, { id: 'worldlinebox-companion-v2' }] },
    get: () => undefined, on: vi.fn(), effect: (callback: () => (() => unknown)) => disposers.push(callback()),
    sessionController: { create: async (input: { sessionId: string; agentPreset: string }) => { expect(input.agentPreset).toBe('worldlinebox-companion-v2'); created.push(input.sessionId); return { sessionId: input.sessionId }; },
      resolveAgent: async () => ({ agent }) } };
  try {
    const bridgePath = '../../resources/dsh-bridge/index.js', bridge = await import(bridgePath); await bridge.apply(ctx); output.mockRestore();
    const query = () => fetch(`http://127.0.0.1:${port}/capabilities`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'discovery', cwd: tmpdir(), companion: true, query: { kind: 'summary' } }) });
    const first = await query(); expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ preset: 'worldlinebox-companion-v2', effective: { toolCount: 1 }, tools: [], scope: { kind: 'companion-worker', pending: false } });
    expect(readTools).toHaveBeenCalledWith(agent);
    expect(schemas).not.toHaveBeenCalled();
    expect((await query()).status).toBe(200); expect(created).toHaveLength(1);
  } finally {
    output.mockRestore(); for (const dispose of disposers.reverse()) await dispose();
    if (previous === undefined) delete process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN; else process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN = previous;
  }
});
