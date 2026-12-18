import type { BoxColors } from '../../shared/box-appearance';
import type { CustomTheme } from './custom-theme';

export const PROFILE_LABELS = {
  worldlinebox: 'settings.themeProfileWorldlineBox',
  vscode: 'settings.themeProfileVscode',
  soft: 'settings.themeProfileSoft',
  'whale-fantasy': 'settings.themeProfileWhaleFantasy',
  'shuimo-danqing': 'settings.themeProfileShuimoDanqing',
  midnight: 'settings.themeProfileMidnight',
  mist: 'settings.themeProfileMist',
  sand: 'settings.themeProfileSand',
  forest: 'settings.themeProfileForest',
  indigo: 'settings.themeProfileIndigo',
  rose: 'settings.themeProfileRose',
  ocean: 'settings.themeProfileOcean',
  copper: 'settings.themeProfileCopper',
  ink: 'settings.themeProfileInk',
  lilac: 'settings.themeProfileLilac',
  citrus: 'settings.themeProfileCitrus',
  paper: 'settings.themeProfilePaper',
  slate: 'settings.themeProfileSlate',
  film: 'settings.themeProfileFilm',
  mono: 'settings.themeProfileMono',
  blush: 'settings.themeProfileBlush',
  olive: 'settings.themeProfileOlive',
  charcoal: 'settings.themeProfileCharcoal',
  silver: 'settings.themeProfileSilver',
  graphite: 'settings.themeProfileGraphite',
  smoke: 'settings.themeProfileSmoke',
  ash: 'settings.themeProfileAsh',
  notion: 'settings.themeProfileNotion',
  onedark: 'settings.themeProfileOnedark',
  code: 'settings.themeProfileCode',
  azure: 'settings.themeProfileAzure',
  teal: 'settings.themeProfileTeal',
  jade: 'settings.themeProfileJade',
  amber: 'settings.themeProfileAmber',
  orchid: 'settings.themeProfileOrchid',
  coral: 'settings.themeProfileCoral',
} as const;

/**
 * Twelve fields cover every surface the islands app paints; everything else
 * (hover/pressed/selected, focus rings, danger tints, accent hover…) is
 * derived. `sample` names the live surface read from the real app when the
 * field has no override, so the swatch always shows what is on screen.
 */
export const CUSTOM_THEME_EDITOR_FIELDS = [
  { key: 'window', token: '--ui-island-backdrop', labelKey: 'settings.customThemeWindow', sample: 'backdrop' },
  { key: 'pane', token: '--ui-surface-pane', labelKey: 'settings.customThemePane', sample: 'side' },
  { key: 'main', token: '--ui-island-canvas', labelKey: 'settings.customThemeMain', sample: 'canvas' },
  { key: 'card', token: '--ui-island-card', labelKey: 'settings.customThemeCard', sample: 'card' },
  { key: 'raised', token: '--ui-surface-raised', labelKey: 'settings.customThemeRaised', sample: null },
  { key: 'canvas', token: '--ui-surface-canvas', labelKey: 'settings.customThemeCanvas', sample: null },
  { key: 'border', token: '--ui-island-border', labelKey: 'settings.customThemeBorder', sample: 'border' },
  { key: 'primary', token: '--ui-content-primary', labelKey: 'settings.customThemePrimary', sample: null },
  { key: 'secondary', token: '--ui-content-secondary', labelKey: 'settings.customThemeSecondary', sample: null },
  { key: 'accent', token: '--ui-action-accent', labelKey: 'settings.customThemeAccent', sample: null },
  { key: 'accentSoft', token: '--ui-island-select', labelKey: 'settings.customThemeAccentSoft', sample: 'select' },
  { key: 'danger', token: '--ui-status-danger', labelKey: 'settings.customThemeDanger', sample: null },
] as const satisfies readonly { key: keyof BoxColors; token: string; labelKey: string; sample: string | null }[];

export function editThemeColors(overlay: CustomTheme, mode: 'light' | 'dark' | 'both', colors: BoxColors): CustomTheme {
  const next = { ...overlay };
  for (const tone of ['light', 'dark'] as const) {
    if (mode !== 'both' && mode !== tone) continue;
    const changes = { ...overlay[tone] };
    for (const { key, token } of CUSTOM_THEME_EDITOR_FIELDS) {
      const value = colors[key];
      if (!value) continue;
      changes[token] = value;
      // Selection wash and soft accent surfaces share one editor swatch.
      if (key === 'accentSoft') changes['--ui-action-accent-soft'] = value;
    }
    next[tone] = changes;
  }
  return next;
}
