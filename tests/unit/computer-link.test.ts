import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { utils } from 'ssh2';
import { ComputerLink } from '../../src/main/companion-bot/computer-link';
import { ComputerWire } from '../../src/main/companion-bot/computer-wire';
import { ComputerStore } from '../../src/main/companion-bot/computer-store';
import type { discoverComputers } from '../../src/main/companion-bot/computer-discovery';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import { mobileAddressRecord, readAddressRecord } from '../../src/main/companion-bot/mobile-address-book';
import { parseInvite } from '../../src/main/companion-bot/computer-transport';
import type { ComputerReply, ComputerTurn } from '../../src/main/companion-bot/computer-tasks';

const customAvatar =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/q842RgAAAABJRU5ErkJggg==';
async function createPc(name: string, existing?: string, discover?: typeof discoverComputers) {
  const root = existing ?? (await mkdtemp(path.join(tmpdir(), 'wlb-pc-')));
  const turns: ComputerTurn[] = [];
  const pc = new ComputerLink({
    root,
    discover,
    name: () => name,
    allowRemote: () => false,
    encrypt: (x) => x,
    decrypt: (x) => x,
    local: async () => [
      { id: 'a', name: name + '代理' },
      { id: 'private', name: '橘幼鲸', avatar: customAvatar },
    ],
    run: async (turn) => {
      turns.push(turn);
      turn.draft('核对中');
      if (turn.content === '等待')
        return new Promise<ComputerReply>((_, reject) => turn.signal.addEventListener('abort', () => reject(Error())));
      return {content:'已完成', files:[{name:'答复.md',bytes:Buffer.from('附件内容')}]};
    },
  });
  const mobile = new MobileAccessSettings(root, async () => {
    throw Error();
  });
  const ssh = await startMobileSsh(root, mobile, { port: 0, computers: pc });
  const start = () => pc.start(() => ({ fingerprint: ssh.fingerprint, port: ssh.sshPort, hosts: ['127.0.0.1'] }));
  start();
  return {
    pc,
    root,
    fingerprint: ssh.fingerprint,
    port: ssh.sshPort,
    mobile,
    turns,
    start,
    state: async () => (await pc.request({ type: 'state' })).state!,
    close: async (keep = false) => {
      pc.close();
      ssh.close();
      if (!keep) await rm(root, { force: true, recursive: true, maxRetries: 4 });
    },
  };
}

it('validates generated host keys before saving and reuses the valid identity', async () => {
  const generate = vi.spyOn(utils,'generateKeyPairSync').mockReturnValueOnce({public:'invalid', private:'invalid'});
  try {
    const first = await createPc('首台');
    await first.close(true);
    const saved = generate.mock.calls.length;
    expect(saved).toBeGreaterThan(1);
    const reopened = await createPc('首台',first.root);
    try {
      expect(reopened.fingerprint).toBe(first.fingerprint);
      expect(generate.mock.calls.length).toBe(saved);
    } finally { await reopened.close(); }
  } finally { generate.mockRestore(); }
});

it('pairs two isolated profiles over SSH, delegates with files, reconnects and revokes access', async () => {
  const a = await createPc('甲'),
    b = await createPc('乙');
  try {
    const invitation = (await a.pc.request({ type: 'invite' })).invitation!;
    const { code } = parseInvite(invitation);
    expect(a.mobile.canPair(code)).toBe(false);
    await b.pc.request({ type: 'join', invitation });
    await vi.waitFor(async () => expect((await a.state()).peers[0]?.name).toBe('乙'));
    const left = (await a.state()).peers[0]!,
      right = (await b.state()).peers[0]!;
    await vi.waitFor(() => expect(a.pc.directory()[0]?.agents.map((a) => a.name)).toEqual(['乙代理', '橘幼鲸']));
    expect(a.pc.authorize(code + 'c'.repeat(64))).toBeUndefined();
    expect(JSON.stringify(left)).not.toContain('encrypted');
    const bytes = Buffer.alloc(257000, 77);
    const send = {
      peer: left.id,
      agent: 'a',
      content: '核对',
      files: [{ name: '资料.bin', bytes }],
      signal: new AbortController().signal,
      thread: 'peer-chat',
      sender: 'a',
      requestId: randomUUID(),
      draft: vi.fn(),
    };
    const result = await a.pc.exchange(send);
    expect(result.content).toBe('已完成');
    expect(result.files[0]?.bytes.toString()).toBe('附件内容');
    expect(b.turns[0]?.files[0]?.bytes.equals(bytes)).toBe(true);
    expect(b.turns[0]?.sender).toBe('a');
    expect(b.turns[0]).not.toHaveProperty('grant');
    expect(a.turns).toHaveLength(0);
    await a.pc.exchange({
      ...send,
      thread: 'user-chat',
      sender: undefined,
      requestId: randomUUID(),
      content: '直接对话',
      files: [],
    });
    expect(b.turns[1]?.content).toBe('直接对话');
    expect(b.turns[1]?.thread).not.toBe(b.turns[0]?.thread);
    expect(b.turns[1]?.files).toEqual([]);
    const controller = new AbortController();
    const waiting = a.pc.exchange({
      ...send,
      content: '等待',
      requestId: randomUUID(),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(b.turns).toHaveLength(3));
    controller.abort();
    await expect(waiting).rejects.toThrow('已停止');
    await vi.waitFor(() => expect(b.turns.at(-1)?.signal.aborted).toBe(true));
    b.pc.stop();
    await vi.waitFor(async () => expect((await a.state()).peers[0]!.route).toBeUndefined());
    b.start();
    await vi.waitFor(async () => expect((await b.state()).peers[0]?.route).toBe('lan'), { timeout: 5000 });
    await b.pc.exchange({ ...send, peer: right.id, requestId: randomUUID() });
    expect(a.turns.at(-1)?.agent).toBe('a');
    // Now restart the original inviter, which must also be able to dial back.
    a.pc.stop();
    await vi.waitFor(async () => expect((await b.state()).peers[0]?.route).toBeUndefined());
    a.start();
    await vi.waitFor(async () => expect((await a.state()).peers[0]?.route).toBe('lan'), { timeout: 3500 });
    b.pc.sendNote(right.id, '双向消息', [{ name: '交付.bin', bytes }]);
    await vi.waitFor(() => expect(a.pc.inbox(0).at(-1)?.content).toBe('双向消息'));
    const file = a.pc.inbox(0).at(-1)!.files[0]!;
    expect(a.pc.file(file.id, left.id)?.bytes.equals(bytes)).toBe(true);
    await a.pc.request({ type: 'remove', peer: left.id });
    expect(a.pc.file(file.id, left.id)).toBeUndefined();
    expect((await a.state()).peers).toEqual([]);
  } finally {
    await b.close();
    await a.close();
  }
}, 20000);

it('rediscovers a paired PC after both profiles restart with stale IPs and ports, without a new invite', async () => {
  let a = await createPc('A'),
    b = await createPc('B');
  try {
    await b.pc.request({ type: 'join', invitation: (await a.pc.request({ type: 'invite' })).invitation! });
    await vi.waitFor(async () => expect((await a.state()).peers[0]?.name).toBe('B'));
    const id = (await a.state()).peers[0]!.id;
    await vi.waitFor(async () => expect((await b.state()).peers[0]?.agents[0]?.id).toBe('a'));
    for (const pc of [a, b])
      await vi.waitFor(() => expect(pc.pc.directory()[0]?.agents[1]?.avatar).toBe(customAvatar));
    const fingerprint = b.fingerprint;
    for (const pc of [a, b]) {
      await pc.close(true);
      const store = new ComputerStore(pc.root);
      const peer = [...store.peers.values()][0]!;
      peer.dial!.address.hosts = ['192.0.2.1'];
      peer.dial!.address.port = 1;
      store.save(peer);
      store.close();
    }
    const packets = vi.spyOn(ComputerWire.prototype, 'send');
    b = await createPc('B-renamed', b.root);
    expect(b.fingerprint).toBe(fingerprint);
    const discover = vi.fn(async () => new Map([[fingerprint, { host: '127.0.0.1', port: b.port }]]));
    a = await createPc('A', a.root, discover);
    await vi.waitFor(
      async () =>
        expect((await a.state()).peers[0]).toMatchObject({
          id,
          name: 'B-renamed',
          route: 'lan',
          agents: [
            { id: 'a', name: 'B-renamed代理' },
            { id: 'private', name: '橘幼鲸' },
          ],
        }),
      { timeout: 4000 },
    );
    expect(a.pc.directory()[0]?.agents[1]?.avatar).toBe(customAvatar);
    expect(packets.mock.calls.some(([packet]) => packet.type === 'avatar.get' || packet.type === 'avatar')).toBe(
      false,
    );
    packets.mockRestore();
    expect(discover).toHaveBeenCalledWith(new Set([fingerprint]), expect.any(AbortSignal));
    expect((await b.state()).peers).toHaveLength(1);
    expect((await b.state()).peers[0]!.route).toBe('lan');
    await a.pc.request({ type: 'pause', peer: id, paused: true });
    await a.close(true);
    a = await createPc('A', a.root, discover);
    expect((await a.state()).peers[0]).toMatchObject({ id, paused: true, route: undefined });
    expect(discover).toHaveBeenCalledTimes(1);
    await a.pc.request({ type: 'pause', peer: id, paused: false });
    await vi.waitFor(async () => expect((await a.state()).peers[0]!.route).toBe('lan'), { timeout: 4000 });
    await a.pc.request({ type: 'remove', peer: id });
    await a.close(true);
    a = await createPc('A', a.root, discover);
    expect((await a.state()).peers).toEqual([]);
    expect(discover).toHaveBeenCalledTimes(2);
  } finally {
    await a.close();
    await b.close();
  }
}, 15000);

it('verifies sealed temporary addresses, freshness and the per-device key', () => {
  const key = 'c'.repeat(64),
    host = 'rotated.trycloudflare.com';
  const { body } = mobileAddressRecord(key, 'ssh-host', host);
  expect(readAddressRecord(key, 'ssh-host', body).host).toBe(host);
  expect(() => readAddressRecord(key, 'wrong', body)).toThrow();
  expect(() => readAddressRecord(key, 'ssh-host', body, Date.now() + 4000000)).toThrow();
  body[2] = body[2]! ^ 1;
  expect(() => readAddressRecord(key, 'ssh-host', body)).toThrow();
});

it('flags a LAN-only invitation when a remote entrance becomes available or rotates', async () => {
  const {pc, fingerprint, port, state, close} = await createPc('甲');
  let remote: string | undefined;
  pc.start(() => ({ fingerprint, port, hosts:['127.0.0.1'], remote }));
  try {
    const lan = await pc.request({type:'invite'});
    expect(lan.state?.invitationStale).toBe(false);
    remote = 'new.trycloudflare.com';
    expect((await state()).invitationStale).toBe(true);
    const renewed = await pc.request({type:'invite'});
    expect(renewed.state?.invitationStale).toBe(false);
    expect(parseInvite(renewed.invitation!).address.remote).toBe(remote);
    expect(pc.authorize(parseInvite(lan.invitation!).code + 'b'.repeat(64))).toBeUndefined();
    remote = 'changed.trycloudflare.com';
    expect((await state()).invitationStale).toBe(true);
  } finally { await close(); }
});

it('repairs a stale route with a fresh invite while preserving the original pair, pause and conversation', async () => {
  let office = await createPc('office'), home = await createPc('home');
  try {
    await home.pc.request({ type:'join', invitation:(await office.pc.request({type:'invite'})).invitation! });
    await vi.waitFor(async () => expect((await office.state()).peers[0]?.name).toBe('home'));
    const officeId = (await home.state()).peers[0]!.id;
    const homeId = (await office.state()).peers[0]!.id;
    home.pc.sendNote(officeId, 'before', []);
    await vi.waitFor(() => expect(office.pc.inbox(0).at(-1)?.content).toBe('before'));
    for (const pc of [office,home]) {
      await pc.close(true);
      const store = new ComputerStore(pc.root);
      const peer = [...store.peers.values()][0]!;
      peer.dial!.address.hosts = [];
      store.save(peer);
      store.close();
    }
    office = await createPc('office', office.root);
    home = await createPc('home', home.root);
    await vi.waitFor(async () => expect((await home.state()).peers[0]?.connectionIssue).toContain('局域网未连通'));
    const invite = (await office.pc.request({type:'invite'})).invitation!;
    await office.pc.request({type:'pause',peer:homeId,paused:true});
    await expect(home.pc.request({type:'join', invitation:invite})).rejects.toThrow();
    expect((await office.state()).peers).toEqual([expect.objectContaining({id:homeId,paused:true})]);
    await office.pc.request({type:'pause',peer:homeId,paused:false});
    await home.pc.request({type:'join', invitation:invite});
    await vi.waitFor(async () => expect((await office.state()).peers).toEqual([expect.objectContaining({id:homeId,route:'lan'})]));
    expect((await office.state()).expires).toBeUndefined();
    expect((await home.state()).peers).toEqual([expect.objectContaining({id:officeId,route:'lan'})]);
    expect((await home.state()).peers[0]?.connectionIssue).toBeUndefined();
    expect(office.pc.inbox(0).at(-1)?.content).toBe('before');
    office.pc.sendNote(homeId,'after',[]);
    await vi.waitFor(() => expect(home.pc.inbox(0).at(-1)?.content).toBe('after'));
  } finally { await home.close(); await office.close(); }
}, 15000);

// Leave the SSH socket open but swallow replies from one direction. A
// half-open channel must neither accept new tasks nor keep its online badge.
it('detects a missing return path, clears receipts and reconnects without replaying tasks', async () => {
  const a = await createPc('A'), b = await createPc('B');
  const original = ComputerWire.prototype.send;
  let cut = false;
  let dropped = 0;
  const intercept = vi.spyOn(ComputerWire.prototype, 'send').mockImplementation(function(this: ComputerWire, packet, files) {
    if (cut && (packet.type === 'pong' || packet.type === 'received')) { dropped++; return; }
    return original.call(this, packet, files);
  });
  const now = Date.now.bind(Date);
  let offset = 0;
  const clock = vi.spyOn(Date,'now').mockImplementation(() => now() + offset);
  try {
    await b.pc.request({type:'join', invitation:(await a.pc.request({type:'invite'})).invitation!});
    await vi.waitFor(() => expect(a.pc.directory()[0]?.online).toBe(true));
    const id = b.pc.directory()[0]!.id;
    const receipt = vi.fn();
    const success = vi.fn();
    b.pc.sendNote(id,'连通',[],randomUUID(),true,success);
    await vi.waitFor(() => expect(success).toHaveBeenCalledWith(true));
    cut = true;
    b.pc.sendNote(id,'收件回执丢失',[],randomUUID(),true,receipt);
    offset = 2_000;
    const result = b.pc.exchange({peer:id,agent:'a',content:'不要重放',files:[],thread:'test',
      signal:new AbortController().signal,requestId:randomUUID(),draft:vi.fn()}).then(() => 'accepted', e => (e as Error).message);
    await vi.waitFor(() => expect(dropped).toBeGreaterThanOrEqual(2));
    offset = 19_000;
    expect(b.pc.directory()[0]?.online).toBe(false);
    expect((await b.state()).peers[0]?.route).toBeUndefined();
    cut = false;
    b.start();
    expect(await result).toContain('未确认连接');
    expect(receipt).toHaveBeenCalledExactlyOnceWith(false);
    await vi.waitFor(() => expect(a.pc.directory()[0]?.online && b.pc.directory()[0]?.online).toBe(true), {timeout:6000});
    expect(a.turns).toHaveLength(0);
    expect(a.pc.inbox(0).filter(x=>x.content==='收件回执丢失')).toHaveLength(1);
  } finally {
    clock.mockRestore();
    intercept.mockRestore();
    await b.close();
    await a.close();
  }
}, 15000);
