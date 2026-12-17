import { createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { get as httpsGet } from 'node:https';
import { connect as connectTls } from 'node:tls';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { reconcileContacts, linkedId } from '../../src/main/companion-bot/linked-contacts';
import { MobileCameraWindow } from '../../src/main/companion-bot/mobile-camera';
import { Client } from 'ssh2';
import { DeepSeekSpeech } from '../../src/main/companion-bot/deepseek-speech';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { DesktopInbox } from '../../src/main/companion-bot/desktop-inbox';
import { startMobileGateway } from '../../src/main/companion-bot/mobile-gateway';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import { MOBILE_ACCESS_PORT } from '../../src/shared/mobile-access';
import { BotService } from '../../src/main/companion-bot/service';
import { nativeCallback, nativeServiceFixture, NativeServiceMemory, waitNative } from '../fixtures/bot-native-service';
import { DshMessageNotReadyError } from '../../src/main/dsh/host-errors';

it('bounds camera history, separates devices and rooms and rejects expired, reordered and stopped frames', () => {
  const frames = new MobileCameraWindow();
  const session = randomUUID(), ref = (seq: number) => ({ session, seq });
  const a = Buffer.from('before'), b = Buffer.from('after');
  frames.push('A', 'room', ref(1), a, 0);
  frames.push('A', 'room', ref(3), b, 900);
  expect(frames.push('A', 'room', ref(2), a, 950)).toBe(false);
  expect(frames.sample('B', 'room', ref(3), 1000)).toBeUndefined();
  expect(frames.sample('A', 'other', ref(3), 1000)).toBeUndefined();
  expect(frames.sample('A', 'room', ref(3), 1000)?.images).toEqual([a,b]);
  expect(frames.sample('A', 'room', ref(3), 9900)).toBeUndefined();
  frames.stop('A', session);
  expect(frames.push('A', 'room', ref(4), a)).toBe(false);
  expect(frames.sample('A', 'room', ref(3), 1000)).toBeUndefined();
});

it('attaches only the selected ephemeral call images to a question, even on a lost reply and retry', async () => {
  const fixture = await nativeServiceFixture(async () => 'ok');
  const { service, media, root } = fixture;
  const token = 'c'.repeat(64), port = await freePort();
  await writeFile(path.join(root, 'mobile-access.json'), JSON.stringify({ token, port }));
  const gateway = await startMobileGateway({ root, bot: async () => service, media: async () => media, report: () => {} });
  try {
    const base = `http://127.0.0.1:${port}/mobile/v1`;
    const headers = { authorization: 'Bearer ' + token };
    const room = service.store.openDirect('builtin-dafeiyu').id;
    const frame = await sharp({create:{width:80,height:60,channels:3,background:'#1ad2bd'}}).jpeg().toBuffer();
    const session = randomUUID(), ref = {session,seq:1};
    const url = base + '/call-camera?conversationId=' + room + '&session=' + session + '&seq=1';
    const send = (fields: object) => fetch(base+'/requests',{method:'POST', headers, body: JSON.stringify(fields)});
    const upload = (jpeg: Buffer) => fetch(url, {method:'PUT', headers:{...headers,'content-type':'image/jpeg'},body:new Uint8Array(jpeg)});
    expect((await fetch(url,{method:'PUT'})).status).toBe(401);
    expect((await upload(Buffer.from('invalid'))).status).toBe(400);
    expect(await (await upload(frame)).json()).toMatchObject({ok:true,accepted:true});
    expect(fixture.calls).toHaveLength(0);
    const question = {type:'message.send',surface:'call',conversationId:room,content:'镜头里是什么？',requestId:randomUUID(),camera:ref};
    expect((await send({...question,surface:undefined})).status).toBe(400);
    expect((await send({...question,camera:{session,seq:2}})).status).toBe(409);
    const result = await (await send(question)).json();
    expect(result.ok).toBe(true);
    await fetch(url, {method:'DELETE', headers});
    expect(await (await upload(frame)).json()).toMatchObject({accepted:false});
    expect((await (await send(question)).json()).messageId).toBe(result.messageId);
    await waitNative(() => fixture.calls.length >= 1);
    expect(fixture.calls[0]!.ephemeralObservation).toBe(true);
    expect(fixture.calls[0]!.observationImages?.at(-1)?.data).toBe(frame.toString('base64'));
    expect(JSON.parse(fixture.calls[0]!.prompt).mobileCamera.frames).toBe(1);
    const next = {...question, requestId:randomUUID(),camera:{session:randomUUID(),seq:1,jpeg:frame.toString('base64')}};
    expect((await send(next)).status).toBe(200);
    await waitNative(() => fixture.calls.length >= 2);
    expect(fixture.calls[1]!.observationImages?.at(-1)?.data).toBe(frame.toString('base64'));
    expect((await send({...question, requestId:randomUUID(),camera:undefined})).status).toBe(200);
    await waitNative(() => fixture.calls.length >= 3);
    expect(fixture.calls[2]!.observationImages).toBeUndefined();
    expect(JSON.stringify(await service.handle({type:'state',conversationId:room}))).not.toContain(frame.toString('base64'));
  } finally { gateway?.close(); await fixture.close(); }
});

it('synchronizes cropped portraits and versioned sticker packs without exposing arbitrary media or private prompts', async () => {
  const fixture = await nativeServiceFixture(async () => 'ok');
  const { service, media, root } = fixture;
  const token = 'b'.repeat(64), port = await freePort();
  await writeFile(path.join(root, 'mobile-access.json'), JSON.stringify({ token, port }));
  const gateway = await startMobileGateway({ root, bot: async () => service, media: async () => media, report: () => {} });
  try {
    const base = `http://127.0.0.1:${port}/mobile/v1`;
    const headers = { authorization: 'Bearer ' + token };
    const request = (route: string, body?: object) => fetch(base + route, { headers, ...(body && {method: 'POST', body: JSON.stringify(body)}) });
    const created = await service.handle({ type:'companion.create', name:'Alice', persona:'private instructions', profile:{ kind:'original', summary:'Painter' } });
    const room = created.conversationId!;
    const companionId = service.store.getConversation(room)!.memberIds.find(id => id !== 'user')!;
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await service.handle({ type:'companion.avatar', companionId, avatar:'data:image/png;base64,' + png });
    const hash = createHash('sha256').update(Buffer.from(png,'base64')).digest('hex');
    const snapshot = async (resources = {}) => (await (await request('/requests', { type:'state', conversationId:room, resources })).json()).snapshot;
    const peer = { id: randomUUID(), name: 'Studio', phone: false, online: true, paused: false,
      agents: [{ id: 'specialist-345', name: 'Alice', summary: 'Designer', avatar: 'data:image/png;base64,' + png }] };
    reconcileContacts(service.store, [peer]);
    const remoteId = linkedId(peer.id, peer.agents[0]!.id);
    const initial = await snapshot();
    const remote = initial.companions.find((person: {id:string}) => person.id === remoteId);
    expect(remote).toMatchObject({ name: 'Alice · Studio', summary: 'Designer', avatarHash: hash });
    expect(remote.linked).toEqual({ label: 'Alice', device: 'Studio', online: true, paused: false, available: true });
    expect(initial.companions).toContainEqual(expect.objectContaining({ id:companionId, contactGroup:'好友' }));
    expect(JSON.stringify(initial.companions)).not.toContain(linkedId(peer.id, '@device'));
    expect(JSON.stringify(initial)).not.toContain('private instructions');
    expect(JSON.stringify(initial)).not.toContain(png);
    expect(initial.companions).toContainEqual(expect.objectContaining({ id:companionId, avatarHash:hash, summary:'Painter' }));
    const avatar = '/avatar?id=' + companionId + '&hash=' + hash;
    expect((await fetch(base + avatar)).status).toBe(401);
    expect(Buffer.from(await (await request(avatar)).arrayBuffer()).toString('base64')).toBe(png);
    const versions = {profiles:initial.profileVersion, packs:initial.packsVersion};
    reconcileContacts(service.store, [{ ...peer, online: false }]);
    const unchanged = await snapshot(versions);
    expect(unchanged.companions.find((person: {id:string}) => person.id === remoteId).linked.online).toBe(false);
    expect(JSON.stringify(unchanged.companions)).not.toContain(hash);
    expect(unchanged.stickerPacks).toBeUndefined();
    await service.handle({ type:'companion.avatar', companionId, avatar:null });
    expect((await request(avatar)).status).toBe(404);
    const folder = path.join(root,'album');
    await mkdir(folder);
    await writeFile(path.join(folder,'Hello.png'), Buffer.from(png,'base64'));
    const pack = await media.importStickerPack({ conversationId:room, directory:folder });
    const current = await snapshot(versions);
    expect(current.companions).toContainEqual(expect.objectContaining({ id:companionId, portraitId:'huan-white' }));
    expect(current.stickerPacks).toContainEqual(expect.objectContaining({ id:pack.id, bytes:pack.cover!.size, count:1 }));
    const id = pack.cover!.id;
    const url = '/sticker?conversationId=' + room + '&packId=' + pack.id + '&id=' + id;
    expect(Buffer.from(await (await request(url)).arrayBuffer()).toString('base64')).toBe(png);
    expect(Buffer.from(await (await fetch(base + url, {headers:{...headers,range:'bytes=8-'}})).arrayBuffer())).toEqual(Buffer.from(png,'base64').subarray(8));
    const posters = '/sticker-previews?conversationId=' + room;
    const batch = await (await request(posters, {packId:pack.id, ids:[id]})).json();
    expect(Buffer.from(batch.previews[id], 'base64').toString('ascii',8,12)).toBe('WEBP');
    const otherRoom = service.store.openDirect('builtin-dafeiyu').id;
    expect((await request(url.replace(room, otherRoom))).status).toBe(404);
    expect((await request(posters, {packId:pack.id,ids:['not-in-pack']})).status).toBe(404);
    expect((await request(posters, {packId:pack.id,ids:Array(25).fill(id)})).status).toBe(400);
  } finally { gateway?.close(); await fixture.close(); }
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

it('routes a mobile attachment and one durable message into the same desktop topic and downloads the published output', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-mobile-test-'));
  const media = new BotMediaService({ root: path.join(root, 'media'), builtinRoot: path.resolve('resources/bot-stickers') });
  const token = '9'.repeat(64);
  const port = await freePort();
  const output = path.join(root, 'result.csv');
  await writeFile(output, 'sum\n6\n');
  const calls: BotDshRun[] = [];
  const compactions: { laneId: string; requestId: string }[] = [];
  class Brain extends BotDshBrain {
    constructor() { super({ getHost: async () => { throw Error('Isolated execution adapter'); } }); }
    override async run(input: BotDshRun) {
      const memory = input.laneId.startsWith('memory-');
      if (!memory) calls.push(input);
      return { sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'succeeded' as const,
        text: memory ? '{"notes":[]}' : '已汇总', ...(memory ? {} : { artifacts: [{ path: output }] }) };
    }
    override async close() {}
    override async compact(input: Pick<BotDshRun, 'laneId'>, requestId: string) {
      compactions.push({ laneId: input.laneId, requestId });
      return true;
    }
    override async topicContext(laneId: string) {
      return { source: 'dsh-native-projections' as const, sessionId: BotDshBrain.sessionId(laneId),
        state: 'ready' as const, sampledAt: new Date().toISOString(), pressure: { projectedTokens: 3200, contextWindow: 128000 } };
    }
  }
  let gateway: Awaited<ReturnType<typeof startMobileGateway>>;
  const speech = new DeepSeekSpeech(() => 'fixture');
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
  const synthesize = vi.spyOn(speech, 'play').mockImplementation(async (_text, _streaming, output) => {
    await output(pcm.subarray(0, 3));
    await output(pcm.subarray(3));
  });
  let activeDesktopRoom: string | undefined;
  let ready = false;
  const service = new BotService({ root, media, brain: new Brain(), memory: new NativeServiceMemory(root), desktopMeetingActive: id => id === activeDesktopRoom,
    assertMessageReady: () => { if (!ready) throw new DshMessageNotReadyError('startup', 'DSH 正在启动'); },
    model: () => ({ apiFormat: 'openai_chat', baseUrl: 'http://127.0.0.1:9', model: 'fixture', apiKey: 'fixture' }),
    onEvent: event => gateway?.notify(event) });
  const access = new MobileAccessSettings(root, async manager => {
    gateway = await startMobileGateway({ root, access: manager, port, speech, bot: async () => service, media: async () => media, report: () => undefined });
    return { host: '127.0.0.1', sshPort: 47832, fingerprint: `SHA256:${'A'.repeat(43)}`,
      close: () => gateway?.close(), connected: () => false, disconnect: () => undefined };
  }, async data => data);
  try {
    await access.initialize();
    const pairing = JSON.parse((await access.request({ type: 'pair' })).pairing!.image);
    expect(await access.redeem(pairing.code, token, '测试手机')).toBe(true);
    const base = `http://127.0.0.1:${port}/mobile/v1`;
    const headers = { authorization: `Bearer ${token}` };
    const call = (data: object) => fetch(`${base}/requests`, { method: 'POST', headers, body: JSON.stringify(data) });
    expect((await fetch(`${base}/health`)).status).toBe(401);
    expect((await fetch(`${base}/health`, { headers })).status).toBe(200);
    expect(await (await fetch(`${base}/health`, { headers })).json()).toMatchObject({ pagedSpeech: true });
    expect((await call({ type: 'companion.data.clear', companionId: 'dummy', requestId: 'blocked' })).status).toBe(403);
    const directory = await (await call({ type: 'state' })).json();
    expect(directory.snapshot.companions[0]).not.toHaveProperty('persona');
    const room = directory.snapshot.conversations[0].id as string;
    const blocked = await call({ type: 'message.send', conversationId: room, content: '启动中', requestId: 'cold-phone' });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: expect.stringContaining('DSH 正在启动，本次消息未发送'), retryable: true });
    ready = true;
    const baseline = (await (await call({ type: 'state', inboxAfter: -1 })).json()).snapshot.inbox;
    expect(baseline.messages).toEqual([]);
    const notify = vi.fn(), desktopInbox = new DesktopInbox(service.store, () => {}, notify);
    expect(await (await call({ type: 'user.identity', name: '林舟', bio: '偏好先看简短结论' })).json())
      .toMatchObject({ ok: true, userName: '林舟', userBio: '偏好先看简短结论' });
    expect(await (await call({ type: 'user.identity' })).json()).toMatchObject({ userName: '林舟', userBio: '偏好先看简短结论' });
    const topic = (await service.handle({ type: 'topic.new', conversationId: room, requestId: 'desktop-topic' })).topic!;
    const eventResponse = await fetch(`${base}/events?conversationId=${room}`, { headers });
    const reader = eventResponse.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toContain('"type":"ready"');
    gateway!.notify({ type: 'progress', conversationId: room, messageId: 'reply-fixture', progress: { phase: 'recalling-memory' } });
    gateway!.notify({ type: 'text', conversationId: room, messageId: 'reply-fixture', text: '正在汇总' });
    let live = '';
    while (!live.includes('正在汇总')) live += Buffer.from((await reader.read()).value!).toString();
    expect(live).toContain('"phase":"recalling-memory"');
    expect(live).toContain('"label":"正在检索记忆"');
    expect(live).toContain('"icon":"memory"');
    const upload = await fetch(`${base}/files?conversationId=${room}&name=input.csv`, { method: 'PUT', headers, body: 'n\n1\n2\n3\n' });
    expect(upload.status).toBe(201);
    const attachment = (await upload.json()).attachment;
    expect(attachment.name).toBe('input.csv');
    expect((await fetch(`${base}/files?conversationId=${room}&name=..%2Funsafe`, { method: 'PUT', headers, body: 'x' })).status).toBe(400);
    const request = { type: 'message.send', conversationId: room, content: '汇总 CSV', requestId: 'phone-1', topicId: topic.id, attachmentIds: [attachment.id] };
    const accepted = await (await call(request)).json();
    expect(accepted.ok).toBe(true);
    expect(service.store.getMessage(accepted.messageId)).toMatchObject({
      senderName: '林舟', origin: { kind: 'mobile', label: '测试手机' },
    });
    const sourceId = service.store.getMessage(accepted.messageId)?.origin?.id;
    const renamed = await fetch(`${base}/profile`, { method: 'PUT', headers, body: JSON.stringify({ name: '新设备名' }) });
    expect(await renamed.json()).toMatchObject({ name: '新设备名' });
    expect(access.authenticate(headers.authorization)).toBe(sourceId?.slice('mobile:'.length));
    await call({ type: 'user.identity', name: '林舟', bio: '已改介绍' });
    expect((await (await call(request)).json()).messageId).toBe(accepted.messageId);
    await reader.cancel();
    await waitNative(() => service.store.getMessage(accepted.replyMessageIds[0])?.status === 'sent');
    const state = await (await call({ type: 'state', conversationId: room })).json();
    const result = state.snapshot.messages.find((message: { id: string }) => message.id === accepted.replyMessageIds[0]);
    expect(result.topic.id).toBe(topic.id);
    const inbox = (await (await call({ type: 'state', inboxAfter: baseline.cursor })).json()).snapshot.inbox;
    expect(inbox.messages).toMatchObject([{ room, preview: '已汇总', sender: result.senderName }]);
    const catchUp = (await (await call({ type: 'state', conversationId: room, after: result.sequence, callAfter: baseline.cursor })).json()).snapshot;
    expect(catchUp.callDelivery.messageIds).toContain(result.id);
    expect(catchUp.messages).toContainEqual(expect.objectContaining({ id: result.id, content: result.content }));
    const resumed = (await (await call({ type: 'state', conversationId: room, after: result.sequence, callAfter: catchUp.callDelivery.cursor })).json()).snapshot;
    expect(resumed.callDelivery.messageIds).toEqual([]);
    expect((await (await call({ type: 'state', inboxAfter: inbox.cursor })).json()).snapshot.inbox.messages).toEqual([]);
    desktopInbox.sync(); desktopInbox.sync();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(desktopInbox.snapshot()[room]).toBe(1);
    const reopenedInbox = new DesktopInbox(service.store, () => {}, notify);
    expect(reopenedInbox.snapshot()[room]).toBe(1); reopenedInbox.read(room);
    expect(reopenedInbox.snapshot()[room]).toBeUndefined();
    const audioUrl = `${base}/speech?conversationId=${room}&messageId=${result.id}`;
    for (const encoding of ['gzip', 'identity']) {
      const audio = await fetch(audioUrl, { headers: { ...headers, 'accept-encoding': encoding } });
      expect(audio.status).toBe(200);
      expect(audio.headers.get('content-encoding')).toBe(encoding === 'gzip' ? 'gzip' : null);
      expect(Buffer.from(await audio.arrayBuffer())).toEqual(pcm);
    }
    expect(synthesize).toHaveBeenCalledWith(result.content, false, expect.any(Function), expect.any(AbortSignal));
    const pageAudio = await fetch(`${audioUrl}&pageIndex=0`, { headers });
    expect(Buffer.from(await pageAudio.arrayBuffer())).toEqual(pcm);
    expect((await fetch(`${audioUrl}&pageIndex=-1`, { headers })).status).toBe(400);
    expect(await (await fetch(`${audioUrl}&pageIndex=1`, { headers })).json()).toMatchObject({ error: '这段对白不存在。' });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.prompt).delivery).toMatchObject({
      speaker: { id: 'user', name: '林舟' },
      userProfile: { name: '林舟', bio: '偏好先看简短结论' },
    });
    const download = `${base}/files?conversationId=${room}&messageId=${result.id}&id=${result.attachments[0].id}`;
    expect(await (await fetch(download, { headers })).text()).toBe('sum\n6\n');
    expect(await (await fetch(download, { headers: { ...headers, range: 'bytes=4-4' } })).text()).toBe('6');
    expect((await fetch(download.replace(result.id, accepted.messageId), { headers })).status).toBe(404);
    const member = service.store.getEvent(calls[0]!.eventId)!.companionId;
    const newTopic = { type: 'topic.new', conversationId: room, requestId: 'phone-new-topic' };
    const draft = (await (await call(newTopic)).json()).topic;
    expect(draft.id).not.toBe(topic.id);
    expect((await (await call(newTopic)).json()).topic.id).toBe(draft.id);
    const compact = { type: 'topic.compact', conversationId: room, topicId: topic.id, companionId: member, requestId: 'phone-compact' };
    expect(await (await call({ ...compact, topicId: draft.id })).json()).toMatchObject({
      ok: false, error: '这位伙伴尚未在此话题中开始会话。',
    });
    expect(await (await call({ type: 'topic.select', conversationId: room, topicId: topic.id })).json()).toMatchObject({ ok: true, topic: { id: topic.id } });
    expect(await (await call(compact)).json()).toMatchObject({ ok: true, compacted: true });
    expect(compactions).toEqual([{ laneId: calls[0]!.laneId, requestId: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    expect((await call({ type: 'history.search', conversationId: room, query: 'result.csv' })).status).toBe(403);
    const delta = await (await call({ type: 'state', conversationId: room, after: state.snapshot.cursor })).json();
    expect(delta.snapshot.messages).toEqual([]);
    expect(delta.snapshot.chatRuntime.contexts[member]).toMatchObject({ pressure: { projectedTokens: 3200, contextWindow: 128000 } });
    const tracked = await (await call({ type: 'state', conversationId: room, after: state.snapshot.cursor, tracked: [result.id] })).json();
    expect(tracked.snapshot.messages).toMatchObject([{ id: result.id }]);
    const quote = { type: 'message.send', conversationId: room, content: '请解释刚才的结果', requestId: 'phone-quote', topicId: topic.id, quoteMessageId: result.id };
    const quoted = await (await call(quote)).json();
    expect(quoted.message.quote).toBeUndefined();
    expect((await (await call(quote)).json()).messageId).toBe(quoted.messageId);
    expect((await (await call({ ...quote, quoteMessageId: accepted.messageId })).json()).messageId).toBe(quoted.messageId);
    await waitNative(() => service.store.getMessage(quoted.replyMessageIds[0])?.status === 'sent');
    expect(JSON.parse(calls.at(-1)!.prompt).message.quote).toBeUndefined();
    const transcript = { type: 'state', conversationId: room, history: true };
    expect((await (await call(transcript)).json()).snapshot).toMatchObject({ hasMore: false,
      messages: expect.arrayContaining([expect.objectContaining({ id: quoted.messageId })]) });
    const older = (await (await call({ ...transcript, before: quoted.message.sequence })).json()).snapshot;
    expect(older.messages.map((message: { id: string }) => message.id)).toContain(accepted.messageId);
    expect(older.messages.every((message: { sequence: number }) => message.sequence < quoted.message.sequence)).toBe(true);
    const uploadId = 'b59fd055-8bb4-4cd4-9ce3-2d5dcbb80781';
    const resumable = `${base}/upload?conversationId=${room}&id=${uploadId}`;
    const part = (offset: number, body: string) => fetch(`${resumable}&name=resume.txt&total=6&offset=${offset}`, { method: 'PUT', headers, body });
    expect(await (await part(0, 'abc')).json()).toMatchObject({ offset: 3 });
    expect((await part(0, 'abc')).status).toBe(409);
    expect(await (await fetch(resumable, { headers })).json()).toMatchObject({ offset: 3 });
    const completed = await (await part(3, 'def')).json();
    expect(completed).toMatchObject({ offset: 6, attachment: { name: 'resume.txt', size: 6 } });
    expect(await (await fetch(resumable, { headers })).json()).toEqual(completed);
    const callResult = await (await call({ type: 'call.open', conversationId: room })).json();
    expect(callResult).toMatchObject({ ok: true, callStage: { mode: 'portrait' } });
    const meetingTopic = await (await call({ type: 'topic.new', conversationId: callResult.conversationId, requestId: 'mobile-call' })).json();
    expect(meetingTopic).toMatchObject({ ok: true, topic: { id: expect.any(String) } });
    activeDesktopRoom = room;
    for (const requestId of ['first-plain-turn', 'second-plain-turn']) {
      // This client sends a normal chat message while the desktop meeting is connected.
      // The model above returns committed text without issuing a single tool call.
      const sent = await (await call({ type: 'message.send', conversationId: room, requestId, content: '请汇报。' })).json();
      expect(sent.ok).toBe(true);
      const id = sent.replyMessageIds[0];
      await waitNative(() => service.store.getMessage(id)?.status === 'sent');
      const reply = service.store.getMessage(id)!;
      expect(calls.at(-1)?.workerTools?.some(tool => tool.name === 'call_present')).toBe(true);
      expect(reply.parts?.filter(part => part.presentation)).toEqual([expect.objectContaining({ text: '已汇总' })]);
    }
  } finally {
    access.close();
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

it('pairs a device once, disconnects its live stream, resumes it, and revokes it across restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-mobile-device-'));
  const port = await freePort();
  const start = async (access: MobileAccessSettings) => ({ ...(await startMobileGateway({ root, access, port,
    bot: async () => ({} as BotService), media: async () => { throw new Error('Unexpected media access'); }, report: () => undefined }))!,
    host: '127.0.0.1', sshPort: 47832, fingerprint: `SHA256:${'A'.repeat(43)}` });
  const render = async (text: string) => text;
  let settings = new MobileAccessSettings(root, start, render);
  const base = `http://127.0.0.1:${port}/mobile/v1`;
  const token = 'c'.repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const pair = () => settings.request({ type: 'pair' });
  const health = () => fetch(`${base}/health`, { headers });
  try {
    await settings.initialize();
    expect((await settings.request({ type: 'state' })).state?.running).toBe(true);
    const details = JSON.parse((await pair()).pairing!.image);
    const redeem = (deviceToken = token) => fetch(`${base}/pair`, { method: 'POST', body: JSON.stringify({ code: details.code, token: deviceToken, name: '测试手机' }) });
    expect((await health()).status).toBe(401);
    expect((await redeem()).status).toBe(201);
    expect((await redeem()).status).toBe(201);
    expect((await redeem('d'.repeat(64))).status).toBe(403);
    expect((await health()).status).toBe(200);
    const id = (await settings.request({ type: 'state' })).state!.devices[0]!.id;
    const stream = (await fetch(`${base}/events`, { headers })).body!.getReader();
    expect(Buffer.from((await stream.read()).value!).toString()).toContain('ready');
    expect((await settings.request({ type: 'state' })).state?.devices[0]?.connected).toBe(true);
    const secondCode = JSON.parse((await pair()).pairing!.image).code;
    const secondToken = 'd'.repeat(64), secondHeaders = { authorization: 'Bearer ' + secondToken };
    expect(await settings.redeem(secondCode, secondToken, '第二部手机')).toBe(true);
    const secondStream = (await fetch(base + '/events', { headers: secondHeaders })).body!.getReader();
    expect(Buffer.from((await secondStream.read()).value!).toString()).toContain('ready');
    expect((await settings.request({ type: 'state' })).state?.devices.filter(device => device.connected)).toHaveLength(2);
    await settings.request({ type: 'device.pause', id });
    await expect(stream.read()).rejects.toThrow();
    expect((await health()).status).toBe(401);
    expect(settings.confirmsUnpaired(token)).toBe(false);
    expect((await settings.request({ type: 'device.cleanup' })).cleaned).toBe(0);
    await settings.request({ type: 'device.resume', id });
    expect((await health()).status).toBe(200);
    expect((await fetch(base + '/profile', { method: 'DELETE', headers })).ok).toBe(true);
    expect(settings.confirmsUnpaired(token)).toBe(true);
    expect((await settings.request({ type: 'device.cleanup' })).cleaned).toBe(1);
    expect((await health()).status).toBe(401);
    settings.close();
    settings = new MobileAccessSettings(root, start, render);
    await settings.initialize();
    expect((await settings.request({ type: 'state' })).state?.devices).toMatchObject([{ name: '第二部手机' }]);
    expect((await fetch(base + '/health', { headers: secondHeaders })).ok).toBe(true);
    expect((await health()).status).toBe(401);
  } finally {
    settings.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

it('accepts QR and device SSH credentials and limits forwarding to the companion endpoint', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-mobile-ssh-'));
  const targetPort = await freePort();
  const target = createServer(socket => socket.end('mobile API fixture'));
  await new Promise<void>(resolve => target.listen(targetPort, '127.0.0.1', resolve));
  let port: number;
  const start = async (manager: MobileAccessSettings) => {
    const listener = await startMobileSsh(root, manager, { port: 0, targetPort });
    port = listener.sshPort;
    return { ...listener, connected: () => false };
  };
  const render = async (text: string) => text;
  let access = new MobileAccessSettings(root, start, render);
  const clients = new Set<Client>();
  const login = (username: string, password: string, fingerprint?: string) => new Promise<Client>((resolve, reject) => {
    const client = new Client();
    clients.add(client);
    client.once('ready', () => resolve(client)).on('error', reject).connect({ host: '127.0.0.1', port, username, password,
      ...(fingerprint ? { hostVerifier: (key: Buffer) => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/u, '')}` === fingerprint } : {}),
    });
  });
  try {
    await access.initialize();
    const pair = await access.request({ type: 'pair' });
    expect(pair.state?.running).toBe(true);
    const { code, fingerprint } = JSON.parse(pair.pairing!.image);
    const guest = await login('pair', code, fingerprint);
    const payload = await new Promise<string>((resolve, reject) => {
      guest.forwardOut('127.0.0.1', 0, '127.0.0.1', MOBILE_ACCESS_PORT, (error, stream) => {
        if (error) { reject(error); return; }
        let body = '';
        stream.on('data', (chunk: Buffer) => { body += chunk.toString(); }).on('end', () => resolve(body)).on('error', reject);
      });
    });
    expect(payload).toBe('mobile API fixture');
    await new Promise<void>((resolve, reject) => guest.forwardOut('127.0.0.1', 0, '127.0.0.1', 22, error => error ? resolve() : reject(new Error('Unexpected forwarding access'))));
    await new Promise<void>((resolve, reject) => guest.shell(error => error ? resolve() : reject(new Error('Unexpected shell access'))));
    const token = 'a'.repeat(64);
    expect(await access.redeem(code, token, 'Android')).toBe(true);
    const beforeRestart = await login('mobile', token, fingerprint);
    const closedForRestart = Promise.all([beforeRestart, guest].map(client => new Promise<void>(resolve => client.once('close', resolve))));
    access.close();
    await closedForRestart;
    access = new MobileAccessSettings(root, start, render);
    await access.initialize();
    expect((await access.request({ type: 'state' })).state?.running).toBe(true);
    const device = await login('mobile', token, fingerprint);
    const closed = new Promise<void>(resolve => device.once('close', resolve));
    const id = (await access.request({ type: 'state' })).state!.devices[0]!.id;
    await access.request({ type: 'device.remove', id });
    await closed;
    await expect(login('mobile', token)).rejects.toThrow();
    (await login('check-removed', token, fingerprint)).end();
  } finally {
    for (const client of clients) client.end();
    access.close();
    await new Promise<void>(resolve => target.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

it('starts LAN for a previously disabled profile and persists only approved phones and the display name', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-nearby-'));
  const rename = vi.fn();
  const start = async () => ({ host: '127.0.0.1', sshPort: 47832, fingerprint: 'fixture',
    close() {}, connected: () => false, disconnect() {}, rename });
  let access = new MobileAccessSettings(root, start);
  const token = 'f'.repeat(64);
  try {
    await writeFile(path.join(root, 'mobile-devices.json'), JSON.stringify({ enabled: false, devices: [] }));
    await access.initialize();
    expect((await access.request({ type: 'state' })).state).toMatchObject({ running: true, remoteEnabled: false });
    await access.request({ type: 'host.rename', name: '客厅电脑' });
    expect(rename).toHaveBeenCalledWith('客厅电脑');
    expect(await access.enrollApprovedPhone(token, '测试手机', AbortSignal.abort())).toBe(false);
    expect(access.authenticate('Bearer ' + token)).toBeUndefined();
    expect(await access.enrollApprovedPhone(token, '测试手机', new AbortController().signal)).toBe(true);
    access.close();
    access = new MobileAccessSettings(root, start);
    await access.initialize();
    expect((await access.request({ type: 'state' })).state).toMatchObject({ hostName: '客厅电脑', devices: [{ name: '测试手机' }] });
    expect(access.authenticate('Bearer ' + token)).toBeTruthy();
    await access.request({ type: 'state' });
  } finally {
    access.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('starts both routes by default, remembers a stopped service, and reconnects saved devices when enabled again', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-phone-startup-'));
  const stop = vi.fn(), setRemote = vi.fn();
  const start = vi.fn(async (settings: MobileAccessSettings) => {
    setRemote(settings.remoteEnabled);
    return { host: '127.0.0.1', sshPort: 47832, fingerprint: 'fixture', close: stop,
      connected: () => false, disconnect: () => {}, setRemote };
  });
  const create = () => new MobileAccessSettings(root, start, async payload => payload);
  let settings = create();
  try {
    await settings.initialize();
    expect(setRemote).toHaveBeenLastCalledWith(true);
    const qr = await settings.request({ type: 'pair' });
    const code = JSON.parse(qr.pairing!.image).code;
    const token = 'b'.repeat(64);
    expect(await settings.enrollApprovedPhone(token, 'Test phone', new AbortController().signal)).toBe(true);
    await settings.request({ type: 'remote', enabled: false });
    expect(setRemote).toHaveBeenLastCalledWith(false);
    const off = await settings.request({ type: 'enabled', enabled: false });
    expect(off.state).toMatchObject({ enabled: false, running: false });
    expect(off.pairing).toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(settings.authenticate('Bearer ' + token)).toBeUndefined();
    expect(settings.canPair(code)).toBe(false);
    await expect(settings.request({ type: 'pair' })).rejects.toThrow('未开启');
    settings.close();
    settings = create();
    await settings.initialize();
    expect(start).toHaveBeenCalledTimes(1);
    const on = await settings.request({ type: 'enabled', enabled: true });
    expect(start).toHaveBeenCalledTimes(2);
    expect(setRemote).toHaveBeenLastCalledWith(false);
    expect(on.state).toMatchObject({ enabled: true, running: true, devices: [{ name: 'Test phone' }] });
    expect(settings.authenticate('Bearer ' + token)).toBeTruthy();
    await settings.request({ type: 'state' });
  } finally {
    settings.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('restores a failed fixed endpoint with the saved device, and keeps LAN access when remote is disabled', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-mobile-fixed-'));
  const token = 'b'.repeat(64);
  const endpoint = { host: 'mobile.example.com', sshPort: 443, fingerprint: `SHA256:${'A'.repeat(43)}`,
    transport: 'wss' as const, endpointMode: 'fixed' as const };
  const connectors: { alive: boolean; close(): void }[] = [];
  const start = vi.fn(async () => {
    if (connectors.length === 1 && start.mock.calls.length === 2) throw new Error('公网入口连接超时。');
    const connector = { alive: true, close() { this.alive = false; } };
    connectors.push(connector);
    return { ...endpoint, alive: () => connector.alive, close: () => connector.close(),
      connected: () => false, disconnect: () => undefined };
  });
  let settings = new MobileAccessSettings(root, start, async value => value, true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await settings.initialize();
    const pair = await settings.request({ type: 'pair' });
    const qr = JSON.parse(pair.pairing!.image);
    expect(qr).toMatchObject({ host: endpoint.host, fingerprint: endpoint.fingerprint, transport: endpoint.transport });
    expect(await settings.redeem(qr.code, token, 'Android')).toBe(true);
    const deviceId = settings.authenticate(`Bearer ${token}`);
    expect(deviceId).toBeTruthy();
    settings.close();

    settings = new MobileAccessSettings(root, start, async value => value, true);
    await settings.initialize();
    expect((await settings.request({ type: 'state' })).state).toMatchObject({
      enabled: true, running: false, endpointMode: 'fixed',
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await settings.request({ type: 'state' })).state).toMatchObject({ running: true });
    expect(settings.authenticate(`Bearer ${token}`)).toBe(deviceId);

    connectors.at(-1)!.alive = false;
    await vi.advanceTimersByTimeAsync(5_000);
    // Drain the serialized monitor behind any pending last-seen disk write.
    await settings.request({ type: 'state' });
    expect(start).toHaveBeenCalledTimes(4);
    expect(settings.authenticate(`Bearer ${token}`)).toBe(deviceId);
    await settings.request({ type: 'remote', enabled: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(start).toHaveBeenCalledTimes(4);
    expect(settings.authenticate(`Bearer ${token}`)).toBe(deviceId);
  } finally {
    settings.close();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

it('updates the same open LAN invitation when the public route changes without disturbing saved devices', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-mobile-routes-'));
  const lan = { hosts: ['192.168.1.7'], port: 47832 };
  let remote: string | undefined;
  const access = new MobileAccessSettings(root, async () => ({
    get host() { return remote ?? lan.hosts[0]!; },
    get sshPort() { return remote ? 443 : lan.port; },
    get transport() { return remote ? 'wss' as const : undefined; },
    fingerprint: 'SHA256:' + 'A'.repeat(43), lan,
    close() {}, connected: () => false, disconnect() {},
  }), async value => value);
  try {
    const initial = JSON.parse((await access.request({ type: 'pair' })).pairing!.image);
    remote = 'current.example.com';
    const ready = JSON.parse((await access.request({ type: 'state' })).pairing!.image);
    expect(ready).toMatchObject({ lan, code: initial.code, fingerprint: initial.fingerprint, host: remote, transport: 'wss' });
    const token = '8'.repeat(64);
    expect(await access.redeem(initial.code, token, 'Phone')).toBe(true);
    const id = access.authenticate('Bearer ' + token);
    remote = undefined;
    expect((await access.request({ type: 'state' })).pairing).toBeUndefined();
    expect(access.remoteHost()).toBeUndefined();
    expect(access.authenticate('Bearer ' + token)).toBe(id);
    expect((await access.request({ type: 'state' })).state?.devices).toHaveLength(1);
  } finally {
    access.close();
    await rm(root, { recursive: true, force: true });
  }
});


it('mirrors a live native prompt through the mobile gateway without exposing native IDs or replaying consent', async () => {
  const token = 'a'.repeat(64), received = vi.fn();
  let ready = false;
  const fixture = await nativeServiceFixture(async run => {
    await new Promise<void>(resolve => {
      const frame = {nativeSessionId:'native-private', receivedAt:new Date().toISOString()};
      run.onEvent?.({...frame,sequence:1,type:'approval_required',scope:'application',toolName:'画图',
        text:JSON.stringify({requestId:'opaque-private'})}, async (id, approved) => {
        received(id,approved);
        run.onEvent?.({...frame,sequence:2,type:'approval_decided',text:JSON.stringify({requestId:id,outcome:'rejected'})});
        resolve();return true;
      });
      ready = true;
      run.signal?.addEventListener('abort',()=>resolve(),{once:true});
    });
    return '操作已拒绝';
  });
  const {service,root,media} = fixture, port = await freePort();
  await writeFile(path.join(root,'mobile-access.json'),JSON.stringify({token,port}));
  const gateway = await startMobileGateway({root,bot:async()=>service,media:async()=>media,report:()=>undefined});
  const mobile = async (data:object) => (await fetch('http://127.0.0.1:'+port+'/mobile/v1/requests',{method:'POST',
    headers:{authorization:'Bearer '+token},body:JSON.stringify(data)})).json();
  try {
    const conversationId = (await service.handle({type:'state'})).snapshot!.conversations.find(r=>r.kind==='direct')!.id;
    const sent = await mobile({type:'message.send',conversationId,content:'画画',requestId:'paint'});
    await waitNative(()=>ready);
    const snapshot = (await mobile({type:'state',conversationId})).snapshot;
    const pending=snapshot.pendingActions[0];
    expect((await mobile({type:'state'})).snapshot.conversations).toContainEqual(expect.objectContaining({id:conversationId,waiting:'approval'}));
    expect(pending).toMatchObject({text:'画图',scope:'application',messageId:sent.replyMessageIds[0]});
    expect(JSON.stringify(snapshot)).not.toContain('opaque-private');
    const decision={type:'execution.approval',messageId:pending.messageId,approvalId:pending.id,approved:false};
    expect((await mobile({...decision,messageId:'other'})).ok).toBe(false);
    expect((await mobile(decision)).ok).toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith('opaque-private',false);
    await waitNative(()=>service.store.getMessage(pending.messageId)?.status==='sent');
    expect((await mobile({...decision,approved:true})).ok).toBe(false);
    const done=(await mobile({type:'state',conversationId})).snapshot;
    expect(done.pendingActions).toEqual([]);
    expect(done.conversations.find((room: {id:string})=>room.id===conversationId).waiting).toBeUndefined();
    const trace=await mobile({type:'execution.trace',conversationId,messageId:pending.messageId});
    expect(trace.ok).toBe(true);
    expect(JSON.stringify(trace)).not.toContain('opaque-private');
    expect((await mobile({type:'execution.trace',conversationId:'another',messageId:pending.messageId})).ok).toBe(false);
    expect(done.messages.at(-1).flow).toMatchObject([{item:{kind:'approval',decision:{outcome:'declined'}}}]);
  } finally {gateway?.close();await fixture.close();}
});

it('shares topic app changes in both directions and resolves only tracks published into the mobile conversation', async () => {
  const token = 'c'.repeat(64);
  const musicTrack = { id: '12', name: '单曲', artists: ['作者'], album: '', coverUrl: '', durationMs: 60000 };
  const fixture = await nativeServiceFixture(async run => {
    await nativeCallback(run, 'music', { action: 'play', playlistId: '7', trackId: '12' });
    await nativeCallback(run, 'bilibili_video', { action: 'play', video: 'BV1B7411m7LV' });
    return '一起听，一起看。';
  }, {
    musicTool: async () => ({}),
    prepareMusicShare: async (id, input) => ({ id, title: '单曲', preview: ['单曲'], mode: input.mode, queue: input.queue, trackCount: 1 }),
    videoTool: async () => ({ card: { videoId: 'BV1B7411m7LV', page: 2, title: '视频第二集' } }),
  });
  const { service, root, media } = fixture;
  const port = await freePort();
  await writeFile(path.join(root, 'mobile-access.json'), JSON.stringify({ token, port }));
  const gateway = await startMobileGateway({ root, bot: async () => service, media: async () => media, report: () => undefined,
    music: { catalog: async () => ({ id: '7', name: '歌单', trackCount: 1, tracks: [musicTrack], coverUrl: '' }),
      track: async () => ({ trackId: '12', url: 'https://music.126.net/sample.mp3' }) },
  });
  const base = `http://127.0.0.1:${port}/mobile/v1`;
  const headers = { authorization: 'Bearer ' + token };
  const mobile = async (data: object) => (await fetch(base + '/requests', { method: 'POST', headers, body: JSON.stringify(data) })).json();
  try {
    const room = (await service.handle({ type: 'state' })).snapshot!.conversations.find(r => r.kind === 'direct')!.id;
    const state = async () => (await mobile({ type: 'state', conversationId: room, history: true })).snapshot;
    await service.handle({ type: 'app.connect', conversationId: room, appId: 'music' });
    const runtime = (await state()).chatRuntime;
    expect(runtime.apps).toEqual(['music']);
    const topicId = runtime.topic.id;
    expect((await mobile({type:'app.connect', conversationId:room, topicId, appId:'box'})).ok).toBe(true);
    expect((await state()).chatRuntime.apps).toContain('box');
    expect((await mobile({type:'app.detach',conversationId:room,topicId,appId:'box'})).ok).toBe(true);
    expect((await mobile({ type: 'app.connect', conversationId: room, topicId, appId: 'video' })).ok).toBe(true);
    expect((await service.handle({ type: 'state', conversationId: room })).snapshot?.chatRuntime?.apps).toEqual(['music','video']);
    const sent = await mobile({ type: 'message.send', conversationId: room, topicId, content: '放音乐和视频', requestId: 'both-cards' });
    await waitNative(() => service.store.getMessage(sent.replyMessageIds[0])?.status === 'sent');
    const message = (await state()).messages.find((m: {id:string}) => m.id === sent.replyMessageIds[0]);
    expect(message.displayContent).toBe('一起听，一起看。');
    expect(message.cards).toMatchObject([{ kind: 'music', title: '单曲' }, { kind: 'video', videoId: 'BV1B7411m7LV', page: 2, player: expect.stringContaining('p=2') }]);
    const query = new URLSearchParams({ conversationId: room, messageId: message.id, cardId: message.cards[0].id });
    const music = (extra = '') => fetch(base + '/card-music?' + query + extra, { headers });
    expect((await (await music()).json()).tracks).toMatchObject([{ id: '12' }]);
    expect((await (await music('&trackId=12')).json()).stream.trackId).toBe('12');
    expect((await music('&trackId=99')).status).toBe(404);
    const next = (await mobile({ type: 'topic.new', conversationId: room, requestId: 'new-room-topic' })).topic;
    expect(next.id).not.toBe(topicId);
    expect((await state()).chatRuntime.apps).toEqual(['music', 'video']);
    await mobile({ type: 'app.detach', conversationId: room, topicId: next.id, appId: 'music' });
    await service.handle({ type: 'topic.select', conversationId: room, topicId });
    expect((await service.handle({ type: 'state', conversationId: room })).snapshot?.chatRuntime?.apps).toEqual(['video']);
    await service.handle({ type: 'app.detach', conversationId: room, topicId, appId: 'video' });
    expect((await state()).chatRuntime.apps).toEqual([]);
    expect((await music()).status).toBe(403);
    await expect(service.handle({ type: 'message.send', conversationId: room, requestId: 'stale-app', content: '继续', apps: ['music'] })).rejects.toThrow('已关闭');
    expect((await mobile({type:'execution.workbench', messageId:message.id})).ok).toBe(false);
    await service.handle({ type: 'app.connect', conversationId: room, appId: 'music' });
    expect((await music()).ok).toBe(true);
  } finally { gateway?.close(); await fixture.close(); }
});

it('limits the pinned local HTTPS listener to files from currently paired devices', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-pinned-files-'));
  const token = 'd'.repeat(64), headers = { authorization: 'Bearer ' + token };
  let gateway: Awaited<ReturnType<typeof startMobileGateway>>;
  const bot = {store: {getConversation: () => ({kind: 'direct', memberIds: ['user']})}} as unknown as BotService;
  const access = new MobileAccessSettings(root, async manager => {
    gateway = await startMobileGateway({ root, access: manager, port: 0, lanTransferPort: 0, bot: async () => bot,
      media: async () => { throw Error('Unexpected media lookup'); }, report: () => {} });
    return { host: '127.0.0.1', sshPort: 47832, fingerprint: 'test', connected: () => false,
      disconnect: id => gateway?.disconnect(id), close: () => gateway?.close() };
  });
  try {
    await access.initialize();
    await access.enrollApprovedPhone(token, 'Test phone', new AbortController().signal);
    const health = await (await fetch('http://127.0.0.1:' + gateway!.port + '/mobile/v1/health', {headers})).json();
    const { port, sha256 } = health.lanTransfers;
    // Read the leaf without sending any credentials, then authenticate its DER against SSH health.
    const leaf = await new Promise<Buffer>((resolve, reject) => {
      const socket = connectTls({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        resolve(socket.getPeerCertificate().raw); socket.end();
      });
      socket.on('error', reject);
    });
    expect(createHash('sha256').update(leaf).digest('hex')).toBe(sha256);
    const ca = '-----BEGIN CERTIFICATE-----\n' + leaf.toString('base64') + '\n-----END CERTIFICATE-----';
    const status = (path: string, paired = true) => new Promise<number | undefined>((resolve, reject) => {
      httpsGet({ hostname: '127.0.0.1', port, path: '/mobile/v1/' + path, ca, servername: 'worldlinebox.local',
        headers: paired ? headers : {}, agent: false }, response => {
        response.resume(); response.on('end', () => resolve(response.statusCode));
      }).on('error', reject);
    });
    const file = 'upload?conversationId=room&id=' + randomUUID();
    expect(await status(file, false)).toBe(401);
    expect(await status('requests')).toBe(403);
    expect(await status('pair')).toBe(403);
    expect(await status(file)).toBe(200);
    const id = (await access.request({type:'state'})).state!.devices[0]!.id;
    await access.request({type:'device.pause', id});
    expect(await status(file)).toBe(401);
  } finally { access.close(); await rm(root, {recursive:true, force:true, maxRetries:4, retryDelay:80}); }
});
