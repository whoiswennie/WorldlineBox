import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import path from 'node:path';
import { expect, it } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { preserveBotNativeJournals } from '../fixtures/bot-native-journal-evidence';

// Explicit local Host contract test: real installed DSH CLI/Node/persistence
// and maintained provider serializer, deterministic local protocol fixture.
// This is not an online model quality test.
it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('places VCP recall in the native model context independently of the chat message', async () => {
  const requests: Array<{ role: string; content: unknown }[]> = [];
  const server = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).messages);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '收到' }, finish_reason: null }] }) + '\n\n');
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing model fixture');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  try {
    const client = await host.instances.ensureHost(host.instance.id);
    const brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const memory = 'VCP 回忆：观鸟集合处是青鹭湾北岸，原话含 {{literal}}。';
    const result = await brain.run({ laneId: 'scoped-memory', eventId: 'ordinary-turn', cwd: path.join(host.root, 'workspace'),
      role: 'worker', system: '你是世界线盒子伙伴。', prompt: '我们早上在哪里见面？', memoryContext: memory,
      model: { apiFormat: 'openai_chat', model: 'fixture', apiKey: 'fixture', baseUrl }, callback: { url: baseUrl + '/bot/tool', token: 'a'.repeat(64) }, tools: [] });
    expect(result.status).toBe('succeeded');
    expect(requests[0]?.some(message => message.role === 'user' && JSON.stringify(message.content).includes(memory))).toBe(true);
    expect(requests[0]?.some(message => message.role === 'user' && JSON.stringify(message.content).includes('在哪里见面') && !JSON.stringify(message.content).includes(memory))).toBe(true);
    const lane = 'persona-reflection-' + 'a'.repeat(64);
    const reflection = await brain.run({ laneId:lane, eventId:lane, cwd:path.join(host.root,'workspace'),
      role:'brain', system:'我是一个习惯观察水鸟的伙伴。', prompt:'回顾最近两次选择。', memoryContext:memory, ephemeralObservation:true,
      audience:{conversationId:'direct',allowedConversationIds:['direct'],kind:'direct',purpose:'memory-work'},
      model:{apiFormat:'openai_chat',model:'fixture',apiKey:'fixture',baseUrl}, callback:{url:baseUrl+'/bot/tool', token:'a'.repeat(64)}, tools:[] });
    expect(reflection.status).toBe('succeeded');
    expect(JSON.stringify(requests.at(-1))).toContain('习惯观察水鸟');
    expect(JSON.stringify(requests.at(-1))).toContain('回顾最近两次选择');
    expect(JSON.stringify(requests.at(-1))).toContain(memory);
    expect(JSON.stringify(requests.at(-1))).not.toContain('在哪里见面');
  } finally {
    try { await host.close(); } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  }
}, 120000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('discloses guided schemas per native session, preserves replay, and drops revoked tools', async () => {
  const requests: string[][] = [], calls: string[] = [];
  const steps: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/bot/tool') {
      calls.push(data.name);
      const result = data.name === 'companion_guide'
        ? { topic: 'memory', guide: 'Read one entry.', tools: ['memory_note', 'asset_manager', 'not_allowed', 'memory_note'] }
        : { read: true };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result })); return;
    }
    requests.push((data.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name));
    const name = steps.shift();
    const delta = name ? { tool_calls: [{ index: 0, id: 'guide-' + randomUUID(), type: 'function', function: {
      name, arguments: JSON.stringify(name === 'companion_guide' ? { topic: 'memory' } : {}),
    } }] } : { content: 'done' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ id: randomUUID(), choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: name ? 'tool_calls' : 'stop' }] }) + '\n\n');
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('No fixture port.');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const brain = new BotDshBrain({ getHost: async () => ({ client: await host.instances.ensureHost(host.instance.id) }) });
  const tools = ['companion_guide', 'memory_search', 'memory_note', 'asset_manager', 'persona_grow'].map(name => ({
    name, description: 'Fixture ' + name,
    parameters: { type: 'object', properties: name === 'companion_guide' ? { topic: { type: 'string', enum: ['memory'] } } : {},
      required: name === 'companion_guide' ? ['topic'] : [], additionalProperties: false },
  }));
  const task = {
    laneId: 'worker-guided-a', eventId: 'worker-guided-1', cwd: path.join(host.root, 'guided'), system: 'Use a guide.', prompt: 'Read one entry.',
    callback: { url: baseUrl + '/bot/tool', token: 'a'.repeat(64) },
    model: { apiFormat: 'openai_chat' as const, model: 'guide-test', apiKey: 'fixture', baseUrl },
    tools: [], workerTools: tools, role: 'worker' as const, workerAccess: 'full' as const,
  };
  const legacy = { ...task, laneId: 'worker-legacy', eventId: 'legacy-1', cwd: path.join(host.root, 'legacy'),
    workerTools: tools.filter(tool => tool.name !== 'companion_guide') };
  try {
    steps.push('companion_guide', 'memory_note');
    const result = await brain.run(task);
    expect(result.status, result.error).toBe('succeeded');
    expect(requests[0]).toEqual(expect.arrayContaining(['companion_guide', 'memory_search', 'read_image']));
    expect(requests[0]?.filter(name => name.startsWith('schedule_'))).toEqual([]);
    expect(requests[0]).not.toContain('memory_note');
    expect(requests[0]).not.toContain('asset_manager');
    expect(requests[1]).toEqual(expect.arrayContaining(['memory_note', 'asset_manager']));
    expect(requests.flat()).not.toContain('not_allowed');
    expect(requests.flat()).not.toContain('persona_grow');
    expect(calls).toEqual(['companion_guide', 'memory_note']);
    expect((await brain.run(legacy)).status).toBe('succeeded');
    expect(requests.at(-1)).toEqual(expect.arrayContaining(['persona_grow', 'asset_manager', 'memory_note']));
    await host.instances.stop(host.instance.id);
    const before = requests.length;
    // Recover a lost response without opening a new turn, even after switching topics and restarting.
    let sends = 0;
    expect(await brain.run({ ...task, reconcile: true, beforeSendTurn: () => { sends++; } })).toEqual(result);
    expect(sends).toBe(0);
    expect(await brain.run(task)).toEqual(result);
    expect(requests).toHaveLength(before);
    // Simulate a leftover admission marker for a turn that already has a durable result.
    await writeFile(path.join(task.cwd, '.worldlinebox-brain', result.sessionId + '-pending.json'), JSON.stringify({ eventId: task.eventId }));
    expect((await brain.run({ ...task, eventId: 'worker-guided-2' })).status).toBe('succeeded');
    expect(requests.at(-1)).toEqual(expect.arrayContaining(['memory_note', 'asset_manager']));
    const observe = await brain.run({ ...task, eventId: 'observe', visibleWorkerTools: ['memory_search', 'not_allowed'] });
    expect(observe.status, observe.error).toBe('succeeded');
    expect(requests.at(-1)).toEqual(['memory_search']);
    for (const name of ['companion_guide', 'memory_note', 'asset_manager', 'not_allowed']) expect(requests.at(-1)).not.toContain(name);
    steps.push('companion_guide');
    const narrowed = await brain.run({ ...task, eventId: 'guided-observation', visibleWorkerTools: ['companion_guide', 'memory_search'] });
    expect(narrowed.status, narrowed.error).toBe('succeeded');
    expect(requests.at(-1)?.sort()).toEqual(['companion_guide', 'memory_search']);
    for (const name of ['memory_note', 'asset_manager', 'not_allowed']) expect(requests.at(-1)).not.toContain(name);
    expect((await brain.run({ ...task, eventId: 'back-to-chat' })).status).toBe('succeeded');
    expect(requests.at(-1)).toEqual(expect.arrayContaining(['companion_guide', 'memory_note', 'asset_manager','read_image','write']));
    expect(requests.flat().filter(name => name.startsWith('schedule_'))).toEqual([]);
    await brain.revokeApplications(task.laneId, ['asset_manager'], task.system);
    expect((await brain.run({ ...task, eventId: 'worker-guided-3' })).status).toBe('succeeded');
    expect(requests.at(-1)).toContain('memory_note');
    expect(requests.at(-1)).not.toContain('asset_manager');
    const upgraded = await brain.run({ ...legacy, eventId: 'legacy-2', workerTools: tools });
    expect(upgraded.status, upgraded.error).toBe('succeeded');
    expect(requests.at(-1)).toContain('companion_guide');
    expect(requests.at(-1)).not.toContain('memory_note');
    expect(requests.at(-1)).not.toContain('persona_grow');
    const revised = tools.map(tool => tool.name === 'memory_search' ? { ...tool, description: 'Updated search contract' } : tool);
    const refreshed = await brain.run({ ...legacy, eventId: 'legacy-3', workerTools: [
      ...revised, { name: 'chat_retract_message', description: 'Retract', parameters: { type: 'object', properties: {} } },
    ] });
    expect(refreshed.status, refreshed.error).toBe('succeeded');
    expect(requests.at(-1)).not.toContain('chat_retract_message');
    steps.push('companion_guide', 'memory_note');
    const other = await brain.run({ ...task, role: 'brain', laneId: 'brain-guided-b', eventId: 'brain-guided-1',
      cwd: path.join(host.root, 'guided-b'), tools: tools.filter(tool => tool.name !== 'asset_manager'), workerTools: [] });
    expect(other.status, other.error).toBe('succeeded');
    expect(requests.at(-3)?.sort()).toEqual(['companion_guide', 'memory_search']);
    expect(requests.at(-2)?.sort()).toEqual(['companion_guide', 'memory_note', 'memory_search']);
    expect(calls).toEqual(['companion_guide', 'memory_note', 'companion_guide', 'companion_guide', 'memory_note']);
  } finally {
    try { await host.close(); } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  }
}, 240000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('routes a native question once, blocks it during observation and restores it in chat', async () => {
  const callbacks: unknown[] = [], requests: Array<{ tools: string[]; messages: string }> = [];
  const steps = ['ask', 'answer', 'ask', 'answer', 'ask', 'answer'];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/bot/tool') {
      callbacks.push(data);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { text: '选择傍晚' } })); return;
    }
    requests.push({ tools: (data.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name),
      messages: JSON.stringify(data.messages) });
    // Even a stale model call for a hidden native tool must not reach chat.
    const asking = steps.shift() === 'ask';
    const delta = asking ? { tool_calls: [{ index: 0, id: 'ask-' + requests.length, type: 'function', function: {
      name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'time', question: '几点出发？',
        options: [{ label: '傍晚', description: '看日落' }, { label: '清晨', description: '看日出' }] }] }),
    } }] } : { content: 'done' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: asking ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('No local question fixture port.');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const brain = new BotDshBrain({ getHost: async () => ({ client: await host.instances.ensureHost(host.instance.id) }) });
  const task = { role: 'worker' as const, laneId: 'ask-route', eventId: 'chat-1', cwd: path.join(host.root, 'questions'),
    system: 'Ask a question when needed.', prompt: 'Choose a departure time.', tools: [],
    callback: { url: baseUrl + '/bot/tool', token: 'a'.repeat(64) },
    model: { apiFormat: 'openai_chat' as const, model: 'fixture', baseUrl, apiKey: 'fixture' } };
  try {
    const first = await brain.run(task);
    expect(requests[0]?.tools).toContain('ask_user_question');
    expect(requests[1]?.messages).toContain('选择傍晚');
    expect(callbacks).toMatchObject([{ name: 'chat_ask_user', laneId: task.laneId, eventId: task.eventId,
      nativeSessionId: first.sessionId, rootSessionId: first.sessionId, nativeCallId: 'ask-1',
      args: { question: '几点出发？\n傍晚：看日落\n清晨：看日出' } }]);
    expect(await brain.run(task)).toEqual(first);
    expect(requests).toHaveLength(2); expect(callbacks).toHaveLength(1);
    await brain.run({ ...task, eventId: 'observe', prompt: 'Quiet observation.', visibleWorkerTools: [] });
    expect(requests[2]?.tools).not.toContain('ask_user_question');
    expect(callbacks).toHaveLength(1);
    await brain.run({ ...task, eventId: 'chat-2' });
    expect(requests[4]?.tools).toContain('ask_user_question');
    expect(callbacks).toHaveLength(2);
    expect(callbacks[1]).toMatchObject({ name: 'chat_ask_user', eventId: 'chat-2', nativeSessionId: first.sessionId });
  } finally {
    try { await brain.close(); await host.close(); } finally { server.closeAllConnections(); server.close(); }
  }
}, 120000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('runs isolated native lanes, read_image wire, preset restart and durable duplicate replay', async () => {
  const requests: Array<{ messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }> = [];
  let heldResolve!: () => void;
  let writeDispatches = 0;
  const held = new Promise<void>(resolve => { heldResolve = resolve; });
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/bot/tool') {
      expect(request.headers.authorization).toBe('Bearer ' + 'f'.repeat(64));
      if (data.name === 'worker_effect_start' || data.name === 'worker_effect_commit') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: data.name === 'worker_effect_start' ? { state: 'admitted', callId: data.callId } : { recorded: true } })); return;
      }
      expect(data.name).toBe('memory_search'); expect(data.args).toEqual({ query: 'frozen fact' });
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ text: 'memory result', found: true })); return;
    }
    requests.push(data);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const used = data.messages.some((message: { role: string }) => message.role === 'tool');
    const content = data.messages.map((message: { content?: string | Array<{ text?: string }> }) =>
      typeof message.content === 'string' ? message.content : message.content?.map(part => part.text).join('\n')).join('\n');
    if (content.includes('hold-until-recovery') && !content.includes('宿主恢复事件') && (!content.includes('hold-after-tool') || used)) {
      response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'held' }, finish_reason: null }] }) + '\n\n');
      heldResolve(); return;
    }
    const write = content.includes('write-native-artifact');
    const readImage = content.includes('read-image-from-absolute-path');
    const useTool = write || readImage || content.includes('use-memory');
    const delta = useTool && !used ? { ...(!write && !readImage ? { content: 'Brain intermediate text before its memory tool; only the final reply should be returned.' } : {}),
      tool_calls: [{ index: 0, id: 'native-tool-' + randomUUID(), type: 'function', function: {
      name: write ? 'write' : readImage ? 'read_image' : 'memory_search', arguments: JSON.stringify(write ? { file_path: 'native-result.txt', content: 'native worker proof' } : readImage ? { file_path: imagePath } : { query: 'frozen fact' }) } }] }
      : { content: 'pong-from-native-loop' };
    if (write && !used) writeDispatches++;
    response.write('data: ' + JSON.stringify({ id: 'fixture-' + randomUUID(), choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: useTool && !used ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }) + '\n\n');
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No fixture port.');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const client = await native.instances.ensureHost(native.instance.id);
  const brain = new BotDshBrain({ getHost: async () => ({ client }) });
  const callbacks = { url: baseUrl + '/bot/tool', token: 'f'.repeat(64) };
  const model = { apiFormat: 'openai_chat' as const, model: 'protocol-fixture', apiKey: 'not-a-provider-secret', baseUrl };
  const imagePath = path.join(native.root, 'brain', 'image-worker', 'verified-blue.png');
  const tools = [{ name: 'memory_search', description: 'Read a trusted test memory.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } }];
  try {
    const cwd = path.join(native.root, 'brain'); await mkdir(cwd);
    const a = { laneId: 'lane-a', eventId: 'event-a', cwd: path.join(cwd, 'a'), system: 'Private identity ALPHA.', prompt: 'use-memory', model, tools, callback: callbacks };
    const b = { ...a, laneId: 'lane-b', eventId: 'event-b', cwd: path.join(cwd, 'b'), system: 'Private identity BETA.', prompt: 'reply directly' };
    const first = await Promise.all([brain.run(a), brain.run(b)]);
    // Worker-only aggregation must not turn the main brain's intermediate
    // tool narration into a second user-facing final reply.
    expect(first.map(result => result.text)).toEqual(['pong-from-native-loop', 'pong-from-native-loop']);
    expect(JSON.stringify(requests)).toContain('Brain intermediate text');
    expect(first[0]!.sessionId).not.toBe(first[1]!.sessionId);
    const before = requests.length;
    const duplicate = await brain.run(a); expect(duplicate).toEqual(first[0]); expect(requests).toHaveLength(before);
    expect(requests.some(request => request.messages.some(message => message.role === 'tool'))).toBe(true);
    for (const request of requests) {
      expect(request.tools?.map(tool => tool.function.name)).toEqual(['memory_search']);
      const systems = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
      expect(systems.includes('ALPHA') && systems.includes('BETA')).toBe(false);
    }
    const beforeWorker = requests.length;
    const worker = await brain.run({ ...a, laneId: 'worker-ticket-stable-id', eventId: 'worker-event-stable-id',
      cwd: path.join(cwd, 'worker'), system: 'Execute the delegated task in this workspace.', prompt: 'write-native-artifact', tools: [], role: 'worker' });
    expect(worker.status).toBe('succeeded');
    expect(requests[beforeWorker]?.tools?.map(tool => tool.function.name)).toContain('write');
    const workerCalls = requests.slice(before).filter(request => request.messages.some(message => message.role === 'tool'));
    expect(workerCalls.at(-1)?.messages.filter(message => message.role === 'tool').map(message => message.content).join('\n')).not.toMatch(/(?:error|unavailable|denied|not found)/i);
    expect(await readFile(path.join(cwd, 'worker', 'native-result.txt'), 'utf8')).toBe('native worker proof');
    await mkdir(path.dirname(imagePath), { recursive: true });
    const imageBytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#2244cc' } }).png().toBuffer();
    await writeFile(imagePath, imageBytes);
    const beforeImage = requests.length;
    const visual = await brain.run({ ...a, laneId: 'image-worker', eventId: 'image-event', cwd: path.dirname(imagePath),
      system: 'Read the actual verified image with native read_image.', prompt: 'read-image-from-absolute-path: ' + imagePath, tools: [], role: 'worker' });
    expect(visual.status).toBe('succeeded');
    const wire = JSON.stringify(requests.slice(beforeImage));
    expect(wire).toContain('image_url'); expect(wire).toMatch(/data:image\/(?:png|jpeg|webp);base64,/u);
    // Pixels belong to native image blocks, never a text prompt pasted by Main.
    const textParts = requests.slice(beforeImage).flatMap(request => request.messages).flatMap(message => typeof message.content === 'string' ? [message.content]
      : ((message.content ?? []) as unknown as Array<{ type: string; text?: string }>).filter(block => block.type === 'text').map(block => block.text ?? ''));
    expect(textParts.join('\n')).not.toContain('data:image/');
    const suspendedInput = { ...a, role: 'worker' as const, tools: [], laneId: 'suspended-lane', eventId: 'suspended-event',
      prompt: 'write-native-artifact hold-until-recovery hold-after-tool', cwd: path.join(cwd, 'suspended') };
    const suspension = new AbortController();
    const running = brain.run({ ...suspendedInput, signal: suspension.signal }).catch(() => undefined);
    await held;
    expect(await readFile(path.join(cwd, 'suspended', 'native-result.txt'), 'utf8')).toBe('native worker proof');
    const writesBeforeRestart = writeDispatches;
    suspension.abort(Object.assign(new Error('Application stopped; retain native work.'), { code: 'BOT_SUSPEND' }));
    await running; await brain.close();
    await native.instances.stop(native.instance.id);
    const restored = await native.instances.ensureHost(native.instance.id);
    // Cold title edits use ctx.agents.resume and the native session controller
    // without re-mounting the companion preset or starting a model turn.
    const beforePresetResume = requests.length;
    expect(await restored.request('/bot/topic-title', { sessionId: first[1]!.sessionId, laneId: b.laneId, cwd: b.cwd,
      title: 'Restored BETA', revision: 1 })).toMatchObject({ renamed: true, title: 'Restored BETA' });
    expect(requests).toHaveLength(beforePresetResume);
    const reopened = new BotDshBrain({ getHost: async () => ({ client: restored }) });
    expect((await reopened.run(suspendedInput)).text).toBe('pong-from-native-loop');
    expect(writeDispatches).toBe(writesBeforeRestart);
    const beforeRestore = requests.length;
    expect(await reopened.run(a)).toEqual(first[0]); expect(requests).toHaveLength(beforeRestore);
    await mkdir('.tools', { recursive: true });
    await writeFile('.tools/mouth-native-wire-evidence.json', JSON.stringify({ passed: true, runtimeVersion: native.runtimeVersion,
      nativeReadImage: true, wireContainsImageUrl: true, textContainsBase64: false, ordinaryPresetRestored: true,
      durableReplayAvoidedAnotherModelRequest: true, nativeWriteDispatches: writeDispatches }, null, 2) + '\n');
  } catch (error) {
    await mkdir('.tools', { recursive: true });
    await preserveBotNativeJournals(native.root, path.resolve('.tools/native-lanes-diagnostic.json'), value => value.replaceAll(callbacks.token, '<redacted>'));
    throw error;
  } finally { await brain.close().catch(() => undefined); await native.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 240000);
