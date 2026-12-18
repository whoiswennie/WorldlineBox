import { CUSTOM_THEME_OVERRIDE_TOKENS, customThemeOverridesSchema, type CustomThemeMode } from '../../shared/theme-extension';
import { z } from 'zod';

import type { ThemePreferencesStorage } from './theme-preferences';

/**
 * User theme contract v1.
 *
 * This is intentionally a color-only surface. Layout, geometry, typography,
 * elevation, and stacking tokens are not user-overridable through this API.
 */
export const CUSTOM_THEME_VERSION = 1 as const;
export const CUSTOM_THEME_PREF_KEY = 'worldlinebox.custom-theme.v1';

export {
  CUSTOM_THEME_COLOR_TOKENS, CUSTOM_THEME_ISLAND_TOKENS, CUSTOM_THEME_OVERRIDE_TOKENS, customThemeOverridesSchema,
  type CustomThemeColorToken, type CustomThemeIslandToken, type CustomThemeOverrideToken, type CustomThemeMode,
} from '../../shared/theme-extension';

/** Versioned persisted user theme. Each mode is a partial color-token map. */
export const customThemeSchema = z.strictObject({
  version: z.literal(CUSTOM_THEME_VERSION),
  light: customThemeOverridesSchema.default({}),
  dark: customThemeOverridesSchema.default({}),
});

export type CustomThemeOverrides = z.infer<typeof customThemeOverridesSchema>;
export type CustomTheme = z.infer<typeof customThemeSchema>;

export const DEFAULT_CUSTOM_THEME: CustomTheme = {
  version: CUSTOM_THEME_VERSION,
  light: {},
  dark: {},
};

function defaultCustomTheme(): CustomTheme {
  return {
    version: CUSTOM_THEME_VERSION,
    light: {},
    dark: {},
  };
}

function resolveStorage(
  storage?: ThemePreferencesStorage,
): ThemePreferencesStorage {
  if (storage) return storage;
  const localStorage = (globalThis as { localStorage?: ThemePreferencesStorage })
    .localStorage;
  if (!localStorage) {
    throw new Error(
      'CustomTheme: no storage provided and globalThis.localStorage is not available.',
    );
  }
  return localStorage;
}

export function loadCustomTheme(
  storage?: ThemePreferencesStorage,
): CustomTheme {
  const store = resolveStorage(storage);
  const raw = store.getItem(CUSTOM_THEME_PREF_KEY);
  if (!raw) return defaultCustomTheme();

  try {
    const parsed = customThemeSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : defaultCustomTheme();
  } catch {
    return defaultCustomTheme();
  }
}

export function saveCustomTheme(
  theme: CustomTheme,
  storage?: ThemePreferencesStorage,
): void {
  const store = resolveStorage(storage);
  const parsed = customThemeSchema.parse(theme);
  store.setItem(CUSTOM_THEME_PREF_KEY, JSON.stringify(parsed));
}

function clearAppliedCustomTheme(root: HTMLElement): void {
  for (const token of CUSTOM_THEME_OVERRIDE_TOKENS) {
    root.style.removeProperty(token);
  }
}

/**
 * Apply only the selected mode's overrides. Every managed token is removed
 * first, so switching modes cannot leave stale values behind.
 */
export function applyCustomTheme(
  theme: CustomTheme,
  mode: CustomThemeMode,
): void {
  const parsed = customThemeSchema.parse(theme);
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  if (!root) return;
  clearAppliedCustomTheme(root);

  for (const [token, value] of Object.entries(parsed[mode])) {
    if (value !== undefined) {
      root.style.setProperty(token, value);
    }
  }
}

/**
 * Remove all managed inline overrides and the persisted theme.
 *
 * The persisted key is removed through resolveStorage (like load/save), not
 * gated on the optional argument: callers that pass nothing (the default
 * localStorage) used to skip the removeItem and only clear inline styles, so
 * the overrides reappeared on the next load — the "clear button does nothing"
 * report.
 */
export function clearCustomTheme(storage?: ThemePreferencesStorage): void {
  try {
    resolveStorage(storage).removeItem(CUSTOM_THEME_PREF_KEY);
  } catch {
    // Storage failure is harmless; inline state is still cleared below.
  }
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  if (root) clearAppliedCustomTheme(root);
}
