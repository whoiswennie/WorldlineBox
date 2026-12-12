import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { DailyPresence, type PresenceDailyTarget } from '../../src/main/companion-bot/daily-presence';
import { BOT_PRESENCE_PREROLL_MS, botMediaRequestSchema } from '../../src/shared/companion-bot-media';

const picture = (background: string) => sharp({ create: { width: 32, height: 32, channels: 3, background } }).jpeg().toBuffer();
afterEach(() => vi.useRealTimers());

it('checkpoints the first sample, folds repeated scenes and queues the timed recording after a scene change', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 7, 9));
  const white = await picture('white'), black = await picture('black');
  const save = vi.fn<PresenceDailyTarget['save']>(async () => undefined);
  const screen = vi.fn(async () => white);
  const saveClip = vi.fn().mockResolvedValue(undefined);
  const session = new DailyPresence({ save, saveClip, busy: () => false, progress: () => ({ pending: 1, organized: 2 }) },
    { screen, notify: vi.fn() });
  try {
    const start = Date.now();
    await session.sample();
    expect(save).toHaveBeenLastCalledWith(white, start, start, 'baseline');
    vi.setSystemTime(start + 15_000);
    await session.sample();
    expect(save).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + 180_000);
    await session.sample();
    expect(save).toHaveBeenLastCalledWith(white, start, start + 180_000);
    screen.mockResolvedValue(black);
    const from = start + 195_000;
    vi.setSystemTime(from);
    await session.sample();
    expect(save).toHaveBeenLastCalledWith(black, from, from);
    const cycle = session.status().cycle;
    expect(session.status()).toMatchObject({ capture: 'video', thinking: false, daily: { pending: 1, organized: 2 } });
    vi.setSystemTime(from + 4000);
    const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
    await session.putClip(bytes, from, Date.now(), cycle);
    await session.putClip(bytes, from, Date.now(), cycle);
    expect(saveClip).toHaveBeenCalledTimes(1);
    expect(saveClip).toHaveBeenCalledWith(bytes, from, Date.now());
    expect(session.status().capture).toBe('screen');
  } finally { session.close(); }
});

it('aborts in-flight capture at lock and resumes with a fresh observation', async () => {
  vi.useFakeTimers();
  const jpeg = await picture('white');
  const save = vi.fn<PresenceDailyTarget['save']>(async () => undefined);
  let resolve!: (bytes: Buffer) => void;
  const screen = vi.fn(() => new Promise<Buffer>(done => { resolve = done; }));
  const session = new DailyPresence({ save, saveClip: vi.fn(), busy: () => false }, { screen, notify: vi.fn() });
  try {
    const work = session.sample();
    session.syncActivity(false, 0, true);
    resolve(jpeg);
    await work;
    await session.sample();
    expect(screen).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(session.status().capturePaused).toBe(true);
    session.syncActivity(false, 0, false);
    screen.mockResolvedValue(jpeg);
    await session.sample();
    expect(save).toHaveBeenCalledTimes(1);
    session.syncActivity(true, 0, false);
    await session.sample();
    expect(screen).toHaveBeenCalledTimes(2);
  } finally { session.close(); }
});

it('routes old video-capable mode requests to mixed live observation and rejects old screenshot-only consent', () => {
  const request = { type: 'desktop.presence.start', requestId: crypto.randomUUID(), sessionId: crypto.randomUUID(), conversationId: 'room', surface: 'pet' };
  for (const energy of ['active', 'balanced']) expect(botMediaRequestSchema.parse({ ...request, energy })).toMatchObject({ energy: 'live' });
  expect(botMediaRequestSchema.safeParse({ ...request, energy: 'low' }).success).toBe(false);
});

it('starts bounded recordings on speech, carries ongoing speech past a visual sample and seals the tail before returning to screenshots', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  const saveClip = vi.fn().mockResolvedValue(undefined), screen = vi.fn();
  const session = new DailyPresence({ save: vi.fn(), saveClip, busy: () => false }, { screen, notify: vi.fn() });
  const bytes = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);
  try {
    session.speechActivity(true);
    const first = session.status();
    expect(first).toMatchObject({ capture: 'video', clipSeconds: 16, thinking: false });
    vi.setSystemTime(114_000);
    await session.sample();
    expect(session.status().cycle).toBe(first.cycle);
    expect(screen).not.toHaveBeenCalled();
    vi.setSystemTime(116_000);
    await session.putClip(bytes, 99_000, 116_000, first.cycle);
    const next = session.status();
    expect(next.capture).toBe('video'); expect(next.cycle).toBeGreaterThan(first.cycle);
    session.speechActivity(false);
    vi.advanceTimersByTime(BOT_PRESENCE_PREROLL_MS - 1);
    expect(session.status().capture).toBe('video');
    session.speechActivity(true);
    vi.advanceTimersByTime(2);
    expect(session.status().cycle).toBe(next.cycle);
    session.speechActivity(false);
    vi.advanceTimersByTime(BOT_PRESENCE_PREROLL_MS);
    expect(session.status().capture).toBe('screen');
    await session.putClip(bytes, 116_000, Date.now(), next.cycle);
    expect(saveClip).toHaveBeenCalledTimes(2);
    session.syncActivity(false, 0, true); session.speechActivity(true);
    expect(session.status()).toMatchObject({ capture: 'screen', capturePaused: true });
    session.close(); session.speechActivity(true);
    expect(session.status().capture).toBe('screen');
  } finally { session.close(); }
});

it('keeps the message journal connected while talking and releases it on lock, idle and meeting end', () => {
  const releases: Array<ReturnType<typeof vi.fn>> = [];
  const observeMessages = vi.fn(() => { const release = vi.fn(); releases.push(release); return release; });
  const session = new DailyPresence({ observeMessages, save: vi.fn(), saveClip: vi.fn(), busy: () => false }, { screen: vi.fn(), notify: vi.fn() });
  try {
    session.syncActivity(false, 0, true);
    expect(observeMessages).not.toHaveBeenCalled();
    session.syncActivity(false, 0, false);
    session.syncActivity(true, 0, false);
    expect(session.status().capturePaused).toBe(true);
    expect(observeMessages).toHaveBeenCalledTimes(1);
    expect(releases[0]).not.toHaveBeenCalled();
    session.syncActivity(true, 0, true);
    expect(releases[0]).toHaveBeenCalledOnce();
    session.syncActivity(false, 0, false);
    session.syncActivity(false, 601, false);
    expect(releases[1]).toHaveBeenCalledOnce();
    session.syncActivity(false, 0, false);
  } finally { session.close(); }
  expect(releases[2]).toHaveBeenCalledOnce();
});

it('keeps a hands-free lecture active, allows a one-minute speech gap and measures a return from actual absence', () => {
  vi.useFakeTimers(); vi.setSystemTime(2_000_000);
  const release = vi.fn();
  const session = new DailyPresence({ observeMessages: () => release, save: vi.fn(), saveClip: vi.fn(), busy: () => false },
    { screen: vi.fn(), notify: vi.fn() });
  try {
    session.syncActivity(false, 590, false);
    session.speechActivity(true);
    vi.setSystemTime(Date.now() + 20 * 60_000);
    session.syncActivity(false, 1790, false);
    expect(session.status()).toMatchObject({ capturePaused: false, capture: 'video', returnedAt: undefined });
    session.syncActivity(false, 0, false);
    expect(session.status().returnedAt).toBeUndefined();
    vi.setSystemTime(Date.now() + 11 * 60_000);
    session.speechActivity(false);
    const ended = Date.now();
    vi.advanceTimersByTime(BOT_PRESENCE_PREROLL_MS);
    vi.setSystemTime(ended + 59_999);
    session.syncActivity(false, 719, false);
    expect(session.canListen()).toBe(true);
    session.speechActivity(true);
    session.syncActivity(false, 720, false);
    expect(session.status().capturePaused).toBe(false);
    session.speechActivity(false);
    const nextSilence = Date.now();
    vi.advanceTimersByTime(BOT_PRESENCE_PREROLL_MS);
    vi.setSystemTime(nextSilence + 59_999);
    session.speechActivity(false); // Duplicate inactive events grant no additional time.
    session.syncActivity(false, 779, false);
    expect(release).not.toHaveBeenCalled();
    vi.setSystemTime(nextSilence + 60_000);
    session.syncActivity(false, 780, false);
    expect(session.canListen()).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    session.syncActivity(false, 0, false);
    expect(session.status().returnedAt).toBeUndefined();
  } finally { session.close(); }
});

it.each(['lock', 'chat'])('immediately pauses and drops lecture grace at %s', reason => {
  vi.useFakeTimers(); vi.setSystemTime(2_000_000);
  const session = new DailyPresence({ save: vi.fn(), saveClip: vi.fn(), busy: () => false }, { screen: vi.fn(), notify: vi.fn() });
  try {
    session.speechActivity(true);
    session.speechActivity(false);
    vi.advanceTimersByTime(BOT_PRESENCE_PREROLL_MS);
    session.syncActivity(false, 601, false);
    expect(session.canListen()).toBe(true);
    session.syncActivity(reason === 'chat', 602, reason === 'lock');
    expect(session.canListen()).toBe(false);
    session.speechActivity(true);
    session.syncActivity(false, 603, false);
    expect(session.status()).toMatchObject({ capturePaused: true, capture: 'screen' });
  } finally { session.close(); }
});
