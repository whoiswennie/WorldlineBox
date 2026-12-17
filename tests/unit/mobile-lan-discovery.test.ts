import { afterEach, expect, it, vi } from 'vitest';
import { advertiseMobileSsh } from '../../src/main/companion-bot/mobile-routes';
import { DNSPacket } from '@homebridge/ciao/lib/coder/DNSPacket';
import { SRVRecord } from '@homebridge/ciao/lib/coder/records/SRVRecord';
import { TXTRecord } from '@homebridge/ciao/lib/coder/records/TXTRecord';
import { readLanHints } from '../../src/main/companion-bot/computer-discovery';

const { adapters, responder } = vi.hoisted(() => ({ adapters: vi.fn(), responder: vi.fn() }));
vi.mock('node:os', () => ({ networkInterfaces: adapters }));
vi.mock('@homebridge/ciao', () => ({ getResponder: responder }));
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('publishes on all LAN adapters, retries a failed advertisement and rebinds when Wi-Fi appears', async () => {
  vi.useFakeTimers();
  const ipv4 = [{ family: 'IPv4', internal: false }];
  adapters.mockReturnValue({ VPN: ipv4, Loopback: [{ family: 'IPv4', internal: true }] });
  const advertise = vi.fn().mockRejectedValueOnce(new Error('adapter unavailable')).mockResolvedValue(undefined);
  const destroy = vi.fn().mockResolvedValue(undefined), shutdown = vi.fn().mockResolvedValue(undefined);
  const createService = vi.fn(() => ({ advertise, destroy, updateTxt: vi.fn() }));
  responder.mockImplementation(() => ({ createService, shutdown }));
  const discovery = advertiseMobileSsh('desktop-identity', 47832, 'Desktop');
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(discovery.status).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(discovery.status).toBe('published');
    discovery.rename('lhw');
    adapters.mockReturnValue({ VPN: ipv4, 'Wi-Fi': ipv4 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(responder).toHaveBeenLastCalledWith({ interface: ['VPN', 'Wi-Fi'], periodicBroadcasts: true });
    expect(createService).toHaveBeenLastCalledWith(expect.objectContaining({ port: 47832, txt: { fingerprint: 'desktop-identity', name: 'lhw' } }));
    adapters.mockReturnValue({ VPN: ipv4, 'Wi-Fi': [{ ...ipv4[0], address: '192.168.3.20' }] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(advertise).toHaveBeenCalledTimes(4);
  } finally { discovery.close(); }
  await vi.advanceTimersByTimeAsync(20_000);
  expect(shutdown).toHaveBeenCalledTimes(4);
  expect(advertise).toHaveBeenCalledTimes(4);
});

it('matches only live DNS-SD instances of known peers on the local link and ignores target redirects', () => {
  adapters.mockReturnValue({ WiFi: [{ family: 'IPv4', internal: false, address: '192.168.0.2', netmask: '255.255.255.0' }] });
  const name = 'wlb-test._worldlinebox._tcp.local.';
  const source = { address: '192.168.0.4', port: 5353, family: 'IPv4' };
  const known = new Set(['paired']);
  const hints = new Map();
  const reply = (id: string, ttl = 120, target = name) => new DNSPacket({
    type: 1,
    answers: [new SRVRecord(target, 'not-the-source.local.', 47832, false, ttl)],
    additionals: [new TXTRecord(name, [Buffer.from('fingerprint=' + id)])],
  }).encode();
  readLanHints(reply('other'), source, known, hints);
  readLanHints(reply('paired', 0), source, known, hints);
  readLanHints(reply('paired', 120, 'other.' + name), source, known, hints);
  readLanHints(Buffer.from('broken'), source, known, hints);
  readLanHints(reply('paired'), { ...source, address: '192.168.1.4' }, known, hints);
  expect(hints.size).toBe(0);
  readLanHints(reply('paired'), source, known, hints);
  expect(hints.get('paired')).toEqual({ host: source.address, port: 47832 });
});
