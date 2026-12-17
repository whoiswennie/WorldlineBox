import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { setGlobalProxyFromEnv } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ChildNetworkRelay } from '../../src/main/child-network-relay';
import { dialComputer } from '../../src/main/companion-bot/computer-transport';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import { startMobilePublicTunnel } from '../../src/main/companion-bot/mobile-public-tunnel';

// Opt in explicitly. No desktop, phone account, forwarding destination or user data.
it.runIf(process.env.WLB_TEST_QUICK_TUNNEL === '1')('connects from an outbound-only PC over the real temporary tunnel and the application proxy', async () => {
  if (process.env.WORLDLINEBOX_MOBILE_TUNNEL_TOKEN || process.env.WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME) throw Error('Use isolated temporary endpoints only');
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-remote-test-'));
  const relay = new ChildNetworkRelay(async destination => {
    const origin = new URL(destination);
    console.info('Route:', origin.hostname.endsWith('.trycloudflare.com') && !origin.hostname.startsWith('api.') ? 'assigned endpoint' : origin.host);
    return process.env.WLB_TEST_PROXY || 'DIRECT';
  });
  const url = await relay.endpoint();
  const restore = setGlobalProxyFromEnv({ HTTPS_PROXY: url, NO_PROXY: '127.0.0.1,localhost' });
  const access = new MobileAccessSettings(root, async () => { throw Error(); });
  const password = randomBytes(64).toString('hex');
  const controller = new AbortController();
  const listener = await startMobileSsh(root, access, { port: 0, targetPort: 0, computers: {
    authorize(attempt) {
      if (attempt === password) return channel => { channel.on('error', () => undefined); channel.pipe(channel); };
    },
  } });
  try {
    const tunnel = await startMobilePublicTunnel(process.cwd(), root, listener.sshPort, controller.signal, url);
    const {stream,route} = await dialComputer({fingerprint:listener.fingerprint, remote:tunnel.host, hosts:[], port:1},password,AbortSignal.timeout(37000),true);
    try {
      expect(route).toBe('remote');
      const data = randomBytes(128);
      const response = once(stream,'data', {signal:AbortSignal.timeout(9000)});
      stream.write(data);
      const [reply] = await response;
      expect(reply.equals(data)).toBe(true);
    } finally { stream.destroy(); }
  } finally {
    controller.abort();
    listener.close();
    access.close();
    restore();
    await relay.close();
    await rm(root, { recursive:true, force:true, maxRetries:3 });
  }
},180000);
