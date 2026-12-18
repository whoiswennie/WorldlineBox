import { useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { BotEvent, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BoxAppearanceResult, BoxColors } from '../../shared/box-appearance';
import { parseThemeFile, THEME_PROFILE_IDS, type ThemeProfileId } from '../../shared/theme-extension';
import { useElevation } from '../ElevationProvider';
import { useFontSize } from '../FontSizeProvider';
import { useInspectorCardFeel } from '../InspectorCardFeelProvider';
import { useMenuAcrylic } from '../MenuAcrylicProvider';
import { useRadius } from '../RadiusProvider';
import { useT } from '../i18n';
import { clampMenuAcrylicLevel } from '../menu-acrylic-preferences';
import { clampRadiusLevel } from '../radius-preferences';
import { setShellLayout, useShellLayout } from '../ui/use-shell-layout';
import { CUSTOM_THEME_EDITOR_FIELDS, editThemeColors, PROFILE_LABELS } from './appearance-fields';
import { DEFAULT_BACKGROUND_OPACITY, isSafeBackgroundImageDataUrl, type BackgroundPreferences } from './background-preferences';
import { DSH_BACKGROUND_MEDIA, isAnimatedTheme } from './dsh-background-media';
import { normalizeThemeName, presets, themeCatalog } from './theme-catalog';
import { THEME_ACCENT_PRESETS } from './theme-accent-preferences';
import { resolveEffectiveThemeTokens } from './theme-composition';
import { useTheme } from './ThemeProvider';
import type { UserTheme } from './user-themes';

type Request = Extract<BotEvent, { type: 'box-appearance' }>;

function useAppearance() {
  return {
    theme: useTheme(), font: useFontSize(), shadow: useElevation(), radius: useRadius(),
    menu: useMenuAcrylic(), feel: useInspectorCardFeel(), layout: useShellLayout(), t: useT(),
  };
}
type Appearance = ReturnType<typeof useAppearance>;

const normalize = (text: string) => normalizeThemeName(text).replace(/(主题|皮肤)$/u, '');

function findProfile(input: string, users: readonly UserTheme[]): ThemeProfileId | UserTheme {
  const direct = THEME_PROFILE_IDS.find(id => id === input) ?? users.find(item => item.id === input);
  if (direct) return direct;
  const key = normalize(input);
  const matches = [
    ...presets.filter(item => item.names.includes(key)).map(item => item.id),
    ...users.filter(item => item.name === input || normalize(item.name) === key),
  ];
  if (!matches.length && key.length >= 2) {
    matches.push(...presets.filter(item => item.names.some(name => name.includes(key))).map(item => item.id));
  }
  if (!key || !matches.length) throw Error('未找到这个主题，请用空参数查看 availableProfiles 和 userThemes。');
  if (matches.length > 1) throw Error('有多个匹配的主题，请用目录中的 ID 指定。');
  return matches[0]!;
}

function snapshot({ theme, font, shadow, radius, menu, feel, layout, t }: Appearance, catalog: boolean, filters?: Request['patch']): BoxAppearanceResult {
  const list = catalog ? themeCatalog(theme.userThemes, t, filters?.search, filters?.categoryId) : null;
  const { themeProfile, activeUserTheme: active, backgroundPreferences: bg, customTheme, customOverlay } = theme;
  const base = themeProfile.preset;
  const animated = isAnimatedTheme(base);
  const overrides = (mode: 'light' | 'dark') => {
    const values: BoxColors = {};
    for (const { key, token } of CUSTOM_THEME_EDITOR_FIELDS) {
      const value = customTheme[mode][token];
      if (value && /^#[0-9a-f]{6}$/iu.test(value)) values[key] = value;
    }
    return values;
  };
  return {
    theme: theme.preference, resolved: theme.resolved,
    profile: active?.id ?? base, profileKind: active ? 'extension' : 'builtin',
    profileName: active ? active.name || t('settings.customThemeUntitled') : t(PROFILE_LABELS[base]),
    baseProfile: base, accent: resolveEffectiveThemeTokens(theme).accentHex,
    colorOverrides: { light: overrides('light'), dark: overrides('dark') },
    hasColorDraft: !!(Object.keys(customOverlay.light).length || Object.keys(customOverlay.dark).length),
    newUI: layout === 'islands', fontSize: font.preferences.preference,
    shadowSize: shadow.preferences.size, shadowIntensity: shadow.preferences.intensity,
    cornerRadius: radius.preferences.level, menuAcrylic: menu.preferences.level, inspectorCardFeel: feel.enabled,
    backgroundMotion: theme.backgroundMotion, backgroundEnabled: bg.enabled, backgroundSound: bg.soundEnabled !== false,
    backgroundMode: bg.mode, showInMainPanel: bg.showInMainPanel, hasBackgroundImage: !!bg.imageDataUrl,
    backgroundSource: !bg.enabled ? 'none' : bg.imageDataUrl ? 'image' : animated ? 'theme' : 'none',
    soundAvailable: animated && DSH_BACKGROUND_MEDIA[base].clips.some(clip => 'volume' in clip),
    panelOpacity: bg.panelOpacity, imageOpacity: bg.imageOpacity, skinOpacity: bg.themeOpacity ?? DEFAULT_BACKGROUND_OPACITY,
    ...(list ? {
      categories: list.categories,
      availableProfiles: list.builtins.map(({ id, categoryId }) => ({ id, name: t(PROFILE_LABELS[id]), animated: isAnimatedTheme(id), categoryId })),
      userThemes: list.extensions.map(({ id, name, base, categoryId }) => ({ id, name: name || t('settings.customThemeUntitled'), base, categoryId: categoryId ?? 'uncategorized' })),
      accentPresets: THEME_ACCENT_PRESETS.map(({ id, hex }) => ({ id, hex })),
    } : {}),
  };
}

function applyAppearance(read: () => Appearance, { patch, imageDataUrl }: Request): BoxAppearanceResult {
  const command = patch.userTheme;
  const { theme, shadow, font, radius, menu, feel } = read();
  if (patch.category) {
    const action = patch.category;
    const changedCategoryId = flushSync(() => theme.manageCategory(action));
    return { ...snapshot(read(), true), changedCategoryId };
  }
  if (patch.search !== undefined || patch.categoryId !== undefined) return snapshot(read(), true, patch);
  if (command && command.action !== 'saveAs') {
    if (command.action === 'export') return { extension: theme.exportExtension(command.id) };
    flushSync(() => {
      switch (command.action) {
        case 'delete': theme.deleteUserTheme(command.id); break;
        case 'rename': theme.renameUserTheme(command.id, command.name); break;
        case 'update': case 'import':
          theme.installExtension(parseThemeFile(command.json ?? ''), command.action === 'update' ? { replaceId: command.id } : undefined);
          break;
      }
    });
    return snapshot(read(), true);
  }
  if (!Object.keys(patch).length) return snapshot(read(), true);
  if (patch.backgroundImage && !isSafeBackgroundImageDataUrl(imageDataUrl)) throw Error('无法读取背景图片。');
  const target = patch.profile && findProfile(patch.profile, theme.userThemes.themes);
  // A selection changes the draft key, mode, and possibly panel visibility. Read
  // committed provider state between dependent edits, never echo the input as success.
  flushSync(() => {
    if (target) {
      if (typeof target === 'string') theme.setThemeProfile(target);
      else theme.selectUserTheme(target.id);
    }
    if (patch.theme) theme.setTheme(patch.theme);
    if (patch.newUI !== undefined) setShellLayout(patch.newUI ? 'islands' : 'legacy');
    if (patch.fontSize) font.setPreference(patch.fontSize);
    if (patch.shadowSize !== undefined || patch.shadowIntensity !== undefined) {
      shadow.setValues(patch.shadowSize ?? shadow.preferences.size, patch.shadowIntensity ?? shadow.preferences.intensity);
    }
    if (patch.cornerRadius !== undefined) radius.setLevel(clampRadiusLevel(patch.cornerRadius));
    if (patch.menuAcrylic !== undefined) menu.setLevel(clampMenuAcrylicLevel(patch.menuAcrylic));
    if (patch.inspectorCardFeel !== undefined) feel.setEnabled(patch.inspectorCardFeel);
    if (patch.backgroundMotion !== undefined && !theme.setBackgroundMotion(patch.backgroundMotion)) throw Error('未能保存动态背景设置。');
  });
  const setBackground = (changes: Partial<BackgroundPreferences>) => {
    const current = read().theme;
    if (!current.setBackgroundPreferences({ ...current.backgroundPreferences, ...changes })) throw Error('未能保存背景设置。');
  };
  if (patch.backgroundImage !== undefined) flushSync(() => setBackground({
    imageDataUrl: imageDataUrl ?? null, imageSource: null, ...(imageDataUrl ? { enabled: true } : {}),
  }));
  const background: Partial<BackgroundPreferences> = {};
  if (patch.backgroundEnabled !== undefined) background.enabled = patch.backgroundEnabled;
  if (patch.backgroundSound !== undefined) background.soundEnabled = patch.backgroundSound;
  if (patch.backgroundMode) background.mode = patch.backgroundMode;
  if (patch.skinOpacity !== undefined) background.themeOpacity = patch.skinOpacity;
  if (patch.imageOpacity !== undefined) background.imageOpacity = patch.imageOpacity;
  if (patch.showInMainPanel !== undefined) background.showInMainPanel = patch.showInMainPanel;
  if (patch.panelOpacity !== undefined) background.panelOpacity = patch.panelOpacity;
  if (Object.keys(background).length) flushSync(() => setBackground(background));
  if (command?.action === 'saveAs') flushSync(() => read().theme.createUserTheme(command.name));
  if (patch.resetColors) flushSync(() => read().theme.resetCustomTheme());
  if (patch.accent || patch.colors && Object.keys(patch.colors).length) {
    const current = read().theme;
    const overlay = patch.accent ? editThemeColors(current.customOverlay, 'both', { accent: patch.accent.toLowerCase() }) : current.customOverlay;
    const edited = patch.colors ? editThemeColors(overlay, patch.colorMode ?? current.resolved, patch.colors) : overlay;
    flushSync(() => current.setCustomTheme(edited));
    flushSync(() => read().theme.saveOverlayToActiveUserTheme());
  }
  return snapshot(read(), false);
}

export function BoxAppearanceBridge({ api }: { api?: WorldlineBoxBotApi }) {
  const current = useAppearance();
  const latest = useRef(current);
  useLayoutEffect(() => { latest.current = current; });
  useEffect(() => api?.onEvent(event => {
    if (event.type !== 'box-appearance') return;
    let settings: BoxAppearanceResult = {};
    let error: string | undefined;
    try { settings = applyAppearance(() => latest.current, event); }
    catch (reason) { error = String(reason).slice(0, 500); }
    void api.request({ type: 'box.appearance.result', requestId: event.requestId, settings, error }).catch(() => undefined);
  }), [api]);
  return null;
}
