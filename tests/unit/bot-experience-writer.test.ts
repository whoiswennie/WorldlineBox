import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { writeExperience, type ExperienceItem, type ExperienceWriterOptions } from '../../src/main/companion-bot/experience-writer';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotToolServer } from '../../src/main/companion-bot/tool-server';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const closed: Array<() => void> = [];
afterEach(() => { for (const close of closed.splice(0)) close(); });
const companionId = 'ink', seed = '我常带着速写本观察水鸟。';
const day = '2026-12-09', at = new Date(2026, 11, 9, 15, 6).getTime();
const items: ExperienceItem[] = [
  { id: 'result', speaker: '墨', speakerRole: 'schedule', kind: 'schedule', at: at + 90000, text: '已整理完白鹭草图。' },
  { id: 'question', speaker: '小云', speakerRole: 'companion', kind: 'chat', at, text: '能不能把白鹭的草图整理出来？' },
];
const content = '小云问起了白鹭。我翻出那一摞速写，整理完才发现自己总画它们起飞的样子。';
function fixture(kind: 'peer' | 'group' | 'direct' = 'direct', answer = content) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'experience-writer-'));
  const store = new BotStore(path.join(root, 'store.sqlite'));
  closed.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  store.createCompanion({ id: companionId, name: '墨', persona: seed });
  store.createCompanion({ id: 'cloud', name: '小云', persona: '我喜欢水鸟。' });
  const room = kind === 'peer' ? store.openPeer(companionId, 'cloud') : kind === 'group'
    ? store.createGroup({ title: '速写', memberIds: [companionId, 'cloud'] }) : store.openDirect(companionId);
  const scope = { companionId, conversationId: room.id, securityDomainId: room.securityDomainId };
  const growthPath = store.growth.ensure(companionId).id;
  const abort = new AbortController();
  const readScoped = vi.fn(async () => ({
    available: true, provenance: { revision: '0' },
    records: [
      { id: 'note-a', text: '以前在湖边看过水鸟。', sourceEventId: 'e1', sourceEventIds: ['e1', 'e2'], sourceMessageIds: ['m1'] },
      { id: 'note-b', text: '上次借过一本画册。', sourceEventIds: ['e3'], sourceMessageIds: ['m1', 'm2'] },
      { id: 'unused', text: 'UNUSED_HIT', sourceEventId: 'unused' },
    ],
  }));
  const run = vi.fn(async (call: BotDshRun) => {
    expect(store.nativeLaneCompanion(call.laneId)).toBe(companionId);
    return { status: 'succeeded' as const, text: answer, sessionId: call.laneId, eventId: call.eventId };
  });
  const archive = vi.fn(async (lane: string) => { expect(store.nativeLaneCompanion(lane)).toBe(companionId); });
  const release = vi.fn();
  const options: ExperienceWriterOptions = {
    store, brain: { run, archive }, memory: { readScoped }, workspace: () => root,
    callback: async () => ({ url: 'http://127.0.0.1:1/bot/tool', token: 'a'.repeat(64) }), release,
    model: () => ({ apiFormat: 'openai_chat', apiKey: 'fixture', model: 'local-model', baseUrl: 'http://127.0.0.1:1' }),
  };
  const write = (source = items) => writeExperience(options, scope, growthPath, 'batch', day, source, abort.signal);
  return { options, store, abort, write, run, archive, release, scope, readScoped };
}

it.each(['direct', 'group', 'peer'] as const)('uses only the %s audience and owns no callable tools or user delivery', async kind => {
  const t = fixture(kind);
  const result = await t.write([...items, { ...items[0]!, at: at - 86400000, text: 'PREVIOUS_DAY' }]);
  expect(result).toMatchObject({ content, derivedEventIds: ['e1', 'e2', 'e3'], derivedNoteIds: ['note-a', 'note-b'], derivedMessageIds: ['m1', 'm2'] });
  expect(result!.tags).toContain('日程');
  expect(t.readScoped).toHaveBeenCalledWith(t.scope, 'memory_search', expect.objectContaining({ query: expect.any(String) }), t.abort.signal, true);
  const call = t.run.mock.calls[0]![0];
  expect(call.sessionTitle).toContain(day+' · 日常手记');
  expect(call.workspaceTitle).toBeTruthy();
  expect(call).toMatchObject({ tools: [], role: 'brain', ephemeralObservation: true, audience: {
    conversationId: t.scope.conversationId, allowedConversationIds: [t.scope.conversationId], kind, purpose: 'memory-work',
  } });
  expect(call.system).toContain(seed);
  expect(call.memoryContext).toContain('湖边');
  expect(call.memoryContext).not.toContain('UNUSED_HIT');
  expect(call.prompt).not.toContain('PREVIOUS_DAY');
  expect(JSON.parse(call.prompt).entries).toMatchObject([{ kind: 'chat', speaker: '小云', speakerRole: 'companion' },
    { kind: 'schedule', speaker: '墨', speakerRole: 'schedule' }]);
  expect(t.release).toHaveBeenCalledWith(call.laneId);
  expect(t.store.nativeLaneCompanion(call.laneId)).toBeUndefined();
  await t.write();
  expect(t.run.mock.calls[1]![0].laneId).toBe(call.laneId);
});

it('does not invoke recall or the model on empty days, greetings or invalid audiences', async () => {
  const t = fixture();
  expect(await t.write([])).toBeNull();
  expect(await t.write([{ ...items[0]!, text: '好的，谢谢！' }])).toBeNull();
  t.scope.securityDomainId = 'other-domain';
  expect(await t.write()).toBeNull();
  expect(t.readScoped).not.toHaveBeenCalled();
  expect(t.run).not.toHaveBeenCalled();
});
it.each(['**KEEP**。', 'KEEP', 'KEEP\n纯寒暄', items[0]!.text, '<tool_call>post</tool_call>'])('does not treat %s as an original entry', async answer => {
  expect(await fixture('peer', answer).write()).toBeNull();
});
it.each(['note-a', 'm2', 'question'])('discards stale material when %s is withdrawn during callback setup', async id => {
  const t = fixture();
  const callback = t.options.callback;
  t.options.callback = async (lane, event) => {
    t.store.withdrawSources(companionId, t.scope.securityDomainId, [id]);
    return callback(lane, event);
  };
  expect(await t.write()).toBeNull();
  expect(t.run).not.toHaveBeenCalled();
  expect(t.archive).not.toHaveBeenCalled();
  expect(t.release).toHaveBeenCalledTimes(1);
  expect(t.store.nativeLaneCompanion(t.release.mock.calls[0]![0])).toBeUndefined();
});
it('keeps each speaker in large exchanges within a bounded input', async () => {
  const t = fixture();
  await t.write(Array.from({length:64}, (_,index) => ({ ...items[index%2]!, id: String(index), text: '速写'.repeat(600) })));
  const prompt = t.run.mock.calls[0]![0].prompt;
  expect(prompt.length).toBeLessThan(16000);
  expect(JSON.parse(prompt).entries).toHaveLength(64);
  expect(JSON.parse(prompt).entries[0].clipped).toBe(true);
});
it('checks sources again after native startup and before sending the turn', async () => {
  const t = fixture('group');
  const admitted = vi.fn();
  t.run.mockImplementationOnce(async call => {
    t.store.withdrawSources(companionId, t.scope.securityDomainId, ['note-a']);
    call.beforeSendTurn!();
    admitted();
    return { status: 'succeeded', text: content, sessionId: call.laneId, eventId: call.eventId };
  });
  expect(await t.write()).toBeNull();
  expect(admitted).not.toHaveBeenCalled();
  expect(t.archive).toHaveBeenCalledTimes(1);
  expect(t.release).toHaveBeenCalledTimes(1);
});
it('accepts wrapped prose without requiring structured output', async () => {
  expect(await fixture('group', '\x60\x60\x60json\n' + JSON.stringify({ content }) + '\n\x60\x60\x60').write()).toMatchObject({ content });
});
it('releases the ephemeral lane on interrupt and discards the output', async () => {
  const t = fixture();
  t.run.mockImplementationOnce(async call => {
    t.abort.abort(); return { status: 'succeeded', text: content, sessionId: call.laneId, eventId: call.eventId };
  });
  await expect(t.write()).rejects.toMatchObject({ name: 'AbortError' });
  expect(t.archive).toHaveBeenCalledTimes(1);
  expect(t.release).toHaveBeenCalledTimes(1);
  expect(t.store.nativeLaneCompanion(t.run.mock.calls[0]![0].laneId)).toBeUndefined();
});
it('denies all callbacks even when the native process uses its valid experience token', async () => {
  const execute = vi.fn(async () => ({})), gateway = new BotToolServer(execute);
  const lane = 'experience-diary-' + 'a'.repeat(64);
  try {
    const { token, url } = await gateway.forWorker(lane, lane);
    const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ laneId: lane, eventId: lane, name: 'memory_write', args: {}, callId: 'forbidden' }) });
    expect(response.status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  } finally { gateway.releaseWorker(lane); await gateway.close(); }
});

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('delivers the persona and VCP evidence to a real, tool-free native peer diary', async () => {
  const t = fixture('peer');
  const bodies: Array<{ messages: object[]; tools?: object[] }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing local port');
    const client = await host.instances.ensureHost(host.instance.id);
    t.options.brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const model = t.options.model();
    t.options.model = () => ({ ...model, baseUrl: 'http://127.0.0.1:' + address.port });
    expect(await t.write()).toMatchObject({ content });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.tools?.length ?? 0).toBe(0);
    const messages = JSON.stringify(bodies[0]!.messages);
    expect(messages).toContain(seed);
    expect(messages).toContain('以前在湖边看过水鸟。');
    expect(messages).toContain('白鹭草图');
    expect(messages).not.toContain('UNUSED_HIT');
  } finally {
    await host.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 120000);
