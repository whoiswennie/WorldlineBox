import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import path from 'node:path';
import { Server, utils, type Connection } from 'ssh2';
import { MOBILE_ACCESS_PORT, MOBILE_SSH_PORT, mobileDeviceName, mobileToken } from '../../shared/mobile-access';
import type { MobileAccessSettings } from './mobile-access-settings';
import { isLocalPeer } from './mobile-routes';
import { COMPUTER_HEARTBEAT_IDENT, COMPUTER_SCHEDULE_IDENT, type ComputerAccess } from './computer-transport';

async function hostKey(root: string): Promise<string> {
  const file = path.join(root, 'mobile-ssh-host.key');
  try { return await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  // ssh2 may trim a leading zero in the public key while serializing a
  // fresh Ed25519 pair. Never persist an identity the SSH server cannot read.
  let key: string | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = utils.generateKeyPairSync('ed25519').private;
    const parsed = utils.parseKey(candidate);
    if (!(parsed instanceof Error) && !Array.isArray(parsed) && parsed.isPrivateKey()) {
      key = candidate;
      break;
    }
  }
  if (!key) throw new Error('无法为设备连接生成有效的主机密钥。');
  try { await writeFile(file, key, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return readFile(file, 'utf8'); throw error; }
  return key;
}

export async function startMobileSsh(root: string, access: MobileAccessSettings, options?: { port?: number; targetPort?: number; lan?: boolean; computers?: ComputerAccess; approve?(name: string, code: string, signal: AbortSignal): Promise<boolean> }) {
  const host = '127.0.0.1';
  const port = options?.port ?? MOBILE_SSH_PORT;
  const targetPort = options?.targetPort ?? MOBILE_ACCESS_PORT;
  const privateKey = await hostKey(root);
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('无法读取移动服务的主机密钥。');
  const fingerprint = 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/u, '');
  const clients = new Map<Connection, { device?: string; channels: number; authorized?: () => boolean }>();
  let prompting = false;
  let lastPrompt = 0;
  const server = new Server({ hostKeys: [privateKey], keepaliveInterval: 15000, keepaliveCountMax: 3, algorithms: { serverHostKey: ['ssh-ed25519'] } }, (client, peer) => {
    client.on('error', () => undefined);
    if (clients.size >= 20 || (options?.lan && !isLocalPeer(peer.ip))) { client.end(); return; }
    const entry: { device?: string; channels: number; authorized?: () => boolean } = { channels: 0 };
    clients.set(client, entry);
    const handshake = setTimeout(() => client.end(), 20_000);
    client.once('close', () => { clearTimeout(handshake); clients.delete(client); });
    let unpairedProof = false;
    let computer: ReturnType<ComputerAccess['authorize']>;
    client.on('authentication', context => {
      if (context.method !== 'password') { context.reject(['password']); return; }
      const password = context.password;
      if (context.username === 'wlb-computer-v1') {
        computer = options?.computers?.authorize(password);
        if (computer) context.accept();
        else context.reject();
        return;
      }
      // The public tunnel reaches SSH over loopback. Only an on-link peer can request enrollment.
      if (context.username.startsWith('nearby:') && options?.lan && options.approve && peer.ip !== host) {
        const name = mobileDeviceName.safeParse(context.username.slice(7));
        if (prompting || Date.now() - lastPrompt < 3000 || !name.success || !mobileToken.safeParse(password).success) {
          context.reject(); return;
        }
        prompting = true;
        lastPrompt = Date.now();
        clearTimeout(handshake);
        const controller = new AbortController();
        const abort = () => controller.abort();
        const expiry = setTimeout(abort, 60_000);
        context.once('abort', abort);
        client.once('close', abort);
        const code = createHash('sha256').update(fingerprint + password).digest('hex').slice(0, 10).toUpperCase();
        void options.approve(name.data, code, controller.signal).then(async approved => {
          if (!approved || !await access.enrollApprovedPhone(password, name.data, controller.signal)) { client.end(); return; }
          unpairedProof = true; // Approval connection has no forwarding rights.
          context.accept();
        }).catch(() => client.end()).finally(() => {
          clearTimeout(expiry);
          context.off('abort', abort);
          client.off('close', abort);
          prompting = false;
        });
        return;
      }
      if (context.username === 'check-removed' && access.confirmsUnpaired(password)) {
        unpairedProof = true;
        context.accept();
        return;
      }
      if (context.username === 'pair' && access.canPair(password)) {
        entry.authorized = () => access.canPair(password);
      } else if (context.username === 'mobile') {
        const token = `Bearer ${password}`;
        entry.device = access.authenticate(token);
        entry.authorized = entry.device ? () => !!access.authenticate(token) : undefined;
      }
      if (!entry.authorized) { context.reject(['password']); return; }
      context.accept();
    });
    client.once('ready', () => {
      // A computer may open only the device subsystems, never the phone gateway.
      if (computer) {
        const agent = computer;
        client.once('session', accept => {
          accept().once('subsystem', (open, reject, info) => {
            const attach = info.name === 'wlb-agents-v1' ? agent : undefined;
            if (!attach) { reject(); client.end(); return; }
            clearTimeout(handshake);
            const channel = open();
            channel.on('error', () => client.end());
            channel.once('close', () => client.end());
            try { attach(channel, peer.ip === host && !!options?.lan ? 'remote' : 'lan', peer.header.versions.software === COMPUTER_HEARTBEAT_IDENT,
              peer.header.comments === COMPUTER_SCHEDULE_IDENT); }
            catch { client.end(); }
          });
        });
        return;
      }
      if (unpairedProof) return; // No SSH channels on a status probe. The client closes after authentication.
      clearTimeout(handshake);
      client.on('session', (_accept, reject) => reject());
      client.on('tcpip', (accept, reject, info) => {
        if (info.destIP !== host || info.destPort !== MOBILE_ACCESS_PORT || entry.channels >= 8 || !entry.authorized?.()) {
          reject(); return;
        }
        entry.channels++;
        const upstream = connect(targetPort, '127.0.0.1');
        let channel: ReturnType<typeof accept> | undefined;
        upstream.once('connect', () => {
          if (!entry.authorized?.()) { reject(); upstream.destroy(); return; }
          channel = accept();
          channel.on('error', () => upstream.destroy());
          channel.once('close', () => upstream.destroy());
          channel.pipe(upstream).pipe(channel);
        });
        upstream.once('error', () => { if (channel) channel.destroy(); else reject(); });
        upstream.once('close', () => { entry.channels--; channel?.end(); });
      });
    });
  });
  const listen = (requestedPort: number) => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, options?.lan ? '0.0.0.0' : host, () => { server.off('error', reject); resolve(); });
  });
  try { await listen(port); }
  catch (error) {
    if (!options?.lan || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await listen(0);
  }
  server.on('error', () => undefined);
  return { host, fingerprint, sshPort: (server.address() as { port: number }).port,
    close() { for (const client of clients.keys()) client.end(); server.close(); },
    disconnect(id: string) { for (const [client, entry] of clients) if (entry.device === id) client.end(); },
  };
}
