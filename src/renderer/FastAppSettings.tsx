import { useEffect, useState } from "react";
import { AppSettingsNavigation } from "./AppSettingsNavigation";
import { AppSettingsWindow } from "./AppSettingsWindow";
import { GeneralSettingsPage } from "./GeneralSettingsPage";
import { APP_SETTINGS_CATEGORIES, type AppSettingsCategoryId } from "./app-settings-sections";
import { useLocale } from "./i18n";
import { MusicSettingsSlot } from "./music/MusicProvider";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import { useEscapeLayer } from "./escape-layer-stack";

export function FastAppSettings({ category, select, close, openPlugins, openLog, openNetwork, openExtensionReleases }: {
  category: AppSettingsCategoryId;
  select(category: AppSettingsCategoryId): void;
  close(): void;
  openPlugins(): void;
  openLog(): void;
  openNetwork(): void;
  openExtensionReleases(): void;
}) {
  const { locale, t } = useLocale();
  const definition = APP_SETTINGS_CATEGORIES.find(item => item.id === category)!;
  const [section, setSection] = useState<string>();
  useEffect(() => {
    if (!section) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(section);
      target?.scrollIntoView({ block: "nearest" });
      target?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
      setSection(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [section]);
  useDialogFocusTrap(true);
  useEscapeLayer(true, "app-dialog", close);
  return <AppSettingsWindow onClose={close}>
    <div className="app-settings-frame">
      <AppSettingsNavigation activeCategory={category} activePluginSettingsId={null} pluginSettingsEntries={[]}
        onSelectCategory={(next, sectionId) => { select(next); setSection(sectionId); }}
        onSelectPluginSettings={openPlugins} onOpenPluginSettingsRail={openPlugins} />
      <main aria-labelledby={`app-settings-tab-${category}`} className="app-settings-content" id={`app-settings-page-${category}`} role="tabpanel">
        <div className="app-settings-page-heading"><h3>{t(definition.labelKey)}</h3></div>
        {category === "general" ? <GeneralSettingsPage onOpenNetwork={openNetwork} onOpenAppLog={openLog} onOpenExtensionReleases={openExtensionReleases} /> :
          category === "music" ? <MusicSettingsSlot /> :
          <p className="app-settings-help-note" role="status">{locale === "zh-CN" ? "正在加载此页设置…" : "Loading settings…"}</p>}
      </main>
    </div>
  </AppSettingsWindow>;
}
