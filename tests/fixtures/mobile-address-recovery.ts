// Loopback only. The Android test substitutes this server for both the tunnel
// and the public address directory. No external registration or DSH is needed.
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer, createWebSocketStream } from 'ws';
import { MobileAddressBook } from '../../src/main/companion-bot/mobile-address-book';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';
import { startMobileGateway } from '../../src/main/companion-bot/mobile-gateway';
import { startMobileSsh } from '../../src/main/companion-bot/mobile-ssh';

async function run() {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-recovery-'));
  const records = new Map<string, Buffer>();
  let host = 'before.trycloudflare.com', sshPort = 0;
  const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const server = createServer((req, res) => {
    const data = records.get(req.url ?? '');
    if (!data || req.headers.authorization) { res.writeHead(404); res.end(); return; }
    res.end(data);
  });
  server.on('upgrade', (req, socket, head) => {
    if (req.headers.host !== host || req.url !== '/worldlinebox-ssh') { socket.destroy(); return; }
    ws.handleUpgrade(req, socket, head, peer => {
      const transport = createWebSocketStream(peer);
      const ssh = connect(sshPort, '127.0.0.1');
      void pipeline(transport, ssh).catch(() => undefined);
      void pipeline(ssh, transport).catch(() => undefined);
    });
  });
  const open = async () => {
    const manager = new MobileAccessSettings(root, async access => {
      const gateway = await startMobileGateway({root, access, port: 0, report: console.error,
        bot: async () => { throw Error('Unexpected bot call'); },
        media: async () => { throw Error('Unexpected media call'); }});
      if (!gateway) throw Error('No mobile gateway');
      const ssh = await startMobileSsh(root, access, {port:0,targetPort:gateway.port});
      sshPort = ssh.sshPort;
      return { ...ssh, host, transport:'wss', endpointMode:'temporary', sshPort:443, connected: gateway.connected,
        close() { ssh.close(); gateway.close(); } };
    }, async value => value, false, new MobileAddressBook(async record => {
      records.set('/' + record.key,record.body);
      return true;
    }));
    await manager.initialize();
    return manager;
  };
  let settings = await open();
  const input = createInterface({input:process.stdin});
  try {
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
    const invitation = (await settings.request({type:'pair'})).pairing!.image;
    console.log(JSON.stringify({port:(server.address() as {port:number}).port,invitation}));
    for await (const command of input) {
      if (command !== 'restart') break;
      await settings.request({type:'state'});
      settings.close();
      host = 'after.trycloudflare.com';
      settings = await open();
      console.log('restarted');
    }
  } finally {
    settings.close();
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.close();
    server.closeAllConnections();
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

void run().catch(error => {console.error(error); process.exitCode = 1;});
