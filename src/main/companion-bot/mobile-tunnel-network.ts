import { watchRelayConnect } from '../child-network-relay';
import { tunnelFailure, TunnelFault } from './mobile-tunnel-diagnostics';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream/promises';
import { isManagedNetworkRelayUrl } from '../../shared/network-relay-url';

const edges = ['region1.v2.argotunnel.com:7844', 'region2.v2.argotunnel.com:7844'];
const provisionUrl = 'https://api.trycloudflare.com/tunnel';

async function listen(server: net.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new TunnelFault('连接组件无法监听本机端口。');
  return '127.0.0.1:' + addr.port;
}

function provisionFailure(status: number, retryAfter?: string | null) {
  if (status !== 429) return new TunnelFault('Cloudflare 返回 HTTP ' + status + '。');
  const delay = retryAfter && /^\d+$/u.test(retryAfter) ? Number(retryAfter) * 1000
    : retryAfter ? Date.parse(retryAfter) - Date.now() : 0;
  return new TunnelFault('Cloudflare 暂时限制了地址申请（HTTP 429），请等待自动重试。',
    Math.min(2_147_483_647, Math.max(delay || 0, 60_000)));
}

// A reset on the local CONNECT relay can occur before the proxy or TLS
// handshake finishes. Retry only this disposable address request, once, on
// Chromium's managed session. Never retry a server response, a policy failure
// or an authenticated device operation. No direct fallback around the proxy.
async function provisionAddress(req: http.IncomingMessage, res: http.ServerResponse, port: string,
  signal: AbortSignal, sessionFetch?: typeof fetch) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  signal.throwIfAborted();
  const headers = { 'content-type': 'application/json', 'user-agent': req.headers['user-agent'] ?? 'cloudflared' };
  const trace = watchRelayConnect('api.trycloudflare.com:443', port);
  let secured = false;
  let response: http.IncomingMessage;
  try {
    response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = https.request(provisionUrl, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), agent: https.globalAgent,
        headers: { ...headers, 'content-length': body.length, connection: 'close' },
      }, resolve);
      request.once('socket', socket => {
        secured = request.reusedSocket;
        socket.once('secureConnect', () => { secured = true; });
      });
      request.once('error', reject);
      request.end(body);
    });
  } catch (error) {
    signal.throwIfAborted();
    const hop = trace.failure;
    const code = hop?.code ?? (error as NodeJS.ErrnoException).code;
    const reset = code === 'ECONNRESET' || code === 'EPIPE';
    if (!reset || hop?.status || hop?.hop === 'policy') {
      throw new TunnelFault(code === 'ABORT_ERR' ? '连接超时，请检查全局网络线路。' : tunnelFailure(error, hop));
    }
    const route = trace.route === 'proxy' ? '经代理' : trace.route === 'direct' ? '直连' : '';
    const phase = secured ? '等待响应时' : '建立连接时';
    const reason = route + '访问 Cloudflare，' + phase + '连接被重置（' + code + '）。';
    if (!sessionFetch) throw new TunnelFault(reason);
    try {
      const alternate = await sessionFetch(provisionUrl, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        redirect: 'error', credentials: 'omit', cache: 'no-store', headers,
        body: body.length ? new Uint8Array(body) : undefined,
      });
      if (alternate.status !== 200 || !alternate.body) {
        await alternate.body?.cancel();
        const failed = provisionFailure(alternate.status, alternate.headers.get('retry-after'));
        throw new TunnelFault(reason + failed.message, failed.retryAfterMs);
      }
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      await pipeline(alternate.body, res, { signal });
      return;
    } catch (retryError) {
      if (retryError instanceof TunnelFault) throw retryError;
      throw new TunnelFault(reason + '备用请求也失败，请检查全局网络线路。');
    }
  } finally { trace.close(); }
  const status = response.statusCode ?? 502;
  if (status !== 200) {
    response.destroy();
    throw provisionFailure(status, response.headers['retry-after']);
  }
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  await pipeline(response, res, { signal });
}

// cloudflared uses its own transport for quick-tunnel provisioning and raw TLS
// for the HTTP/2 edge. Give it two fixed-purpose loopback endpoints. Neither
// accepts a client-supplied destination. TLS to the edge stays end-to-end.
export async function tunnelNetwork(relayUrl: string, temporary: boolean, sessionFetch?: typeof fetch) {
  if (!isManagedNetworkRelayUrl(relayUrl)) throw new TunnelFault('全局网络服务尚未就绪。');
  const relay = new URL(relayUrl);
  const auth = Buffer.from(relay.username + ':' + relay.password).toString('base64');
  const controller = new AbortController();
  const { signal } = controller;
  const key = '/' + randomUUID();
  let issue: string | undefined;
  let retryAfterMs: number | undefined;
  let claimed = false;
  const api = http.createServer((req, res) => {
    if (claimed || req.method !== 'POST' || req.url !== key + '/tunnel' || req.headers.origin ||
        req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 8192) {
      res.writeHead(404).end();
      return;
    }
    claimed = true;
    const stopped = new AbortController();
    res.once('close', () => { if (!res.writableFinished) stopped.abort(); });
    const lifetime = AbortSignal.any([signal, stopped.signal]);
    void provisionAddress(req, res, relay.port, lifetime, sessionFetch).catch(error => {
      if (lifetime.aborted) return;
      if (error instanceof TunnelFault) retryAfterMs = error.retryAfterMs;
      issue = '申请临时地址失败。' + tunnelFailure(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
  });
  api.maxConnections = 4;
  api.headersTimeout = 5000;

  const sockets = new Set<net.Socket>();
  let attempt = 0;
  let nextDial = 0;
  const edge = net.createServer(client => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    client.once('close', () => sockets.delete(client));
    const target = edges[attempt++ % edges.length]!;
    // A static edge can be retried in a tight loop by the connector.
    const wait = Math.max(0, nextDial - Date.now());
    nextDial = Date.now() + wait + 750;
    const timer = setTimeout(() => {
      if (signal.aborted || client.destroyed) return;
      const trace = watchRelayConnect(target, relay.port);
      const request = http.request({
        hostname: relay.hostname, port: relay.port, method: 'CONNECT', path: target,
        // The local relay resolves the global route. Do not proxy the relay itself.
        agent: false, signal, headers: { host: target, 'proxy-authorization': 'Basic ' + auth },
      });
      request.once('close', trace.close);
      const timeout = setTimeout(() => request.destroy(new TunnelFault('连接超时，请检查代理是否支持该端口。')), 10_000);
      const failed = (error?: Error) => {
        clearTimeout(timeout);
        if (!client.destroyed) issue = '无法连接 Cloudflare 节点（TCP 7844）。' + tunnelFailure(error, trace.failure);
        client.destroy();
      };
      request.once('error', failed);
      request.once('connect', (response, upstream, head) => {
        clearTimeout(timeout);
        trace.close();
        if (client.destroyed || response.statusCode !== 200) {
          upstream.destroy();
          failed();
          return;
        }
        issue = undefined;
        upstream.on('error', () => upstream.destroy());
        upstream.once('close', () => client.destroy());
        client.once('close', () => upstream.destroy());
        if (head.length) client.write(head);
        client.pipe(upstream).pipe(client);
      });
      client.once('close', () => { clearTimeout(timeout); request.destroy(); });
      request.end();
    }, wait);
    client.once('close', () => clearTimeout(timer));
  });
  edge.maxConnections = 8;
  function close() {
    controller.abort();
    api.close();
    api.closeAllConnections();
    edge.close();
    for (const socket of sockets) socket.destroy();
  }
  try {
    const args = ['--edge', await listen(edge)];
    if (temporary) args.push('--quick-service', 'http://' + await listen(api) + key);
    return { args, close, get issue() { return issue; }, get retryAfterMs() { return retryAfterMs; } };
  } catch (error) { close(); throw error; }
}
