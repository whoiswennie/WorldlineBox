import { createCipheriv, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';

// Pkarr HTTPS relay wire format (pubky/pkarr, design/{base,relays}.md).
// Only an opaque one-record DNS reply is public. Never use the SSH host key,
// pairing QR or a shared key across devices for this disposable address hint.
const relays = ['https://pkarr.pubky.app', 'https://pkarr.pubky.org'];
const alphabet = 'ybndrfg8ejkmcpqxot1uwisza345h769';
const temporaryHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/u;
const refreshMs = 15 * 60_000;

function zBase32(bytes: Buffer) {
  let bits = 0, value = 0, text = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) text += alphabet[(value << (5 - bits)) & 31];
  return text;
}

export function mobileAddressRecord(hash: string, fingerprint: string, host: string, now = Date.now(), nonce = randomBytes(12)) {
  if (!temporaryHost.test(host) || !/^[a-f0-9]{64}$/u.test(hash)) throw Error('Invalid temporary route');
  const derive = (label: string) => createHmac('sha256', Buffer.from(hash, 'hex'))
    .update('worldlinebox/route/v1/' + label + '/' + fingerprint).digest();
  // RFC 8410 PKCS#8 Ed25519 seed. Derive two independent keys per pairing.
  const privateKey = createPrivateKey({ format: 'der', type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), derive('sign')]) });
  const key = zBase32(Buffer.from(privateKey.export({ format: 'jwk' }).x!, 'base64url'));
  const stamp = Buffer.alloc(8);
  stamp.writeBigUInt64BE(BigInt(now) * 1000n);
  const cipher = createCipheriv('aes-256-gcm', derive('seal'), nonce);
  cipher.setAAD(stamp);
  const sealed = Buffer.concat([nonce, cipher.update(host, 'ascii'), cipher.final(), cipher.getAuthTag()]);
  // DNS response, one TXT answer at the key itself, IN, TTL 60s.
  const dns = Buffer.concat([
    Buffer.from('000084000000000100000000', 'hex'), Buffer.from([key.length]), Buffer.from(key),
    Buffer.from('00001000010000003c00', 'hex'), Buffer.from([sealed.length + 1, sealed.length]), sealed,
  ]);
  const prefix = Buffer.from('3:seqi' + stamp.readBigUInt64BE() + 'e1:v' + dns.length + ':');
  const signature = sign(null, Buffer.concat([prefix, dns]), privateKey);
  return { key, body: Buffer.concat([signature, stamp, dns]) };
}

type RecordData = ReturnType<typeof mobileAddressRecord>;
async function publish(record: RecordData, signal: AbortSignal) {
  // Independent relays may cache a previous tunnel. Refresh both on rotation.
  const results = await Promise.allSettled(relays.map(async relay => {
    const response = await fetch(relay + '/' + record.key, {
      method: 'PUT', redirect: 'error', body: new Uint8Array(record.body),
      headers: { 'content-type': 'application/octet-stream' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    await response.body?.cancel();
    if (!response.ok) throw Error('Route update unavailable');
  }));
  return results.some(r => r.status === 'fulfilled');
}

type Entry = { controller?: AbortController; next: number; retry: number; synced: boolean };

/** Driven by the existing listener monitor, never blocks pairing, LAN or the gateway. */
export class MobileAddressBook {
  private readonly entries = new Map<string, Entry>();
  private host?: string;
  private fingerprint?: string;

  constructor(private readonly send = publish) {}

  get status() {
    if (!this.entries.size) return undefined;
    if ([...this.entries.values()].some(entry => !entry.synced && !entry.controller && entry.next)) return 'retrying' as const;
    return [...this.entries.values()].every(entry => entry.synced) ? 'ready' as const : 'syncing' as const;
  }

  sync(host: string | undefined, fingerprint: string, hashes: string[]) {
    if (!host || !temporaryHost.test(host)) { this.clear(); return; }
    if (this.host !== host || this.fingerprint !== fingerprint) this.clear();
    this.host = host;
    this.fingerprint = fingerprint;
    for (const [hash, entry] of this.entries) {
      if (hashes.includes(hash)) continue;
      entry.controller?.abort();
      this.entries.delete(hash);
    }
    const now = Date.now();
    let slots = 2 - [...this.entries.values()].filter(item => item.controller).length;
    for (const hash of hashes) {
      const entry: Entry = this.entries.get(hash) ?? { next: 0, retry: 15_000, synced: false };
      this.entries.set(hash, entry);
      if (entry.controller || now < entry.next || slots <= 0) continue;
      slots--;
      const controller = entry.controller = new AbortController();
      void this.update(entry, controller, hash, fingerprint, host);
    }
  }

  private async update(entry: Entry, controller: AbortController, hash: string, fingerprint: string, host: string) {
    let ok = false;
    try { ok = await this.send(mobileAddressRecord(hash, fingerprint, host), controller.signal); }
    catch { /* Connectivity failures do not invalidate authorizations. */ }
    if (controller.signal.aborted) return;
    entry.controller = undefined;
    entry.synced = ok;
    entry.next = Date.now() + (ok ? refreshMs : entry.retry);
    entry.retry = ok ? 15_000 : Math.min(300_000, entry.retry * 2);
  }

  clear() {
    for (const entry of this.entries.values()) entry.controller?.abort();
    this.entries.clear();
    this.host = this.fingerprint = undefined;
  }
}
