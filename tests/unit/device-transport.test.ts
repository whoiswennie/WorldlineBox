import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createWebSocketStream, WebSocketServer } from 'ws';
import type * as WS from 'ws';
import { ComputerLink } from '../../src/main/companion-bot/computer-link';
import { startMobileGateway } from '../../src/main/companion-bot/mobile-gateway';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import { dialComputer, makeInvite } from '../../src/main/companion-bot/computer-transport';
import { verifyTunnelRoute } from '../../src/main/companion-bot/mobile-public-tunnel';
import { ComputerWire } from '../../src/main/companion-bot/computer-wire';

const tunnel = vi.hoisted(() => ({ port: 0, url: '' }));
vi.mock('ws', async (importOriginal) => {
  const ws = await importOriginal<typeof WS>();
  return {
    ...ws,
    WebSocket: class extends ws.WebSocket {
      constructor(url: string, options?: WS.ClientOptions) {
        tunnel.url = url;
        super('ws://127.0.0.1:' + tunnel.port + new URL(url).pathname, { headers: options?.headers });
      }
    },
  };
});

it('opens the remote SSH subsystem over the WebSocket tunnel and verifies the pinned host', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pc-tunnel-'));
  const access = new MobileAccessSettings(root, async () => {
    throw Error();
  });
  const server = createServer(),
    ws = new WebSocketServer({ server, path: '/worldlinebox-ssh', maxPayload: 128 * 1024 });
  let bytes: Buffer | undefined;
  const password = randomBytes(32).toString('hex');
  const ssh = await startMobileSsh(root, access, {
    port: 0,
    computers: {
      authorize: (attempt) =>
        attempt !== password
          ? undefined
          : (stream) => {
              new ComputerWire(
                stream,
                (_packet, files) => {
                  bytes = files[0]?.bytes;
                },
                () => undefined,
              );
            },
    },
  });
  ws.on('connection', (socket) => {
    const duplex = createWebSocketStream(socket),
      upstream = connect(ssh.sshPort, '127.0.0.1');
    upstream.on('error', () => duplex.destroy());
    duplex.on('error', () => upstream.destroy());
    duplex.pipe(upstream).pipe(duplex);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  tunnel.port = (server.address() as { port: number }).port;
  const endpoint = { fingerprint: ssh.fingerprint, remote: 'tunnel.example.com', hosts: [], port: 1 };
  const signal = AbortSignal.timeout(15000);
  try {
    await expect(dialComputer(endpoint, password, signal, false)).rejects.toThrow();
    expect(tunnel.url).toBe('');
    await expect(
      dialComputer({ ...endpoint, fingerprint: 'SHA256:' + 'A'.repeat(43) }, password, signal, true),
    ).rejects.toThrow();
    const { stream, route } = await dialComputer(endpoint, password, signal, true);
    expect(route).toBe('remote');
    expect(tunnel.url).toBe('wss://tunnel.example.com/worldlinebox-ssh');
    const wire = new ComputerWire(
      stream,
      () => undefined,
      () => undefined,
    );
    const content = randomBytes(3 * 1024 * 1024);
    wire.send({ type: 'note', id: randomUUID(), content: '远程' }, [{ name: 'test.bin', bytes: content }]);
    await vi.waitFor(() => expect(bytes?.equals(content)).toBe(true), { timeout: 5000 });
    wire.close();
  } finally {
    ssh.close();
    for (const socket of ws.clients) socket.terminate();
    ws.close();
    server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 20000);

it('keeps an active remote session until delivery is acknowledged, then prefers the rediscovered LAN route', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pc-return-'));
  const server = createServer();
  const sockets = new WebSocketServer({ server, path: '/worldlinebox-ssh' });
  const access = new MobileAccessSettings(root, async () => {
    throw Error();
  });
  const code = randomBytes(32).toString('hex');
  let token: string | undefined;
  let ack: (() => void) | undefined;
  const ssh = await startMobileSsh(root, access, {
    port: 0,
    computers: {
      authorize(password) {
        if (!token && password.startsWith(code)) token = password.slice(code.length);
        else if (!token || token !== password) return;
        return (stream) => {
          const wire = new ComputerWire(
            stream,
            (packet) => {
              if (packet.type === 'catalog') wire.send({type:'catalog', name:'fixture', agents:[]});
              if (packet.type === 'note') ack = () => wire.send({ type: 'received', id: packet.id });
            },
            () => undefined,
          );
        };
      },
    },
  });
  sockets.on('connection', (socket) => {
    const duplex = createWebSocketStream(socket);
    const upstream = connect(ssh.sshPort, '127.0.0.1');
    upstream.on('error', () => duplex.destroy());
    duplex.on('error', () => upstream.destroy());
    duplex.pipe(upstream).pipe(duplex);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  tunnel.port = (server.address() as { port: number }).port;
  const discover = vi.fn(async () => new Map([[ssh.fingerprint, { host: '127.0.0.1', port: ssh.sshPort }]]));
  const pc = new ComputerLink({
    root,
    name: () => 'test',
    allowRemote: () => true,
    local: async () => [],
    run: async () => ({content:'',files:[]}),
    encrypt: (x) => x,
    decrypt: (x) => x,
    discover,
  });
  pc.start(() => ({ fingerprint: 'SHA256:' + 'A'.repeat(43), hosts: [], port: 1 }));
  const peer = async () => (await pc.request({ type: 'state' })).state!.peers[0]!;
  try {
    const address = { fingerprint: ssh.fingerprint, hosts: [], port: 1, remote: 'test.example.com' };
    await pc.request({ type: 'join', invitation: makeInvite(address, code, Date.now() + 30000) });
    expect((await peer()).route).toBe('remote');
    pc.sendNote((await peer()).id, '待确认', []);
    await vi.waitFor(() => expect(ack).toBeDefined());
    pc.remoteChanged();
    expect(discover).not.toHaveBeenCalled();
    expect((await peer()).route).toBe('remote');
    ack!();
    await vi.waitFor(
      async () => {
        pc.remoteChanged();
        expect((await peer()).route).toBe('lan');
      },
      { timeout: 5000 },
    );
    expect(discover).toHaveBeenCalledTimes(1);
  } finally {
    pc.close();
    ssh.close();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 15000);

it('isolates phone messages and file downloads and allows either side to initiate', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pc-phone-'));
  const source = path.join(root, 'source.txt');
  await writeFile(source, '电脑的文件');
  const access = new MobileAccessSettings(root, async () => ({
    host: '127.0.0.1',
    sshPort: 1,
    fingerprint: 'fixture',
    connected: () => true,
    disconnect: () => {},
    close: () => {},
  }));
  const computers = new ComputerLink({
    root,
    name: () => 'desktop',
    allowRemote: () => false,
    phones: () => access.pairedPhones,
    run: async () => {
      throw Error();
    },
    local: async () => [],
    encrypt: (x) => x,
    decrypt: (x) => x,
  });
  await access.initialize();
  computers.start(() => ({ fingerprint: 'fixture', hosts: [], port: 1 }));
  const gateway = await startMobileGateway({
    root,
    access,
    computers,
    port: 0,
    report: () => {},
    bot: async () => {
      throw Error();
    },
    media: async () => {
      throw Error();
    },
  });
  const base = 'http://127.0.0.1:' + gateway!.port + '/mobile/v1/device-chat';
  const phone = randomBytes(32).toString('hex'),
    other = randomBytes(32).toString('hex');
  const headers = { authorization: 'Bearer ' + phone };
  try {
    for (const token of [phone, other])
      await access.enrollApprovedPhone(token, '手机', new AbortController().signal);
    const id = access.pairedPhones[0]!.id;
    computers.syncPhones();
    computers.sendNote(id, '从电脑发起', [{ name: 'source.txt', bytes: await readFile(source) }]);
    const list = await (await fetch(base, { headers })).json();
    expect(list.messages[0].content).toBe('从电脑发起');
    const url = base + '?file=' + list.messages[0].files[0].id;
    expect((await fetch(url, { headers: { authorization: 'Bearer ' + other } })).ok).toBe(false);
    const file = await (await fetch(url, { headers })).json();
    expect(Buffer.from(file.data, 'base64').toString()).toBe('电脑的文件');
    expect(
      (
        await fetch(base, {
          method: 'POST',
          headers,
          body: JSON.stringify({ content: '来自手机', files: [{ name: '手机.txt', data: 'YWJj' }] }),
        })
      ).ok,
    ).toBe(true);
    expect(computers.inbox(0).at(-1)?.content).toBe('来自手机');
    await access.request({ type: 'device.pause', id });
    expect((await fetch(url, { headers })).status).toBe(401);
  } finally {
    gateway?.close();
    computers.close();
    access.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('requires the expected origin to answer the WSS challenge before advertising remote readiness', async () => {
  const server = createServer();
  const sockets = new WebSocketServer({server, path:'/worldlinebox-ssh'});
  sockets.on('connection', (ws, req) => {
    ws.send(req.headers['x-wlb-route-check'] === 'check' ? 'proof' : 'wrong');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  tunnel.port = (server.address() as {port:number}).port;
  try {
    const signal = AbortSignal.timeout(2500);
    expect(await verifyTunnelRoute('test.example.com','check','proof',signal)).toBe(true);
    expect(await verifyTunnelRoute('test.example.com','other','proof',signal)).toBe(false);
    expect(await verifyTunnelRoute('test.example.com','check','proof',AbortSignal.abort())).toBe(false);
  } finally {
    for(const client of sockets.clients) client.terminate();
    sockets.close();
    server.close();
  }
});
