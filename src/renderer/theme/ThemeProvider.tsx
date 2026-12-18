import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  applyBackgroundPreferences,
  DEFAULT_BACKGROUND_OPACITY,
  loadBackgroundPreferences,
  saveBackgroundPreferences,
  type BackgroundPreferences,
} from './background-preferences';
import { loadBackgroundMotion, saveBackgroundMotion } from './animated-background-preferences';
import { type ThemeExtension, type ThemeCategoryCommand, themeExtensionSchema } from '../../shared/theme-extension';
import { editThemeColors } from './appearance-fields';
import { isAnimatedTheme } from './dsh-background-media';
import { restoreWallpaperPanels, WALLPAPER_PANEL_OPACITY } from './wallpaper-panels';
import {
  loadCustomTheme,
  type CustomTheme,
} from './custom-theme';
import { CUSTOM_THEME_OVERRIDE_TOKENS, DEFAULT_CUSTOM_THEME } from './custom-theme';
import { normalizeAccentHex } from './accent-preferences';
import { captureThemeColors, loadThemeColorDrafts, saveThemeColorDrafts, themeColorKey, type ThemeColorDraft, type ThemeColorDrafts } from './theme-color-drafts';
import {
  activeUserTheme as findActiveUserTheme,
  addUserTheme,
  loadUserThemes,
  manageThemeCategory,
  removeUserTheme,
  saveUserThemes,
  updateUserTheme,
  type UserTheme,
  type UserThemesState,
} from './user-themes';
import {
  migrateLegacyAccentIntoCustomTheme,
  resolveEffectiveThemeTokens,
} from './theme-composition';
import {
  loadThemeAccent,
} from './theme-accent-preferences';
import {
  loadThemeProfile,
  saveThemeProfile,
  THEME_PROFILE_IDS, THEME_PROFILE_PRESETS, THEME_PROFILE_VERSION,
  type ThemeProfile,
  type ThemeProfileId,
} from './theme-profiles';
import {
  applyResolvedTheme,
  loadThemePreferences,
  readSystemTheme,
  resolveEffectiveTheme,
  setStoredTheme,
  type ResolvedTheme,
  type ThemePreference,
  type ThemePreferencesStorage,
} from './theme-preferences';

type ThemeContextValue = {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  readonly customTheme: CustomTheme;
  readonly themeAccentHex: string | null;
  readonly themeProfile: ThemeProfile;
  readonly backgroundPreferences: BackgroundPreferences;
  readonly backgroundMotion: boolean;
  readonly setBackgroundMotion: (enabled: boolean) => boolean;
  readonly themeRevision: number;
  readonly setTheme: (theme: ThemePreference) => void;
  readonly setCustomTheme: (theme: CustomTheme) => void;
  readonly resetCustomTheme: () => void;
  readonly setThemeProfile: (profile: ThemeProfileId) => void;
  readonly setThemeAccent: (accentHex: string) => void;
  readonly setBackgroundPreferences: (preferences: BackgroundPreferences) => boolean;
  /** Saved user themes and which one (if any) is active. */
  readonly userThemes: UserThemesState;
  readonly activeUserTheme: UserTheme | null;
  readonly selectUserTheme: (id: string) => void;
  /** Duplicate the current look (profile + overrides) into a new active user theme. */
  readonly createUserTheme: (name: string, categoryId?: string) => string;
  readonly manageCategory: (command: ThemeCategoryCommand) => string;
  readonly installExtension: (extension: ThemeExtension, options?: { replaceId?: string; categoryId?: string }) => string;
  readonly exportExtension: (id: string) => ThemeExtension;
  readonly renameUserTheme: (id: string, name: string) => void;
  readonly deleteUserTheme: (id: string) => void;
  /** Unsaved colour edits belonging to the current theme only. */
  readonly customOverlay: CustomTheme;
  readonly saveOverlayToActiveUserTheme: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export type ThemeProviderProps = {
  readonly children: ReactNode;
  readonly storage?: ThemePreferencesStorage;
  readonly initialPreference?: ThemePreference;
};

export function ThemeProvider({
  children,
  storage,
  initialPreference,
}: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(
    () => initialPreference ?? loadThemePreferences(storage).theme,
  );
  const [initial] = useState(() => {
    // The legacy standalone accent preference migrates into a custom-theme
    // override here, once, before anything else reads the theme. Legacy
    // "advanced colour" overrides then migrate into a user theme.
    const savedDrafts = loadThemeColorDrafts(storage);
    const legacy = savedDrafts ? DEFAULT_CUSTOM_THEME
      : migrateLegacyAccentIntoCustomTheme(loadCustomTheme(storage), storage);
    const profile = loadThemeProfile(storage);
    const loaded = loadUserThemes({
      storage,
      legacyCustomTheme: legacy,
      currentPreset: profile.preset,
    });
    const drafts = savedDrafts ?? {
      [themeColorKey(profile.preset, findActiveUserTheme(loaded.state)?.id)]: {
        customTheme: loaded.migrated ? DEFAULT_CUSTOM_THEME : legacy,
        accentHex: loadThemeAccent(storage),
      },
    };
    // Earlier versions attached editable drafts directly to presets. Keep those
    // looks as independent extensions, leaving the original palettes pristine.
    let userThemes = loaded.state;
    for (const original of [...THEME_PROFILE_IDS, 'cosmic-princess-kaguya'] as const) {
      const base = original === 'cosmic-princess-kaguya' ? 'worldlinebox' : original;
      const key = themeColorKey(original), draft = drafts[key];
      if (!draft || !draft.accentHex && !Object.keys(draft.customTheme.light).length && !Object.keys(draft.customTheme.dark).length) continue;
      const id = 'user-legacy-' + original;
      if (!userThemes.themes.some(item => item.id === id)) {
        const next = { ...userThemes, activeId: !userThemes.activeId && profile.preset === base ? id : userThemes.activeId,
          themes: [...userThemes.themes, { id, name: THEME_PROFILE_PRESETS[base].label + ' · 2', base,
            ...captureThemeColors(draft.customTheme, draft.accentHex) }] };
        if (!saveUserThemes(next, storage)) continue;
        userThemes = next;
      }
      delete drafts[key];
    }
    return { drafts, profile, userThemes };
  });
  const [colorDrafts, setColorDrafts] = useState<ThemeColorDrafts>(initial.drafts);
  const [userThemes, setUserThemesState] = useState<UserThemesState>(initial.userThemes);
  const [baseThemeProfile, setThemeProfileState] = useState<ThemeProfile>(initial.profile);
  const [storedBackgroundPreferences, setBackgroundPreferencesState] = useState<BackgroundPreferences>(() => loadBackgroundPreferences(storage));
  const [backgroundMotion, setBackgroundMotionState] = useState(() => loadBackgroundMotion(storage));
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    readSystemTheme(),
  );
  const [themeRevision, setThemeRevision] = useState(0);
  const themeSignatureRef = useRef('');

  const activeUserTheme = useMemo(() => findActiveUserTheme(userThemes), [userThemes]);
  const colorKey = themeColorKey(baseThemeProfile.preset, activeUserTheme?.id);
  const baseCustomTheme = activeUserTheme ? colorDrafts[colorKey]?.customTheme ?? DEFAULT_CUSTOM_THEME : DEFAULT_CUSTOM_THEME;
  const themeAccentHex = activeUserTheme ? colorDrafts[colorKey]?.accentHex ?? null : null;
  useEffect(() => { saveThemeColorDrafts(colorDrafts, storage); }, [colorDrafts, storage]);
  const commitColorDraft = useCallback((patch: Partial<ThemeColorDraft>) => {
    setColorDrafts((current) => ({
      ...current,
      [colorKey]: {
        customTheme: current[colorKey]?.customTheme ?? DEFAULT_CUSTOM_THEME,
        accentHex: current[colorKey]?.accentHex ?? null,
        ...patch,
      },
    }));
  }, [colorKey]);
  // The theme that is actually rendered: a user theme's base profile and
  // overrides replace the built-in selection while it is active.
  const themeProfile = useMemo<ThemeProfile>(
    () => (activeUserTheme ? { ...baseThemeProfile, preset: activeUserTheme.base } : baseThemeProfile),
    [activeUserTheme, baseThemeProfile],
  );
  const backgroundPreferences = useMemo(() => restoreWallpaperPanels(storedBackgroundPreferences,
    storedBackgroundPreferences.imageDataUrl !== null || isAnimatedTheme(themeProfile.preset)), [storedBackgroundPreferences, themeProfile.preset]);
  // Effective overrides combine the selected named theme with its own draft.
  // Built-in profiles have independent drafts under their preset identities.
  const customTheme = useMemo<CustomTheme>(
    () => (activeUserTheme
      ? {
          ...baseCustomTheme,
          light: { ...activeUserTheme.light, ...baseCustomTheme.light },
          dark: { ...activeUserTheme.dark, ...baseCustomTheme.dark },
        }
      : baseCustomTheme),
    [activeUserTheme, baseCustomTheme],
  );
  const commitUserThemes = useCallback((next: UserThemesState) => {
    if (!saveUserThemes(next, storage)) throw Error('未能保存扩展主题，请检查本地存储空间。');
    setUserThemesState(next);
  }, [storage]);

  const resolved = useMemo(
    () => resolveEffectiveTheme(preference, systemTheme),
    [preference, systemTheme],
  );

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    for (const token of CUSTOM_THEME_OVERRIDE_TOKENS) {
      root.style.removeProperty(token);
    }
    const composition = resolveEffectiveThemeTokens({
      themeProfile,
      customTheme,
      resolved,
      themeAccentHex,
    });
    for (const [token, value] of Object.entries(composition.tokens)) {
      root.style.setProperty(token, value);
    }
    root.style.setProperty('--accent', composition.accentHex);
  }, [customTheme, resolved, themeAccentHex, themeProfile]);

  useEffect(() => {
    if (backgroundPreferences !== storedBackgroundPreferences) {
      // Reconcile persisted defaults on startup and during renderer hot reload,
      // not only when the user selects another theme. Storage failure must not
      // leave the currently rendered wallpaper behind opaque surfaces.
      try { saveBackgroundPreferences(backgroundPreferences, storage); } catch { /* Keep the usable in-memory appearance. */ }
    }
    applyBackgroundPreferences(backgroundPreferences);
    const root = document.documentElement;
    if (backgroundPreferences.enabled && isAnimatedTheme(themeProfile.preset) && backgroundPreferences.imageDataUrl === null) {
      root.dataset.animatedBackground = themeProfile.preset;
      root.style.setProperty('--ui-background-image-opacity', String(backgroundPreferences.themeOpacity ?? DEFAULT_BACKGROUND_OPACITY));
      root.style.setProperty('--ui-background-surface-opacity', '0%');
      root.style.setProperty('--ui-backdrop-image', 'none');
      if (backgroundPreferences.showInMainPanel) root.setAttribute('data-bg-main-panel', 'on');
    } else {
      delete root.dataset.animatedBackground;
      root.style.removeProperty('--ui-backdrop-image');
    }
  }, [backgroundPreferences, storedBackgroundPreferences, storage, themeProfile.preset]);

  useEffect(() => {
    const signature = `${resolved}:${JSON.stringify(customTheme)}:${JSON.stringify(themeAccentHex)}:${JSON.stringify(themeProfile)}:${JSON.stringify(backgroundPreferences)}`;
    if (themeSignatureRef.current === signature) return;
    themeSignatureRef.current = signature;
    setThemeRevision((revision) => revision + 1);
  }, [backgroundPreferences, customTheme, resolved, themeAccentHex, themeProfile]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemTheme(readSystemTheme());
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setTheme = useCallback(
    (next: ThemePreference) => {
      setStoredTheme(next, storage);
      setPreferenceState(next);
    },
    [storage],
  );

  /** Color edits never write to a built-in profile. Start a separate copy on first edit. */
  const setCustomTheme = useCallback((next: CustomTheme) => {
    if (!activeUserTheme) {
      const base = themeProfile.preset;
      const { state, theme } = addUserTheme(userThemes, {
        base, name: THEME_PROFILE_PRESETS[base].label + ' · ' + (userThemes.themes.length + 1), light: {}, dark: {},
      });
      commitUserThemes(state);
      setColorDrafts(current => ({ ...current, [themeColorKey(base, theme.id)]: { customTheme: next, accentHex: null } }));
    } else {
      commitColorDraft({ customTheme: next });
    }
  }, [activeUserTheme, commitColorDraft, commitUserThemes, themeProfile.preset, userThemes]);

  /** Drop the anonymous overlay; the current (named or built-in) theme shows as saved. */
  const resetCustomTheme = useCallback(() => {
    if (activeUserTheme) commitColorDraft({ customTheme: DEFAULT_CUSTOM_THEME, accentHex: null });
  }, [activeUserTheme, commitColorDraft]);

  /** Fold the overlay into the active named theme. */
  const saveOverlayToActiveUserTheme = useCallback(() => {
    if (!activeUserTheme) return;
    commitUserThemes(updateUserTheme(userThemes, activeUserTheme.id, {
      ...captureThemeColors(customTheme, themeAccentHex),
    }));
    commitColorDraft({ customTheme: DEFAULT_CUSTOM_THEME, accentHex: null });
  }, [activeUserTheme, commitColorDraft, commitUserThemes, customTheme, themeAccentHex, userThemes]);

  // Selecting an illustrated theme should reveal its wallpaper immediately.
  // The appearance switch can still turn panel transparency off afterwards.
  const revealThemeWallpaper = useCallback((preset: ThemeProfileId) => {
    if (!isAnimatedTheme(preset) || !backgroundPreferences.enabled || backgroundPreferences.showInMainPanel) return;
    const next = { ...backgroundPreferences, showInMainPanel: true, panelOpacity: Math.min(backgroundPreferences.panelOpacity, WALLPAPER_PANEL_OPACITY), panelVisibilityVersion: 1 as const };
    if (saveBackgroundPreferences(next, storage)) setBackgroundPreferencesState(next);
  }, [backgroundPreferences, storage]);

  const selectUserTheme = useCallback((id: string) => {
    const selected = userThemes.themes.find((theme) => theme.id === id); if (!selected) return;
    commitUserThemes({ ...userThemes, activeId: id });
    revealThemeWallpaper(selected.base);
  }, [commitUserThemes, revealThemeWallpaper, userThemes]);

  const manageCategory = useCallback((command: ThemeCategoryCommand) => {
    const result = manageThemeCategory(userThemes, command);
    commitUserThemes(result.state);
    return result.id;
  }, [commitUserThemes, userThemes]);

  const installExtension = useCallback((extension: ThemeExtension, options?: { replaceId?: string; categoryId?: string }) => {
    const { replaceId, categoryId } = options ?? {};
    if (categoryId && !userThemes.categories?.some(item => item.id === categoryId)) throw Error('请选择已有的扩展分类。');
    const { name, base, light, dark } = themeExtensionSchema.parse(extension);
    const values = { name, base, light, dark };
    if (replaceId !== undefined && !userThemes.themes.some(item => item.id === replaceId)) throw Error('请选择已有的扩展主题。');
    const next = replaceId === undefined ? addUserTheme(userThemes, { ...values, categoryId }).state
      : { ...updateUserTheme(userThemes, replaceId, values), activeId: replaceId };
    commitUserThemes(next);
    if (replaceId) setColorDrafts(current => {
      const drafts = { ...current };
      delete drafts[themeColorKey(base, replaceId)];
      return drafts;
    });
    revealThemeWallpaper(base);
    return next.activeId!;
  }, [commitUserThemes, revealThemeWallpaper, userThemes]);

  const createUserTheme = useCallback((name: string, categoryId?: string) => installExtension({
    format: 'worldlinebox.theme', version: 1, name, base: themeProfile.preset,
    ...captureThemeColors(customTheme, themeAccentHex),
  }, { categoryId }), [installExtension, customTheme, themeAccentHex, themeProfile.preset]);

  const exportExtension = useCallback((id: string) => {
    const saved = userThemes.themes.find(item => item.id === id);
    if (!saved) throw Error('请选择已有的扩展主题。');
    const draft = colorDrafts[themeColorKey(saved.base, saved.id)];
    return themeExtensionSchema.parse({
      format: 'worldlinebox.theme', version: 1, name: saved.name || saved.id, base: saved.base,
      ...captureThemeColors({
        version: 1,
        light: { ...saved.light, ...draft?.customTheme.light },
        dark: { ...saved.dark, ...draft?.customTheme.dark },
      }, draft?.accentHex ?? null),
    });
  }, [colorDrafts, userThemes]);

  const renameUserTheme = useCallback((id: string, name: string) => {
    if (!userThemes.themes.some(item => item.id === id)) throw Error('请选择已有的扩展主题。');
    commitUserThemes(updateUserTheme(userThemes, id, { name }));
  }, [commitUserThemes, userThemes]);

  const deleteUserTheme = useCallback((id: string) => {
    const deleted = userThemes.themes.find((theme) => theme.id === id);
    if (!deleted) throw Error('请选择已有的扩展主题。');
    commitUserThemes(removeUserTheme(userThemes, id));
    setColorDrafts((current) => {
      const next = { ...current };
      delete next[themeColorKey(deleted?.base ?? baseThemeProfile.preset, id)];
      return next;
    });
    // Deleting the active theme falls back to the profile it was built on.
    if (deleted && userThemes.activeId === id) {
      const profile: ThemeProfile = { version: THEME_PROFILE_VERSION, preset: deleted.base, overrides: {} };
      saveThemeProfile(profile, storage);
      setThemeProfileState(profile);
    }
  }, [baseThemeProfile.preset, commitUserThemes, storage, userThemes]);

  const setThemeProfile = useCallback((preset: ThemeProfileId) => {
    const next: ThemeProfile = { version: THEME_PROFILE_VERSION, preset, overrides: {} };
    saveThemeProfile(next, storage);
    setThemeProfileState(next);
    revealThemeWallpaper(preset);
    if (userThemes.activeId !== null) commitUserThemes({ ...userThemes, activeId: null });
    // Light/dark is orthogonal to the theme: picking a profile must not flip
    // the global light/dark preference.
  }, [commitUserThemes, revealThemeWallpaper, storage, userThemes]);

  const setThemeAccent = useCallback((accentHex: string) => {
    const nextHex = normalizeAccentHex(accentHex);
    if (!nextHex) throw new Error('Invalid theme accent color');
    setCustomTheme(editThemeColors(baseCustomTheme, 'both', { accent: nextHex }));
  }, [baseCustomTheme, setCustomTheme]);

  const setBackgroundPreferences = useCallback((next: BackgroundPreferences) => {
    const newImage = next.enabled && !!next.imageDataUrl && next.imageDataUrl !== backgroundPreferences.imageDataUrl;
    const updated = { ...next, ...(newImage ? { showInMainPanel: true, panelOpacity: Math.min(next.panelOpacity, WALLPAPER_PANEL_OPACITY) } : {}), panelVisibilityVersion: 1 as const };
    const saved = saveBackgroundPreferences(updated, storage);
    if (saved) setBackgroundPreferencesState(updated);
    return saved;
  }, [backgroundPreferences.imageDataUrl, storage]);

  const setBackgroundMotion = useCallback((enabled: boolean) => {
    const saved = saveBackgroundMotion(enabled, storage);
    if (saved) setBackgroundMotionState(enabled);
    return saved;
  }, [storage]);

  const value = useMemo(
    () => ({
      preference,
      resolved,
      customTheme,
      themeAccentHex,
      themeProfile,
      backgroundPreferences,
      backgroundMotion,
      setBackgroundMotion,
      themeRevision,
      setTheme,
      setCustomTheme,
      resetCustomTheme,
      setThemeProfile,
      setThemeAccent,
      setBackgroundPreferences,
      userThemes,
      activeUserTheme,
      selectUserTheme,
      createUserTheme,
      manageCategory,
      installExtension,
      exportExtension,
      renameUserTheme,
      deleteUserTheme,
      customOverlay: baseCustomTheme,
      saveOverlayToActiveUserTheme,
    }),
    [backgroundMotion, setBackgroundMotion, baseCustomTheme, saveOverlayToActiveUserTheme, activeUserTheme, createUserTheme, manageCategory, installExtension, exportExtension, deleteUserTheme, renameUserTheme, selectUserTheme, userThemes, backgroundPreferences, customTheme, preference, resetCustomTheme, resolved, setBackgroundPreferences, setCustomTheme, setTheme, setThemeAccent, setThemeProfile, themeAccentHex, themeProfile, themeRevision],
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useOptionalTheme() {
  return useContext(ThemeContext);
}

export function useTheme(): ThemeContextValue {
  const value = useOptionalTheme();
  if (!value) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return value;
}
