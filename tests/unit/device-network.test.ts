import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import { recheckRoute, verifyTunnelRoute } from '../../src/main/companion-bot/mobile-public-tunnel';
import { once } from 'node:events';
import http, { setGlobalProxyFromEnv } from 'node:http';
import net from 'node:net';
import { expect, it, vi } from 'vitest';
import { ChildNetworkRelay } from '../../src/main/child-network-relay';
import { dialComputer } from '../../src/main/companion-bot/computer-transport';
import { TunnelFault, tunnelFailure } from '../../src/main/companion-bot/mobile-tunnel-diagnostics';
import { maintainPublicTunnel } from '../../src/main/companion-bot/mobile-routes';
import { tunnelNetwork } from '../../src/main/companion-bot/mobile-tunnel-network';

const endpoint = { fingerprint: 'SHA256:' + 'A'.repeat(43), hosts: [], port: 1, remote: 'device.fixture.invalid' };

it('uses the live application proxy for WSS, quick addresses and the encrypted edge, without forwarding relay credentials', async () => {
  const requests: string[] = [];
  const proxy = http.createServer();
  proxy.on('connect', (request, socket, head) => {
    requests.push(request.url!);
    expect(request.headers['proxy-authorization']).toBeUndefined();
    if (!request.url!.endsWith(':7844')) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    socket.on('error', () => undefined);
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    if (head.length) socket.write(head);
    socket.pipe(socket);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const relay = new ChildNetworkRelay(async () => 'http://127.0.0.1:' + (proxy.address() as net.AddressInfo).port);
  const url = await relay.endpoint();
  const restore = setGlobalProxyFromEnv({ HTTPS_PROXY: url, NO_PROXY: 'localhost,127.0.0.1' });
  const network = await tunnelNetwork(url, true);
  try {
    await expect(dialComputer(endpoint, 'a'.repeat(128), AbortSignal.timeout(5000), true)).rejects.toThrow('代理');
    expect(requests).toContain('device.fixture.invalid:443');
    const quick = network.args[network.args.indexOf('--quick-service') + 1]!;
    expect((await fetch(quick + '/other', { method: 'POST' })).status).toBe(404);
    expect((await fetch(quick + '/tunnel', { method: 'POST' })).status).toBe(502);
    expect(requests).toContain('api.trycloudflare.com:443');
    expect(network.issue).toContain('申请临时地址');
    expect(network.issue).toContain('HTTP 502');
    let reason = '';
    expect(await verifyTunnelRoute(endpoint.remote, 'check', 'proof', AbortSignal.timeout(4000),
      message => { reason = message; }, url)).toBe(false);
    expect(reason).toContain('代理');
    expect(reason).toContain('HTTP 502');
    expect(reason).not.toContain('fixture.invalid');
    const address = network.args[network.args.indexOf('--edge') + 1]!;
    const edge = net.connect(Number(address.split(':')[1]), '127.0.0.1');
    try {
      edge.write('edge-stream');
      const [bytes] = await once(edge, 'data');
      expect(bytes.toString()).toBe('edge-stream');
      expect(requests).toContain('region1.v2.argotunnel.com:7844');
      const closed = once(edge, 'close');
      relay.policyChanged();
      await closed;
    } finally { edge.destroy(); }
  } finally {
    network.close();
    restore();
    await relay.close();
    proxy.close();
  }
}, 15000);

it('retries a failed inbound endpoint immediately without restarting the LAN service or overlapping starts', async () => {
  const close = vi.fn();
  const start = vi.fn().mockRejectedValueOnce(new TunnelFault('申请临时地址失败。')).mockResolvedValue({
    host: 'unit.trycloudflare.com', alive: () => true, connected: true, close,
  });
  const endpoint = maintainPublicTunnel(start);
  try {
    await vi.waitFor(() => expect(endpoint.status).toBe('unavailable'));
    expect(endpoint.issue).toBe('申请临时地址失败。');
    expect(endpoint.diagnostic.retryAt).toBeGreaterThan(Date.now());
    endpoint.retry();
    endpoint.retry();
    expect(endpoint.status).toBe('connecting');
    expect(endpoint.issue).toBe('申请临时地址失败。');
    await vi.waitFor(() => expect(endpoint.status).toBe('ready'));
    expect(endpoint.issue).toBeUndefined();
    expect(start).toHaveBeenCalledTimes(2);
  } finally { endpoint.close(); }
  expect(close).toHaveBeenCalledOnce();
});

it('distinguishes a LAN-only code and a disabled outgoing route without dialing a remote host', async () => {
  const signal = AbortSignal.timeout(1000);
  const password = 'b'.repeat(128);
  await expect(dialComputer({ ...endpoint, remote: undefined }, password, signal, true)).rejects.toThrow('仅含局域网');
  await expect(dialComputer(endpoint, password, signal, false)).rejects.toThrow('远程连接已关闭');
});

// Exercise the real TLS, WebSocket and SSH stack without a public hostname,
// an outside proxy or a Cloudflare account. The fixture CA is scoped to the
// temporary Agent and certificate / SSH host verification remain enabled.
it('reaches a pinned computer through two successive global proxies, including the readiness check', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-proxied-device-'));
  const cert = await readFile('tests/fixtures/dsh-network/npm-cert.pem');
  const server = https.createServer({ cert, key: await readFile('tests/fixtures/dsh-network/npm-key.pem') });
  const ws = new WebSocketServer({ server, path: '/worldlinebox-ssh' });
  const secret = randomBytes(64).toString('hex');
  const access = new MobileAccessSettings(root, async () => { throw Error(); });
  const ssh = await startMobileSsh(root, access, {
    port: 0, targetPort: 0, computers: {
      authorize: password => password === secret ? channel => {
        channel.on('error', () => undefined);
        channel.pipe(channel);
      } : undefined,
    },
  });
  ws.on('connection', (peer, request) => {
    if (request.headers['x-wlb-route-check'] === 'challenge') {
      peer.send('proof');
      return;
    }
    const socket = net.connect(ssh.sshPort, '127.0.0.1');
    const stream = createWebSocketStream(peer);
    socket.on('error', () => stream.destroy());
    stream.on('error', () => socket.destroy());
    stream.pipe(socket).pipe(stream);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'registry.fixture.test';
  const seen: string[] = [];
  const proxies = [0, 1].map(index => {
    const proxy = http.createServer();
    proxy.on('connect', (request, client, head) => {
      seen.push(index + ':' + request.url);
      expect(request.headers['proxy-authorization']).toBeUndefined();
      const target = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1');
      target.on('error', () => client.destroy());
      client.on('error', () => target.destroy());
      client.once('close', () => target.destroy());
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      if (head.length) target.write(head);
      target.pipe(client).pipe(target);
    });
    return proxy.listen(0, '127.0.0.1');
  });
  await Promise.all(proxies.map(proxy => once(proxy, 'listening')));
  let index = 0;
  const relay = new ChildNetworkRelay(async () => 'http://127.0.0.1:' + (proxies[index]!.address() as net.AddressInfo).port);
  const restore = setGlobalProxyFromEnv({ HTTPS_PROXY: await relay.endpoint(), NO_PROXY: 'localhost,127.0.0.1' });
  const agent = https.globalAgent;
  const ca = agent.options.ca;
  agent.options.ca = cert;
  try {
    const signal = AbortSignal.timeout(12000);
    expect(await verifyTunnelRoute(host, 'challenge', 'proof', signal)).toBe(true);
    index = 1;
    relay.policyChanged();
    const { stream, route } = await dialComputer({ fingerprint: ssh.fingerprint, hosts: [], port: 1, remote: host }, secret, signal, true);
    try {
      expect(route).toBe('remote');
      const payload = randomBytes(512);
      const incoming = once(stream, 'data', { signal });
      stream.write(payload);
      const [reply] = await incoming;
      expect(reply.equals(payload)).toBe(true);
      expect(seen).toEqual(['0:' + host + ':443', '1:' + host + ':443']);
    } finally { stream.destroy(); }
  } finally {
    agent.options.ca = ca;
    restore();
    await relay.close();
    for (const proxy of proxies) proxy.close();
    for (const peer of ws.clients) peer.terminate();
    ws.close();
    server.close();
    ssh.close();
    access.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 16000);

it('reports specific causes without exposing temporary routes or raw error strings', () => {
  const raw = '远程日志 https://name:password@private.trycloudflare.com/secret';
  const failure = (code: string) => Object.assign(new Error(raw), { code });
  expect(tunnelFailure(failure('ENOTFOUND'))).toContain('域名解析失败');
  expect(tunnelFailure(failure('ECONNRESET'), { hop: 'proxy', code: 'ECONNREFUSED' })).toContain('代理端口');
  expect(tunnelFailure(failure('ECONNRESET'), { hop: 'proxy', status: 407 })).toContain('HTTP 407');
  expect(tunnelFailure(failure('CERT_HAS_EXPIRED'))).toContain('证书');
  expect(tunnelFailure(Error('Unexpected server response: 530'))).toContain('HTTP 530');
  expect(tunnelFailure(Error(raw))).not.toMatch(/password|private|secret/);
});

it('shows an early verification failure, retains it while retrying and clears it on recovery', async () => {
  let connected = true;
  const close = vi.fn();
  let tries = 0;
  const remote = maintainPublicTunnel(async (_, report) => {
    report('address');
    if (++tries === 1) {
      report('verify', '首次回连失败');
      await new Promise(resolve => setTimeout(resolve, 100));
      throw new TunnelFault('回连超时');
    }
    return { host: 'example.invalid', endpointMode: 'temporary' as const, close, get connected() { return connected; },
      alive: () => connected, get issue() { return connected ? undefined : '连接组件意外退出'; } };
  });
  try {
    expect(remote.status).toBe('connecting');
    expect(remote.issue).toBe('首次回连失败');
    expect(remote.diagnostic.failedStage).toBe('verify');
    await vi.waitFor(() => expect(remote.status).toBe('unavailable'));
    expect(remote.issue).toBe('回连超时');
    remote.retry();
    expect(remote.diagnostic).toMatchObject({ stage: 'address', failedStage: 'verify' });
    await vi.waitFor(() => expect(remote.status).toBe('ready'));
    expect(remote.issue).toBeUndefined();
    expect(remote.diagnostic.failedAt).toBeUndefined();
    expect(remote.diagnostic.lastRecovery).toMatchObject({ failedStage: 'verify', message: '回连超时' });
    expect(remote.diagnostic.lastRecovery!.recoveredAt).toBeGreaterThanOrEqual(remote.diagnostic.lastRecovery!.failedAt);
    connected = false;
    expect(remote.issue).toBe('连接组件意外退出');
    remote.retry();
    expect(remote.diagnostic.failedStage).toBe('session');
    expect(remote.issue).toBe('连接组件意外退出');
  } finally { remote.close(); }
});

it('rechecks the public route and never restores a retired connector', async () => {
  expect(await recheckRoute(async () => true, AbortSignal.timeout(5000))).toBe(true);
  const expired = new AbortController();
  expect(await recheckRoute(async () => { expired.abort(); return true; }, expired.signal)).toBe(false);
}, 8000);

it.each(['ok','reset','limited','denied'])('uses the managed Chromium session once on a reset and respects HTTP errors (%s)', async outcome => {
  let attempts = 0;
  const proxy = http.createServer();
  proxy.on('connect', (_request, socket) => {
    attempts++;
    socket.on('error', () => undefined);
    if (outcome === 'denied') socket.end('HTTP/1.1 407 Authentication Required\r\n\r\n');
    else {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data', () => socket.destroy());
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy,'listening');
  const relay = new ChildNetworkRelay(async () => 'http://127.0.0.1:' + (proxy.address() as net.AddressInfo).port);
  const url = await relay.endpoint();
  const restore = setGlobalProxyFromEnv({ HTTPS_PROXY:url, NO_PROXY:'127.0.0.1,localhost' });
  const alternate = vi.fn(async () => {
    if (outcome === 'reset') throw Error('https://example.invalid/private');
    if (outcome === 'limited') return new Response('private', { status:429, headers:{'retry-after':'95'} });
    return new Response('{"success":true}');
  });
  const network = await tunnelNetwork(url,true,alternate);
  const quick = network.args[network.args.indexOf('--quick-service') + 1]!;
  try {
    const res = await fetch(quick + '/tunnel', { method:'POST', body:'{}' });
    expect(attempts).toBe(1);
    expect(alternate).toHaveBeenCalledTimes(outcome === 'denied' ? 0 : 1);
    if (outcome !== 'denied') expect(alternate).toHaveBeenCalledWith('https://api.trycloudflare.com/tunnel',
      expect.objectContaining({ method:'POST', redirect:'error', credentials:'omit', body:new Uint8Array([123,125]) }));
    if (outcome === 'ok') {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({success:true});
      expect(network.issue).toBeUndefined();
    } else {
      expect(res.status).toBe(502);
      expect(network.issue).not.toContain('private');
      if (outcome === 'denied') expect(network.issue).toContain('407');
      if (outcome === 'reset') expect(network.issue).toMatch(/经代理.*ECONNRESET.*备用请求/u);
      if (outcome === 'limited') {
        expect(network.issue).toContain('429');
        expect(network.retryAfterMs).toBe(95000);
      }
    }
    expect((await fetch(quick + '/tunnel', {method:'POST'})).status).toBe(404);
  } finally {
    network.close();
    restore();
    await relay.close();
    proxy.close();
  }
});

it('does not hammer the address service after an HTTP 429', async () => {
  const start = vi.fn().mockRejectedValue(new TunnelFault('HTTP 429', 125_000));
  const before = Date.now();
  const remote = maintainPublicTunnel(start);
  try {
    await vi.waitFor(() => expect(remote.status).toBe('unavailable'));
    expect(remote.diagnostic.retryAt).toBeGreaterThanOrEqual(before + 125_000);
  } finally { remote.close(); }
});
