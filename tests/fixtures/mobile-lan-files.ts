// Run with the local jiti CLI and a temporary output profile path. A newline on stdin stops the fixture.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileGateway } from '../../src/main/companion-bot/mobile-gateway';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';
import type { BotService } from '../../src/main/companion-bot/service';
import type { BotMediaRef } from '../../src/shared/companion-bot-media';
import { MOBILE_ACCESS_PORT } from '../../src/shared/mobile-access';

async function run(profilePath: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-lan-files-'));
  let last: BotMediaRef | undefined;
  class FixtureMedia extends BotMediaService {
    override async importFiles(input: Parameters<BotMediaService['importFiles']>[0]) {
      const files = await super.importFiles(input);
      last = files[0];
      return files;
    }
  }
  const media = new FixtureMedia({ root: path.join(root, 'media'), builtinRoot: path.resolve('resources/bot-stickers') });
  const bot = {
    supportsCamera: () => true,
    store: {
      getConversation: () => ({ kind: 'direct', memberIds: ['user'] }),
      ingressExists: () => false,
      getMessage: () => ({ conversationId: 'fixture', attachments: last ? [last] : [] }),
    },
    handle: async (_input: unknown, _origin: unknown, sample: { images: Buffer[] }) => ({ ok: !!sample.images.length }),
  } as unknown as BotService;
  const token = randomBytes(32).toString('hex');
  const access = new MobileAccessSettings(root, async manager => {
    const gateway = await startMobileGateway({ root, access: manager, port: 0, lanTransferPort: 0,
      bot: async () => bot, media: async () => media, report: console.error });
    if (!gateway) throw Error('Failed to start the mobile fixture gateway');
    try {
      const ssh = await startMobileSsh(root, manager, { port: 0, targetPort: gateway.port });
      await writeFile(profilePath, JSON.stringify({ host: ssh.host, sshPort: ssh.sshPort,
        fingerprint: ssh.fingerprint, username: 'mobile', apiPort: MOBILE_ACCESS_PORT, token }),
        { flag: 'wx', mode: 0o600 });
      return { ...ssh, connected: gateway.connected, close() { ssh.close(); gateway.close(); } };
    } catch (error) { gateway.close(); throw error; }
  });
  let ownsProfile = false;
  let ownsFrame = false;
  try {
    const frame = await sharp({ create: { width: 1280, height: 960, channels: 3, background: '#787878',
      noise: { type: 'gaussian', mean: 120, sigma: 10 } } }).jpeg({ quality: 84 }).toBuffer();
    await writeFile(profilePath + '.jpg', frame, { flag: 'wx' });
    ownsFrame = true;
    await access.initialize();
    if (!(await access.request({ type: 'state' })).state?.running) throw Error('Fixture did not start');
    ownsProfile = true;
    if (!await access.enrollApprovedPhone(token, 'Test phone', new AbortController().signal)) throw Error('Fixture pairing failed');
    console.log('LAN attachment fixture ready.');
    await new Promise<void>(resolve => {
      process.stdin.once('data', () => resolve());
      process.stdin.once('end', resolve);
      process.stdin.resume();
    });
    process.stdin.pause();
  } finally {
    access.close();
    await media.close();
    if (ownsProfile) await rm(profilePath, {force:true});
    if (ownsFrame) await rm(profilePath + '.jpg', {force:true});
    await rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  }
}

if (!process.argv[2]) throw Error('Specify a new temporary fixture profile path');
void run(path.resolve(process.argv[2])).catch(error => { console.error(error); process.exitCode = 1; });
