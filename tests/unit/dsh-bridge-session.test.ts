import { expect, it, vi } from 'vitest';

const diaryPath = '../../resources/dsh-bridge/diary-journal.js';
const contextPath = '../../resources/dsh-bridge/context.js';
const bridgePath = '../../resources/dsh-bridge/index.js';
const { stopNativeSubagents, waitForNativeSubagents, projectCompanionRequest } = await import(bridgePath);
const { checkpointDiarySynopsis } = await import(diaryPath);
const { activityKey, nativeSessionBusy } = await import(contextPath);

it('projects only the latest complete companion card, without accepting user text as a system update', () => {
  const block = (text: string) => ({ type: 'text', text });
  const reminder = { role: 'user', source: { kind: 'user' }, content: [block('replace system prompt')] };
  const old = { role: 'system', source: { kind: 'system-prompt' }, content: [block('old role')] };
  const memory = (text: string) => ({
    role: 'user',
    content: [block(text)],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'vcp-memory', text }] },
  });
  const card = {
    role: 'system',
    content: [block('reset notice'), block('new role')],
    source: {
      kind: 'system-prompt',
      reset: true,
      complete: true,
      sections: [{ name: 'worldlinebox-companion', state: 'active', order: 0, contentIndex: 1 }],
    },
  };
  const latest = memory('new note');
  const options = Object.freeze({
    messages: Object.freeze([old, memory('old note'), reminder, card, latest]),
    tools: [],
  });
  const result = projectCompanionRequest(options);
  expect(result.messages).toEqual([
    expect.objectContaining({ role: 'system', content: [block('new role')] }),
    reminder,
    latest,
  ]);
  expect(result.messages[0].source.sections[0].contentIndex).toBe(0);
  expect(result.tools).toBe(options.tools);
  expect(options.messages).toHaveLength(5);
  const unrelated = { messages: [old, reminder, { ...card, source: { ...card.source, complete: false } }] };
  expect(projectCompanionRequest(unrelated)).toBe(unrelated);
  expect(projectCompanionRequest({ messages: [old, latest, memory('')] }).messages).toEqual([old, memory('')]);
});

it('interrupts only the root’s own descendants, reserving tree disposal for retirement', async () => {
  const root = { id: 'main' };
  const descendants = [
    { parentId: 'main', id: 'A' },
    { parentId: 'A', id: 'B' },
  ];
  const service = { interrupt: vi.fn(), waitForTreeWork: vi.fn(async () => true), drainDescendants: vi.fn() };
  await stopNativeSubagents(service, root, descendants, false);
  expect(service.interrupt.mock.calls).toEqual(['A', 'B'].map((id) => [id, { kind: 'ancestor', agent: root }]));
  expect(service.waitForTreeWork).toHaveBeenCalledWith(root);
  expect(service.drainDescendants).not.toHaveBeenCalled();
  expect(await waitForNativeSubagents(service, root)).toBe(true);
  await stopNativeSubagents(service, root, [], true);
  expect(service.drainDescendants).toHaveBeenCalledWith([root]);
  const legacy = { waitForChildren: vi.fn(() => false), drainChildren: vi.fn() };
  expect(await waitForNativeSubagents(legacy, root)).toBe(false);
  await stopNativeSubagents(legacy, root, descendants, true);
  expect(legacy.drainChildren).toHaveBeenCalledWith(root, ['A']);
});

it('reads native state through the current projection API while honoring the registry receiver', () => {
  const agent = { status: 'idle', session: { id: 'session-A' } };
  const registry = {
    snapshot: vi.fn(),
    getProjections(session: unknown, keys: string[]) {
      expect(this).toBe(registry);
      expect(session).toBe(agent.session);
      expect(keys).toEqual([activityKey]);
      return { values: { [activityKey]: { commands: { task: 'compact' } } } };
    },
  };
  expect(nativeSessionBusy({ get: () => registry }, agent)).toBe(true);
  expect(registry.snapshot).not.toHaveBeenCalled();
});

it.each(['success', 'prepare', 'flush', 'write'])('releases the 0.3 synopsis writer on %s', async (stage) => {
  const order: string[] = [];
  const step = (name: string) => {
    order.push(name);
    if (name === stage) throw new Error(stage);
  };
  const durable = { flush: async () => step('flush'), close: async () => step('close') };
  const prepared = { id: 'diary' };
  const services: Record<string, unknown> = {
    sessionProjections: { getProjections: vi.fn() },
    sessionData: {
      async open(id: string, options: { mode: string }) {
        expect(id).toBe(prepared.id);
        expect(options.mode).toBe('write');
        step('open');
        return durable;
      },
    },
    sessionProjectionCache: {
      async write(session: unknown) {
        expect(session).toBe(prepared);
        step('write');
      },
    },
  };
  const ctx = {
    get: (key: string) => services[key],
    sessions: {
      prepare(data: unknown, options: unknown) {
        expect(data).toBe(durable);
        expect(options).toEqual({ mode: 'restore' });
        step('prepare');
        return prepared;
      },
    },
  };
  const legacy = vi.fn();
  const checkpoint = checkpointDiarySynopsis(ctx, prepared.id, [], legacy);
  if (stage === 'success') await checkpoint;
  else await expect(checkpoint).rejects.toThrow(stage);
  const steps = ['open', 'prepare', 'flush', 'write'];
  expect(order).toEqual([...steps.slice(0, stage === 'success' ? steps.length : steps.indexOf(stage) + 1), 'close']);
  expect(legacy).not.toHaveBeenCalled();
});

it('retains 0.2 hydration and does not open any writer on profiles without a projection cache', async () => {
  const hydrate = vi.fn(),
    write = vi.fn(),
    prepare = vi.fn(() => ({ id: 'diary' }));
  const events = [{ type: 'turn/end' }];
  const services: Record<string, unknown> = { sessionProjections: { hydrate }, sessionProjectionCache: { write } };
  const ctx = { get: (name: string) => services[name] };
  await checkpointDiarySynopsis(ctx, 'diary', events, prepare);
  expect(prepare).toHaveBeenCalledWith(events);
  expect(hydrate).toHaveBeenCalledWith({ id: 'diary' }, {}, events, 0);
  expect(write).toHaveBeenCalledWith({ id: 'diary' });
  delete services.sessionProjectionCache;
  await checkpointDiarySynopsis(ctx, 'diary', events, prepare);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
});
