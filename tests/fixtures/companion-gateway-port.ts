import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';

// LAN listens on the next port. Avoid the dynamic port range used by the
// many concurrent loopback connections between Electron, DSH and clients.
export async function gatewayTestPort(lan = false) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const port = randomInt(20000, 45000);
    const local = createServer(), remote = createServer();
    try {
      await once(local.listen(port, '127.0.0.1'), 'listening');
      if (lan) await once(remote.listen(port + 1, '0.0.0.0'), 'listening');
      return port;
    } catch (error) {
      if (!['EADDRINUSE','EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    } finally {
      for (const server of [local,remote]) if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
  throw Error('No available port for the isolated companion gateway');
}
