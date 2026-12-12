// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { BotExperiencePlan } from '../../src/renderer/companion-bot/BotExperiencePlan';
import { BotTime } from '../../src/renderer/companion-bot/BotTime';
import type { BotExperiencePlan as Plan } from '../../src/shared/companion-bot';
import { formatShortDate } from '../../src/renderer/format-file-meta';
import { botTime, nearbyDay } from '../../src/renderer/companion-bot/bot-date';

const now = new Date(2026, 11, 31, 23, 10).getTime();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const morning = new Date(2027, 0, 1, 0, 5);
const plan: Plan = {
  journal: {
    status: 'waiting', pending: 1, batches: 1, retries: 0, paused: 0, skipped: 0, indexed: 0, failed: 0,
    nextAt: now + 30 * 60000, lastAt: now,
  },
  desktop: { pending: 1, invalid: 0, running: false, indexing: false, nextAt: morning.getTime() },
  dream: { state: 'retry', at: morning.toISOString() },
  organize: { state: 'scheduled', settlingDays: 30, at: new Date(2027, 0, 10, 12).toISOString() },
};

it.each([true, false])('keeps nearby times short across New Year with the full timestamp on hover (zh=%s)', zh => {
  const html = renderToStaticMarkup(<BotExperiencePlan plan={plan} now={now} zh={zh} />);
  expect(html).toContain('title="2027-01-01 00:05:00"');
  const visible = html.replace(/<[^>]+>/gu, '');
  expect(visible).toContain(zh ? '今天 23:10' : 'Today 23:10');
  expect(visible).toContain(zh ? '今天 23:40' : 'Today 23:40');
  expect(visible).toContain(zh ? '明天 00:05 起' : 'Tomorrow 00:05 or later');
  expect(visible).toContain(zh ? '明天 00:05 重试' : 'Tomorrow 00:05 retry');
  expect(visible).not.toContain('2027-01-01');
  expect(visible).toContain('2027-01-10 12:00:00');
  expect(html).toContain(zh ? '满 30 天' : 'after 30 days');
  expect(formatShortDate(morning.toISOString(), zh ? 'zh-CN' : 'en', '—')).toContain('2027');
});

it('counts local days rather than elapsed hours, with seven days included on either side', () => {
  const at = (offset: number) => new Date(2026, 11, 31 + offset, 0, 2, 49);
  expect(botTime(at(-8), true, now)).toBe('2026-12-23 00:02:49');
  expect(botTime(at(-7), true, now)).toBe('7 天前 00:02');
  expect(nearbyDay(at(-2), true, now)).toBe('前天');
  expect(nearbyDay(at(-1), true, now)).toBe('昨天');
  expect(nearbyDay(at(2), true, now)).toBe('后天');
  expect(botTime(at(7), true, now)).toBe('7 天后 00:02');
  expect(botTime(at(8), true, now)).toBe('2027-01-08 00:02:49');
  expect(botTime(at(7), false, now)).toBe('In 7 days 00:02');
  expect(botTime(at(-7), false, now)).toBe('7 days ago 00:02');
});

it('does not label unrelated organization work as a 30-day wait', () => {
  const queued: Plan = { ...plan, organize: { state: 'queued', at: morning.toISOString() } };
  const html = renderToStaticMarkup(<BotExperiencePlan plan={queued} now={now} zh />);
  expect(html).not.toContain('30 天');
  expect(html).not.toContain('整点');
});

it('rolls over a whole list at local midnight with one timer and releases it on close', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(() => root.render(Array.from({ length: 50 }, (_, i) => <BotTime key={i} at={morning.getTime()} zh />)));
    expect(host.querySelector('time')?.textContent).toBe('明天 00:05');
    expect(vi.getTimerCount()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(host.querySelector('time')?.textContent).toBe('今天 00:05');
    expect(host.querySelector('time')?.title).toBe('2027-01-01 00:05:00');
  } finally {
    await act(() => root.unmount());
    const timers = vi.getTimerCount();
    vi.useRealTimers();
    expect(timers).toBe(0);
  }
});
