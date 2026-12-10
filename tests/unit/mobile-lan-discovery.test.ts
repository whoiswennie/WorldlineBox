import { afterEach, expect, it, vi } from 'vitest';
import { advertiseMobileSsh } from '../../src/main/companion-bot/mobile-routes';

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
    await vi.advanceTimersByTimeAsync(20_000);
    expect(advertise).toHaveBeenCalledTimes(3);
  } finally { discovery.close(); }
  await vi.advanceTimersByTimeAsync(20_000);
  expect(shutdown).toHaveBeenCalledTimes(3);
  expect(advertise).toHaveBeenCalledTimes(3);
});
