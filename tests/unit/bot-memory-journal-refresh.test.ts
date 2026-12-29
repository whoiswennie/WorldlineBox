// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BotMemoryWorkspace } from '../../src/renderer/companion-bot/BotMemoryWorkspace';
import { MemoryCatalogCache } from '../../src/renderer/companion-bot/memory-catalog-cache';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { BotMemoryCatalog } from '../../src/shared/companion-bot-memory';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const createdAt = '2026-12-03T12:00:00.000Z';
const empty = { items: [], tags: [], total: 0, activity: { originals: { archived: 15, pending: 0 } } };
const populated = { items: [{ id: '1'.repeat(64), tags: [], content: '项目日记', createdAt, indexState: 'indexed',
  checksum: '0'.repeat(32), conversationId: 'dm' }], tags: [], total: 98 };
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function fixture(fetch: () => Promise<BotMemoryCatalog>) {
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host), cache = new MemoryCatalogCache();
  onTestFinished(async () => { await act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
  let emit!: Parameters<WorldlineBoxBotApi['onEvent']>[0];
  const catalog = vi.fn(fetch);
  const api: WorldlineBoxBotApi = {
    onEvent(listener) { emit = listener; return () => {}; },
    async request(input) {
      if (input.type !== 'memory.catalog') throw Error('Unexpected request');
      return { ok: true, memory: await catalog() };
    },
  };
  const open = (key: string) => act(async () => root.render(createElement(BotMemoryWorkspace, {
    key, api, conversationId: 'dm', companions: [{ id: 'alice', name: 'Alice', persona: 'test', createdAt }],
    locale: 'zh-CN', title: 'Alice', showPresence: true, onClose() {}, catalogCache: cache,
  })));
  const changed = () => act(() => {
    for (let i = 0; i < 20; i++) emit({ type: 'changed', conversationId: 'dm' });
  });
  await open('first');
  return { host, catalog, changed, open };
}

it('coalesces local changes during a cold read and rechecks only a confirmed empty first page', async () => {
  let resolve!: (page: BotMemoryCatalog) => void;
  const { host, catalog, changed } = await fixture(() => new Promise(done => { resolve = done; }));
  await changed();
  await tick(10_000);
  expect(catalog).toHaveBeenCalledOnce();
  expect(host.querySelector('.bot-memory-library-heading small')).toBeNull();
  await act(() => resolve(empty));
  await tick(200);
  expect(catalog).toHaveBeenCalledOnce();
  await tick(3_000);
  expect(catalog).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.bot-memory-library-heading small')).toBeNull();
  await act(() => resolve(populated));
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain('项目日记');
  await changed();
  await tick(10_000);
  expect(catalog).toHaveBeenCalledTimes(2);
});

it('revalidates cached empty pages on reopen and preserves an unsaved diary on local refresh', async () => {
  let page: BotMemoryCatalog = empty;
  const { host, catalog, open, changed } = await fixture(async () => page);
  await open('again');
  expect(catalog).toHaveBeenCalledTimes(2);
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="新日记"]')!.click());
  const draft = host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, '本地草稿');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  page = populated;
  await changed();
  await tick(3_000);
  expect(catalog).toHaveBeenCalledTimes(3);
  expect(host.querySelector('.bot-memory-row')?.textContent).toContain('项目日记');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="日记正文"]')?.value).toBe('本地草稿');
});

it('does not turn partial reads into a loop on ordinary chat traffic', async () => {
  const { catalog, changed } = await fixture(async () => ({ ...empty, unavailableCount: 1 }));
  await changed();
  await tick(10_000);
  expect(catalog).toHaveBeenCalledOnce();
});

it('shares existing history polls and never restarts their budget after it is exhausted', async () => {
  const { catalog, changed } = await fixture(async () => ({ ...empty, activity: { originals: { archived: 15, pending: 1 } } }));
  await changed();
  for (let i = 0; i < 13; i++) await tick(2500);
  expect(catalog).toHaveBeenCalledTimes(13);
  await changed();
  await tick(2500);
  await tick(10_000);
  expect(catalog).toHaveBeenCalledTimes(14);
});
