import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BotMemoryService, type BotMemoryChat, type BotMemoryOptions } from '../../src/main/companion-bot/memory-service';
import { listenOnLoopback } from '../helpers/listen-on-loopback';

const scope = { companionId: 'owner', conversationId: 'one', securityDomainId: 'one' };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
async function endpoint(model: string) {
  const received: { authorization?: string; model: string; text: string }[] = [];
  const cancelled = vi.fn();
  const server = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw), text = body.messages[0].content;
    received.push({ authorization: request.headers.authorization, model: body.model, text });
    if (text === 'in flight') { response.on('close', cancelled); return; }
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ack' } }] }));
  });
  await listenOnLoopback(server);
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing local fixture');
  return { received, cancelled, chat: { model, apiKey: 'secret-' + model, baseUrl: 'http://127.0.0.1:' + address.port } };
}

type Session = Parameters<NonNullable<BotMemoryOptions['createSession']>>[0];
const summarize = (session: Session, text: string, key = session.env.CHAT_API_KEY) =>
  fetch(session.env.CHAT_API_URL + '/v1/chat/completions', { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { authorization: 'Bearer ' + key }, body: JSON.stringify({ messages: [{ role: 'user', content: text }] }) });
async function fixture(chat: () => Promise<BotMemoryChat>, onRequest?: (session: Session, operation: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-memory-configuration-'));
  const workers: (Session & { close: ReturnType<typeof vi.fn> })[] = [];
  const memory = new BotMemoryService({ root, chat, maxActiveDomains: 1,
    runtime: async () => ({ nodePath: process.execPath, packageRoot: path.resolve('resources/vcp-memory') }),
    embedding: async () => ({ model: 'builtin', dimension: 64, modelSignature: 'fixture-v1', apiKey: 'local',
      baseUrl: 'http://127.0.0.1:9/document', queryBaseUrl: 'http://127.0.0.1:9/query' }),
    createSession(session) {
      const worker = { ...session, close: vi.fn(async () => undefined),
        async request(operation: string) { await onRequest?.(session, operation); return {}; } };
      workers.push(worker); return worker;
    },
  });
  cleanup.push(async () => { await memory.close(); await rm(root, { recursive: true, force: true }); });
  return { workers, memory };
}

it('revokes idle and in-flight summary access, including a credential rotation at the same URL', async () => {
  const a = await endpoint('alpha'), b = await endpoint('beta');
  let selected = a.chat;
  const { memory, workers } = await fixture(async () => selected);
  await memory.warm(scope);
  const old = workers[0]!;
  expect(JSON.stringify(old.env)).not.toContain(a.chat.apiKey);
  expect((await summarize(old, 'unauthorized', 'wrong')).status).toBe(401);
  const pending = summarize(old, 'in flight').then(result => result.ok, () => false);
  await vi.waitFor(() => expect(a.received).toHaveLength(1));
  selected = b.chat;
  memory.configurationChanged();
  expect(memory.isWarm(scope)).toBe(false);
  expect(await pending).toBe(false);
  await vi.waitFor(() => expect(a.cancelled).toHaveBeenCalledOnce());
  await expect(summarize(old, 'new body')).rejects.toThrow();
  await memory.warm(scope);
  const next = workers[1]!;
  expect(next.home).toBe(old.home);
  expect((await summarize(next, 'B only')).ok).toBe(true);
  selected = { ...b.chat, apiKey: 'secret-rotated' };
  memory.configurationChanged();
  await memory.warm(scope);
  await expect(summarize(next, 'new account')).rejects.toThrow();
  const rotated = workers[2]!;
  expect((await summarize(rotated, 'rotated')).ok).toBe(true);
  expect(a.received.map(row => row.text)).toEqual(['in flight']);
  expect(b.received).toEqual([
    { model: 'beta', authorization: 'Bearer secret-beta', text: 'B only' },
    { model: 'beta', authorization: 'Bearer secret-rotated', text: 'rotated' },
  ]);
  expect(await readFile(path.join(old.home, 'config.json'), 'utf8')).not.toMatch(/secret-|127\.0\.0\.1/u);
});

it.each(['delete', 'remove key'] as const)('never falls back to an old account after %s', async action => {
  const a = await endpoint('alpha');
  let enabled = true;
  const { memory, workers } = await fixture(async () => {
    if (enabled) return a.chat;
    if (action === 'delete') throw Error('Profile missing');
    return { ...a.chat, apiKey: '' };
  });
  await memory.warm(scope);
  enabled = false;
  memory.configurationChanged();
  if (action === 'delete') await expect(memory.status(scope)).rejects.toMatchObject({ code: 'MEMORY_PROVIDER_UNAVAILABLE' });
  else {
    await memory.warm(scope);
    for (const key of ['CHAT_API_URL', 'CHAT_API_KEY', 'CHAT_MODEL']) expect(workers[1]!.env).not.toHaveProperty(key);
  }
  await expect(summarize(workers[0]!, 'private')).rejects.toThrow();
  expect(a.received).toEqual([]);
});

it('discards credentials resolved across a switch and re-admits work waiting for a domain slot', async () => {
  const a = await endpoint('alpha'), b = await endpoint('beta');
  const loading = gate(), late = gate();
  let selected = a.chat;
  const { memory, workers } = await fixture(async () => {
    const snapshot = selected;
    if (snapshot === a.chat) { loading.release(); await late.wait; }
    return snapshot;
  });
  const warm = memory.warm(scope);
  await loading.wait;
  const queued = memory.status({ ...scope, securityDomainId: 'other' });
  selected = b.chat;
  memory.configurationChanged();
  late.release();
  await Promise.all([warm, queued]);
  expect(workers.map(worker => worker.env.CHAT_MODEL)).toEqual(['beta', 'beta']);
  expect(workers[0]!.close).toHaveBeenCalledOnce();
});

it('closes a worker still activating and never replays an admitted write across the switch', async () => {
  const a = await endpoint('alpha'), b = await endpoint('beta');
  let selected = a.chat;
  const verifying = gate(), writing = gate(), late = gate();
  const writes: string[] = [];
  const { memory, workers } = await fixture(async () => selected, async (session, operation) => {
    if (session.env.CHAT_MODEL === 'alpha' && operation === 'doctor') { verifying.release(); await late.wait; }
    if (operation === 'bot.remember') { writes.push(session.env.CHAT_MODEL!); writing.release(); await late.wait; }
  });
  const warm = memory.warm(scope);
  await verifying.wait;
  selected = b.chat; memory.configurationChanged();
  await warm;
  expect(workers[0]!.close).toHaveBeenCalledOnce();
  const write = memory.remember(scope, { sourceEventId: 'event', content: 'do not duplicate' });
  await writing.wait;
  const queued = memory.status(scope);
  selected = a.chat; memory.configurationChanged();
  late.release();
  await expect(write).rejects.toMatchObject({ code: 'MEMORY_CONFIGURATION_CHANGED' });
  await queued;
  expect(writes).toEqual(['beta']);
  expect(workers.map(worker => worker.env.CHAT_MODEL)).toEqual(['alpha', 'beta', 'alpha']);
});
