import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { getResponder, type CiaoService, type Responder } from '@homebridge/ciao';
import type { RemoteDiagnostic, RemoteStage } from '../../shared/mobile-access';
import { TunnelFault, tunnelFailure, type TunnelProgress } from './mobile-tunnel-diagnostics';
import type { startMobilePublicTunnel } from './mobile-public-tunnel';

function interfaces() {
  return Object.values(networkInterfaces()).flatMap(entries =>
    (entries ?? []).filter(entry => entry.family === 'IPv4' && !entry.internal));
}

export function localAddresses() {
  const addresses = [...new Set(interfaces().map(entry => entry.address))];
  return addresses.sort((a, b) => Number(a.startsWith('169.254.')) - Number(b.startsWith('169.254.')));
}

export function isLocalPeer(ip: string) {
  if (ip === '127.0.0.1') return true;
  const bytes = ip.split('.').map(Number);
  return bytes.length === 4 && interfaces().some(({ address, netmask }) => {
    if (netmask === '0.0.0.0') return false;
    const mask = netmask.split('.').map(Number);
    return address.split('.').every((part, i) => (Number(part) & mask[i]!) === (bytes[i]! & mask[i]!));
  });
}

// Discovery provides a location hint. SSH verifies the full pinned host key.
export function advertiseMobileSsh(fingerprint: string, port: number, name: string) {
  return advertiseLocalService('worldlinebox', port, fingerprint, { fingerprint, name });
}

export function advertiseLocalService(type: string, port: number, fingerprint: string, txt: Record<string, string>) {
  const id = createHash('sha256').update(fingerprint).digest('hex').slice(0, 24);
  let active: { interfaces: string; service: CiaoService; close(): void } | undefined;
  let status: 'publishing' | 'published' | 'unavailable' = 'publishing';
  const reconcile = () => {
    // A Windows ARP cache can include a virtual adapter while omitting Wi-Fi.
    // Use the same IPv4 interfaces that supply the LAN pairing addresses.
    const names = Object.entries(networkInterfaces())
      .filter(([, entries]) => entries?.some(entry => entry.family === 'IPv4' && !entry.internal))
      .map(([interfaceName]) => interfaceName).sort();
    const key = JSON.stringify([names, localAddresses().sort()]);
    if (active?.interfaces === key && status !== 'unavailable') return;
    active?.close();
    active = undefined;
    status = 'unavailable';
    if (!names.length) return;
    let responder: Responder | undefined;
    try {
      responder = getResponder({ interface: names, periodicBroadcasts: true });
      const owner = responder;
      const service = owner.createService({ name: 'wlb-' + id, type, port, txt, disabledIpv6: true });
      active = { interfaces: key, service, close() { void service.destroy().finally(() => owner.shutdown()).catch(() => undefined); } };
      status = 'publishing';
      void service.advertise().then(() => {
        if (active?.service === service) status = 'published';
      }, () => {
        if (active?.service === service) status = 'unavailable';
      });
    } catch {
      if (active) active.close();
      else void responder?.shutdown().catch(() => undefined);
      active = undefined;
      status = 'unavailable';
    }
  };
  reconcile();
  const timer = setInterval(reconcile, 10_000);
  timer.unref();
  return {
    get status() { return status; },
    rename(value: string) { txt = { ...txt, name: value }; active?.service.updateTxt(txt); },
    close() { clearInterval(timer); active?.close(); active = undefined; },
  };
}

// Keep a failing or restarting public tunnel independent of the LAN listener.
export function maintainPublicTunnel(start: (signal: AbortSignal, report: TunnelProgress) => ReturnType<typeof startMobilePublicTunnel>) {
  const controller = new AbortController();
  let tunnel: Awaited<ReturnType<typeof startMobilePublicTunnel>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 5_000;
  let stage: RemoteStage = 'component';
  let failure: { message: string; failedAt: number; failedStage: RemoteStage } | undefined;
  let lastRecovery: RemoteDiagnostic['lastRecovery'];
  function recovered() {
    if (failure) lastRecovery = { ...failure, recoveredAt: Date.now() };
    failure = undefined;
    stage = 'session';
  }
  let retryAt: number | undefined;
  let starting = false;
  const report: TunnelProgress = (next, message) => {
    stage = next;
    if (message) failure = { message, failedStage: next, failedAt: Date.now() };
    else if (next === 'session') recovered();
  };
  function recordDisconnect() {
    if (!tunnel) return;
    const message = tunnel.issue ?? '远程节点已断开，正在恢复连接。';
    if (failure?.message !== message) report('session', message);
  }
  async function check() {
    if (controller.signal.aborted || starting) return;
    retryAt = undefined;
    if (tunnel && (!tunnel.connected || !tunnel.alive())) recordDisconnect();
    else if (tunnel) recovered();
    if (!tunnel?.alive()) {
      tunnel?.close();
      tunnel = undefined;
      starting = true;
      try {
        stage = 'component';
        const opened = await start(controller.signal, report);
        if (controller.signal.aborted) { opened.close(); return; }
        tunnel = opened;
        if (opened.connected) recovered();
        retry = 5_000;
      } catch (error) {
        if (!controller.signal.aborted) {
          if (error instanceof TunnelFault && error.retryAfterMs) retry = Math.max(retry, error.retryAfterMs);
          report(stage, tunnelFailure(error));
        }
      } finally { starting = false; }
    }
    if (controller.signal.aborted) return;
    if (!tunnel) retryAt = Date.now() + retry;
    timer = setTimeout(() => void check(), retry);
    timer.unref();
    if (!tunnel) retry = Math.min(retry * 2, 60_000);
  }
  void check();
  return {
    get current() { return tunnel?.alive() && tunnel.connected ? tunnel : undefined; },
    get status() { return this.current ? 'ready' as const : starting ? 'connecting' as const : 'unavailable' as const; },
    get issue() {
      if (this.current) return undefined;
      return tunnel?.issue ?? failure?.message ?? (tunnel ? '远程节点已断开，正在恢复连接。' : undefined);
    },
    get diagnostic(): RemoteDiagnostic {
      if (this.current) return { stage: 'session', lastRecovery };
      return { stage, failedStage: failure?.failedStage, failedAt: failure?.failedAt, retryAt };
    },
    retry() {
      if (starting || this.current || controller.signal.aborted) return;
      clearTimeout(timer);
      recordDisconnect();
      tunnel?.close();
      tunnel = undefined;
      retry = 5_000;
      void check();
    },
    close() { controller.abort(); clearTimeout(timer); tunnel?.close(); },
  };
}
