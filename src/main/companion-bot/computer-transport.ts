import { createHash } from 'node:crypto';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { isIPv4 } from 'node:net';
import type { Duplex } from 'node:stream';
import { Client } from 'ssh2';
import { WebSocket, createWebSocketStream } from 'ws';
import { z } from 'zod';
import { mobileToken } from '../../shared/mobile-access';
import { isLocalPeer } from './mobile-routes';
import type { LanHint } from './computer-discovery';
import { findComputerAddress } from './mobile-address-book';

export type Route = 'lan' | 'remote';
// The SSH identification is part of the handshake. A legacy peer must
// never be sent packets its strict v1 decoder cannot read.
export const COMPUTER_HEARTBEAT_IDENT = 'WorldlineBox_pc_heartbeat1';
export const COMPUTER_SCHEDULE_IDENT = 'schedules-v1';
export interface ComputerAccess {
  authorize(password: string): ((stream: Duplex, route: Route, heartbeat?: boolean, schedules?: boolean) => void) | undefined;
}
export const endpoint = z.strictObject({
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u),
  hosts: z.array(z.string().refine(isIPv4)).max(8),
  port: z.number().int().min(1).max(65535),
  remote: z
    .string()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u)
    .optional(),
});
export type Endpoint = z.infer<typeof endpoint>;
const invite = endpoint.extend({ code: mobileToken, expires: z.number().int().positive() });
const prefix = 'wlb-pc-v1.';
export function makeInvite(address: Endpoint, code: string, expires: number) {
  return prefix + Buffer.from(JSON.stringify(invite.parse({ ...address, code, expires }))).toString('base64url');
}
export function parseInvite(value: string) {
  if (!value.startsWith(prefix)) throw Error('请粘贴电脑协作邀请码。');
  try {
    const { code, expires, ...address } = invite.parse(
      JSON.parse(Buffer.from(value.slice(prefix.length), 'base64url').toString()),
    );
    if (Date.now() < expires) return { code, address };
  } catch {
    /* Never echo invitation material into an error. */
  }
  throw Error('邀请已过期或格式不正确，请重新生成。');
}
export const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

// Only transport failures before the SSH handshake may be retried with a single-use code.
export class ConnectionFailure extends Error {
  constructor(message: string, readonly retryable = false) { super(message); }
}

function connectionFailure(error: unknown, opening: boolean, trusted: boolean) {
  const { code, level, message } = (error ?? {}) as { code?: string; level?: string; message?: string };
  if (level === 'client-authentication') return new ConnectionFailure('对方拒绝了连接。请核对邀请码是否已使用、过期，或配对是否已暂停。');
  if (trusted) return new ConnectionFailure('已验证对方电脑，但未能建立协作通道。请检查双方版本和配对状态。');
  if (!opening) return new ConnectionFailure('已连到入口，但对方电脑没有完成握手。请确认对方仍在线。');
  if (code === 'ECONNRESET' || code === 'EPIPE') return new ConnectionFailure('访问对方入口时连接被重置（' + code + '）。请检查全局网络线路。', true);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new ConnectionFailure('无法解析对方远程地址。请检查网络或代理，或让对方重新生成邀请码。', true);
  if (code?.includes('PROXY') || message?.includes('response: 407')) return new ConnectionFailure('代理未能连接对方入口。请检查盒子的全局网络设置。');
  if (code?.includes('CERT') || code?.includes('TLS') || code?.includes('SSL')) return new ConnectionFailure('远程入口证书或加密握手异常。请检查网络和系统时间。');
  const status = message?.match(/^Unexpected server response: (\d{3})$/u)?.[1];
  if (status) return new ConnectionFailure('对方远程入口返回 HTTP ' + status + '。请对方确认入口就绪并重新生成邀请码。', /^5/.test(status));
  return new ConnectionFailure('无法访问对方远程入口。请检查网络、代理和对方入口状态。', true);
}

function connect(address: Endpoint, password: string, signal: AbortSignal, host: string, route: Route) {
  return new Promise<{ stream: Duplex; route: Route }>((resolve, reject) => {
    signal.throwIfAborted();
    const client = new Client();
    let opening = route === 'remote';
    let trusted = false;
    let mismatch = false;
    let closed = false;
    const timeout = setTimeout(fail, route === 'lan' ? 3500 : 15000);
    const ws =
      route === 'remote'
        ? new WebSocket('wss://' + host + '/worldlinebox-ssh', {
            // ws supplies a custom createConnection, which otherwise skips Node's
            // default agent and the application's current PAC / proxy policy.
            agent: https.globalAgent,
            handshakeTimeout: 9000,
            perMessageDeflate: false,
            maxPayload: 256 * 1024,
          })
        : undefined;
    function fail(error?: unknown) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', fail);
      client.destroy();
      ws?.terminate();
      reject(mismatch ? new ConnectionFailure('对方电脑的身份指纹与邀请不符，已停止连接。请重新核对设备。')
        : connectionFailure(error, opening, trusted));
    }
    signal.addEventListener('abort', fail, { once: true });
    client.once('close', fail).on('error', fail);
    client.once('ready', () =>
      client.subsys('wlb-agents-v1', (error, stream) => {
        if (error || signal.aborted) return fail();
        clearTimeout(timeout);
        signal.removeEventListener('abort', fail);
        stream.on('error', fail);
        stream.once('close', () => client.end());
        resolve({ stream, route });
      }),
    );
    const start = () => {
      opening = false;
      try {
        client.connect({
          host,
          port: address.port,
          sock: ws && createWebSocketStream(ws),
          ident: COMPUTER_HEARTBEAT_IDENT + ' ' + COMPUTER_SCHEDULE_IDENT,
          username: 'wlb-computer-v1',
          password,
          readyTimeout: route === 'lan' ? 3200 : 12000,
          keepaliveInterval: 15000,
          keepaliveCountMax: 3,
          hostVerifier: (key: Buffer) => {
            trusted = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/u, '') ===
              address.fingerprint;
            mismatch = !trusted;
            return trusted;
          },
        });
      } catch {
        fail();
      }
    };
    if (ws) ws.on('error', fail).once('open', start);
    else start();
  });
}

// Both computers use this dialer after exchanging their pinned routes.
export async function dialComputer(
  address: Endpoint,
  password: string,
  signal: AbortSignal,
  allowRemote: boolean,
  hint?: LanHint,
) {
  const hosts = address.hosts.filter((host) => isLocalPeer(host)).map((host) => ({ host, port: address.port }));
  if (hint && isLocalPeer(hint.host) && !hosts.some((item) => item.host === hint.host && item.port === hint.port))
    hosts.unshift(hint);
  if (hosts.length) {
    const attempts = hosts.map(() => new AbortController());
    try {
      const connected = await Promise.any(
        hosts.map(({ host, port }, i) =>
          connect({ ...address, port }, password, AbortSignal.any([signal, attempts[i]!.signal]), host, 'lan'),
        ),
      );
      return connected;
    } catch {
      signal.throwIfAborted();
    } finally {
      for (const attempt of attempts) attempt.abort();
    }
  }
  const pairing = password.length !== 64;
  if (!allowRemote) throw new ConnectionFailure(address.remote
    ? '局域网未连通。本机远程连接已关闭，请开启后重试。'
    : '局域网未连通，请确认两台电脑在同一网络。');
  let failure: unknown;
  if (address.remote) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await connect(address, password, signal, address.remote, 'remote');
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
        if (!pairing || attempt || !(error instanceof ConnectionFailure && error.retryable)) break;
        // A newly registered tunnel can briefly be absent from DNS or return 5xx.
        await delay(1200, undefined, { signal });
      }
    }
  }
  if (!pairing && (!address.remote || address.remote.endsWith('.trycloudflare.com'))) {
    const host = await findComputerAddress(sha(password), address.fingerprint, signal);
    signal.throwIfAborted();
    if (host && host !== address.remote) return connect(address, password, signal, host, 'remote');
  }
  if (failure instanceof ConnectionFailure) throw failure;
  if (pairing && !address.remote) throw new ConnectionFailure('邀请码仅含局域网地址。异地连接请在远程入口就绪的电脑上重新生成邀请码。');
  throw new ConnectionFailure('未能取得对方的远程地址。可输入对方的新邀请码恢复连接。');
}
