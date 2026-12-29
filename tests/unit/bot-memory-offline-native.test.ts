import { afterEach, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { BotMemoryService, type BotMemoryOptions } from '../../src/main/companion-bot/memory-service';
import { listenOnLoopback } from '../helpers/listen-on-loopback';

const nodePath = process.env.WORLDLINEBOX_BOT_NODE || path.resolve('resources/portable-tools/win32-x64/node/node.exe');
const staged = path.resolve('.tools/bot-memory-release/vcp-memory');
const native = it.skipIf(!existsSync(nodePath) || !existsSync(path.join(staged, 'node_modules/better-sqlite3')));
const scope = { companionId: 'owner', conversationId: 'direct', securityDomainId: 'direct' };
const original = { id: 'original-1', role: 'user' as const, content: '原文核对 FERN147 北岸集合。', timestamp: 1793614000000 };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture() {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'wlb-src-'));
  cleanup.push(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  // Use current host sources without changing the staged release.
  const packageRoot = path.join(temp, 'package'), root = path.join(temp, 'memory');
  await mkdir(packageRoot);
  await cp(path.resolve('resources/vcp-memory/lib'), path.join(packageRoot, 'lib'), { recursive: true });
  await copyFile(path.join(staged, 'package.json'), path.join(packageRoot, 'package.json'));
  await cp(path.join(staged, 'upstream'), path.join(packageRoot, 'upstream'), { recursive: true });
  for (const name of ['node_modules', 'references', 'scripts']) {
    await symlink(path.join(staged, name), path.join(packageRoot, name), 'junction');
  }
  const home = path.join(root, createHash('sha256').update(JSON.stringify([scope.companionId, scope.securityDomainId])).digest('hex'));
  const offline = vi.fn(async (): Promise<never> => { throw Error('provider configuration unavailable'); });
  const start = (options?: Partial<BotMemoryOptions>) => {
    const memory = new BotMemoryService({ root, runtime: async () => ({ nodePath, packageRoot }), embedding: offline, chat: offline, ...options });
    cleanup.push(() => memory.close());
    return memory;
  };
  return { home, offline, start, config: path.join(home, 'config.json'), file: path.join(home, 'bot-adapter.sqlite') };
}

native('supports cold CDS, checked history and per-message evidence without resolving a model, then binds the first genuine signature', async () => {
  const f = await fixture();
  let memory = f.start();
  expect(await memory.appendHistory(scope, [original])).toMatchObject({ appended: [{ messageId: original.id }] });
  expect(JSON.parse(await readFile(f.config, 'utf8'))).not.toHaveProperty('EmbeddingModelSig');
  expect(JSON.stringify(await memory.tool(scope, 'TopicMemo', { topic_id: 'episode-00000000' }))).toContain('北岸集合');
  expect(JSON.stringify(await memory.tool(scope, 'DeepMemo', { keyword: 'FERN147' }))).toContain('北岸集合');
  expect((await memory.recall(scope, { query: 'FERN147', mode: 'history' })).evidence).toContain('北岸集合');
  expect(await memory.readScoped(scope, 'DeepMemo', { keyword: 'FERN147' })).toMatchObject({
    available: true, records: [{ content: original.content, sourceMessageIds: [original.id] }],
  });
  expect(await memory.messageMemory(scope, 'turn', [], [])).toMatchObject({ requestId: 'turn' });
  expect(f.offline).not.toHaveBeenCalled();
  await expect(memory.status(scope)).rejects.toMatchObject({ code: 'MEMORY_PROVIDER_UNAVAILABLE' });
  await memory.close();

  const profile = { model: 'fixture', dimension: 64, modelSignature: 'profile-A', apiKey: 'local',
    baseUrl: 'http://127.0.0.1:9/document', queryBaseUrl: 'http://127.0.0.1:9/query' };
  memory = f.start({ embedding: async () => ({ ...profile, queryBaseUrl: 'http://user@127.0.0.1:9/query' }), chat: undefined });
  await expect(memory.status(scope)).rejects.toMatchObject({ code: 'MEMORY_PROVIDER_UNAVAILABLE' });
  await memory.close();
  expect(JSON.parse(await readFile(f.config, 'utf8'))).not.toHaveProperty('EmbeddingModelSig');
  memory = f.start({ embedding: async () => profile, chat: undefined });
  await expect(memory.status(scope)).resolves.toMatchObject({ profile: 'profile-A', historyMessages: 1 });
  await memory.close();
  const bound = await readFile(f.config, 'utf8');
  expect(JSON.parse(bound)).toMatchObject({ EmbeddingModelSig: 'profile-A', VECTORDB_DIMENSION: 64, WhitelistEmbeddingModel: 'fixture' });
  memory = f.start({ embedding: async () => ({ ...profile, modelSignature: 'profile-B' }), chat: undefined });
  expect(JSON.stringify(await memory.tool(scope, 'DeepMemo', { keyword: 'FERN147' }))).toContain('北岸集合');
  await expect(memory.status(scope)).rejects.toMatchObject({ code: 'MEMORY_PROFILE_CHANGED' });
  expect(await readFile(f.config, 'utf8')).toBe(bound);
  expect(await memory.appendHistory(scope, [original])).toMatchObject({ appended: [] });
});

native('keeps cold reads fenced when a withdrawal cannot be repaired or the ledger has been lost', async () => {
  const f = await fixture();
  let memory = f.start();
  await memory.appendHistory(scope, [original]);
  await memory.close();
  const db = new DatabaseSync(f.file);
  try {
    db.exec("INSERT OR REPLACE INTO metadata VALUES('withdrawal-pending',1)");
    db.prepare('INSERT INTO tombstones VALUES(?,?,?)').run('message', original.id, new Date().toISOString());
  } finally { db.close(); }
  memory = f.start();
  expect((await memory.withdrawnSources(scope)).sourceMessageIds).toContain(original.id);
  for (const attempt of [
    () => memory.tool(scope, 'DeepMemo', { keyword: 'FERN147' }),
    () => memory.tool(scope, 'TopicMemo', { topic_id: 'episode-00000000' }),
    () => memory.messageMemory(scope, 'turn', [], []),
  ]) await expect(attempt()).rejects.toMatchObject({ code: 'MEMORY_SOURCE_WITHDRAWAL_PENDING' });
  await memory.close();
  await rename(f.file, f.file + '.missing');
  memory = f.start();
  await expect(memory.tool(scope, 'DeepMemo', { keyword: 'FERN147' })).rejects.toThrow('来源账本缺失');
  expect(existsSync(f.file)).toBe(false);
});

native('sends the first real OneRing summary after prewarming exclusively to the new connection', async () => {
  const f = await fixture();
  const routes: { model: string; text: string; auth?: string }[] = [];
  const listen = async (model: string) => {
    const server = createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/embeddings')) {
        const input = Array.isArray(body.input) ? body.input : [body.input];
        res.end(JSON.stringify({ data: input.map((_: unknown, index: number) => ({ index, embedding: Array(64).fill(0.125) })) }));
      } else {
        routes.push({ model, text: raw, auth: req.headers.authorization });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'fixture' } }] }));
      }
    });
    await listenOnLoopback(server);
    cleanup.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
    const addr = server.address(); if (!addr || typeof addr === 'string') throw Error('Missing loopback fixture');
    return { baseUrl: 'http://127.0.0.1:' + addr.port, model, apiKey: 'secret-' + model };
  };
  const a = await listen('alpha'), b = await listen('beta');
  let selected = a;
  const memory = f.start({ chat: async () => selected, embedding: async () => ({ model: 'fixture', modelSignature: 'fixture-v1',
    dimension: 64, apiKey: 'local', baseUrl: b.baseUrl + '/document', queryBaseUrl: b.baseUrl + '/query' }) });
  await memory.warm(scope);
  selected = b;
  memory.configurationChanged();
  const turn = await memory.prepareTurn({ scope, requestId: 'after-switch', messages: [original] });
  await memory.finishTurn(turn, 'B-only-answer-727');
  await vi.waitFor(() => expect(routes.some(item => item.text.includes('OneRingMemo') && item.text.includes('B-only-answer-727')
    && item.text.includes('FERN147'))).toBe(true), { timeout: 15000 });
  expect(routes.every(item => item.model === 'beta' && item.auth === 'Bearer secret-beta')).toBe(true);
  await memory.close();
  const saved = JSON.parse(await readFile(f.config, 'utf8'));
  await writeFile(f.config, JSON.stringify({ ...saved, CHAT_API_URL: a.baseUrl, CHAT_API_KEY: 'stale', CHAT_MODEL: 'stale' }));
  const disabled = f.start({ chat: async () => ({ ...a, apiKey: '' }), embedding: async () => ({ model: 'fixture', modelSignature: 'fixture-v1',
    dimension: 64, apiKey: 'local', baseUrl: b.baseUrl + '/document', queryBaseUrl: b.baseUrl + '/query' }) });
  const later = await disabled.prepareTurn({ scope, requestId: 'after-deletion', messages: [{ ...original, id: 'second', content: 'private-no-route' }] });
  await disabled.finishTurn(later, 'private-answer');
  await disabled.close();
  expect(routes.some(item => item.model === 'alpha' || item.text.includes('private-'))).toBe(false);
});
