import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { useT } from '../i18n';
import { Icon } from '../Icons';
import { ThemeLibrary, type PickerEntry } from './ThemeLibrary';
import { Select, Slider, Switch } from '../ui/primitives';
import { DSH_BACKGROUND_MEDIA, isAnimatedTheme } from './dsh-background-media';
import { BackgroundImagePanel } from './BackgroundImageControls';
import {
  BACKGROUND_DISPLAY_MODES,
  DEFAULT_BACKGROUND_OPACITY,
  isSafeBackgroundImageDataUrl,
  MIN_PANEL_OPACITY,
  type BackgroundDisplayMode,
} from './background-preferences';
import { compressBackgroundImage, formatBackgroundBytes } from './background-image-compression';
import { useTheme } from './ThemeProvider';
import {
  THEME_PROFILE_PRESETS,
  type ThemeProfileId,
} from './theme-profiles';
import {
  THEME_ACCENT_PRESETS,
  themeAccentPresetByHex,
} from './theme-accent-preferences';

import { PROFILE_LABELS } from './appearance-fields';
export { PROFILE_LABELS } from './appearance-fields';

const BACKGROUND_MODE_LABELS = {
  cover: 'settings.backgroundModeCover',
  fill: 'settings.backgroundModeFill',
  tile: 'settings.backgroundModeTile',
} as const;

function asPreviewStyle(
  profile: ThemeProfileId,
  resolved: 'light' | 'dark',
  overrides: Partial<Record<string, string | undefined>> = {},
): CSSProperties {
  const tokens = THEME_PROFILE_PRESETS[profile].tokens[resolved];
  const pick = (token: keyof typeof tokens) => overrides[token] ?? tokens[token];
  return {
    '--theme-preview-canvas': overrides['--ui-island-canvas'] ?? pick('--ui-surface-canvas'),
    '--theme-preview-pane': pick('--ui-surface-pane'),
    '--theme-preview-raised': overrides['--ui-island-card'] ?? pick('--ui-surface-raised'),
    '--theme-preview-accent': pick('--ui-action-accent'),
    '--theme-preview-text': pick('--ui-content-primary'),
  } as CSSProperties;
}

export function ThemeProfilePicker({ onEdit }: { onEdit: () => void }): ReactNode {
  return <ThemeLibrary onEdit={onEdit}>{(entries, view) => <ThemeGrid key={view} entries={entries} />}</ThemeLibrary>;
}

function ThemeGrid({ entries }: { entries: PickerEntry[] }): ReactNode {
  const t = useT();
  const {
    themeProfile,
    setThemeProfile,
    resolved,
    activeUserTheme,
    selectUserTheme,
    customTheme,
    customOverlay,
  } = useTheme();
  const hasOverlay = Object.values(customOverlay.light).some(Boolean)
    || Object.values(customOverlay.dark).some(Boolean);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const isSelected = (entry: PickerEntry) =>
    entry.kind === 'user'
      ? activeUserTheme?.id === entry.theme.id
      : !activeUserTheme && themeProfile.preset === entry.preset;
  const selectedIndex = Math.max(0, entries.findIndex(isSelected));
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = list.current, button = buttonRefs.current[selectedIndex];
    if (!root || !button) return;
    // A companion can switch to a card outside the two visible rows.
    // Move only the theme list, keeping the enclosing settings page in place.
    const bounds = root.getBoundingClientRect(), card = (button.parentElement ?? button).getBoundingClientRect();
    if (card.top < bounds.top) root.scrollTop += card.top - bounds.top - 3;
    else if (card.bottom > bounds.bottom) root.scrollTop += card.bottom - bounds.bottom + 3;
  }, [selectedIndex]);

  function select(entry: PickerEntry) {
    if (entry.kind === 'user') selectUserTheme(entry.theme.id);
    else setThemeProfile(entry.preset);
  }

  function moveSelection(index: number) {
    const nextIndex = (index + entries.length) % entries.length;
    select(entries[nextIndex]!);
    requestAnimationFrame(() => buttonRefs.current[nextIndex]?.focus());
  }

  return (
    <div
      aria-label={t('shell.theme')}
      ref={list}
      className="app-settings-theme-profiles"
      role="radiogroup"
    >
      {entries.map((entry, index) => {
        const selected = isSelected(entry);
        const label = entry.kind === 'user'
          ? entry.theme.name || t('settings.customThemeUntitled')
          : t(PROFILE_LABELS[entry.preset]);
        const style = entry.kind === 'user'
          ? asPreviewStyle(entry.theme.base, resolved, selected ? customTheme[resolved] : entry.theme[resolved])
          : asPreviewStyle(entry.preset, resolved);
        const base = entry.kind === 'preset' ? entry.preset : entry.theme.base;
        return (
          <div className="app-settings-theme-profile-cell" key={entry.key}>
          <button
            aria-checked={selected}
            className={`app-settings-theme-profile${selected ? ' is-active' : ''}${entry.kind === 'user' ? ' is-custom' : ''}`}
            data-theme-entry={entry.key}
            onClick={() => select(entry)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault();
                moveSelection(index + 1);
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault();
                moveSelection(index - 1);
              } else if (event.key === 'Home') {
                event.preventDefault();
                moveSelection(0);
              } else if (event.key === 'End') {
                event.preventDefault();
                moveSelection(entries.length - 1);
              }
            }}
            role="radio"
            style={style}
            tabIndex={index === selectedIndex ? 0 : -1}
            data-hover-tip={label}
            type="button"
            ref={(element) => {
              buttonRefs.current[index] = element;
            }}
          >
            <span aria-hidden="true" className="app-settings-theme-profile-preview">
              {isAnimatedTheme(base) ? <img alt="" className="app-settings-theme-profile-art" loading="lazy" src={DSH_BACKGROUND_MEDIA[base].poster} /> : null}
              <span className="app-settings-theme-profile-preview-sidebar" />
              <span className="app-settings-theme-profile-preview-content">
                <span className="app-settings-theme-profile-preview-line is-long" />
                <span className="app-settings-theme-profile-preview-line" />
                <span className="app-settings-theme-profile-preview-card" />
              </span>
            </span>
            <span className="app-settings-theme-profile-label">
              <span className="app-settings-theme-profile-name">{label}</span>
              {selected && hasOverlay ? (
                <span
                  aria-label={t('settings.customThemeModified')}
                  className="app-settings-theme-modified-badge"
                  role="img"
                  data-hover-tip={t('settings.customThemeModified')}
                >
                  <Icon name="settings" size={11} />
                </span>
              ) : null}
            </span>
          </button>
          {entry.kind === 'user' && entry.actions}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Quick accent choices. This is deliberately separate from the advanced
 * semantic color editor below: it changes only the action accent and can be
 * paired with any of the three theme profiles.
 */
export function ThemeAccentPicker(): ReactNode {
  const t = useT();
  const { setThemeAccent, themeAccentHex, customTheme, resolved } = useTheme();
  const [error, setError] = useState(false);
  const advancedAccent = customTheme[resolved]['--ui-action-accent'];
  const selectedPreset = themeAccentPresetByHex(
    advancedAccent ?? themeAccentHex,
  );

  return (
    <div className="app-settings-theme-accent">
      <div className="app-settings-row-copy">
        <strong>{t('settings.themeAccent')}</strong>
        <span>{t('settings.themeAccentHint')}</span>
      </div>
      <div
        aria-label={t('settings.themeAccent')}
        className="app-settings-theme-accent-swatches"
        role="radiogroup"
      >
        {THEME_ACCENT_PRESETS.map((preset) => {
          const selected = selectedPreset === preset.id;
          const label = t(preset.labelKey);
          return (
            <button
              aria-checked={selected}
              aria-label={label}
              className={`dimension-color-swatch app-settings-theme-accent-swatch${selected ? ' is-active' : ''}`}
              data-theme-accent={preset.id}
              key={preset.id}
              onClick={() => { try { setThemeAccent(preset.hex); setError(false); } catch { setError(true); } }}
              role="radio"
              style={{ background: preset.hex }}
              data-hover-tip={label}
              type="button"
            />
          );
        })}
      </div>
      {error && <span role="alert">{t('settings.extensionSaveError')}</span>}
    </div>
  );
}

/**
 * Light/dark/follow-system mode picker rendered as three round swatches.
 * The actual disc lives inside a larger hit target so the selected ring is
 * never clipped by the button box. Hovering shows the mode name.
 */
export function ThemeModePicker(): ReactNode {
  const t = useT();
  const { preference, setTheme } = useTheme();
  const MODES = [
    { value: 'light', label: t('shell.themeLight'), disc: 'light' },
    { value: 'dark', label: t('shell.themeDark'), disc: 'dark' },
    { value: 'system', label: t('shell.themeSystem'), disc: 'system' },
  ] as const;

  return (
    <div
      aria-label={t('settings.themeMode')}
      className="app-settings-theme-mode"
      role="radiogroup"
    >
      {MODES.map((mode) => (
        <button
          aria-checked={preference === mode.value}
          aria-label={mode.label}
          className={`app-settings-theme-mode-disc is-${mode.disc}${preference === mode.value ? ' is-active' : ''}`}
          key={mode.value}
          onClick={() => setTheme(mode.value)}
          role="radio"
          data-hover-tip={mode.label}
          type="button"
        >
          <span aria-hidden="true" className="app-settings-theme-mode-disc-surface" />
        </button>
      ))}
    </div>
  );
}

/** The current skin or personal image has one discoverable opacity control. */
export function BackgroundOpacitySettings(): ReactNode {
  const t = useT();
  const { backgroundPreferences, setBackgroundPreferences, themeProfile } = useTheme();
  const [error, setError] = useState(false);
  const personalImage = backgroundPreferences.imageDataUrl !== null;
  const illustratedTheme = isAnimatedTheme(themeProfile.preset);
  const available = personalImage || illustratedTheme;
  const opacity = personalImage ? backgroundPreferences.imageOpacity : backgroundPreferences.themeOpacity ?? DEFAULT_BACKGROUND_OPACITY;
  const label = t(personalImage ? 'settings.backgroundOpacity' : 'settings.skinOpacity');
  return <div className="app-settings-opacity-control app-settings-row app-settings-row-stack">
    <div className="app-settings-row-copy"><strong>{label}</strong><span>{t(available ? 'settings.skinOpacityHint' : 'settings.skinOpacityUnavailable')}</span></div>
    <Slider aria-label={label} disabled={!available || !backgroundPreferences.enabled} max={1} min={0} step={0.05}
      value={opacity} valueText={`${Math.round(opacity * 100)}%`} showValue
      onValueChange={value => { setError(!setBackgroundPreferences({ ...backgroundPreferences, ...(personalImage ? { imageOpacity: value } : { themeOpacity: value }) })); }} />
    {error && <p className="app-settings-background-error" role="alert">{t('settings.backgroundSaveError')}</p>}
  </div>;
}

export function BackgroundSettings(): ReactNode {
  const t = useT();
  const { backgroundPreferences, setBackgroundPreferences, themeProfile, backgroundMotion, setBackgroundMotion } = useTheme();
  const [error, setError] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  function update(next: Partial<typeof backgroundPreferences>) {
    setError(null);
    const saved = setBackgroundPreferences({ ...backgroundPreferences, ...next });
    if (!saved) setError(t('settings.backgroundSaveError'));
  }

  /**
   * Any raster file is accepted; oversized payloads are re-encoded in the
   * browser (downscale + WebP/JPEG ladder) instead of rejecting the file.
   */
  async function handleSelectFile(file: File) {
    setError(null);
    setNotices([]);
    if (!file.type.startsWith('image/')) {
      setError(t('settings.backgroundImageUnsupported'));
      return;
    }
    setBusy(true);
    try {
      const result = await compressBackgroundImage(file);
      if (!isSafeBackgroundImageDataUrl(result.dataUrl)) {
        setError(t('settings.backgroundImageUnsupported'));
        return;
      }
      const saved = setBackgroundPreferences({
        ...backgroundPreferences,
        imageDataUrl: result.dataUrl,
        enabled: true,
        imageSource: {
          fileName: file.name,
          width: result.width,
          height: result.height,
          originalBytes: result.originalBytes,
          encodedBytes: result.encodedBytes,
        },
      });
      if (!saved) {
        setError(t('settings.backgroundSaveError'));
        return;
      }
      if (result.compressed) {
        const notes = [
          t('settings.backgroundCompressedNote', {
            size: formatBackgroundBytes(result.encodedBytes),
            original: formatBackgroundBytes(result.originalBytes),
          }),
        ];
        if (result.animationLost) notes.push(t('settings.backgroundAnimatedNote'));
        setNotices(notes);
      }
    } catch {
      setError(t('settings.backgroundImageUnsupported'));
    } finally {
      setBusy(false);
    }
  }

  // Reference the real backdrop token set so the stage previews exactly what
  // the app shell renders (single source of truth in tokens.css).
  const previewStyle = {
    backgroundImage: 'var(--ui-backdrop-image, none)',
    backgroundPosition: 'var(--ui-backdrop-position, center)',
    backgroundRepeat: 'var(--ui-backdrop-repeat, no-repeat)',
    backgroundSize: 'var(--ui-backdrop-size, cover)',
  } satisfies CSSProperties;

  return (
    <div className="app-settings-background-settings">
      <div className="app-settings-row app-settings-background-enabled">
        <div className="app-settings-row-copy">
          <strong>{t('settings.backgroundEnabled')}</strong>
          <span>{t('settings.backgroundEnabledHint')}</span>
        </div>
        <Switch
          aria-label={t('settings.backgroundEnabled')}
          checked={backgroundPreferences.enabled}
          disabled={backgroundPreferences.imageDataUrl === null && !isAnimatedTheme(themeProfile.preset)}
          onCheckedChange={(checked) => update({ enabled: checked })}
        />
      </div>
      {isAnimatedTheme(themeProfile.preset) ? (
        <div className="app-settings-background-animation">
          <img alt={t(PROFILE_LABELS[themeProfile.preset])} src={DSH_BACKGROUND_MEDIA[themeProfile.preset].poster} />
          <Switch
            checked={backgroundMotion}
            description={t('settings.backgroundMotionHint')}
            label={t('settings.backgroundMotion')}
            onCheckedChange={(enabled) => {
              if (!setBackgroundMotion(enabled)) setError(t('settings.backgroundSaveError'));
            }}
          />
          {DSH_BACKGROUND_MEDIA[themeProfile.preset].clips.some(clip => 'volume' in clip) && (
            <Switch
              checked={backgroundPreferences.soundEnabled !== false}
              label={t('settings.backgroundSound')}
              onCheckedChange={soundEnabled => update({ soundEnabled })}
            />
          )}
          {backgroundPreferences.imageDataUrl !== null ? <p className="app-settings-background-animation-note">{t('settings.backgroundPersonalImagePriority')}</p> : null}
        </div>
      ) : null}
      <BackgroundImagePanel
        busy={busy}
        error={error}
        imageDataUrl={backgroundPreferences.imageDataUrl}
        imageSource={backgroundPreferences.imageSource}
        notices={notices}
        onRemove={() => update({ imageDataUrl: null, imageSource: null })}
        onSelectFile={(file) => void handleSelectFile(file)}
        previewStyle={previewStyle}
      />
      <div className="app-settings-background-row">
        <Select
          aria-label={t('settings.backgroundMode')}
          label={t('settings.backgroundMode')}
          onValueChange={(value) => update({ mode: value as BackgroundDisplayMode })}
          options={BACKGROUND_DISPLAY_MODES.map((mode) => ({
            value: mode,
            label: t(BACKGROUND_MODE_LABELS[mode]),
          }))}
          value={backgroundPreferences.mode}
        />
      </div>
      <div className="app-settings-row app-settings-background-main-panel">
        <div className="app-settings-row-copy">
          <strong>{t('settings.backgroundMainPanel')}</strong>
          <span>{t('settings.backgroundMainPanelHint')}</span>
        </div>
        <Switch
          aria-label={t('settings.backgroundMainPanel')}
          checked={backgroundPreferences.showInMainPanel}
          disabled={(backgroundPreferences.imageDataUrl === null && !isAnimatedTheme(themeProfile.preset)) || !backgroundPreferences.enabled}
          onCheckedChange={(checked) => update({ showInMainPanel: checked })}
        />
      </div>
      {backgroundPreferences.showInMainPanel && backgroundPreferences.enabled && (backgroundPreferences.imageDataUrl !== null || isAnimatedTheme(themeProfile.preset)) ? (
        <div className="app-settings-background-opacity app-settings-background-panel-opacity">
          <Slider
            aria-label={t('settings.backgroundPanelOpacity')}
            label={t('settings.backgroundPanelOpacity')}
            max={1}
            min={MIN_PANEL_OPACITY}
            onValueChange={(value) => update({ panelOpacity: value })}
            showValue
            step={0.02}
            value={backgroundPreferences.panelOpacity}
            valueText={`${Math.round(backgroundPreferences.panelOpacity * 100)}%`}
          />
        </div>
      ) : null}
    </div>
  );
}
