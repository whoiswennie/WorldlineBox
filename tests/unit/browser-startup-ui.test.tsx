// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserPage } from '../../src/renderer/browser/BrowserPage';
import { BrowserStartPage } from '../../src/renderer/browser/BrowserStartPage';
import { LocaleProvider } from '../../src/renderer/i18n';
import { browserStateSchema, type BrowserRequest, type WorldlineBoxBrowserApi } from '../../src/shared/browser';

vi.mock('../../src/renderer/browser/BrowserCapturePanel', () => ({ BrowserCapturePanel: () => <div data-capture-panel /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); vi.unstubAllGlobals(); });

function mount(api: WorldlineBoxBrowserApi) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  return (active: boolean) => act(async () => root.render(<LocaleProvider initialPreference="zh-CN"><BrowserPage api={api} active={active} onOpenNetwork={() => undefined} /></LocaleProvider>));
}

async function typeIn(field: HTMLInputElement, text: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function startPage(hasKey = false, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const navigate = vi.fn(), settings = vi.fn(), start = vi.fn(), openPanel = vi.fn();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const render = (hasSearchKey: boolean) => {
    const state = browserStateSchema.parse({ tabs: [], bookmarks: [], downloads: [], historyCount: 0,
      preferences: { searchEngine: 'duckduckgo' }, permissions: [], fullscreen: false, revision: 1,
      ai: { config: { hasSearchKey, keySource: hasSearchKey ? 'browser' : 'none', hasModel: false,
        model: '', apiFormat: '', contextTokens: 600000 } } });
    return act(() => root.render(<LocaleProvider initialPreference={locale}><BrowserStartPage state={state}
      start={start} navigate={navigate} reset={vi.fn()} settings={settings} openPanel={openPanel} /></LocaleProvider>));
  };
  await render(hasKey);
  const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent === name)!;
  const submit = () => act(() => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  return { render, navigate, settings, start, openPanel, field: host.querySelector('input')!, button, submit };
}

it('opens addresses and searches without AI setup and keeps the selected destination when a key is added', async () => {
  const { render, navigate, start, field, button, submit } = await startPage();
  expect(button('直接浏览').getAttribute('aria-pressed')).toBe('true');
  expect(host.textContent).toContain('DuckDuckGo');
  await typeIn(field, ' example.org ');
  await render(true);
  await submit();
  expect(navigate).toHaveBeenCalledExactlyOnceWith('example.org');
  expect(start).not.toHaveBeenCalled();
});

it('sends configured searches only to DeepSeek and preserves drafts when credentials change', async () => {
  const { render, navigate, start, field, settings, submit } = await startPage(true);
  await typeIn(field, 'AI search draft');
  await render(false);
  await submit();
  expect(navigate).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  expect(settings).toHaveBeenCalledOnce();
  expect(field.value).toBe('AI search draft');
  await render(true);
  await submit();
  expect(start).toHaveBeenCalledExactlyOnceWith('search', 'AI search draft');
});

it('explains missing setup for reading and research without dispatching a draft', async () => {
  const { navigate, start, field, button, settings, submit } = await startPage();
  await act(() => button('抓取阅读').click());
  expect(document.activeElement).toBe(field);
  await typeIn(field, 'https://example.org/');
  await submit();
  expect(settings).toHaveBeenCalledOnce();
  await act(() => button('AI 联网研究').click());
  expect(host.querySelector('[role="status"]')!.textContent).toContain('全局模型');
  await submit();
  expect(navigate).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('exposes working quick actions and mode guidance in English', async () => {
  const { openPanel, button, field } = await startPage(false, 'en');
  expect(field.placeholder).toContain('Search');
  for (const action of ['Bookmarks', 'History', 'Downloads', 'AI assistant']) await act(() => button(action).click());
  expect(openPanel.mock.calls).toEqual([['bookmarks'], ['history'], ['downloads'], ['ai']]);
  await act(() => button('DeepSeek Search').click());
  expect(host.querySelector('[role="status"]')!.textContent).toContain('DeepSeek key');
});

it('restores the committed URL on Escape and can submit a new address by mouse', async () => {
  const url = 'https://example.org/';
  const state = browserStateSchema.parse({ tabs: [{ id: 'tab', url, title: 'Example', pinned: false, muted: false,
    zoom: 1, loading: false, canGoBack: false, canGoForward: false }], activeTabId: 'tab',
    bookmarks: [], downloads: [], historyCount: 0, preferences: {}, permissions: [], fullscreen: false, revision: 1 });
  const request = vi.fn(async (command: BrowserRequest) => ({ ok: true, ...(command.type === 'activate' ? { state } : {}) }));
  const api = { request, onChanged: () => () => undefined, onFocus: () => () => undefined } as unknown as WorldlineBoxBrowserApi;
  await mount(api)(true);
  const address = host.querySelector<HTMLInputElement>('.browser-address input')!;
  await typeIn(address, 'draft');
  await act(() => { address.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })); });
  expect(address.value).toBe(url);
  expect(host.querySelector('.browser-address button')).toBeNull();
  await typeIn(address, 'example.test');
  await act(async () => host.querySelector<HTMLButtonElement>('.browser-address button')!.click());
  expect(request).toHaveBeenCalledWith({ type: 'tab.navigate', text: 'example.test' });
});

it('retries failed activation without leaving a permanent loading screen or duplicating listeners', async () => {
  const state = browserStateSchema.parse({ tabs: [], bookmarks: [], downloads: [], historyCount: 0,
    preferences: {}, permissions: [], fullscreen: false, revision: 1 });
  const request = vi.fn().mockRejectedValueOnce(Error('Temporary failure')).mockResolvedValue({ ok: true, state });
  const onChanged = vi.fn(() => () => undefined);
  const api = { request, onChanged, onFocus: () => () => undefined } as unknown as WorldlineBoxBrowserApi;
  const render = mount(api);
  await render(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Temporary failure');
  expect(host.textContent).not.toContain('正在打开网页');
  await render(false); await render(true);
  expect(request).toHaveBeenCalledOnce();
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(request.mock.calls.filter(([command]) => command.type === 'activate')).toHaveLength(2);
  expect(onChanged).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('keeps remember choices separate across simultaneous and subsequent site permission requests', async () => {
  const permission = (id: string) => ({ id, origin: 'https://' + id + '.test', permission: 'notifications' });
  const state = browserStateSchema.parse({ tabs: [], bookmarks: [], downloads: [], historyCount: 0,
    preferences: {}, permissions: [permission('one'), permission('two')], fullscreen: false, revision: 1 });
  const request = vi.fn(async (command: BrowserRequest) => ({ ok: true, ...(command.type === 'activate' ? { state } : {}) }));
  let changed!: Parameters<WorldlineBoxBrowserApi['onChanged']>[0];
  const api = { request, onChanged: (listener: typeof changed) => { changed = listener; return () => undefined; },
    onFocus: () => () => undefined } as unknown as WorldlineBoxBrowserApi;
  await mount(api)(true);
  const rows = () => [...host.querySelectorAll('.browser-permission')];
  const checks = () => rows().map(row => row.querySelector('input')!.checked);
  await act(() => rows()[0]!.querySelector('input')!.click());
  expect(checks()).toEqual([true, false]);
  await act(async () => rows()[1]!.querySelector('button')!.click());
  expect(request).toHaveBeenCalledWith({ type: 'permission', id: 'two', allow: false, remember: false });
  await act(() => changed({ ...state, revision: 2, permissions: [permission('three'), permission('one')] }));
  expect(checks()).toEqual([false, true]);
  await act(async () => rows()[1]!.querySelectorAll('button')[1]!.click());
  expect(request).toHaveBeenCalledWith({ type: 'permission', id: 'one', allow: true, remember: true });
});

it('shows the initial browser state from activate without duplicate reads or loading capture destinations', async () => {
  const state = browserStateSchema.parse({ tabs: [{ id: 'tab', url: 'about:blank', title: '新标签页', pinned: false, muted: false,
    zoom: 1, loading: false, discarded: true, canGoBack: false, canGoForward: false }], activeTabId: 'tab',
    bookmarks: [{ id: 'bookmark', title: 'Ready bookmark', url: 'https://example.test', folder: '', createdAt: '2026-01-01T00:00:00Z' }],
    downloads: [], historyCount: 0, preferences: {}, permissions: [], fullscreen: false, revision: 1 });
  const request = vi.fn(async (command: BrowserRequest) => ({ ok: true, ...(command.type === 'layout' ? {} : { state }) }));
  const capture = vi.fn(async () => ({ ok: true }));
  const api = { request, capture, onChanged: () => () => undefined, onFocus: () => () => undefined } as unknown as WorldlineBoxBrowserApi;
  const render = mount(api);
  await render(true);
  expect(request.mock.calls.filter(([command]) => command.type === 'activate')).toHaveLength(1);
  expect(request.mock.calls.filter(([command]) => command.type === 'state')).toHaveLength(0);
  expect(capture).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Ready bookmark');
  await render(false); await render(true);
  expect(request.mock.calls.filter(([command]) => command.type === 'activate')).toHaveLength(1);
  expect(request.mock.calls.filter(([command]) => command.type === 'state')).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-controls="browser-capture-panel"]')!.click());
  expect(capture).toHaveBeenCalledExactlyOnceWith({ type: 'state' });
});
