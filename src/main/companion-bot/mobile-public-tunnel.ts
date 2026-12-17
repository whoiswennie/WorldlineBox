import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { MOBILE_TUNNEL_ORIGIN_PORT, type MobileEndpointMode } from '../../shared/mobile-access';
import { watchRelayConnect } from '../child-network-relay';
import { tunnelFailure, TunnelFault, type TunnelProgress } from './mobile-tunnel-diagnostics';
import { tunnelNetwork } from './mobile-tunnel-network';
import release from '../../../resources/mobile-tunnel-release.json';

const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export function hasFixedMobilePublicEndpoint() {
  return !!process.env.WORLDLINEBOX_MOBILE_TUNNEL_TOKEN?.trim()
    && hostnamePattern.test(process.env.WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME?.trim().toLowerCase() ?? '');
}

function fixedEndpoint() {
  const host = process.env.WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME?.trim().toLowerCase();
  const token = process.env.WORLDLINEBOX_MOBILE_TUNNEL_TOKEN?.trim();
  if (!host && !token) return undefined;
  if (!host || !hostnamePattern.test(host) || !token) {
    throw new TunnelFault('公网入口配置不完整，请检查固定域名和隧道凭据。');
  }
  return { host, token };
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

async function resolveExecutable(appPath: string, userData: string, signal: AbortSignal): Promise<string> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new TunnelFault('跨网测试服务目前支持 Windows x64。');
  const bundled = path.join(process.resourcesPath, 'mobile-cloudflared', 'cloudflared.exe');
  const staged = path.join(appPath, '.tools', 'mobile-cloudflared', 'cloudflared.exe');
  const directory = path.join(userData, 'mobile-network');
  const cached = path.join(directory, `cloudflared-${release.version}.exe`);
  for (const file of [bundled, staged, cached]) {
    try { await access(file); if (await digest(file) === release.exe.sha256) return file; }
    catch { /* Try the next distribution location. */ }
  }
  await mkdir(directory, { recursive: true });
  const temporary = cached + '.' + randomUUID() + '.download';
  try {
    // Use the managed fetch dispatcher for downloads and GitHub redirects too.
    for (let attempt = 0; ; attempt++) {
      try {
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
        const response = await fetch(release.exe.url, { signal: timeout });
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw Error();
        }
        await pipeline(response.body, createWriteStream(temporary), { signal: timeout });
        break;
      } catch {
        signal.throwIfAborted();
        if (attempt === 2) throw new TunnelFault('无法自动下载远程连接组件，请检查全局网络设置。');
        await delay(1000 * (attempt + 1), undefined, { signal });
      }
    }
    if (await digest(temporary) !== release.exe.sha256) throw new TunnelFault('远程连接组件校验失败。');
    await rename(temporary, cached);
    return cached;
  } finally { await rm(temporary, { force: true }); }
}

// A registration log proves the connector is online, but a fresh hostname may
// still be unreachable. Test the same WSS path through the current app policy.
// This sends only a disposable challenge, never an invite or SSH credential.
export function verifyTunnelRoute(host: string, key: string, proof: string, signal: AbortSignal,
  onFailure?: (reason: string) => void, relay?: string) {
  return new Promise<boolean>(resolve => {
    if (signal.aborted) return resolve(false);
    const ws = new WebSocket('wss://' + host + '/worldlinebox-ssh', {
      agent: https.globalAgent, handshakeTimeout: 7000, maxPayload: 1024, perMessageDeflate: false,
      headers: { 'x-wlb-route-check': key },
    });
    const trace = relay ? watchRelayConnect(host + ':443', new URL(relay).port) : undefined;
    let settled = false;
    const finish = (verified: boolean, failure?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal.removeEventListener('abort', fail);
      trace?.close();
      if (!verified && !signal.aborted) onFailure?.(tunnelFailure(failure, trace?.failure));
      ws.terminate();
      resolve(verified);
    };
    const fail = (error?: unknown) => finish(false, error);
    const deadline = setTimeout(() => fail(new TunnelFault('入口验证超时，未收到本机响应。')), 8500);
    ws.on('error', fail)
      .once('close', () => fail(new TunnelFault('WebSocket 在返回验证结果前已关闭。')))
      .once('message', value => finish(value.toString() === proof, new TunnelFault('入口返回的校验信息与本机不符，已停止使用该地址。')));
    signal.addEventListener('abort', fail, { once: true });
  });
}

export async function recheckRoute(probe: () => Promise<boolean>, signal: AbortSignal) {
  // The outer monitor retires a lost connector after 30 seconds. Back off
  // between probes and never let a late result revive a retired connector.
  try {
    for (const wait of [1500, 3000, 5000, 8000, 10000]) {
      await delay(wait, undefined, { signal });
      if (await probe()) return !signal.aborted;
    }
  } catch { /* Agent closed, or the connector was replaced. */ }
  return false;
}

export async function startMobilePublicTunnel(appPath: string, userData: string, sshPort: number, signal: AbortSignal, relay?: string, report?: TunnelProgress, sessionFetch?: typeof fetch) {
  const fixed = fixedEndpoint();
  const endpointMode: MobileEndpointMode = fixed ? 'fixed' : 'temporary';
  const executable = await resolveExecutable(appPath, userData, signal);
  signal.throwIfAborted();
  const key = randomUUID(), proof = randomUUID();
  const http = createServer((_req, res) => { res.writeHead(404); res.end(); });
  const websocket = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 128 * 1024 });
  const streams = new Set<ReturnType<typeof connect>>();
  http.on('upgrade', (request, socket, head) => {
    if (request.url !== '/worldlinebox-ssh' || request.headers.origin || streams.size >= 16) { socket.destroy(); return; }
    websocket.handleUpgrade(request, socket, head, peer => {
      if (request.headers['x-wlb-route-check'] === key) {
        peer.on('error', () => undefined);
        peer.send(proof, () => peer.close());
        return;
      }
      const ssh = connect(sshPort, '127.0.0.1');
      streams.add(ssh);
      const transport = createWebSocketStream(peer);
      ssh.once('close', () => streams.delete(ssh));
      ssh.setTimeout(90_000, () => ssh.destroy());
      void pipeline(transport, ssh).catch(() => undefined);
      void pipeline(ssh, transport).catch(() => undefined);
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(fixed ? MOBILE_TUNNEL_ORIGIN_PORT : 0, '127.0.0.1', () => { http.off('error', reject); resolve(); });
  });
  if (signal.aborted) { websocket.close(); http.close(); signal.throwIfAborted(); }
  const address = http.address();
  if (!address || typeof address === 'string') { http.close(); throw new TunnelFault('无法启动本机远程连接入口。'); }
  const network = await tunnelNetwork(relay ?? '', !fixed, sessionFetch).catch(error => {
    websocket.close();
    http.close();
    throw error;
  });
  if (signal.aborted) { network.close(); websocket.close(); http.close(); signal.throwIfAborted(); }
  const args = ['tunnel', '--no-autoupdate', '--protocol', 'http2', ...network.args,
    ...(fixed ? ['run'] : ['--url', `http://127.0.0.1:${address.port}`])];
  const child = spawn(executable, args, {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, WORLDLINEBOX_MOBILE_TUNNEL_TOKEN: undefined, TUNNEL_TOKEN: fixed?.token },
  });
  child.once('spawn', () => report?.(fixed ? 'edge' : 'address'));
  let verifiedHost: string | undefined;
  let recovery: AbortController | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    recovery?.abort();
    signal.removeEventListener('abort', close);
    child.kill();
    network.close();
    for (const peer of websocket.clients) peer.terminate();
    for (const ssh of streams) ssh.destroy();
    websocket.close();
    http.close();
    http.closeAllConnections();
  };
  signal.addEventListener('abort', close, { once: true });
  let disconnectedAt: number | undefined;
  let tail = '';
  let issue: string | undefined;
  // A registered edge is not proof that the public route is back. During
  // the existing grace period keep the same hostname and active SSH streams.
  function checkRecovery(host: string) {
    if (recovery || closed) return;
    recovery = new AbortController();
    const retrySignal = recovery.signal;
    void recheckRoute(() => verifyTunnelRoute(host, key, proof, retrySignal, reason => {
      issue = reason;
      report?.('verify', reason);
    }, relay), retrySignal).then(ok => {
      if (closed || !ok || child.exitCode !== null || child.signalCode !== null) return;
      disconnectedAt = undefined;
      issue = undefined;
      recovery = undefined;
      report?.('session');
    });
  }
  // Never expose cloudflared's raw output, tunnel address or credentials to IPC.
  child.stderr.on('data', (chunk: Buffer) => {
    const lines = (tail + chunk.toString()).split('\n');
    tail = (lines.pop() ?? '').slice(-8192);
    for (const line of lines) {
      if (closed) return;
      if (line.includes('Registered tunnel connection')) {
        if (!verifiedHost || disconnectedAt === undefined) {
          disconnectedAt = undefined;
          issue = undefined;
        }
      } else if (/Lost connection with the edge|Connection terminated|Serve tunnel error|Unregistered tunnel connection/iu.test(line)) {
        if (disconnectedAt !== undefined) continue;
        disconnectedAt = Date.now();
        issue = network.issue ?? '与远程节点的连接已中断。';
        if (verifiedHost) {
          report?.('session', issue);
          checkRecovery(verifiedHost);
        }
      }
      if (/no such host|failed to resolve|dns lookup/iu.test(line)) issue = '无法解析远程服务地址，请检查网络和 DNS。';
      if (/certificate signed|x509:|tls handshake timeout/iu.test(line)) issue = '远程服务的加密握手失败，请检查网络和系统时间。';
    }
  });
  try {
    const host = await new Promise<string>((resolve, reject) => {
      let endpoint = fixed?.host;
      let pending = '';
      const finish = (error?: Error, host?: string) => {
        clearTimeout(timer);
        child.stderr?.off('data', handleData);
        child.stderr?.resume();
        child.off('error', handleError);
        child.off('exit', handleExit);
        signal.removeEventListener('abort', handleAbort);
        if (host) resolve(host);
        else reject(error);
      };
      const handleData = (chunk: Buffer) => {
        pending = (pending + chunk.toString()).slice(-8192);
        endpoint ??= pending.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/u)?.[1];
        if (endpoint) report?.('edge', network.issue ?? issue);
        if (endpoint && pending.includes('Registered tunnel connection')) finish(undefined, endpoint);
      };
      const handleError = (error: Error) => finish(new TunnelFault('远程连接组件无法启动。' + tunnelFailure(error)));
      const handleExit = () => finish(new TunnelFault(network.issue ?? issue ?? '远程连接组件已停止。', network.retryAfterMs));
      const handleAbort = () => finish(new TunnelFault('公网连接已取消。'));
      const timer = setTimeout(() => finish(new TunnelFault(network.issue ?? issue ?? (endpoint
        ? '已取得地址，但连接远程节点超时。请检查全局网络和 TCP 7844。'
        : '申请临时地址超时，请检查全局网络。'))), 45_000);
      timer.unref();
      child.stderr?.on('data', handleData);
      child.once('error', handleError);
      child.once('exit', handleExit);
      signal.addEventListener('abort', handleAbort, { once: true });
      if (signal.aborted) handleAbort();
    });
    report?.('verify');
    let verificationIssue: string | undefined;
    let verified = false;
    for (const wait of (fixed ? [0, 3000] : [6500, 6000, 12000, 20000])) {
      await delay(wait, undefined, { signal });
      if (child.exitCode !== null || child.signalCode !== null)
        throw new TunnelFault(network.issue ?? issue ?? '远程连接组件在验证前已停止。');
      if (await verifyTunnelRoute(host, key, proof, signal, reason => {
        verificationIssue = reason;
        report?.('verify', reason);
      }, relay)) {
        verified = true;
        break;
      }
    }
    signal.throwIfAborted();
    if (!verified) throw new TunnelFault(network.issue ?? issue ?? verificationIssue ?? '远程入口已注册，但未能验证地址。');
    verifiedHost = host;
    disconnectedAt = undefined;
    issue = undefined;
    return {
      host, endpointMode, close,
      get connected() { return disconnectedAt === undefined; },
      get issue() { return network.issue ?? issue ?? (child.exitCode !== null || child.signalCode !== null
        ? '远程连接组件意外退出。' : undefined); },
      alive: () => !closed && child.exitCode === null && child.signalCode === null &&
        (disconnectedAt === undefined || Date.now() - disconnectedAt < 30_000),
    };
  } catch (error) { close(); throw error; }
}
