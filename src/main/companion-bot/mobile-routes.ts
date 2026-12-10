import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { getResponder, type CiaoService, type Responder } from '@homebridge/ciao';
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
  const id = createHash('sha256').update(fingerprint).digest('hex').slice(0, 24);
  let active: { interfaces: string; service: CiaoService; close(): void } | undefined;
  let status: 'publishing' | 'published' | 'unavailable' = 'publishing';
  const reconcile = () => {
    // A Windows ARP cache can include a virtual adapter while omitting Wi-Fi.
    // Use the same IPv4 interfaces that supply the LAN pairing addresses.
    const names = Object.entries(networkInterfaces())
      .filter(([, entries]) => entries?.some(entry => entry.family === 'IPv4' && !entry.internal))
      .map(([interfaceName]) => interfaceName).sort();
    const key = JSON.stringify(names);
    if (active?.interfaces === key && status !== 'unavailable') return;
    active?.close();
    active = undefined;
    status = 'unavailable';
    if (!names.length) return;
    let responder: Responder | undefined;
    try {
      responder = getResponder({ interface: names, periodicBroadcasts: true });
      const owner = responder;
      const service = owner.createService({ name: 'wlb-' + id, type: 'worldlinebox', port, txt: { fingerprint, name }, disabledIpv6: true });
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
    rename(value: string) { name = value; active?.service.updateTxt({ fingerprint, name }); },
    close() { clearInterval(timer); active?.close(); active = undefined; },
  };
}

// Keep a failing or restarting public tunnel independent of the LAN listener.
export function maintainPublicTunnel(start: (signal: AbortSignal) => ReturnType<typeof startMobilePublicTunnel>) {
  const controller = new AbortController();
  let tunnel: Awaited<ReturnType<typeof startMobilePublicTunnel>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 5_000;
  let failed = false;
  async function check() {
    if (!tunnel?.alive()) {
      tunnel?.close();
      tunnel = undefined;
      try {
        const opened = await start(controller.signal);
        if (controller.signal.aborted) { opened.close(); return; }
        tunnel = opened;
        failed = false;
        retry = 5_000;
      } catch { failed = true; }
    }
    if (controller.signal.aborted) return;
    timer = setTimeout(() => void check(), retry);
    timer.unref();
    if (!tunnel) retry = Math.min(retry * 2, 60_000);
  }
  void check();
  return {
    get current() { return tunnel?.alive() ? tunnel : undefined; },
    get status() { return this.current ? 'ready' as const : failed ? 'unavailable' as const : 'connecting' as const; },
    close() { controller.abort(); clearTimeout(timer); tunnel?.close(); },
  };
}
