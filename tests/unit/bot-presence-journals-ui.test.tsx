// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { BotRequest, BotResponse, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { BotPresenceObservations } from '../../src/renderer/companion-bot/BotPresenceObservations';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const scope = { companionId: 'alice', conversationId: 'direct' };
const checksum = (digit: string) => digit.repeat(32);
const journal = { id: 'interval', content: '我的时段手记。', tags: ['陪伴手记', '时段观察'], indexState: 'indexed',
  checksum: checksum('a'), createdAt: '2025-02-02T10:00:00Z' };
const byText = (parent: ParentNode, text: string) => {
  const button = Array.from(parent.querySelectorAll('button')).find(item => item.textContent?.startsWith(text));
  if (!button) throw Error('Missing button ' + text);
  return button;
};
const click = (text: string) => act(async () => byText(document, text).click());
async function change(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function notebook(read: (value: BotRequest) => BotResponse | Promise<BotResponse>) {
  const requests: BotRequest[] = [];
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    request: async input => {
      requests.push(input);
      expect(input).toMatchObject(scope);
      if (input.type === 'presence.learning.days') return { ok: true, presenceDays: [] };
      return read(input);
    },
  };
  const node = document.body.appendChild(document.createElement('div')), root = createRoot(node);
  await act(async () => root.render(<BotPresenceObservations api={api} {...scope} zh embedded initialView="journals" />));
  return { requests, dialog: node.querySelector<HTMLElement>('section[aria-label="日常经历"]')!,
    async close() { await act(() => root.unmount()); node.remove(); } };
}

it('limits long catalog previews and requests only the opened entry in the compact reader', async () => {
  const long = { ...journal, content: '观察'.repeat(8000) + '只在正文可见' };
  const { requests, dialog, close } = await notebook(input => {
    if (input.type === 'presence.learning.diaries') return { ok: true, memory: { items: [long] } };
    if (input.type === 'memory.note') return { ok: true, memory: long };
    throw Error('Unexpected request');
  });
  try {
    expect(dialog.querySelector('.journal-excerpt')?.textContent?.length).toBeLessThanOrEqual(200);
    expect(requests.some(input => input.type === 'memory.note')).toBe(false);
    await click('时段手记');
    expect(dialog.querySelector('.journal-prose')?.textContent).toBe(long.content);
    await click('返回手记目录');
    expect(dialog.textContent).not.toContain('只在正文可见');
  } finally { await close(); }
});

it('reloads a failed private journal read, resolves an edit conflict and withdraws only after explicit confirmation', async () => {
  let note = { ...journal }, noteReads = 0, deleted = false;
  const { requests, dialog, close } = await notebook(input => {
    if (input.type === 'presence.learning.diaries') return { ok: true, memory: { items: deleted ? [] : [note] } };
    if (input.type === 'memory.note') {
      expect(input.id).toBe(note.id);
      if (++noteReads === 1) throw Error('暂时无法读取这篇手记');
      return { ok: true, memory: { ...note } };
    }
    if (input.type === 'memory.update') {
      expect(input).toMatchObject({ id: note.id, tags: journal.tags, expectedChecksum: note.checksum });
      if (note.checksum === checksum('a')) {
        note = { ...note, content: '另一处保存的版本。', checksum: checksum('b') };
        return { ok: true, memory: { id: note.id, state: 'conflict' } };
      }
      note = { ...note, checksum: checksum('c'), content: input.content };
      return { ok: true, memory: { id: note.id, state: 'indexed' } };
    }
    if (input.type === 'memory.forget') {
      expect(input.id).toBe(note.id); deleted = true;
      return { ok: true, memory: { id: note.id, forgotten: true } };
    }
    throw Error('Unexpected journal request ' + input.type);
  });
  try {
    await click('时段手记');
    expect(dialog.querySelector('[role=status]')?.textContent).toContain('暂时无法读取');
    await click('重新读取');
    await click('编辑手记');
    await change(dialog.querySelector('textarea')!, '第一次修改。');
    await click('保存手记');
    expect(dialog.textContent).toContain('手记已被修改');
    await click('重新读取');
    expect(dialog.textContent).toContain('另一处保存的版本。');
    await click('编辑手记');
    await change(dialog.querySelector('textarea')!, '我确认过的新版手记。');
    await click('保存手记');
    expect(dialog.textContent).toContain('我确认过的新版手记。');
    expect(noteReads).toBe(4);
    await click('撤回手记');
    expect(dialog.textContent).toContain('从 VCP 撤回这篇手记及依赖它的记忆');
    await click('取消');
    expect(requests.some(request => request.type === 'memory.forget')).toBe(false);
    await click('撤回手记');
    await act(async () => { const confirm = byText(dialog, '确认撤回'); confirm.click(); confirm.click(); });
    expect(requests.filter(request => request.type === 'memory.forget')).toHaveLength(1);
    expect(dialog.textContent).toContain('这个日期还没有已入记忆的陪伴手记');
    expect(dialog.textContent).not.toContain(note.content);
  } finally { await close(); }
});

it('keeps the same journal draft when a background refresh fails and a later page no longer contains the entry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let reads = 0;
  const { requests, dialog, close } = await notebook(input => {
    if (input.type === 'presence.learning.diaries') {
      if (++reads === 2) throw Error('目录读取失败');
      return { ok: true, memory: { items: reads === 1 ? [journal] : [] } };
    }
    if (input.type === 'memory.note') return { ok: true, memory: journal };
    if (input.type === 'memory.update') return { ok: true, memory: { id: journal.id, state: 'indexed' } };
    throw Error('Unexpected journal request ' + input.type);
  });
  try {
    await click('时段手记'); await click('编辑手记');
    const field = dialog.querySelector('textarea')!;
    await change(field, '正在编辑的手记');
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(dialog.textContent).toContain('目录读取失败');
    expect(dialog.querySelector('textarea')).toBe(field);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(reads).toBe(3);
    expect(dialog.querySelector('textarea')?.value).toBe('正在编辑的手记');
    await click('保存手记');
    expect(requests.find(input => input.type === 'memory.update')).toMatchObject({
      ...scope, id: journal.id, expectedChecksum: journal.checksum, content: '正在编辑的手记',
    });
  } finally { await close(); vi.useRealTimers(); }
});

it('switches recording dates before opening a journal’s actual source batch and ignores a late read for the old day', async () => {
  const date = '2025-02-02', batchId = crypto.randomUUID();
  let finishOldRead!: (result: BotResponse) => void;
  const pending = new Promise<BotResponse>(resolve => { finishOldRead = resolve; });
  const old = { ...journal, id: 'old-day', content: '上一天仍在读取的手记。' };
  const { requests, dialog, close } = await notebook(input => {
    if (input.type === 'presence.learning.diaries') return { ok: true, memory: { items: [input.day === date ? journal : old] } };
    if (input.type === 'memory.note') return input.id === old.id ? pending : { ok: true, memory: { ...journal, sourceEventId: batchId } };
    if (input.type === 'presence.learning.observations') return { ok: true, presenceObservations: { batches: [], items: [] } };
    throw Error('Unexpected journal request ' + input.type);
  });
  try {
    await click('时段手记');
    await change(dialog.querySelector('input[type=date]')!, date);
    expect(requests.at(-1)).toMatchObject({ type: 'presence.learning.diaries', day: date });
    await act(async () => { finishOldRead({ ok: true, memory: old }); });
    expect(dialog.textContent).not.toContain(old.content);
    await click('时段手记');
    expect(dialog.textContent).toContain(journal.content);
    await click('查看观察依据');
    expect(requests.at(-1)).toMatchObject({ type: 'presence.learning.observations', ...scope, day: date, batchId, offset: 0 });
    expect(dialog.getAttribute('data-view')).toBe('observations');
    expect(requests.some(request => request.type === 'memory.update' || request.type === 'memory.forget')).toBe(false);
  } finally { await close(); }
});
