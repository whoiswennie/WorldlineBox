import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { MobileAddressBook, mobileAddressRecord } from '../../src/main/companion-bot/mobile-address-book';
import { MobileAccessSettings } from '../../src/main/companion-bot/mobile-access-settings';

const fingerprint = 'SHA256:' + 'A'.repeat(43);
const token = 'a'.repeat(64);
const hash = createHash('sha256').update(token).digest('hex');
const host = 'new-route.trycloudflare.com';
type Publish = (record: ReturnType<typeof mobileAddressRecord>, signal: AbortSignal) => Promise<boolean>;

it('matches the Android recovery vector and isolates every paired device and host', () => {
  const record = mobileAddressRecord(hash, fingerprint, host, 1800000000000, Buffer.alloc(12, 33));
  expect(record.key).toBe('wz8mm619sy9uhsjzph8jhzoncfiby7979akeyejoqhdhhs41cgzy');
  expect(record.body.toString('base64')).toBe('++/IwLXgAPDtQNJXYZqmCECzud4wXWqwwSO8wqbGshKxj/KHKudghkFcqxl83cmyclD/rwpP5z7Sk/wytTfIBgAGZRcomIAAAACEAAAAAAEAAAAANHd6OG1tNjE5c3k5dWhzanpwaDhqaHpvbmNmaWJ5Nzk3OWFrZXllam9xaGRoaHM0MWNnenkAABAAAQAAADwAODchISEhISEhISEhISHew9YYqULi4DfrwdWr/w86Ie4lIkPOcZV2Rts7W9zVz49rxi0soQLnIjsX');
  for (const text of [token, hash, fingerprint, host]) expect(record.body.includes(text)).toBe(false);
  expect(mobileAddressRecord('b'.repeat(64), fingerprint, host).key).not.toBe(record.key);
  expect(mobileAddressRecord(hash, fingerprint + 'x', host).key).not.toBe(record.key);
  expect(() => mobileAddressRecord(hash, fingerprint, 'fixed.example.com')).toThrow();
});

it('backs off, renews, cancels superseded publications and never publishes fixed domains', async () => {
  vi.useFakeTimers();
  const send = vi.fn<Publish>().mockResolvedValue(true)
    .mockResolvedValueOnce(false);
  const book = new MobileAddressBook(send);
  const sync = () => book.sync(host, fingerprint, [hash]);
  try {
    sync(); await Promise.resolve();
    expect(book.status).toBe('retrying');
    await vi.advanceTimersByTimeAsync(14_000);
    sync();
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    sync(); await Promise.resolve();
    expect(book.status).toBe('ready');
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    sync();
    expect(send).toHaveBeenCalledTimes(3);
    const pending = send.mock.calls[2]![1];
    book.sync('rotated.trycloudflare.com', fingerprint, [hash]);
    expect(pending.aborted).toBe(true);
    expect(send).toHaveBeenCalledTimes(4);
    book.sync('fixed.example.com', fingerprint, [hash]);
    expect(send.mock.calls[3]![1].aborted).toBe(true);
    expect(book.status).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(4);
  } finally { book.clear(); vi.useRealTimers(); }
});

it('publishes a delayed tunnel and rotates it while every phone is offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-recovery-late-'));
  const send = vi.fn<Publish>().mockResolvedValue(true);
  let remote: string | undefined;
  const settings = new MobileAccessSettings(root, async () => ({
    get host() { return remote ?? '127.0.0.1'; },
    get transport() { return remote ? 'wss' as const : undefined; },
    sshPort: 443, fingerprint, connected: () => false, close() {}, disconnect() {},
  }), async text => text, false, new MobileAddressBook(send));
  vi.useFakeTimers();
  try {
    await settings.initialize();
    await settings.enrollApprovedPhone(token, 'Test', new AbortController().signal);
    expect(send).not.toHaveBeenCalled();
    remote = host;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(1);
    remote = 'another.trycloudflare.com';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(2);
    settings.close();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    settings.close();
    vi.useRealTimers();
    await rm(root, {recursive:true, force:true, maxRetries:5});
  }
});

it('finds the same pairing after restart and stops updates on pause, revocation or remote disable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-recovery-'));
  const send = vi.fn<Publish>().mockResolvedValue(true);
  let current = 'first.trycloudflare.com';
  const open = () => new MobileAccessSettings(root, async () => ({
    host: current, transport: 'wss', endpointMode: 'temporary', sshPort: 443, fingerprint,
    alive: () => true, connected: () => false, close() {}, disconnect() {},
  }), async text => text, false, new MobileAddressBook(send));
  let access = open();
  try {
    await access.initialize();
    expect(send).not.toHaveBeenCalled();
    expect(await access.enrollApprovedPhone(token, 'Mobile', new AbortController().signal)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const id = access.authenticate('Bearer ' + token)!;
    await access.request({ type: 'state' });
    access.close();
    current = host;
    access = open();
    await access.initialize();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0].key).toBe(send.mock.calls[0]![0].key);
    expect(access.authenticate('Bearer ' + token)).toBe(id);
    await access.request({ type:'device.pause', id });
    expect((await access.request({ type:'state' })).state?.recoveryStatus).toBeUndefined();
    await access.request({ type:'device.resume', id });
    expect(send).toHaveBeenCalledTimes(3);
    await access.request({ type:'remote', enabled:false });
    expect(access.addressRecovery).toBe(false);
    await access.request({ type:'remote', enabled:true });
    expect(send).toHaveBeenCalledTimes(4);
    await access.request({ type:'device.remove', id });
    expect((await access.request({ type:'state' })).state?.recoveryStatus).toBeUndefined();
    expect(access.authenticate('Bearer ' + token)).toBeUndefined();
  } finally {
    access.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
