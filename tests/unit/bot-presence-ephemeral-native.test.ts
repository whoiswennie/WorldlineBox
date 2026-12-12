import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { BotDshBrain, BotDshDeliveryUnknownError } from '../../src/main/companion-bot/dsh-brain';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { decodeDshZstdFrames } from '../helpers/dsh-native-journal';

/** Check only our fixture-owned profile; the installed runtime itself is read-only. */
async function inspectProfile(root: string, jpeg: Buffer, prompt: string) {
  const encoded = Buffer.from(jpeg.toString('base64'));
  const leaked: string[] = [];
  let durableInput = false;
  const visit = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(file);
      if (!entry.isFile()) continue;
      const bytes = await readFile(file);
      const decoded = entry.name.endsWith('.jsonl.zstd') ? decodeDshZstdFrames(bytes) : bytes;
      if (decoded.includes(jpeg) || decoded.includes(encoded)) leaked.push(path.relative(root, file));
      if (decoded.includes(Buffer.from(prompt))) durableInput = true;
    }
  };
  await visit(root);
  return { leaked, durableInput };
}

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('sends a mobile call frame to the native worker once and keeps only the question for follow-ups', async () => {
  const jpeg = await sharp(randomBytes(64 * 64 * 3), { raw: { width: 64, height: 64, channels: 3 } }).jpeg().toBuffer();
  const bodies: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.messages) bodies.push(JSON.stringify(body.messages));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Frame received.' }, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address();
  if (!port || typeof port === 'string') throw Error('Missing test provider port');
  const baseUrl = 'http://127.0.0.1:' + port.port;
  const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  let brain: BotDshBrain | undefined;
  try {
    const client = await native.instances.ensureHost(native.instance.id);
    brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const common = { laneId: 'worker-mobile-camera', role: 'worker' as const, tools: [], workerTools: [],
      cwd: path.join(native.root, 'mobile-camera'), system: 'Reply briefly.',
      model: { apiFormat: 'openai_chat' as const, model: 'fixture', apiKey: 'local-fixture', imageSupport: 'supported' as const, baseUrl },
      callback: { url: baseUrl + '/bot/tool', token: 'f'.repeat(64) } };
    const question = 'CAMERA_TEST_QUESTION', prompt = 'VOLATILE_CAMERA_CONTEXT';
    const first = await brain.run({ ...common, eventId: 'camera-first', prompt, ephemeralObservation: true, cameraQuestion: question,
      observationImages: [{ name: 'mobile-camera-1.jpg', data: jpeg.toString('base64') }] });
    expect(first.status).toBe('succeeded');
    expect(bodies.some(body => body.includes(prompt) && body.includes(jpeg.toString('base64')))).toBe(true);
    await brain.run({ ...common, eventId: 'camera-second', prompt: 'FOLLOW_UP' });
    const follow = bodies.find(body => body.includes('FOLLOW_UP'));
    expect(follow).toContain(question);
    expect(follow).not.toContain(jpeg.toString('base64'));
    await native.instances.stop(native.instance.id);
    expect(await inspectProfile(native.root, jpeg, prompt)).toEqual({ leaked: [], durableInput: false });
  } finally {
    try { await brain?.close(); } finally {
      try { await native.close(); } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
    }
  }
}, 120_000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('delivers ephemeral diary frames to the native model wire, without a durable media copy or a second request on cold replay', async () => {
  const jpeg = await sharp(randomBytes(32 * 32 * 3), { raw: { width: 32, height: 32, channels: 3 } }).jpeg().toBuffer();
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  let notifyInterrupted!: () => void;
  const admitted = new Promise<void>(resolve => { notifyInterrupted = resolve; });
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (bodies.length === 2) { response.flushHeaders(); notifyInterrupted(); return; }
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Diaries are ready.' }, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address();
  if (!port || typeof port === 'string') throw Error('Missing test provider port');
  const baseUrl = 'http://127.0.0.1:' + port.port;
  const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  let brain: BotDshBrain | undefined;
  try {
    let client = await native.instances.ensureHost(native.instance.id);
    brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const input = { laneId: 'presence-diary-frames-fixture', eventId: 'presence-diary-frames-fixture', role: 'brain' as const, tools: [],
      cwd: BotDshBrain.diaryDirectory(native.root, 'diary-companion'), system: 'Private diary fixture.', prompt: 'DIARY_EPHEMERAL_NATIVE_PROBE',
      model: { apiFormat: 'openai_chat' as const, model: 'fixture', apiKey: 'local-fixture', imageSupport: 'supported' as const, baseUrl },
      ephemeralObservation: true, observationImages: [{ name: 'diary-evidence.jpg', data: jpeg.toString('base64') }],
      callback: { url: baseUrl + '/bot/tool', token: 'f'.repeat(64) } };
    const result = await brain.run(input);
    expect(result.status).toBe('succeeded');
    expect(bodies).toHaveLength(1);
    const message = bodies[0]!.messages.find(m => m.role === 'user' && JSON.stringify(m.content).includes(input.prompt));
    expect(message?.content).toEqual(expect.arrayContaining([{ type: 'image_url', image_url: expect.objectContaining({ url: 'data:image/jpeg;base64,' + jpeg.toString('base64') }) }]));

    await brain.archive(input.laneId);
    await native.instances.stop(native.instance.id);
    expect(await inspectProfile(native.root, jpeg, input.prompt)).toEqual({ leaked: [], durableInput: false });

    client = await native.instances.ensureHost(native.instance.id);
    expect(await brain.run(input)).toEqual(result);
    expect(bodies).toHaveLength(1);
    await BotDshBrain.forgetDiaryReceipt(native.root, 'diary-companion', input.eventId);
    await BotDshBrain.forgetDiaryReceipt(native.root, 'diary-companion', input.eventId);
    expect(await readdir(path.join(input.cwd, '.worldlinebox-brain'))).toEqual([]);

    const interruptedInput = { ...input, laneId: 'presence-diary-cold-recovery', eventId: 'presence-diary-cold-recovery',
      prompt: 'DIARY_NATIVE_FRAME_RESTORE' };
    const interrupted = brain.run(interruptedInput).catch(error => error);
    await admitted;
    process.kill(client.pid, 'SIGKILL');
    expect(await interrupted).toBeInstanceOf(BotDshDeliveryUnknownError);
    await native.instances.stop(native.instance.id).catch(() => undefined);
    client = await native.instances.ensureHost(native.instance.id);
    expect((await brain.run(interruptedInput)).status).toBe('succeeded');
    expect(bodies).toHaveLength(3);
    for (const body of bodies.slice(1)) {
      const observed = body.messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes(interruptedInput.prompt));
      expect(observed).toHaveLength(1);
      expect(JSON.stringify(observed[0]!.content)).toContain('data:image/jpeg;base64,' + jpeg.toString('base64'));
    }
    await native.instances.stop(native.instance.id);
    expect(await inspectProfile(native.root, jpeg, interruptedInput.prompt)).toEqual({ leaked: [], durableInput: false });
  } finally {
    try { await brain?.close(); } finally {
      try { await native.close(); } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
    }
  }
}, 120_000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('replans an unfinished read-only diary after a crash without storing its tool calls, results or media', async () => {
  const jpeg = await sharp(randomBytes(32 * 32 * 3), { raw: { width: 32, height: 32, channels: 3 } }).jpeg().toBuffer();
  const bodies: Array<{ messages: unknown[]; tools: Array<{ function: { name: string } }> }> = [];
  const reads: unknown[] = [];
  const pageArgs = { operation: 'read', ids: ['PRIVATE_DIARY_SELECTED_ID'] };
  const quoted = 'VERBATIM_PRIVATE_AUDIO_EXAMPLE';
  const memoryResult = 'PRIVATE_READ_ONLY_SEARCH_RESULT';
  const interim = 'INTERMEDIATE_QUOTE_' + quoted;
  let selectedPageSent!: () => void;
  const pageReached = new Promise<void>(resolve => { selectedPageSent = resolve; });
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/bot/tool') {
      reads.push(input.args);
      response.writeHead(200, { 'content-type': 'application/json' });
      if (input.name === 'memory_search') { response.end(JSON.stringify({ ok: true, result: { text: memoryResult } })); return; }
      response.end(JSON.stringify({ ok: true, result: { ids: pageArgs.ids, text: quoted, observationImages: [{ name: 'later.jpg', data: jpeg.toString('base64') }] } }));
      return;
    }
    bodies.push(input);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (bodies.length === 2) { response.flushHeaders(); selectedPageSent(); return; }
    const history = JSON.stringify(input.messages);
    const call = !history.includes(quoted) ? 'presence_records' : !history.includes(memoryResult) ? 'memory_search' : undefined;
    const delta = call ? { ...(call === 'memory_search' ? { content: interim } : {}), tool_calls: [{ index: 0, id: 'read-' + call, type: 'function',
      function: { name: call, arguments: JSON.stringify(call === 'memory_search' ? { query: quoted } : pageArgs) } }] } : { content: 'Selected observation was read.' };
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const addr = server.address(); if (!addr || typeof addr === 'string') throw Error('Missing fixture port');
  const baseUrl = 'http://127.0.0.1:' + addr.port;
  const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  let brain: BotDshBrain | undefined;
  try {
    let client = await native.instances.ensureHost(native.instance.id);
    brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const input = { laneId: 'presence-diary-pages', eventId: 'presence-diary-pages', role: 'brain' as const,
      workspaceTitle: '纸鸢', sessionTitle: '12月9日 · 时段手记',
      audience: { kind: 'direct' as const, purpose: 'memory-work' as const, conversationId: 'paper-room', allowedConversationIds: ['paper-room'] },
      tools: [{ name: 'presence_records', description: 'Read a page', parameters: {type: 'object', properties: { operation: {type:'string'}, ids: {type:'array', items:{type:'string'}} }} },
        { name: 'memory_search', description: 'Search past experiences', parameters: { type: 'object', properties: { query: {type:'string'} } } }],
      callback: { url: baseUrl + '/bot/tool', token: 'd'.repeat(64) },
      cwd: BotDshBrain.companionWorkspace(native.root, 'paper'), system: 'Read the selected page.', prompt: 'SELECT_DIARY_PAGE_PROBE',
      memoryContext: 'VCP_DIARY_NATIVE_CONTEXT_PROBE',
      model: { apiFormat: 'openai_chat' as const, model: 'fixture', apiKey: 'fixture', imageSupport: 'supported' as const, baseUrl } };
    const interrupted = brain.run(input).catch(error => error);
    await Promise.race([pageReached, interrupted.then(result => { throw Error('Diary tool did not reach model: ' + JSON.stringify(result)); })]);
    expect(bodies[0]!.tools.map(tool => tool.function.name).sort()).toEqual(['memory_search','presence_records']);
    expect(JSON.stringify(bodies[0]!.messages)).toContain(input.memoryContext);
    expect(JSON.stringify(bodies[1]!.messages)).toContain('data:image/jpeg;base64,' + jpeg.toString('base64'));
    const list = () => brain!.nativeTopics([input], AbortSignal.timeout(8000));
    const entry = { sessionId: BotDshBrain.sessionId(input.laneId), title: input.sessionTitle, exists: true };
    expect(await list()).toMatchObject([entry]);
    process.kill(client.pid, 'SIGKILL');
    expect(await interrupted).toBeInstanceOf(BotDshDeliveryUnknownError);
    await native.instances.stop(native.instance.id).catch(() => undefined);
    client = await native.instances.ensureHost(native.instance.id);
    expect((await brain.run(input)).status).toBe('succeeded');
    expect(reads).toEqual([pageArgs, pageArgs, { query: quoted }]);
    expect(bodies).toHaveLength(5);
    for (const body of [bodies[1], bodies[3]]) {
      expect(JSON.stringify(body?.messages)).toContain('data:image/jpeg;base64,' + jpeg.toString('base64'));
      expect(JSON.stringify(body?.messages)).toContain(quoted);
    }
    await brain.archive(input.laneId);
    expect(await list()).toMatchObject([entry]);
    await native.instances.stop(native.instance.id);
    expect((await inspectProfile(native.root, jpeg, '本轮撰写已完成')).durableInput).toBe(true);
    expect((await inspectProfile(native.root, jpeg, 'memory_search × 1')).durableInput).toBe(true);
    client = await native.instances.ensureHost(native.instance.id);
    expect(await list()).toMatchObject([entry]);
    expect((await brain.run(input)).status).toBe('succeeded');
    await brain.archive(input.laneId);
    expect(bodies).toHaveLength(5);
    expect(await list()).toMatchObject([entry]);
    await BotDshBrain.forgetDiaryReceipt(native.root, 'paper', input.eventId);
    expect(await readdir(path.join(BotDshBrain.diaryDirectory(native.root, 'paper'), '.worldlinebox-brain'))).toEqual([]);
    await native.instances.stop(native.instance.id);
    expect(JSON.stringify(bodies[4]?.messages)).toContain(memoryResult);
    for (const marker of [input.prompt, input.memoryContext, quoted, interim, memoryResult, ...pageArgs.ids])
      expect(await inspectProfile(native.root, jpeg, marker), marker).toEqual({ leaked: [], durableInput: false });
  } finally {
    try { await brain?.close(); } finally {
      try { await native.close(); } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
    }
  }
}, 120_000);
