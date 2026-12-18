import { translateForLocale, type TranslateFn } from '../i18n';
import { PROFILE_LABELS } from './appearance-fields';
import { THEME_PROFILE_IDS, type ThemeProfileId } from './theme-profiles';
import type { UserThemesState } from './user-themes';

export const themeGroups = [
  { id: 'basics', label: 'settings.themeCategoryBasics', profiles: ['worldlinebox', 'soft', 'paper', 'film'] },
  { id: 'whale', label: 'settings.themeCategoryWhale', profiles: ['whale-fantasy', 'shuimo-danqing'] },
  { id: 'editors', label: 'settings.themeCategoryEditors', profiles: ['vscode', 'notion', 'onedark', 'code'] },
  { id: 'nature', label: 'settings.themeCategoryNature', profiles: ['midnight', 'mist', 'sand', 'forest', 'ocean', 'olive', 'azure', 'jade'] },
  { id: 'color', label: 'settings.themeCategoryColor', profiles: ['indigo', 'rose', 'copper', 'ink', 'lilac', 'citrus', 'blush', 'teal', 'amber', 'orchid', 'coral'] },
  { id: 'mono', label: 'settings.themeCategoryMono', profiles: ['slate', 'mono', 'charcoal', 'silver', 'graphite', 'smoke', 'ash'] },
] as const satisfies readonly { id: string; label: string; profiles: readonly ThemeProfileId[] }[];

export const normalizeThemeName = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s·!《》「」_-]/gu, '');

export const presets = THEME_PROFILE_IDS.map(id => {
  const category = themeGroups.find(item => item.profiles.some(profile => profile === id))!;
  const names = [id, translateForLocale('zh-CN', PROFILE_LABELS[id]), translateForLocale('en', PROFILE_LABELS[id])].map(normalizeThemeName);
  const tags = [category.id, translateForLocale('zh-CN', category.label), translateForLocale('en', category.label)].map(normalizeThemeName);
  return { id, names, tags, categoryId: category.id };
});

export function themeCatalog(state: UserThemesState, t: TranslateFn, search = '', categoryId = '') {
  const categories = [
    ...themeGroups.map(item => ({ id: item.id, name: t(item.label), builtin: true })),
    { id: 'uncategorized', name: t('settings.themeUnsorted'), builtin: false },
    ...(state.categories ?? []).map(item => ({ ...item, builtin: false })),
  ];
  const terms = search.trim().split(/\s+/u).map(normalizeThemeName).filter(Boolean);
  const matches = (id: string, tokens: string[]) => (!categoryId || categoryId === id)
    && terms.every(term => tokens.some(token => token.includes(term)));
  const builtins = presets.filter(item => matches(item.categoryId, [...item.names, ...item.tags]));
  const extensions = state.themes.filter(item => {
    const id = item.categoryId ?? 'uncategorized';
    const category = categories.find(entry => entry.id === id);
    return matches(id, [item.id, item.name || t('settings.customThemeUntitled'), category?.name ?? ''].map(normalizeThemeName));
  });
  return { categories, builtins, extensions };
}
