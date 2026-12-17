import { createSocket, type Socket } from 'node:dgram';
import type { AddressInfo } from 'node:net';
import { DNSPacket } from '@homebridge/ciao/lib/coder/DNSPacket';
import { Question } from '@homebridge/ciao/lib/coder/Question';
import { SRVRecord } from '@homebridge/ciao/lib/coder/records/SRVRecord';
import { TXTRecord } from '@homebridge/ciao/lib/coder/records/TXTRecord';
import { isLocalPeer, localAddresses } from './mobile-routes';

const service = '_worldlinebox._tcp.local.';
export type LanHint = { host: string; port: number };

// Only use the sender's on-link IP. An advertisement cannot supply a new identity,
// redirect the SSH client to a third party, or modify a saved pairing.
export function readLanHints(
  data: Buffer,
  source: AddressInfo,
  known: ReadonlySet<string>,
  hints: Map<string, LanHint>,
) {
  if (source.port !== 5353 || data.length > 9000 || !isLocalPeer(source.address)) return;
  try {
    const packet = DNSPacket.decode(source, data);
    if (packet.type !== 1 || packet.rcode !== 0) return;
    const records = [...packet.answers.values(), ...packet.additionals.values()].filter(
      (record) => record.ttl > 0,
    );
    const ports = new Map<string, number>();
    for (const record of records) {
      if (record instanceof SRVRecord && record.port) ports.set(record.getLowerCasedName(), record.port);
    }
    for (const record of records) {
      if (!(record instanceof TXTRecord)) continue;
      const name = record.getLowerCasedName();
      const port = ports.get(name);
      if (!port || !name.endsWith('.' + service)) continue;
      for (const field of record.txt) {
        const value = field.toString();
        if (!value.startsWith('fingerprint=')) continue;
        const fingerprint = value.slice('fingerprint='.length);
        if (known.has(fingerprint)) hints.set(fingerprint, { host: source.address, port });
      }
    }
  } catch {
    // Malformed or incomplete datagrams are not discovery results.
  }
}

// Browse the same DNS-SD service as Android. A temporary port requests unicast
// answers without competing with the system or the advertiser for UDP 5353.
export async function discoverComputers(known: ReadonlySet<string>, signal: AbortSignal) {
  const hints = new Map<string, LanHint>();
  const interfaces = localAddresses();
  if (signal.aborted || !known.size || !interfaces.length) return hints;
  const query = DNSPacket.createDNSQueryPacket({ questions: [new Question(service, 12, true)] }).encode(); // PTR
  const sockets: Socket[] = [];
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          /* The interface disappeared before binding. */
        }
      }
      resolve();
    };
    const timer = setTimeout(finish, 1000);
    signal.addEventListener('abort', finish, { once: true });
    for (const address of interfaces) {
      try {
        const socket = createSocket('udp4');
        sockets.push(socket);
        socket.on('error', () => undefined);
        socket.on('message', (data, source) => readLanHints(data, source, known, hints));
        socket.bind(0, address, () => {
          try {
            socket.setMulticastInterface(address);
            socket.setMulticastTTL(1);
            socket.send(query, 5353, '224.0.0.251');
          } catch {
            /* This adapter may not support multicast. */
          }
        });
      } catch {
        /* Other adapters and saved routes remain usable. */
      }
    }
  });
  return hints;
}
