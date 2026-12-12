// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotPresenceLearningDay, BotRequest, BotResponse, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { BotPresenceRecordDays } from '../../src/renderer/companion-bot/BotPresenceRecordDays';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const row = (day: string, fields: Partial<BotPresenceLearningDay> = {}): BotPresenceLearningDay =>
  ({ day, pending: 0, organized: 0, indexing: 0, skipped: 0, dayOrganized: false, ...fields });

async function fixture(request: (input: BotRequest) => Promise<BotResponse>, history = true) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-12T14:00:00'));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove(); vi.useRealTimers();
  });
  const api: WorldlineBoxBotApi = { request, onEvent: () => () => undefined };
  const onLatest = vi.fn(), select = vi.fn();
  const render = async (day = '2026-12-12', companionId = 'alice') => {
    await act(() => root.render(<BotPresenceRecordDays {...{ day, api, companionId, history, onLatest, select }}
      conversationId={'room-' + companionId} zh refresh={0} />));
  };
  await render();
  return { host, onLatest, select, render,
    click: (label: string) => act(() => host.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!.click()),
    advance: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
  };
}

it('requests the visible local grid plus recent dates and bounds the selector and summary', async () => {
  const request = vi.fn(async () => ({ ok: true, presenceDays: [
    row('2026-12-12', { messages: 11, scheduleEvents: 2, journals: 3 }),
    ...Array.from({ length: 1000 }, (_, index) => row(new Date(Date.UTC(2026, 11, 11 - index)).toISOString().slice(0,10))),
  ] }));
  const f = await fixture(request);
  expect(request).toHaveBeenCalledWith({ type: 'presence.learning.days', experiences: true, recent: true,
    conversationId: 'room-alice', companionId: 'alice', fromDay: '2026-11-30', toDay: '2027-01-03' });
  expect(f.onLatest).toHaveBeenCalledWith('2026-12-12');
  expect(f.host.querySelectorAll('option')).toHaveLength(7);
  expect(f.host.querySelector('.obs-recent-days small')?.textContent).toBe('9 条消息 · 2 次日程 · 3 篇日记');
  await f.click('2026-12-01 · 有记录');
  expect(f.select).toHaveBeenCalledWith('2026-12-01');
  await f.render('2026-12-01');
  expect(f.host.querySelector('select')?.value).toBe('2026-12-01');
  expect(f.host.querySelectorAll('option')).toHaveLength(8);
});

it('debounces rapid flips, ignores superseded month requests and retains existing processing status', async () => {
  const calls: BotRequest[] = [];
  let resolveNovember!: (value: BotResponse) => void;
  const f = await fixture(async input => {
    calls.push(input);
    if (input.type !== 'presence.learning.days') throw Error('unexpected content read');
    if (input.fromDay === '2026-10-26') return new Promise(resolve => { resolveNovember = resolve; });
    return { ok: true, presenceDays: [
      row('2026-12-12', { pending: 1, organized: 2, reviewedWithoutDiary: 2, skipped: 1 }),
      ...(input.fromDay === '2026-08-31' ? [row('2026-09-17', { messages: 2 })] : []),
    ] };
  });
  expect(f.host.querySelector('.obs-recent-days small')?.textContent).toContain('未出稿 1 批 · 2 批无需写手记 · 1 批已跳过');
  await f.click('上个月');
  expect(calls).toHaveLength(1);
  await f.advance(160);
  expect(calls.at(-1)).toMatchObject({ fromDay: '2026-10-26', toDay: '2026-12-06' });
  await f.click('上个月');
  await f.click('上个月');
  await f.advance(160);
  expect(calls).toHaveLength(3);
  expect(calls.at(-1)).toMatchObject({ fromDay: '2026-08-31', toDay: '2026-10-04' });
  await act(async () => resolveNovember({ ok: true, presenceDays: [row('2026-11-01')] }));
  expect(f.host.querySelector('[aria-label="2026-09-17 · 有记录"]')).toBeTruthy();
  expect(f.select).not.toHaveBeenCalled();
});

it('keeps the standalone desktop calendar independent of the experience catalog', async () => {
  const request = vi.fn(async () => ({ ok: true }));
  const f = await fixture(request, false);
  await f.click('上个月');
  await f.advance(31_000);
  expect(request).not.toHaveBeenCalled();
  expect(f.host.querySelector('.obs-recent-days')).toBeNull();
});
