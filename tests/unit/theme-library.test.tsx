// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../../src/renderer/i18n';
import { ThemeProfilePicker } from '../../src/renderer/theme/ThemeAppearanceControls';
import { ThemeProvider } from '../../src/renderer/theme/ThemeProvider';
import { USER_THEMES_KEY, userThemesStateSchema } from '../../src/renderer/theme/user-themes';
import { parseThemeFile, themeExample } from '../../src/shared/theme-extension';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let cleanup: () => void;
afterEach(() => {
  cleanup?.();
  vi.restoreAllMocks();
  localStorage.clear();
});

function mount(activeId: string | null) {
  const { name, base, light, dark } = themeExample;
  localStorage.setItem(USER_THEMES_KEY, JSON.stringify({
    version: 1, activeId,
    themes: [
      { id: 'user-first', name, base, light, dark },
      { id: 'user-second', name, base: 'forest', light: {}, dark: {} },
    ],
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  act(() => root.render(<LocaleProvider initialPreference="zh-CN">
    <ThemeProvider><ThemeProfilePicker onEdit={() => {}} /></ThemeProvider>
  </LocaleProvider>));
  return host;
}

const state = () => userThemesStateSchema.parse(JSON.parse(localStorage.getItem(USER_THEMES_KEY)!));
function click(parent: Element, label: string) {
  const button = [...parent.querySelectorAll('button')].find(item => item.textContent?.startsWith(label));
  if (!button) throw Error('Missing button ' + label);
  act(() => button.click());
}

it('exports the exact inactive card without first applying it or changing a built-in selection', async () => {
  const host = mount(null);
  expect(host.querySelector('.theme-library-card-actions')).toBeNull();
  click(host, '扩展主题');
  expect(host.querySelectorAll('.theme-library-card-actions')).toHaveLength(2);
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-theme');
  let filename = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    filename = this.download;
  });
  click(host.querySelector('[data-theme-entry="user-first"]')!.parentElement!, '导出');
  expect(filename).toBe('月海.wlb-theme.json');
  expect(parseThemeFile(await (blob.mock.calls[0]![0] as Blob).text())).toEqual(themeExample);
  expect(state().activeId).toBeNull();
  expect(host.querySelector('[aria-checked="true"]')).toBeNull();
});

it('confirms deletion by card ID, preserves the active namesake, and falls back only on active deletion', () => {
  const host = mount('user-second');
  const remove = (id: string) => click(host.querySelector('[data-theme-entry="' + id + '"]')!.parentElement!, '删除');
  const dialog = () => document.querySelector('.theme-mini-dialog')!;
  remove('user-first');
  expect(dialog().textContent).toContain('删除主题「月海」');
  expect(document.activeElement?.textContent).toBe('取消');
  click(dialog(), '取消');
  expect(state().themes).toHaveLength(2);
  remove('user-first');
  click(dialog(), '删除');
  expect(state().themes.map(item => item.id)).toEqual(['user-second']);
  expect(state().activeId).toBe('user-second');
  remove('user-second');
  click(dialog(), '删除');
  expect(state().themes).toHaveLength(0);
  expect(host.querySelector('[data-theme-entry="forest"]')?.getAttribute('aria-checked')).toBe('true');
});
