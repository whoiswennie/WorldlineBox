// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BotPresenceObservations } from '../../src/renderer/companion-bot/BotPresenceObservations';
import type { BotPresenceTranscriptRow, WorldlineBoxBotApi } from '../../src/shared/companion-bot';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('opens a dated transcript with clip-relative and local timestamps, then reads the next page of recording outcomes', async () => {
  const day = '2026-12-07', recordedAt = new Date(2026, 11, 7, 13, 45, 10).getTime();
  const row: BotPresenceTranscriptRow = { recordingId: 'clip1', id: 'sentence1', recordedAt,
    from: recordedAt + 2500, to: recordedAt + 3500, startSeconds: 2.5, endSeconds: 3.5, text: '电台播报。', status: 'ready' };
  const api: WorldlineBoxBotApi = { onEvent: () => () => undefined, request: vi.fn(async input => {
    if (input.type === 'presence.learning.days') return { ok: true, presenceDays: [{ day, organized: 1, pending: 0, skipped: 0, indexing: 0, dayOrganized: false }] };
    if (input.type === 'presence.learning.observations') return { ok: true, presenceObservations: { batches: [], items: [] } };
    if (input.type !== 'presence.learning.transcripts') throw Error('Unexpected request');
    expect(input).toMatchObject({ day, companionId: 'listen', conversationId: 'private' });
    if (!input.offset) return { ok: true, presenceTranscripts: { items: [row], nextOffset: 24 } };
    return { ok: true, presenceTranscripts: { items: (['expired', 'no-audio', 'silent', 'unavailable'] as const).map((status, i) =>
      ({ ...row, text: null, startSeconds: null, endSeconds: null, status, id: 'status' + i, recordingId: 'clip' + i })) } };
  }) };
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<BotPresenceObservations embedded api={api} zh companionId="listen" conversationId="private" />));
    expect(host.querySelector<HTMLInputElement>('input[type=date]')?.value).toBe(day);
    await act(() => host.querySelector<HTMLButtonElement>('.obs-heading [aria-label="更多"]')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '录像音轨转写')!.click());
    const reader = host.querySelector('section[aria-label="日常经历"]')!;
    expect(reader.textContent).toContain('电台播报。');
    expect(reader.textContent).toContain('00:02.500 – 00:03.500');
    expect(reader.textContent).toContain('13:45:12.500');
    await act(async () => [...reader.querySelectorAll('button')].find(button => button.textContent === '下一页')!.click());
    for (const label of ['原始转写稿已自动清理','录像没有音轨','音轨中未识别到对白','本机语音识别不可用']) expect(reader.textContent).toContain(label);
    expect(reader.textContent).not.toContain('电台播报。');
    expect(document.querySelector('dialog')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
