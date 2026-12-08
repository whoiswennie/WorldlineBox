import { type ReactNode, useMemo, useState } from "react";

import { AppSettingsNavigation } from "./AppSettingsNavigation";
import { useAppearanceAdjusting } from "./use-appearance-adjusting";
import {
  AiSettingsPage,
  AssetsSettingsPage,
  AppearanceSettingsPage,
  BrowseSettingsPage,
  GeneralSettingsPage,
} from "./AppSettingsPages";
import { McpSettingsPage } from "./McpSettingsPage";
import { AppSettingsShortcutsPage } from "./AppSettingsShortcutsPage";
import { PluginSettingsPage } from "./PluginSettingsPage";
import { PluginCommunityPage } from "./PluginCommunityPage";
import { SemanticSearchSettings } from "./SemanticSearchSettings";
import type { EmbeddingCatalogApi } from "./SemanticSearchSettings";
import { SyncSettingsPage, type SyncServerSettingsCallbacks } from "./SyncSettingsPage";
import {
  PluginSettingsDetailPage,
  usePluginSettingsNavEntries,
} from "./plugin-settings-detail";
import {
  APP_SETTINGS_CATEGORIES,
  type AppSettingsCategoryId,
} from "./app-settings-sections";
import type { AiUiPreferences } from "./ai-ui-preferences";
import type { CanvasPreferences, CanvasCaptionAlign } from "./canvas-preferences";
import { Icon } from "./Icons";
import { useT } from "./i18n";
import type { WorldlineBoxPluginManagerApi } from "../shared/plugin-manager-api";
import type { WorldlineBoxMcpSettingsApi } from "../shared/mcp";
import type { WorldlineBoxMobileAccessApi } from "../shared/mobile-access";
import { MobileAccessSettingsPage } from './MobileAccessSettingsPage';
import { AppSettingsWindow } from "./AppSettingsWindow";
import { MusicSettingsSlot } from './music/MusicProvider';
import { CaptureToolsSettingsPage } from './capture-tools/CaptureToolsSettingsPage';
import type { WorldlineBoxOnlineSettingsApi } from "../shared/network-settings";

export interface AppSettingsDialogProps {
  open: boolean;
  initiallyExpandPlugins?: boolean;
  activeCategory: AppSettingsCategoryId;
  onClose: () => void;
  onActiveCategoryChange: (category: AppSettingsCategoryId) => void;
  canvasPrefs: CanvasPreferences;
  onSetViewMode: (mode: CanvasPreferences["viewMode"]) => void;
  onSetCaptionAlign: (align: CanvasCaptionAlign) => void;
  onToggleField: (field: keyof CanvasPreferences["fields"]) => void;
  onToggleHoverAudioPlay: () => void;
  onToggleHoverVideoSound: () => void;
  audioPreviewPrefersCover: boolean;
  onAudioPreviewPrefersCoverChange: (preferCover: boolean) => void;
  bakeImageRotation: boolean;
  onBakeImageRotationChange: (bakeIntoFile: boolean) => void;
  aiUiPrefs: AiUiPreferences;
  aiConfigPanel: ReactNode;
  onToggleShowAiBadges: () => void;
  autoDetectImageSequences: boolean;
  imageSequenceDetectionEnabled: boolean;
  onToggleAutoDetectImageSequences: () => void;
  onToggleImageSequenceDetection: () => void;
  onOpenAppLog?: (logId?: string) => void;
  onOpenExtensionReleases?: () => void;
  onOpenLibraryAiSettings?: () => void;
  pluginApi?: WorldlineBoxPluginManagerApi;
  pluginContributionRefreshKey?: string | null;
  libraryId?: string;
  mcpApi?: WorldlineBoxMcpSettingsApi;
  mobileAccessApi?: WorldlineBoxMobileAccessApi;
  networkApi?: WorldlineBoxOnlineSettingsApi;
  syncServerCallbacks: SyncServerSettingsCallbacks;
  embeddingServicesApi?: EmbeddingCatalogApi;
  showCardSyncStatus: boolean;
  onShowCardSyncStatusChange: (checked: boolean) => void;
  showMissingLinkedFiles: boolean;
  onToggleShowMissingLinkedFiles: () => void;
  navArrowsOnApproach: boolean;
  onToggleNavArrowsOnApproach: () => void;
  videoTransportOnApproach: boolean;
  onToggleVideoTransportOnApproach: () => void;
}

/**
 * Consolidated application preferences. The category rail deliberately keeps
 * stable settings discoverable without turning direct-manipulation workspace
 * state (panel widths, tree expansion) into another configuration screen.
 */
export function AppSettingsDialog({
  open,
  initiallyExpandPlugins,
  activeCategory,
  onClose,
  onActiveCategoryChange,
  canvasPrefs,
  onSetViewMode,
  onSetCaptionAlign,
  onToggleField,
  onToggleHoverAudioPlay,
  onToggleHoverVideoSound,
  audioPreviewPrefersCover,
  onAudioPreviewPrefersCoverChange,
  bakeImageRotation,
  onBakeImageRotationChange,
  aiUiPrefs,
  aiConfigPanel,
  onToggleShowAiBadges,
  autoDetectImageSequences,
  imageSequenceDetectionEnabled,
  onToggleAutoDetectImageSequences,
  onToggleImageSequenceDetection,
  onOpenAppLog,
  onOpenExtensionReleases,
  onOpenLibraryAiSettings,
  pluginApi,
  pluginContributionRefreshKey,
  libraryId,
  embeddingServicesApi,
  mcpApi,
  mobileAccessApi,
  networkApi,
  syncServerCallbacks,
  showCardSyncStatus,
  onShowCardSyncStatusChange,
  showMissingLinkedFiles,
  onToggleShowMissingLinkedFiles,
  navArrowsOnApproach,
  onToggleNavArrowsOnApproach,
  videoTransportOnApproach,
  onToggleVideoTransportOnApproach,
}: AppSettingsDialogProps): ReactNode {
  const t = useT();
  const [pluginSettingsPluginId, setPluginSettingsPluginId] = useState<string | null>(null);
  const [showingCommunity, setShowingCommunity] = useState(false);
  const [communityPluginId, setCommunityPluginId] = useState<string | undefined>();
  const [communityDetailTitle, setCommunityDetailTitle] = useState<string | undefined>();
  const [pluginSettingsRefreshKey, setPluginSettingsRefreshKey] = useState(0);
  const pluginSettingsRefreshToken = `${pluginContributionRefreshKey ?? ''}:${pluginSettingsRefreshKey}`;
  const pluginSettingsEntries = usePluginSettingsNavEntries(
    pluginApi,
    libraryId,
    open ? pluginSettingsRefreshToken : null,
  );
  const activePluginEntry = useMemo(
    () => pluginSettingsEntries.find((entry) => entry.pluginId === pluginSettingsPluginId),
    [pluginSettingsEntries, pluginSettingsPluginId],
  );
  const activeCategoryDefinition = APP_SETTINGS_CATEGORIES.find(
    (category) => category.id === activeCategory,
  )!;
  const showingPluginSettings = pluginSettingsPluginId !== null;
  // Appearance-type pages preview live on the app (theme, radius, shadow, background).
  const [appearanceAdjusting, appearanceAdjustHandlers] = useAppearanceAdjusting(
    open && !showingPluginSettings && activeCategory === "appearance",
  );

  function selectCategory(category: AppSettingsCategoryId) {
    setPluginSettingsPluginId(null);
    setShowingCommunity(false);
    setCommunityPluginId(undefined);
    setCommunityDetailTitle(undefined);
    onActiveCategoryChange(category);
  }

  function openPluginSettings(pluginId: string) {
    setShowingCommunity(false);
    setCommunityPluginId(undefined);
    setCommunityDetailTitle(undefined);
    setPluginSettingsPluginId(pluginId);
    setPluginSettingsRefreshKey((value) => value + 1);
  }

  function openCommunity() {
    setPluginSettingsPluginId(null);
    setCommunityPluginId(undefined);
    setCommunityDetailTitle(undefined);
    setShowingCommunity(true);
  }

  if (!open) return null;

  return (
    <AppSettingsWindow onClose={onClose} appearanceAdjusting={appearanceAdjusting} backdropProps={appearanceAdjustHandlers}>
        <div className="app-settings-frame">
          <AppSettingsNavigation
            activeCategory={showingPluginSettings ? null : activeCategory}
            activePluginSettingsId={pluginSettingsPluginId}
            pluginSettingsEntries={pluginSettingsEntries}
            onSelectCategory={selectCategory}
            onSelectPluginSettings={openPluginSettings}
            initiallyExpandPlugins={initiallyExpandPlugins}
          />
          <main
            aria-labelledby={showingPluginSettings
              ? "app-settings-plugin-settings-heading"
              : showingCommunity
                ? "app-settings-plugin-community-heading"
                : `app-settings-tab-${activeCategory}`}
            className="app-settings-content"
            id={showingPluginSettings
              ? "app-settings-page-plugin-settings"
              : showingCommunity
                ? "app-settings-page-plugin-community"
                : `app-settings-page-${activeCategory}`}
            role="tabpanel"
          >
            <div className="app-settings-page-heading">
              {showingCommunity ? (
                <button
                  className="plugin-install-back"
                  onClick={() => {
                    if (communityPluginId !== undefined) {
                      setCommunityPluginId(undefined);
                      setCommunityDetailTitle(undefined);
                      return;
                    }
                    setShowingCommunity(false);
                  }}
                  type="button"
                >
                  <Icon name="chevron-left" size={14} />
                  {t("settings.pluginCommunityBack")}
                </button>
              ) : null}
              <h3 id={showingPluginSettings
                ? "app-settings-plugin-settings-heading"
                : showingCommunity
                  ? "app-settings-plugin-community-heading"
                  : undefined}
              >
                {showingPluginSettings
                  ? (activePluginEntry?.name ?? t("settings.categoryPluginSettings"))
                  : showingCommunity
                    ? (communityDetailTitle ?? t("settings.pluginCommunity"))
                    : t(activeCategoryDefinition.labelKey)}
              </h3>
              {showingCommunity && communityPluginId === undefined ? (
                <p>{t("settings.pluginCommunityHint")}</p>
              ) : null}
              {!showingPluginSettings && !showingCommunity && activeCategory === "ai" ? (
                <p className="app-settings-page-subtitle-action">
                  <span>{t("aiConfig.globalScopeShort")}</span>
                  {onOpenLibraryAiSettings ? (
                    <button
                      className="app-settings-inline-jump"
                      onClick={onOpenLibraryAiSettings}
                      type="button"
                    >
                      <span>{t("aiConfig.openLibraryAiSettings")}</span>
                      <Icon name="external-link" size={12} />
                    </button>
                  ) : null}
                </p>
              ) : null}
            </div>
            {showingPluginSettings && pluginSettingsPluginId !== null ? (
              <PluginSettingsDetailPage
                libraryId={libraryId}
                pluginApi={pluginApi}
                pluginId={pluginSettingsPluginId}
                pluginName={activePluginEntry?.name ?? pluginSettingsPluginId}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "general" ? (
              <GeneralSettingsPage
                onOpenAppLog={onOpenAppLog}
                onOpenExtensionReleases={onOpenExtensionReleases}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "assets" ? (
              <AssetsSettingsPage
                autoDetectImageSequences={autoDetectImageSequences}
                bakeImageRotation={bakeImageRotation}
                imageSequenceDetectionEnabled={imageSequenceDetectionEnabled}
                networkApi={networkApi}
                onBakeImageRotationChange={onBakeImageRotationChange}
                onToggleAutoDetectImageSequences={onToggleAutoDetectImageSequences}
                onToggleImageSequenceDetection={onToggleImageSequenceDetection}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "appearance" ? <AppearanceSettingsPage /> : null}
            {!showingPluginSettings && activeCategory === "shortcuts" ? (
              <AppSettingsShortcutsPage />
            ) : null}
            {!showingPluginSettings && activeCategory === "browse" ? (
              <BrowseSettingsPage
                canvasPrefs={canvasPrefs}
                onSetCaptionAlign={onSetCaptionAlign}
                onSetViewMode={onSetViewMode}
                onToggleField={onToggleField}
                onToggleHoverAudioPlay={onToggleHoverAudioPlay}
                onToggleHoverVideoSound={onToggleHoverVideoSound}
                audioPreviewPrefersCover={audioPreviewPrefersCover}
                navArrowsOnApproach={navArrowsOnApproach}
                onAudioPreviewPrefersCoverChange={onAudioPreviewPrefersCoverChange}
                onToggleNavArrowsOnApproach={onToggleNavArrowsOnApproach}
                onToggleShowMissingLinkedFiles={onToggleShowMissingLinkedFiles}
                onToggleVideoTransportOnApproach={onToggleVideoTransportOnApproach}
                showMissingLinkedFiles={showMissingLinkedFiles}
                videoTransportOnApproach={videoTransportOnApproach}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "ai" ? (
              <>
              <AiSettingsPage
                aiUiPrefs={aiUiPrefs}
                aiConfigPanel={aiConfigPanel}
                onToggleShowAiBadges={onToggleShowAiBadges}
              />
              <section className="global-model-local-section" aria-label={t('aiConfig.localModelsTitle')}>
                <div className="global-model-section-heading"><div><h4>{t('aiConfig.localModelsTitle')}</h4><p>{t('aiConfig.localModelsHint')}</p></div></div>
                <SemanticSearchSettings servicesApi={embeddingServicesApi} section="models" />
              </section>
              </>
            ) : null}
            {!showingPluginSettings && activeCategory === "semantic-search" ? (
              <SemanticSearchSettings
                section="search"
                libraryId={libraryId}
                servicesApi={embeddingServicesApi}
                onOpenDeviceSettings={() => onActiveCategoryChange('ai')}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "mcp" ? <McpSettingsPage api={mcpApi} onOpenAppLog={onOpenAppLog} /> : null}
            {!showingPluginSettings && activeCategory === "mobile-access" ? <MobileAccessSettingsPage api={mobileAccessApi} /> : null}
            {!showingPluginSettings && activeCategory === "music" ? <MusicSettingsSlot /> : null}
            {!showingPluginSettings && activeCategory === "capture-tools" ? <CaptureToolsSettingsPage /> : null}
            {!showingPluginSettings && !showingCommunity && activeCategory === "plugins" ? (
              <PluginSettingsPage
                api={pluginApi}
                libraryId={libraryId}
                onOpenCommunity={openCommunity}
                onOpenPluginSettings={openPluginSettings}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {showingCommunity ? (
              <PluginCommunityPage
                api={pluginApi}
                detailPluginId={communityPluginId}
                libraryId={libraryId}
                onDetailPluginIdChange={setCommunityPluginId}
                onDetailTitleChange={setCommunityDetailTitle}
                onInstalled={() => setPluginSettingsRefreshKey((value) => value + 1)}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "sync" ? (
              <SyncSettingsPage
                callbacks={syncServerCallbacks}
                onShowCardSyncStatusChange={onShowCardSyncStatusChange}
                showCardSyncStatus={showCardSyncStatus}
              />
            ) : null}
          </main>
        </div>
    </AppSettingsWindow>
  );
}
