import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { MOBILE_ACCESS_PORT } from '../../src/shared/mobile-access';
import { ComputerLink } from '../../src/main/companion-bot/computer-link';
import { startMobileGateway } from '../../src/main/companion-bot/mobile-gateway';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';

const fixture = process.env.WORLDLINEBOX_DEVICE_CHAT_FIXTURE;
it.runIf(fixture)(
  'exchanges files with the Android device_chat_test.dart fixture',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'wlb-mobile-device-'));
    const source = path.join(root, 'desktop.txt');
    await writeFile(source, 'desktop-file');
    const token = randomBytes(32).toString('hex');
    const access = new MobileAccessSettings(
      root,
      async (manager) => {
        const gateway = await startMobileGateway({
          root,
          access: manager,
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
        const ssh = await startMobileSsh(root, manager, { port: 0, targetPort: gateway!.port });
        computers.start(() => ({ fingerprint: ssh.fingerprint, hosts: [ssh.host], port: ssh.sshPort }));
        return {
          ...ssh,
          connected: gateway!.connected,
          close() {
            ssh.close();
            gateway!.close();
          },
        };
      },
      async (text) => text,
    );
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
    let created = false;
    try {
      await access.initialize();
      const invite = JSON.parse((await access.request({ type: 'pair' })).pairing!.image);
      await access.redeem(invite.code, token, 'phone');
      const peer = access.pairedPhones[0]!.id;
      computers.syncPhones();
      computers.sendNote(peer, '电脑发起', [{ name: path.basename(source), bytes: await readFile(source) }]);
      await writeFile(
        fixture!,
        JSON.stringify({
          host: invite.host,
          sshPort: invite.sshPort,
          fingerprint: invite.fingerprint,
          username: 'mobile',
          apiPort: MOBILE_ACCESS_PORT,
          token,
        }),
        { mode: 0o600, flag: 'wx' },
      );
      created = true;
      const history = async () => computers.inbox(0);
      await vi.waitFor(async () => expect((await history()).at(-1)?.content).toBe('done'), {
        timeout: 90000,
        interval: 250,
      });
      const saved = computers.file((await history())[1]!.files[0]!.id, peer)?.bytes.toString();
      expect(saved).toBe('phone-file');
    } finally {
      access.close();
      computers.close();
      if (created) await rm(fixture!, { force: true });
      await rm(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  110000,
);
