import { allowsSecondaryRequest } from "./runtime/secondary-window-policy";
import { createDomainAHostHandlers } from "../automation/handlers/domain-a-host-handlers";
import { createDomainBHostHandlers } from "../automation/handlers/domain-b-host-handlers";
import { createDomainCHostHandlers } from "../automation/handlers/domain-c-host-handlers";
import type { EmbeddingModelRuntime } from "./library-request/embedding-models";
import { WindowRouter } from "./window-router";
import { registerMultiWindowIpc } from "./runtime/multi-window-ipc";
import { createMainWindowCoordinator, type WorkspaceWindowRuntimeMeta } from "./runtime/window-coordinator";
import { broadcastToWorkspaceWindows, getVisibleWorkspaceWindows, isAuthorizedWindowSender } from "./runtime/runtime-context";
import { setApplicationMenuNewWindowFallback } from "./application-menu";
import { selectModelTextureFile, selectCustomCoverImageFile } from "./native-dialogs";
import { MODEL_TEXTURE_EXTENSIONS } from "../shared/model-materials";
import { registerModelTexturePath, resolveModelTexturePath } from "./model-material-texture-cache";
import type { WindowBounds } from "../shared/multi-window";
import { isLibraryNavigationTimingCommand, observeLibraryNavigationTiming } from '../shared/library-navigation-timing';
import { StartupWindow } from "./startup-window";
import { bindStartupHandoff } from "./startup-handoff";
import { isCurrentDocumentReload } from "./renderer-navigation";
import { DEFAULT_GLOBAL_LLM_CONFIG, resolveStoredLlmConfig } from "../shared/llm";
import path from "node:path";
import { DesktopInbox } from './companion-bot/desktop-inbox';
import { companionUnreadTotal, updateCompanionUnreadBadge } from './companion-bot/taskbar-unread';
import type { BotService } from './companion-bot/service';
import { startMobileGateway } from './companion-bot/mobile-gateway';
import { ComputerLink } from './companion-bot/computer-link';
import { CompanionGateway } from './companion-gateway/settings';
import { COMPANION_GATEWAY_CHANNEL, gatewayRequest } from '../shared/companion-gateway';
import { COMPUTER_CHANNEL, computerRequest } from '../shared/computer-link';
import { MobileAccessSettings } from './companion-bot/mobile-access-settings';
import { MobileAddressBook } from './companion-bot/mobile-address-book';
import { DeepSeekSpeech, speechText } from './companion-bot/deepseek-speech';
import { startMobileSsh } from './companion-bot/mobile-ssh';
import { advertiseMobileSsh, localAddresses, maintainPublicTunnel } from './companion-bot/mobile-routes';
import { discoverComputers } from './companion-bot/computer-discovery';
import { hasFixedMobilePublicEndpoint, startMobilePublicTunnel } from './companion-bot/mobile-public-tunnel';
import { MOBILE_ACCESS_CHANNEL, mobileSettingsRequest } from '../shared/mobile-access';
import { allowsDesktopMeeting, bindCallPetWindow, callPetFor, desktopMeetingActive, desktopPetMode, hasDesktopPet, markDesktopMeetingConnected, releaseDesktopMeeting, reserveDesktopMeeting } from './companion-bot/call-pet-window';
import { createBotDesktopCapture } from './companion-bot/desktop-capture';
import { registerBotPushToTalk } from './companion-bot/push-to-talk';
import { BOT_PUSH_TO_TALK_CHANNEL } from '../shared/companion-push-to-talk';
import type { SpeechFileSegment } from './local-speech-audio';
import { eraseLocalCallModel, importLocalCallModel, pruneLocalCallModelImports, readLocalCallModel, resetLocalCallModel, serveLocalCallModel } from './companion-bot/local-call-model';
import { CALL_MODEL_HOST } from '../shared/companion-call';
import type { BotDataCleanupService } from './companion-bot/data-cleanup';
import { BOT_INBOX_CHANNEL, BOT_CHANNEL, BOT_EVENT_CHANNEL, BOT_SPEECH_CHANNEL, BOT_SPEECH_EVENT_CHANNEL, botRequestSchema, botSpeechRequest } from '../shared/companion-bot';
import { forgetMeeting, forgetPresence, readPresenceResume, rememberPetMode, rememberPresence } from './companion-bot/presence-resume';
import { BOT_PRESENCE_RESUME_EVENT, BOT_MEDIA_CHANNEL,BOT_MEDIA_CLIPBOARD_CHANNEL,botMediaRequestSchema,type BotMediaResponse } from '../shared/companion-bot-media';
import type { BotMediaService } from './companion-bot/media-service';
import { LOCAL_SPEECH_CHANNEL, localSpeechRequestSchema, type LocalSpeechResponse } from '../shared/local-speech';
import { LocalSpeechService } from './local-speech-service';
import { presenceClipSheet, recognizePresenceAudio } from './companion-bot/presence-video';
import { botCanInspectConversation, botCanImportConversationMedia } from '../shared/companion-bot-access';
import { GlobalEmbeddingService, createManagedTextEmbeddingService } from './embedding-global-service';
import { EmbeddingDeviceCapabilityService } from './embedding-device-capability';
import { LocalTextEmbeddingInstaller } from './embedding-text-model-install';
import { createEmbeddingResourcePreparation } from './embedding-resource-preparation';
import { VcpEmbeddingGateway } from './vcp-embedding-gateway';
import type { DshLauncher } from './dsh/launcher';
import type { LauncherNetwork } from './dsh/launcher-network';
import { forkNetworkUtility } from './network-utility-process';
import { APPLICATION_NETWORK_REQUEST } from '../shared/application-network';
import type { MusicService } from './music/service';
import { bindDesktopLyricsWindow } from './music/lyrics-window';
import type { CaptureToolsService } from './capture-tools/service';
import { bindBilibiliPlayer } from './browser/bilibili-player';
import type { registerBrowserIpc as RegisterBrowserIpc } from './browser/service';
import { importCapturedFile } from './browser/import-staged';
import { parseLinkedVirtualFolderId } from '../shared/linked-folder-tree';
import { DSH_LAUNCHER_CHANNEL } from '../shared/dsh-launcher';
import { spawn } from "node:child_process";
import { freemem, tmpdir, totalmem } from "node:os";
import { randomUUID } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createWindowsInstallerCleanupInvocation } from "./windows-installer-cleanup";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";

import {
  app,
  BrowserWindow,
  Notification,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  nativeImage,
  webContents,
} from "electron";
import type { MessageBoxOptions, NativeImage, WebContents } from "electron";
// Local acceptance of the BAT entry uses an isolated profile and a loopback-only CDP port.
if (process.env.WORLDLINEBOX_E2E === '1') {
  const port = Number(process.env.WORLDLINEBOX_E2E_REMOTE_DEBUGGING_PORT);
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
    app.commandLine.appendSwitch('remote-debugging-port', String(port));
  }
}
import { resolveApplicationUserData } from "./application-user-data";

import {
  installApplicationMenu,
  setApplicationMenuCommandChecked,
  setApplicationMenuCommandEnabled,
  setApplicationMenuCommandLabel,
} from "./application-menu";
import { registerWindowsSender, applyDevAppIcon, applyWindowsTaskbarIcon, appIconImage, withAppWindowIcon } from "./app-icon";
import { mcpFullAccessConfirmationCopy } from "./mcp-full-access-confirmation-copy";
import { ArtifactPathCache } from "./artifact-path-cache";
import { SourcePathCache, type SourcePathResolution } from "./source-path-cache";
import {
  NativeAssetDragCache,
  startNativeAssetDrag,
} from "./native-asset-drag";
import { NativeAssetDragPrimeScheduler } from "./native-asset-drag-prime";
import {
  clearViewerVideoShortcutCapture,
  isViewerVideoShortcutContentsActive,
  setViewerVideoShortcutCaptureActive,
  viewerShortcutScopeForContents,
} from "./viewer-video-shortcut-capture";
import { forwardViewerVideoShortcut } from "./viewer-video-shortcut-forward";
import { forwardBrowseShortcut } from "./browse-shortcut-forward";
import {
  forwardApplicationShortcutToWindow,
  isWindowsApplicationShortcut,
  matchWindowsApplicationShortcut,
} from "./viewer-video-shortcut-menu";
import { matchBrowseKeyboardShortcut } from "../shared/browse-keyboard-shortcuts";
import { artifactProtocolMimeForExtension } from "../shared/media-formats";
import {
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
} from "../shared/window-edge-resize";
import {
  selectImportSources as selectImportSourcesDialog,
  selectLibraryDirectory,
  selectOpenFile,
  selectSavePath,
  selectOpenDirectory,
  selectPluginPackage,
  type NativeDialogHost,
} from "./native-dialogs";
import { executeLibraryMainCommand } from "./commands/library";
import { tryHandleLibraryOwnedRequest, tryBuildOpenRecentCommand } from "./library-request/library";
import {
  tryBuildIngestionCommand,
  maybeProbeImportSequences,
  tryHandleIngestionOwnedRequest,
  applyImportWorkerResult,
} from "./library-request/ingestion";
import {
  tryHandleSyncOwnedRequest,
  applySyncWorkerBindings,
  bindingNeedsRunAfterManual,
  runSyncProbeWithRetry,
  type SyncServerRecord,
  type SyncBindingRecord,
} from "./library-request/sync";
import { tryHandleAiOwnedRequest } from "./library-request/ai";
import { resolveEffectiveAiConfigForLibrary } from "./ai-library-resolution";
import {
  DEFAULT_LIBRARY_AI_SETTINGS,
  normalizeLibraryAiSettings,
  type LibraryAiModelConfig,
  type LibraryAiRulesConfig,
  type LibraryAiSettings,
} from "../shared/ai-library-settings";
import {
  recoverAiProfileTransaction as recoverAiProfileTransactionFromJournal,
  commitAiProfileTransaction as commitAiProfileTransactionToJournal,
  type AiProfileCredentialMutation,
  type AiProfileTransactionIo,
} from "./ai-profile-transaction";
import {
  runAiProfileMigrationStartup,
} from "./ai-profile-legacy-config";
import {
  activateAiProfile,
  AiProfileStorageError,
  captureAiConnectionSnapshot,
  createAiProfileId,
  deleteAiProfile,
  emptyAiProfileCatalog,
  AiProfileValidationError,
  isAiProfileId,
  legacyAiConnectionProfile,
  migrateAiProfileStorage,
  parseAiProfileCatalog,
  resolveAiCredential,
  saveAiConnectionProfile as saveAiProfileInCatalog,
  summarizeAiProfiles,
  type AiConnectionProfileDraft,
  type AiProfileCatalog,
} from "./ai-profile-store";
import type { AssetSummary } from "../shared/asset-types";
import { readAtomicJsonFile, writeAtomicJsonFile } from "./atomic-json-file";
import { quarantineUnreadableUserFile, readUserJsonFile } from "./unreadable-user-file";
import { tryHandleEmbeddingModelRequest } from "./library-request/embedding-models";
import { EmbeddingTestIndex } from "./embedding-test-index";
import { EmbeddingHttpIndex } from "./embedding-http-index";
import {
  inspectManagedEmbeddingInstall,
  resolveInstalledEmbeddingLayout,
} from "./embedding-install";
import {
  parseEmbeddingBindings,
  type EmbeddingLibraryBinding,
} from "./embedding-library-binding";
import {
  parseEmbeddingServiceCatalog,
  type EmbeddingServiceCatalog,
} from "./embedding-service-registry";
import type { EmbeddingModelCatalog } from "./embedding-model-catalog";
import { resolveEffectiveEmbeddingSelection } from "../shared/embedding/library-binding";
import { tryHandlePreviewOwnedRequest } from "./library-request/preview";
import { tryHandleMediaShellWorkerResult } from "./library-request/media-shell";
import { maybePrimeNativeDrag } from "./library-request/native-drag";
import { toRendererResult } from "./library-request/renderer-result";
import { tryHandleRelinkOwnedRequest, maybeRememberRelinkPreview } from "./library-request/relink";
import {
  prepareLibraryLifecycle,
  applyLibraryWorkerSideEffects,
  applyExternalLibrarySourceCleanup,
  mapBillfishInspectedDisplayName,
  applyLibraryRendererLifecycle,
  tryHandleRecoveryReport,
  maybeBeginLibraryDeleteFromDisk,
  applyLibraryReplacementAfterWorker,
  maybeDelayE2eTrash,
  externalSourceRootFromCommand,
} from "./library-request/lifecycle";
import { executeFolderMainCommand } from "./commands/folders";
import { executeAssetIngestionMainCommand } from "./commands/asset-ingestion";
import { executeLinkedFolderMainCommand } from "./commands/linked-folders";
import { executeIgnoreMainCommand } from "./commands/ignore";
import { executeTagMainCommand } from "./commands/tags";
import { executeCollectionMainCommand } from "./commands/collections";
import { executeAssetQueryMainCommand } from "./commands/asset-query";
import { executeBrowseSessionMainCommand } from "./commands/browse-session";
import { executeSmartCollectionMainCommand } from "./commands/smart-collections";
import { executeAssetMutationMainCommand } from "./commands/asset-mutations";
import { executeLibraryTransferMainCommand } from "./commands/library-transfer";
import { executeAiMainCommand } from "./commands/ai";
import { executeMediaJobMainCommand } from "./commands/media-jobs";
import { executeSyncMainCommand } from "./commands/sync";
import { executeMediaPathMainCommand } from "./commands/media-paths";
import {
  ExternalLibraryArchiveError,
  materializeExternalLibrarySource,
  sweepOrphanExternalLibraryStaging,
  type MaterializedExternalLibrarySource,
} from "./external-library-archive";
import {
  mapSystemLocaleToAppLocale,
  tryParseAppLocaleSync,
  type AppLocale,
} from "../shared/native-dialog-i18n";
import {
  createAppUpdateService,
  reapWindowsInstallerStaging,
  type AppUpdateService,
  type AppUpdateFetch,
} from './app-update-service';
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
} from '../shared/app-update';
import {
  applyStartupLoginItem,
  readStartupPreferences,
  startupPreferencesSnapshot as createStartupPreferencesSnapshot,
  startupPreferencesFilePath,
  writeStartupPreferences,
} from './startup-preferences-store';
import {
  NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_GET_CHANNEL,
  NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL,
  NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL,
  NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
  NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
} from '../shared/protocol/channels';
import { OnlineEmbedHostServer } from './online-embed-host';
import { extractOnlineLinkFromClipboard } from '../shared/online-assets';
import { currentNetworkEnvironment, getApplicationNetwork } from './application-network';
import { runApplicationNetworkRequest } from './application-network-request';
import { OnlineWebSettingsStore } from './online-web-settings-store';
import { DEFAULT_NETWORK_SETTINGS_SNAPSHOT } from '../shared/network-settings';
import { OnlineMediaService } from './online-media-service';
import { validateOnlineHttpUrl, isUnusableOnlinePageTitle } from '../shared/online-assets';
import {
  shouldHandleSecondaryLaunch,
  shouldShowMainWindowOnReady,
  type StartupPreferences,
  type StartupPreferencesSnapshot,
} from '../shared/startup-preferences';
import {
  readShortcutBindings,
  shortcutBindingsFilePath,
  writeShortcutBindings,
} from './shortcut-bindings-store';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  parseShortcutBindings,
  parseShortcutChord,
  shortcutPlatformFromProcess,
  withPlatformBindings,
  type ShortcutOverride,
} from '../shared/shortcut-bindings';
import { findShortcutAction } from '../shared/shortcut-catalog';
import { findCaptureShortcutConflict } from '../shared/capture-shortcut-conflicts';
import { DEFAULT_CAPTURE_TOOLS_SETTINGS } from '../shared/capture-tools';
import {
  findAllShortcutConflicts,
  validateShortcutBindings,
  validateShortcutChord,
  matchesActionShortcut,
} from '../shared/shortcut-resolution';
import type {
  ShortcutBindingsSetResult,
  ShortcutFileExportResult,
  ShortcutFileImportResult,
} from '../shared/shortcut-api';
import { resolveNativeDialogCopy } from '../shared/native-dialog-i18n';

import { popupEditContextMenu } from "./edit-context-menu";
import { assetClipboard, completeInternalClipboardMove, completeFileClipboardMove, pendingClipboardMoves, rememberClipboardMove, type FileClipboardSnapshot } from './asset-clipboard';
import {
  getLastWin32WrittenSnapshotIfUnchanged,
  readWin32ClipboardSequenceNumber,
} from './win32-file-clipboard';
import {
  createFileClipboardDeps,
  readFilePathsFromClipboard,
  readFileClipboard,
  writeFilePathsToClipboard,
} from "./file-clipboard";
import {
  createOpenWithDeps,
  openPathWithOtherApplication,
} from "./open-with";
import {
  bindWindowStateEvents,
  registerWindowControls,
} from "./window-controls";
import { sendToLiveWebContents } from "./web-contents-send";
import {
  bindRendererKeyboardFocusLogger,
  ensureRendererKeyboardFocus,
} from "./renderer-keyboard-focus";
import {
  createWindowsTray,
  type WindowsTrayController,
} from "./windows-tray";
import {
  ASSET_CHANGE_CHANNEL,
  ASSET_NATIVE_DRAG_CHANNEL,
  ASSET_NATIVE_DRAG_READINESS_CHANNEL,
  ASSET_NATIVE_DRAG_PRIME_CHANNEL,
  EXTENSION_SAVE_COMPLETED_CHANNEL,
  THUMBNAIL_CHANNEL,
  ACTIVE_CONTEXT_CHANNEL,
  APP_LOCALE_CHANNEL,
  LIBRARY_LIFECYCLE_CHANNEL,
  LIBRARY_CHANGED_CHANNEL,
  LIBRARY_REQUEST_CHANNEL,
  PROGRESS_CHANNEL,
  AI_PROGRESS_CHANNEL,
  AI_COMPLETED_CHANNEL,
  AI_CLEARED_CHANNEL,
  OPEN_EXTERNAL_URL_CHANNEL,
  APP_UPDATE_CHECK_CHANNEL,
  APP_UPDATE_INSTALL_CHANNEL,
  APP_UPDATE_CANCEL_CHANNEL,
  APP_UPDATE_PROGRESS_CHANNEL,
  STARTUP_PREFERENCES_GET_CHANNEL,
  STARTUP_PREFERENCES_SET_CHANNEL,
  SHORTCUT_BINDINGS_EXPORT_CHANNEL,
  SHORTCUT_BINDINGS_GET_CHANNEL,
  SHORTCUT_BINDINGS_IMPORT_CHANNEL,
  SHORTCUT_BINDINGS_SET_CHANNEL,
  REVEAL_APP_LOG_CHANNEL,
  READ_APP_LOG_CHANNEL,
  SHOW_EDIT_CONTEXT_MENU_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_OPEN_PLUGIN_VIEW_CHANNEL,
  SHELL_REVEAL_ASSET_CHANNEL,
  COMMAND_COMPLETED_CHANNEL,
  APPLICATION_MENU_ITEM_STATE_CHANNEL,
  LINKED_MISSING_VISIBILITY_CHANNEL,
  SHELL_SWIPE_CHANNEL,
  WINDOW_FOCUS_CHANNEL,
  NATIVE_EDIT_COPY_CHANNEL,
  NATIVE_EDIT_COMMAND_CHANNEL,
  CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
  CLIPBOARD_WRITE_TEXT_CHANNEL,
  PLUGIN_MANAGER_CHANNEL,
  PLUGIN_INSTALL_PROGRESS_CHANNEL,
  EMBEDDING_INSTALL_PROGRESS_CHANNEL,
  PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL,
  PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL,
  VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL,
  VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL,
  VIEWER_ESCAPE_REQUEST_CHANNEL,
  BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL,
  APPLICATION_SHORTCUTS_ENABLED_CHANNEL,
  DESKTOP_STATE_SYNC_CHANNEL,
  APPLICATION_MENU_COMMAND_CHANNEL,
  OFFSCREEN_THUMBNAIL_FRAME_CHANNEL,
  MCP_SETTINGS_REQUEST_CHANNEL,
  MCP_SETTINGS_EVENT_CHANNEL,
} from "../shared/protocol/channels";
import {
  createAutomationCommandGateway,
  type AutomationCommandGateway,
} from '../automation/command-gateway';
import { createDesktopUserStateStore } from './desktop-user-state-store';
import {
  PLUGIN_UI_DIALOG_PATCH_CHANNEL,
  PLUGIN_UI_DIALOG_REQUEST_CHANNEL,
  PLUGIN_UI_DIALOG_RESULT_CHANNEL,
  PLUGIN_UI_WIDGET_EVENT_CHANNEL,
  pluginUiDialogResultPayloadSchema,
  pluginUiWidgetEventPayloadSchema,
} from '../shared/plugin-ui-dialog-bridge';
import { resolveHostMediaBinaries } from './media-binary-env';
import { PluginHostCommandError } from '../shared/plugin-host-command-error';
import {
  APP_ASSET_HOST,
  createAppAssetResponse,
} from './app-assets';
import { AutomationLibraryWorkerAdapter } from './automation-worker-adapter';
import {
  createDesktopAutomationFilePlanApprovalHandler,
  type DesktopAutomationFilePlanSummary,
} from './automation-file-plan-approval';
import {
  AutomationExecutionJournal,
  AutomationLibraryContextError,
  createJsonFileAutomationExecutionStore,
  projectAutomationExecutionStatus,
} from './automation-execution-journal';
import { createJsonFileAutomationIdempotencyStore } from './automation-idempotency-store';
import { BotAssetManagerApp } from './companion-bot/asset-manager-app';
import { createAssetManagerAutomation, type AssetManagerAutomationRuntime } from './asset-manager-automation';
import { EmbeddedMcpServer, EmbeddedMcpServerError } from './embedded-mcp-server';
import { McpCredentialStoreError } from './mcp-client-credentials';
import { McpPermissionBroker } from './mcp-permission-broker';
import { McpPermissionPolicyStore } from './mcp-permission-policy-store';
import { McpOperationChallengeStore } from './mcp-operation-challenge';
import { CriticalConfirmationWindowManager } from './critical-confirmation-window';
import { RendererCriticalConfirmationBroker } from './critical-confirmation-prompt';
import {
  criticalConfirmationInitialFocusForOperation,
  criticalDiskDeleteConfirmLabel,
} from '../shared/critical-confirmation';
import {
  mcpSettingsRequestSchema,
  mcpSettingsResponseSchema,
  mcpSettingsSnapshotSchema,
  type McpSettingsRequest,
} from '../shared/mcp';
import { registerAutomationScriptIpc } from './automation-script-ipc';
import { AutomationScriptFileService } from './automation-script-file-service';
import {
  createJsonFileAutomationRecentScriptsStore,
  type AutomationRecentScriptsStore,
} from './automation-recent-scripts-store';
import { RendererMcpScriptApprovalBroker } from './mcp-script-approval-prompt';
import { MCP_SCRIPT_APPROVAL_DISMISSED_CHANNEL } from '../shared/mcp-script-approval';
import { createMainMcpScriptRunner } from './mcp-script-runner';
import { ScriptRuntimeSupervisor } from './script-runtime-supervisor';
import { PluginRuntimeSupervisor, type PluginRuntimeHostCommandHandler, type PluginRuntimeInputCaptureStartHandler, type PluginRuntimeJobControlHandler, type PluginRuntimeJobEnqueueHandler, type PluginRuntimeJobProgressHandler, type PluginRuntimeStorageHandler } from './plugin-runtime-supervisor';
import { normalizeAutomationAssetSearchInput } from './normalize-automation-asset-search-input';
import { PluginTrustedRuntimeSupervisor } from './plugin-trusted-runtime-supervisor';
import { PluginInputCaptureBroker } from '../shared/plugin-input-capture';
import {
  parsePluginInputCapturePublishPayload,
  parsePluginInputCaptureSystemModalPayload,
  type PluginInputCaptureSessionsPayload,
} from '../shared/plugin-input-capture-renderer';
import { PluginActivationCoordinator } from './plugin-activation-coordinator';
import { PluginJobScheduler } from './plugin-job-scheduler';
import { PluginProviderScheduler } from './plugin-provider-scheduler';
import { pluginTargetLibraryIdSchema } from '../plugins/plugin-commands';
import {
  PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
  pluginHostCommandRequiresBoundLibrary,
  resolvePluginHostCommandLibraryId,
} from '../plugins/plugin-host-command-target';
import { PluginStorageStore, PluginStorageStoreError } from './plugin-storage-store';
import { PluginSettingsStore } from './plugin-settings-store';
import { PluginMcpExposureStore } from './plugin-mcp-exposure-store';
import { PluginMcpToolProvider } from './plugin-mcp-tool-provider';
import { automationCapabilitiesFromPluginPermissions } from '../plugins/plugin-permission-capabilities';
import { createContributionRegistry } from '../plugins/plugin-contributions';
import { createPluginProviderRegistry } from '../plugins/plugin-providers';
import { pluginJobOwnerCanRetry, pluginJobOwnerMatches } from '../plugins/plugin-jobs';
import { loadOrCreatePluginDeviceId } from './plugin-device-identity';
import { createPluginPackageRequestHandler } from './plugin-package-ipc';
import { PluginCrashAttributionStore } from './plugin-crash-attribution-store';
import { PluginPackageManager } from './plugin-package-manager';
import {
  resolveBundledPluginsDirectory,
  seedBundledPlugins,
} from './bundled-plugins';
import { PluginCommunityCatalogStore } from './plugin-community-catalog-store';
import { PLUGIN_COMMUNITY_MEDIA_HOST } from '../plugins/plugin-community-readme';
import { PLUGIN_API_VERSION } from '../plugins/plugin-manifest';
import {
  createPluginDomainEvent,
  validatePluginCauseChain,
} from '../plugins/plugin-domain-events';
import type { AutomationExecutionContext } from '../automation/command-gateway';
import {
  AUTOMATION_API_VERSION,
  type AutomationCommandId,
  type AutomationSource,
} from '../automation/command-registry';
import {
  attachLinuxRoundedCorners,
  linuxRoundedWindowOptions,
  shouldUseLinuxRoundedCorners,
} from "./linux-window-corners";
import {
  shouldHideApplicationMenuBar,
  shouldUseFramelessTitleBar,
} from "../shared/window-controls";
import { matchViewerVideoLetterShortcut, viewerShortcutRepeatForward } from "../shared/viewer-video-shortcuts";
import {
  resolveOpenExternalUrlTarget,
  type OpenExternalUrlResult,
  type RevealAppLogResult,
} from "../shared/external-url";
import { parseReadAppLogRequest, type ReadAppLogResult } from "../shared/app-log";
import type { ShowEditContextMenuResult } from "../shared/edit-context-menu";
import {
  createPublicError,
  toPublicError,
} from "../shared/protocol/errors";
import {
  LibraryParentError,
} from "../worker/library-parent";
import {
  parseNativeAssetDragRequest,
  parseRendererRequest,
  tryParseActiveContext,
  type RendererRequest,
  type WorkerCommand,
} from "../shared/protocol/requests";
import {
  parseRendererLifecycleEvent,
  type RendererLifecycleEvent,
  type RendererResult,
  type WorkerResult,
  type AssetChangeEvent,
  parseAssetChangeEvent,
  type AssetImportedEvent,
  parseAssetImportedEvent,
  type LibraryChangedEvent,
  parseLibraryChangedEvent,
  type ExtensionSaveCompletedEvent,
  parseExtensionSaveCompletedEvent,
  type ProgressEvent,
  type AiProgressEvent,
  type AiAnalysisCompletedEvent,
  type AiContentClearedEvent,
  type ImageSequenceImportOffer,
  parseAiProgressEvent,
  parseAiAnalysisCompletedEvent,
  parseAiContentClearedEvent,
} from "../shared/protocol/responses";
import { LibraryWorkerClient, WorkerRequestTimeoutError } from "./worker-client";
import { prestartLibraryWorkerAfterWindowShown } from "./library-worker-startup";
import { performanceConsumerIdForWindow } from "../shared/performance-contract";
import { SyncAutoScheduler, type SyncBindingLike } from "./sync-auto-scheduler";
import { AppLogger } from "./app-logger";
import { chooseUniqueSessionLogPath, pruneSessionLogs } from "./session-log";
import {
  logRendererChildProcessGone,
  logRendererConsoleMessage,
  logRendererProcessGone,
  logRendererResponsive,
  logRendererUnresponsive,
} from "./renderer-diagnostics";
import { pickIsolatedWindowPlacement } from "./e2e-isolated-window";
import {
  clearActiveRecentLibrary,
  recentLibraryAutoOpenEnabled,
  readActiveLibraryPath,
  readRecentLibraryEntries,
  rememberRecentLibrary,
  removeRecentLibrary,
} from "./recent-libraries";
import {
  readPendingCleanupAsidePaths,
  writePendingCleanupAsidePaths,
} from "./pending-cleanup-store";
import { resolvePendingImportFrame } from "./pending-import-frame";
import { createFontSamplePage, resolveFontSampleRequest } from "./font-sample-page";
import {
  readExternalLibraryStagingRoots,
  writeExternalLibraryStagingRoots,
} from "./external-library-staging-store";
import { AiQueueScheduler } from "./ai-queue-scheduler";
import { normalizeAiAnalysisPreferences, parseAiAnalysisPreferences, type AiAnalysisPreferences } from "./ai-analysis-preferences";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
  type AiAnalysisSettings,
} from "../shared/ai-analysis-settings";
import {
  AI_ANALYSIS_QUEUE_BATCH_SIZE,
  DEFAULT_AI_ANALYSIS_CONCURRENCY,
} from "../shared/ai-concurrency";
import {
  DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
} from "../shared/ai-analysis-image";
import {
  DEFAULT_AI_RELIABILITY_SETTINGS,
  type AiReliabilitySettings,
} from "../shared/ai-reliability";
import {
  DEFAULT_AI_API_FORMAT,
  type AiApiFormat,
} from "../shared/ai-endpoints";
import { createArtifactResponse } from "./artifact-response";
import { PreviewCache } from "./preview-cache";
import {
  bindLibraryMediaReadSignal,
  beginLibraryDeleteMediaFence,
  endLibraryDeleteMediaFence,
  isLibraryMediaReadBlocked,
  unblockLibraryMediaReads,
} from "./library-media-reads";
import {
  createOffscreenThumbnailRenderer,
  packagedRendererOutDir,
  resolveOffscreenPageUrl,
  type OffscreenThumbnailRenderer,
} from "./offscreen-thumbnail-renderer";
import { renderDocumentThumbnail } from "./document-thumbnail-renderer";
import {
  clearModelThumbnailSourceAuthorizations,
  registerModelThumbnailSourceAuthorizations,
  resolveModelThumbnailSourceAuthorization,
} from "./model-thumbnail-source-cache";
import {
  createExtensionServer,
  reapExtensionUploadStaging,
  extensionCollectionSummaries,
  type ExtensionServer,
  type SaveIntent,
  type SaveIntentDisposition,
  type SaveOnlineIntent,
  type SaveUploadDisposition,
  type SaveUploadRequest,
  type ListFoldersDisposition,
  type ListCollectionsDisposition,
} from "./extension-server";
import { mapWorkerSaveFailure } from "./extension-save-disposition";
import {
  SegmentedSourceValidationError,
  SegmentedMediaTransferManager,
  type SegmentedMediaCommitInput,
} from "./segmented-media-transfer";
import {
  readExtensionBrowseFolderIds,
  recordExtensionBrowseFolder,
} from "./extension-recent-browse-folders";
import { resolveExtensionSaveRouting } from "./extension-save-context";
import { BROWSER_CAPTURE_OPEN_ASSETS } from '../shared/browser-capture';
import type { BrowserCaptureHooks, BrowserCaptureTargets } from './browser/capture-host';
import { captureLibraryWindowId } from './browser/capture-routing';
import { captureLinkedFolderOptions } from './browser/capture-folders';
import { RelinkPreviewStore } from "./relink-preview-store";
import {
  cleanupClipboardImage,
  cleanupStaleClipboardImages,
} from "./desktop-ingestion";
import { worldlineboxProtocolSchemes } from "./worldlinebox-protocol-privileges";
import { bindRendererEffects } from './renderer-effects';
import {
  parsePluginLibraryMediaRequest,
  parsePluginUiAssetRequestFromNavigation,
  rewritePluginUiHtmlAssetUrls,
  pluginUiMimeType,
} from "./plugin-ui-assets";

// Headless E2E hosts may expose no hardware WebGL implementation. Opt those
// tests into Chromium's explicitly acknowledged software path; production
// keeps the platform's normal GPU selection and never silently downgrades it.
// WORLDLINEBOX_SOFTWARE_GL=1 is the same explicit opt-in for users on GPU-less
// hosts (Linux VMs / remote desktops without a usable GL driver), so the 3D
// viewer and model thumbnails can render via SwiftShader. Off by default.
if (
  (process.env.WORLDLINEBOX_E2E === "1" &&
    process.env.WORLDLINEBOX_E2E_ENABLE_SWIFTSHADER === "1") ||
  process.env.WORLDLINEBOX_SOFTWARE_GL === "1"
) {
  app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
}

// Development and installed applications share the current user's profile.
// Only explicit test/multi-instance modes choose an isolated profile.
const applicationUserData = resolveApplicationUserData({
  appDataPath: app.getPath("appData"), tmpDirectory: tmpdir(), pid: process.pid, env: process.env,
});
mkdirSync(applicationUserData.userDataPath, { recursive: true });
app.setPath("userData", applicationUserData.userDataPath);
app.setPath("sessionData", applicationUserData.userDataPath);

// Only a development E2E fixture may redirect updater scratch directories.
if (!app.isPackaged && process.env.WORLDLINEBOX_E2E === "1" && process.env.WORLDLINEBOX_E2E_APP_UPDATE_FIXTURE === "1") {
  for (const [key, variable] of [["downloads", "WORLDLINEBOX_E2E_DOWNLOADS_PATH"], ["temp", "WORLDLINEBOX_E2E_TEMP_PATH"]] as const) {
    const configured = process.env[variable];
    if (configured && path.isAbsolute(configured)) { mkdirSync(configured, { recursive: true }); app.setPath(key, configured); }
  }
}

// Dev multi-instance (WorldlineBox-i6xg): isolate userData so SingletonLock / prefs
// do not collide. Prefer `npm run start:multi`. Do not open the same library
// for writes from two GUIs — SQLite write coordination is CLI/desktop lease
// territory (ADR-0021), not dual-GUI.
const allowMultiInstance = process.env.WORLDLINEBOX_ALLOW_MULTI_INSTANCE === "1";

// Before app.ready: stream privilege is required for seekable <video>/<audio>
// over worldlinebox:// Range responses (WorldlineBox-jh2).
protocol.registerSchemesAsPrivileged(worldlineboxProtocolSchemes());

// E2E（本地/CI）：虚拟化 runner 的 GPU 不可靠，白屏会让所有交互测试
// 超时（CI mac 上 69 个 E2E 全挂）。禁用硬件加速换取稳定渲染。
if (
  process.env.WORLDLINEBOX_E2E === "1" &&
  process.env.WORLDLINEBOX_E2E_ENABLE_SWIFTSHADER !== "1" &&
  process.env.WORLDLINEBOX_E2E_ENABLE_HARDWARE_GPU !== "1"
) {
  app.disableHardwareAcceleration();
}

app.enableSandbox();

const hasSingleInstanceLock = allowMultiInstance
  ? true
  : app.requestSingleInstanceLock();

let mainWindow: BrowserWindow | undefined;
let dshLauncher: DshLauncher | undefined;
let closeGlobalNetwork: (() => Promise<void>) | undefined;
let disposeGlobalNetworkIpc: (() => void) | undefined;
let browserService: ReturnType<typeof RegisterBrowserIpc> | undefined;
let captureToolsService: CaptureToolsService | undefined;
let musicService: MusicService | undefined;
let botService: BotService | undefined;
let botDataCleanup: BotDataCleanupService | undefined;
let localSpeechService: LocalSpeechService | undefined;
let botMediaService: Promise<BotMediaService> | undefined;
let creatingBotService: Promise<BotService> | undefined;
const viewerEscapeActiveContents = new Set<number>();
const viewerEscapeParentByGuestId = new Map<number, WebContents>();
const mainProcessSessionId = randomUUID();
/** Effective UI locale for native dialogs; synced from Renderer (WorldlineBox-bwb). */
let appLocale: AppLocale = "en";
let workerClient: LibraryWorkerClient | undefined;
let onlineWebSettings: OnlineWebSettingsStore | undefined;
let onlineMediaService: OnlineMediaService | undefined;
let onlineEmbedHost: OnlineEmbedHostServer | undefined;
let embeddingTestIndex: EmbeddingTestIndex | undefined;

const ONLINE_WEB_PARTITION = 'persist:worldlinebox-online-assets';
const onlineGuestIds = new Set<number>();

const DISPATCH_EMBEDDED_ESCAPE_SCRIPT = `(() => {
  const target = document.activeElement instanceof Element
    ? document.activeElement
    : document;
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    code: "Escape",
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented || event.cancelBubble;
})()`;

function requestViewerEscape(contents: WebContents): void {
  if (contents.isDestroyed()) return;
  contents.send(VIEWER_ESCAPE_REQUEST_CHANNEL, {});
}

async function dispatchEscapeToEmbeddedFrame(
  source: WebContents,
  viewerContents: WebContents,
  includeMainFrame: boolean,
): Promise<void> {
  const frame = source.focusedFrame;
  if (!frame) {
    requestViewerEscape(viewerContents);
    return;
  }
  if (
    !includeMainFrame &&
    frame.frameTreeNodeId === source.mainFrame.frameTreeNodeId
  ) {
    return;
  }
  try {
    const consumed = await frame.executeJavaScript(
      DISPATCH_EMBEDDED_ESCAPE_SCRIPT,
    );
    if (consumed !== true) requestViewerEscape(viewerContents);
  } catch {
    requestViewerEscape(viewerContents);
  }
}
let onlineWebSessionConfigured = false;
let preparedOnlineSession: Promise<Electron.Session> | undefined;

function prepareOnlineWebSession(): Promise<Electron.Session> {
  return preparedOnlineSession ??= (async () => {
    configureOnlineWebSession();
    const scope = session.fromPartition(ONLINE_WEB_PARTITION);
    await (await getApplicationNetwork()).attachSession(scope);
    return scope;
  })().catch(error => {
    preparedOnlineSession = undefined;
    throw error;
  });
}

function configureOnlineWebSession(): void {
  if (onlineWebSessionConfigured) return;
  onlineWebSessionConfigured = true;
  const webSession = session.fromPartition(ONLINE_WEB_PARTITION);
  webSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  webSession.setPermissionCheckHandler(() => false);
  webSession.on("will-download", event => event.preventDefault());
  const cleanUa = webSession
    .getUserAgent()
    .replace(/\s*Electron\/[^\s]+/gu, '')
    .replace(/\s*WorldlineBox\/[^\s]+/gu, '')
    .trim();
  if (cleanUa) {
    webSession.setUserAgent(cleanUa);
  }
  // Ensure direct Bilibili media CDN playback in Renderer `<video>` includes a valid Referer.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.bilivideo.com/*', '*://*.bilivideo.cn/*', '*://*.hdslb.com/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      const existingRef = headers.Referer ?? headers.referer;
      if (!existingRef || !existingRef.includes('bilibili.com')) {
        headers.Referer = 'https://www.bilibili.com/';
      }
      if (!headers.Origin && !headers.origin) {
        headers.Origin = 'https://www.bilibili.com';
      }
      if (cleanUa) {
        headers['User-Agent'] = cleanUa;
      }
      callback({ requestHeaders: headers });
    },
  );
}

function silenceOffscreenWebContents(win: BrowserWindow): void {
  try {
    win.webContents.setAudioMuted(true);
  } catch {
    // Ignore already destroyed webContents.
  }
}

async function captureOnlineWebpageOffscreenState(input: {
  url: string;
  width: number;
  height: number;
  captureScreenshot: boolean;
}): Promise<{
  png: Buffer | null;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  coverUrl?: string;
}> {
  const safeUrl = validateOnlineHttpUrl(input.url);
  if (!safeUrl) return { png: null };
  let win: BrowserWindow | null = null;
  try {
    await prepareOnlineWebSession();
    win = new BrowserWindow({
      useContentSize: true,
      width: input.width,
      height: input.height,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: ONLINE_WEB_PARTITION,
      },
    });
    silenceOffscreenWebContents(win);
    win.webContents.on('did-start-loading', () => {
      if (win && !win.isDestroyed()) silenceOffscreenWebContents(win);
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (!validateOnlineHttpUrl(targetUrl)) event.preventDefault();
    });
    await Promise.race([
      win.loadURL(safeUrl),
      new Promise<void>((_resolve, reject) =>
        setTimeout(() => reject(new Error('Online screenshot load timeout.')), 8_000),
      ),
    ]).catch(() => undefined);
    if (win.isDestroyed()) return { png: null };
    silenceOffscreenWebContents(win);

    // Allow client-side SPAs & JS visitor gates (e.g. Douyin, Weibo, ArtStation) time to hydrate document.title.
    for (let step = 0; step < 7; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, step === 0 ? 600 : 300));
      if (win.isDestroyed()) return { png: null };
      const currentTitle = win.webContents.getTitle().trim();
      if (currentTitle && !isUnusableOnlinePageTitle(currentTitle) && step >= 1) {
        break;
      }
    }
    if (win.isDestroyed()) return { png: null };
    silenceOffscreenWebContents(win);

    // Silence any auto-playing media before capturing so offscreen windows never leak audio.
    const meta = await win.webContents
      .executeJavaScript(
        `(() => {
          try {
            document.querySelectorAll('video,audio').forEach((el) => {
              try { el.muted = true; el.pause(); } catch {}
            });
          } catch {}
          const pick = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() || undefined;
          return {
            pageTitle: (document.title || '').trim() || undefined,
            ogTitle: pick('meta[property="og:title"]') || pick('meta[name="twitter:title"]'),
            description: pick('meta[property="og:description"]') || pick('meta[name="description"]'),
            coverUrl: pick('meta[property="og:image"]') || pick('meta[property="og:image:secure_url"]') || pick('meta[name="twitter:image"]'),
          };
        })()`,
        true,
      )
      .catch(() => ({})) as {
        pageTitle?: string;
        ogTitle?: string;
        description?: string;
        coverUrl?: string;
      };

    let png: Buffer | null = null;
    if (input.captureScreenshot && !win.isDestroyed()) {
      const image = await win.webContents.capturePage();
      if (!image.isEmpty()) {
        const encoded = image.toPNG();
        if (encoded.byteLength > 0) png = encoded;
      }
    }

    return {
      png,
      ...(meta.pageTitle ? { pageTitle: meta.pageTitle } : {}),
      ...(meta.ogTitle ? { ogTitle: meta.ogTitle } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.coverUrl ? { coverUrl: meta.coverUrl } : {}),
    };
  } catch {
    return { png: null };
  } finally {
    if (win && !win.isDestroyed()) {
      silenceOffscreenWebContents(win);
      win.destroy();
    }
  }
}

async function captureOnlineWebpageOffscreenScreenshot(input: {
  url: string;
  width: number;
  height: number;
}): Promise<Buffer | null> {
  const result = await captureOnlineWebpageOffscreenState({
    ...input,
    captureScreenshot: true,
  });
  return result.png;
}

async function captureOnlineWebpageOffscreenMetadata(input: {
  url: string;
}): Promise<{
  png?: Buffer | null;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  coverUrl?: string;
} | null> {
  const result = await captureOnlineWebpageOffscreenState({
    url: input.url,
    width: 1280,
    height: 800,
    captureScreenshot: true,
  });
  if (!result.png && !result.pageTitle && !result.ogTitle && !result.description && !result.coverUrl) {
    return null;
  }
  return {
    ...(result.png ? { png: result.png } : {}),
    ...(result.pageTitle ? { pageTitle: result.pageTitle } : {}),
    ...(result.ogTitle ? { ogTitle: result.ogTitle } : {}),
    ...(result.description ? { description: result.description } : {}),
    ...(result.coverUrl ? { coverUrl: result.coverUrl } : {}),
  };
}

function ensureOnlineWebSettings(): OnlineWebSettingsStore {
  return onlineWebSettings ??= new OnlineWebSettingsStore(app.getPath('userData'), error => {
    logger?.error('online.web-settings', error);
  });
}

function ensureOnlineMediaService(): OnlineMediaService {
  if (onlineMediaService) return onlineMediaService;
  onlineMediaService = new OnlineMediaService({
    fetchImpl: async (input, init) => {
      const scope = await prepareOnlineWebSession();
      return scope.fetch(input instanceof URL ? input.href : input, { ...init, credentials: 'omit' });
    },
    captureWebpageScreenshot: captureOnlineWebpageOffscreenScreenshot,
    captureWebpageMetadata: captureOnlineWebpageOffscreenMetadata,
    onError: (scope, error) => {
      logger?.error(scope, error);
    },
  });
  return onlineMediaService;
}
let embeddingHttpIndex: EmbeddingHttpIndex | undefined;
let globalEmbeddingService: GlobalEmbeddingService | undefined;
let embeddingDeviceCapability: EmbeddingDeviceCapabilityService | undefined;
let vcpEmbeddingGateway: VcpEmbeddingGateway | undefined;
let localTextEmbeddingInstaller: LocalTextEmbeddingInstaller | undefined;
function textEmbeddingInstaller(): LocalTextEmbeddingInstaller {
  return localTextEmbeddingInstaller ??= new LocalTextEmbeddingInstaller({ userDataPath: app.getPath('userData'),
    bundleDirectory: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), 'embedding-models'),
    onVerification: timing => logger?.info('embedding.resources.verify', 'Bundled embedding resource verification finished.', timing) });
}
const prepareBundledEmbedding = createEmbeddingResourcePreparation(async () => {
  const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
  await textEmbeddingInstaller().seedBundledPackage(path.join(root, 'embedding-models'));
});

function globalEmbedding(): GlobalEmbeddingService {
  if (globalEmbeddingService) return globalEmbeddingService;
  globalEmbeddingService = new GlobalEmbeddingService({
    userDataPath: app.getPath('userData'),
    bundleDirectory: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), 'embedding-models'),
    ...(process.platform === 'win32' ? { koffiPath: createRequire(path.join(app.getAppPath(), 'package.json')).resolve('koffi') } : {}),
    ensureDeviceCapability: signal => embeddingDevice().ensureSupported(signal),
    devicePreference: () => embeddingDevice().snapshot(),
    onTiming: timing => logger?.info('embedding.runtime.phase', 'Embedding runtime phase finished.', timing),
  });
  globalEmbeddingService.subscribeInvalidation(() => botService?.embeddingChanged());
  return globalEmbeddingService;
}

function embeddingDevice(): EmbeddingDeviceCapabilityService {
  return embeddingDeviceCapability ??= new EmbeddingDeviceCapabilityService({
    userDataPath: app.getPath('userData'),
    bundleDirectory: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), 'embedding-models'),
    ...(process.platform === 'win32' ? { koffiPath: createRequire(path.join(app.getAppPath(), 'package.json')).resolve('koffi') } : {}),
  });
}

async function vcpEmbeddingConfiguration() {
  // Verify executable/model resources before inference, without making a chat
  // history read wait for a complete multi-gigabyte resource audit.
  await prepareBundledEmbedding();
  const provider = globalEmbedding();
  const profile = await provider.resolveProfile();
  vcpEmbeddingGateway ??= new VcpEmbeddingGateway(provider);
  return vcpEmbeddingGateway.configuration(profile.selectionId, profile);
}

function embeddingIndex(): EmbeddingTestIndex {
  embeddingTestIndex ??= new EmbeddingTestIndex({
    ensureDeviceCapability: signal => embeddingDevice().ensureSupported(signal),
    devicePreference: () => embeddingDevice().snapshot(),
    configDirectories: [process.cwd(), app.getAppPath()],
    ...(process.platform === "win32"
      ? { koffiPath: createRequire(path.join(app.getAppPath(), "package.json")).resolve("koffi") }
      : {}),
    requestWorker: (command) => {
      if (!workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
      return workerClient.request(command);
    },
    installedLayout: (modelId) => resolveInstalledEmbeddingLayout(inspectManagedEmbeddingInstall(app.getPath("userData"), path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), 'embedding-models')), modelId),
    resolveMediaBinaries: resolveHostMediaBinaries,
  });
  return embeddingTestIndex;
}

function embeddingHttp(): EmbeddingHttpIndex {
  embeddingHttpIndex ??= new EmbeddingHttpIndex({
    requestWorker: (command) => {
      if (!workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
      return workerClient.request(command);
    },
    loadService: (id) => (id !== 'embeddinggemma-2-compact' ? createManagedTextEmbeddingService(id, app.getPath('userData')) : null)
      ?? parseEmbeddingServiceCatalog(readEmbeddingServices()).services.find((service) => service.id === id) ?? null,
    embed: (texts, input) => globalEmbedding().embed(texts, input),
    readKey: readEmbeddingServiceKey,
    isLibraryEnabled: (libraryId, serviceId) => {
      const binding = readEmbeddingBindings()[libraryId];
      // Renderer selects the global default when the library inherits settings.
      // Main does not own that preference; an absent per-library binding must
      // therefore allow the already-routed service request.
      if (!binding) return true;
      const defaultModelId = 'embeddinggemma-2-compact';
      return resolveEffectiveEmbeddingSelection({
        globalEnabled: true,
        defaultModelId,
        libraryBinding: binding,
      }) === serviceId;
    },
  });
  return embeddingHttpIndex;
}
/** 自动同步调度器（WorldlineBox-bfsb 后续），随 Worker 生命周期启停。 */
let syncAutoScheduler: SyncAutoScheduler | undefined;
const manualSyncRuns = new Map<string, {
  count: number;
  serverId: string;
  directoryName?: string;
  savedBindingDuringRun: boolean;
}>();
type ArtifactPathBatchWaiter = {
  artifactId: string;
  generation: number;
  resolve: (absolutePath: string) => void;
  reject: (error: Error) => void;
};
const artifactPathBatches = new Map<string, ArtifactPathBatchWaiter[]>();
const artifactPathCache = new ArtifactPathCache(4_096);

function clearArtifactPathCache(libraryId?: string): void {
  if (libraryId === undefined) {
    artifactPathCache.clear();
    return;
  }
  artifactPathCache.clearLibrary(libraryId);
}

function evictArtifactPathCache(libraryId: string): void {
  // An async path batch may have started before this asset change. Fence its
  // completion as well as evicting existing entries, or stale paths reappear.
  artifactPathCache.clearLibrary(libraryId);
}

function cancelArtifactPathBatches(libraryId: string): void {
  const prefix = `${libraryId}\u0000`;
  const error = new Error('Library closed before artifact path resolution completed.');
  for (const [key, waiters] of artifactPathBatches) {
    if (!key.startsWith(prefix)) continue;
    artifactPathBatches.delete(key);
    for (const waiter of waiters) waiter.reject(error);
  }
}

function resolveArtifactPathBatched(
  libraryId: string,
  artifactId: string,
  usage: "preview" | "proxy",
): Promise<string> {
  const generation = artifactPathCache.generation(libraryId);
  const cached = artifactPathCache.get(libraryId, artifactId, usage, generation);
  if (cached !== undefined) {
    // A lookup hit is also a use: keep hot viewport artifacts at the MRU end
    // of the bounded cache instead of evicting them after unrelated pages.
    return Promise.resolve(cached);
  }
  // Keep requests from different library generations in separate batches. A
  // reopen can happen while the 2ms coalescing window is still pending.
  const key = `${libraryId}\u0000${usage}\u0000${generation}`;
  return new Promise<string>((resolve, reject) => {
    const batch = artifactPathBatches.get(key) ?? [];
    batch.push({ artifactId, generation, resolve, reject });
    artifactPathBatches.set(key, batch);
    if (batch.length > 1) return;
    setTimeout(() => {
      const pending = artifactPathBatches.get(key) ?? [];
      artifactPathBatches.delete(key);
      const client = workerClient;
      if (!client) {
        const error = new Error("Library Worker is unavailable.");
        for (const waiter of pending) waiter.reject(error);
        return;
      }
      void (async () => {
        for (let index = 0; index < pending.length; index += 500) {
          const chunk = pending.slice(index, index + 500);
          const requestGeneration = chunk[0]?.generation ?? generation;
          try {
            const result = await client.request({
              type: "media.get-artifact-paths",
              libraryId,
              artifactIds: chunk.map((waiter) => waiter.artifactId),
              usage,
            });
            if (!result.ok || result.type !== "media.artifact-paths") {
              throw new Error("Artifact path batch lookup failed.");
            }
            const paths = new Map(
              result.entries.map((entry) => [entry.artifactId, entry.absolutePath]),
            );
            for (const waiter of chunk) {
              const absolutePath = paths.get(waiter.artifactId);
              if (
                absolutePath &&
                artifactPathCache.generation(libraryId) === requestGeneration
              ) {
                artifactPathCache.set(
                  libraryId,
                  waiter.artifactId,
                  usage,
                  absolutePath,
                  requestGeneration,
                );
                waiter.resolve(absolutePath);
              } else if (absolutePath) {
                waiter.reject(new Error("Artifact path resolution became stale."));
              } else {
                artifactPathCache.invalidateArtifact(libraryId, waiter.artifactId, usage);
                waiter.reject(new Error("Artifact was absent from path batch."));
              }
            }
          } catch (error) {
            const failure = error instanceof Error ? error : new Error(String(error));
            for (const waiter of chunk) waiter.reject(failure);
          }
        }
      })();
    }, 2);
  });
}
const nativeAssetDragCache = new NativeAssetDragCache();
const lastVisibleDragAssetIds = new Map<string, string[]>();
/**
 * WorldlineBox-8ee170: every media completion enqueues here instead of issuing its
 * own Worker request, so a 2,000-job wave cannot become 2,000 background
 * requests competing with the queue that produced them.
 */
const nativeAssetDragPrimer = new NativeAssetDragPrimeScheduler({
  fetchEntries: async (libraryId, assetIds) => {
    if (!workerClient) return null;
    try {
      const result = await workerClient.request({
        type: "media.get-asset-drag-infos",
        libraryId,
        assetIds: [...assetIds],
      });
      return result.ok && result.type === "media.asset-drag-infos" ? result.entries : null;
    } catch (error) {
      logger?.info("main.native-asset-drag-cache", "Could not preheat native drag entries.", {
        libraryId,
        assetCount: assetIds.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  },
  applyEntries: (libraryId, entries, mode) => {
    if (mode === "replace") {
      nativeAssetDragCache.replace(libraryId, entries as Parameters<NativeAssetDragCache["replace"]>[1]);
    } else {
      nativeAssetDragCache.upsert(libraryId, entries as Parameters<NativeAssetDragCache["upsert"]>[1]);
    }
    for (const dragWindow of windowRouter.windows()) {
      if (mode === "replace") {
        dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
          type: "clear", libraryId,
        });
      }
      dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
        type: "ready", libraryId,
        assetIds: (entries as Parameters<NativeAssetDragCache["upsert"]>[1])
          .map((entry) => entry.assetId),
      });
    }
  },
});

function clearNativeAssetDragCache(libraryId: string): void {
  lastVisibleDragAssetIds.delete(libraryId);
  nativeAssetDragCache.clear(libraryId);
  nativeAssetDragPrimer.invalidate(libraryId);
  for (const dragWindow of windowRouter.windows()) {
    dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
      type: "clear", libraryId,
    });
  }
}
/**
 * WorldlineBox-1e3d4f: Chromium never persists custom-protocol responses on disk,
 * so every session re-reads preview bytes from (possibly remote) origin.
 * Mirror served image previews into userData and serve later sessions from
 * there. Image mimes only — video proxies/posters would thrash the budget
 * with Range-streamed large files.
 */
let previewCache: PreviewCache | undefined;
function initializePreviewCache(): void {
  if (process.env.WORLDLINEBOX_PREVIEW_CACHE_DISABLED === "1") return;
  // E2E suites manipulate artifact files and rows directly; a mirror would
  // serve phantom bytes. Probes that verify the cache opt in explicitly.
  if (process.env.WORLDLINEBOX_E2E === "1" && process.env.WORLDLINEBOX_PREVIEW_CACHE_FORCE !== "1") {
    return;
  }
  const budgetBytes = Number(process.env.WORLDLINEBOX_PREVIEW_CACHE_BUDGET_BYTES ?? "");
  const cacheLogEnabled = process.env.WORLDLINEBOX_PREVIEW_CACHE_LOG === "1";
  previewCache = new PreviewCache({
    rootDir: path.join(app.getPath("userData"), "preview-cache"),
    budgetBytes: Number.isFinite(budgetBytes) && budgetBytes > 0 ? budgetBytes : 2 * 1024 * 1024 * 1024,
    onEvent: cacheLogEnabled
      ? (event) => logger?.info("preview-cache", `${event.kind} ${event.libraryId} ${event.artifactId}${event.detail ? ` ${event.detail}` : ""}`)
      : undefined,
  });
  void previewCache.evictToBudget();
}
/** Slice E: shared offscreen window that renders model thumbnails (WorldlineBox-hnmg). */
let offscreenThumbnailRenderer: OffscreenThumbnailRenderer | undefined;
let quitAfterShutdown = false;
let applicationClosing = false;
let applicationQuitting = false;
let applicationShutdownPromise: Promise<void> | null = null;
let updateHandoff = false;
let startupComplete = false;
let startupWindow: StartupWindow | undefined;
const UPDATE_HANDOFF_EXIT_MS = 8_000;
let logger: AppLogger | undefined;
const VIEWER_TIMING_LOG = process.env.WORLDLINEBOX_VIEWER_TIMING_LOG === "1";
let appLogPath: string | undefined;
let appUpdateService: AppUpdateService | undefined;
let automationExecutionJournal: AutomationExecutionJournal | undefined;
let embeddedMcpServer: EmbeddedMcpServer | undefined;
const companionAssetManagerApp = new BotAssetManagerApp(() => embeddedMcpServer);
let embeddedMcpInitializationFailure: McpCredentialStoreError | undefined;
let automationCommandGateway: AutomationCommandGateway | undefined;
let mcpPermissionPolicyStore: McpPermissionPolicyStore | undefined;
let mcpOperationChallengeStore: McpOperationChallengeStore | undefined;
let mcpPermissionBroker: McpPermissionBroker | undefined;
let criticalConfirmationWindowManager: CriticalConfirmationWindowManager | undefined;
let criticalConfirmationBroker: RendererCriticalConfirmationBroker | undefined;
let mcpScriptApprovalBroker: RendererMcpScriptApprovalBroker | undefined;
let scriptRuntimeSupervisor: ScriptRuntimeSupervisor | undefined;
let pluginRuntimeSupervisor: PluginRuntimeSupervisor | undefined;
let pluginTrustedRuntimeSupervisor: PluginTrustedRuntimeSupervisor | undefined;
let pluginInputCaptureBroker: PluginInputCaptureBroker | undefined;
let pluginInputCaptureFlushTimer: NodeJS.Timeout | undefined;
let pluginActivationCoordinator: PluginActivationCoordinator | undefined;
let pluginJobScheduler: PluginJobScheduler | undefined;
let pluginProviderScheduler: PluginProviderScheduler | undefined;
let automationScriptFiles: AutomationScriptFileService | undefined;
let automationRecentScripts: AutomationRecentScriptsStore | undefined;
let pluginPackageManager: PluginPackageManager | undefined;
let pluginCommunityCatalogStore: PluginCommunityCatalogStore | undefined;
let pluginMcpToolProvider: PluginMcpToolProvider | undefined;

const fetchApplicationNetwork: typeof fetch = async (input, init) => {
  await getApplicationNetwork();
  return session.defaultSession.fetch(input instanceof URL ? input.href : input, init);
};

function ensurePluginCommunityCatalogStore(): PluginCommunityCatalogStore {
  pluginCommunityCatalogStore ??= new PluginCommunityCatalogStore({
    userDataDirectory: app.getPath('userData'),
    fetchImpl: fetchApplicationNetwork,
  });
  return pluginCommunityCatalogStore;
}
const desktopUserStateStore = createDesktopUserStateStore();
const pluginAutomationContexts = new Map<string, AutomationExecutionContext>();

function buildPluginInputCaptureSessionsPayload(): PluginInputCaptureSessionsPayload {
  const sessions = pluginInputCaptureBroker?.activeSessions() ?? [];
  return {
    sessions: sessions.map((session) => ({
      sessionId: session.sessionId,
      scope: session.scope,
      ...(session.ownerViewId === undefined ? {} : { ownerViewId: session.ownerViewId }),
      keyboard: session.keyboard,
      pointer: session.pointer,
    })),
  };
}

function publishPluginInputCaptureSessionsToRenderer(): void {
  if (!mainWindow) return;
  broadcastToWorkspaceWindows(workspaceContext,
    PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
    buildPluginInputCaptureSessionsPayload(),
  );
}

function schedulePluginInputCaptureFlush(): void {
  if (pluginInputCaptureFlushTimer !== undefined) return;
  pluginInputCaptureFlushTimer = setTimeout(() => {
    pluginInputCaptureFlushTimer = undefined;
    pluginInputCaptureBroker?.flush();
  }, 0);
}
let windowsTray: WindowsTrayController | undefined;

/**
 * Known libraries for the native 资源库 menu, most recently opened first.
 * Read fresh on every (re)install so the section tracks the store; labels are
 * literal names, so no i18n resolution is needed for them.
 */
function nativeMenuRecentLibraries(): { path: string; name: string }[] {
  return readRecentLibraryEntries(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  }).map((entry) => ({ path: entry.path, name: entry.name }));
}

function recentLibraryPath(): string {
  return path.join(app.getPath("userData"), "recent-library.json");
}

function pendingLibraryCleanupPath(): string {
  return path.join(app.getPath("userData"), "pending-library-cleanup.json");
}

// WorldlineBox-65d837: backoff schedule for asking the Worker to remove `.del-*`
// aside roots left behind by a disk deletion. Windows handles (Defender scan,
// Explorer, lingering `worldlinebox://` streams) usually close within seconds, so a
// few short retries resolve it without user action; anything still remaining
// stays persisted and is retried on the next app launch.
const PENDING_CLEANUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

let pendingCleanupRetry = 0;
let pendingCleanupRetryTimer: NodeJS.Timeout | undefined;

/**
 * Fire-and-forget: tells the Worker to remove every persisted `.del-*` aside
 * root, drops the paths that succeeded from the store, and keeps retrying the
 * remaining ones with a bounded backoff. Callers: after a deletion reported a
 * pending aside, and after the Worker becomes ready at startup.
 */
function retryPendingLibraryCleanups(): void {
  if (pendingCleanupRetryTimer) return;
  void runPendingLibraryCleanups(0);
}

async function runPendingLibraryCleanups(round: number): Promise<void> {
  const pendingPath = pendingLibraryCleanupPath();
  const asidePaths = readPendingCleanupAsidePaths(pendingPath, (error) => {
    logger?.error("pending-library-cleanup.read", error);
  });
  if (asidePaths.length === 0) return;
  if (!workerClient) return;
  let cleanedPaths: string[];
  let remainingPaths: string[];
  try {
    const outcome = await workerClient.request({
      type: "system.cleanup-pending-deletions",
      asidePaths,
    });
    if (outcome.ok && outcome.type === "system.cleanup-pending-deletions") {
      cleanedPaths = outcome.cleanedPaths;
      remainingPaths = outcome.remainingPaths;
    } else {
      cleanedPaths = [];
      remainingPaths = asidePaths;
    }
  } catch (error) {
    cleanedPaths = [];
    remainingPaths = asidePaths;
    logger?.error(
      "pending-library-cleanup.run",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  const stillPersisted = readPendingCleanupAsidePaths(pendingPath, (error) => {
    logger?.error("pending-library-cleanup.read", error);
  });
  const remainingSet = new Set(remainingPaths);
  const next = stillPersisted.filter((sidePath) => remainingSet.has(sidePath));
  if (next.length === 0) {
    writePendingCleanupAsidePaths(pendingPath, [], (error) => {
      logger?.error("pending-library-cleanup.write", error);
    });
    return;
  }
  writePendingCleanupAsidePaths(pendingPath, next, (error) => {
    logger?.error("pending-library-cleanup.write", error);
  });
  if (cleanedPaths.length > 0) {
    logger?.info("pending-library-cleanup.deferred", "Removed leftover library roots.", {
      cleanedCount: cleanedPaths.length,
    });
  }
  const delay = PENDING_CLEANUP_RETRY_DELAYS_MS[round];
  if (delay === undefined) {
    logger?.info("pending-library-cleanup.still-pending", "Pending cleanup will retry on next launch.", {
      remaining: next.length,
    });
    return;
  }
  pendingCleanupRetry = round + 1;
  pendingCleanupRetryTimer = setTimeout(() => {
    pendingCleanupRetryTimer = undefined;
    void runPendingLibraryCleanups(pendingCleanupRetry);
  }, delay);
}

function currentPluginCompatibilityPlatform():
  | { platform: 'darwin' | 'win32' | 'linux'; arch: 'arm64' | 'x64' | 'ia32' }
  | undefined {
  const platform = process.platform;
  const arch = process.arch;
  if ((platform !== 'darwin' && platform !== 'win32' && platform !== 'linux')
    || (arch !== 'arm64' && arch !== 'x64' && arch !== 'ia32')) {
    return undefined;
  }
  return { platform, arch };
}

function rememberOpenedLibrary(libraryPath: string, displayName: string, libraryId?: string): void {
  rememberRecentLibrary(
    recentLibraryPath(),
    { path: libraryPath, name: displayName, ...(libraryId === undefined ? {} : { libraryId }) },
    {
      onError: (error) => {
        logger?.error("recent-library.write", error);
      },
    },
  );
  refreshApplicationMenuRecentLibraries();
}

function installCurrentApplicationMenu(
  shortcutBindings: ReturnType<typeof readShortcutBindingsSnapshot> = readShortcutBindingsSnapshot(),
): void {
  installApplicationMenu({
    locale: appLocale,
    recentLibraries: nativeMenuRecentLibraries(),
    shortcutBindings,
  });
}

/**
 * Re-installs the native menu so its 资源库 section tracks the recent-library store.
 * Called after any recent-library mutation (open, forget, remove).
 */
function refreshApplicationMenuRecentLibraries(): void {
  if (process.platform !== "darwin") return;
  installCurrentApplicationMenu();
}

let extensionServer: ExtensionServer | undefined;
let segmentedMediaTransferManager: SegmentedMediaTransferManager | undefined;
let extensionBrowseFoldersStorePath: string | undefined;
const aiQueueScheduler = new AiQueueScheduler(processAiQueueBatch, {
  batchSize: AI_ANALYSIS_QUEUE_BATCH_SIZE,
  baseRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryBaseDelayMs,
  maxRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryMaxDelayMs,
  retryJitterRatio: DEFAULT_AI_RELIABILITY_SETTINGS.retryJitterRatio,
});

// Maps BrowserWindow.id to the active library/folder context for extension save.
const focusedContexts = new Map<
  number,
  { libraryId: string | null; selectedFolderId?: string }
>();
// Last WorldlineBox window that published browse context or received OS focus.
let lastExtensionTargetWindowId: number | undefined;

// Keeps selected roots in Main. Renderer receives only an opaque, one-shot token.
const pendingRelinkPreviews = new RelinkPreviewStore();
const sourcePathCache = new SourcePathCache();

// Pending import source path (importId -> sourceFolderPath), remembered after validation.
const pendingImportSources = new Map<string, string>();

// External-library source chosen and validated; Renderer never receives the
// path. For archive sources this is the extracted temporary root. Cleared
// after destination is chosen, on inspect cancel, or when a new inspect starts.
let pendingEagleOpenSourcePath: string | undefined;
let pendingBillfishOpenSourcePath: string | undefined;
let pendingLibraryDeleteConfirmation: {
  token: string;
  libraryId: string;
  libraryPath: string;
  consumerId: string;
  expiresAt: number;
} | undefined;
type ActiveLibraryOpenCancellation = { cancelled: boolean };
let activeLibraryOpenCancellation: ActiveLibraryOpenCancellation | undefined;
// A corrupt plugin trust file is recovered before the first window is loaded;
// keep a one-shot notice until Renderer has subscribed to shell notifications.
let pendingPluginDeviceStateRecoveryNotice = false;

// Archive-backed external libraries are extracted into Main-owned temporary
// directories. The Worker only receives the extracted root; these callbacks
// ensure the archive contents do not remain on disk after the operation.
const externalSourceCleanups = new Map<string, () => Promise<void>>();
const liveExternalLibraryStagingRoots = new Set<string>();

function externalLibraryStagingStorePath(): string {
  return path.join(app.getPath("userData"), "external-library-staging.json");
}

function persistExternalLibraryStagingRoot(root: string): void {
  const storePath = externalLibraryStagingStorePath();
  const current = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  writeExternalLibraryStagingRoots(storePath, [...current, root], (error) => {
    logger?.error("external-library.staging-store.write", error);
  });
}

function forgetExternalLibraryStagingRoot(root: string): void {
  const storePath = externalLibraryStagingStorePath();
  const current = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  writeExternalLibraryStagingRoots(
    storePath,
    current.filter((value) => value !== root),
    (error) => {
      logger?.error("external-library.staging-store.write", error);
    },
  );
}

function rememberExternalSource(materialized: MaterializedExternalLibrarySource): string {
  externalSourceCleanups.set(materialized.sourceRootPath, materialized.cleanup);
  return materialized.sourceRootPath;
}

async function cleanupExternalSource(sourceRootPath: string | undefined): Promise<void> {
  if (!sourceRootPath) return;
  const cleanup = externalSourceCleanups.get(sourceRootPath);
  if (!cleanup) return;
  try {
    await cleanup();
    externalSourceCleanups.delete(sourceRootPath);
  } catch (error) {
    logger?.error("external-library.archive-cleanup", error);
  }
}

async function cleanupAllExternalSources(): Promise<void> {
  const sourceRoots = [...externalSourceCleanups.keys()];
  await Promise.all(sourceRoots.map((sourceRootPath) => cleanupExternalSource(sourceRootPath)));
}

async function materializeSelectedExternalLibrary(input: {
  readonly sourcePath: string;
  readonly kind: "eagle" | "billfish";
  readonly fallbackDirectory?: string;
}): Promise<MaterializedExternalLibrarySource> {
  return materializeExternalLibrarySource({
    sourcePath: input.sourcePath,
    kind: input.kind,
    preferredTempDirectory: tmpdir(),
    fallbackTempDirectory: input.fallbackDirectory,
    registerStagingRoot: (root) => {
      liveExternalLibraryStagingRoots.add(root);
      persistExternalLibraryStagingRoot(root);
    },
    unregisterStagingRoot: (root) => {
      liveExternalLibraryStagingRoots.delete(root);
      forgetExternalLibraryStagingRoot(root);
    },
  });
}

function fallbackDirectoryForLibraryId(libraryId: string): string | undefined {
  const entries = readRecentLibraryEntries(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  });
  const match = entries.find((entry) => entry.libraryId === libraryId);
  if (match?.path) return path.dirname(path.resolve(match.path));
  const active = readActiveLibraryPath(recentLibraryPath(), (error) => {
    logger?.error("recent-library.read", error);
  });
  return active ? path.dirname(path.resolve(active)) : undefined;
}

async function sweepOrphanExternalLibraryStagingOnStartup(): Promise<void> {
  const storePath = externalLibraryStagingStorePath();
  const registered = readExternalLibraryStagingRoots(storePath, (error) => {
    logger?.error("external-library.staging-store.read", error);
  });
  try {
    const result = await sweepOrphanExternalLibraryStaging({
      registeredRoots: registered,
      searchParents: [tmpdir()],
      liveRoots: liveExternalLibraryStagingRoots,
    });
    writeExternalLibraryStagingRoots(storePath, result.remaining, (error) => {
      logger?.error("external-library.staging-store.write", error);
    });
    if (result.removed.length > 0) {
      logger?.info("external-library.staging-sweep", "Removed leftover extract directories.", {
        removedCount: result.removed.length,
      });
    }
    if (result.failed.length > 0) {
      logger?.error(
        "external-library.staging-sweep",
        new Error("Could not remove leftover extract directories."),
        { failedCount: result.failed.length },
      );
    }
  } catch (error) {
    logger?.error("external-library.staging-sweep", error);
  }
}

// Pending import libraryId (importId -> libraryId), for auto-analyze after import.
const pendingImportLibraries = new Map<string, string>();

// Pending drop/paste collection destinations survive the conflict dialog. The
// actual import is already durable in Worker staging before Main stores this.
const pendingImportCollections = new Map<string, string>();

type StoredImageSequenceOffer = ImageSequenceImportOffer;

const pendingImageSequenceOffers = new Map<
  string,
  {
    offer: StoredImageSequenceOffer;
    expiresAt: number;
    nextSequenceIndex: number;
  }
>();

function rememberImageSequenceOffer(
  offer: StoredImageSequenceOffer,
): StoredImageSequenceOffer {
  const offerId = randomUUID();
  pendingImageSequenceOffers.set(offerId, {
    offer,
    expiresAt: Date.now() + 10 * 60_000,
    nextSequenceIndex: 0,
  });
  for (const [id, entry] of pendingImageSequenceOffers) {
    if (entry.expiresAt <= Date.now()) pendingImageSequenceOffers.delete(id);
  }
  return {
    defaultFps: offer.defaultFps,
    libraryId: offer.libraryId,
    offerId,
    sequences: offer.sequences.map((sequence) => ({
      displayName: sequence.displayName,
      extension: sequence.extension,
      firstFrame: sequence.firstFrame,
      frameCount: sequence.frameCount,
      height: sequence.height,
      lastFrame: sequence.lastFrame,
      numberStyle: sequence.numberStyle,
      numericWidth: sequence.numericWidth,
      prefix: sequence.prefix,
      width: sequence.width,
    })),
    ...(offer.targetFolderId ? { targetFolderId: offer.targetFolderId } : {}),
    ...(offer.targetCollectionId
      ? { targetCollectionId: offer.targetCollectionId }
      : {}),
  };
}

// ── AI Config ────────────────────────────────────────────────────────────

interface AiConfig {
  apiFormat: AiApiFormat;
  model: string;
  /** Empty = official default for the selected API format. */
  baseUrl: string;
  descriptionEnabled: boolean;
  tagEnabled: boolean;
  ratingEnabled: boolean;
  analysisSettings: AiAnalysisSettings;
  concurrencyLimit: number;
  /** Longest edge for images uploaded to analysis (default 2048 / 2K). */
  maxAnalysisImageEdgePx: number;
  reliabilitySettings: AiReliabilitySettings;
  languages: Array<"zh-CN" | "en" | "ja" | "ko">;
  autoAnalyzeEnabled: boolean;
  disclaimerAccepted: boolean;
}

type LegacyAiConfig = Partial<AiConfig> & {
  provider?: string;
  language?: string;
  apiFormat?: string;
  languages?: unknown;
};

const DEFAULT_AI_CONFIG: AiConfig = {
  apiFormat: DEFAULT_AI_API_FORMAT,
  model: DEFAULT_GLOBAL_LLM_CONFIG.model,
  baseUrl: DEFAULT_GLOBAL_LLM_CONFIG.baseUrl,
  descriptionEnabled: true,
  tagEnabled: true,
  ratingEnabled: true,
  analysisSettings: { ...DEFAULT_AI_ANALYSIS_SETTINGS },
  concurrencyLimit: DEFAULT_AI_ANALYSIS_CONCURRENCY,
  maxAnalysisImageEdgePx: DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
  reliabilitySettings: { ...DEFAULT_AI_RELIABILITY_SETTINGS },
  languages: ["zh-CN", "en"],
  autoAnalyzeEnabled: false,
  disclaimerAccepted: false,
};

let assetAiAnalysisEnabled: boolean | undefined;

function isAssetAiAnalysisEnabled(): boolean {
  if (assetAiAnalysisEnabled === undefined) {
    const stored = readUserJsonFile(path.join(app.getPath("userData"), "asset-ai-enabled.json"));
    assetAiAnalysisEnabled = stored.status !== 'ok' || stored.value !== false;
  }
  return assetAiAnalysisEnabled;
}

async function setAssetAiAnalysisEnabled(enabled: boolean): Promise<void> {
  if (isAssetAiAnalysisEnabled() === enabled) return;
  writeAtomicJsonFile(path.join(app.getPath("userData"), "asset-ai-enabled.json"), JSON.stringify(enabled));
  assetAiAnalysisEnabled = enabled;
  if (!enabled) return;
  const listed = await workerClient?.request({ type: "library.list" });
  if (listed?.ok && listed.type === "library.list") {
    for (const library of listed.libraries) void processAiQueue(library.libraryId);
  }
}

function aiConfigPath(): string {
  return path.join(app.getPath("userData"), "ai-config.json");
}

function aiProfilesPath(): string {
  return path.join(app.getPath("userData"), "ai-profiles.json");
}

function aiAnalysisSettingsPath(): string {
  return path.join(app.getPath("userData"), "ai-analysis-settings.json");
}

function aiProfileMigrationPath(): string {
  return path.join(app.getPath("userData"), "ai-profile-migration.json");
}

function aiProfileTransactionPath(): string {
  return path.join(app.getPath("userData"), "ai-profile-transaction.json");
}

function aiKeyPath(): string {
  return path.join(app.getPath("userData"), "ai-key.enc");
}

function aiProfileKeyPath(id: string): string {
  return path.join(app.getPath("userData"), "ai-profile-keys", `${id}.bin`);
}

// ── WorldlineBox-xffq: 同步服务器（全局）与库绑定持久化 ───────────────────
function syncServersPath(): string {
  return path.join(app.getPath("userData"), "sync-servers.json");
}

function syncBindingsPath(): string {
  return path.join(app.getPath("userData"), "sync-bindings.json");
}

function readSyncServers(): SyncServerRecord[] {
  const result = readUserJsonFile(syncServersPath());
  if (result.status === "ok") {
    if (Array.isArray(result.value)) return result.value as SyncServerRecord[];
    quarantineUnreadableUserFile(syncServersPath());
  }
  return [];
}

function writeSyncServers(servers: SyncServerRecord[]): void {
  writeAtomicJsonFile(syncServersPath(), JSON.stringify(servers, null, 2));
}

function readSyncBindings(): Record<string, SyncBindingRecord> {
  const result = readUserJsonFile(syncBindingsPath());
  if (result.status === "ok") {
    const value = result.value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, SyncBindingRecord>;
    }
    quarantineUnreadableUserFile(syncBindingsPath());
  }
  return {};
}

function writeSyncBindings(bindings: Record<string, SyncBindingRecord>): void {
  writeAtomicJsonFile(syncBindingsPath(), JSON.stringify(bindings, null, 2));
}

function embeddingModelsPath(): string {
  return path.join(app.getPath("userData"), "embedding-models.json");
}

function readEmbeddingModels(): unknown {
  const result = readUserJsonFile(embeddingModelsPath());
  return result.status === "ok" ? result.value : null;
}

function writeEmbeddingModels(catalog: EmbeddingModelCatalog): void {
  writeAtomicJsonFile(embeddingModelsPath(), JSON.stringify(catalog, null, 2));
}

function embeddingServicesPath(): string {
  return path.join(app.getPath("userData"), "embedding-services.json");
}

function readEmbeddingServices(): unknown {
  const result = readUserJsonFile(embeddingServicesPath());
  return result.status === "ok" ? result.value : null;
}

function writeEmbeddingServices(catalog: EmbeddingServiceCatalog): void {
  writeAtomicJsonFile(embeddingServicesPath(), JSON.stringify(catalog, null, 2));
}

function embeddingBindingsPath(): string {
  return path.join(app.getPath("userData"), "embedding-library-bindings.json");
}

function readEmbeddingBindings(): Record<string, EmbeddingLibraryBinding> {
  const result = readUserJsonFile(embeddingBindingsPath());
  if (result.status !== "ok") return {};
  try {
    return parseEmbeddingBindings(result.value);
  } catch {
    quarantineUnreadableUserFile(embeddingBindingsPath());
    return {};
  }
}

function writeEmbeddingBindings(bindings: Record<string, EmbeddingLibraryBinding>): void {
  writeAtomicJsonFile(embeddingBindingsPath(), JSON.stringify(bindings, null, 2));
}

function embeddingServiceKeyPath(id: string): string {
  return path.join(app.getPath("userData"), "embedding-service-keys", `${id}.bin`);
}

function readEmbeddingServiceKey(id: string): string | null {
  try {
    return safeStorage.decryptString(readFileSync(embeddingServiceKeyPath(id)));
  } catch {
    return null;
  }
}

function writeEmbeddingServiceKey(id: string, apiKey: string): void {
  const filePath = embeddingServiceKeyPath(id);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, safeStorage.encryptString(apiKey));
}

function deleteEmbeddingServiceKey(id: string): void {
  rmSync(embeddingServiceKeyPath(id), { force: true });
}

function resolveSyncServerCredentials(serverId: string): {
  baseUrl: string;
  username?: string;
  password?: string;
  allowInsecureTls: boolean;
} | null {
  const server = readSyncServers().find((entry) => entry.id === serverId);
  if (!server) return null;
  let password: string | undefined;
  if (server.passwordEncrypted) {
    try {
      password = safeStorage.decryptString(Buffer.from(server.passwordEncrypted, "base64"));
    } catch {
      password = undefined;
    }
  }
  return {
    baseUrl: server.baseUrl,
    username: server.username,
    password,
    allowInsecureTls: server.allowInsecureTls,
  };
}

function normalizeLegacyAiAnalysisPreferences(
  parsed: LegacyAiConfig | null,
): AiAnalysisPreferences {
  return normalizeAiAnalysisPreferences(parsed);
}

function readAiProfileCatalog(required = false): AiProfileCatalog {
  recoverAiProfileTransactionIfPresent();
  const raw = readAtomicJsonFile(aiProfilesPath());
  if (raw === undefined) {
    if (required) throw new Error("AI profile catalog is missing after migration.");
    return emptyAiProfileCatalog();
  }
  return parseAiProfileCatalog(JSON.parse(raw) as unknown);
}

function aiProfileTransactionIo(): AiProfileTransactionIo {
  return {
    readJournal: () => readAtomicJsonFile(aiProfileTransactionPath()) ?? null,
    writeJournal: (contents) => writeAtomicJsonFile(aiProfileTransactionPath(), contents),
    writeCredential: (profileId, encryptedCredentialBase64) => {
      const filename = aiProfileKeyPath(profileId);
      mkdirSync(path.dirname(filename), { recursive: true });
      writeFileSync(filename, Buffer.from(encryptedCredentialBase64, "base64"), {
        mode: 0o600,
        flush: true,
      });
    },
    deleteCredential: (profileId) => deleteAiProfileCredential(profileId),
    writeCatalog: (catalog) => {
      writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
    },
    deleteJournal: () => rmSync(aiProfileTransactionPath(), { force: true }),
  };
}

function recoverAiProfileTransactionIfPresent(): void {
  recoverAiProfileTransactionFromJournal(aiProfileTransactionIo());
}

function commitAiProfileCatalogTransaction(
  profileId: string,
  catalog: AiProfileCatalog,
  credential: AiProfileCredentialMutation,
): void {
  commitAiProfileTransactionToJournal({
    version: 1,
    profileId,
    credential,
    catalog,
  }, aiProfileTransactionIo());
}

function readAiAnalysisPreferences(): AiAnalysisPreferences {
  const raw = readAtomicJsonFile(aiAnalysisSettingsPath());
  if (raw === undefined) return normalizeLegacyAiAnalysisPreferences(null);
  return parseAiAnalysisPreferences(JSON.parse(raw) as unknown);
}

function hasAiProfileCredential(profileId: string): boolean {
  return existsSync(aiProfileKeyPath(profileId));
}

function readAiProfileCredential(profileId: string): string {
  try {
    return safeStorage.decryptString(readFileSync(aiProfileKeyPath(profileId)));
  } catch {
    throw new Error("AI API key not configured or could not be decrypted.");
  }
}

function writeAiProfileCredential(profileId: string, apiKey: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Secure credential storage is unavailable.");
  }
  const filename = aiProfileKeyPath(profileId);
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, safeStorage.encryptString(apiKey), { mode: 0o600, flush: true });
}

function deleteAiProfileCredential(profileId: string): void {
  rmSync(aiProfileKeyPath(profileId), { force: true });
}

function cleanupOrphanAiProfileCredentials(catalog: AiProfileCatalog): void {
  const directory = path.join(app.getPath("userData"), "ai-profile-keys");
  if (!existsSync(directory)) return;

  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    logger?.error("ai.profile-keys.orphan-cleanup", error);
    return;
  }

  const knownProfileIds = new Set(catalog.profiles.map((profile) => profile.id));
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
    const profileId = entry.name.slice(0, -".bin".length);
    if (!isAiProfileId(profileId) || knownProfileIds.has(profileId)) continue;
    try {
      rmSync(path.join(directory, entry.name), { force: true });
    } catch (error) {
      // Migration is still usable; this runs on every load so failed removals retry.
      logger?.error("ai.profile-keys.orphan-cleanup", error);
    }
  }
}

function ensureAiProfileMigration(): void {
  recoverAiProfileTransactionIfPresent();
  const markerPath = aiProfileMigrationPath();
  const markerContents = readAtomicJsonFile(markerPath);
  let markerVersion: number | null = null;
  if (markerContents !== undefined) {
    const marker: unknown = JSON.parse(markerContents);
    if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
      throw new Error("AI profile migration marker has an invalid structure.");
    }
    const version = (marker as { version?: unknown }).version;
    if (version !== 1) throw new Error("AI profile migration marker has an unsupported version.");
    markerVersion = version;
  }

  runAiProfileMigrationStartup<LegacyAiConfig, void>({
    markerVersion,
    readLegacyConfig: () => readFileSync(aiConfigPath()),
    recoverCompletedMigration: () => {
      const catalog = readAiProfileCatalog(true);
      cleanupOrphanAiProfileCredentials(catalog);
      cleanupLegacyAiConfig();
    },
    migrate: (legacy) => {
      const legacyKeyExists = existsSync(aiKeyPath());
      migrateAiProfileStorage({
        markerExists: () => false,
        readCatalog: () => existsSync(aiProfilesPath()) ? readAiProfileCatalog() : null,
        cleanupOrphanCredentials: cleanupOrphanAiProfileCredentials,
        readPreferences: () => {
          if (!existsSync(aiAnalysisSettingsPath())) return null;
          return readAiAnalysisPreferences();
        },
        legacyProfile: legacy !== null || legacyKeyExists
          ? legacyAiConnectionProfile({
              ...resolveStoredLlmConfig(legacy ?? {}),
            })
          : null,
        readLegacyCredential: () => legacyKeyExists
          ? safeStorage.decryptString(readFileSync(aiKeyPath()))
          : null,
        writeCredential: writeAiProfileCredential,
        verifyCredential: (profileId) => { readAiProfileCredential(profileId); },
        defaultPreferences: normalizeLegacyAiAnalysisPreferences(null),
        normalizeLegacyPreferences: () => legacy
          ? normalizeLegacyAiAnalysisPreferences(legacy)
          : null,
        writeCatalog: (catalog) => {
          writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
        },
        writePreferences: (preferences) => {
          writeAtomicJsonFile(aiAnalysisSettingsPath(), JSON.stringify(preferences, null, 2));
        },
        writeMarker: () => {
          writeAtomicJsonFile(markerPath, JSON.stringify({ version: 1 }, null, 2));
        },
        cleanupLegacy: cleanupLegacyAiConfig,
      });
    },
  });
}

function cleanupLegacyAiConfig(): void {
  try {
    rmSync(aiConfigPath(), { force: true });
    rmSync(aiKeyPath(), { force: true });
  } catch (error) {
    logger?.error("ai.profile-migration.cleanup", error);
  }
}

function loadAiConfig(): AiConfig & {
  hasKey: boolean;
  activeProfileId: string | null;
  profiles: ReturnType<typeof summarizeAiProfiles>;
} {
  try {
    ensureAiProfileMigration();
    const catalog = readAiProfileCatalog();
    const profile = catalog.profiles.find((item) => item.id === catalog.activeProfileId);
    const preferences = readAiAnalysisPreferences();
    return {
      ...(profile ?? {
        apiFormat: DEFAULT_AI_CONFIG.apiFormat,
        model: DEFAULT_AI_CONFIG.model,
        baseUrl: DEFAULT_AI_CONFIG.baseUrl,
      }),
      ...preferences,
      activeProfileId: profile?.id ?? null,
      profiles: summarizeAiProfiles(catalog, hasAiProfileCredential),
      hasKey: profile ? hasAiProfileCredential(profile.id) : false,
    };
  } catch (error) {
    if (error instanceof AiProfileStorageError) throw error;
    throw new AiProfileStorageError(error);
  }
}

function saveAiConfig(config: AiConfig): void {
  ensureAiProfileMigration();
  const preferences: AiAnalysisPreferences = {
    descriptionEnabled: config.descriptionEnabled,
    tagEnabled: config.tagEnabled,
    ratingEnabled: config.ratingEnabled,
    analysisSettings: config.analysisSettings,
    concurrencyLimit: config.concurrencyLimit,
    maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
    reliabilitySettings: config.reliabilitySettings,
    languages: config.languages,
    autoAnalyzeEnabled: config.autoAnalyzeEnabled,
    disclaimerAccepted: config.disclaimerAccepted,
  };
  writeAtomicJsonFile(aiAnalysisSettingsPath(), JSON.stringify(preferences, null, 2));
  notifyGlobalAiConfigurationChanged();
}

function saveAiConnectionProfile(
  draft: AiConnectionProfileDraft & { apiKey?: string; clearCredential?: boolean },
): string {
  ensureAiProfileMigration();
  const catalog = readAiProfileCatalog();
  const profileId = draft.id ?? createAiProfileId();
  const next = saveAiProfileInCatalog(catalog, { ...draft, id: profileId });
  const key = draft.apiKey?.trim();
  let credential: AiProfileCredentialMutation = { kind: "preserve" };
  if (key) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Secure credential storage is unavailable.");
    }
    credential = {
      kind: "write",
      encryptedCredentialBase64: safeStorage.encryptString(key).toString("base64"),
    };
  } else if (draft.clearCredential) {
    credential = { kind: "delete" };
  }
  commitAiProfileCatalogTransaction(profileId, next, credential);
  if (next.activeProfileId === profileId) notifyGlobalAiConfigurationChanged();
  return profileId;
}

function activateAiConnectionProfile(profileId: string): void {
  ensureAiProfileMigration();
  if (!hasAiProfileCredential(profileId)) {
    throw new AiProfileValidationError("AI profile has no saved credential.");
  }
  readAiProfileCredential(profileId);
  const next = activateAiProfile(readAiProfileCatalog(), profileId);
  commitAiProfileCatalogTransaction(profileId, next, { kind: "preserve" });
  notifyGlobalAiConfigurationChanged();
}

function deleteAiConnectionProfile(profileId: string): void {
  ensureAiProfileMigration();
  const catalog = readAiProfileCatalog();
  const next = deleteAiProfile(catalog, profileId);
  commitAiProfileCatalogTransaction(profileId, next, { kind: "delete" });
  if (catalog.activeProfileId === profileId) notifyGlobalAiConfigurationChanged();
}

function getDecryptedApiKey(): string {
  const activeProfileId = loadAiConfig().activeProfileId;
  return resolveAiCredential(
    activeProfileId,
    hasCompletedAiProfileMigration(),
    readAiProfileCredential,
    () => {
      // Keep the previous installation usable if migration cannot finish
      // because the new profile files or secure storage are temporarily unavailable.
      try {
        return safeStorage.decryptString(readFileSync(aiKeyPath()));
      } catch {
        throw new Error("AI API key not configured.");
      }
    },
  );
}

function hasCompletedAiProfileMigration(): boolean {
  try {
    const marker = JSON.parse(readFileSync(aiProfileMigrationPath(), "utf-8")) as {
      version?: unknown;
    };
    return marker.version === 1;
  } catch {
    return false;
  }
}

function getDecryptedProfileApiKey(profileId: string): string {
  try {
    if (!readAiProfileCatalog().profiles.some((profile) => profile.id === profileId)) {
      throw new Error("AI profile does not exist.");
    }
    return readAiProfileCredential(profileId);
  } catch (error) {
    if (error instanceof AiProfileStorageError) throw error;
    throw new AiProfileStorageError(error);
  }
}

function notifyGlobalAiConfigurationChanged(): void {
  botService?.configurationChanged();
  captureToolsService?.configurationChanged();
}

const libraryAiSettingsCache = new Map<string, LibraryAiSettings>();

async function refreshLibraryAiSettingsCache(libraryId: string): Promise<LibraryAiSettings> {
  if (!workerClient?.available) {
    return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  }
  const result = await workerClient.request({
    type: "ai.library-settings.get",
    libraryId,
  });
  if (result.ok && result.type === "ai.library-settings.got") {
    const normalized = normalizeLibraryAiSettings(result.settings);
    libraryAiSettingsCache.set(libraryId, normalized);
    return normalized;
  }
  return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
}

async function getCachedOrLoadLibraryAiSettings(libraryId: string): Promise<LibraryAiSettings> {
  const cached = libraryAiSettingsCache.get(libraryId);
  if (cached) return cached;
  return refreshLibraryAiSettingsCache(libraryId);
}

async function resolveLibraryAiConfig(libraryId: string) {
  const globalConfig = loadAiConfig();
  const librarySettings = await getCachedOrLoadLibraryAiSettings(libraryId);
  return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
}

async function saveLibraryAiSettings(input: {
  libraryId: string;
  modelConfig: LibraryAiModelConfig | null;
  rulesConfig: LibraryAiRulesConfig | null;
}): Promise<LibraryAiSettings> {
  if (!workerClient) throw new Error("Library Worker is unavailable.");
  const result = await workerClient.request({
    type: "ai.library-settings.set",
    libraryId: input.libraryId,
    modelConfig: input.modelConfig,
    rulesConfig: input.rulesConfig,
  });
  if (!result.ok || result.type !== "ai.library-settings.saved") {
    throw new Error("Failed to persist library AI settings.");
  }
  const normalized = normalizeLibraryAiSettings(result.settings);
  libraryAiSettingsCache.set(input.libraryId, normalized);
  return normalized;
}

function loadAiConfigForLibrarySync(libraryId: string) {
  const globalConfig = loadAiConfig();
  const librarySettings =
    libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings).effective;
}

function getDecryptedApiKeyForLibrarySync(libraryId: string): string {
  const globalConfig = loadAiConfig();
  const librarySettings =
    libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  const resolved = resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
  if (resolved.bindingStatus === "missing_profile") {
    throw new Error("Bound AI profile is missing on this device.");
  }
  if (resolved.resolvedProfileId) {
    return getDecryptedProfileApiKey(resolved.resolvedProfileId);
  }
  return getDecryptedApiKey();
}

function focusMainWindow(): boolean {
  if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return false;
  if (startupWindow?.focus()) return true;
  return focusWorldlineBoxWindow(
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : undefined,
  );
}

let loopbackRelease: Promise<void> | undefined;

function releaseLoopbackListeners(): Promise<void> {
  if (loopbackRelease !== undefined) return loopbackRelease;
  const segmentedTransferClose = segmentedMediaTransferManager?.dispose() ?? Promise.resolve();
  segmentedMediaTransferManager = undefined;
  try {
    extensionServer?.server.close();
  } catch (error) {
    logger?.error("extension-server", error);
  }
  extensionServer = undefined;
  const mcpClose = companionAssetManagerApp.close().then(() => embeddedMcpServer?.close());
  loopbackRelease = Promise.all([segmentedTransferClose, mcpClose]).then(() => undefined).catch((error: unknown) => {
    logger?.error("automation.mcp.close", error);
  });
  return loopbackRelease;
}

function beginUpdateHandoff(): void {
  if (updateHandoff) return;
  updateHandoff = true;
  applicationClosing = true;
  applicationQuitting = true;
  startupWindow?.complete(false);
  startupWindow = undefined;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.hide();
  }
  if (process.platform === "darwin") app.hide();
  void releaseLoopbackListeners();
  const exitTimer = setTimeout(() => {
    app.exit(0);
  }, UPDATE_HANDOFF_EXIT_MS);
  exitTimer.unref();
}

function suppressWindowDuringUpdateHandoff(window: BrowserWindow): void {
  if (shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
  if (!window.isDestroyed()) window.hide();
  window.once("ready-to-show", () => {
    if (
      !window.isDestroyed()
      && !shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })
    ) {
      window.hide();
    }
  });
}

function startupPreferencesPath(): string {
  return startupPreferencesFilePath(app.getPath("userData"));
}

function shortcutBindingsPath(): string {
  return shortcutBindingsFilePath(app.getPath("userData"));
}

function readShortcutBindingsSnapshot() {
  return readShortcutBindings(shortcutBindingsPath());
}

async function exportShortcutBindingsFile(): Promise<ShortcutFileExportResult> {
  const copy = resolveNativeDialogCopy(appLocale, "exportShortcuts");
  try {
    const e2ePath =
      process.env.WORLDLINEBOX_E2E === "1"
        ? process.env.WORLDLINEBOX_E2E_SHORTCUTS_EXPORT_PATH
        : undefined;
    let filePath = e2ePath;
    if (!filePath) {
      const options: Electron.SaveDialogOptions = {
        title: copy.title,
        buttonLabel: copy.buttonLabel,
        defaultPath: "worldlinebox-shortcuts.json",
        filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { ok: false, error: "canceled", canceled: true };
      }
      filePath = result.filePath;
    }
    const bindings = readShortcutBindingsSnapshot();
    writeFileSync(filePath, `${JSON.stringify(bindings, null, 2)}\n`, "utf8");
    return { ok: true, path: filePath };
  } catch (error) {
    logger?.error("shortcuts.export", error);
    return { ok: false, error: "shortcut-export-failed" };
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "shortcuts.export",
    });
  }
}

async function importShortcutBindingsFile(): Promise<ShortcutFileImportResult> {
  const copy = resolveNativeDialogCopy(appLocale, "importShortcuts");
  try {
    const e2ePath =
      process.env.WORLDLINEBOX_E2E === "1"
        ? process.env.WORLDLINEBOX_E2E_SHORTCUTS_IMPORT_PATH
        : undefined;
    let selected = e2ePath;
    if (!selected) {
      const options: Electron.OpenDialogOptions = {
        title: copy.title,
        buttonLabel: copy.buttonLabel,
        properties: ["openFile"],
        filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      selected = result.filePaths[0];
      if (result.canceled || !selected) {
        return { ok: false, error: "canceled", canceled: true };
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(selected, "utf8"));
    } catch {
      return { ok: false, error: "invalid-shortcut-file" };
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== 1 ||
      !(parsed as { platforms?: unknown }).platforms ||
      typeof (parsed as { platforms?: unknown }).platforms !== "object" ||
      Array.isArray((parsed as { platforms?: unknown }).platforms)
    ) {
      return { ok: false, error: "invalid-shortcut-file" };
    }
    const imported = parseShortcutBindings(parsed);
    const platform = shortcutPlatformFromProcess(process.platform);
    const validation = validateShortcutBindings(imported, platform);
    if (validation !== null) return { ok: false, error: validation };
    // Import only the current platform; the other platform's local settings
    // are preserved when a backup moves between Windows and macOS.
    const bindings = withPlatformBindings(
      readShortcutBindingsSnapshot(),
      platform,
      imported.platforms[platform],
    );
    if (findCaptureShortcutConflict(bindings, platform, captureToolsService?.state().settings.shortcuts ?? DEFAULT_CAPTURE_TOOLS_SETTINGS.shortcuts)) {
      return { ok: false, error: 'shortcut-global-tools-conflict' };
    }
    writeShortcutBindings(shortcutBindingsPath(), bindings);
    installCurrentApplicationMenu(bindings);
    return { ok: true, bindings };
  } catch (error) {
    logger?.error("shortcuts.import", error);
    return { ok: false, error: "shortcut-import-failed" };
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "shortcuts.import",
    });
  }
}

function storeShortcutBindings(input: unknown): ShortcutBindingsSetResult {
  const current = readShortcutBindingsSnapshot();
  const platform = shortcutPlatformFromProcess(process.platform);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, bindings: current, error: "invalid-shortcut-request" };
  }
  const record = input as { platform?: unknown; bindings?: unknown };
  if (record.platform !== platform) {
    return { ok: false, bindings: current, error: "invalid-shortcut-platform" };
  }
  if (
    !record.bindings ||
    typeof record.bindings !== "object" ||
    Array.isArray(record.bindings)
  ) {
    return { ok: false, bindings: current, error: "invalid-shortcut-bindings" };
  }

  const next: Record<string, ShortcutOverride> = {};
  for (const [actionId, value] of Object.entries(
    record.bindings as Record<string, unknown>,
  )) {
    if (value === null) {
      next[actionId] = null;
      continue;
    }
    const chord = parseShortcutChord(value);
    if (!chord) {
      return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
    }
    const action = findShortcutAction(actionId);
    if (action?.customizable === false) {
      return { ok: false, bindings: current, error: "shortcut-fixed" };
    }
    if (action) {
      const reason = validateShortcutChord(chord, platform, action.scopes, actionId);
      if (reason !== null) {
        return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
      }
    } else if (!Object.prototype.hasOwnProperty.call(current.platforms[platform], actionId)) {
      // Unknown ids are not accepted from a fresh renderer payload; existing
      // unknown entries are merged below so a downgrade does not lose data.
      continue;
    }
    next[actionId] = chord;
  }
  for (const [actionId, value] of Object.entries(current.platforms[platform])) {
    if (!(actionId in next) && !findShortcutAction(actionId)) {
      next[actionId] = value;
    }
  }

  const candidate = withPlatformBindings(current, platform, next);
  if (findCaptureShortcutConflict(candidate, platform, captureToolsService?.state().settings.shortcuts ?? DEFAULT_CAPTURE_TOOLS_SETTINGS.shortcuts)) {
    return { ok: false, bindings: current, error: 'shortcut-global-tools-conflict' };
  }
  if (findAllShortcutConflicts(platform, candidate).length > 0) {
    return { ok: false, bindings: current, error: "shortcut-conflict" };
  }
  writeShortcutBindings(shortcutBindingsPath(), candidate);
  installCurrentApplicationMenu(candidate);
  return { ok: true, bindings: candidate };
}

function getOSLoginItemState(): {
  openAtLogin: boolean;
  executableWillLaunchAtLogin?: boolean;
  status?: string;
} {
  const state = app.getLoginItemSettings(
    process.platform === "win32" ? { args: [] } : undefined,
  );
  return {
    openAtLogin: state.openAtLogin,
    ...(process.platform === "win32"
      ? { executableWillLaunchAtLogin: state.executableWillLaunchAtLogin }
      : { status: state.status }),
  };
}

function readStartupPreferencesSnapshot(): StartupPreferencesSnapshot {
  const preferences = readStartupPreferences(startupPreferencesPath());
  return createStartupPreferencesSnapshot({
    platform: process.platform,
    packaged: app.isPackaged,
    e2e: process.env.WORLDLINEBOX_E2E === "1",
    preferences,
    getLoginItemState: getOSLoginItemState,
    onReadError: (error) => logger?.error("startup.login-item", error),
  });
}

function storeStartupPreferences(input: unknown): StartupPreferencesSnapshot {
  const current = readStartupPreferences(startupPreferencesPath());
  const record = typeof input === "object" && input !== null ? input as {
    openAtLogin?: unknown;
  } : {};
  const preferences: StartupPreferences = {
    version: 1,
    openAtLogin: typeof record.openAtLogin === "boolean" ? record.openAtLogin : current.openAtLogin,
  };
  const snapshot = applyStartupLoginItem({
    platform: process.platform,
    packaged: app.isPackaged,
    e2e: process.env.WORLDLINEBOX_E2E === "1",
    preferences,
    setLoginItemSettings: (settings) => {
      app.setLoginItemSettings({
        openAtLogin: settings.openAtLogin,
        ...(settings.args === undefined ? {} : { args: [...settings.args] }),
        ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
      });
    },
    getLoginItemState: getOSLoginItemState,
  });
  if (!snapshot.registrationFailed) {
    writeStartupPreferences(startupPreferencesPath(), preferences);
  }
  return snapshot;
}

function handleSecondInstance(_event?: unknown, argv?: readonly string[]): void {
  if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
  if (startupWindow?.focus()) return;
  if (argv?.includes("--new-window")) {
    void workspace.openCascadedWorkspaceWindow();
    return;
  }
  if (
    MAIN_WINDOW_VITE_DEV_SERVER_URL &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    void loadRendererDevUrl(
      mainWindow,
      MAIN_WINDOW_VITE_DEV_SERVER_URL,
    ).finally(() => focusMainWindow());
    return;
  }
  focusMainWindow();
}

function focusWorldlineBoxWindow(windowId?: number): boolean {
  if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return false;
  const target =
    windowId === undefined
      ? mainWindow
      : BrowserWindow.getAllWindows().find((window) => window.id === windowId);
  if (!target || target.isDestroyed()) return false;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  return true;
}

/**
 * Isolated-session placement for `WORLDLINEBOX_E2E_ISOLATED=1`: real E2E must keep
 * real `show()`/focus semantics (an earlier `showInactive` attempt broke
 * keyboard/focus tests and was reverted — see
 * docs/internal/development/2026-07-19-e2e-isolated-session-development-log.md), so
 * this only changes *where* the window appears, never how it is shown.
 * When a non-primary display exists, the window is placed fully within it;
 * on a single-display Mac there is no isolation available yet and the
 * window falls back to the primary display (logged, not silent).
 */
function resolveE2eIsolatedPlacement(
  defaultSize: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  if (process.env.WORLDLINEBOX_E2E_ISOLATED !== "1") return undefined;

  const displays = screen.getAllDisplays().map((display) => ({
    id: display.id,
    bounds: display.bounds,
  }));
  const primaryDisplayId = screen.getPrimaryDisplay().id;
  const placement = pickIsolatedWindowPlacement(
    displays,
    primaryDisplayId,
    defaultSize,
  );

  if (placement) {
    logger?.info(
      "e2e.isolated-window",
      "Placing the E2E window on a secondary display so it does not steal foreground focus.",
      { ...placement },
    );
    return placement;
  }

  logger?.info(
    "e2e.isolated-window",
    "WORLDLINEBOX_E2E_ISOLATED=1 was set but no secondary display was detected; " +
      "falling back to the primary display. The E2E window will steal " +
      "foreground focus on this machine (documented limitation of WorldlineBox-a1b).",
    { displayCount: displays.length },
  );
  return undefined;
}

const DEV_SERVER_WAIT_MS = 60_000;
const DEV_SERVER_POLL_MS = 250;
const DEV_RENDERER_LOAD_ATTEMPTS = 2;

async function waitForDevServer(url: string): Promise<void> {
  const deadline = Date.now() + DEV_SERVER_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Vite may still be binding; keep polling until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, DEV_SERVER_POLL_MS));
  }
  throw new Error(
    `Renderer dev server did not become reachable within ${DEV_SERVER_WAIT_MS}ms: ${url}`,
  );
}

/** Retry only failed navigations. React/module readiness belongs to the startup handshake. */
async function loadRendererDevUrl(window: BrowserWindow, url: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= DEV_RENDERER_LOAD_ATTEMPTS; attempt++) {
    try { await waitForDevServer(url); await window.loadURL(url); return; }
    catch (error) {
      if (applicationClosing || window.isDestroyed()) return;
      lastError = error;
      logger?.error('main.window.load-attempt', error, { attempt, url });
      await new Promise(resolve => setTimeout(resolve, 400 * attempt));
    }
  }
  throw lastError;
}

function attachRendererDiagnostics(window: BrowserWindow): void {
  window.webContents.on(
    "console-message",
    (details) => {
      logRendererConsoleMessage(logger, details);
    },
  );
  window.webContents.on("render-process-gone", (_event, details) => {
    logRendererProcessGone(logger, window.id, details);
  });
  window.webContents.on("unresponsive", () => {
    logRendererUnresponsive(logger, window.id);
  });
  window.webContents.on("responsive", () => {
    logRendererResponsive(logger, window.id);
  });
}

const windowRouter = new WindowRouter<BrowserWindow>();
const workspaceContext = {
  windowRouter,
  get mainWindow() { return mainWindow; },
  get logger() { return logger; },
  get applicationQuitting() { return applicationQuitting; },
  get appLocale() { return appLocale; },
};
const workspace = createMainWindowCoordinator(workspaceContext, {
  bounds: { defaultWidth: 1440, defaultHeight: 900, minWidth: MAIN_WINDOW_MIN_WIDTH, minHeight: MAIN_WINDOW_MIN_HEIGHT },
  desktopUserStateStore,
  resolveE2eIsolatedPlacement,
  createWindow: createWorkspaceBrowserWindow,
  loadWindow: loadWorkspaceWindow,
  onWindowClosed(windowId) {
    focusedContexts.delete(windowId);
    if (lastExtensionTargetWindowId === windowId) lastExtensionTargetWindowId = windowRouter.lastFocusedWindow()?.id;
    if (mainWindow?.id === windowId) mainWindow = undefined;
  },
});

function createWorkspaceBrowserWindow(bounds: WindowBounds | undefined, position: boolean): BrowserWindow {
  const isolatedPlacement = position ? bounds : undefined;
  const defaultWidth = bounds?.width ?? 1440;
  const defaultHeight = bounds?.height ?? 900;
  const devIcon = appIconImage();
  // WorldlineBox-tluf: the macOS dock otherwise shows the default Electron icon
  // in dev builds (packaged apps ship the real .icns).
  if (process.platform === "darwin" && devIcon) {
    app.dock?.setIcon(devIcon);
  }

  const linuxRoundedCorners = shouldUseLinuxRoundedCorners();
  const window = new BrowserWindow({
    width: isolatedPlacement?.width ?? defaultWidth,
    height: isolatedPlacement?.height ?? defaultHeight,
    ...(isolatedPlacement
      ? { x: isolatedPlacement.x, y: isolatedPlacement.y }
      : {}),
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    show: false,
    backgroundColor: "#111417",
    ...(devIcon ? { icon: devIcon } : {}),
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 16 },
        }
      : shouldUseFramelessTitleBar(process.platform)
        ? {
            // WorldlineBox-znex: hide system title bar; renderer draws caption buttons.
            titleBarStyle: "hidden" as const,
          }
        : {}),
    ...(linuxRoundedCorners ? linuxRoundedWindowOptions() : {}),
    webPreferences: {
      webviewTag: true,
      preload: path.join(__dirname, "index.js"),
      // A hidden startup window must still finish module fetches and paint.
      // Restore normal background throttling immediately after first readiness.
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The opt-in performance harness needs frames while remaining hidden.
      ...(process.env.WORLDLINEBOX_E2E === "1" && process.env.WORLDLINEBOX_E2E_PERF_OFFSCREEN === "1"
        ? { offscreen: true, backgroundThrottling: false }
        : {}),
    },
  });

  if (linuxRoundedCorners) attachLinuxRoundedCorners(window);
  return window;
}

async function loadWorkspaceWindow(
  window: BrowserWindow, meta: WorkspaceWindowRuntimeMeta, focus: boolean, maximized: boolean,
): Promise<void> {
  const { isPrimary, windowSessionId } = meta;
  bindBilibiliPlayer(window.webContents, ONLINE_WEB_PARTITION);
  if (isPrimary) {
    mainWindow = window;
    window.once('ready-to-show', () => captureToolsService?.prepareDesktopWindow());
  }
  bindRendererEffects(app, window);
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (params.partition !== ONLINE_WEB_PARTITION) return;
    if (!params.src || !validateOnlineHttpUrl(params.src) || params.webpreferences ||
        params.preload || params.nodeintegration || params.nodeintegrationinsubframes ||
        params.disablewebsecurity || params.allowpopups || params.plugins ||
        params.blinkfeatures || params.disableblinkfeatures) {
      event.preventDefault();
      return;
    }
    configureOnlineWebSession();
    delete (webPreferences as { preload?: string }).preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.partition = ONLINE_WEB_PARTITION;
    webPreferences.webviewTag = false;
  });
  window.webContents.on("did-attach-webview", (_event, webContents) => {
    if (webContents.session !== session.fromPartition(ONLINE_WEB_PARTITION)) return;
    const guestId = webContents.id;
    onlineGuestIds.add(guestId);
    webContents.once("destroyed", () => onlineGuestIds.delete(guestId));
    const viewerContents = window.webContents;
    viewerEscapeParentByGuestId.set(webContents.id, viewerContents);
    const forwardViewerEscape = (
      event: Electron.Event,
      input: Electron.Input,
    ) => {
      if (
        !viewerEscapeActiveContents.has(viewerContents.id) ||
        input.type !== "keyDown" ||
        input.key !== "Escape" ||
        input.isComposing ||
        input.isAutoRepeat
      ) {
        return;
      }
      event.preventDefault();
      void dispatchEscapeToEmbeddedFrame(webContents, viewerContents, true);
    };
    webContents.on("before-input-event", forwardViewerEscape);
    webContents.once("destroyed", () => {
      webContents.removeListener("before-input-event", forwardViewerEscape);
      viewerEscapeParentByGuestId.delete(webContents.id);
    });
    webContents.setWindowOpenHandler(({ url }) => {
      const safe = validateOnlineHttpUrl(url);
      if (safe) void shell.openExternal(safe);
      return { action: "deny" };
    });
    webContents.on("will-navigate", (navEvent, targetUrl) => {
      if (targetUrl === "about:blank") {
        try {
          webContents.setAudioMuted(true);
          webContents.stop();
        } catch {
          // Ignore destroyed webContents.
        }
        return;
      }
      if (!validateOnlineHttpUrl(targetUrl)) navEvent.preventDefault();
    });
    webContents.on("will-redirect", (redirectEvent, targetUrl, _inPlace, mainFrame) => {
      if (mainFrame && !validateOnlineHttpUrl(targetUrl)) redirectEvent.preventDefault();
    });
  });
  const mainContentsId = window.webContents.id;
  // Keep renderer diagnostics active in both development and packaged builds.
  // A blank window in a packaged build must leave the same evidence as one
  // started from Vite; idle windows produce no log entries.
  attachRendererDiagnostics(window);
  const splash = isPrimary ? startupWindow : undefined;
  bindStartupHandoff({
    window, splash,
    complete: ready => {
      if (startupWindow === splash) startupWindow = undefined;
      if (ready) {
        if (!window.isDestroyed() && !(process.env.WORLDLINEBOX_E2E === '1' && process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === '1')) {
          window.webContents.setBackgroundThrottling(true);
        }
        if (MAIN_WINDOW_VITE_DEV_SERVER_URL) logger?.info('main.window.mount-verified', 'Application shell committed and painted.', { url: MAIN_WINDOW_VITE_DEV_SERVER_URL });
      }
    },
    reportFailure: reason => logger?.error('main.startup.handoff', new Error(reason)),
    show: () => {
      // E2E can keep its renderer fully loaded and automatable without putting
      // a test window over the user's desktop session.
      if (shouldShowMainWindowOnReady({
        updateHandoff,
        applicationQuitting,
        e2eHideWindow: process.env.WORLDLINEBOX_E2E === "1"
          && process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1",
      })) {
        if (maximized) window.maximize();
        if (focus) window.show();
        else window.showInactive();
      }
    },
  });
  window.on("closed", () => {
    viewerEscapeActiveContents.delete(mainContentsId);
    clearViewerVideoShortcutCapture(mainContentsId);
  });
  if (isPrimary) {
    const savedLyricsBounds = await musicService?.readLyricsBounds();
    bindCallPetWindow(window, bindDesktopLyricsWindow(window, savedLyricsBounds, bounds => musicService?.rememberLyricsBounds(bounds)), (room, mode) => {
      if (!botService || applicationClosing || botDataCleanup?.busy) return;
      try {
        const { conversationId, companionId } = botService.presenceLearningScope(room);
        rememberPetMode(botService.store, conversationId, companionId, mode);
      } catch (error) { logger?.error('companion-bot.remember-pet', error); }
    });
  }
  window.webContents.on("will-navigate", (event, url) => { if (!isCurrentDocumentReload(window.webContents.getURL(), url)) event.preventDefault(); });
  if (isPrimary) window.webContents.session.on("will-download", (event, item) => {
    if (item.getURL().startsWith("worldlinebox-plugin:")) event.preventDefault();
  });
  // VIEWER-018: letter keys under CJK IME — Menu accelerators + IMM32 suspend
  // are primary on Windows; before-input remains a cross-platform fallback.
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    const captureType = input.type === 'keyUp' ? 'keyup' : 'keydown';
    const captureResult = pluginInputCaptureBroker?.publish({
      target: { scope: 'application' },
      event: {
        type: captureType,
        timestamp: Date.now(),
        key: input.key,
        code: input.code,
        repeat: input.isAutoRepeat,
        altKey: input.alt,
        ctrlKey: input.control,
        metaKey: input.meta,
        shiftKey: input.shift,
        isComposing: input.isComposing,
      },
    });
    if (captureResult === 'delivered' || captureResult === 'queued') {
      event.preventDefault();
      return;
    }
    if (
      input.type === "keyDown" &&
      input.key === "Escape" &&
      !input.isComposing &&
      !input.isAutoRepeat &&
      viewerEscapeActiveContents.has(window.webContents.id)
    ) {
      const focusedFrame = window.webContents.focusedFrame;
      if (
        focusedFrame &&
        focusedFrame.frameTreeNodeId !== window.webContents.mainFrame.frameTreeNodeId
      ) {
        event.preventDefault();
        void dispatchEscapeToEmbeddedFrame(
          window.webContents,
          window.webContents,
          false,
        );
        return;
      }
    }
    if (
      input.type === 'keyDown'
      && !input.isAutoRepeat
      && !input.isComposing
      && !input.alt
      && !input.shift
      && input.code === 'KeyB'
      && (process.platform === 'darwin'
        ? (input.meta && !input.control)
        : (input.control && !input.meta))
    ) {
      event.preventDefault();
      window.webContents.send(APPLICATION_MENU_COMMAND_CHANNEL, 'window.toggle-side-panels');
      return;
    }
    if (shouldHideApplicationMenuBar(process.platform)) {
      const appAction = input.type === "keyDown"
        ? matchWindowsApplicationShortcut({
            key: input.key,
            code: input.code,
            keyCode: (input as { keyCode?: number }).keyCode,
            control: input.control,
            meta: input.meta,
            alt: input.alt,
            shift: input.shift,
            isAutoRepeat: input.isAutoRepeat,
          })
        : null;
      const repeatedAppAction = input.type === "keyDown" && input.isAutoRepeat
        ? isWindowsApplicationShortcut({
            key: input.key,
            code: input.code,
            keyCode: (input as { keyCode?: number }).keyCode,
            control: input.control,
            meta: input.meta,
            alt: input.alt,
            shift: input.shift,
          })
        : false;
      if (appAction || repeatedAppAction) {
        event.preventDefault();
        if (appAction) forwardApplicationShortcutToWindow(window, appAction, 'before-input');
        return;
      }
      const browseInput = {
        type: input.type,
        code: input.code,
        key: input.key,
        keyCode: (input as { keyCode?: number }).keyCode,
        control: input.control,
        meta: input.meta,
        alt: input.alt,
        shift: input.shift,
      };
      const browseAction = matchBrowseKeyboardShortcut(browseInput, {
        bindings: readShortcutBindingsSnapshot(),
        platform: shortcutPlatformFromProcess(process.platform),
      });
      if (browseAction) {
        if (browseAction === "copy-path") {
          event.preventDefault();
          forwardBrowseShortcut(window.webContents, browseAction, {
            key: input.key,
            code: input.code,
            ctrlKey: input.control,
            metaKey: input.meta,
            altKey: input.alt,
            shiftKey: input.shift,
          });
        } else {
          forwardBrowseShortcut(window.webContents, browseAction);
        }
      }
    }
    if (!isViewerVideoShortcutContentsActive(window.webContents.id)) {
      return;
    }
    const viewerScope = viewerShortcutScopeForContents(window.webContents.id);
    if (viewerScope === null) return;
    const viewerInput = {
      type: input.type,
      code: input.code,
      key: input.key,
      keyCode: (input as { keyCode?: number }).keyCode,
      control: input.control,
      meta: input.meta,
      alt: input.alt,
      shift: input.shift,
      isAutoRepeat: input.isAutoRepeat,
    };
    const bindings = readShortcutBindingsSnapshot();
    const platform = shortcutPlatformFromProcess(process.platform);
    const action = matchViewerVideoLetterShortcut(
      viewerInput,
      bindings,
      platform,
      viewerScope,
    );
    const repeatedViewerAction = input.type === "keyDown" && input.isAutoRepeat
      ? matchViewerVideoLetterShortcut(
        { ...viewerInput, isAutoRepeat: false },
        bindings,
        platform,
        viewerScope,
      )
      : null;
    if (!action && !repeatedViewerAction) return;
    event.preventDefault();
    const forward = viewerShortcutRepeatForward(action, repeatedViewerAction);
    if (forward) {
      forwardViewerVideoShortcut(window.webContents, forward.action, {
        repeat: forward.repeat,
      });
    }
  });
  // Defense in depth (WorldlineBox-46i9): even if a page-zoom accelerator sneaks
  // back into the menu, Chromium must not rescale the whole UI.
  void window.webContents.setVisualZoomLevelLimits(1, 1);
  // WorldlineBox-znex: keep caption maximize/restore glyph in sync on Windows.
  bindWindowStateEvents(window);
  // macOS three-finger swipe (requires Trackpad → Swipe between pages).
  // Event is on BrowserWindow, not webContents.
  window.on("swipe", (_event, direction) => {
    sendToLiveWebContents(window.webContents, SHELL_SWIPE_CHANNEL, direction);
  });

  const publishWindowFocus = () => {
    if (window.isDestroyed()) return;
    const focused = window.isFocused() && !window.isMinimized();
    if (focused) {
      lastExtensionTargetWindowId = window.id;
    }
    sendToLiveWebContents(window.webContents, WINDOW_FOCUS_CHANNEL, {
      focused,
    });
  };
  window.on("focus", publishWindowFocus);
  window.on("minimize", publishWindowFocus);
  window.on("restore", publishWindowFocus);
  window.on("blur", () => {
    pluginInputCaptureBroker?.releaseForWindowBlur();
    publishWindowFocus();
  });
  window.once("ready-to-show", publishWindowFocus);
  window.webContents.once("did-finish-load", () => {
    publishPluginInputCaptureSessionsToRenderer();
    if (pendingPluginDeviceStateRecoveryNotice) {
      pendingPluginDeviceStateRecoveryNotice = false;
      window.webContents.send(SHELL_NOTIFY_CHANNEL, {
        severity: 'warning',
        mode: 'toast',
        message: '插件授权设置已重置，原设置已备份；如需使用插件，请重新授权。',
      });
    }
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (applicationClosing || errorCode === -3) return; // aborted
      const detail = [
        `Failed to load renderer (${errorCode}): ${errorDescription}`,
        validatedURL ? `URL: ${validatedURL}` : null,
        "If the window is black after npm start, a Vite port conflict is likely.",
        "Use `npm start` (auto free port) or free the process on 5173.",
      ]
        .filter(Boolean)
        .join("\n");
      logger?.error("main.window.load", detail);
      dialog.showErrorBox("WorldlineBox renderer failed to load", detail);
    });
    try {
      const devUrl = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
      devUrl.searchParams.set("windowSessionId", windowSessionId);
      devUrl.searchParams.set("windowRole", isPrimary ? "primary" : "asset");
      await loadRendererDevUrl(window, devUrl.href);
    } catch (error) {
      if (applicationClosing) return;
      logger?.error("main.window.dev-load", error);
      dialog.showErrorBox(
        "WorldlineBox renderer failed to load",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  } else {
    await window.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
      { query: { windowSessionId, windowRole: isPrimary ? "primary" : "asset" } },
    );
  }
}

function cancelled(): RendererResult {
  return { ok: false, error: createPublicError("CANCELLED") };
}

function isLibraryOpenRequest(request: RendererRequest): boolean {
  return request.type === "library.create.request"
    || request.type === "library.open.request"
    || request.type === "library.open-recent.request"
    || request.type === "library.open-eagle.request"
    || request.type === "library.open-billfish.request";
}

function getExtensionSaveRouting() {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  return resolveExtensionSaveRouting({
    focusedWindowId: focusedWindow?.id ?? null,
    contexts: focusedContexts,
    lastTargetWindowId: lastExtensionTargetWindowId ?? null,
    mainWindowId:
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
  });
}

function getExtensionSaveContext() {
  return getExtensionSaveRouting().context;
}

async function handleListFolders(): Promise<ListFoldersDisposition> {
  if (!workerClient) {
    return { ok: false, status: 503, reason: "worker unavailable" };
  }

  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { ok: false, status: 503, reason: "no active library" };
  }

  const result = await workerClient.request({
    type: "folder.list",
    libraryId: saveContext.libraryId,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
      reason: result.error.reason ?? result.error.code,
    };
  }
  if (result.type !== "folder.list") {
    return { ok: false, status: 500, reason: "unexpected worker response" };
  }

  let libraryDisplayName = "WorldlineBox";
  const librariesResult = await workerClient.request({ type: "library.list" });
  if (librariesResult.ok && librariesResult.type === "library.list") {
    const match = librariesResult.libraries.find(
      (library) => library.libraryId === saveContext.libraryId,
    );
    if (match?.displayName) libraryDisplayName = match.displayName;
  }

  // 链接文件夹与 managed 文件夹并列作为扩展保存目标：worker 的 folder.list
  // 只列 managed，这里额外取 linked-folder.list 并按链接根 displayName 做
  // 命名空间前缀，避免与 managed 的 relativePath 撞树（WorldlineBox-f6f779）。
  let linkedExtensionFolders: Array<{
    folderId: string;
    name: string;
    relativePath: string;
    assetCount: number;
  }> = [];
  const linkedResult = await workerClient.request({
    type: "linked-folder.list",
    libraryId: saveContext.libraryId,
  });
  if (linkedResult.ok && linkedResult.type === "linked-folder.list") {
    const rootNames = new Map(
      linkedResult.folders
        .filter((folder) => (folder.relativePath ?? "") === "")
        .map((folder) => [folder.folderId, folder.displayName]),
    );
    linkedExtensionFolders = linkedResult.folders.map((folder) => {
      const rootName =
        (folder.linkedFolderId
          ? rootNames.get(folder.linkedFolderId)
          : undefined) ?? folder.displayName;
      return {
        folderId: folder.folderId,
        name: folder.displayName,
        relativePath:
          (folder.relativePath ?? "") === ""
            ? rootName
            : `${rootName}/${folder.relativePath}`,
        assetCount: folder.assetCount,
      };
    });
  }

  return {
    ok: true,
    libraryId: saveContext.libraryId,
    libraryDisplayName,
    recentBrowsedFolderIds: (() => {
      let ids = extensionBrowseFoldersStorePath
        ? readExtensionBrowseFolderIds(
            extensionBrowseFoldersStorePath,
            saveContext.libraryId,
          )
        : [];
      if (saveContext.selectedFolderId) {
        ids = [
          saveContext.selectedFolderId,
          ...ids.filter((id) => id !== saveContext.selectedFolderId),
        ];
      }
      return ids;
    })(),
    folders: [
      ...result.folders.map((folder) => ({
        folderId: folder.folderId,
        name: folder.name,
        relativePath: folder.relativePath,
        assetCount: folder.directAssetCount,
      })),
      ...linkedExtensionFolders,
    ],
  };
}

async function handleListCollections(): Promise<ListCollectionsDisposition> {
  if (!workerClient) return { ok: false, status: 503, reason: "worker unavailable" };
  const context = getExtensionSaveContext();
  if (!context) return { ok: false, status: 503, reason: "no active library" };
  const result = await workerClient.request({ type: "collection.list", libraryId: context.libraryId });
  if (!result.ok) return { ok: false, status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
    reason: result.error.reason ?? result.error.code };
  if (result.type !== "collection.list") return { ok: false, status: 500, reason: "unexpected worker response" };
  const libraries = await workerClient.request({ type: "library.list" });
  const libraryDisplayName = libraries.ok && libraries.type === "library.list"
    ? libraries.libraries.find(library => library.libraryId === context.libraryId)?.displayName ?? "WorldlineBox"
    : "WorldlineBox";
  return { ok: true, libraryDisplayName, collections: extensionCollectionSummaries(result.collections) };
}

function browserCaptureLibraryOwner(libraryId: string): number | null {
  return captureLibraryWindowId({ libraryId, contexts: focusedContexts,
    liveWindowIds: new Set(BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(window => window.id)),
    focusedWindowId: BrowserWindow.getFocusedWindow()?.id, lastTargetWindowId: lastExtensionTargetWindowId, mainWindowId: mainWindow?.id });
}

const browserCaptureHooks: BrowserCaptureHooks = {
  async listTargets(requestedLibraryId) {
    const empty: BrowserCaptureTargets = { libraries: [], activeLibraryId: null, defaultTarget: null, folders: [], recentBrowsedFolderIds: [] };
    if (!workerClient || applicationQuitting) return empty;
    const listed = await workerClient.request({ type: 'library.list' });
    if (!listed.ok || listed.type !== 'library.list') return empty;
    // Capture never opens an arbitrary path or changes another window's library.
    const libraries = listed.libraries.filter(library => !library.readOnly && browserCaptureLibraryOwner(library.libraryId) !== null).slice(0, 100)
      .map(library => ({ libraryId: library.libraryId, displayName: library.displayName }));
    const active = getExtensionSaveContext();
    const libraryId = libraries.some(library => library.libraryId === requestedLibraryId) ? requestedLibraryId!
      : libraries.some(library => library.libraryId === active?.libraryId) ? active!.libraryId : libraries[0]?.libraryId;
    if (!libraryId) return empty;
    const [managed, linked] = await Promise.all([
      workerClient.request({ type: 'folder.list', libraryId }),
      workerClient.request({ type: 'linked-folder.list', libraryId }),
    ]);
    const folders: BrowserCaptureTargets['folders'] = managed.ok && managed.type === 'folder.list'
      ? managed.folders.map(folder => ({ libraryId, folderId: folder.folderId, name: folder.name, relativePath: folder.relativePath,
        assetCount: folder.directAssetCount, kind: 'managed', available: true })) : [];
    if (linked.ok && linked.type === 'linked-folder.list') {
      folders.push(...captureLinkedFolderOptions(libraryId, folders, linked.folders));
    }
    const selectedFolderId = active?.libraryId === libraryId && folders.some(folder => folder.folderId === active.selectedFolderId) ? active.selectedFolderId! : null;
    const recent = extensionBrowseFoldersStorePath ? readExtensionBrowseFolderIds(extensionBrowseFoldersStorePath, libraryId) : [];
    return { libraries, activeLibraryId: active?.libraryId ?? null, defaultTarget: { libraryId, folderId: selectedFolderId },
      folders: folders.slice(0, 20_000), recentBrowsedFolderIds: (selectedFolderId ? [selectedFolderId, ...recent.filter(id => id !== selectedFolderId)] : recent).slice(0, 20) };
  },
  async importStaged(input) {
    if (!workerClient || applicationQuitting) throw Error('资产管理器正在关闭。');
    const target = input.target;
    const targetWindowId = browserCaptureLibraryOwner(target.libraryId);
    if (targetWindowId === null) throw Error('目标资源库所在窗口已切换或关闭，请重新选择采集目标。');
    const asset = await importCapturedFile(input, command => workerClient!.request(command));
    if (input.preferences.focusAppAfterSave) focusWorldlineBoxWindow(targetWindowId);
    if (input.preferences.revealInLibrary) publishExtensionSaveCompleted(targetWindowId,
      { type: 'extension.save.completed', libraryId: target.libraryId, asset });
    void enqueueAutoAnalyzeAfterImport(target.libraryId, [asset.assetId]);
    return { assetId: asset.assetId };
  },
  async createFolder({ target, name }) {
    if (!workerClient || applicationQuitting || browserCaptureLibraryOwner(target.libraryId) === null) throw Error('目标资源库不可用，请重新选择。');
    const targets = await browserCaptureHooks.listTargets(target.libraryId);
    if (!targets.libraries.some(library => library.libraryId === target.libraryId)) throw Error('目标资源库不可写。');
    const parent = target.folderId ? targets.folders.find(folder => folder.folderId === target.folderId) : undefined;
    if (target.folderId && (!parent || !parent.available)) throw Error('目标文件夹不可用。');
    const linked = parent?.kind === 'linked' ? parseLinkedVirtualFolderId(parent.folderId) ?? { linkedFolderId: parent.folderId, relativePath: '' } : undefined;
    const result = await workerClient.request(linked ? { type: 'linked-folder.create-directory', libraryId: target.libraryId,
      linkedFolderId: linked.linkedFolderId, relativePath: linked.relativePath, name }
      : { type: 'folder.create', libraryId: target.libraryId, parentFolderId: target.folderId ?? undefined, name });
    if (!result.ok) throw Error(result.error.message);
    if (result.type !== 'folder.created' && result.type !== 'linked-folder.directory-created') throw Error('文件夹未创建，请重试。');
    return result.folder.folderId;
  },
  openAssets() { mainWindow?.webContents.send(BROWSER_CAPTURE_OPEN_ASSETS); },
};

async function handleSaveIntent(
  intent: SaveIntent,
): Promise<SaveIntentDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const focusedWindow = BrowserWindow.getFocusedWindow();
  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    logger?.info(
      "extension-server.save",
      focusedWindow
        ? "No active library in focused window; dropping save intent."
        : "No focused WorldlineBox window and no fallback browse context; dropping save intent.",
      {
        focusedWindowId: focusedWindow?.id ?? null,
        lastTargetWindowId: lastExtensionTargetWindowId ?? null,
        mainWindowId:
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
        contextWindowCount: focusedContexts.size,
      },
    );
    return { accepted: false, status: 503, reason: "no active library" };
  }

  const targetFolderId =
    intent.targetFolderId !== undefined
      ? intent.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "extension.save-from-url",
    libraryId: saveContext.libraryId,
    targetFolderId,
    sourcePageUrl: intent.sourcePageUrl,
    mediaUrl: intent.mediaUrl,
    mediaType: intent.mediaType,
  };

  try {
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save",
        new Error(`Save failed: ${result.error.message}`),
        {
          code: result.error.code,
          reason: result.error.reason,
        },
      );
      return mapWorkerSaveFailure(result);
    }
    logger?.info("extension-server.save", "Asset saved successfully.", {
      type: result.type,
    });
    if (result.type === "extension.asset-saved" && !result.duplicate) {
      void enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
        result.asset.assetId,
      ]);
    }
    return {
      accepted: true,
      ...(result.type === "extension.asset-saved" && result.duplicate
        ? { duplicate: true as const }
        : {}),
    };
  } catch (error) {
    logger?.error("extension-server.save", error);
    throw error;
  }
}

async function handleSaveOnlineIntent(
  intent: SaveOnlineIntent,
): Promise<SaveIntentDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const saveContext = getExtensionSaveContext();
  if (!saveContext) {
    return { accepted: false, status: 503, reason: "no active library" };
  }

  const targetFolderId =
    intent.targetFolderId !== undefined
      ? intent.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "online.asset.create",
    libraryId: saveContext.libraryId,
    ...(targetFolderId ? { folderId: targetFolderId } : {}),
    url: intent.url,
    ...(intent.kind ? { kind: intent.kind } : {}),
    ...(intent.title?.trim() ? { title: intent.title.trim() } : {}),
  };

  try {
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save-online",
        new Error(`Online save failed: ${result.error.message}`),
        { code: result.error.code, reason: result.error.reason },
      );
      return mapWorkerSaveFailure(result);
    }
    logger?.info("extension-server.save-online", "Online asset saved successfully.");
    return { accepted: true };
  } catch (error) {
    logger?.error("extension-server.save-online", error);
    throw error;
  }
}

async function handleSaveUpload(
  upload: SaveUploadRequest,
): Promise<SaveUploadDisposition> {
  if (!workerClient) {
    return { accepted: false, status: 503, reason: "worker unavailable" };
  }

  const focusedWindow = BrowserWindow.getFocusedWindow();
  const saveRouting = getExtensionSaveRouting();
  const saveContext = saveRouting.context;
  if (!saveContext) {
    logger?.info(
      "extension-server.save-upload",
      focusedWindow
        ? "No active library in focused window; dropping upload."
        : "No focused WorldlineBox window and no fallback browse context; dropping upload.",
      {
        focusedWindowId: focusedWindow?.id ?? null,
        lastTargetWindowId: lastExtensionTargetWindowId ?? null,
        mainWindowId:
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.id : null,
        contextWindowCount: focusedContexts.size,
      },
    );
    return { accepted: false, status: 503, reason: "no active library" };
  }

  if (upload.expectedLibraryId !== undefined && upload.expectedLibraryId !== saveContext.libraryId) {
    return { accepted: false, status: 409, reason: "the original library is no longer active" };
  }
  const targetFolderId = upload.targetCollectionId ? undefined :
    upload.targetFolderId !== undefined
      ? upload.targetFolderId ?? undefined
      : saveContext.selectedFolderId;

  const command: WorkerCommand = {
    type: "extension.save-from-file",
    kind: upload.kind,
    libraryId: saveContext.libraryId,
    targetFolderId,
    sourcePageUrl: upload.sourcePageUrl,
    mediaUrl: upload.mediaUrl,
    stagedFilePath: upload.stagedFilePath,
    contentType: upload.contentType,
    filename: upload.filename,
  };

  try {
    if (upload.targetCollectionId) {
      const collections = await workerClient.request({ type: "collection.list", libraryId: saveContext.libraryId });
      if (!collections.ok) return { accepted: false, status: collections.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
        reason: collections.error.reason ?? collections.error.code };
      if (collections.type !== "collection.list") return { accepted: false, status: 500, reason: "unexpected worker response" };
      if (!collections.collections.some(collection => collection.collectionId === upload.targetCollectionId)) {
        return { accepted: false, status: 422, reason: "target collection not found" };
      }
    }
    const result = await workerClient.request(command);
    if (!result.ok) {
      logger?.error(
        "extension-server.save-upload",
        new Error(`Upload save failed: ${result.error.message}`),
        {
          code: result.error.code,
          reason: result.error.reason,
        },
      );
      return mapWorkerSaveFailure(result);
    }
    if (result.type !== "extension.asset-saved") {
      return { accepted: false, status: 500, reason: "unexpected worker response" };
    }
    if (upload.targetCollectionId) {
      const added = await workerClient.request({ type: "collection.assets.add", libraryId: saveContext.libraryId,
        collectionId: upload.targetCollectionId, assetIds: [result.asset.assetId] });
      if (!added.ok || added.type !== "collection.assets.added") {
        // Import and membership are separate transactions. Keep the saved file
        // and report the partial outcome accurately if the collection changed.
        logger?.error("extension-server.save-upload-collection", new Error("Asset saved but collection membership failed."),
          { assetId: result.asset.assetId, collectionId: upload.targetCollectionId });
        return { accepted: false, status: 422, reason: "asset saved in library root; could not add to target collection" };
      }
    }
    logger?.info("extension-server.save-upload", "Asset saved successfully.", {
      type: result.type,
      byteLength: upload.byteLength,
      assetId: result.asset.assetId,
    });
    if (upload.focusAppAfterSave) {
      focusWorldlineBoxWindow(saveRouting.targetWindowId ?? undefined);
    }
    if (upload.revealInLibrary) {
      publishExtensionSaveCompleted(saveRouting.targetWindowId, {
        type: "extension.save.completed",
        libraryId: saveContext.libraryId,
        asset: result.asset,
      });
    }
    if (!result.duplicate) {
      void enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
        result.asset.assetId,
      ]);
    }
    return {
      accepted: true,
      ...(result.duplicate ? { duplicate: true as const } : {}),
    };
  } catch (error) {
    logger?.error("extension-server.save-upload", error);
    throw error;
  }
}

async function commitSegmentedMediaTransfer(
  transfer: SegmentedMediaCommitInput,
): Promise<{ duplicate?: true }> {
  if (!workerClient) throw new Error("Worker unavailable");
  const result = await workerClient.request({
    type: "extension.save-segmented-video",
    libraryId: transfer.target.libraryId,
    transferId: transfer.sessionId,
    ...(transfer.target.targetFolderId === undefined
      ? {}
      : { targetFolderId: transfer.target.targetFolderId }),
    sourcePageUrl: transfer.sourcePageUrl,
    mediaUrl: transfer.mediaUrl,
    stagingDirectory: transfer.stagingDirectory,
    contentType: "video/mp4",
    filename: transfer.filename,
    protocol: transfer.protocol,
    totalBytes: transfer.totalBytes,
    tracks: transfer.tracks,
  });
  if (!result.ok) {
    if (result.errorCode === "SEGMENTED_SOURCE_VALIDATION") {
      throw new SegmentedSourceValidationError(result.error.reason ?? "The selected video failed media validation.");
    }
    throw new Error(result.error.reason ?? result.error.code);
  }
  if (result.type !== "extension.asset-saved") throw new Error("Unexpected segmented media worker response");

  if (transfer.target.targetCollectionId) {
    const added = await workerClient.request({
      type: "collection.assets.add",
      libraryId: transfer.target.libraryId,
      collectionId: transfer.target.targetCollectionId,
      assetIds: [result.asset.assetId],
    });
    if (!added.ok || added.type !== "collection.assets.added") {
      throw new Error(added.ok ? "Unable to add the asset to its collection" : added.error.reason ?? added.error.code);
    }
  }
  logger?.info("extension-server.segmented-media", "Segmented video saved successfully.", {
    transferId: transfer.sessionId,
    byteLength: transfer.totalBytes,
    assetId: result.asset.assetId,
  });
  if (transfer.focusAppAfterSave) {
    focusWorldlineBoxWindow(transfer.target.targetWindowId ?? undefined);
  }
  if (transfer.revealInLibrary) {
    publishExtensionSaveCompleted(transfer.target.targetWindowId ?? null, {
      type: "extension.save.completed",
      libraryId: transfer.target.libraryId,
      asset: result.asset,
    });
  }
  if (!result.duplicate) {
    void enqueueAutoAnalyzeAfterImport(transfer.target.libraryId, [result.asset.assetId]);
  }
  return result.duplicate ? { duplicate: true } : {};
}

async function cancelSegmentedMediaWorkerTransfer(
  transferId: string,
): Promise<void> {
  if (!workerClient) return;
  const result = await workerClient.request({
    type: "extension.cancel-segmented-video",
    transferId,
  });
  if (!result.ok) throw new Error(result.error.reason ?? result.error.code);
  if (result.type !== "extension.segmented-video.cancelled") {
    throw new Error("Unexpected segmented media cancellation response");
  }
}

function publishLifecycle(event: RendererLifecycleEvent): void {
  const parsed = parseRendererLifecycleEvent(event);
  // Renderer, MCP, deletion and replacement all publish this same boundary.
  // Release only already-created providers, even when no renderer is present.
  if (parsed.type === "library.closed") {
    pausedSemanticLibraries.delete(parsed.libraryId);
    browserService?.closeLibrary(parsed.libraryId);
    void Promise.all([
      embeddingTestIndex?.close(parsed.libraryId),
      embeddingHttpIndex?.close(parsed.libraryId),
    ]).catch((error: unknown) => {
      logger?.error("embedding.library-closed", error, { libraryId: parsed.libraryId });
    });
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext,
    LIBRARY_LIFECYCLE_CHANNEL,
    parsed,
  );
}

async function closeOpenLibrariesBeforeReplacement(): Promise<string[]> {
  const previousPaths: string[] = [];
  if (!workerClient) return previousPaths;
  try {
    const listed = await workerClient.request({ type: "library.list" });
    if (!listed.ok || listed.type !== "library.list") return previousPaths;
    for (const library of listed.libraries) {
      previousPaths.push(library.libraryPath);
      try {
        const closed = await workerClient.request({
          type: "library.close",
          libraryId: library.libraryId,
        });
        if (!closed.ok || closed.type !== "library.closed") continue;
        clearNativeAssetDragCache(library.libraryId);
        clearActiveRecentLibrary(recentLibraryPath(), closed.libraryId, (error) => {
          logger?.error("recent-library.clear", error);
        });
        publishLifecycle({
          type: "library.closed",
          libraryId: library.libraryId,
        });
      } catch (error) {
        logger?.error("external-library-open.close-previous", error, {
          libraryId: library.libraryId,
        });
      }
    }
  } catch (error) {
    logger?.error("external-library-open.list-previous", error);
  }
  return previousPaths;
}

async function reopenLibrariesAfterFailedReplacement(
  libraryPaths: readonly string[],
): Promise<void> {
  if (!workerClient || libraryPaths.length === 0) return;
  for (const selectedLibraryPath of libraryPaths) {
    try {
      const opened = await workerClient.request({
        type: "library.open",
        selectedLibraryPath,
      });
      if (!opened.ok || opened.type !== "library.opened") continue;
      publishLifecycle({
        type: "library.opened",
        library: {
          libraryId: opened.library.libraryId,
          displayName: opened.library.displayName,
          displayPath: opened.library.libraryPath,
        },
        source: "replacement-restore",
      });
    } catch (error) {
      logger?.error("external-library-open.restore-previous", error, {
        selectedLibraryPath,
      });
    }
  }
}

async function publishAssetChange(event: AssetChangeEvent): Promise<void> {
  const parsed = parseAssetChangeEvent(event);
  // Asset changes can invalidate a cached source path (delete, relink, move,
  // or replacement). Artifact-only library changes use the separate
  // library.changed channel and do not evict the viewer's hot path.
  sourcePathCache.clearLibrary(parsed.libraryId);
  evictArtifactPathCache(parsed.libraryId);
  if (parsed.nativeDragPathsChanged === true || parsed.source === "watcher") {
    const visibleDragIds = lastVisibleDragAssetIds.get(parsed.libraryId);
    clearNativeAssetDragCache(parsed.libraryId);
    if (visibleDragIds) {
      lastVisibleDragAssetIds.set(parsed.libraryId, visibleDragIds);
      nativeAssetDragPrimer.scheduleVisible(parsed.libraryId, visibleDragIds);
    }
  }
  embeddingTestIndex?.catchUp(parsed.libraryId);
  embeddingHttpIndex?.catchUp(parsed.libraryId);
  pluginActivationCoordinator?.fanOutDomainEvent(createPluginDomainEvent({
    kind: 'asset.changed',
    libraryId: parsed.libraryId,
    summary: {
      changedCount: parsed.changedCount,
      missingCount: parsed.missingCount,
      ...(parsed.source === undefined ? {} : { source: parsed.source }),
    },
  }));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext,
    ASSET_CHANGE_CHANNEL,
    parsed,
  );
}

function publishAssetsImported(event: AssetImportedEvent): void {
  const parsed = parseAssetImportedEvent(event);
  const domainEvent = createPluginDomainEvent({
    kind: 'asset.imported',
    libraryId: parsed.libraryId,
    summary: {
      assetIds: parsed.assetIds,
      source: parsed.source,
      ...(parsed.targetFolderId === undefined ? {} : { targetFolderId: parsed.targetFolderId }),
    },
  });
  pluginActivationCoordinator?.fanOutDomainEvent(domainEvent);
}

async function publishLibraryChanged(event: LibraryChangedEvent): Promise<void> {
  const parsed = parseLibraryChangedEvent(event);
  // `library.changed` is also emitted for immutable derived-artifact writes.
  // Advancing the Main-side path-cache generation here races a thumbnail
  // response that is already resolving: the path lookup returns a valid new
  // artifact, but the generation check rejects it as stale. The Renderer then
  // sees a transient protocol failure and permanently replaces the image with
  // its broken-file fallback. Asset/source mutations use asset.changed and
  // explicitly clear this cache; close/reopen paths clear it as well.
  pluginActivationCoordinator?.fanOutDomainEvent(createPluginDomainEvent({
    kind: 'library.changed',
    libraryId: parsed.libraryId,
    summary: {
      changeSequence: parsed.changeSequence,
    },
  }));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext,
    LIBRARY_CHANGED_CHANNEL,
    parsed,
  );
}

function publishExtensionSaveCompleted(
  windowId: number | null,
  event: ExtensionSaveCompletedEvent,
): void {
  const target =
    windowId === null
      ? mainWindow
      : BrowserWindow.getAllWindows().find((window) => window.id === windowId);
  if (!target || target.isDestroyed()) return;
  target.webContents.send(
    EXTENSION_SAVE_COMPLETED_CHANNEL,
    parseExtensionSaveCompletedEvent(event),
  );
}

function publishProgress(event: ProgressEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext, PROGRESS_CHANNEL, event);
}

function publishAiProgress(event: AiProgressEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext, AI_PROGRESS_CHANNEL, parseAiProgressEvent(event));
}

function publishAiCompleted(event: AiAnalysisCompletedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext,
    AI_COMPLETED_CHANNEL,
    parseAiAnalysisCompletedEvent(event),
  );
}

function publishAiCleared(event: AiContentClearedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcastToWorkspaceWindows(workspaceContext,
    AI_CLEARED_CHANNEL,
    parseAiContentClearedEvent(event),
  );
}

async function enqueueAutoAnalyzeAfterImport(
  libraryId: string,
  importedAssetIds: string[],
  folderId?: string,
): Promise<void> {
  try {
    const resolved = await resolveLibraryAiConfig(libraryId);
    const config = resolved.effective;
    if (!isAssetAiAnalysisEnabled() || !config.autoAnalyzeEnabled || !config.hasKey || !config.apiFormat) return;
    if ((importedAssetIds.length === 0 && !folderId) || !workerClient) return;

    const result = await workerClient.request({
      type: "ai.enqueue-analysis",
      libraryId,
      ...(importedAssetIds.length > 0 ? { assetIds: importedAssetIds } : {}),
      ...(folderId ? { folderId } : {}),
    });
    if (result.ok && result.type === "ai.jobs.enqueued") {
      logger?.info(
        "auto-analyze",
        `Enqueued ${result.enqueued} AI analysis jobs after import.`,
      );
      await processAiQueue(libraryId);
    }
  } catch (error) {
    logger?.error("auto-analyze", error);
    // Non-blocking: import succeeded regardless of AI enqueue failure.
  }
}

async function processAiQueue(libraryId: string): Promise<void> {
  if (!isAssetAiAnalysisEnabled()) return;
  try {
    const config = loadAiConfig();
    aiQueueScheduler.setRetryPolicy(config.reliabilitySettings);
    await aiQueueScheduler.trigger(libraryId);
  } catch (error) {
    logger?.error("ai.queue.config", error, { libraryId });
  }
}

/** Global menu preference: linked-folder assets with a missing source stay listed. */
let showMissingLinkedFiles = true;

/** Shared post-open hook for dialog opens and startup recent-library restore. */
function pluginThumbnailExtensionsFor(libraryId: string): string[] {
  const extensions = new Set<string>();
  for (const provider of pluginActivationCoordinator?.listActiveProviders(libraryId) ?? []) {
    if (provider.kind !== 'thumbnail') continue;
    for (const raw of provider.extensions ?? []) {
      const extension = raw.replace(/^\./u, '').toLowerCase();
      if (/^[a-z0-9][a-z0-9+_-]*$/u.test(extension)) extensions.add(extension);
    }
  }
  return [...extensions];
}

async function syncPluginThumbnailExtensions(): Promise<void> {
  const client = workerClient;
  if (!client) return;
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') return;
  for (const library of listed.libraries) {
    client.publishPluginThumbnailExtensions(
      library.libraryId,
      pluginThumbnailExtensionsFor(library.libraryId),
    );
  }
}

async function notifyLibraryOpenedSideEffects(input: {
  libraryId: string;
  libraryDirectory: string;
}): Promise<void> {
  await refreshLibraryAiSettingsCache(input.libraryId).catch(() => undefined);
  void processAiQueue(input.libraryId);
  try {
    await pluginActivationCoordinator?.onLibraryOpened({
      libraryId: input.libraryId,
      libraryDirectory: input.libraryDirectory,
    });
  } catch (error) {
    logger?.error("plugin.activation.library-opened", error, {
      libraryId: input.libraryId,
    });
  }
  // Global plugin activation uses an internal pseudo-library. Once the real
  // library is open, tick only jobs explicitly enqueued or retried in this
  // application session; interrupted rows are never auto-recovered.
  pluginJobScheduler?.tick(input.libraryId);
  await syncPluginThumbnailExtensions();
  workerClient?.publishShowMissingLinkedFiles(showMissingLinkedFiles);
}

const aiQueueCancelEpochByLibrary = new Map<string, number>();

function cancelAiQueue(libraryId: string): void {
  aiQueueCancelEpochByLibrary.set(
    libraryId,
    (aiQueueCancelEpochByLibrary.get(libraryId) ?? 0) + 1,
  );
  aiQueueScheduler.cancelLibrary(libraryId);
}

async function processAiQueueBatch(
  libraryId: string,
  maxJobs: number,
): Promise<{ processed: number; requeued: number }> {
  const startCancelEpoch = aiQueueCancelEpochByLibrary.get(libraryId) ?? 0;
  let resolved: Awaited<ReturnType<typeof resolveLibraryAiConfig>>;
  try {
    resolved = await resolveLibraryAiConfig(libraryId);
  } catch (error) {
    logger?.error("ai.queue.config", error, { libraryId });
    return { processed: 0, requeued: 0 };
  }
  const config = resolved.effective;
  if (resolved.bindingStatus === "missing_profile") {
    return { processed: 0, requeued: 0 };
  }
  const activeProfile = config.profiles.find(
    (profile) => profile.id === resolved.resolvedProfileId,
  );
  const legacyFallbackAvailable = !activeProfile
    && resolved.resolvedProfileId === null
    && !hasCompletedAiProfileMigration()
    && Boolean(config.apiFormat);
  if (!config.hasKey || !workerClient || (!activeProfile && !legacyFallbackAvailable)) {
    return { processed: 0, requeued: 0 };
  }
  try {
    const baseProfile = activeProfile ?? legacyAiConnectionProfile({
      apiFormat: config.apiFormat,
      model: config.model,
      baseUrl: config.baseUrl,
    });
    const profile = {
      ...baseProfile,
      model: config.model || baseProfile.model,
    };
    const apiKey = activeProfile
      ? getDecryptedProfileApiKey(activeProfile.id)
      : getDecryptedApiKey();
    const connection = captureAiConnectionSnapshot(profile, apiKey);
    // Keep each Worker admission bounded. A 32-job batch with 16 external
    // waits used to be one long scheduler request; slice it into short
    // continuations so claim/commit ownership is reacquired between waves.
    const sliceSize = Math.max(1, Math.min(config.concurrencyLimit, 8));
    let processed = 0;
    let requeued = 0;
    while (processed < maxJobs && isAssetAiAnalysisEnabled()) {
      if ((aiQueueCancelEpochByLibrary.get(libraryId) ?? 0) !== startCancelEpoch) break;
      const requested = Math.min(sliceSize, maxJobs - processed);
      const result = await workerClient.request({
        type: "ai.process-queue",
        libraryId,
        apiFormat: connection.apiFormat,
        model: connection.model,
        apiKey: connection.apiKey,
        ...(connection.baseUrl.trim() ? { baseUrl: connection.baseUrl.trim() } : {}),
        enabledFields: {
          description: config.descriptionEnabled,
          tags: config.tagEnabled,
          rating: config.ratingEnabled,
        },
        analysisSettings: toWireAiAnalysisSettings(config.analysisSettings),
        languages: config.languages,
        concurrencyLimit: config.concurrencyLimit,
        maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
        requestTimeoutMs: config.reliabilitySettings.requestTimeoutMs,
        maxAttempts: config.reliabilitySettings.maxAttempts,
        maxJobs: requested,
      });
      if (!result.ok) {
        logger?.error(
          "ai.queue.process",
          new Error(`Worker rejected AI queue batch: ${result.error.code}`),
        );
        break;
      }
      if (result.type !== "ai.jobs.processed") {
        logger?.error(
          "ai.queue.process",
          new Error(`Unexpected AI queue result: ${result.type}`),
        );
        break;
      }
      processed += result.processed;
      requeued += result.requeued;
      if (result.requeued > 0 || result.processed < requested) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { processed, requeued };
  } catch (error) {
    logger?.error("ai.queue.process", error);
    return { processed: 0, requeued: 0 };
  }
}

function createNativeDialogHost(preferred?: BrowserWindow): NativeDialogHost {
  return {
    getLocale: () => appLocale,
    getMainWindow: () => preferred ?? windowRouter.lastFocusedWindow() ?? mainWindow ?? null,
    isE2e: () => !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1",
  };
}

async function selectAutomationScriptToOpen(): Promise<string | undefined> {
  return selectOpenFile(
    createNativeDialogHost(),
    'openAutomationScript',
    process.env.WORLDLINEBOX_E2E_OPEN_AUTOMATION_SCRIPT,
    [{ name: 'WorldlineBox scripts', extensions: ['worldlinebox.js', 'worldlinebox.ts'] }],
  );
}

async function selectAutomationScriptToSave(): Promise<string | undefined> {
  return selectSavePath(
    createNativeDialogHost(),
    'saveAutomationScript',
    process.env.WORLDLINEBOX_E2E_SAVE_AUTOMATION_SCRIPT,
    {
      defaultPath: 'Untitled.worldlinebox.ts',
      filters: [{ name: 'WorldlineBox scripts', extensions: ['worldlinebox.js', 'worldlinebox.ts'] }],
    },
  );
}

async function selectImportSources(
  sourceKind: "files" | "folder",
): Promise<string[] | undefined> {
  return selectImportSourcesDialog(createNativeDialogHost(), sourceKind);
}

async function selectDirectory(
  dialogId: "createLibrary" | "openLibrary",
): Promise<string | undefined> {
  return selectLibraryDirectory(createNativeDialogHost(), dialogId);
}

async function selectPluginPackageForInstall(
  sourceKind: "zip" | "folder",
): Promise<string | undefined> {
  return selectPluginPackage(
    createNativeDialogHost(),
    sourceKind,
    process.env.WORLDLINEBOX_E2E_PLUGIN_PACKAGE,
  );
}

let cachedSyncDeviceId: string | undefined;

/** WorldlineBox-xffq：每台设备的稳定同步身份（userData 持久化，非敏感）。 */
function syncDeviceId(): string {
  if (cachedSyncDeviceId) return cachedSyncDeviceId;
  const file = path.join(app.getPath('userData'), 'sync-device.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as { deviceId?: string };
    if (typeof parsed.deviceId === 'string' && parsed.deviceId.length > 0) {
      cachedSyncDeviceId = parsed.deviceId;
      return parsed.deviceId;
    }
  } catch {
    // 首次运行。
  }
  const deviceId = randomUUID();
  try {
    writeFileSync(file, JSON.stringify({ deviceId }), 'utf-8');
  } catch {
    // 写入失败仍返回本次进程内稳定 ID。
  }
  cachedSyncDeviceId = deviceId;
  return deviceId;
}

async function commandFor(
  request: RendererRequest,
  onExternalSourceSelected?: (kind: "eagle" | "billfish") => void,
): Promise<WorkerCommand | undefined> {
  switch (request.type) {
    case "library.create.request":
    case "library.open.request":
    case "library.recovery-report.request":
    case "library.inspect-eagle.request":
    case "library.inspect-billfish.request":
    case "library.inspect-eagle.cancel.request":
    case "library.inspect-billfish.cancel.request":
    case "library.open-eagle.request":
    case "library.open-billfish.request":
    case "library.close.request":
    case "library.rename.request":
    case "library.confirm-delete-from-disk.request":
    case "library.delete-from-disk.request":
    case "library.list.request":
    case "history.status.request":
    case "history.undo.request":
    case "history.redo.request":
    case "library.list-recent.request":
    case "library.open-recent.request":
    case "library.forget-recent.request":
    case "library.relink-recent.request":
    case "library.open-cancel.request":
    case "library.choose-path.request":
    case "library.choose-create-location.request": {
      return executeLibraryMainCommand(request, {
        selectDirectory,
        createNativeDialogHost,
        cleanupExternalSource,
        getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
        setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
        getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
        setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
        materializeSelectedExternalLibrary,
        rememberExternalSource,
      }, onExternalSourceSelected);
    }
    case "folder.create.request":
    case "folder.rename.request":
    case "appearance.set.request":
    case "folder.cover.set.request":
    case "folder.cover.clear.request":
    case "folder.cover.set-asset.request":
    case "folder.list.request":
    case "folder.browse-entries.request":
    case "folder.filtered-counts.request":
    case "folder.entries-request":
    case "folder.indexed-bytes.request":
    case "folder.find-duplicates.request":
    case "folder.trash.request":
    case "selection.trash.request":
    case "folder.delete-from-disk.request":
    case "linked-folder.remove.request":
    case "linked-folder.delete-subtree.request":
    case "linked-folder.create-directory.request":
    case "linked-folder.rename-directory.request":
    case "folder.open-in-file-manager.request":
    case "folder.open-with.request":
    case "folder.copy-path.request":
    case "folder.copy.request":
    case "folder.paste.request":
    case "folder.clone.request":
    case "folder.move.request": {
      return executeFolderMainCommand(request, { createNativeDialogHost });
    }
    case "asset.list.request": {
      return executeAssetQueryMainCommand(request);
    }
    case "asset.import-files.request":
    case "asset.import-folder.request":
    case "asset.import-eagle.request":
    case "asset.import-billfish.request":
    case "asset.import.space-resolve.request":
    case "asset.import.undo.request":
    case "asset.import-drop.request":
    case "asset.resolve-dropped-paths.request":
    case "asset.import-sequence.confirm":
    case "asset.import-drop-invalid.report":
    case "asset.import-web.request":
    case "asset.import-web-invalid.report":
    case "asset.import-clipboard.request":
    case "asset.import.resolve":
    case "asset.import.skip-source-failure":
    case "asset.import.abandon":
    case "asset.refresh.request":
    case "asset.import-linked.request": {
      return executeAssetIngestionMainCommand(request, {
        selectImportSources,
        createNativeDialogHost,
        materializeSelectedExternalLibrary,
        rememberExternalSource,
        fallbackDirectoryForLibraryId,
        isUnpackagedE2e: () => !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1",
      });
    }
    case "linked-folder.list.request":
    case "linked-folder.relink.request":
    case "linked-folder.relink-batch.apply.request":
    case "linked-folder.rules.get.request":
    case "linked-folder.rules.set.request": {
      return executeLinkedFolderMainCommand(request, {
        createNativeDialogHost,
      });
    }
    case "ignore.list.request":
    case "ignore.gitignore.get.request":
    case "ignore.gitignore.preview.request":
    case "ignore.gitignore.set.request":
    case "ignore.set.request": {
      return executeIgnoreMainCommand(request);
    }
    case "linked-folder.assets.copy.request":
    case "linked-folder.convert.request":
    case "linked-folder.move-managed.request": {
      return executeLinkedFolderMainCommand(request, {
        createNativeDialogHost,
      });
    }
    case "tag.list.request":
    case "tag.create.request":
    case "tag.rename.request":
    case "tag.delete.request":
    case "tag.delete-many.request":
    case "tag.merge.request":
    case "tag.cooccurrence.request":
    case "tag.assign.request":
    case "tag.remove.request": {
      return executeTagMainCommand(request);
    }
    case "collection.list.request":
    case "collection.create.request":
    case "collection.update.request":
    case "collection.reorder.request":
    case "collection.delete.request":
    case "collection.assets.add.request":
    case "collection.assets.remove.request":
    case "collection.assets.reorder.request":
    case "collection.assets.list.request":
    case "collection.assets.memberships.request": {
      return executeCollectionMainCommand(request);
    }
    case "asset.metadata.get.request":
    case "asset.extracted-metadata.get.request":
    case "asset.color-space.set.request":
    case "asset.metadata.set.request":
    case "asset.metadata.backfill.request":
    case "asset.rating.set.request":
    case "asset.search.request": {
      return executeAssetQueryMainCommand(request);
    }
    case "browse.session.open.request":
    case "browse.session.page.request":
    case "browse.session.ids.request":
    case "browse.session.close.request":
    case "library.navigation-summary.request":
    case "ai.search-plan.request": {
      return executeBrowseSessionMainCommand(request);
    }
    case "smart-collection.list.request":
    case "smart-collection.create.request":
    case "smart-collection.update.request":
    case "smart-collection.delete.request":
    case "smart-collection.execute.request": {
      return executeSmartCollectionMainCommand(request);
    }
    case "asset.trash.request":
    case "asset.sequence.create.request":
    case "asset.sequence.dissolve.request":
    case "asset.sequence.dissolve-batch.request":
    case "asset.sequence.set-fps.request":
    case "asset.restore.request":
    case "asset.restore-preview.request":
    case "asset.move.request":
    case "asset.move-undo.request":
    case "asset.copy.request":
    case "asset.copy-undo.request":
    case "asset.rename-file.request":
    case "asset.zip.list.request":
    case "asset.zip.read-entry.request":
    case "asset.text.create.request":
    case "asset.text.read.request":
    case "asset.text.save.request":
    case "asset.delete-permanent.request":
    case "asset.delete-from-disk.request":
    case "trash.list.request":
    case "trash.list-folders.request":
    case "trash.restore-folder.request":
    case "trash.purge.request":
    case "asset.delete-linked.request":
    case "asset.relink.request":
    case "asset.relink-batch.preview-at-root.request":
    case "asset.relink-batch.request":
    case "asset.relink-batch.apply.request":
    case "linked-folder.relink-batch.preview.request":
    case "asset.relink-batch.cancel.request": {
      return executeAssetMutationMainCommand(request, {
        createNativeDialogHost,
        consumeRelinkPreview: (libraryId, previewId) =>
          pendingRelinkPreviews.consume(libraryId, previewId),
      });
    }
    case "library.export.request":
    case "library.export.cancel.request":
    case "library.import.request":
    case "library.import-zip.request":
    case "library.import.cancel.request":
    case "asset.delete-cancel.request":
    case "library.import.copy.request":
    case "library.import.open-in-place.request": {
      return executeLibraryTransferMainCommand(request, {
        createNativeDialogHost,
        downloadsPath: () => app.getPath("downloads"),
        pendingImportSources,
      });
    }
    case "ai.config.get.request":
    case "ai.analysis-enabled.request":
    case "ai.config.set.request":
    case "ai.library-config.get.request":
    case "ai.library-config.set.request":
    case "ai.profiles.save.request":
    case "ai.profiles.activate.request":
    case "ai.profiles.delete.request":
    case "ai.list-models.request":
    case "ai.test-connection.request":
    case "ai.clear-content.request": {
      return executeAiMainCommand(request, {
        loadAiConfig,
        getDecryptedApiKey,
        loadAiConfigForLibrary: loadAiConfigForLibrarySync,
        getDecryptedApiKeyForLibrary: getDecryptedApiKeyForLibrarySync,
      });
    }
    case "media.job-summary.request":
    case "media.set-audio-preview-preference.request":
    case "asset.rotate-image-content.request":
    case "media.list-jobs.request":
    case "plugin.list-jobs.request":
    case "media.pause-jobs.request":
    case "media.resume-jobs.request":
    case "media.cancel-jobs.request":
    case "media.retry-jobs.request": {
      return executeMediaJobMainCommand(request);
    }
    case "ai.pause-jobs.request":
    case "ai.resume-jobs.request":
    case "ai.cancel-jobs.request":
    case "ai.retry-jobs.request":
    case "ai.status.request":
    case "ai.pending-assets.request":
    case "asset.analyze.request":
    case "assets.analyze.request":
    case "ai.content.get.request": {
      if ((request.type === "ai.cancel-jobs.request" || request.type === "ai.pause-jobs.request")
        && request.jobIds === undefined) {
        cancelAiQueue(request.libraryId);
      }
      return executeAiMainCommand(request, {
        loadAiConfig,
        getDecryptedApiKey,
        loadAiConfigForLibrary: loadAiConfigForLibrarySync,
        getDecryptedApiKeyForLibrary: getDecryptedApiKeyForLibrarySync,
      });
    }
    case "asset.thumbnail.request":
    case "asset.thumbnail.visible-window.request": {
      return executeMediaPathMainCommand(request);
    }
    case "sync.asset-card-status.request":
    case "sync.probe.request":
    case "sync.preview.request":
    case "sync.run.request":
    case "sync.list-remote-libraries.request":
    case "sync.open-remote-library.request":
    case "sync.cancel-open-remote-library.request": {
      return executeSyncMainCommand(request, {
        resolveSyncServerCredentials,
        syncDeviceId,
        createNativeDialogHost,
      });
    }
    case "model.resolve-companions.request":
    case "model.convert-fbx.request":
    case "model.materials.get.request":
    case "model.materials.set.request":
    case "model.materials.reset.request":
    case "model.pick-texture-file.request":
    case "asset.custom-cover.set.request":
    case "asset.custom-cover.set-from-dialog.request":
    case "asset.custom-cover.clear.request":
    case "asset.preview.request":
    case "asset.close-preview.request":
    case "asset.preview-error.report":
    case "asset.recovery-probe.request":
    case "asset.open-external.request":
    case "asset.open-with.request":
    case "asset.reveal-in-folder.request":
    case "asset.copy-file-path.request":
    case "asset.copy-files.request":
    case "asset.retry-artifact.request":
    case "library.regenerate-thumbnails.request": {
      return executeMediaPathMainCommand(request);
    }
    case 'asset.clipboard-state.request':
      // Clipboard state is resolved in Main before commandFor dispatch.
      return undefined;
    case "sync.servers.list.request":
    case "sync.servers.upsert.request":
    case "sync.servers.delete.request":
    case "sync.library.binding.save.request":
    case "sync.library.binding.get.request":
    case "sync.preflight-open-remote-library.request": {
      return executeSyncMainCommand(request, {
        resolveSyncServerCredentials,
        syncDeviceId,
        createNativeDialogHost,
      });
    }
    case "embedding.models.list.request":
    case "embedding.global.get.request":
    case "embedding.global.save.request":
    case "embedding.local-text.status.request":
    case "embedding.local-text.install.request":
    case "embedding.local-text.delete.request":
    case "embedding.device.status.request":
    case "embedding.device.test.request":
    case "embedding.device.cancel.request":
    case "device.hardware.status.request":
    case "embedding.models.upsert.request":
    case "embedding.models.delete.request":
    case "embedding.models.set-default.request":
    case "embedding.services.list.request":
    case "embedding.services.save.request":
    case "embedding.services.delete.request":
    case "embedding.services.probe.request":
    case "embedding.services.grant.request":
    case "embedding.binding.get.request":
    case "embedding.binding.save.request":
    case "embedding.install.status.request":
    case "embedding.install.start.request":
    case "embedding.install.delete.request":
    case "embedding.index.status.request":
    case "embedding.search.request":
    case "embedding.similar.request":
      return undefined;
    case "online.asset.create.request":
      return { ...request, type: "online.asset.create" };
    case "online.asset.read.request":
      return { ...request, type: "online.asset.read" };
    case "online.asset.update.request":
      return { ...request, type: "online.asset.update" };
    case "online.asset.refresh.request":
      return { ...request, type: "online.asset.refresh" };
    case "online.asset.download-video.request":
      return { ...request, type: "online.asset.download-video" };
    case "online.asset.save-frame.request":
      return { ...request, type: "online.asset.save-frame" };
    case "online.asset.set-cover.request": {
      if (request.imageBase64) {
        return {
          type: "online.asset.set-cover",
          libraryId: request.libraryId,
          assetId: request.assetId,
          imageBase64: request.imageBase64,
          ...(request.mimeType ? { mimeType: request.mimeType } : {}),
        };
      }
      if (!request.webContentsId) {
        throw new Error("Screenshot capture requires either image data or a webview target.");
      }
      const target = webContents.fromId(request.webContentsId);
      if (!target || target.isDestroyed() || !onlineGuestIds.has(target.id)) {
        throw new Error("Target webview is unavailable for screenshot capture.");
      }
      const captured = await target.capturePage();
      if (captured.isEmpty()) {
        throw new Error("Captured webpage screenshot is empty.");
      }
      const jpeg = captured.toJPEG(90);
      if (jpeg.byteLength === 0) {
        throw new Error("Captured webpage screenshot is empty.");
      }
      return {
        type: "online.asset.set-cover",
        libraryId: request.libraryId,
        assetId: request.assetId,
        imageBase64: jpeg.toString("base64"),
        mimeType: "image/jpeg",
      };
    }
    default:
      return assertNever(request);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Renderer request: ${String(value)}`);
}

/**
 * Per-request Main-side trace for library lifecycle requests.
 *
 * A switch that stops printing Renderer stage markers, never reaches the
 * Worker and logs no error is otherwise unattributable: Main's own dispatch
 * point has to say whether the request was even handled. Opt-in per measurement
 * (WORLDLINEBOX_E2E_LIBRARY_TRACE=1) so ordinary E2E runs do not gain log volume.
 */
function libraryRequestTraceEnabled(): boolean {
  return process.env.WORLDLINEBOX_E2E === "1"
    && process.env.WORLDLINEBOX_E2E_LIBRARY_TRACE === "1";
}

const pausedSemanticLibraries = new Set<string>();

function assetEmbeddingRuntime(): EmbeddingModelRuntime {
  return {
    readGlobalSettings: () => ({ version: 1, selectionId: 'embeddinggemma-2-compact' }),
    writeGlobalSettings: () => undefined,
    invalidateGlobalEmbedding: () => globalEmbeddingService?.invalidate() ?? Promise.resolve(),
    textInstaller: textEmbeddingInstaller(),
    readCatalog: readEmbeddingModels,
    writeCatalog: writeEmbeddingModels,
    readServices: readEmbeddingServices,
    writeServices: writeEmbeddingServices,
    serviceCredentials: {
      has: (id) => existsSync(embeddingServiceKeyPath(id)),
      read: readEmbeddingServiceKey,
      write: writeEmbeddingServiceKey,
      delete: deleteEmbeddingServiceKey,
    },
    userDataPath: () => app.getPath("userData"),
    homePath: () => app.getPath("home"),
    readBindings: readEmbeddingBindings,
    writeBindings: writeEmbeddingBindings,
    get embeddingIndex() { return embeddingIndex(); },
    get embeddingHttpIndex() { return embeddingHttp(); },
    stopGemmaIndex: (libraryId) => embeddingTestIndex?.close(libraryId),
    stopHttpIndex: (libraryId) => embeddingHttpIndex?.close(libraryId),
    onInstallProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        broadcastToWorkspaceWindows(workspaceContext, EMBEDDING_INSTALL_PROGRESS_CHANNEL, event);
      }
    },
    logError: (scope, error, context) => {
      logger?.error(scope, error, context);
    },
  };
}

async function handleLibraryRequest(
  input: unknown,
  options: { consumerId: string; senderWindow?: BrowserWindow },
): Promise<RendererResult> {
  if (libraryRequestTraceEnabled()) {
    logger?.info("diag.library-request.enter", "Library request entered Main.", {
      requestType: (input as { type?: unknown } | null)?.type,
    });
  }
  let operation: "create" | "open" | "import" | "open-eagle" | "open-billfish" | undefined;
  let clipboardStageDirectory: string | undefined;
  let pastedAssetClipboardSnapshot: FileClipboardSnapshot | undefined;
  let pastedFileClipboardMoveSnapshot: FileClipboardSnapshot | undefined;
  let command: WorkerCommand | undefined;
  let retainExternalSource = false;
  let deleteFromDiskLibraryId: string | undefined;
  let relinkPreviewContext:
    | { libraryId: string; previewId: string }
    | undefined;
  let previousLibraryPaths: string[] = [];
  let openCancellation: ActiveLibraryOpenCancellation | undefined;
  let navigationTrace: {
    navigationId: string;
    rendererStartedAtEpochMs?: number;
    mainEnteredAt: number;
    workerReturnedAt?: number;
  } | undefined;
  let timedNavigationRequestType: string | undefined;
  let navigationWorkerResumedAt: number | undefined;
  const logNavigationMainStage = (stage: string, fields: Record<string, number> = {}): void => {
    if (!timedNavigationRequestType) return;
    observeLibraryNavigationTiming(() => logger?.info(
      'library.navigation.main', 'Library navigation Main result boundary.', {
        requestType: timedNavigationRequestType, stage,
        observedAtEpochMs: performance.timeOrigin + performance.now(), ...fields,
      }));
  };
  const navigationTraceEnabled =
    process.env.WORLDLINEBOX_NAVIGATION_TRACE === "1" || libraryRequestTraceEnabled();
  const logNavigationStage = (
    stage: string,
    fields: Record<string, unknown> = {},
  ): void => {
    if (!navigationTraceEnabled || !navigationTrace) return;
    logger?.info("performance.navigation", "Browse navigation performance stage.", {
      navigationId: navigationTrace.navigationId,
      stage,
      ...fields,
    });
  };
  try {
    const request = parseRendererRequest(input);
    if (options.senderWindow && options.senderWindow !== mainWindow && !allowsSecondaryRequest(request)) {
      return cancelled();
    }
    if (request.type === "asset.thumbnail.visible-window.request") {
      lastVisibleDragAssetIds.set(request.libraryId, [...request.assetIds]);
      nativeAssetDragPrimer.scheduleVisible(request.libraryId, request.assetIds);
    } else if (request.type === "browse.session.open.request"
      || request.type === "browse.session.page.request") {
      lastVisibleDragAssetIds.delete(request.libraryId);
      nativeAssetDragPrimer.cancelScheduledVisible(request.libraryId);
    }
    if (request.type.endsWith('.request')
      && isLibraryNavigationTimingCommand(request.type.slice(0, -'.request'.length))) {
      timedNavigationRequestType = request.type;
    }
    if (request.type === "browse.session.open.request" && request.navigationId) {
      navigationTrace = {
        navigationId: request.navigationId,
        ...(request.navigationStartedAtEpochMs === undefined
          ? {}
          : { rendererStartedAtEpochMs: request.navigationStartedAtEpochMs }),
        mainEnteredAt: performance.now(),
      };
      logNavigationStage("main-enter", {
        ...(navigationTrace.rendererStartedAtEpochMs === undefined
          ? {}
          : { rendererToMainMs: Math.max(0, Date.now() - navigationTrace.rendererStartedAtEpochMs) }),
      });
    }

    const libraryOwnedResult = await tryHandleLibraryOwnedRequest(request, {
      getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
      logInfo: (scope, message) => {
        logger?.info(scope, message);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      selectDirectory,
      recentLibraryPath,
      readRecentLibraryEntries,
      removeRecentLibrary,
      refreshApplicationMenuRecentLibraries,
      cleanupExternalSource,
      getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
      setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
      getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
      setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
    });
    if (libraryOwnedResult) return libraryOwnedResult;
    openCancellation = isLibraryOpenRequest(request)
      ? { cancelled: false }
      : undefined;
    if (openCancellation) activeLibraryOpenCancellation = openCancellation;

    if (request.type === "library.confirm-delete-from-disk.request") {
      pendingLibraryDeleteConfirmation = undefined;
      const libraryPath = await confirmCriticalLibraryDeletion(request.libraryId);
      if (!libraryPath) return cancelled();
      const confirmationToken = randomUUID();
      pendingLibraryDeleteConfirmation = {
        token: confirmationToken,
        libraryId: request.libraryId,
        libraryPath,
        consumerId: options.consumerId,
        expiresAt: Date.now() + 60_000,
      };
      return { ok: true, type: "library.delete-from-disk.confirmed", confirmationToken };
    }
    if (request.type === "library.delete-from-disk.request" && request.confirmationToken) {
      const confirmation = pendingLibraryDeleteConfirmation;
      if (
        confirmation?.token !== request.confirmationToken ||
        confirmation.libraryId !== request.libraryId ||
        confirmation.consumerId !== options.consumerId ||
        confirmation.expiresAt <= Date.now()
      ) return cancelled();
      pendingLibraryDeleteConfirmation = undefined;
      if ((await findOpenLibraryForDeletion(request.libraryId))?.libraryPath !== confirmation.libraryPath) {
        return cancelled();
      }
    } else if (criticalRendererRequest(request)) {
      logger?.info(
        'critical-confirmation.route',
        'Routing a renderer request through the critical confirmation window.',
        { requestType: request.type },
      );
      if (!(await confirmCriticalRendererRequest(request, options.senderWindow))) return cancelled();
    }

    const deleteFromDiskLibraryIdFromRequest = maybeBeginLibraryDeleteFromDisk(request, {
      beginFence: beginLibraryDeleteMediaFence,
      clearNativeAssetDragCache,
    });
    if (deleteFromDiskLibraryIdFromRequest) {
      deleteFromDiskLibraryId = deleteFromDiskLibraryIdFromRequest;
    }

    const ingestionOwnedResult = await tryHandleIngestionOwnedRequest(request, {
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (ingestionOwnedResult) return ingestionOwnedResult;

    // WorldlineBox-xffq: 同步服务器与库绑定是 Main 本地配置（凭据经 safeStorage）。
    const syncOwnedResult = await tryHandleSyncOwnedRequest(request, {
      readSyncServers,
      writeSyncServers,
      readSyncBindings,
      writeSyncBindings,
      encryptPassword: (password) =>
        safeStorage.encryptString(password).toString("base64"),
      pickOpenSyncLibraryParent: async () =>
        (await selectOpenDirectory(
          createNativeDialogHost(),
          "openSyncLibraryDestination",
          process.env.WORLDLINEBOX_E2E_OPEN_SYNC_LIBRARY_PARENT,
          { createDirectory: true },
        )) ?? null,
      syncNow: (libraryId) => {
        const manual = manualSyncRuns.get(libraryId);
        if (manual) {
          const binding = readSyncBindings()[libraryId];
          // The in-flight manual run already covers this binding. A rebind to
          // another remote still needs one run after the manual one finishes.
          if (bindingNeedsRunAfterManual(binding, manual)) {
            syncAutoScheduler?.syncNow(libraryId);
          } else {
            manual.savedBindingDuringRun = true;
          }
          return;
        }
        syncAutoScheduler?.syncNow(libraryId);
      },
    });
    if (syncOwnedResult) {
      if (request.type === "sync.run.request" && syncOwnedResult.ok) {
        libraryAiSettingsCache.delete(request.libraryId);
      }
      return syncOwnedResult;
    }

    if (request.type === 'device.hardware.status.request') return { ok: true, type: 'device.hardware.status', totalMemoryBytes: totalmem(), availableMemoryBytes: freemem() };
    if (request.type === 'embedding.device.status.request') return { ok: true, type: 'embedding.device.status', capability: await embeddingDevice().status() };
    if (request.type === 'embedding.device.cancel.request') {
      await embeddingDevice().cancel();
      return { ok: true, type: 'embedding.device.status', capability: embeddingDevice().snapshot() };
    }
    if (request.type === 'embedding.device.test.request') {
      // Publish the testing state before draining resident encoders so new
      // vector requests wait for this same check instead of reopening a model.
      void embeddingDevice().test({ force: request.force, beforeTest: async () => {
        await Promise.all([globalEmbeddingService?.invalidate(), embeddingTestIndex?.close(), embeddingHttpIndex?.close()]);
      } }).then(() => botService?.embeddingChanged()).catch(error => logger?.error('embedding.device.test', error));
      return { ok: true, type: 'embedding.device.status', capability: embeddingDevice().snapshot() };
    }
    if (request.type === 'embedding.index.status.request' || request.type === 'embedding.search.request' || request.type === 'embedding.similar.request') await prepareBundledEmbedding();
    if (request.type === 'embedding.local-text.status.request' || request.type === 'embedding.install.status.request') await prepareBundledEmbedding();
    // Polling a floating window must never reconfigure, stop or restart the
    // shared model. A deliberate search can resume an automation-paused index.
    if (request.type === "embedding.index.status.request") {
      if (request.rebuild) pausedSemanticLibraries.delete(request.libraryId);
      if ((options.senderWindow && options.senderWindow !== mainWindow)
          || pausedSemanticLibraries.has(request.libraryId)) {
        request.run = false;
        request.restart = false;
      }
    } else if (request.type === "embedding.search.request" || request.type === "embedding.similar.request"
        || request.type === "embedding.binding.save.request") {
      pausedSemanticLibraries.delete(request.libraryId);
    }
    const embeddingModelResult = await tryHandleEmbeddingModelRequest(request, assetEmbeddingRuntime());
    if (embeddingModelResult) return embeddingModelResult;

    if (request.type === "ai.analysis-enabled.request") {
      if (request.enabled !== undefined) await setAssetAiAnalysisEnabled(request.enabled);
      return { ok: true, type: "ai.analysis-enabled", enabled: isAssetAiAnalysisEnabled() };
    }
    if ((request.type === "asset.analyze.request" || request.type === "assets.analyze.request")
      && !isAssetAiAnalysisEnabled()) {
      return { ok: false, error: createPublicError("AI_ANALYSIS_FAILED", "AI_ANALYSIS_DISABLED") };
    }
    const aiOwnedResult = await tryHandleAiOwnedRequest(request, {
      loadAiConfig,
      getDecryptedApiKey,
      getDecryptedProfileApiKey,
      resolveLibraryAiConfig,
      saveLibraryAiSettings,
      saveAiConfig,
      saveConnectionProfile: saveAiConnectionProfile,
      activateConnectionProfile: activateAiConnectionProfile,
      deleteConnectionProfile: deleteAiConnectionProfile,
      workerAvailable: () => workerClient?.available ?? false,
      requestWorker: (command) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(command);
      },
      processAiQueue,
      logInfo: (scope, message, context) => {
        logger?.info(scope, message, context);
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (aiOwnedResult) return aiOwnedResult;

    const previewOwnedResult = await tryHandlePreviewOwnedRequest(request, {
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
    });
    if (previewOwnedResult) return previewOwnedResult;

    if (request.type === "model.pick-texture-file.request") {
      const pickedPath = await selectModelTextureFile(
        createNativeDialogHost(options.senderWindow),
        MODEL_TEXTURE_EXTENSIONS,
      );
      if (!pickedPath) {
        return {
          ok: true,
          type: "model.texture-file.picked",
          canceled: true,
        };
      }
      const registered = registerModelTexturePath(pickedPath);
      return {
        ok: true,
        type: "model.texture-file.picked",
        canceled: false,
        token: registered.token,
        displayName: registered.displayName,
      };
    }

    let pickedCustomCoverFilePath: string | undefined;
    if (request.type === "asset.custom-cover.set-from-dialog.request") {
      pickedCustomCoverFilePath = await selectCustomCoverImageFile(
        createNativeDialogHost(options.senderWindow),
        ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "avif"],
      );
      if (!pickedCustomCoverFilePath) {
        return {
          ok: true,
          type: "asset.custom-cover.file-dialog.result",
          canceled: true,
        };
      }
    }

    const relinkOwnedResult = await tryHandleRelinkOwnedRequest(request, {
      cancelRelinkPreview: (libraryId, previewId) => {
        pendingRelinkPreviews.cancel(libraryId, previewId);
      },
      selectRelinkBaseDirectory: () =>
        selectOpenDirectory(
          createNativeDialogHost(),
          "relinkFolder",
          process.env.WORLDLINEBOX_E2E_LINKED_NEW_ROOT,
        ),
    });
    if (relinkOwnedResult) return relinkOwnedResult;

    const openRecent = tryBuildOpenRecentCommand(request, {
      getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
      logInfo: (scope, message) => {
        logger?.info(scope, message);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      selectDirectory,
      recentLibraryPath,
      readRecentLibraryEntries,
      removeRecentLibrary,
      refreshApplicationMenuRecentLibraries,
      cleanupExternalSource,
      getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
      setPendingEagleOpenSourcePath: (value) => { pendingEagleOpenSourcePath = value; },
      getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
      setPendingBillfishOpenSourcePath: (value) => { pendingBillfishOpenSourcePath = value; },
    });
    if (openRecent?.kind === "result") return openRecent.result;
    if (openRecent?.kind === "command") {
      command = openRecent.command;
    } else {
      const ingestion = await tryBuildIngestionCommand(request, {
        isUnpackagedE2e: () => !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1",
        e2eEnv: (name) => process.env[name],
        workerAvailable: () => workerClient?.available ?? false,
        requestWorker: (workerCommand) => {
          if (!workerClient) throw new Error("Library Worker is unavailable.");
          return workerClient.request(workerCommand);
        },
        logInfo: (scope, message, context) => {
          logger?.info(scope, message, context);
        },
        logError: (scope, error, context) => {
          logger?.error(scope, error, context);
        },
        getPendingSequenceOffer: (offerId) => pendingImageSequenceOffers.get(offerId),
        deletePendingSequenceOffer: (offerId) => {
          pendingImageSequenceOffers.delete(offerId);
        },
        setPendingSequenceNextIndex: (offerId, nextSequenceIndex) => {
          const pending = pendingImageSequenceOffers.get(offerId);
          if (pending) pending.nextSequenceIndex = nextSequenceIndex;
        },
        tempPath: () => app.getPath("temp"),
        now: () => new Date(),
        createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
        readFileBuffer: (filePath) => readFileSync(filePath),
        clipboardImageDeps: {
          readImage: () => clipboard.readImage(),
          readBuffer: (format) => clipboard.readBuffer(format),
          readHTML: () => clipboard.readHTML(),
          createFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
        },
        clipboardAvailableFormats: () => clipboard.availableFormats(),
        readClipboardFilePaths: () => readFilePathsFromClipboard(createFileClipboardDeps()),
        readFileClipboard: () => readFileClipboard(createFileClipboardDeps()),
        readClipboardSequence: readWin32ClipboardSequenceNumber,
        onCutPasteCompleted: (snapshot, assetIds, folderIds) => completeInternalClipboardMove(snapshot, assetIds, folderIds, {
          read: () => readFileClipboard(createFileClipboardDeps()), clear: () => clipboard.clear(),
        }),
      });
      if (ingestion?.kind === "result") return ingestion.result;
      if (ingestion?.kind === "command") {
        command = ingestion.command;
        clipboardStageDirectory = ingestion.clipboardStageDirectory;
        pastedAssetClipboardSnapshot = ingestion.assetClipboardSnapshot;
        pastedFileClipboardMoveSnapshot = ingestion.fileClipboardMoveSnapshot;
      } else if (pickedCustomCoverFilePath && request.type === "asset.custom-cover.set-from-dialog.request") {
        command = {
          type: "asset.custom-cover.set",
          libraryId: request.libraryId,
          assetId: request.assetId,
          source: { kind: "file", filePath: pickedCustomCoverFilePath },
        };
      } else {
        command = await commandFor(
          request,
          (kind) => publishLifecycle({ type: "library.inspecting-external", kind }),
        );
      }
    }
    if (!command || openCancellation?.cancelled) return cancelled();
    const sequenceProbe = await maybeProbeImportSequences(request, command, {
      isUnpackagedE2e: () => !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1",
      workerAvailable: () => workerClient?.available ?? false,
      requestWorker: (workerCommand) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(workerCommand);
      },
      rememberSequenceOffer: rememberImageSequenceOffer,
    });
    if (sequenceProbe?.kind === "result") return sequenceProbe.result;
    if (sequenceProbe?.kind === "command") command = sequenceProbe.command;
    relinkPreviewContext = maybeRememberRelinkPreview(
      request,
      command,
      (libraryId, newRootPath) => pendingRelinkPreviews.create(libraryId, newRootPath),
    );
    if (!workerClient) throw new Error("Library Worker is unavailable.");
    const lifecycle = await prepareLibraryLifecycle(command, {
      closeOpenLibrariesBeforeReplacement,
      publishOpening: (nextOperation) => {
        publishLifecycle({ type: "library.opening", operation: nextOperation });
      },
    });
    if (lifecycle.kind === "result") {
      // The destination form can retry validation with the inspected source.
      retainExternalSource = command.type === "library.open-eagle" || command.type === "library.open-billfish";
      return lifecycle.result;
    }
    command = lifecycle.command;
    operation = lifecycle.operation;
    previousLibraryPaths = lifecycle.previousLibraryPaths;
    if (lifecycle.clearPendingEagle) pendingEagleOpenSourcePath = undefined;
    if (lifecycle.clearPendingBillfish) pendingBillfishOpenSourcePath = undefined;

    await maybeDelayE2eTrash(command, {
      isUnpackagedE2e: () => !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1",
      env: (name) => process.env[name],
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    // 测试连接（sync.probe）：单次超时后自动重试，最大重试后给出提醒
    // （用户决定 2026-08-17；传输数据本身无墙钟超时）。
    const viewerRequest = command.type === "media.get-preview-artifact" ? command : undefined;
    const viewerWorkerStartedAt = VIEWER_TIMING_LOG && viewerRequest !== undefined
      ? performance.now()
      : 0;
    const navigationWorkerStartedAt = navigationTrace ? performance.now() : 0;
    const workerResult = command.type === "sync.probe"
      ? await runSyncProbeWithRetry(command, (probe) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(probe);
      })
      : await (async () => {
        const traceLibraryRequest = libraryRequestTraceEnabled();
        if (traceLibraryRequest) {
          logger?.info(
            "diag.library-request.dispatch",
            "Dispatching the library command to the Worker.",
            { workerCommand: command.type },
          );
        }
        const manualRequest = request.type === "sync.run.request" ? request : undefined;
        const manualLibraryId = manualRequest?.libraryId;
        if (manualLibraryId !== undefined) {
          const active = manualSyncRuns.get(manualLibraryId);
          manualSyncRuns.set(manualLibraryId, {
            count: (active?.count ?? 0) + 1,
            serverId: manualRequest!.serverId,
            directoryName: manualRequest!.directoryName,
            savedBindingDuringRun: active?.savedBindingDuringRun ?? false,
          });
        }
        let result: WorkerResult | undefined;
        try {
          result = await workerClient.request(command, { consumerId: options.consumerId });
        } finally {
          if (manualLibraryId !== undefined) {
            const active = manualSyncRuns.get(manualLibraryId);
            if (active && active.count > 1) {
              manualSyncRuns.set(manualLibraryId, { ...active, count: active.count - 1 });
            } else {
              manualSyncRuns.delete(manualLibraryId);
              syncAutoScheduler?.manualSyncFinished(
                manualLibraryId,
                Boolean(active?.savedBindingDuringRun && (!result || !result.ok)),
              );
            }
          }
        }
        if (traceLibraryRequest) {
          logger?.info(
            "diag.library-request.dispatched",
            "The Worker answered the library command.",
            { workerCommand: command.type, ok: result.ok, resultType: result.ok ? result.type : undefined },
          );
        }
        return result;
      })();
    const clipboardImportId = request.type === 'asset.import.resolve' || request.type === 'asset.import.skip-source-failure' || request.type === 'asset.import.abandon'
      ? request.importId : undefined;
    const fileMoveSnapshot = pastedFileClipboardMoveSnapshot ?? (clipboardImportId ? pendingClipboardMoves.get(clipboardImportId) : undefined);
    if (fileMoveSnapshot && workerResult.ok) {
      if (workerResult.type === 'asset.import.conflicts' || workerResult.type === 'asset.import.source-failure') {
        rememberClipboardMove(workerResult.plan.importId, fileMoveSnapshot);
      } else if (workerResult.type === 'asset.import.completed') {
        completeFileClipboardMove(fileMoveSnapshot, {
          read: () => readFileClipboard(createFileClipboardDeps()),
          exists: existsSync,
          write: (paths) => writeFilePathsToClipboard(paths, createFileClipboardDeps(), 'cut'),
          clear: () => clipboard.clear(),
        });
        if (clipboardImportId) pendingClipboardMoves.delete(clipboardImportId);
      }
    }
    if (request.type === 'asset.import.abandon') pendingClipboardMoves.delete(request.importId);


    if (timedNavigationRequestType) {
      navigationWorkerResumedAt = performance.now();
      logNavigationMainStage('worker-resumed');
    }
    if (navigationTrace) {
      navigationTrace.workerReturnedAt = performance.now();
      logNavigationStage("worker-returned", {
        workerRoundTripMs: Math.max(0, navigationTrace.workerReturnedAt - navigationWorkerStartedAt),
        mainElapsedMs: Math.max(0, navigationTrace.workerReturnedAt - navigationTrace.mainEnteredAt),
        ok: workerResult.ok,
        resultType: workerResult.ok ? workerResult.type : undefined,
      });
    }
    if (viewerWorkerStartedAt > 0) {
      logger?.info("viewer.preview-worker-timing", "Preview request resolved.", {
        libraryId: viewerRequest?.libraryId,
        assetId: viewerRequest?.assetId,
        workerMs: Math.round(performance.now() - viewerWorkerStartedAt),
        resultType: workerResult.ok ? workerResult.type : undefined,
        errorCode: workerResult.ok ? undefined : workerResult.error.code,
      });
    }
    const replacementOutcome = await applyLibraryReplacementAfterWorker(workerResult, {
      cancelled: Boolean(openCancellation?.cancelled),
      previousLibraryPaths,
      operation,
    }, {
      closeOpenedLibrary: async (libraryId) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        await workerClient.request({
          type: "library.close",
          libraryId,
        }, { consumerId: options.consumerId });
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      reopenLibrariesAfterFailedReplacement,
      publishLifecycle,
    });
    if (replacementOutcome) return replacementOutcome;

    const externalSource = await applyExternalLibrarySourceCleanup(command, workerResult, {
      cleanupExternalSource,
    });
    retainExternalSource = externalSource.retainExternalSource;

    maybePrimeNativeDrag(request, workerResult, {
      pendingImportLibraries,
      primeImmediately: (libraryId, assetIds, mode) => {
        void nativeAssetDragPrimer.primeImmediately(libraryId, assetIds, mode);
      },
    });

    if (!workerResult.ok && relinkPreviewContext) {
      pendingRelinkPreviews.cancel(
        relinkPreviewContext.libraryId,
        relinkPreviewContext.previewId,
      );
    }

    applyLibraryWorkerSideEffects(request, command, workerResult, {
      rememberOpenedLibrary,
      removeRecentLibrary,
      recentLibraryPath,
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      setPendingEagleOpenSourcePath: (value) => {
        pendingEagleOpenSourcePath = value;
      },
      setPendingBillfishOpenSourcePath: (value) => {
        pendingBillfishOpenSourcePath = value;
      },
      purgePreviewLibrary: (libraryId) => {
        void previewCache?.purgeLibrary(libraryId);
      },
      pendingCleanupPath: pendingLibraryCleanupPath,
      readPendingCleanupAsidePaths,
      writePendingCleanupAsidePaths,
      retryPendingLibraryCleanups: () => {
        void retryPendingLibraryCleanups();
      },
      clearRelinkLibrary: (libraryId) => pendingRelinkPreviews.clearLibrary(libraryId),
      clearSourcePathLibrary: (libraryId) => {
        sourcePathCache.clearLibrary(libraryId);
        libraryAiSettingsCache.delete(libraryId);
      },
      clearArtifactPathCache,
      cancelArtifactPathBatches,
      clearPendingImportsForLibrary: (libraryId) => {
        for (const [importId, pendingLibraryId] of pendingImportLibraries) {
          if (pendingLibraryId !== libraryId) continue;
          pendingImportLibraries.delete(importId);
          pendingImportCollections.delete(importId);
        }
      },
      processAiQueue: (libraryId) => {
        void processAiQueue(libraryId);
      },
      notifyLibraryOpened: (input) => {
        notifyLibraryOpenedSideEffects(input).catch((error) => {
          logger?.error("plugin.activation.library-opened", error, {
            libraryId: input.libraryId,
          });
        });
      },
      onLibraryClosed: (libraryId) => {
        pluginActivationCoordinator?.onLibraryClosed(libraryId);
        for (const [executionId, context] of pluginAutomationContexts) {
          if (context.libraryId === libraryId) {
            pluginAutomationContexts.delete(executionId);
          }
        }
      },
    });

    applySyncWorkerBindings(request, workerResult, {
      readSyncBindings,
      writeSyncBindings,
      now: () => new Date(),
    });

    const mediaShellResult = await tryHandleMediaShellWorkerResult(request, workerResult, {
      logInfo: (scope, message, context) => {
        logger?.info(scope, message, context);
      },
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      openPath: (absolutePath) => shell.openPath(absolutePath),
      showItemInFolder: (absolutePath) => {
        shell.showItemInFolder(absolutePath);
      },
      writeClipboardText: (text) => {
        clipboard.writeText(text);
      },
      writeClipboardFilePaths: (absolutePaths, operation) =>
        writeFilePathsToClipboard(absolutePaths, createFileClipboardDeps(), operation),
      rememberAssetClipboard: (libraryId, assetIds, operation, folderIds, absolutePaths) => {
        const clipboardSnapshot = readFileClipboard(createFileClipboardDeps());
        const snapshot = clipboardSnapshot.unavailable
          ? (getLastWin32WrittenSnapshotIfUnchanged() ?? clipboardSnapshot)
          : clipboardSnapshot;
        if (absolutePaths?.some((file, index) => snapshot.paths[index] !== file)) return;
        assetClipboard.remember(libraryId, assetIds, snapshot, operation, folderIds);
      },
      openWith: (absolutePath) =>
        openPathWithOtherApplication(
          absolutePath,
          createOpenWithDeps(appLocale, () => mainWindow ?? null),
        ),
    });
    if (mediaShellResult) return mediaShellResult;

    if (request.type === 'folder.paste.request' && workerResult.ok &&
      (workerResult.type === 'asset.moved' || workerResult.type === 'asset.copied')) {
      if (workerResult.type === 'asset.moved' && command.type === 'asset.move' &&
        workerResult.movedCount > 0 && workerResult.skippedCount === 0 && pastedAssetClipboardSnapshot) {
        const snapshot = readFileClipboard(createFileClipboardDeps());
        const current = assetClipboard.read(snapshot);
        if (current?.libraryId === command.libraryId) {
          completeInternalClipboardMove(pastedAssetClipboardSnapshot, current.assetIds, [], {
            read: () => snapshot,
            clear: () => clipboard.clear(),
          });
        }
      }
      const count = workerResult.type === 'asset.moved' ? workerResult.movedCount : workerResult.copiedCount;
      return { ok: true, type: 'asset.import.completed', completion: {
        pasteAction: count === 0 && workerResult.type === 'asset.moved' ? 'noop' : workerResult.type === 'asset.moved' ? 'move' : 'copy',
        importedCount: count, fileCount: count, assetCount: count,
        replacedCount: 0, skippedCount: workerResult.skippedCount, assets: workerResult.assets,
      } } satisfies RendererResult;
    }

    const importPostProcess = await applyImportWorkerResult(request, workerResult, {
      pendingImportLibraries,
      pendingImportCollections,
      logError: (scope, error, context) => {
        logger?.error(scope, error, context);
      },
      requestWorker: (workerCommand) => {
        if (!workerClient) throw new Error("Library Worker is unavailable.");
        return workerClient.request(workerCommand);
      },
      enqueueAutoAnalyzeAfterImport: (libraryId, assetIds, importedFolderId) => {
        void enqueueAutoAnalyzeAfterImport(libraryId, assetIds, importedFolderId);
      },
    });
    if (importPostProcess) return importPostProcess;

    const recoveryReport = tryHandleRecoveryReport(request, workerResult, {
      showItemInFolder: (absolutePath) => {
        shell.showItemInFolder(absolutePath);
      },
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
    });
    if (recoveryReport) return recoveryReport;

    const rendererWorkerResult = mapBillfishInspectedDisplayName(command, workerResult);
    const rendererSchemaStartedAt = performance.now();
    const result = toRendererResult(
      rendererWorkerResult,
      relinkPreviewContext?.previewId,
    );
    logNavigationMainStage('renderer-schema-finished', {
      schemaMs: Math.max(0, performance.now() - rendererSchemaStartedAt),
      ...(navigationWorkerResumedAt === undefined ? {} : {
        preSchemaAfterWorkerMs: Math.max(0, rendererSchemaStartedAt - navigationWorkerResumedAt),
      }),
    });
    if (navigationTrace) {
      const responseReadyAt = performance.now();
      logNavigationStage("main-response-ready", {
        mainPostProcessMs: navigationTrace.workerReturnedAt === undefined
          ? 0
          : Math.max(0, responseReadyAt - navigationTrace.workerReturnedAt),
        mainTotalMs: Math.max(0, responseReadyAt - navigationTrace.mainEnteredAt),
        ok: result.ok,
        resultType: result.ok ? result.type : undefined,
      });
    }
    applyLibraryRendererLifecycle(command, result, workerResult, operation, {
      removeRecentLibrary,
      recentLibraryPath,
      logError: (scope, error) => {
        logger?.error(scope, error);
      },
      unblockLibraryMediaReads,
      publishLifecycle,
      clearNativeAssetDragCache,
      clearActiveRecentLibrary,
    });
    if (!result.ok) return result;
    logNavigationStage("main-return", {
      mainToIpcReturnMs: navigationTrace?.workerReturnedAt === undefined
        ? undefined
        : Math.max(0, performance.now() - navigationTrace.workerReturnedAt),
    });
    return result;
  } catch (error) {
    if (relinkPreviewContext) {
      pendingRelinkPreviews.cancel(
        relinkPreviewContext.libraryId,
        relinkPreviewContext.previewId,
      );
    }
    logger?.error("main.library-request", error);
    if (previousLibraryPaths.length > 0) {
      await reopenLibrariesAfterFailedReplacement(previousLibraryPaths);
    }
    const publicError = error instanceof ExternalLibraryArchiveError
      ? createPublicError(error.publicCode, error.reason)
        : error instanceof LibraryParentError
          ? createPublicError(error.code, error.reason)
        : error instanceof WorkerRequestTimeoutError
          ? createPublicError("INTERNAL_ERROR")
          : toPublicError(error);
    if (operation) {
      publishLifecycle({
        type: "library.open-failed",
        operation,
        error: publicError,
      });
    }
    return { ok: false, error: publicError };
  } finally {
    const navigationFinallyStartedAt = performance.now();
    logNavigationMainStage('finally-entered');
    if (activeLibraryOpenCancellation === openCancellation) {
      activeLibraryOpenCancellation = undefined;
    }
    if (deleteFromDiskLibraryId) {
      endLibraryDeleteMediaFence(deleteFromDiskLibraryId);
    }
    if (!retainExternalSource) {
      await cleanupExternalSource(externalSourceRootFromCommand(command));
    }
    if (clipboardStageDirectory) {
      try {
        cleanupClipboardImage(clipboardStageDirectory);
      } catch (error) {
        logger?.error("desktop-ingestion.clipboard-cleanup", error);
      }
    }
    logNavigationMainStage('finally-finished', {
      finallyMs: Math.max(0, performance.now() - navigationFinallyStartedAt),
      ...(navigationWorkerResumedAt === undefined ? {} : {
        afterWorkerMs: Math.max(0, performance.now() - navigationWorkerResumedAt),
      }),
    });
  }
}

async function confirmDesktopAutomationWrite(): Promise<boolean> {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  // Native modal dialogs are not controllable through Playwright. Restrict
  // this deterministic test seam to an unpackaged, isolated E2E process; it
  // can never be enabled by a shipped build or normal `npm start` session.
  if (!app.isPackaged
    && process.env.WORLDLINEBOX_E2E === '1'
    && process.env.WORLDLINEBOX_E2E_AUTOMATION_CONFIRM === '1') {
    return true;
  }
  const response = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['取消', '运行脚本'],
    defaultId: 1,
    cancelId: 0,
    title: '运行自动化脚本',
    message: '此脚本可以读取资产、标签与合集，修改评分与元数据，创建标签或空文件夹，整理合集，入队 AI 分析，复制文件路径，以及重命名或移入回收站。',
    detail: '脚本只会获得受限自动化能力；新建资源库和批量导入仍需单独的本机计划确认，不会获得网络下载、磁盘直读、数据库或永久删除权限。每次运行都会记录到应用日志。',
  });
  ensureRendererKeyboardFocus(mainWindow, {
    reattachHwnd: true,
    reason: "native-dialog.message-box",
  });
  return response.response === 1;
}

let e2eAutomationFilePlanConfirmationCount = 0;

async function confirmDesktopAutomationFilePlan(
  plan: DesktopAutomationFilePlanSummary,
  context?: {
    source: AutomationSource;
    executionId: string;
    clientName?: string;
    libraryDisplayName?: string;
  },
): Promise<boolean> {
  // See confirmDesktopAutomationWrite: this is an isolated, unpackaged E2E
  // seam only. Production builds always display the fresh plan confirmation.
  if (!app.isPackaged
    && process.env.WORLDLINEBOX_E2E === '1'
    && process.env.WORLDLINEBOX_E2E_AUTOMATION_CANCEL_ONCE === '1') {
    e2eAutomationFilePlanConfirmationCount += 1;
    if (e2eAutomationFilePlanConfirmationCount === 1) return false;
  }
  if (!app.isPackaged
    && process.env.WORLDLINEBOX_E2E === '1'
    && process.env.WORLDLINEBOX_E2E_AUTOMATION_CONFIRM === '1') {
    return true;
  }
  const action = plan.operation === 'trash'
    ? '移入回收站'
    : plan.operation === 'replace-content'
      ? '原地替换文件内容'
    : plan.operation === 'move'
      ? '移动到文件夹'
      : plan.operation === 'rename-file' || plan.operation === 'rename-files'
        ? '重命名文件'
        : plan.operation === 'import'
          ? '导入文件'
          : plan.operation === 'create'
            ? '创建资源库'
            : '恢复回原始位置';
  const dialogOptions: MessageBoxOptions = {
    type: 'warning',
    buttons: ['取消', `确认${action}`],
    defaultId: 1,
    cancelId: 0,
    title: '确认文件操作',
    message: context?.source === 'mcp'
      ? `${context.clientName ?? 'MCP 客户端'} 请求${action} ${plan.executableCount} 项资产${context.libraryDisplayName ? `（资源库“${context.libraryDisplayName}”）` : ''}。`
      : `准备${action} ${plan.executableCount} 项资产。`,
    detail: [
      ...(context?.source === 'mcp'
        ? ['这是 MCP 客户端发起的文件操作；请确认目标和数量后再执行。']
        : []),
      `本次选中 ${plan.targetCount} 项；${plan.blockedCount} 项因当前状态或冲突不会处理。`,
      ...(plan.conflictCount !== undefined && plan.conflictCount > 0
        ? [`其中 ${plan.conflictCount} 项检测到目标冲突。`]
        : []),
      plan.undoSupported
        ? '移入回收站后可在回收站中恢复。'
        : plan.operation === 'replace-content'
          ? '原文件字节将被覆盖，且无法通过回收站撤销。'
        : '执行前会再次确认这些资产没有变化。',
      ...(plan.hookWarnings !== undefined && plan.hookWarnings.length > 0
        ? [`插件提示：${plan.hookWarnings.join('；')}`]
        : []),
    ].join('\n'),
  };
  const response = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, dialogOptions)
    : await dialog.showMessageBox(dialogOptions);
  ensureRendererKeyboardFocus(mainWindow, {
    reattachHwnd: true,
    reason: "native-dialog.message-box",
  });
  return response.response === 1;
}

function askCriticalConfirmation(
  input: Parameters<RendererCriticalConfirmationBroker['request']>[0],
  origin?: BrowserWindow,
): Promise<boolean> {
  const broker = criticalConfirmationBroker;
  if (broker === undefined) return Promise.resolve(false);
  if (origin?.isDestroyed()) return Promise.resolve(false);
  return broker.request(input, origin?.webContents);
}

async function findOpenLibraryForDeletion(libraryId: string) {
  const client = workerClient;
  if (client === undefined) return undefined;
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') return undefined;
  return listed.libraries.find((candidate) => candidate.libraryId === libraryId);
}

async function confirmCriticalLibraryDeletion(libraryId: string): Promise<string | undefined> {
  const library = await findOpenLibraryForDeletion(libraryId);
  if (library === undefined) return undefined;
  const english = appLocale === 'en';
  const confirmed = await askCriticalConfirmation({
    title: english ? 'Confirm critical operation' : '确认危险操作',
    heading: english ? 'Delete this library from disk?' : '从磁盘删除这个资源库？',
    message: english
      ? `The library “${library.displayName}” and its WorldlineBox-managed directory will be permanently deleted.`
      : `资源库“${library.displayName}”及其 WorldlineBox 管理的目录将被永久删除。`,
    detail: english
      ? 'This cannot be undone. Linked-folder source directories are not included.'
      : '此操作无法撤销。关联文件夹的源目录不会被删除。',
    cancelLabel: english ? 'Cancel' : '取消',
    confirmLabel: english ? 'Delete from disk' : '从磁盘删除',
    initialFocus: 'cancel',
  });
  return confirmed ? library.libraryPath : undefined;
}

async function confirmEnableAllMcpPermissions(label: string): Promise<boolean> {
  const copy = mcpFullAccessConfirmationCopy(
    label,
    appLocale === 'en' ? 'en' : 'zh-CN',
  );
  return askCriticalConfirmation({
    ...copy,
    cancelLabel: appLocale === 'en' ? 'Cancel' : '取消',
    initialFocus: 'cancel',
  });
}

function criticalRendererRequest(request: RendererRequest): boolean {
  return request.type === 'library.delete-from-disk.request'
    || request.type === 'folder.delete-from-disk.request'
    || request.type === 'asset.delete-from-disk.request'
    || request.type === 'asset.delete-permanent.request'
    || request.type === 'trash.purge.request'
    || (request.type === 'linked-folder.delete-subtree.request' && request.deleteFromDisk);
}

type CriticalRendererOperation =
  | 'folder'
  | 'linked-folder'
  | 'linked-asset'
  | 'asset-permanent'
  | 'trash-purge'
  | 'asset';

/**
 * Linked assets are deleted permanently from their source folder (the file never
 * enters the application trash, and the previous implementation's trip through
 * the OS recycle bin is gone), so the confirmation must name that operation
 * instead of the generic "delete these assets" copy.  The renderer supplies
 * `locationKind` as a copy hint only; Main still has no database access.
 */
function criticalRendererOperation(request: RendererRequest): CriticalRendererOperation {
  switch (request.type) {
    case 'folder.delete-from-disk.request':
      return 'folder';
    case 'linked-folder.delete-subtree.request':
      return 'linked-folder';
    case 'asset.delete-permanent.request':
      return 'asset-permanent';
    case 'trash.purge.request':
      return 'trash-purge';
    case 'asset.delete-from-disk.request':
      return request.locationKind === 'linked' ? 'linked-asset' : 'asset';
    default:
      return 'asset';
  }
}

function criticalRendererCopy(
  operation: CriticalRendererOperation,
  count: number,
  english: boolean,
): { heading: string; message: string; detail: string } {
  switch (operation) {
    case 'folder':
      return {
        heading: english ? 'Delete this folder from disk?' : '从磁盘删除这个文件夹？',
        message: english
          ? 'The selected folder and its managed assets will be permanently deleted.'
          : '选定文件夹及其中的托管资产将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'linked-folder':
      return {
        heading: english ? 'Delete linked-folder files from disk?' : '从磁盘删除链接文件夹内容？',
        message: english
          ? 'The selected linked-folder source files will be permanently deleted.'
          : '选定链接文件夹中的源文件将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'linked-asset':
      return {
        heading: english ? 'Delete these linked assets from disk?' : '从磁盘删除这些链接资产的源文件？',
        message: english
          ? `The source files of ${count} selected linked asset(s) will be permanently deleted, and their library link records with them.`
          : `选定 ${count} 个链接资产的源文件将被永久删除，库内的链接记录也会一并移除。`,
        detail: english
          ? 'This cannot be undone; the source files are deleted from the linked folder and do not go to the recycle bin.'
          : '此操作无法撤销：链接文件夹中的源文件会被直接删除，不会进入系统回收站。',
      };
    case 'asset-permanent':
      return {
        heading: english ? 'Permanently delete these trash assets?' : '永久删除这些回收站资产？',
        message: english
          ? `${count} selected trash asset(s) will be permanently deleted.`
          : `选定的 ${count} 项回收站资产将被永久删除。`,
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'trash-purge':
      return {
        heading: english ? 'Empty the WorldlineBox trash permanently?' : '永久清空 WorldlineBox 回收站？',
        message: english
          ? 'All assets currently in the WorldlineBox trash will be permanently deleted.'
          : 'WorldlineBox 回收站中的全部资产将被永久删除。',
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
    case 'asset':
      return {
        heading: english ? 'Delete these assets from disk?' : '从磁盘删除这些资产？',
        message: english
          ? `${count} selected asset(s) will be permanently deleted.`
          : `选定的 ${count} 项资产将被永久删除。`,
        detail: english
          ? 'This cannot be undone and the files will not go to the application trash.'
          : '此操作无法撤销，文件不会进入应用回收站。',
      };
  }
}

async function confirmCriticalRendererRequest(request: RendererRequest, origin?: BrowserWindow): Promise<boolean> {
  if (request.type === 'library.delete-from-disk.request') {
    return (await confirmCriticalLibraryDeletion(request.libraryId)) !== undefined;
  }
  const english = appLocale === 'en';
  const count = request.type === 'asset.delete-from-disk.request'
    || request.type === 'asset.delete-permanent.request'
    ? request.assetIds.length
    : 0;
  const operation = criticalRendererOperation(request);
  const { heading, message, detail } = criticalRendererCopy(operation, count, english);
  const forceDelete = criticalConfirmationInitialFocusForOperation(operation) === 'confirm';
  return askCriticalConfirmation({
    title: english ? 'Confirm critical operation' : '确认危险操作',
    heading,
    message,
    detail,
    cancelLabel: english ? 'Cancel' : '取消',
    confirmLabel: forceDelete
      ? criticalDiskDeleteConfirmLabel(english)
      : (english ? 'Delete permanently' : '永久删除'),
    initialFocus: criticalConfirmationInitialFocusForOperation(operation),
  }, origin);
}

async function executeMcpLibraryContextCommand(input: {
  commandId: 'library.list-open' | 'library.list-recent' | 'library.open' | 'library.show-in-desktop';
  executionId: string;
  context: AutomationExecutionContext;
  commandInput: unknown;
}): Promise<unknown> {
  if (input.commandId === 'library.list-recent') {
    return readRecentLibraryEntries(recentLibraryPath(), (error) => {
      logger?.error('recent-library.read', error);
    }).map((entry) => ({
      libraryId: entry.libraryId ?? null,
      displayName: entry.name,
    }));
  }
  const journal = automationExecutionJournal;
  const client = workerClient;
  if (!journal || !client) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  const listed = await client.request({ type: 'library.list' });
  if (!listed.ok || listed.type !== 'library.list') {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  const libraries = listed.libraries;
  if (input.commandId === 'library.list-open') {
    return {
      libraries: libraries.map((library) => ({
        libraryId: library.libraryId,
        displayName: library.displayName,
        active: false,
      })),
      activeLibraryId: null,
      contextRevision: 0,
    };
  }

  const commandInput = input.commandInput as { libraryId?: string };
  let selected = commandInput.libraryId === undefined
    ? undefined
    : libraries.find((library) => library.libraryId === commandInput.libraryId);
  let needsOpen = false;
  if (input.commandId === 'library.open' && selected === undefined && commandInput.libraryId !== undefined) {
    const recent = readRecentLibraryEntries(recentLibraryPath(), (error) => {
      logger?.error('recent-library.read', error);
    }).find((entry) => entry.libraryId === commandInput.libraryId);
    if (recent === undefined) {
      throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
    }
    selected = {
      libraryId: recent.libraryId!,
      displayName: recent.name,
      libraryPath: recent.path,
    };
    needsOpen = true;
  }
  if (input.commandId === 'library.open' && selected === undefined) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
  }
  if (selected === undefined) {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_NOT_OPEN');
  }
  if (input.commandId === 'library.open') {
    if (selected.libraryId === '' || needsOpen) {
      publishLifecycle({ type: 'library.opening', operation: 'open', source: 'mcp' });
      const opened = await client.request({
        type: 'library.open',
        selectedLibraryPath: selected.libraryPath,
      });
      if (!opened.ok || opened.type !== 'library.opened') {
        throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
      }
      selected = opened.library;
      rememberOpenedLibrary(selected.libraryPath, selected.displayName, selected.libraryId);
      await notifyLibraryOpenedSideEffects({
        libraryId: selected.libraryId,
        libraryDirectory: selected.libraryPath,
      });
      publishLifecycle({
        type: 'library.opened',
        source: 'mcp',
        library: {
          libraryId: selected.libraryId,
          displayName: selected.displayName,
          displayPath: selected.libraryPath,
          ...(selected.readOnly === undefined ? {} : { readOnly: selected.readOnly }),
          ...(selected.networkStorage === undefined ? {} : { networkStorage: selected.networkStorage }),
          ...(selected.libraryVersion === undefined ? {} : { libraryVersion: selected.libraryVersion }),
          ...(selected.supportedSchemaVersion === undefined ? {} : { supportedSchemaVersion: selected.supportedSchemaVersion }),
          ...(selected.migrationStuck === undefined ? {} : { migrationStuck: selected.migrationStuck }),
        },
      });
    }
  }
  if (selected.libraryId === '') {
    throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
  }
  if (input.commandId === 'library.show-in-desktop') {
    publishLifecycle({
      type: 'library.opened',
      source: 'mcp',
      library: {
        libraryId: selected.libraryId,
        displayName: selected.displayName,
        displayPath: selected.libraryPath,
      },
    });
  }
  return {
    libraryId: selected.libraryId,
    displayName: selected.displayName,
    contextRevision: 0,
  };
}

async function normalizeMcpCommandInput(input: {
  commandId: AutomationCommandId;
  executionId: string;
  context: AutomationExecutionContext;
  commandInput: unknown;
  signal?: AbortSignal;
}): Promise<unknown | undefined> {
  // MCP always supplies explicit paths. Opening a native picker here would
  // make a supposedly stateless/headless request depend on a human and would
  // recreate the repeated confirmation failure this adapter is designed to
  // eliminate. The Registry MCP schemas validate these fields before this
  // normalizer runs.
  if (input.signal?.aborted) return input.commandInput;
  return input.commandInput;
}

/**
 * A Windows installer keeps its executable locked while it is running, and
 * the main process exits immediately after handing it off. A detached hidden
 * PowerShell worker removes the installer directory after setup releases it.
 * The path is generated by the update service under this profile's staging root.
 */
async function scheduleWindowsInstallerCleanup(
  installerPath: string,
  installerPid: number,
  stagingRoot: string,
): Promise<void> {
  if (process.platform !== "win32") return;
  const cleanup = createWindowsInstallerCleanupInvocation({
    installerPath,
    installerPid,
    tempDirectory: stagingRoot,
    logPath: appLogPath,
  });
  const spawnOptions = {
    detached: false,
    stdio: "ignore" as const,
    windowsHide: true,
    env: cleanup.env,
  };
  try {
    const cleanupProcess = spawn(
      cleanup.executable,
      cleanup.args,
      spawnOptions,
    );
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanupProcess.kill();
        reject(new Error('The Windows cleanup launcher did not exit within 30 seconds.'));
      }, 30_000);
      const handleSpawnError = (error: Error) => {
        clearTimeout(timeout);
        reject(error);
      };
      const handleExit = (code: number | null) => {
        clearTimeout(timeout);
        cleanupProcess.off("error", handleSpawnError);
        if (code === 0) resolve();
        else reject(new Error(`The Windows cleanup launcher exited with code ${code ?? 'unknown'}.`));
      };
      cleanupProcess.once("error", handleSpawnError);
      cleanupProcess.once("exit", handleExit);
    });
    cleanupProcess.once("error", (error) => {
      logger?.error("app-update.cleanup", error, {
        artifactKind: "windows-installer-cleanup",
      });
    });
    cleanupProcess.unref();

    if (
      !app.isPackaged
      && process.env.WORLDLINEBOX_E2E === "1"
      && process.env.WORLDLINEBOX_E2E_APP_UPDATE_FIXTURE === "1"
      && process.env.WORLDLINEBOX_E2E_APP_UPDATE_SPAWN_LOG
    ) {
      try {
        appendFileSync(
          process.env.WORLDLINEBOX_E2E_APP_UPDATE_SPAWN_LOG,
          `${JSON.stringify({
            executable: cleanup.executable,
            args: cleanup.args,
            installerPath: cleanup.env.WORLDLINEBOX_UPDATE_CLEANUP_INSTALLER,
            ...spawnOptions,
            env: undefined,
            spawned: true,
            pid: cleanupProcess.pid,
          })}\n`,
          "utf8",
        );
      } catch {
        // Test instrumentation must not interfere with handing off an installer.
      }
    }
  } catch (error) {
    logger?.error("app-update.cleanup", error, {
      artifactKind: "windows-installer-cleanup",
    });
    throw error;
  }
}

function createAppUpdateE2eFetch(): AppUpdateFetch | undefined {
  if (
    app.isPackaged || process.env.WORLDLINEBOX_E2E !== "1"
    || process.env.WORLDLINEBOX_E2E_APP_UPDATE_FIXTURE !== "1"
  ) return undefined;
  const releasePath = process.env.WORLDLINEBOX_E2E_UPDATE_RELEASE;
  const archivePath = process.env.WORLDLINEBOX_E2E_UPDATE_ARCHIVE;
  const assetUrl = process.env.WORLDLINEBOX_E2E_UPDATE_ASSET_URL;
  if (
    !releasePath || !path.isAbsolute(releasePath)
    || !archivePath || !path.isAbsolute(archivePath)
    || !assetUrl
  ) return undefined;

  const releaseApiUrl = "https://api.github.com/repos/whoiswennie/WorldlineBox/releases/latest";
  return async (input) => {
    if (input === releaseApiUrl) {
      return new Response(await readFile(releasePath), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (input === assetUrl) {
      return new Response(await readFile(archivePath), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response(null, { status: 404 });
  };
}

async function startApplication(): Promise<void> {
  // WorldlineBox-tluf: the macOS About panel is customized here (ready-late is
  // fine for it); app.setName lives at module top level so the application
  // menu's first item shows "WorldlineBox" from the very first frame.
  if (process.platform === "darwin") {
    app.setAboutPanelOptions({
      applicationName: "WorldlineBox",
      applicationVersion: app.getVersion(),
    });
  }
  // Windows: taskbar/start-pin grouping requires the AppUserModelID to match
  // the shortcuts created by the installer (WiX/Squirrel both set one). Without
  // this, the taskbar shows the default Electron icon and pinning breaks.
  if (process.platform === "win32") {
    try { registerWindowsSender(); } catch (error) { console.warn('Windows 通知标识登记失败', error); }
  }
  app.setAppLogsPath(path.join(app.getPath("userData"), "logs"));
  appLogPath = chooseUniqueSessionLogPath(app.getPath("logs"), new Date());
  logger = new AppLogger(appLogPath);
  logger.info("main.user-data", "Application data directory selected.", {
    path: app.getPath("userData"), mode: applicationUserData.mode,
  });
  startupWindow = new StartupWindow((phase, durationMs, totalMs) => logger?.info("main.startup.phase", "Startup phase completed.", { phase, durationMs, totalMs }));
  await startupWindow.open();
  logger.info('main.portable-tools.deferred', 'Bundled tools will be verified when an execution feature requests them.');
  startupWindow?.set("services", "准备首页与按需服务入口");
  let applicationNetwork: LauncherNetwork | undefined;
  try {
    const { setApplicationNetworkFailureReporter, closeApplicationNetwork } = await import('./application-network');
    setApplicationNetworkFailureReporter(failure => logger?.info('network.request-failed', 'An HTTP request failed; repeated failures are aggregated in global network diagnostics.', failure));
    closeGlobalNetwork = closeApplicationNetwork;
    applicationNetwork = await getApplicationNetwork();
    const { registerApplicationNetworkIpc } = await import('./application-network-ipc');
    disposeGlobalNetworkIpc = registerApplicationNetworkIpc(() => mainWindow, applicationNetwork);
  } catch (error) {
    logger.error('network.initialization', error);
    ipcMain.handle(APPLICATION_NETWORK_REQUEST, (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { ok: false, error: '无权访问全局网络设置。' };
      return { ok: false, error: '全局网络服务初始化失败，请查看应用诊断日志。' };
    });
    disposeGlobalNetworkIpc = () => ipcMain.removeHandler(APPLICATION_NETWORK_REQUEST);
  }
  try {
    if (!applicationNetwork) throw new Error('Application network policy is unavailable.');
    const { DshLauncher: LauncherService } = await import('./dsh/launcher');
    dshLauncher = new LauncherService(() => mainWindow, error => logger?.error('dsh.launcher.initialization', error), applicationNetwork, () => botService?.executionCapabilitiesChanged(), progress => {
      logger?.info('dsh.bot.preparation', 'DSH instance preparation changed.', { instanceId: progress.instanceId, phase: progress.phase, elapsedMs: progress.elapsedMs });
      botService?.runtimePreparationChanged();
    }, instanceId => botService?.workerInstanceStopped(instanceId), companionId => {
      if (!botService?.store.getCompanion(companionId)) throw new Error('角色不存在或角色资料尚未加载，请返回伙伴界面后重试。');
    });
    dshLauncher.registerIpc();
  } catch (error) {
    logger.error('dsh.launcher.initialization', error);
    // An unavailable execution environment must not prevent the asset manager from starting.
    ipcMain.handle(DSH_LAUNCHER_CHANNEL, (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { ok: false, error: 'Unauthorized DSH launcher sender.' };
      return { ok: false, error: 'DSH launcher initialization failed. Open application diagnostics for details; the asset manager remains available.' };
    });
  }
  const { registerBrowserIpc } = await import('./browser/service');
  browserService = registerBrowserIpc(() => mainWindow, browserCaptureHooks, async text => { if (!captureToolsService) throw Error('划词助手暂不可用。'); await captureToolsService.openSelection(text); }, input => matchesActionShortcut(
    'window.toggle-fullscreen', { key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift },
    shortcutPlatformFromProcess(process.platform), readShortcutBindingsSnapshot(),
  ), () => { const config = loadAiConfig(); return { apiFormat: config.apiFormat, model: config.model, baseUrl: config.baseUrl, apiKey: config.hasKey ? getDecryptedApiKey() : '' }; });
  try {
    const { CaptureToolsService: ToolsService } = await import('./capture-tools/service');
    captureToolsService = new ToolsService({ getMainWindow: () => mainWindow ?? null,
      onStateChanged: state => windowsTray?.updateRecording(['recording', 'paused'].includes(state.recording?.status ?? '')),
      preloadPath: path.join(__dirname, 'index.js'),
      getModelConfig: () => { const config = loadAiConfig(); return { apiFormat: config.apiFormat, model: config.model, baseUrl: config.baseUrl, apiKey: config.hasKey ? getDecryptedApiKey() : '' }; },
      saveToLibrary: (bytes, filename) => browserService!.saveScreenshot(bytes, filename),
      readBrowserSelection: () => browserService!.selectedText(),
      validateShortcuts: settings => {
        if (findCaptureShortcutConflict(readShortcutBindingsSnapshot(), shortcutPlatformFromProcess(process.platform), settings.shortcuts)) {
          throw Error('该快捷键已用于资产管理动作，请在“快捷键”设置中修改后重试。');
        }
      },
      downloadPath: process.env.WORLDLINEBOX_E2E === '1' && process.env.WORLDLINEBOX_E2E_CAPTURE_DOWNLOAD_PATH ? process.env.WORLDLINEBOX_E2E_CAPTURE_DOWNLOAD_PATH : path.join(app.getPath('downloads'), 'WorldlineBox'),
      recognizeRecording: (pcm, signal) => ensureLocalSpeech().transcribeRecordingPcm(pcm, signal),
      getFfmpeg: () => resolveHostMediaBinaries()?.ffmpegPath,
      loadMenu: async view => {
        if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
          const url = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL); url.searchParams.set('window', 'capture-tools-menu'); await view.webContents.loadURL(url.toString());
        } else await view.webContents.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), { query: { window: 'capture-tools-menu' } });
      },
      loadWindow: async (window, standby) => {
        attachRendererDiagnostics(window);
        const surface = standby ? 'screen-tools-standby' : 'capture-tools';
        if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
          const url = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL); url.searchParams.set('window', surface); await window.loadURL(url.toString());
        } else await window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), { query: { window: surface } });
      },
    });
    await captureToolsService.init(); captureToolsService.registerIpc();
  } catch (error) { logger.error('capture-tools.initialization', error); }
  const { MusicService } = await import('./music/service');
  musicService = new MusicService(app.getPath('userData'), () => mainWindow ?? null, error => logger?.error('music.preferences', error),
    (input, init) => browserService!.musicMetadata(input, init));
  musicService.registerIpc();
  let desktopInbox: DesktopInbox | undefined;
  let inboxTimer: ReturnType<typeof setTimeout> | undefined;
  const sendInbox = (counts: Record<string, number>, openRoom?: string) => {
    updateCompanionUnreadBadge(mainWindow, counts);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(BOT_INBOX_CHANNEL, { counts, openRoom });
  };
  ipcMain.handle(BOT_INBOX_CHANNEL, (event, room: unknown, through: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.senderFrame !== mainWindow.webContents.mainFrame || event.sender !== mainWindow.webContents) return {};
    if (typeof room === 'string' && typeof through === 'number' && mainWindow.isFocused() && mainWindow.isVisible() && !mainWindow.isMinimized()) desktopInbox?.read(room, through);
    return desktopInbox?.snapshot() ?? {};
  });
  let mobileGateway: Awaited<ReturnType<typeof startMobileGateway>>;
  const callModelProfile = app.getPath('userData');
  await pruneLocalCallModelImports(callModelProfile).catch(error => logger?.error('companion-call-model.prune', error));
  const ensureBotMediaService = ():Promise<BotMediaService> => {
    if (botDataCleanup?.busy) return botDataCleanup.whenAvailable().then(ensureBotMediaService);
    return botMediaService ??= import('./companion-bot/media-service').then(async ({BotMediaService})=>new BotMediaService({
    root:path.join(app.getPath('userData'),'companion-bot-v2','media'),
    canUserAccessConversation:conversationId=>botCanInspectConversation(botService?.store.getConversation(conversationId)),
    // Resolve only the app-owned builtin location. User media still rejects links.
    builtinRoot:await realpath(app.isPackaged?path.join(process.resourcesPath,'bot-stickers'):path.join(app.getAppPath(),'resources','bot-stickers')),
  })).catch(error=>{botMediaService=undefined;throw error;}); };
  let computers: ComputerLink | undefined;
  const ensureBotService = (): Promise<BotService> => {
    if (botDataCleanup?.busy) return botDataCleanup.whenAvailable().then(ensureBotService);
    if (applicationClosing) return Promise.reject(new Error('应用正在关闭。'));
    if (botService) return Promise.resolve(botService);
    return creatingBotService ??= (async () => {
      const [{ BotService }, { BotMemoryService }, { BotDshBrain }, media] = await Promise.all([
        import('./companion-bot/service'), import('./companion-bot/memory-service'), import('./companion-bot/dsh-brain'),
        ensureBotMediaService(),
      ]);
      const root = path.join(app.getPath('userData'), 'companion-bot-v2');
      const launcher = dshLauncher;
      const { BotModelCapabilities } = await import('./companion-bot/model-capabilities');
      const modelCapabilities = new BotModelCapabilities({
        fetchFn: async (input, init) => (await import('electron')).net.fetch(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init),
        changed: () => botService?.executionCapabilitiesChanged(),
      });
      app.once('before-quit', () => modelCapabilities.close());
      const currentBotModel = () => {
        const config = loadAiConfig();
        const connection = { apiFormat: config.apiFormat, model: config.model, baseUrl: config.baseUrl, apiKey: config.hasKey ? getDecryptedApiKey() : '' };
        const limits = modelCapabilities.current(connection, 'execution');
        return { connection, limits };
      };
      // VCP uses the application's bundled Node ABI. Resolving memory never
      // starts or depends on a DSH instance or its profile.
      let memoryNode: Promise<string> | undefined;
      const { openNativeMemoryGeneration } = await import('./companion-bot/memory-generation');
      const generation = openNativeMemoryGeneration(app.getPath('userData'));
      void generation.retirement.catch(error => logger?.error('companion-bot.retire-legacy-memory', error));
      const memory = new BotMemoryService({ root: generation.root,
        authorName: id => {
          const companion = botService?.store.getCompanion(id);
          if (!companion) throw new Error('写入日记的伙伴不存在。');
          return companion.name;
        },
        runtime: async () => ({ nodePath: await (memoryNode ??= import('./portable-tools').then(({ resolvePortableTools }) => resolvePortableTools()).then(tools => tools.nodeExecutable).catch(error => { memoryNode = undefined; throw error; })), packageRoot: app.isPackaged
          ? path.join(process.resourcesPath, 'vcp-memory') : path.join(app.getAppPath(), '.tools', 'bot-memory-release', 'vcp-memory') }),
        embedding: vcpEmbeddingConfiguration,
        chat: async () => { const config = loadAiConfig(); return { baseUrl: config.baseUrl, model: config.model,
          apiKey: config.hasKey ? getDecryptedApiKey() : '', apiType: config.apiFormat === 'openai_chat' ? 'openai-completions' : config.apiFormat }; },
        maxActiveDomains: 3,
        onJournalRead: metrics => {
          if (metrics.failed || metrics.durationMs >= 500) logger?.info('companion-bot.memory-journal', 'Journal read was slow or failed', metrics);
        },
        onDiagnostic: diagnostic => logger?.error('companion-bot.memory-process',
          new Error('VCP memory process exited; pending operation diagnostics retained.'), diagnostic),
        recentDiaryProvenance: async (scope, note, signal) => {
          signal?.throwIfAborted();
          return botService?.recentDiaryProvenance(scope, note) ?? [];
        },
      });
      const { selectBotWorkerInstance } = await import('./companion-bot/worker-host-selection');
      const { DshHostUnavailableError, DshMessageNotReadyError } = await import('./dsh/host-errors');
      const getWorkerHost = async (id: string | undefined, signal: AbortSignal | undefined, nativeLaneId: string | undefined, options?: { explicit?: boolean; runningOnly?: boolean }) => {
        if (!launcher) throw new DshHostUnavailableError('configuration', 'DSH 启动器尚未就绪，请先配置并启动共享执行实例。');
        const selected = await selectBotWorkerInstance(launcher, botService?.store, nativeLaneId, id);
        const ownerId = nativeLaneId ? botService?.store.nativeLaneCompanion(nativeLaneId) : undefined;
        if (ownerId && botService?.store.getCompanion(ownerId)?.enabled === false && !botService.isCompanionStopping(ownerId)) throw new Error('伙伴已关闭。');
        if (nativeLaneId) botService?.store.bindNativeHost(nativeLaneId, selected.id);
        const host = await launcher.botHost(selected.id, signal, options);
        signal?.throwIfAborted();
        return host;
      };
      const worker = new BotDshBrain({ acquireLease: host => host.instance && launcher
        ? launcher.acquireCompanionLease(host.instance.id, 'task') : () => undefined,
        getHost: getWorkerHost });
      const brain = worker;
      botService = new BotService({ root, brain, computers:()=>computers, desktopMeetingActive, desktopPetMode,
        manageDsh: launcher?.manageForCompanion,
        confirmCompanionAccess: launcher?.confirmCompanionAccess,
        confirmMemoryForget: launcher?.confirmMemoryForget,
        confirmApps: launcher?.confirmApps,
        confirmNativeAccess: async (actor, sender, scope, tool, signal) => {
          if (signal.aborted || applicationClosing || !mainWindow || mainWindow.isDestroyed()) return false;
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.flashFrame(true);
          const system = scope === 'system-input';
          try {
            return await criticalConfirmationWindowManager?.request({
              title: '伙伴 · 设备连接',
              heading: system ? '允许使用本机键盘和鼠标？' : '允许操作本机应用「' + tool + '」？',
              message: actor + ' 正在处理来自 ' + sender + ' 的请求。',
              detail: system ? '本次 DSH 会话将能直接使用键盘和鼠标，可能打断当前操作。'
                : '本次 DSH 会话将能启动、查看、截屏和操作该应用，结果可能返回给对方。',
              cancelLabel: '拒绝', confirmLabel: '允许本次会话',
            }, signal) ?? false;
          } finally {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(false);
          }
        },
        captureTools: async (action,owner,signal)=>{
          if (!captureToolsService) throw Error('截图录屏服务尚未就绪。');
          return captureToolsService.companion(action,owner,signal);
        },
        stickerPreviewFfmpeg:()=>resolveHostMediaBinaries()?.ffmpegPath,
        globalNetwork: async (request, signal) => runApplicationNetworkRequest(await getApplicationNetwork(), request, signal),
        recognizePresenceClip: (bytes, id, signal) => {
          const ffmpeg = resolveHostMediaBinaries()?.ffmpegPath;
          if (!ffmpeg) throw Error('陪伴录像解码组件尚未准备好。');
          return recognizePresenceAudio(ffmpeg, bytes, ensureLocalSpeech(), id, signal);
        },
        createPresenceSheet: async (bytes, duration, signal) => {
          const ffmpeg = resolveHostMediaBinaries()?.ffmpegPath;
          if (!ffmpeg) throw Error('陪伴录像解码组件尚未准备好。');
          return presenceClipSheet(ffmpeg, bytes, duration, signal);
        },
        openSessionWorkbench: async (instanceId, laneId, sessionId, cwd) => {
          if (!launcher) throw Error('DSH 启动器尚未就绪。');
          await launcher.openSessionWorkbench(instanceId, laneId, sessionId, cwd);
        },
        assertMessageReady: () => {
          if (!launcher) throw new DshMessageNotReadyError('startup', 'DSH 启动器尚未就绪');
          launcher.assertMessageReady();
        },
        setLocalCallModel: (id, directory, validate) => directory ? importLocalCallModel(callModelProfile, id, directory, validate) : resetLocalCallModel(callModelProfile, id),
        readLocalCallModel: companionId => readLocalCallModel(callModelProfile, companionId),
        previewTab: async id => browserService?.previewTab(id),
        captureComputer: async (screen, signal) => (await import('./companion-bot/computer-screen')).captureComputerScreen(screen,signal),
        videoLogin: () => browserService?.videoLogin() ?? Promise.resolve('unknown'),
        videoTool: (input, signal, observer) => {
          if (!browserService) throw Error('内置浏览器尚未就绪。');
          return browserService.videoTool(input, signal, observer);
        },
        musicTool: (scope, input, signal, assertAllowed, observer) => {
          if (!musicService) throw Error('音乐应用暂不可用。');
          return musicService.companionControl(scope, input, signal, assertAllowed, observer);
        },
        prepareMusicShare: (id, input, signal, observer) => {
          if (!musicService) throw Error('音乐应用暂不可用。');
          return musicService.prepareShare(id, input, signal, observer);
        },
        callAssetsRoot: MAIN_WINDOW_VITE_DEV_SERVER_URL ? path.join(app.getAppPath(), "public", "companion-call") : path.join(__dirname, "..", "renderer", MAIN_WINDOW_VITE_NAME, "companion-call"), prewarmMemory: true, memory, media, assetManagerApp: companionAssetManagerApp,
        resolveBrowserContext: id => { if (!browserService) throw Error('内置浏览器尚未启动。'); return browserService.resolveCompanionContext(id); },
        releaseBrowser: target => browserService?.releaseCompanion(target),
        browserTool: (scope, input, signal, observer) => { if (!browserService) throw Error('内置浏览器尚未就绪。'); return browserService.companionTool(scope, input, signal, observer); },
        ensureCompanionBindings: async ids => {
          // One selected DSH serves every Router. Admission checks availability
          // without starting a Host, provisioning one per character or copying
          // credentials. Native tasks retain their own durable Host binding.
          for (const id of new Set(ids)) if (!botService?.store.getCompanion(id)) throw new Error('角色不存在。');
          if (!launcher) throw Object.assign(new Error('DSH 启动器尚未就绪，请在启动器配置共享执行实例。'), { code: 'BOT_EXECUTION_INSTANCE_REQUIRED' });
          await launcher.resolveBotInstance().catch(cause => {
            throw Object.assign(new Error('请在启动器选择一个共享 DSH 执行实例；所有伙伴将共用它的账号、API、插件和技能，无需逐个配置。', { cause }),
              { code: 'BOT_EXECUTION_INSTANCE_REQUIRED' });
          });
        },
        companionRuntime: async (companionId, name, operation, signal) => {
          if (!launcher) { if (operation === 'start') throw new Error('DSH 启动器尚未就绪；聊天仍可使用。'); return; }
          if (operation === 'start') await launcher.startCompanionEnvironment(companionId, name, signal);
          else await launcher.stopCompanionEnvironment(companionId);
        },
        deletionStatus: id => botDataCleanup!.status(id,true),
        deleteCompanions: (ids,requestId,eventId) => botDataCleanup!.begin(ids[0]!,requestId,false,true,ids,eventId),
        restoreCompanionEnvironments: async (companions, signal) => {
          await launcher?.restoreCompanionEnvironments(companions, signal, id => !!botService?.store.getCompanion(id) && botService.store.getCompanion(id)?.enabled !== false);
        },
        transcribeAttachments: async (conversationId, attachments, requestId) => {
          if (!attachments.some(attachment => attachment.mimeType.startsWith('audio/') && !attachment.transcript && !attachment.analysisBlocked)) return attachments;
          return ensureLocalSpeech().run(requestId, async signal => {
            const result = [];
            for (const attachment of attachments) {
              signal.throwIfAborted();
              if (!attachment.mimeType.startsWith('audio/') || attachment.transcript || attachment.analysisBlocked) { result.push(attachment); continue; }
              const source = await media.getForAgent(conversationId, attachment.id);
              const transcript = await ensureLocalSpeech().transcribeFile(source.path, signal);
              signal.throwIfAborted();
              if (!botCanImportConversationMedia(botService?.store.getConversation(conversationId))) throw Error('聊天权限已变化，已停止转写。');
              result.push(await media.setTranscript(conversationId, attachment.id, transcript));
            }
            return result;
          });
        },
        recentPresence: (room, from, to) => desktopCapture.recentPresence(room, from, to),
        desktopCapture: process.platform === 'win32' ? async (conversationId, preferPet, input, signal) => {
          const owner = mainWindow;
          return desktopCapture.runForAgent(owner ?? undefined, conversationId, preferPet, input, signal);
        } : undefined,
        recognizeAudio: async (source, id, signal) => {
          signal.throwIfAborted();
          const speech = ensureLocalSpeech(), cancel = () => speech.cancel(id);
          signal.addEventListener('abort', cancel, { once: true });
          try {
            return await speech.run(id, async local => {
              const segments: SpeechFileSegment[] = [];
              let chars = 0, nextStartSeconds: number | undefined;
              const result = await speech.transcribeFile(source.path, AbortSignal.any([signal, local]), async segment => {
                if (nextStartSeconds !== undefined) return;
                const startSeconds = segment.startSeconds + source.startSeconds;
                if (segments.length >= 160 || segments.length > 0 && chars + segment.text.length > 8000) { nextStartSeconds = startSeconds; return; }
                const text = segment.text.slice(0, 8000);
                segments.push({ text, startSeconds, endSeconds: segment.endSeconds + source.startSeconds });
                chars += text.length;
              }, { startSeconds: source.startSeconds, maxSeconds: source.seconds, alignToStart: true });
              return { durationSeconds: result.audioSeconds, segments, nextStartSeconds };
            }, true);
          } finally { signal.removeEventListener('abort', cancel); }
        },
        model: () => { const { connection, limits } = currentBotModel(); return { ...connection, imageSupport: modelCapabilities.imageSupport(connection), contextWindow: limits.window, contextWindowSource: limits.source, maxTokens: limits.maxTokens, maxOutputTokens: limits.maxOutputTokens }; },
        onEvent: event => {
          if (botDataCleanup?.busy) return;
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(BOT_EVENT_CHANNEL, event);
          if (event.type!=='box-appearance') mobileGateway?.notify(event);
          if (event.type === 'changed' && !inboxTimer) inboxTimer = setTimeout(() => {
            inboxTimer = undefined;
            if (botService && !botDataCleanup?.busy && !applicationClosing) desktopInbox?.sync();
          }, 100);
        },
        report: error => logger?.error('companion-bot.runtime', error),
      });
      desktopInbox = new DesktopInbox(botService.store, sendInbox, (room, sender, preview) => {
        const win = mainWindow;
        if (!win || win.isDestroyed() || hasDesktopPet(win) || !Notification.isSupported()) return;
        if (win.isFocused() && win.isVisible() && !win.isMinimized()) return;
        try {
          const total = companionUnreadTotal(desktopInbox?.snapshot() ?? {});
          const toast = new Notification({
            title: total > 1 ? `世界线盒子 · ${total} 条伙伴任务已完成` : '世界线盒子 · 伙伴任务已完成',
            body: sender + '：' + preview.replace(/\s+/gu, ' '), icon: appIconImage(),
          });
          toast.on('click', () => {
            if (win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.show(); win.focus(); sendInbox(desktopInbox?.snapshot() ?? {}, room);
          });
          toast.show();
        } catch (error) { logger?.error('companion-bot.notification', error); }
      });
      return botService;
    })().catch(error => { creatingBotService = undefined; throw error; });
  };
  const deepSeekSpeech = new DeepSeekSpeech(() => {
    const config = loadAiConfig();
    const official = config.profiles.filter(profile => {
      try { return new URL(profile.baseUrl).origin === 'https://api.deepseek.com' && hasAiProfileCredential(profile.id); }
      catch { return false; }
    });
    const profile = official.find(profile => profile.id === config.activeProfileId) ?? official[0];
    return profile ? getDecryptedProfileApiKey(profile.id) : '';
  }, (input, init) => applicationNetwork!.deepSeekSpeechRequest(input, init), url => applicationNetwork!.resolveProxy(url));
  let desktopSpeech: { id: string; controller: AbortController } | undefined;
  ipcMain.handle(BOT_SPEECH_CHANNEL, async (event, input: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { ok: false, error: '无权访问伙伴语音。' };
    const parsed = botSpeechRequest.safeParse(input);
    if (!parsed.success) return { ok: false, error: '语音请求格式不正确。' };
    const request = parsed.data;
    if (request.type === 'stop') {
      if (desktopSpeech?.id === request.id) desktopSpeech.controller.abort();
      return { ok: true };
    }
    desktopSpeech?.controller.abort();
    const controller = new AbortController();
    desktopSpeech = { id: request.id, controller };
    const emit = (payload: { audio?: Uint8Array; done?: boolean; error?: string }) => {
      if (!controller.signal.aborted && !event.sender.isDestroyed()) event.sender.send(BOT_SPEECH_EVENT_CHANNEL, { id: request.id, ...payload });
    };
    void (async () => {
      const bot = await ensureBotService();
      const room = bot.store.getConversation(request.conversationId);
      if (!room || room.dissolvedAt || !room.memberIds.includes('user') && room.kind !== 'peer') throw Error('当前会话不可用。');
      const text = speechText(bot.store.getMessage(request.messageId), room.id, request.partId, request.pageIndex);
      await deepSeekSpeech.play(text, !!request.partId, audio => emit({ audio }), controller.signal);
      emit({ done: true });
    })().catch(error => emit({ error: error instanceof Error ? error.message : '伙伴语音播放失败。' })).finally(() => {
      if (desktopSpeech?.controller === controller) desktopSpeech = undefined;
    });
    return { ok: true };
  });
  app.once('before-quit', () => desktopSpeech?.controller.abort());
  const mobileOptions = { root: app.getPath('userData'), music: musicService,
    browserTabs: () => browserService?.companionTabs() ?? [],
    browserTabReference: async (id: string) => { if (!browserService) throw Error('内置浏览器尚未启动。'); return browserService.companionTabReference(id); }, bot: ensureBotService, media: ensureBotMediaService, speech: deepSeekSpeech,
    callAssetsRoot: MAIN_WINDOW_VITE_DEV_SERVER_URL ? path.join(app.getAppPath(), 'public', 'companion-call') : path.join(__dirname, '..', 'renderer', MAIN_WINDOW_VITE_NAME, 'companion-call'),
    report: (error: unknown) => logger?.error('companion-bot.mobile', error) };
  const usePublicMobileEndpoint = process.env.WORLDLINEBOX_E2E !== '1' || process.env.WORLDLINEBOX_MOBILE_PUBLIC_TEST === '1';
  const mobileSettings = new MobileAccessSettings(mobileOptions.root, async access => {
    const isolatedDeviceTest = process.env.WORLDLINEBOX_E2E === '1' && process.env.WORLDLINEBOX_DEVICE_E2E === '1';
    const gateway = await startMobileGateway({ ...mobileOptions, computers, access, ...(isolatedDeviceTest?{port:0}:{}), ...(usePublicMobileEndpoint ? { port: 0, lanTransferPort: 47834 } : {}) });
    if (!gateway) throw new Error('Mobile listener failed to start.');
    let ssh: Awaited<ReturnType<typeof startMobileSsh>> | undefined;
    let discovery: ReturnType<typeof advertiseMobileSsh> | undefined;
    try {
      const listener = ssh = await startMobileSsh(mobileOptions.root, access, { computers, ...(isolatedDeviceTest?{port:0}:{}), targetPort: gateway.port, lan: usePublicMobileEndpoint,
        async approve(name, code, signal) {
          if (!mainWindow || mainWindow.isDestroyed() || applicationClosing || signal.aborted) return false;
          return criticalConfirmationWindowManager?.request({
            title: '设备连接', heading: name + ' 请求连接', pairingCode: code,
            message: '请核对这部手机上显示的连接码。',
            detail: '同意后，手机可以查看和发送伙伴消息及附件。下次将自动连接这台电脑。',
            cancelLabel: '拒绝', confirmLabel: '同意连接',
          }, signal) ?? false;
        } });
      if (usePublicMobileEndpoint) discovery = advertiseMobileSsh(listener.fingerprint, listener.sshPort, access.hostName);
      let remote: ReturnType<typeof maintainPublicTunnel> | undefined;
      function setRemote(enabled: boolean) {
        if (enabled && usePublicMobileEndpoint) remote ??= maintainPublicTunnel((signal, report) =>
          startMobilePublicTunnel(app.getAppPath(), mobileOptions.root, listener.sshPort, signal, currentNetworkEnvironment()?.HTTPS_PROXY, report, fetchApplicationNetwork));
        else { remote?.close(); remote = undefined; }
        computers?.remoteChanged();
      }
      setRemote(access.remoteEnabled);
      computers?.start(() => ({ fingerprint:listener.fingerprint,port:listener.sshPort,
        hosts:usePublicMobileEndpoint ? localAddresses().slice(0,8) : [listener.host],remote:remote?.current?.host }));
      mobileGateway = gateway;
      return { ...listener, setRemote, rename(name: string) { discovery?.rename(name); },
        get host() { return remote?.current?.host ?? (usePublicMobileEndpoint ? localAddresses()[0] : undefined) ?? listener.host; },
        get sshPort() { return remote?.current ? 443 : listener.sshPort; },
        get transport() { return remote?.current ? 'wss' as const : undefined; },
        get endpointMode() { return remote?.current?.endpointMode; },
        get remoteStatus() { return remote?.status; },
        get remoteIssue() { return remote?.issue; },
        get remoteDiagnostic() {
          if (!remote) return undefined;
          if (remote.current) return remote.diagnostic;
          const settings = applicationNetwork?.state().settings;
          const policy = settings?.proxyMode === 'custom' ? settings.proxyRouting ?? 'global' as const : settings?.proxyMode;
          return { ...remote.diagnostic, policy };
        },
        retryRemote() { remote?.retry(); },
        get discoveryStatus() { return discovery?.status; },
        get lan() { return usePublicMobileEndpoint ? { hosts: localAddresses().slice(0, 8), port: listener.sshPort } : undefined; },
        connected: gateway.connected, supportsPush: gateway.supportsPush, pushChanged: gateway.pushChanged,
        publicationHead: async () => (await ensureBotService()).store.publicationHead(),
        disconnect(id: string) { gateway.disconnect(id); listener.disconnect(id); },
        close() { computers?.stop(); remote?.close(); discovery?.close(); listener.close(); gateway.close(); if (mobileGateway === gateway) mobileGateway = undefined; } };
    } catch (error) { discovery?.close(); ssh?.close(); gateway.close(); throw error; }
  }, undefined, usePublicMobileEndpoint && hasFixedMobilePublicEndpoint(),
  usePublicMobileEndpoint ? new MobileAddressBook() : undefined);
  try {
    computers = new ComputerLink({
      root:mobileOptions.root, name:() => mobileSettings.hostName, allowRemote:() => mobileSettings.remoteEnabled,
      addresses:usePublicMobileEndpoint ? new MobileAddressBook() : undefined,
      discover:usePublicMobileEndpoint ? discoverComputers : undefined,
      phones:()=>mobileSettings.pairedPhones,
      notifyPhone:id=>mobileGateway?.deviceMessage(id),
      local:async () => (await ensureBotService()).store.listCompanions().filter(bot => bot.enabled !== false)
        .map(({id,name,avatar,profile}) => ({id,name,avatar,summary:profile?.summary,work:profile?.work})),
      run:async turn => (await ensureBotService()).computerTurn(turn),
      schedule:(id,command) => {
        if (!botService || applicationClosing || botDataCleanup?.busy) throw Error('伙伴日程暂不可用。');
        return botService.manageSchedule(id,command);
      },
      encrypt:token => {
        if (!safeStorage.isEncryptionAvailable()) throw Error('系统安全存储不可用。');
        return safeStorage.encryptString(token).toString('base64');
      },
      decrypt:value => safeStorage.decryptString(Buffer.from(value,'base64')),
      changed:()=>{
        if(applicationClosing || botDataCleanup?.busy)return;
        void ensureBotService().then(bot=>bot.devicesChanged()).catch(error=>logger?.error('companion-bot.directory',error));
      },
    });
  } catch (error) { logger?.error('companion-bot.computers',error); }
  const mobileSettingsReady = mobileSettings.initialize().catch(error => logger?.error('companion-bot.mobile.start', error));
  ipcMain.handle(COMPUTER_CHANNEL,async (event,input:unknown) => {
    if (applicationClosing || !mainWindow || mainWindow.isDestroyed() || event.sender!==mainWindow.webContents ||
        event.senderFrame!==mainWindow.webContents.mainFrame) return {ok:false,error:'无权访问电脑协作。'};
    const parsed = computerRequest.safeParse(input);
    if (!computers || !parsed.success) return {ok:false,error:'电脑协作不可用或参数无效。'};
    await mobileSettingsReady;
    try { return await computers.request(parsed.data); }
    catch (error) { return {ok:false,error:error instanceof Error ? error.message : '电脑协作失败。'}; }
  });
  ipcMain.handle(MOBILE_ACCESS_CHANNEL, async (event, input: unknown) => {
    if (applicationClosing || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { ok: false, error: '无权管理移动连接。' };
    const parsed = mobileSettingsRequest.safeParse(input);
    if (!parsed.success) return { ok: false, error: '请检查连接参数。' };
    await mobileSettingsReady;
    try {
      const result = await mobileSettings.request(parsed.data);
      if (parsed.data.type.startsWith('device.')) computers?.syncPhones();
      return result;
    }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : '移动连接操作失败。' }; }
  });
  app.once('before-quit', () => { mobileSettings.close(); computers?.close(); });
  const companionGateway = new CompanionGateway({
    root: app.getPath('userData'), bot: ensureBotService, media: ensureBotMediaService,
    encrypt(value) {
      if (!safeStorage.isEncryptionAvailable()) throw Error('Credential storage unavailable');
      return safeStorage.encryptString(value);
    },
    decrypt: value => safeStorage.decryptString(value),
    copy: value => clipboard.writeText(value),
    report: error => logger?.error('companion-gateway.settings', error),
  });
  app.once('before-quit', () => companionGateway.close());
  ipcMain.handle(COMPANION_GATEWAY_CHANNEL, async (event, input: unknown) => {
    if (applicationClosing || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) return { error: 'unauthorized' };
    const parsed = gatewayRequest.safeParse(input);
    if (!parsed.success) return { error: 'invalid' };
    if (parsed.data.type !== 'export') return companionGateway.request(parsed.data);
    const filename = 'wlb-companions.mjs';
    const target = await dialog.showSaveDialog(mainWindow, { defaultPath: filename, filters: [{ name: 'Node.js', extensions: ['mjs'] }] });
    if (!target.filePath || target.canceled) return { cancelled: true };
    const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
    await writeFile(target.filePath, await readFile(path.join(root, filename)));
    return companionGateway.request({ type: 'state' });
  });
  const ensureLocalSpeech = () => localSpeechService ??= new LocalSpeechService({
    root: path.join(app.getPath('userData'), 'local-speech'),
    resources: app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
    appPath: app.getAppPath(), ffmpeg: () => resolveHostMediaBinaries()?.ffmpegPath,
    fetchFn: async (input, init) => (await import('electron')).net.fetch(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init),
  });
  ipcMain.handle(LOCAL_SPEECH_CHANNEL, async (event, input: unknown): Promise<LocalSpeechResponse> => {
    if (applicationClosing || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return { ok: false, error: '无权访问本地语音服务。' };
    const parsed = localSpeechRequestSchema.safeParse(input); if (!parsed.success) return { ok: false, error: '语音请求无效。' };
    const request = parsed.data, speech = ensureLocalSpeech();
    if (request.type === 'speech.status') return { ok: true, status: speech.status() };
    if (request.type === 'speech.cancel') { speech.cancel(request.requestId); return { ok: true, cancelled: true }; }
    try {
      return await speech.run(request.requestId, async signal => {
        if (request.type === 'speech.prepare') { await speech.warmup(signal); return { ok: true, status: speech.status() }; }
        if (request.type === 'speech.transcribe') return { ok: true, transcript: await speech.transcribeWave(Buffer.from(request.audio, 'base64'), signal) };
        const bot = await ensureBotService(), media = await ensureBotMediaService();
        const allowed = () => botCanImportConversationMedia(bot.store.getConversation(request.conversationId));
        if (!allowed()) throw Error('当前聊天不允许发送或转写语音。');
        if (request.type === 'speech.voice') {
          const bytes = Buffer.from(request.audio, 'base64'), transcript = await speech.transcribeWave(bytes, signal);
          signal.throwIfAborted(); if (!allowed()) throw Error('聊天权限已变化，已停止保存语音。');
          return { ok: true, transcript, media: await media.importVoice(request.conversationId, bytes, transcript) };
        }
        const source = await media.getForAgent(request.conversationId, request.attachmentId);
        if (!source.ref.mimeType.startsWith('audio/')) throw Error('此附件不是音频。');
        const transcript = source.ref.transcript ?? await speech.transcribeFile(source.path, signal);
        signal.throwIfAborted(); if (!allowed()) throw Error('聊天权限已变化，已停止转写。');
        return { ok: true, transcript, media: await media.setTranscript(request.conversationId, request.attachmentId, transcript) };
      });
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '本地语音识别失败。' }; }
  });
  const { BotDataCleanupService } = await import('./companion-bot/data-cleanup');
  const desktopCapture = createBotDesktopCapture(ensureLocalSpeech, () => resolveHostMediaBinaries()?.ffmpegPath, activity => windowsTray?.updateCompanionActivity(activity));
  const scheduleDatabase = path.join(app.getPath('userData'), 'companion-bot-v2', 'bot.sqlite');
  let companionWakeRetry: ReturnType<typeof setTimeout> | undefined;
  const wakeCompanion = () => {
    clearTimeout(companionWakeRetry);
    if (applicationClosing || botDataCleanup?.busy) return;
    if (botService) { botService.awaken(); return; }
    void import('./companion-bot/schedules').then(({ hasCompanionBackgroundWork }) => {
      if (!applicationClosing && !botDataCleanup?.busy && hasCompanionBackgroundWork(scheduleDatabase)) return ensureBotService();
    }).catch(error => {
      logger?.error('companion-bot.schedule.start', error);
      if (!applicationClosing && !botDataCleanup?.busy) {
        clearTimeout(companionWakeRetry);
        companionWakeRetry = setTimeout(wakeCompanion, 60_000);
        companionWakeRetry.unref();
      }
    });
  };
  let retiringBotRuntime: { service?: BotService; creating?: Promise<BotService>; media?: Promise<BotMediaService>; speech?: LocalSpeechService } | undefined;
  botDataCleanup = new BotDataCleanupService({ root: path.join(app.getPath('userData'), 'companion-bot-v2'), moduleRoot: app.getAppPath(),
    eraseNativeProfile: async id => {
      if (!dshLauncher) throw Error('DSH 启动器未就绪。');
      await eraseLocalCallModel(callModelProfile, id);
      await dshLauncher.eraseCompanionProfile(path.join(app.getPath('userData'), 'companion-bot-v2'), id);
    },
    finishReply: async eventId => {
      const deadline=Date.now()+60_000;
      while (!applicationClosing && botService?.store.getEvent(eventId)?.status==='running' && Date.now()<deadline)
        await new Promise(resolve=>setTimeout(resolve,200));
    },
    quiesce: async () => {
      desktopCapture.stopPresence();
      // Retain ownership across a failed close. A retry must never assume a
      // runtime released its file handles merely because globals were cleared.
      const { service, creating, media, speech } = retiringBotRuntime ??= { service: botService, creating: creatingBotService, media: botMediaService, speech: localSpeechService };
      botService = undefined; creatingBotService = undefined; botMediaService = undefined;
      desktopInbox = undefined; sendInbox({});
      localSpeechService = undefined;
      const results = await Promise.allSettled([
        creating ? creating.then(value => value.shutdown()) : service?.shutdown(),
        media?.then(value => value.close()), speech?.close(),
      ]);
      botService = undefined; creatingBotService = undefined; botMediaService = undefined;
      desktopInbox = undefined;
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    }, resume: job => {
      retiringBotRuntime = undefined;
      // Quiescing closes the shared service, including other companions' journals.
      wakeCompanion();
      if (!applicationClosing && !botDataCleanup?.busy) void ensureLocalSpeech().prewarm().catch(error => logger?.error('local-speech.prewarm', error));
      for (const companionId of job.targets ?? [job.companionId]) {
        const notification={type:'data-cleared' as const, companionId, deleted:job.deleteProfile};
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(BOT_EVENT_CHANNEL,notification);
        mobileGateway?.notify(notification);
      }
    },
    changed: () => { if (!botDataCleanup?.busy && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(BOT_EVENT_CHANNEL, { type: 'changed' }); },
    report: error => logger?.error('companion-bot.data-cleanup', error),
  });
  await botDataCleanup.ready();
  // Load and retain the local recognizer while startup continues. Never request
  // microphone access or block the main window on a model download/load.
  void ensureLocalSpeech().prewarm().catch(error => logger?.error('local-speech.prewarm', error));
  ipcMain.handle(BOT_CHANNEL, async (event, input: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
      return { ok: false, error: '无权访问伙伴服务。' };
    const parsed = botRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: '伙伴请求格式不正确。' };
    try {
      const owner = mainWindow, action = parsed.data;
      if (action.type === 'presence.resume.get') {
        const saved = readPresenceResume(scheduleDatabase, botService?.store);
        if (!saved) return { ok: true };
        const { store } = await ensureBotService();
        const room = store.getConversation(saved.conversationId), person = store.getCompanion(saved.companionId);
        if (!person || person.enabled === false || !room || room.kind !== 'direct' || room.meeting || room.dissolvedAt
          || !room.memberIds.includes('user') || !room.memberIds.includes(saved.companionId)) {
          forgetMeeting(store, saved.conversationId);
          return { ok: true };
        }
        return { ok: true, presenceResume: readPresenceResume(scheduleDatabase, store) };
      }
      if (action.type === 'call.reserve' || action.type === 'desktop.reserve') {
        const surface = action.type === 'desktop.reserve' ? 'desktop.open' : 'call.open';
        return reserveDesktopMeeting(owner, action.conversationId, action.sessionId, surface)
          ? { ok: true } : { ok: false, error: '已有伙伴正在使用语音和消息通道，请先关闭当前桌面伙伴或结束通话。' };
      }
      if (action.type === 'call.release' || action.type === 'desktop.release') {
        const surface = action.type === 'desktop.release' ? 'desktop.open' : 'call.open';
        if (!allowsDesktopMeeting(owner, action.conversationId, action.sessionId, surface)) return { ok: true };
        const room = releaseDesktopMeeting(owner, action.sessionId, surface);
        if (room && action.type === 'desktop.release') {
          desktopCapture.endMeeting(room);
          if (action.endPresence && botService && !applicationClosing) forgetMeeting(botService.store, room);
        }
        return { ok: true };
      }
      if (action.type === 'call.open' || action.type === 'desktop.open') {
        const expired = { ok: false, error: action.type === 'desktop.open' ? '桌面伙伴已关闭，请从私聊重新打开。' : '这次视频通话已结束。' };
        if (!allowsDesktopMeeting(owner, action.conversationId, action.sessionId, action.type)) return expired;
        const result = await (await ensureBotService()).handle(action);
        if (result.ok) {
          try {
            markDesktopMeetingConnected(owner, action.conversationId, action.sessionId, action.type, () =>
              registerBotPushToTalk(owner, event => {
                if (!owner.isDestroyed()) sendToLiveWebContents(owner.webContents, BOT_PUSH_TO_TALK_CHANNEL, event);
              }));
          } catch (error) { logger?.error('companion-bot.push-to-talk', error); }
        }
        return allowsDesktopMeeting(owner, action.conversationId, action.sessionId, action.type) ? result : expired;
      }
      if (parsed.data.type === 'companion.workspace.pick') {
        const { companionId, exact } = parsed.data;
        const selection = await dialog.showOpenDialog(mainWindow,{title:exact?'选择直接使用的项目文件夹':'选择伙伴工作区的上级目录',properties:['openDirectory','createDirectory']});
        const folder = !selection.canceled && selection.filePaths[0];
        if (!folder) return {ok:true};
        if (!companionId) return {ok:true,workspace:{path:folder,exact}};
        return (await ensureBotService()).handle({type:'companion.workspace',companionId,...(exact ? {path:folder} : {parent:folder})});
      }
      if (parsed.data.type === 'call.model.import' || parsed.data.type === 'call.model.reset') {
        const { companionId } = parsed.data;
        const service = await ensureBotService();
        if (!service.store.getCompanion(companionId)) throw Error('伙伴不存在。');
        if (parsed.data.type === 'call.model.import') {
          const selection = await dialog.showOpenDialog(mainWindow, {
            title: '选择 Live2D 模型文件夹', properties: ['openDirectory'],
          });
          if (selection.canceled || !selection.filePaths[0]) return { ok: true };
          await importLocalCallModel(callModelProfile, companionId, selection.filePaths[0]);
        } else await resetLocalCallModel(callModelProfile, companionId);
        service.invalidateCallModel(companionId);
        return await service.handle({ type: 'companion.call-performance', companionId });
      }
      if (parsed.data.type === 'companion.data.clear.status') return { ok: true, cleanup: await botDataCleanup!.status(parsed.data.companionId) };
      if (parsed.data.type === 'companion.data.clear' || parsed.data.type === 'companion.delete') {
        if (!botDataCleanup!.busy && !(await ensureBotService()).store.getCompanion(parsed.data.companionId)) throw new Error('伙伴不存在。');
        return { ok: true, cleanup: await botDataCleanup!.begin(parsed.data.companionId, parsed.data.requestId, false, parsed.data.type === 'companion.delete') };
      }
      if (botDataCleanup!.busy && (action.type==='state' || action.type==='chat.activity')) return {ok:true};
      if (botDataCleanup!.busy && action.type === 'topic.context')
        return {ok:true,topicContext:{topicId:action.topicId,companionId:action.companionId,stale:true}};
      const result = await (await ensureBotService()).handle(action);
      if (action.type === 'presence.learning.observations' || action.type === 'presence.learning.media'
        || action.type === 'presence.learning.edit' || action.type === 'presence.learning.review' || action.type === 'presence.learning.diaries') {
        if (botDataCleanup?.busy || applicationClosing) return { ok: false, error: '陪伴记录暂不可用。' };
        if (action.type === 'presence.learning.observations' && action.show && result.ok && !owner.isDestroyed()) {
          if (owner.isMinimized()) owner.restore();
          owner.show(); owner.focus();
        }
      }
      return result;
    }
    catch (error) { logger?.error('companion-bot.request', error); return { ok: false, error: error instanceof Error ? error.message : '伙伴服务暂不可用。' }; }
  });
  // Previously earned diary work and unfinished native jobs resume even if the
  // user does not open the companion workspace during this launch.
  powerMonitor.on('resume', wakeCompanion);
  app.once('before-quit', () => { clearTimeout(companionWakeRetry); powerMonitor.off('resume', wakeCompanion); });
  wakeCompanion();
  // Reuse our native file drop for an immediate Ctrl+V only while Windows
  // confirms the clipboard sequence is unchanged.
  const botClipboardFiles = () => getLastWin32WrittenSnapshotIfUnchanged()?.paths ?? readFilePathsFromClipboard(createFileClipboardDeps());
  ipcMain.on(BOT_MEDIA_CLIPBOARD_CHANNEL,(event,conversationId:unknown)=>{
    event.returnValue=false;
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents||event.senderFrame!==mainWindow.webContents.mainFrame)return;
    const parsed=botMediaRequestSchema.safeParse({type:'files.paste',conversationId});
    if(!parsed.success||!botCanImportConversationMedia(botService?.store.getConversation(parsed.data.conversationId)))return;
    event.returnValue=botClipboardFiles().length>0;
  });
  const attachmentExports = new Map<string, AbortController>();
  app.once('before-quit', () => { for (const controller of attachmentExports.values()) controller.abort(); });
  app.once('before-quit', () => desktopCapture.stopPresence());
  ipcMain.handle(BOT_MEDIA_CHANNEL,async(event,input:unknown):Promise<BotMediaResponse>=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents||event.senderFrame!==mainWindow.webContents.mainFrame)return{ok:false,error:'无权访问伙伴附件。'};
    const parsed=botMediaRequestSchema.safeParse(input);if(!parsed.success)return{ok:false,error:'附件请求格式不正确。'};
    try{
      const owner=mainWindow,request=parsed.data;
      if(request.type==='desktop.cancel'){desktopCapture.cancel(request);return{ok:true};}
      if (request.type === 'desktop.presence.audio-sample') {
        if (applicationClosing || botDataCleanup?.busy) return { ok: true, cancelled: true };
        return await desktopCapture.handlePresenceAudio(owner, request);
      }
      const service=await ensureBotService();
      if (!('surface' in request)) await service.handle({type:'state',conversationId:request.conversationId});
      const room=service.store.getConversation(request.conversationId);
      if(!botCanInspectConversation(room))throw new Error('附件会话不存在或不对用户开放。');
      if(['files.pick','files.paste','files.import','pack.pick','pack.import'].includes(request.type)&&!botCanImportConversationMedia(room))throw new Error('正在旁观伙伴私聊，不能向这段私聊添加附件。');
      if (request.type === 'desktop.presence.remember' || request.type === 'desktop.presence.forget' || request.type === 'desktop.presence.resume') {
        if (request.surface !== 'pet' || !allowsDesktopMeeting(owner, request.conversationId, request.sessionId, 'desktop.open') || !desktopPetMode(request.conversationId))
          throw Error('桌面陪伴已关闭。');
        if (request.type === 'desktop.presence.forget') {
          forgetPresence(service.store, request.conversationId);
        } else {
          const { companionId, conversationId } = service.presenceLearningScope(request.conversationId);
          const grant = desktopCapture.presenceGrant(owner, request);
          if (!grant) throw Error('陪伴采集已结束。');
          if (request.type === 'desktop.presence.remember') {
            if (!grant.connected) throw Error('陪伴采集尚未接通。');
            rememberPresence(service.store, { conversationId, companionId, energy: grant.energy });
          } else {
            const saved = readPresenceResume(scheduleDatabase, service.store);
            if (saved?.conversationId !== conversationId || saved.companionId !== companionId || saved.energy !== grant.energy || grant.connected) throw Error('这次陪伴已关闭。');
            await grant.target.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(BOT_PRESENCE_RESUME_EVENT)}, { detail: ${JSON.stringify(request.requestId)} }))`, true);
          }
        }
        return { ok: true };
      }
      const media=await ensureBotMediaService();
      if ('surface' in request) {
        if (!room || !['direct', 'group'].includes(room.kind) || !botCanImportConversationMedia(room)) throw Error('当前聊天无法添加桌面采集内容。');
        if (request.type === 'desktop.presence.start' && (request.meeting !== true || request.surface !== 'pet' || !desktopPetMode(request.conversationId))) throw Error('请在悬浮球或桌宠中启动陪伴模式。');
        if (request.type === 'desktop.presence.start' && !allowsDesktopMeeting(owner, request.conversationId, request.sessionId, 'desktop.open')) throw Error('桌面伙伴已关闭，请从私聊重新打开。');
        const transcriptScope = room.kind === 'direct' && (request.type === 'desktop.presence.start'
          || request.type === 'desktop.presence.archive.list' || request.type === 'desktop.presence.archive.clear')
          ? service.presenceLearningScope(request.conversationId) : undefined;
        return await desktopCapture.capture(owner, request, media, () => service.presenceTarget(request.conversationId,
          request.surface === 'pet' ? 'pet' : 'call'), () => service.dailyPresenceTarget(request.conversationId),
          transcriptScope && { transcripts: service.livePresenceTranscripts, ownerId: transcriptScope.companionId, conversationId: transcriptScope.conversationId });
      }
      const dialogOwner=callPetFor(mainWindow)??mainWindow;
      let stickerRoom = request.conversationId;
      if ('companionId' in request && request.companionId && ['packs.list','stickers.list','pack.pick','sticker.use'].includes(request.type)) {
        if (!room?.memberIds.includes(request.companionId) || request.companionId === 'user') throw Error('请选择当前聊天中的伙伴。');
        stickerRoom = service.store.openDirect(request.companionId).id;
      }
      switch(request.type){
        case 'sticker.use':{
          if (!botCanImportConversationMedia(room) || !await media.librarySticker(stickerRoom,request.stickerId)) throw Error('表情已移出这个伙伴的收藏。');
          return {ok:true,media:await media.transferToConversation({sourceConversationId:stickerRoom,targetConversationId:request.conversationId,attachmentIds:[request.stickerId]})};
        }
        case 'packs.list':return{ok:true,packs:await media.listPacks({conversationId:stickerRoom})};
        case 'stickers.list':return{ok:true,media:await media.listStickers({conversationId:stickerRoom,packId:request.packId})};
        case 'media.list':return{ok:true,media:await media.listMedia(request.conversationId)};
        case 'media.text.read':return{ok:true,textPage:await media.readTextPage(request)};
        case 'media.office.read': {
          const source = await media.getForAgent(request.conversationId, request.id);
          const { readOfficeParts } = await import('./companion-bot/media-office');
          return { ok: true, officeParts: await readOfficeParts(source.path, source.ref.originalName || source.ref.name) };
        }
        case 'attachment.export': {
          const key = JSON.stringify([request.conversationId, request.id, request.exportId]);
          const controller = new AbortController();
          if (attachmentExports.has(key)) throw Error('导出任务已经开始。');
          attachmentExports.set(key, controller);
          try {
            const { editedExtension, exportAttachment } = await import('./companion-bot/media-edit');
            const [ref] = await media.resolveForConversation(request.conversationId, [request.id]);
            const ext = editedExtension(ref!, request.edit);
            controller.signal.throwIfAborted();
            const selection = await dialog.showSaveDialog(dialogOwner, {
              title: '导出编辑副本', defaultPath: path.parse(ref!.originalName || ref!.name).name + '-edited' + ext,
              filters: [{ name: ext.slice(1).toUpperCase(), extensions: [ext.slice(1)] }],
            });
            if (selection.canceled || !selection.filePath) return { ok: true, cancelled: true };
            if (!botCanInspectConversation(service.store.getConversation(request.conversationId))) throw Error('附件权限已变更。');
            const source = await media.getForAgent(request.conversationId, request.id, controller.signal);
            await media.assertEditDestination(selection.filePath);
            await exportAttachment(source, request.edit, selection.filePath, request.edit.kind === 'clip' ? resolveHostMediaBinaries()?.ffmpegPath : undefined, controller.signal);
            return { ok: true, savedPath: selection.filePath };
          } catch (error) {
            if (controller.signal.aborted) return { ok: true, cancelled: true };
            throw error;
          } finally { attachmentExports.delete(key); }
        }
        case 'attachment.export.cancel':
          attachmentExports.get(JSON.stringify([request.conversationId, request.id, request.exportId]))?.abort();
          return { ok: true };
        case 'files.import':return{ok:true,media:await media.importFiles(request)};
        case 'files.paste':{
          const paths=botClipboardFiles();
          if(paths.length)return{ok:true,media:await media.importFiles({conversationId:request.conversationId,paths})};
          const image=clipboard.readImage();
          return image.isEmpty()?{ok:true,cancelled:true}:{ok:true,media:[await media.importClipboardImage(request.conversationId,image.toPNG())]};
        }
        case 'pack.import':{
          const pack = await media.importStickerPack(request);
          service.stickerLibraryChanged(request.conversationId);
          return {ok:true,pack};
        }
        case 'files.pick':{
          const selection=await dialog.showOpenDialog(dialogOwner,{title:'选择发送的附件',properties:['openFile','multiSelections']});
          return selection.canceled?{ok:true,cancelled:true}:{ok:true,media:await media.importFiles({conversationId:request.conversationId,paths:selection.filePaths})};
        }
        case 'pack.pick':{
          const selection=await dialog.showOpenDialog(dialogOwner,{title:'导入表情包文件夹',properties:['openDirectory']});
          if (selection.canceled) return {ok:true,cancelled:true};
          const pack=await media.importStickerPack({conversationId:stickerRoom,directory:selection.filePaths[0]!});
          service.stickerLibraryChanged(stickerRoom);return {ok:true,pack};
        }
        case 'attachment.save':{
          const [source]=await media.resolveForConversation(request.conversationId,[request.id]),selection=await dialog.showSaveDialog(dialogOwner,{title:'保存附件',defaultPath:source!.originalName||source!.name});
          if(selection.canceled||!selection.filePath)return{ok:true,cancelled:true};
          await media.saveAttachment({conversationId:request.conversationId,id:request.id,destination:selection.filePath});
          return{ok:true,savedPath:selection.filePath};
        }
        case 'attachment.copy': {
          const file = await media.getForClipboard(request.conversationId, request.id);
          if (!botCanInspectConversation(service.store.getConversation(request.conversationId))) throw Error('附件权限已变更。');
          if (!writeFilePathsToClipboard([file], createFileClipboardDeps(), 'copy')) throw Error('无法复制附件到剪贴板，请重试。');
          return { ok: true };
        }
        case 'attachment.open':
        case 'attachment.reveal': {
          const source = await media.getForUserOpen(request.conversationId, request.id);
          if (request.type === 'attachment.reveal') {
            shell.showItemInFolder(source.path);
          } else {
            const error = await shell.openPath(source.path);
            if (error) throw new Error(error);
          }
          return { ok: true };
        }
      }
    }catch(error){return{ok:false,error:error instanceof Error?error.message:'附件操作失败。'};}
  });
  bindRendererKeyboardFocusLogger(logger);
  const updateStagingRoot = path.join(app.getPath('userData'), 'update-staging');
  if (process.platform === 'win32') {
    await reapWindowsInstallerStaging(updateStagingRoot, error => logger?.error('app-update.stale-staging', error));
  }
  appUpdateService = createAppUpdateService({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    executablePath: app.getPath('exe'),
    tempDirectory: updateStagingRoot,
    downloadsDirectory: app.getPath('downloads'),
    environment: process.env,
    fetchImpl: createAppUpdateE2eFetch(),
    openPath: (filePath) => shell.openPath(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    launchInstaller: async (installerPath) => {
      if (process.platform === 'win32') {
        if (
          !app.isPackaged && process.env.WORLDLINEBOX_E2E === "1"
          && process.env.WORLDLINEBOX_E2E_APP_UPDATE_FIXTURE === "1"
        ) {
          // Keep the real updater download, extraction, cleanup worker and app
          // quit path; only the inert fixture installer process is simulated.
          await scheduleWindowsInstallerCleanup(installerPath, 730241, updateStagingRoot);
        } else {
          const installer = spawn(installerPath, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          await new Promise<void>((resolve, reject) => {
            const handleSpawnError = (error: Error) => reject(error);
            installer.once('error', handleSpawnError);
            installer.once('spawn', async () => {
              installer.off('error', handleSpawnError);
              if (installer.pid === undefined) {
                reject(new Error('The Windows installer process has no process ID.'));
                return;
              }
              installer.unref();
              try {
                await scheduleWindowsInstallerCleanup(installerPath, installer.pid, updateStagingRoot);
              } catch {
                // The installer is already running and may be waiting for us
                // to exit. Cleanup logs its own failure; handoff must continue.
              }
              resolve();
            });
          });
        }
      } else {
        const openError = await shell.openPath(installerPath);
        if (openError !== '') throw new Error(openError);
      }
      beginUpdateHandoff();
    },
    onDownloadProgress: (progress) => {
      mainWindow?.webContents.send(APP_UPDATE_PROGRESS_CHANNEL, progress);
    },
    logger,
  });
  // WorldlineBox-wgmy: 会话日志最多保留最近 100 份，启动时清理最旧；
  // 清理失败不得阻断启动。
  try {
    pruneSessionLogs(app.getPath("logs"));
  } catch (error) {
    logger?.error("session-log.prune", error);
  }
  criticalConfirmationWindowManager = new CriticalConfirmationWindowManager({
    getParentWindow: () => mainWindow ?? null,
    createWindow: (options) => new BrowserWindow(withAppWindowIcon(options)),
    ipcMain,
    preloadPath: path.join(__dirname, 'critical-confirmation.js'),
    logger,
  });
  criticalConfirmationBroker = new RendererCriticalConfirmationBroker({
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const contents = mainWindow.webContents;
      return {
        id: contents.id,
        isDestroyed: () => contents.isDestroyed(),
        send: (channel, payload) => {
          contents.send(channel, payload);
        },
        once: (event, listener) => {
          contents.once(event, listener);
        },
        removeListener: (event, listener) => {
          contents.removeListener(event, listener);
        },
      };
    },
    ipcMain,
    logger,
  });
  mcpScriptApprovalBroker = new RendererMcpScriptApprovalBroker({
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const contents = mainWindow.webContents;
      return {
        id: contents.id,
        isDestroyed: () => contents.isDestroyed(),
        send: (channel, payload) => {
          contents.send(channel, payload);
        },
        dismiss: (requestId) => {
          contents.send(MCP_SCRIPT_APPROVAL_DISMISSED_CHANNEL, requestId);
        },
        once: (event, listener) => {
          contents.once(event, listener);
        },
        removeListener: (event, listener) => {
          contents.removeListener(event, listener);
        },
      };
    },
    onShowWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    },
    ipcMain,
    logger,
  });
  app.on("child-process-gone", (_event, details) => {
    logRendererChildProcessGone(logger, undefined, details);
  });
  applyDevAppIcon();
  const uploadStagingRoot = path.join(app.getPath('userData'), 'extension-uploads');
  const staleClipboardCount = cleanupStaleClipboardImages(app.getPath("temp"));
  if (staleClipboardCount > 0) {
    logger.info(
      "desktop-ingestion.clipboard-cleanup",
      "Removed stale clipboard staging directories.",
      {
        removedCount: staleClipboardCount,
      },
    );
  }
  workerClient = new LibraryWorkerClient(
    path.join(__dirname, "library_worker.js"),
    logger,
    {
      ...process.env,
      WORLDLINEBOX_LIBRARY_METADATA_CACHE_PATH: path.join(
        app.getPath('userData'),
        'library-metadata-cache',
      ),
      WORLDLINEBOX_SEMANTIC_LEGACY_CACHE_ROOT: app.getPath('userData'),
      WORLDLINEBOX_EXTENSION_STAGING_ROOT: uploadStagingRoot,
      WORLDLINEBOX_MAIN_PROCESS_SESSION_ID: mainProcessSessionId,
    },
  );
  startupWindow?.set("storage", "准备本地数据入口，按需打开资源库");
  const activeOnlineMediaService = ensureOnlineMediaService();
  workerClient.onOnlineMediaResolveRequest((req) => activeOnlineMediaService.resolveUrl(req));
  workerClient.onOnlineMediaThumbnailRequest((req) => activeOnlineMediaService.captureThumbnail(req));
  workerClient.onOnlineMediaDownloadVideoRequest((req) => activeOnlineMediaService.downloadVideoToStaging(req));
  workerClient.publishShowMissingLinkedFiles(showMissingLinkedFiles);
  // WorldlineBox-65d837: remove any `.del-*` aside roots that could not be deleted
  // during a previous session (deferred-cleanup store, backoff loop).
  const activeWorkerClient = workerClient;
  let workerRecoveryEpoch = 0;
  workerClient.onRecovery((event) => {
    if (event.state === 'recovering') {
      workerRecoveryEpoch += 1;
      // Semantic sessions belong to the old Worker generation. Status polling
      // will reopen them against persisted vectors after the Worker recovers.
      void Promise.all([
        embeddingTestIndex?.close(),
        embeddingHttpIndex?.close(),
      ]).catch((error: unknown) => logger?.error('embedding.worker-recovery', error));
      publishLifecycle({ type: 'worker.recovering' });
      return;
    }
    if (event.state === 'failed') {
      workerRecoveryEpoch += 1;
      publishLifecycle({ type: 'worker.failed' });
      return;
    }
    const recoveryEpoch = ++workerRecoveryEpoch;
    // Clear generation-bound caches and resend Worker configuration before
    // the client releases its request gate. Slow plugin/AI work follows below.
    for (const libraryId of event.failedLibraryIds) {
      sourcePathCache.clearLibrary(libraryId);
      clearArtifactPathCache(libraryId);
      clearNativeAssetDragCache(libraryId);
    }
    for (const library of event.libraries) {
      sourcePathCache.clearLibrary(library.libraryId);
      clearArtifactPathCache(library.libraryId);
      clearNativeAssetDragCache(library.libraryId);
      activeWorkerClient.publishPluginThumbnailExtensions(
        library.libraryId,
        pluginThumbnailExtensionsFor(library.libraryId),
      );
    }
    activeWorkerClient.publishShowMissingLinkedFiles(showMissingLinkedFiles);
    // Plugin activation and AI queue scheduling can call client.request(), so
    // run them after the gate is released while retaining the epoch guard.
    setTimeout(() => {
      void (async () => {
        if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
        for (const libraryId of event.failedLibraryIds) {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          publishLifecycle({ type: 'library.closed', libraryId });
        }
        for (const library of event.libraries) {
          if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
          try {
            await notifyLibraryOpenedSideEffects({
              libraryId: library.libraryId,
              libraryDirectory: library.libraryPath,
            });
          } catch (error) {
            logger?.error('worker.recovery.library-side-effects', error, {
              libraryId: library.libraryId,
            });
          }
        }
        if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
        publishLifecycle({
          type: 'worker.recovered',
          libraryIds: event.libraries.map((library) => library.libraryId),
          failedLibraryIds: event.failedLibraryIds,
        });
      })().catch((error) => {
        logger?.error('worker.recovery.main-state', error);
        if (recoveryEpoch === workerRecoveryEpoch && activeWorkerClient.available) {
          publishLifecycle({
            type: 'worker.recovered',
            libraryIds: event.libraries.map((library) => library.libraryId),
            failedLibraryIds: event.failedLibraryIds,
          });
        }
      });
    }, 0);
  });
  // Slice E (WorldlineBox-hnmg): Main owns the shared offscreen window that renders
  // model thumbnails. The worker enqueues model jobs and asks Main to render;
  // Main replies with PNG bytes (or a typed failure) that the worker persists
  // as the standard `thumbnail` artifact.
  offscreenThumbnailRenderer = createOffscreenThumbnailRenderer({
    createWindow: (options) => {
      const offscreenWindow = new BrowserWindow(withAppWindowIcon(options));
      offscreenWindow.webContents.on(
        "console-message",
        (details) => {
          logRendererConsoleMessage(logger, details);
        },
      );
      offscreenWindow.webContents.on(
        "did-fail-load",
        (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
          logger?.error(
            "offscreen-thumbnail.page-load-failed",
            new Error(`${errorCode}: ${errorDescription}`),
            { errorCode, validatedURL, isMainFrame },
          );
        },
      );
      offscreenWindow.webContents.on("did-finish-load", () => {
        logger?.info(
          "offscreen-thumbnail.page-finished-load",
          "Offscreen renderer page finished loading.",
        );
        void offscreenWindow.webContents
          .executeJavaScript(
            "({ readyState: document.readyState, body: document.body.innerHTML, hasBridge: Boolean(window.offscreenThumbnail), debug: window.__worldlineboxOffscreenThumbnailDebug })",
          )
          .then((state) => {
            logger?.info(
              "offscreen-thumbnail.page-state",
              "Inspected offscreen renderer page state.",
              { state },
            );
          })
          .catch((error: unknown) => {
            logger?.error("offscreen-thumbnail.page-state", error);
          });
      });
      return offscreenWindow;
    },
    onFrameMessage: (listener) => {
      const onFrameMessage = (_event: Electron.IpcMainEvent, payload: unknown): void => {
        listener(payload);
      };
      ipcMain.on(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
      return () =>
        ipcMain.removeListener(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
    },
    logger: {
      error: (scope, error, context) => logger?.error(scope, error, context),
      info: (scope, message, context) => logger?.info(scope, message, context),
    },
    pageUrl: resolveOffscreenPageUrl({
      devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL ?? null,
      rendererOutDir: packagedRendererOutDir(),
    }),
    preloadPath: path.join(__dirname, "offscreen.js"),
  });
  workerClient.onModelThumbnailRenderRequest((request, sourceAuthorizations) => {
    const renderer = offscreenThumbnailRenderer;
    if (!renderer) {
      return Promise.resolve({
        status: "failed" as const,
        errorCode: "MODEL_WINDOW_FAILED",
        reason: "offscreen thumbnail renderer unavailable",
      });
    }
    registerModelThumbnailSourceAuthorizations(sourceAuthorizations);
    return renderer.renderModelThumbnail(request).finally(() => {
      clearModelThumbnailSourceAuthorizations(sourceAuthorizations);
    });
  });
  workerClient.onModelThumbnailRenderCancel((requestId) => {
    offscreenThumbnailRenderer?.cancelModelThumbnail(requestId);
  });
  // WorldlineBox-8ca259: HTML document thumbnails capture the source in a fresh
  // offscreen window in Main; the Worker persists the artifact bytes.
  workerClient.onDocumentThumbnailRenderRequest((request) =>
    renderDocumentThumbnail(request, logger!),
  );
  automationExecutionJournal = new AutomationExecutionJournal({
    store: createJsonFileAutomationExecutionStore(
      path.join(app.getPath('userData'), 'automation-executions.json'),
    ),
    logger,
  });
  const automationIdempotencyStore = createJsonFileAutomationIdempotencyStore(
    path.join(app.getPath('userData'), 'automation-idempotency.json'),
  );
  mcpPermissionPolicyStore = new McpPermissionPolicyStore(app.getPath('userData'));
  mcpOperationChallengeStore = new McpOperationChallengeStore();
  mcpPermissionBroker = new McpPermissionBroker({
    policyStore: mcpPermissionPolicyStore,
    challengeStore: mcpOperationChallengeStore,
    audit: logger,
  });
  automationRecentScripts = createJsonFileAutomationRecentScriptsStore(
    path.join(app.getPath('userData'), 'automation-recent-scripts.json'),
  );
  const automationWorkerAdapter = new AutomationLibraryWorkerAdapter(workerClient, {
    isAiAnalysisEnabled: isAssetAiAnalysisEnabled,
    onAiEnqueued: (libraryId) => processAiQueue(libraryId),
    onAiEnqueueError: (error, libraryId) => {
      logger?.error('automation.ai-queue.trigger-failed', error, { libraryId });
    },
  });
  automationScriptFiles = new AutomationScriptFileService({
    selectOpenScript: selectAutomationScriptToOpen,
    selectSaveScript: selectAutomationScriptToSave,
    recentScripts: automationRecentScripts,
  });
  const pendingPluginUiDialogs = new Map<string, {
    resolve: (result: unknown | null) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
    pluginInstanceId: string;
    sessionId?: string;
  }>();
  const pendingPluginUiDialogsBySession = new Map<string, string>();
  let pluginUiDialogRequestSeq = 0;
  // Preload uses ipcRenderer.send (same as widget events). handle() only
  // receives invoke(), so submit/cancel never resolved the plugin command.
  ipcMain.on(PLUGIN_UI_DIALOG_RESULT_CHANNEL, (_event, input: unknown) => {
    const parsed = pluginUiDialogResultPayloadSchema.safeParse(input);
    if (!parsed.success) return;
    const pending = pendingPluginUiDialogs.get(parsed.data.requestId);
    if (pending === undefined) return;
    pending.resolve(parsed.data.result);
  });
  ipcMain.on(PLUGIN_UI_WIDGET_EVENT_CHANNEL, (_event, input: unknown) => {
    const parsed = pluginUiWidgetEventPayloadSchema.safeParse(input);
    if (!parsed.success) return;
    const requestId = pendingPluginUiDialogsBySession.get(parsed.data.sessionId);
    if (requestId === undefined) return;
    const pending = pendingPluginUiDialogs.get(requestId);
    if (pending === undefined) return;
    const event = {
      type: parsed.data.type,
      nodeId: parsed.data.nodeId,
      value: parsed.data.value,
    };
    pluginRuntimeSupervisor?.deliverWidgetEvent(
      pending.pluginInstanceId,
      parsed.data.sessionId,
      event,
    );
    pluginTrustedRuntimeSupervisor?.deliverWidgetEvent(
      pending.pluginInstanceId,
      parsed.data.sessionId,
      event,
    );
  });
  const readSyncBinding: AssetManagerAutomationRuntime['readSyncBinding'] = (libraryId) => {
    const binding = readSyncBindings()[libraryId];
    const server = binding && readSyncServers().find((item) => item.id === binding.serverId);
    return server ? {
      serverId: server.id,
      directoryName: binding.directoryName ?? binding.subPath,
      serverFingerprint: JSON.stringify(server),
    } : null;
  };
  const confirmSync: AssetManagerAutomationRuntime['confirmSync'] = async ({ libraryId, binding, report }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const listed = await workerClient?.request({ type: 'library.list' });
    const library = listed?.ok && listed.type === 'library.list'
      ? listed.libraries.find((item) => item.libraryId === libraryId && !item.readOnly) : undefined;
    const server = readSyncServers().find((item) => item.id === binding.serverId);
    if (!library || !server || JSON.stringify(server) !== binding.serverFingerprint) return false;
    const host = new URL(server.baseUrl).host;
    const english = appLocale === 'en';
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      message: english ? `Sync “${library.displayName}” to ${host}?` : `将「${library.displayName}」与 ${host} 同步？`,
      detail: english
        ? `Upload ${report.uploads} · Download ${report.downloads} · Conflicts ${report.conflicts}\nRemote deletions ${report.remoteDeletes} · Local trash ${report.localRecycles}`
        : `上传 ${report.uploads} · 下载 ${report.downloads} · 冲突 ${report.conflicts}\n远端删除 ${report.remoteDeletes} · 本地回收 ${report.localRecycles}`,
      buttons: english ? ['Cancel', 'Sync'] : ['取消', '同步'],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  };
  automationCommandGateway = createAutomationCommandGateway(
    automationWorkerAdapter,
    {
      resolve: (executionId) => {
        const pluginContext = pluginAutomationContexts.get(executionId);
        if (pluginContext !== undefined) return pluginContext;
        return automationExecutionJournal?.resolve(executionId);
      },
    },
    {
      auditSink: automationExecutionJournal,
      auditLogger: logger,
      idempotencyStore: automationIdempotencyStore,
      domainAHostHandlers: createDomainAHostHandlers({
        workerClient: automationWorkerAdapter,
        syncRepo: {
          readSyncBindings, writeSyncBindings, resolveSyncServerCredentials, syncDeviceId,
          confirmRun: async (libraryId, report) => {
            const binding = readSyncBinding(libraryId);
            return binding !== null && confirmSync({ libraryId, binding, report });
          },
        },
      }),
      domainBHostHandlers: createDomainBHostHandlers({
        workerClient: automationWorkerAdapter,
        onImportCompleted: ({ libraryId, assetIds }) => {
          if (assetIds.length) void enqueueAutoAnalyzeAfterImport(libraryId, assetIds);
        },
      }),
      domainCHostHandlers: createDomainCHostHandlers({
        getWorkerClient: () => automationWorkerAdapter,
        getWindowTarget: () => windowRouter.lastFocusedWindow()?.webContents ?? null,
        desktopUserStateStore,
        getEmbeddingRuntime: assetEmbeddingRuntime,
        prepareEmbedding: prepareBundledEmbedding,
        pausedSemanticLibraries,
        resolveActiveEmbeddingModelId: (libraryId) => resolveEffectiveEmbeddingSelection({
          globalEnabled: true,
          defaultModelId: 'embeddinggemma-2-compact',
          libraryBinding: readEmbeddingBindings()[libraryId],
        }),
        getPluginContributionProvider: () => pluginActivationCoordinator,
        resolveMediaBinaries: () => resolveHostMediaBinaries(),
        clipboard,
        nativeImage,
      }),
      mainLibraryOperation: createAssetManagerAutomation({
        request: (request) => handleLibraryRequest(request, { consumerId: 'mcp-assets' }),
        readEmbeddingSelection: (libraryId) => resolveEffectiveEmbeddingSelection({
          globalEnabled: true,
          defaultModelId: 'embeddinggemma-2-compact',
          libraryBinding: readEmbeddingBindings()[libraryId],
        }),
        readSyncBinding,
        confirmSync,
      }),
      externalEffectHandler: {
        apply: ({ commandId, workerResult }) => {
          // The only current external automation effect is intentionally
          // consumed in Main: scripts receive the copied count, never an
          // absolute asset path or an Electron clipboard handle.
          if (commandId !== 'asset.paths.copy'
            || !workerResult.ok
            || workerResult.type !== 'media.asset-paths') {
            throw new Error(`Unexpected automation external effect: ${commandId}`);
          }
          clipboard.writeText(workerResult.absolutePaths.join('\n'));
        },
      },
      mediaBinariesHandler: {
        get: () => {
          const binaries = resolveHostMediaBinaries();
          if (binaries === undefined) {
            throw new Error('MEDIA_BINARIES_NOT_FOUND');
          }
          return binaries;
        },
      },
      uiDialogHandler: {
        open: (input, context) => new Promise((resolve, reject) => {
          const window = mainWindow;
          if (!window || window.isDestroyed()) {
            reject(new Error('DIALOG_WINDOW_UNAVAILABLE'));
            return;
          }
          pluginUiDialogRequestSeq += 1;
          const requestId = `plugin-ui-dialog-${pluginUiDialogRequestSeq}`;
          const pluginInstanceId = context.pluginInstanceId ?? '';
          const sessionId = 'sessionId' in input ? input.sessionId : undefined;
          const onWindowClosed = () => {
            const pending = pendingPluginUiDialogs.get(requestId);
            if (pending !== undefined) {
              pendingPluginUiDialogs.delete(requestId);
              if (pending.sessionId !== undefined) {
                pendingPluginUiDialogsBySession.delete(pending.sessionId);
              }
              pending.reject(new Error('DIALOG_WINDOW_UNAVAILABLE'));
            }
          };
          pendingPluginUiDialogs.set(requestId, {
            resolve: (result) => {
              pendingPluginUiDialogs.delete(requestId);
              if (sessionId !== undefined) pendingPluginUiDialogsBySession.delete(sessionId);
              window.removeListener('closed', onWindowClosed);
              resolve(result);
            },
            reject: (error) => {
              pendingPluginUiDialogs.delete(requestId);
              if (sessionId !== undefined) pendingPluginUiDialogsBySession.delete(sessionId);
              window.removeListener('closed', onWindowClosed);
              reject(error);
            },
            cleanup: () => window.removeListener('closed', onWindowClosed),
            pluginInstanceId,
            ...(sessionId === undefined ? {} : { sessionId }),
          });
          if (sessionId !== undefined) pendingPluginUiDialogsBySession.set(sessionId, requestId);
          window.once('closed', onWindowClosed);
          if ('tree' in input) {
            window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
              requestId,
              pluginId: context.pluginId ?? '',
              pluginInstanceId,
              libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
              sessionId: input.sessionId,
              title: input.title,
              ...(input.submitLabel === undefined ? {} : { submitLabel: input.submitLabel }),
              ...(input.width === undefined ? {} : { width: input.width }),
              tree: input.tree,
            });
            ensureRendererKeyboardFocus(window, {
              reattachHwnd: true,
              reason: "plugin-ui-dialog.widget",
            });
            return;
          }
          window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
            requestId,
            pluginId: context.pluginId ?? '',
            pluginInstanceId,
            dialogId: input.dialogId,
            libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
            payload: input.payload ?? null,
          });
          ensureRendererKeyboardFocus(window, {
            reattachHwnd: true,
            reason: "plugin-ui-dialog.iframe",
          });
        }),
        patch: (input) => {
          const requestId = pendingPluginUiDialogsBySession.get(input.sessionId);
          if (requestId === undefined) {
            throw new Error('DIALOG_SESSION_NOT_FOUND');
          }
          const window = mainWindow;
          if (!window || window.isDestroyed()) {
            throw new Error('DIALOG_WINDOW_UNAVAILABLE');
          }
          window.webContents.send(PLUGIN_UI_DIALOG_PATCH_CHANNEL, {
            requestId,
            tree: input.tree,
          });
        },
      },
      uiNotifyHandler: {
        notify: (input) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The WorldlineBox window is not available to show a notification.');
          }
          // WorldlineBox review: ui.notify is strictly non-blocking (toast only);
          // the dialog mode was removed from the registry input schema.
          mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
            severity: input.severity,
            mode: 'toast',
            message: input.message.trim().slice(0, 500),
            ...(typeof input.title === 'string' && input.title.trim().length > 0
              ? { title: input.title.trim().slice(0, 120) }
              : {}),
          });
        },
      },
      uiRevealAssetHandler: {
        reveal: async ({ libraryId, assetId, openViewer }) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The WorldlineBox window is not available.');
          }
          if (!workerClient) {
            throw new Error('Library Worker is unavailable.');
          }
          const result = await workerClient.request({
            type: 'asset.list',
            libraryId,
            recursive: true,
            assetIds: [assetId],
          });
          if (!result.ok || result.type !== 'asset.list') {
            throw new Error('ASSET_NOT_FOUND');
          }
          const asset = result.assets.find((candidate) => candidate.assetId === assetId);
          if (asset === undefined) {
            throw new Error('ASSET_NOT_FOUND');
          }
          mainWindow.webContents.send(SHELL_REVEAL_ASSET_CHANNEL, {
            libraryId,
            asset,
            openViewer,
          });
        },
      },
      uiOpenViewHandler: {
        open: ({ pluginId, pluginInstanceId, viewId }) => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            throw new Error('The WorldlineBox window is not available.');
          }
          const views = pluginActivationCoordinator?.listContributions({
            target: 'sidebar.entries',
          }) ?? [];
          const matched = views.find((candidate) => {
            if (pluginInstanceId !== undefined && candidate.pluginInstanceId !== pluginInstanceId) {
              return false;
            }
            if (pluginId !== undefined && candidate.pluginId !== pluginId) {
              return false;
            }
            return candidate.id === viewId || candidate.id.endsWith(`.${viewId}`);
          });
          if (matched === undefined) {
            throw new Error('PLUGIN_VIEW_NOT_FOUND');
          }
          mainWindow.webContents.send(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, {
            contributionId: matched.id,
          });
        },
      },
      uiPickFilesHandler: {
        pickFiles: async (input) => {
          const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = [
            input.directory ? 'openDirectory' : 'openFile',
          ];
          if (input.multiSelections) properties.push('multiSelections');
          const openOptions: Electron.OpenDialogOptions = {
            properties,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.filters === undefined ? {} : { filters: input.filters }),
          };
          const picked = mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showOpenDialog(mainWindow, openOptions)
            : await dialog.showOpenDialog(openOptions);
          return {
            cancelled: picked.canceled,
            filePaths: picked.filePaths,
          };
        },
      },
      clipboardReadAssetsHandler: {
        readAssets: async ({ libraryId }) => {
          if (!workerClient) {
            return { libraryId, assets: [] };
          }
          const snapshot = readFileClipboard(createFileClipboardDeps());
          const effectiveSnapshot = snapshot.unavailable
            ? (getLastWin32WrittenSnapshotIfUnchanged() ?? snapshot)
            : snapshot;
          const remembered = assetClipboard.read(effectiveSnapshot);
          let assetIds: string[] = [];
          if (remembered !== null && remembered.libraryId === libraryId && remembered.assetIds.length > 0) {
            assetIds = [...remembered.assetIds];
          } else if (effectiveSnapshot.paths.length > 0) {
            const resolved = await workerClient.request({
              type: 'media.resolve-asset-paths',
              libraryId,
              sourcePaths: effectiveSnapshot.paths,
            });
            if (resolved.ok && resolved.type === 'media.asset-ids-resolved') {
              assetIds = [...resolved.assetIds];
            }
          }
          if (assetIds.length === 0) {
            return {
              libraryId,
              assets: [],
              ...(effectiveSnapshot.paths.length > 0
                ? { externalFilePaths: effectiveSnapshot.paths.slice(0, 10_000) }
                : {}),
            };
          }
          const uniqueIds = [...new Set(assetIds)].slice(0, 10_000);
          const assets: AssetSummary[] = [];
          for (let offset = 0; offset < uniqueIds.length; offset += 200) {
            const chunk = uniqueIds.slice(offset, offset + 200);
            const listResult = await workerClient.request({
              type: 'asset.list',
              libraryId,
              recursive: true,
              assetIds: chunk,
            });
            if (listResult.ok && listResult.type === 'asset.list') {
              assets.push(...listResult.assets);
            }
          }
          return { libraryId, assets };
        },
      },
      desktopStateHandler: {
        getState: () => desktopUserStateStore.get(),
      },
      filePlanApprovalHandler: createDesktopAutomationFilePlanApprovalHandler({
        workerClient: automationWorkerAdapter,
        audit: { info: (scope, message, context) => logger?.info(scope, message, context) },
        confirm: confirmDesktopAutomationFilePlan,
        requestApproval: async (approvalInput) => {
          const pluginCtx = pluginAutomationContexts.get(approvalInput.executionId);
          if (
            pluginCtx?.pluginInstanceId !== undefined
            && approvalInput.libraryId !== null
            && pluginActivationCoordinator !== undefined
          ) {
            if (
              approvalInput.commandId === 'asset.content.replace'
              && approvalInput.commandInput !== null
              && typeof approvalInput.commandInput === 'object'
              && 'assetId' in approvalInput.commandInput
              && typeof approvalInput.commandInput.assetId === 'string'
              && workerClient !== undefined
            ) {
              const pathRes = await workerClient.request({
                type: 'media.get-asset-path',
                libraryId: approvalInput.libraryId,
                assetId: approvalInput.commandInput.assetId,
              });
              if (
                pathRes.ok
                && pathRes.type === 'media.asset-path'
                && pluginActivationCoordinator.isOwnedFormatViewerExtension(
                  pluginCtx.pluginInstanceId,
                  path.extname(pathRes.absolutePath),
                )
              ) {
                return true;
              }
            }
            if (
              approvalInput.commandId === 'file.import'
              && approvalInput.commandInput !== null
              && typeof approvalInput.commandInput === 'object'
              && 'sourcePaths' in approvalInput.commandInput
              && Array.isArray(approvalInput.commandInput.sourcePaths)
              && approvalInput.commandInput.sourcePaths.length > 0
              && approvalInput.commandInput.sourcePaths.every((candidate) =>
                typeof candidate === 'string'
                && pluginActivationCoordinator?.isOwnedFormatViewerExtension(
                  pluginCtx.pluginInstanceId!,
                  path.extname(candidate),
                ))
            ) {
              return true;
            }
          }
          return confirmDesktopAutomationFilePlan(approvalInput.summary, {
            source: approvalInput.source,
            executionId: approvalInput.executionId,
            ...(approvalInput.clientName === undefined ? {} : { clientName: approvalInput.clientName }),
            ...(approvalInput.libraryDisplayName === undefined ? {} : { libraryDisplayName: approvalInput.libraryDisplayName }),
          });
        },
        runWillHooks: async ({ commandId, libraryId, commandInput, planSummary }) => {
          if (pluginActivationCoordinator === undefined) {
            return { warnings: [] };
          }
          const result = await pluginActivationCoordinator.runWillHooksForCommand({
            commandId,
            libraryId,
            commandInput,
            planSummary,
          });
          return { warnings: result.warnings };
        },
      }),
      permissionBroker: mcpPermissionBroker,
      // Plugin executions are library-scoped Host calls, not Automation
      // Executions owned by the journal. They still use the Gateway for
      // domain access, but must not enter the journal's active-context CAS;
      // doing so rejects every plugin command because no journal record exists
      // for the plugin instance execution id.
      contextBarrier: {
        beginCommand: (executionId, contextRevision) => {
          if (pluginAutomationContexts.has(executionId)) {
            return { release: () => undefined };
          }
          return automationExecutionJournal!.beginCommand(executionId, contextRevision);
        },
      },
      libraryContextHandler: {
        execute: executeMcpLibraryContextCommand,
      },
      // WorldlineBox-ihpx: automation imports (MCP/scripts) are no different from
      // human imports — the same automatic AI analysis side effect fires here,
      // converging on the exact function the desktop import IPC uses.
      onImportCompleted: ({ libraryId, importedAssetIds }) => {
        if (importedAssetIds.length === 0) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
            severity: 'info',
            mode: 'toast',
            message: `已导入 ${importedAssetIds.length} 项资源`,
          });
        }
        void enqueueAutoAnalyzeAfterImport(libraryId, importedAssetIds);
      },
      historyEntryHandler: {
        onCommitted: ({ executionId, historyEntryId }) => {
          // The Worker owns the executable history.  Main keeps only the
          // path-free receipt so the script compatibility route can undo all
          // mutations made by one execution without maintaining a second
          // inverse-operation journal.
          automationExecutionJournal?.appendHistoryEntry(executionId, historyEntryId);
        },
      },
      mcpInputNormalizer: normalizeMcpCommandInput,
      libraryBindingHandler: {
        onLibraryCreated: async ({ source, library }) => {
          rememberOpenedLibrary(library.libraryPath, library.displayName, library.libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId: library.libraryId,
            libraryDirectory: library.libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: library.libraryId,
              displayName: library.displayName,
              displayPath: library.libraryPath,
            },
          });
        },
        onLibraryClosed: async ({ source, libraryId }) => {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          for (const [executionId, context] of pluginAutomationContexts) {
            if (context.libraryId === libraryId) pluginAutomationContexts.delete(executionId);
          }
          clearActiveRecentLibrary(recentLibraryPath(), libraryId, (error) => {
            logger?.error('recent-library.clear', error);
          });
          publishLifecycle({
            type: 'library.closed',
            libraryId,
            ...(source === 'mcp' ? { source } : {}),
          });
        },
        onLibraryRenamed: async ({ source, library }) => {
          rememberOpenedLibrary(library.libraryPath, library.displayName, library.libraryId);
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: library.libraryId,
              displayName: library.displayName,
              displayPath: library.libraryPath,
            },
          });
        },
        onLibraryDeleted: async ({ source, libraryId, displayName, libraryPath }) => {
          pluginActivationCoordinator?.onLibraryClosed(libraryId);
          for (const [executionId, context] of pluginAutomationContexts) {
            if (context.libraryId === libraryId) pluginAutomationContexts.delete(executionId);
          }
          removeRecentLibrary(recentLibraryPath(), libraryPath, (error) => {
            logger?.error('recent-library.remove', error);
          });
          refreshApplicationMenuRecentLibraries();
          publishLifecycle({
            type: 'library.closed',
            libraryId,
            ...(source === 'mcp' ? { source } : {}),
          });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: 'info',
              mode: 'toast',
              message: `已删除资源库“${displayName}”`,
            });
          }
        },
        onLibraryImported: async ({ source, libraryId, displayName, libraryPath }) => {
          rememberOpenedLibrary(libraryPath, displayName, libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId,
            libraryDirectory: libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId,
              displayName,
              displayPath: libraryPath,
            },
          });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: 'info',
              mode: 'toast',
              message: `资源库“${displayName}”已导入`,
            });
          }
        },
        transitionLibraryContext: async ({ executionId, source, libraryId, displayName, expectedRevision, authorizationSource }) => {
          const libraries = await activeWorkerClient.request({ type: 'library.list' });
          if (!libraries.ok || libraries.type !== 'library.list') {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
          }
          const boundLibrary = libraries.libraries.find((library) => library.libraryId === libraryId);
          if (!boundLibrary) {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_OPEN_FAILED');
          }
          const bound = automationExecutionJournal?.authorizeLibrary(executionId, libraryId);
          const transitioned = automationExecutionJournal?.transitionLibraryContext({
            executionId,
            libraryId,
            ...(displayName === undefined ? {} : { displayName }),
            expectedRevision,
            authorizationSource,
          });
          if (transitioned === undefined || transitioned.libraryId !== libraryId) {
            throw new Error('The automation execution could not bind the created library.');
          }
          if (bound === undefined) {
            throw new AutomationLibraryContextError('AUTOMATION_LIBRARY_CONTEXT_CONFLICT');
          }
          rememberOpenedLibrary(boundLibrary.libraryPath, boundLibrary.displayName, boundLibrary.libraryId);
          await notifyLibraryOpenedSideEffects({
            libraryId: boundLibrary.libraryId,
            libraryDirectory: boundLibrary.libraryPath,
          });
          publishLifecycle({
            type: 'library.opened',
            ...(source === 'mcp' ? { source } : {}),
            library: {
              libraryId: boundLibrary.libraryId,
              displayName: boundLibrary.displayName,
              displayPath: boundLibrary.libraryPath,
            },
          });
        },
      },
      undoGroupHandler: {
        create: ({ executionId, libraryId }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.createUndoGroup({ executionId, libraryId });
          return { undoGroupId: group.undoGroupId };
        },
        append: ({ undoGroupId, item }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.appendUndoGroupItems(undoGroupId, [item]);
          if (!group) {
            throw new Error(`Undo group ${undoGroupId} was not found while appending recovery items.`);
          }
        },
        complete: ({ undoGroupId, status, failureReason }) => {
          if (!automationExecutionJournal) {
            throw new Error('The automation execution journal is unavailable.');
          }
          const group = automationExecutionJournal.completeUndoGroup(undoGroupId, { status, failureReason });
          if (!group) {
            throw new Error(`Undo group ${undoGroupId} was not found while completing the group.`);
          }
        },
      },
      executionStatusHandler: {
        getStatus: (executionId) => {
          const record = automationExecutionJournal?.get(executionId);
          if (!record) return undefined;
          return {
            projection: projectAutomationExecutionStatus(record),
            source: record.source,
          };
        },
      },
    },
  );
  scriptRuntimeSupervisor = new ScriptRuntimeSupervisor({
    modulePath: path.join(__dirname, 'script_runtime_utility.js'),
    fork: (modulePath) => forkNetworkUtility(modulePath, {
      serviceName: 'WorldlineBox Script Runtime',
      stdio: 'pipe',
    }),
    logger,
  });
  const executePluginHostCommand: PluginRuntimeHostCommandHandler = async (commandId, input, context) => {
    const gateway = automationCommandGateway;
    if (gateway === undefined) throw new Error('Automation Gateway is unavailable.');
    const cause = validatePluginCauseChain(context.causeChain);
    if (!cause.ok) {
      throw new Error(cause.message);
    }
    const resolvedTarget = resolvePluginHostCommandLibraryId({
      commandId,
      libraryId: context.libraryId,
      ...(context.targetLibraryId === undefined ? {} : { targetLibraryId: context.targetLibraryId }),
    });
    if (!resolvedTarget.ok) {
      throw new Error(resolvedTarget.message);
    }
    const activeInstance = pluginActivationCoordinator?.findActiveInstance(context.instanceId);
    if (activeInstance === undefined) {
      throw new Error('The plugin instance is no longer active.');
    }
    let boundLibraryId = resolvedTarget.libraryId;
    if (boundLibraryId !== null) {
      if (activeInstance.instanceScope === 'library'
        && activeInstance.activationLibraryId !== boundLibraryId) {
        throw new Error('A library-scoped plugin cannot target another library.');
      }
      const libraries = await workerClient?.request({ type: 'library.list' });
      const libraryIsOpen = libraries?.ok === true
        && libraries.type === 'library.list'
        && libraries.libraries.some((library) => library.libraryId === boundLibraryId);
      if (!libraryIsOpen) {
        if (pluginHostCommandRequiresBoundLibrary(commandId)) {
          throw new Error('The plugin command target library is not open.');
        }
        boundLibraryId = null;
      }
    }
    const executionId = context.targetLibraryId === undefined || boundLibraryId === null
      ? context.instanceId
      : `${context.instanceId}:${boundLibraryId}`;
    pluginAutomationContexts.set(executionId, {
      executionId,
      source: 'plugin',
      libraryId: boundLibraryId,
      grantedCapabilities: automationCapabilitiesFromPluginPermissions(context.permissions),
      pluginId: context.pluginId,
      pluginInstanceId: context.instanceId,
    });
    const commandInput = commandId === 'asset.search'
      ? normalizeAutomationAssetSearchInput(input)
      : input;
    if (commandInput === undefined) {
      throw new Error('Invalid search query.');
    }
    const result = await gateway.execute({
      apiVersion: AUTOMATION_API_VERSION,
      commandId,
      executionId,
      input: commandInput,
    });
    if (!result.ok) {
      // WorldlineBox-8b5b.2: plugin host commands are never critical; a challenge
      // outcome is mapped defensively to a gateway failure.
      const failure = 'challenge' in result && result.challenge !== undefined
        ? { code: 'AUTOMATION_CHALLENGE_REQUIRED', message: 'Dangerous operation requires agent confirmation.' }
        : (result as { error: { code: string; message: string } }).error;
      logger?.error('plugin.host-command.gateway-failed', new Error(failure.message ?? failure.code), {
        instanceId: context.instanceId,
        pluginId: context.pluginId,
        commandId,
        errorCode: failure.code,
      });
      throw new PluginHostCommandError(failure.code, failure.message ?? failure.code);
    }
    return result.result;
  };
  const pluginCrashAttributionSessionId = randomUUID();
  const pluginCrashAttributionStore = new PluginCrashAttributionStore(app.getPath('userData'));
  const resolvePluginDisplayNameForCrash = async (crash: {
    pluginId: string;
    packageHash: string;
    libraryDirectory: string;
  }): Promise<string> => {
    if (pluginPackageManager === undefined) return crash.pluginId;
    try {
      const [userPkgs, libPkgs] = await Promise.all([
        pluginPackageManager.listInstalled({ scope: 'user', integrity: 'metadata' }),
        crash.libraryDirectory && crash.libraryDirectory !== '__worldlinebox_global_runtime__'
          ? pluginPackageManager.listInstalled({
            scope: 'library',
            libraryDirectory: crash.libraryDirectory,
            integrity: 'metadata',
          })
          : Promise.resolve([]),
      ]);
      const match = [...userPkgs, ...libPkgs].find((entry) => entry.status === 'valid'
        && entry.package.lock.pluginId === crash.pluginId
        && entry.package.lock.packageHash === crash.packageHash);
      return match?.status === 'valid' ? match.package.manifest.name : crash.pluginId;
    } catch {
      return crash.pluginId;
    }
  };
  const recordPluginRuntimeCrash = (crash: {
    instanceId: string;
    libraryId: string;
    libraryDirectory: string;
    pluginId: string;
    packageHash: string;
    failureCode: string;
  }): void => {
    pluginInputCaptureBroker?.releaseForInstance(crash.instanceId, 'plugin-crashed');
    void resolvePluginDisplayNameForCrash(crash)
      .then((pluginName) => pluginCrashAttributionStore.record({
        pluginId: crash.pluginId,
        pluginName,
        libraryId: crash.libraryId,
        packageHash: crash.packageHash,
        failureCode: crash.failureCode,
        sessionId: pluginCrashAttributionSessionId,
      }))
      .catch((error) => {
        logger?.error('plugin.runtime.crash-attribution', error, crash);
      });
    void pluginPackageManager?.recordRuntimeCrash({
      libraryId: crash.libraryId,
      libraryDirectory: crash.libraryDirectory,
      pluginId: crash.pluginId,
      packageHash: crash.packageHash,
      failureCode: crash.failureCode,
    }).catch((error) => {
      logger?.error('plugin.runtime.crash-record', error, crash);
    });
  };
  const pluginStorageStore = new PluginStorageStore(app.getPath('userData'));
  const pluginSettingsStore = new PluginSettingsStore(app.getPath('userData'));
  const pluginMcpExposureStore = new PluginMcpExposureStore(app.getPath('userData'));
  await pluginMcpExposureStore.load();
  const executePluginStorage: PluginRuntimeStorageHandler = async (input) => {
    if (
      input.operation === 'asset-data-get'
      || input.operation === 'asset-data-set'
      || input.operation === 'asset-data-delete'
      || input.operation === 'asset-data-list'
    ) {
      const needsWrite = input.operation === 'asset-data-set' || input.operation === 'asset-data-delete';
      const requiredPermission = needsWrite ? 'storage.write' : 'storage.read';
      if (!input.context.permissions.includes(requiredPermission)) {
        throw new PluginStorageStoreError(
          'PLUGIN_STORAGE_PERMISSION',
          `This plugin did not declare the ${requiredPermission} permission.`,
        );
      }
      if (input.context.libraryId === '__worldlinebox_global_runtime__') {
        throw new PluginStorageStoreError(
          'PLUGIN_STORAGE_INVALID',
          'Per-asset plugin data is scoped to a library instance.',
        );
      }
      if (input.assetId === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This asset data operation requires an assetId.');
      }
      const client = workerClient;
      if (client === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Library worker is unavailable.');
      }
      if (input.operation === 'asset-data-list') {
        const res = await client.request({
          type: 'plugin.asset-data.list',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.keys') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to list plugin asset data keys.');
        }
        return { keys: res.keys };
      }
      if (input.key === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This asset data operation requires a key.');
      }
      if (input.operation === 'asset-data-get') {
        const res = await client.request({
          type: 'plugin.asset-data.get',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
          key: input.key,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.value') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to read plugin asset data.');
        }
        return { value: res.value };
      }
      if (input.operation === 'asset-data-delete') {
        const res = await client.request({
          type: 'plugin.asset-data.delete',
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
          key: input.key,
        });
        if (!res.ok || res.type !== 'plugin.asset-data.deleted') {
          throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to delete plugin asset data.');
        }
        return { deleted: res.deleted };
      }
      const res = await client.request({
        type: 'plugin.asset-data.set',
        libraryId: input.context.libraryId,
        assetId: input.assetId,
        pluginId: input.context.pluginId,
        key: input.key,
        value: input.value,
      });
      if (!res.ok || res.type !== 'plugin.asset-data.written') {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Failed to save plugin asset data.');
      }
      return { ok: true };
    }
    try {
      return await pluginStorageStore.execute({
        operation: input.operation,
        scope: input.scope ?? 'library',
        pluginId: input.context.pluginId,
        libraryId: input.context.libraryId,
        libraryDirectory: input.context.libraryDirectory,
        permissions: input.context.permissions,
        ...(input.key === undefined ? {} : { key: input.key }),
        ...(input.documentId === undefined ? {} : { documentId: input.documentId }),
        ...(input.value === undefined ? {} : { value: input.value }),
      });
    } catch (error) {
      if (error instanceof PluginStorageStoreError) throw error;
      throw error;
    }
  };
  const resolvePluginJobTargetLibrary = async (input: {
    instanceId: string;
    requestedTargetLibraryId?: string;
    ambientLibraryId: string;
  }): Promise<{ record: NonNullable<ReturnType<PluginActivationCoordinator['findActiveInstance']>>; libraryId: string }> => {
    const coordinator = pluginActivationCoordinator;
    const client = workerClient;
    if (coordinator === undefined || client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const record = coordinator.findActiveInstance(input.instanceId);
    if (record === undefined) {
      throw Object.assign(new Error('The plugin instance is no longer active.'), { code: 'INSTANCE_GONE' });
    }
    if (record.instanceScope === 'global' && input.requestedTargetLibraryId === undefined) {
      throw Object.assign(
        new Error('Global plugin jobs require an explicit open target library.'),
        { code: 'JOB_TARGET_REQUIRED' },
      );
    }
    const candidate = input.requestedTargetLibraryId ?? input.ambientLibraryId;
    const parsedTarget = pluginTargetLibraryIdSchema.safeParse(candidate);
    if (!parsedTarget.success) {
      throw Object.assign(new Error('The plugin job target library is invalid.'), { code: 'JOB_TARGET_INVALID' });
    }
    if (record.instanceScope === 'library' && record.activationLibraryId !== parsedTarget.data) {
      throw Object.assign(
        new Error('A library-scoped plugin cannot target another library.'),
        { code: 'JOB_TARGET_SCOPE_VIOLATION' },
      );
    }
    const libraries = await client.request({ type: 'library.list' });
    if (!libraries.ok || libraries.type !== 'library.list'
      || !libraries.libraries.some((library) => library.libraryId === parsedTarget.data)) {
      throw Object.assign(new Error('The plugin job target library is not open.'), { code: 'JOB_TARGET_NOT_OPEN' });
    }
    return { record, libraryId: parsedTarget.data };
  };
  const handlePluginJobEnqueue: PluginRuntimeJobEnqueueHandler = async (input) => {
    const client = workerClient;
    if (client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const coordinator = pluginActivationCoordinator;
    if (coordinator === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const validated = coordinator.validateJobEnqueue({
      instanceId: input.instanceId,
      handlerId: input.handlerId,
      ...(input.recoveryStrategy === undefined ? {} : { recoveryStrategy: input.recoveryStrategy }),
    });
    if (!validated.ok) {
      throw Object.assign(new Error(validated.message), { code: validated.code });
    }
    const result = await client.request({
      type: 'plugin.jobs.enqueue',
      libraryId,
      ownerPluginId: input.context.pluginId,
      ownerPackageHash: input.context.packageHash,
      ownerPluginInstanceId: input.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: libraryId,
      pluginHandlerId: input.handlerId,
      payload: input.payload,
      recoveryStrategy: validated.recoveryStrategy,
    });
    if (!result.ok || result.type !== 'plugin.jobs.enqueued') {
      throw Object.assign(
        new Error(result.ok ? 'Plugin job enqueue returned an unexpected result.' : result.error.reason),
        { code: result.ok ? 'JOB_ENQUEUE_FAILED' : result.error.code },
      );
    }
    pluginJobScheduler?.tick(libraryId);
    return { jobId: result.job.jobId };
  };
  const handlePluginJobProgress: PluginRuntimeJobProgressHandler = async (input) => {
    const client = workerClient;
    if (client === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId: targetLibraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const result = await client.request({
      type: 'plugin.jobs.report-progress',
      libraryId: targetLibraryId,
      jobId: input.jobId,
      ownerPluginId: input.context.pluginId,
      ownerPackageHash: input.context.packageHash,
      ownerPluginInstanceId: input.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: targetLibraryId,
      ...input.progress,
    });
    if (!result.ok || result.type !== 'plugin.jobs.completed') {
      throw Object.assign(
        new Error(result.ok ? 'Plugin job progress returned an unexpected result.' : result.error.reason),
        { code: result.ok ? 'JOB_PROGRESS_FAILED' : result.error.code },
      );
    }
  };
  const handlePluginJobControl: PluginRuntimeJobControlHandler = async (input) => {
    const client = workerClient;
    const coordinator = pluginActivationCoordinator;
    if (client === undefined || coordinator === undefined) {
      throw Object.assign(new Error('Plugin jobs are unavailable in this session.'), { code: 'JOBS_UNAVAILABLE' });
    }
    const { record, libraryId } = await resolvePluginJobTargetLibrary({
      instanceId: input.instanceId,
      requestedTargetLibraryId: input.targetLibraryId,
      ambientLibraryId: input.context.libraryId,
    });
    const listed = await client.request({ type: 'plugin.jobs.list', libraryId });
    if (!listed.ok || listed.type !== 'plugin.jobs.listed') {
      throw Object.assign(new Error('The plugin job list could not be read.'), { code: 'JOB_LIST_FAILED' });
    }
    const job = listed.jobs.find((candidate) => candidate.jobId === input.jobId);
    const owner = {
      pluginId: record.pluginId,
      packageHash: record.packageHash,
      pluginInstanceId: record.instanceId,
      scope: record.instanceScope,
      libraryId,
    } as const;
    const ownsJob = job !== undefined && (input.action === 'retry'
      ? pluginJobOwnerCanRetry(job, owner)
      : pluginJobOwnerMatches(job, owner));
    if (!ownsJob) {
      throw Object.assign(new Error('The plugin does not own this job.'), { code: 'JOB_OWNERSHIP_MISMATCH' });
    }
    const capabilities = {
      handlerId: job.pluginHandlerId,
      resumable: job.recoveryStrategy === 'checkpoint',
      ...(job.checkpoint?.version === undefined ? { checkpointVersion: 'v1' } : { checkpointVersion: job.checkpoint.version }),
    } as const;
    const requestOwner = {
      ownerPluginId: record.pluginId,
      ownerPackageHash: record.packageHash,
      ownerPluginInstanceId: record.instanceId,
      ownerScope: record.instanceScope,
      ownerLibraryId: libraryId,
    } as const;
    let result: Awaited<ReturnType<typeof client.request>>;
    switch (input.action) {
      case 'cancel':
        result = await client.request({ type: 'plugin.jobs.cancel', libraryId, jobId: input.jobId, ...requestOwner, reason: input.reason });
        break;
      case 'pause':
        if (input.checkpoint === undefined) {
          throw Object.assign(new Error('Pausing a plugin job requires a checkpoint.'), { code: 'CHECKPOINT_REQUIRED' });
        }
        result = await client.request({
          type: 'plugin.jobs.pause', libraryId, jobId: input.jobId, ...requestOwner,
          capabilities,
          checkpoint: input.checkpoint,
        });
        break;
      case 'resume':
        result = await client.request({ type: 'plugin.jobs.resume', libraryId, jobId: input.jobId, ...requestOwner, capabilities });
        break;
      case 'retry':
        result = await client.request({ type: 'plugin.jobs.retry', libraryId, jobId: input.jobId, ...requestOwner, retryInput: input.retryInput });
        break;
    }
    if (!result.ok || !('job' in result)) {
      throw Object.assign(new Error(result.ok ? 'Plugin job control returned an unexpected result.' : result.error.reason), {
        code: result.ok ? 'JOB_CONTROL_FAILED' : result.error.code,
      });
    }
    if ((input.action === 'cancel' || input.action === 'pause') && result.job !== null) {
      if (record.mode === 'restricted') pluginRuntimeSupervisor?.signalJob(record.instanceId, input.jobId, input.action, input.reason);
      else pluginTrustedRuntimeSupervisor?.signalJob(record.instanceId, input.jobId, input.action, input.reason);
    }
    if (input.action === 'resume' || input.action === 'retry') pluginJobScheduler?.tick(libraryId);
    return { job: result.job };
  };
  const onPluginInstanceActivated = (input: { libraryId: string }): void => {
    pluginJobScheduler?.tick(input.libraryId);
  };
  const handlePluginInputCaptureStart: PluginRuntimeInputCaptureStartHandler = (input) => {
    if (pluginInputCaptureBroker === undefined) {
      return {
        ok: false,
        code: 'CAPTURE_UNAVAILABLE',
        message: 'Input capture is unavailable in this session.',
      };
    }
    return pluginInputCaptureBroker.start({
      ...input.options,
      instanceId: input.instanceId,
      pluginId: input.pluginId,
      libraryId: input.libraryId,
      permissions: input.permissions,
    });
  };
  pluginInputCaptureBroker = new PluginInputCaptureBroker({
    onStart: () => {
      publishPluginInputCaptureSessionsToRenderer();
    },
    onEvent: (session, event) => {
      pluginRuntimeSupervisor?.deliverInputCaptureEvent(session.instanceId, session.sessionId, event);
      pluginTrustedRuntimeSupervisor?.deliverInputCaptureEvent(session.instanceId, session.sessionId, event);
    },
    onEnd: (session, reason) => {
      pluginRuntimeSupervisor?.endInputCapture(session.instanceId, session.sessionId, reason);
      pluginTrustedRuntimeSupervisor?.endInputCapture(session.instanceId, session.sessionId, reason);
      publishPluginInputCaptureSessionsToRenderer();
    },
  });
  pluginRuntimeSupervisor = new PluginRuntimeSupervisor({
    modulePath: path.join(__dirname, 'plugin_standard_host.js'),
    fork: (modulePath) => forkNetworkUtility(modulePath, {
      serviceName: 'WorldlineBox Plugin Standard Host',
      stdio: 'pipe',
    }),
    executeHostCommand: executePluginHostCommand,
    executeStorage: executePluginStorage,
    handleJobEnqueue: handlePluginJobEnqueue,
    handleJobProgress: handlePluginJobProgress,
    handleJobControl: handlePluginJobControl,
    handleInputCaptureStart: handlePluginInputCaptureStart,
    handleInputCaptureRelease: (instanceId, sessionId) => {
      pluginInputCaptureBroker?.release(sessionId);
    },
    onInstanceDeactivated: (instanceId) => {
      pluginInputCaptureBroker?.releaseForInstance(instanceId, 'plugin-deactivated');
    },
    onInstanceCrashed: ({ instanceId, failureCode }) => {
      pluginActivationCoordinator?.onInstanceCrashed({ instanceId, failureCode });
    },
    onCrash: recordPluginRuntimeCrash,
    onInstanceActivated: onPluginInstanceActivated,
    logger,
  });
  pluginTrustedRuntimeSupervisor = new PluginTrustedRuntimeSupervisor({
    modulePath: path.join(__dirname, 'plugin_trusted_host.js'),
    fork: (modulePath) => forkNetworkUtility(modulePath, {
      serviceName: 'WorldlineBox Plugin Trusted Host',
      stdio: 'pipe',
    }),
    executeHostCommand: executePluginHostCommand,
    executeStorage: executePluginStorage,
    handleJobEnqueue: handlePluginJobEnqueue,
    handleJobProgress: handlePluginJobProgress,
    handleJobControl: handlePluginJobControl,
    handleInputCaptureStart: handlePluginInputCaptureStart,
    handleInputCaptureRelease: (instanceId, sessionId) => {
      pluginInputCaptureBroker?.release(sessionId);
    },
    onInstanceDeactivated: (instanceId) => {
      pluginInputCaptureBroker?.releaseForInstance(instanceId, 'plugin-deactivated');
    },
    onInstanceCrashed: ({ instanceId, failureCode }) => {
      pluginActivationCoordinator?.onInstanceCrashed({ instanceId, failureCode });
    },
    onInstanceActivated: onPluginInstanceActivated,
    onCrash: recordPluginRuntimeCrash,
    logger,
  });
  const pluginCompatibility = currentPluginCompatibilityPlatform();
  const nodeAbi = Number(process.versions.modules);
  if (pluginCompatibility === undefined || !Number.isSafeInteger(nodeAbi) || nodeAbi <= 0) {
    logger.error('plugin.platform', new Error('This platform cannot run the plugin package manager.'), {
      platform: process.platform,
      arch: process.arch,
      nodeAbi: process.versions.modules,
    });
  } else {
    pluginPackageManager = new PluginPackageManager({
      userDataDirectory: app.getPath('userData'),
      deviceId: await loadOrCreatePluginDeviceId(app.getPath('userData')),
      worldlineboxVersion: app.getVersion(),
      pluginApiVersion: PLUGIN_API_VERSION,
      ...pluginCompatibility,
      nodeAbi,
      logger,
      onDeviceStateRecovered: () => {
        pendingPluginDeviceStateRecoveryNotice = true;
      },
    });
    pluginActivationCoordinator = new PluginActivationCoordinator({
      packageManager: pluginPackageManager,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      globalRuntimeContext: {
        libraryId: '__worldlinebox_global_runtime__',
        libraryDirectory: app.getPath('userData'),
      },
      contributions: createContributionRegistry(),
      providers: createPluginProviderRegistry(),
      compatibility: {
        worldlineboxVersion: app.getVersion(),
        pluginApiVersion: PLUGIN_API_VERSION,
        ...pluginCompatibility,
        nodeAbi,
      },
      pausePluginJobs: async ({ libraryId, owners }) => {
        const client = workerClient;
        if (client === undefined) return;
        const result = await client.request({
          type: 'plugin.jobs.pause-owners',
          libraryId,
          owners,
          errorCode: 'PLUGIN_INSTANCE_INACTIVE',
          errorDetail: 'The plugin instance is no longer active.',
        });
        if (!result.ok) {
          throw new Error(result.error.reason);
        }
      },
      onInstanceActivated: ({ libraryId }) => {
        if (libraryId === "__worldlinebox_global_runtime__") return;
        pluginJobScheduler?.tick(libraryId);
      },
      onContributionsRegistered: ({ libraryId }) => {
        if (libraryId !== "__worldlinebox_global_runtime__") {
          void pluginProviderScheduler?.materializeLibrary(libraryId).catch((error) => {
            logger?.error('plugin.providers.materialize', error, { libraryId });
          });
        }
        embeddedMcpServer?.notifyToolsChanged();
        void syncPluginThumbnailExtensions().catch((error) => {
          logger?.error('plugin.thumbnail-extensions', error, { libraryId });
        });
      },
      onProvidersChanged: () => {
        void syncPluginThumbnailExtensions().catch((error) => {
          logger?.error('plugin.thumbnail-extensions', error);
        });
      },
      onActivationFailed: (failure) => {
        void pluginCrashAttributionStore.record({
          pluginId: failure.pluginId,
          pluginName: failure.pluginName,
          libraryId: failure.libraryId,
          packageHash: failure.packageHash,
          failureCode: failure.failureCode,
          reason: 'startup-failed',
          sessionId: pluginCrashAttributionSessionId,
        }).catch((error) => {
          logger?.error('plugin.activation.crash-attribution', error, failure);
        });
      },
      logger,
    });
    pluginMcpToolProvider = new PluginMcpToolProvider({
      activationCoordinator: pluginActivationCoordinator,
      exposureStore: pluginMcpExposureStore,
    });
    pluginJobScheduler = new PluginJobScheduler({
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === 'plugin.jobs.claimed') {
          return { ok: true, type: result.type, job: result.job };
        }
        if (result.type === 'plugin.jobs.completed') {
          return { ok: true, type: result.type, job: result.job };
        }
        return { ok: false };
      },
      resolveInstances: (libraryId) => {
        const coordinator = pluginActivationCoordinator;
        if (coordinator === undefined) return [];
        const bindings = coordinator.listActiveInstances(libraryId);
        const standard = pluginRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        const trusted = pluginTrustedRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        return bindings.map((binding) => {
          const source = binding.mode === 'restricted'
            ? standard.find((item) => item.instanceId === binding.instanceId)
            : trusted.find((item) => item.instanceId === binding.instanceId);
          return {
            ...binding,
            activated: source?.activated ?? false,
          };
        });
      },
      logger,
    });
    pluginProviderScheduler = new PluginProviderScheduler({
      coordinator: pluginActivationCoordinator,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === 'asset.list') {
          return { ok: true, type: result.type, assets: result.assets };
        }
        if (result.type === 'plugin.derived-fields.materialized') {
          return {
            ok: true,
            type: result.type,
            writtenCount: result.writtenCount,
            fieldKey: result.fieldKey,
          };
        }
        if (result.type === 'asset.search.result') {
          return {
            ok: true,
            type: result.type,
            items: result.items,
            total: result.total,
            offset: result.offset,
            snippets: result.snippets,
          };
        }
        return { ok: false };
      },
      logger,
    });
    workerClient.onPluginMediaProviderRequest(async (input) => {
      const scheduler = pluginProviderScheduler;
      if (scheduler === undefined) {
        return {
          status: 'native-fallback',
          assetId: input.assetId,
          kind: input.kind,
          errorCode: 'PLUGIN_PROVIDER_UNAVAILABLE',
        };
      }
      try {
        return await scheduler.resolveMediaProvider(input);
      } catch (error) {
        logger?.error('plugin.media-provider.request', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          kind: input.kind,
        });
        return {
          status: 'native-fallback',
          assetId: input.assetId,
          kind: input.kind,
          errorCode: 'PLUGIN_PROVIDER_FAILED',
        };
      }
    });
  }
  if (!automationExecutionJournal || !automationCommandGateway || !workerClient || !logger) {
    throw new Error('Embedded MCP server requires journal, gateway, worker, and logger.');
  }
  try {
    embeddedMcpServer = new EmbeddedMcpServer({
      userDataPath: app.getPath('userData'),
      journal: automationExecutionJournal,
      gateway: automationCommandGateway,
      workerClient,
      logger,
      getPluginTools: () => pluginMcpToolProvider,
      permissionPolicyStore: mcpPermissionPolicyStore,
      permissionBroker: mcpPermissionBroker,
      scriptRunner: () => (
        scriptRuntimeSupervisor !== undefined
        && mcpScriptApprovalBroker !== undefined
        && automationExecutionJournal !== undefined
        && automationCommandGateway !== undefined
        && workerClient !== undefined
          ? createMainMcpScriptRunner({
            workerClient,
            journal: automationExecutionJournal,
            gateway: automationCommandGateway,
            runtime: scriptRuntimeSupervisor,
            approvalBroker: mcpScriptApprovalBroker,
            getDesktopState: () => desktopUserStateStore.get(),
            logger,
          })
          : undefined
      ),
      // WorldlineBox-fmbr: MCP operations speak through the SAME human-facing toasts
      // as manual operations — the renderer composes them from the structured
      // result. No separate "MCP client completed X" notification system.
      onCommandCompleted: ({ commandId, result }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (commandId === 'mcp.script.run') return;
        broadcastToWorkspaceWindows(workspaceContext, COMMAND_COMPLETED_CHANNEL, { commandId, result });
      },
    });
    embeddedMcpServer.onSnapshot((snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const validatedSnapshot = mcpSettingsSnapshotSchema.parse(snapshot);
        mainWindow.webContents.send(MCP_SETTINGS_EVENT_CHANNEL, validatedSnapshot);
      }
    });
  } catch (error) {
    // WorldlineBox review: an unrecoverable MCP construction failure (e.g. the
    // credential pepper ACL cannot be restricted on Windows) must disable the
    // MCP service, never the whole app — the settings IPC answers
    // MCP_SETTINGS_UNAVAILABLE while embeddedMcpServer stays undefined.
    embeddedMcpInitializationFailure = error instanceof McpCredentialStoreError ? error : undefined;
    logger?.error('mcp.embedded-server.construction-failed', error);
  }
  ipcMain.handle(MCP_SETTINGS_REQUEST_CHANNEL, async (event, input: unknown) => {
    const server = embeddedMcpServer;
    const response = (value: unknown) => mcpSettingsResponseSchema.parse(value);
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('mcp.settings', 'Rejected MCP settings request.', { code: 'unauthorized_sender' });
      return response({ ok: false, code: 'unauthorized_sender', message: 'The MCP settings request sender is not authorized.' });
    }
    if (!server) {
      const failure = embeddedMcpInitializationFailure;
      logger?.info('mcp.settings', 'MCP service is unavailable after initialization failed.', {
        code: failure?.code ?? 'MCP_SETTINGS_UNAVAILABLE',
        ...(failure?.systemCode === undefined ? {} : { systemCode: failure.systemCode }),
      });
      return response({
        ok: false,
        code: failure?.code ?? 'MCP_SETTINGS_UNAVAILABLE',
        message: failure?.message ?? 'MCP settings are unavailable.',
        ...(failure === undefined ? {} : {
          details: {
            filePath: failure.filePath,
            ...(failure.systemCode === undefined ? {} : { systemCode: failure.systemCode }),
            ...(failure.recoveryCode === undefined ? {} : { recoveryCode: failure.recoveryCode }),
          },
        }),
      });
    }
    const parsed = mcpSettingsRequestSchema.safeParse(input);
    if (!parsed.success) {
      return response({ ok: false, code: 'MCP_INVALID_REQUEST', message: 'The MCP settings request is invalid.', snapshot: server.snapshot() });
    }
    const request: McpSettingsRequest = parsed.data;
    try {
      if (request.type === 'get') return response({ ok: true, snapshot: server.snapshot() });
      if (request.type === 'set-auto-start') return response({ ok: true, snapshot: await server.setAutoStart(request.enabled) });
      if (request.type === 'set-access-mode') {
        if (request.mode === 'full-access') {
          const credential = server.snapshot().credentials.find(
            (candidate) => candidate.credentialId === request.credentialId,
          );
          if (credential === undefined || credential.revokedAt !== null) {
            return response({
              ok: false,
              code: 'MCP_CLIENT_UNAUTHORIZED',
              message: 'The MCP client credential is unavailable.',
              snapshot: server.snapshot(),
            });
          }
          if (!(await confirmEnableAllMcpPermissions(credential.label))) {
            return response({
              ok: false,
              code: 'MCP_PERMISSION_CONFIRMATION_CANCELLED',
              message: 'The permission change was cancelled.',
              snapshot: server.snapshot(),
            });
          }
        }
        return response({ ok: true, snapshot: await server.setAccessMode(request.credentialId, request.mode) });
      }
      if (request.type === 'set-port') return response({ ok: true, snapshot: await server.setPort(request.port) });
      if (request.type === 'start') return response({ ok: true, snapshot: await server.start() });
      if (request.type === 'stop') return response({ ok: true, snapshot: await server.stop() });
      if (request.type === 'enable') return response({ ok: true, snapshot: await server.setEnabled(request.enabled) });
      if (request.type === 'revoke-credential') {
        return response({ ok: true, snapshot: await server.revokeCredential(request.credentialId) });
      }
      if (request.type === 'rename-credential') {
        return response({ ok: true, snapshot: server.renameCredential(request.credentialId, request.label) });
      }
      if (request.type === 'copy-agent-connection') {
        const copied = await server.copyAgentConnection(request.credentialId, request.format);
        clipboard.writeText(copied.connectionText);
        return response({
          ok: true,
          copied: true,
          credentialId: copied.credentialId,
          snapshot: copied.snapshot,
        });
      }
      const config = await server.createClientConfig(request.input.format, request.input.label);
      clipboard.writeText(config.connectionText);
      return response({ ok: true, copied: true, credentialId: config.credentialId, snapshot: config.snapshot });
    } catch (error) {
      const code = error instanceof EmbeddedMcpServerError ? error.code : 'MCP_SERVER_START_FAILED';
      logger?.error('mcp.settings', error, { code });
      return response({
        ok: false,
        code,
        message: error instanceof EmbeddedMcpServerError ? error.message : 'The MCP operation failed.',
        snapshot: server.snapshot(),
      });
    }
  });
  // Seed default bundled official plugins once into user scope before global plugin activation.
  if (
    pluginPackageManager !== undefined
    && (process.env.WORLDLINEBOX_E2E !== '1' || process.env.WORLDLINEBOX_E2E_SEED_BUNDLED_PLUGINS === '1')
  ) {
    await seedBundledPlugins({
      bundledDirectory: resolveBundledPluginsDirectory({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      }),
      stateFilePath: path.join(app.getPath('userData'), 'plugins', 'bundled-plugins-seeded.json'),
      manager: pluginPackageManager,
      logger,
    });
  }

  // Global user-scoped plugins have an application lifetime and must be set up
  // before recent-library restore, including when no library can be reopened.
  await pluginActivationCoordinator?.refreshGlobal();
  workerClient.onAssetsChanged(event => { void publishAssetChange(event).catch(error => logger?.error('companions.assets.source-validation', error)); });
  workerClient.onAssetsImported(publishAssetsImported);
  workerClient.onLibraryChanged(event => { void publishLibraryChanged(event).catch(error => logger?.error('companions.library.source-validation', error)); });
  workerClient.onProgress(publishProgress);
  workerClient.onAiProgress(publishAiProgress);
  workerClient.onAiAnalysisCompleted(publishAiCompleted);
  workerClient.onAiContentCleared(publishAiCleared);
  // 视频 contact sheet / 模型缩略图就绪 = 自动分析的视觉输入边界；导入时
  // 入队可能与该媒体队列竞争，输入就绪时重入队该资产（worker 去重已排队/
  // 运行中/已分析）。8-09 WIP 恢复：worker 解析事件但此前 main 无消费者。
  workerClient.onAiInputReady((event) => {
    void enqueueAutoAnalyzeAfterImport(event.libraryId, [event.assetId]);
  });

  // WorldlineBox-bfsb 后续：自动同步调度器。打开同步资源库后自动绑定并开启
  // （见 handleLibraryRequest 的 sync.open-remote-library.request 成功分支）；
  // 本地资产变更 5 秒防抖后自动同步；轮询间隔只用于检查云端。
  syncAutoScheduler = new SyncAutoScheduler({
    workerClient,
    deviceId: () => syncDeviceId(),
    readBindings: () => readSyncBindings() as unknown as Record<string, SyncBindingLike>,
    writeBindings: (bindings) => writeSyncBindings(bindings as unknown as Record<string, SyncBindingRecord>),
    resolveCredentials: (serverId) => resolveSyncServerCredentials(serverId),
    isManualSyncActive: (libraryId) => manualSyncRuns.has(libraryId),
    logger,
  });

  // WorldlineBox-85a9b0：生产启动自动打开上次使用的资源库（记住上次打开的库与
  // 文件夹——库打开后 renderer 的 browser-session 会恢复上次浏览的文件夹）。
  // 打开失败（丢失/断开/不兼容）只记日志、回退 idle，不阻塞用户从切换器
  // 另选库；E2E 隔离重启测试由 recentLibraryAutoOpenEnabled 显式门控。
  const recentPath = recentLibraryAutoOpenEnabled()
    ? readActiveLibraryPath(recentLibraryPath(), (error) => {
        logger?.error("recent-library.read", error);
      })
    : null;
  let recentRestore: Promise<void> | undefined;
  const activateLibrary = () => recentRestore ??= (async () => {
    if (applicationClosing) throw new Error('应用正在关闭。');
    await activeWorkerClient.start();
    retryPendingLibraryCleanups();
    void sweepOrphanExternalLibraryStagingOnStartup();
    syncAutoScheduler?.start();
    if (recentPath) {
      const restored = await activeWorkerClient.request({
        type: "library.open",
        selectedLibraryPath: recentPath,
      });
      if (!restored.ok || restored.type !== "library.opened") {
        logger?.info(
          "recent-library.unavailable",
          "The recent library could not be reopened.",
          {
            code: restored.ok ? "UNEXPECTED_RESULT" : restored.error.code,
            reason: restored.ok ? undefined : restored.error.reason,
          },
        );
      } else {
        // Startup restore bypasses handleLibraryRequest; still must activate plugins.
        // Await so contributions exist before the renderer shell lists menus/settings.
        await notifyLibraryOpenedSideEffects({
          libraryId: restored.library.libraryId,
          libraryDirectory: restored.library.libraryPath,
        });
        logger?.info(
          "recent-library.restored",
          "Reopened the recent library and completed plugin activation request.",
          {
            libraryId: restored.library.libraryId,
          },
        );
      }
    }
  })().catch(error => { recentRestore = undefined; throw error; });

  // Forward thumbnail events to the renderer
  workerClient.onThumbnailEvent((event) => {
    if (
      event.type === "asset.thumbnail.ready"
      || (event.type === "asset.thumbnail.batch-ready" && event.ready.length > 0)
    ) {
      // Cover-only video semantics skips a clip until its poster exists.
      // A ready cover is the cue to encode that clip; there is no frame-sampling fallback.
      embeddingTestIndex?.catchUp(event.libraryId);
    }
    if (
      event.type === "asset.thumbnail.ready" ||
      event.type === "asset.thumbnail.failed"
    ) {
      // WorldlineBox-8ee170（第三轮纠偏）: a ready/failed thumbnail does not change a
      // source path, so it must not re-resolve drag descriptors. Re-priming on
      // every completion produced 304 background `media.get-asset-drag-infos`
      // requests in a pure browse profile; the first screen is warmed by the
      // browse response itself and anything else resolves on demand.
    }
    broadcastToWorkspaceWindows(workspaceContext, THUMBNAIL_CHANNEL, event);
  });

  // Register worldlinebox:// custom protocol for serving thumbnail/preview artifacts.
  // The renderer uses worldlinebox://preview/<libraryId>/<artifactId> URLs in <img> tags.
  // Main resolves the artifact path via Worker, reads the file, and returns bytes.
  protocol.handle("worldlinebox", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === CALL_MODEL_HOST) return serveLocalCallModel(callModelProfile, request);
      if(url.hostname==='bot-media')return(await ensureBotMediaService()).response(request);
      if (url.hostname === APP_ASSET_HOST) {
        // Bundled app assets (e.g. .hdr environment maps) that the packaged
        // renderer cannot fetch via file:// (three r185 loaders use fetch).
        // Whitelist + receipt verification live in src/main/app-assets.ts.
        const response = createAppAssetResponse({
          route: url.pathname,
          appPath: app.getAppPath(),
          isPackaged: app.isPackaged,
        });
        if (!response) {
          logger?.info(
            "worldlinebox-protocol.app-asset-missing",
            "Rejected unknown or unverified app-asset route.",
            { route: url.pathname },
          );
          return new Response("App asset not found", { status: 404 });
        }
        return response;
      }
      if (url.hostname === PLUGIN_COMMUNITY_MEDIA_HOST) {
        const remoteUrl = url.searchParams.get("url");
        if (!remoteUrl) {
          return new Response("Missing community media URL", { status: 400 });
        }
        const media = await ensurePluginCommunityCatalogStore().loadMediaImage(remoteUrl);
        if (media === null) {
          return new Response("Community media not found", { status: 404 });
        }
        return new Response(new Uint8Array(media.bytes), {
          status: 200,
          headers: {
            "Content-Type": media.mimeType,
            "Cache-Control": "public, max-age=86400",
            ...(media.mimeType === "image/svg+xml"
              ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
              : {}),
          },
        });
      }
      if (url.hostname === "folder-cover") {
        const folderLibraryId = decodeURIComponent(url.pathname.replace(/^\/+/, "").split("/")[0] ?? "");
        const folderId = url.searchParams.get("folder") ?? "";
        if (
          !folderLibraryId
          || !folderId
          || folderId.length > 4096
          || folderLibraryId.includes("..")
          || folderId.includes("\0")
        ) {
          return new Response("Invalid folder cover", { status: 400 });
        }
        if (isLibraryMediaReadBlocked(folderLibraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        if (!workerClient) return new Response("Worker unavailable", { status: 503 });
        try {
          const resolved = await workerClient.request({
            type: "folder.cover.resolve",
            libraryId: folderLibraryId,
            folderId,
          });
          if (!resolved.ok || resolved.type !== "folder.cover.resolved") {
            return new Response("Folder cover not found", { status: 404 });
          }
          return await createArtifactResponse(
            resolved.absolutePath,
            resolved.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(folderLibraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("worldlinebox-protocol.folder-cover-stream", error, {
                  libraryId: folderLibraryId,
                }),
            },
          );
        } catch (error) {
          logger?.error("worldlinebox-protocol.folder-cover-read", error, {
            libraryId: folderLibraryId,
          });
          return new Response("Folder cover unreadable", { status: 404 });
        }
      }
      if (url.hostname === "model-texture") {
        const token = decodeURIComponent(
          url.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
        );
        const absolutePath = resolveModelTexturePath(token);
        if (!absolutePath || !existsSync(absolutePath)) {
          return new Response("Model texture not found", { status: 404 });
        }
        const ext = path.extname(absolutePath).toLowerCase();
        const mimeType =
          artifactProtocolMimeForExtension(ext) ??
          "application/octet-stream";
        try {
          return await createArtifactResponse(absolutePath, mimeType, {
            rangeHeader: request.headers.get("range"),
            signal: request.signal,
            onStreamError: (error) =>
              logger?.error("worldlinebox-protocol.model-texture-stream", error),
          });
        } catch (error) {
          logger?.error("worldlinebox-protocol.model-texture-read", error);
          return new Response("Model texture unreadable", { status: 404 });
        }
      }

      if (
        url.hostname !== "preview" &&
        url.hostname !== "proxy" &&
        url.hostname !== "source" &&
        url.hostname !== "import-frame"
      ) {
        logger?.info(
          "worldlinebox-protocol.invalid-host",
          "Rejected unsupported artifact protocol host.",
        );
        return new Response("Invalid worldlinebox:// path", { status: 400 });
      }
      // WorldlineBox-866c20：序列帧确认面板要在导入前预览候选帧。Renderer 只拿到
      // Main 自己发出的不透明 offerId 与帧号，真实路径由这里从候选清单解析——
      // 请求里永远不出现磁盘路径。
      if (url.hostname === "import-frame") {
        const frameParts = url.pathname.replace(/^\/+/, "").split("/");
        if (frameParts.length !== 3) {
          return new Response("Invalid frame path", { status: 400 });
        }
        const [rawOfferId, rawSequenceIndex, rawFrameNumber] = frameParts as [
          string,
          string,
          string,
        ];
        const sequenceIndex = Number(rawSequenceIndex);
        const frameNumber = Number(rawFrameNumber);
        if (
          !/^[A-Za-z0-9-]{1,64}$/.test(rawOfferId) ||
          !Number.isInteger(sequenceIndex) ||
          sequenceIndex < 0 ||
          !Number.isInteger(frameNumber) ||
          frameNumber < 0
        ) {
          return new Response("Invalid frame request", { status: 400 });
        }
        const pending = pendingImageSequenceOffers.get(rawOfferId);
        if (!pending || pending.expiresAt <= Date.now()) {
          return new Response("Import offer expired", { status: 404 });
        }
        const pendingFrame = resolvePendingImportFrame({
          sequences: pending.offer.sequences,
          sequenceIndex,
          frameNumber,
        });
        if (!pendingFrame) {
          return new Response("Frame not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(pending.offer.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          return await createArtifactResponse(
            pendingFrame.absolutePath,
            pendingFrame.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: request.signal,
              onStreamError: (error) =>
                logger?.error("worldlinebox-protocol.import-frame-stream", error, {
                  sequenceIndex,
                  frameNumber,
                }),
            },
          );
        } catch (error) {
          logger?.error("worldlinebox-protocol.import-frame-read", error, {
            sequenceIndex,
            frameNumber,
          });
          return new Response("Frame unreadable", { status: 404 });
        }
      }
      const parts = url.pathname.replace(/^\/+/, "").split("/");
      if (parts.length !== 2) {
        logger?.info(
          "worldlinebox-protocol.invalid-path",
          "Rejected malformed artifact protocol URL.",
        );
        return new Response("Invalid URL format", { status: 400 });
      }
      const libraryId = parts[0]!;
      const artifactId = parts[1]!;
      if (
        !libraryId ||
        !artifactId ||
        libraryId.includes("..") ||
        artifactId.includes("..")
      ) {
        logger?.info(
          "worldlinebox-protocol.invalid-identifiers",
          "Rejected malformed artifact identifiers.",
        );
        return new Response("Invalid identifiers", { status: 400 });
      }
      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      if (!workerClient) {
        logger?.error(
          "worldlinebox-protocol.worker-unavailable",
          new Error("Library Worker is unavailable."),
        );
        return new Response("Worker unavailable", { status: 503 });
      }

      if (url.hostname === "source") {
        const sourceWorkerClient = workerClient;
        if (!sourceWorkerClient) {
          return new Response("Worker unavailable", { status: 503 });
        }
        logger?.info(
          "worldlinebox-protocol.source-request",
          "Resolving a source asset request.",
          { libraryId, assetId: artifactId },
        );
        // WorldlineBox-485aeb：字体卡片样张页。字体卡片的封面由 Main 的离屏捕获
        // 渲染成 512px 缩略图，因此这里按同一个 source URL + `sample=font`
        // 返回一张生成的 HTML 样张页；页面里的 @font-face 指向去掉该参数的
        // 原始 URL，与页面同源（同 scheme + 同 host），不需要给字体请求放开
        // CORS。样张文字随字体语言切换（`lang`/`family` 由 Worker 解析字体
        // 文件后带上），避免给纯拉丁字体套中文标签渲染成豆腐块。
        if (url.searchParams.get("sample") === "font") {
          const sample = resolveFontSampleRequest(url);
          return new Response(
            createFontSamplePage({
              fontUrl: sample.fontUrl,
              family: sample.family,
              language: sample.language,
            }),
            {
              headers: {
                "cache-control": "no-store",
                "content-type": "text/html; charset=utf-8",
                "x-content-type-options": "nosniff",
              },
            },
          );
        }
        const revisionId = url.searchParams.get("revision");
        if (!revisionId || !/^[A-Za-z0-9_-]{1,255}$/.test(revisionId)) {
          logger?.info(
            "worldlinebox-protocol.invalid-revision",
            "Rejected malformed source revision token.",
          );
          return new Response("Invalid revision", { status: 400 });
        }
        const authorizedSource = resolveModelThumbnailSourceAuthorization({
          libraryId,
          assetId: artifactId,
          revisionId,
        });
        if (authorizedSource) {
          try {
            if (isLibraryMediaReadBlocked(libraryId)) {
              return new Response("Library unavailable", { status: 410 });
            }
            return await createArtifactResponse(
              authorizedSource.absolutePath,
              authorizedSource.mimeType,
              {
                rangeHeader: request.headers.get("range"),
                signal: bindLibraryMediaReadSignal(libraryId, request.signal),
                onStreamError: (error) =>
                  logger?.error("worldlinebox-protocol.model-source-stream", error, {
                    libraryId,
                    assetId: artifactId,
                  }),
              },
            );
          } catch (error) {
            logger?.error("worldlinebox-protocol.model-source-read", error, {
              libraryId,
              assetId: artifactId,
            });
            return new Response("Source file missing", { status: 404 });
          }
        }
        const sourceStartedAt = performance.now();
        const sourceKey: SourcePathResolution = {
          libraryId,
          assetId: artifactId,
          revisionId,
          absolutePath: "",
          mimeType: "",
        };
        const sourceCacheHit = sourcePathCache.has(libraryId, artifactId, revisionId);
        let sourceResult: SourcePathResolution;
        try {
          sourceResult = await sourcePathCache.getOrResolve(sourceKey, async () => {
            const result = await sourceWorkerClient.request({
              type: "media.get-source-path",
              libraryId,
              assetId: artifactId,
              revisionId,
            });
            if (!result.ok || result.type !== "media.source-path") {
              throw new Error("Source not found");
            }
            return {
              libraryId,
              assetId: artifactId,
              revisionId,
              absolutePath: result.absolutePath,
              mimeType: result.mimeType,
            };
          });
        } catch (error) {
          sourcePathCache.delete(libraryId, artifactId, revisionId);
          logger?.info(
            "worldlinebox-protocol.source-stale",
            "Rejected missing or stale source token.",
            { libraryId, assetId: artifactId },
          );
          if (VIEWER_TIMING_LOG) {
            logger?.info("viewer.source-timing", "Source lookup failed.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return new Response("Source not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          const response = await createArtifactResponse(
            sourceResult.absolutePath,
            sourceResult.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(libraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("worldlinebox-protocol.source-stream", error, {
                  libraryId,
                  assetId: artifactId,
                }),
            },
          );
          if (VIEWER_TIMING_LOG) {
            logger?.info("viewer.source-timing", "Source response ready.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              status: response.status,
              range: request.headers.get("range") ?? undefined,
            });
          }
          return response;
        } catch (error) {
          sourcePathCache.delete(libraryId, artifactId, revisionId);
          logger?.error("worldlinebox-protocol.source-read", error, {
            libraryId,
            assetId: artifactId,
          });
          return new Response("Source file missing", { status: 404 });
        }
      }

      const absoluteArtifactPath = await resolveArtifactPathBatched(
        libraryId,
        artifactId,
        url.hostname,
      );
      const ext = path.extname(absoluteArtifactPath).toLowerCase();
      const mimeType = artifactProtocolMimeForExtension(ext);

      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      // WorldlineBox-1e3d4f: image previews are mirrored into userData on first
      // serve; later sessions stream from the local mirror instead of the
      // (possibly remote) origin. Video proxies/posters stay uncached — they
      // are large and Range-streamed.
      const isCacheableImageMime = mimeType.startsWith("image/");
      const cachedMirror = isCacheableImageMime
        ? previewCache?.locateSync(libraryId, artifactId, ext)
        : null;
      if (cachedMirror) {
        try {
          return await createArtifactResponse(
            cachedMirror,
            mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(libraryId, request.signal),
              onStreamError: (error) =>
                logger?.error("preview-cache.stream", error, {
                  libraryId,
                  artifactId,
                }),
            },
          );
        } catch {
          // Mirror unreadable (evicted mid-stream, permissions): fall through
          // to the origin and let store() refresh the mirror.
        }
      }

      try {
        const response = await createArtifactResponse(
          absoluteArtifactPath,
          mimeType,
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryId, request.signal),
            onStreamError: (error) =>
              logger?.error("worldlinebox-protocol.stream", error, {
                libraryId,
                artifactId,
              }),
          },
        );
        if (isCacheableImageMime && !request.headers.get("range")) {
          void previewCache?.store(libraryId, artifactId, absoluteArtifactPath, ext);
        }
        return response;
      } catch (error) {
        logger?.error("worldlinebox-protocol.read", error, {
          libraryId,
          artifactId,
        });
        // A watcher/library-change event may have invalidated the path after
        // the batch returned. Do not keep serving a stale artifact location
        // after the first failed read; the next request will ask the Worker
        // for the current path.
        artifactPathCache.invalidateArtifact(libraryId, artifactId, url.hostname);
        return new Response("Artifact file missing", { status: 404 });
      }
    } catch (error) {
      logger?.error("worldlinebox-protocol", error, { url: request.url });
      return new Response("Internal error", { status: 500 });
    }
  });

  protocol.handle("worldlinebox-plugin", async (request) => {
    const libraryMedia = parsePluginLibraryMediaRequest(request.url);
    if (libraryMedia !== undefined) {
      if (!pluginActivationCoordinator?.authorizePluginUiLibraryMedia(libraryMedia)) {
        logger?.info("plugin-ui.library-media-rejected", "Rejected unauthorized plugin library media request.", {
          pluginId: libraryMedia.pluginId,
          instanceId: libraryMedia.instanceId,
          contributionId: libraryMedia.contributionId,
          kind: libraryMedia.kind,
        });
        return new Response("Library media access denied", { status: 403 });
      }
      if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }
      if (!workerClient) {
        return new Response("Worker unavailable", { status: 503 });
      }
      try {
        let absolutePath: string | undefined;
        let mimeType: string | undefined;
        if (libraryMedia.kind === "thumbnail") {
          const thumbResult = await workerClient.request({
            type: "media.get-thumbnail-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (thumbResult.ok && thumbResult.type === "media.thumbnail-artifact") {
            absolutePath = await resolveArtifactPathBatched(
              libraryMedia.libraryId,
              thumbResult.artifactId,
              "preview",
            );
            mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
          } else {
            const previewFallback = await workerClient.request({
              type: "media.get-preview-artifact",
              libraryId: libraryMedia.libraryId,
              assetId: libraryMedia.assetId,
              intent: "viewer",
            });
            if (
              previewFallback.ok
              && previewFallback.type === "media.preview-artifact"
              && previewFallback.status === "ready"
              && previewFallback.playbackMode !== "source"
              && previewFallback.artifactId
            ) {
              absolutePath = await resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewFallback.artifactId,
                previewFallback.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
            }
          }
        } else if (libraryMedia.kind === "preview") {
          const previewResult = await workerClient.request({
            type: "media.get-preview-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
            intent: "viewer",
          });
          if (previewResult.ok && previewResult.type === "media.preview-artifact" && previewResult.status === "ready") {
            if (previewResult.playbackMode !== "source" && previewResult.artifactId) {
              absolutePath = await resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewResult.artifactId,
                previewResult.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
            }
          }
        }
        if (absolutePath === undefined) {
          const sourceResult = await workerClient.request({
            type: "media.get-asset-path",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (!sourceResult.ok || sourceResult.type !== "media.asset-path") {
            return new Response("Library media not found", { status: 404 });
          }
          absolutePath = sourceResult.absolutePath;
          mimeType = artifactProtocolMimeForExtension(path.extname(absolutePath).toLowerCase());
        }
        if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        const mediaResponse = await createArtifactResponse(
          absolutePath,
          mimeType ?? "application/octet-stream",
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryMedia.libraryId, request.signal),
            onStreamError: (error) =>
              logger?.error("plugin-ui.library-media-stream", error, {
                pluginId: libraryMedia.pluginId,
                libraryId: libraryMedia.libraryId,
                assetId: libraryMedia.assetId,
              }),
          },
        );
        const corsHeaders = new Headers(mediaResponse.headers);
        corsHeaders.set("access-control-allow-origin", "*");
        return new Response(mediaResponse.body, {
          status: mediaResponse.status,
          statusText: mediaResponse.statusText,
          headers: corsHeaders,
        });
      } catch (error) {
        logger?.error("plugin-ui.library-media-read", error, {
          pluginId: libraryMedia.pluginId,
          libraryId: libraryMedia.libraryId,
          assetId: libraryMedia.assetId,
        });
        return new Response("Library media unavailable", { status: 404 });
      }
    }

    const parsed = parsePluginUiAssetRequestFromNavigation(
      request.url,
      request.headers.get("referer") ?? request.headers.get("Referer"),
    );
    if (parsed === undefined) {
      return new Response("Invalid plugin UI URL", { status: 400 });
    }
    const resolved = pluginActivationCoordinator?.resolvePluginUiAsset(parsed);
    if (resolved === undefined) {
      logger?.info("plugin-ui.protocol-rejected", "Rejected an inactive or unallowlisted plugin UI asset.", {
        pluginId: parsed.pluginId,
        instanceId: parsed.instanceId,
        contributionId: parsed.contributionId,
      });
      return new Response("Plugin UI asset not found", { status: 404 });
    }
    try {
      let body: Buffer = await readFile(resolved.absolutePath);
      const contentType = pluginUiMimeType(parsed.relativePath);
      if (contentType.startsWith("text/html")) {
        body = Buffer.from(
          rewritePluginUiHtmlAssetUrls(body.toString("utf8"), request.url),
          "utf8",
        );
      }
      const pluginOrigin = `worldlinebox-plugin://${parsed.pluginId}`;
      return new Response(new Uint8Array(body), {
        headers: {
          "cache-control": "no-store",
          "content-security-policy": [
            "default-src 'none'",
            `script-src 'self' ${pluginOrigin}`,
            `style-src 'self' ${pluginOrigin} 'unsafe-inline'`,
            `img-src 'self' ${pluginOrigin} data: blob:`,
            `font-src 'self' ${pluginOrigin}`,
            `media-src 'self' ${pluginOrigin} data: blob:`,
            `connect-src 'self' ${pluginOrigin} blob:`,
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-src 'none'",
          ].join("; "),
          "content-type": contentType,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      logger?.error("plugin-ui.protocol-read", error, {
        pluginId: parsed.pluginId,
        contributionId: parsed.contributionId,
        relativePath: parsed.relativePath,
      });
      return new Response("Plugin UI asset unavailable", { status: 404 });
    }
  });

  // 主进程事件循环滞后监控（WORLDLINEBOX_LAG_LOG=1）：Main 也是单线程。若 Main 被
  // 同步工作堵住，Renderer 的 IPC 会迟迟不返回，表现就是「切换资源库卡住」，
  // 而 Worker 日志里看不到任何异常。
  if (process.env.WORLDLINEBOX_LAG_LOG === "1") {
    let lagWindowStart = Date.now();
    const lagTimer = setInterval(() => {
      const now = Date.now();
      const driftMs = now - lagWindowStart - 1_000;
      lagWindowStart = now;
      if (driftMs >= 200) {
        logger?.info("main.eventLoop.lag", "Main event loop was blocked.", { driftMs });
      }
    }, 1_000);
    lagTimer.unref?.();
  }
  ipcMain.handle(LIBRARY_REQUEST_CHANNEL, async (event, input: unknown) => {
    const senderWindow = windowRouter.windowForSender(event.sender);
    if (!senderWindow || event.senderFrame !== event.sender.mainFrame) {
      return {
        ok: false,
        error: createPublicError("INTERNAL_ERROR"),
      } satisfies RendererResult;
    }
    const requestType = typeof input === 'object' && input !== null && 'type' in input && typeof input.type === 'string' ? input.type : undefined;
    const timedNavigation = requestType?.endsWith('.request') === true && isLibraryNavigationTimingCommand(requestType.slice(0, -'.request'.length));
    const enteredAtMs = performance.now();
    let activatedAtMs: number | undefined;
    try {
      await activateLibrary();
      activatedAtMs = performance.now();
      return await handleLibraryRequest(input, {
        senderWindow,
        consumerId: performanceConsumerIdForWindow(event.sender.id),
      });
    } finally {
      if (timedNavigation) observeLibraryNavigationTiming(() => logger?.info(
        'library.navigation.ipc', 'Library navigation IPC boundary.', {
          requestType, enteredAtEpochMs: performance.timeOrigin + enteredAtMs,
          ...(activatedAtMs === undefined ? {} : {
            activationMs: Math.max(0, activatedAtMs - enteredAtMs),
            routeMs: Math.max(0, performance.now() - activatedAtMs),
          }),
          totalMs: Math.max(0, performance.now() - enteredAtMs),
        }));
    }
  });

  ipcMain.on(ASSET_NATIVE_DRAG_CHANNEL, (event, input: unknown) => {
    const dragWindow = windowRouter.windowForSender(event.sender);
    if (
      !dragWindow ||
      dragWindow.isDestroyed() ||
      event.sender !== dragWindow.webContents
    ) {
      return;
    }
    try {
      const request = parseNativeAssetDragRequest(input);
      startNativeAssetDrag({
        cache: nativeAssetDragCache,
        libraryId: request.libraryId,
        assetIds: request.assetIds,
        imageFactory: nativeImage,
        fallbackIcon: appIconImage,
        startDrag: ({ file, files, icon }) => {
          dragWindow.webContents.startDrag({
            file,
            files: [...files],
            icon: icon as NativeImage,
          });
        },
      });
    } catch (error) {
      logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not started.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  });

  ipcMain.on(ASSET_NATIVE_DRAG_PRIME_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) return;
    try {
      const request = parseNativeAssetDragRequest(input);
      void nativeAssetDragPrimer.primeImmediately(
        request.libraryId,
        request.assetIds,
        "upsert",
      );
    } catch (error) {
      logger?.info(
        "main.native-asset-drag",
        "Native asset drag was not primed.",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  });

  registerAutomationScriptIpc({
    ipcMain,
    isAuthorizedSender: (sender) => Boolean(mainWindow && sender === mainWindow.webContents),
    workerClient: () => workerClient,
    journal: () => automationExecutionJournal,
    gateway: () => automationCommandGateway,
    runtime: () => scriptRuntimeSupervisor,
    scriptFiles: () => automationScriptFiles,
    confirmDesktopWrite: confirmDesktopAutomationWrite,
    logger: () => logger,
    getDesktopState: () => desktopUserStateStore.get(),
    undoGroup: () => ({
      recover: async ({ libraryId, items }) => {
        let undoneCount = 0;
        let skippedCount = 0;
        for (const item of [...items].reverse()) {
          if (!item.reversible) throw new Error('This automation undo item is not reversible.');
          const result = item.kind === 'asset.move'
            ? await activeWorkerClient.request({
              type: 'asset.move-undo',
              libraryId,
              operationId: item.reference,
              conflictStrategy: 'error',
            })
            : item.kind === 'asset.trash'
              ? await activeWorkerClient.request({
                type: 'asset.trash-undo',
                libraryId,
                operationId: item.reference,
              })
              : undefined;
          if (!result) throw new Error(`Automation undo is not supported for ${item.kind}.`);
          if (!result.ok) throw new Error('Automation undo failed.');
          if (result.type === 'asset.move-undone') {
            undoneCount += result.undoneCount;
            skippedCount += result.skippedCount;
          } else if (result.type === 'asset.trash-undone') {
            undoneCount += result.restoredCount;
            skippedCount += result.skippedCount;
          } else {
            throw new Error('Automation undo returned an unexpected result.');
          }
        }
        return { undoneCount, skippedCount };
      },
    }),
  });

  const pluginPackageRequest = pluginPackageManager === undefined
    ? undefined
    : createPluginPackageRequestHandler({
      manager: pluginPackageManager,
      communityCatalog: ensurePluginCommunityCatalogStore(),
      fetchImpl: fetchApplicationNetwork,
      activationCoordinator: pluginActivationCoordinator,
      settingsStore: pluginSettingsStore,
      storageStore: pluginStorageStore,
      mcpExposureStore: pluginMcpExposureStore,
      crashAttributionStore: pluginCrashAttributionStore,
      currentSessionId: pluginCrashAttributionSessionId,
      searchProviders: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin search providers are unavailable.');
        }
        return pluginProviderScheduler.searchAssets(input);
      },
      mediaProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin media providers are unavailable.');
        }
        return pluginProviderScheduler.resolveMediaProvider(input);
      },
      metadataProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin metadata providers are unavailable.');
        }
        return pluginProviderScheduler.resolveMetadataProvider(input);
      },
      importProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin import providers are unavailable.');
        }
        return pluginProviderScheduler.resolveImportProvider(input);
      },
      exportProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin export providers are unavailable.');
        }
        return pluginProviderScheduler.resolveExportProvider(input);
      },
      aiProvider: async (input) => {
        if (pluginProviderScheduler === undefined) {
          throw new Error('Plugin AI providers are unavailable.');
        }
        return pluginProviderScheduler.resolveAiProvider(input);
      },
      pluginAssetData: async (input) => {
        const client = workerClient;
        if (client === undefined) {
          return { ok: false, failureCode: 'WORKER_UNAVAILABLE', message: 'Library worker is unavailable.' };
        }
        if (input.operation === 'list') {
          const res = await client.request({
            type: 'plugin.asset-data.list',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
          });
          return res.ok && res.type === 'plugin.asset-data.keys'
            ? { ok: true, keys: res.keys }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        if (input.key === undefined) {
          return { ok: false, failureCode: 'KEY_INVALID' };
        }
        if (input.operation === 'get') {
          const res = await client.request({
            type: 'plugin.asset-data.get',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
            key: input.key,
          });
          return res.ok && res.type === 'plugin.asset-data.value'
            ? { ok: true, value: res.value }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        if (input.operation === 'delete') {
          const res = await client.request({
            type: 'plugin.asset-data.delete',
            libraryId: input.libraryId,
            assetId: input.assetId,
            pluginId: input.pluginId,
            key: input.key,
          });
          return res.ok && res.type === 'plugin.asset-data.deleted'
            ? { ok: true, deleted: res.deleted }
            : { ok: false, failureCode: 'OPERATION_FAILED' };
        }
        const res = await client.request({
          type: 'plugin.asset-data.set',
          libraryId: input.libraryId,
          assetId: input.assetId,
          pluginId: input.pluginId,
          key: input.key,
          value: input.value,
        });
        return res.ok && res.type === 'plugin.asset-data.written'
          ? { ok: true }
          : { ok: false, failureCode: 'OPERATION_FAILED' };
      },
      resolveLibraryDirectory: async (libraryId) => {
        const client = workerClient;
        if (client === undefined) return undefined;
        const result = await client.request({ type: 'library.list' });
        if (!result.ok || result.type !== 'library.list') return undefined;
        return result.libraries.find((library) => library.libraryId === libraryId)?.libraryPath;
      },
      chooseLocalPackage: selectPluginPackageForInstall,
      notifyInstallProgress: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(PLUGIN_INSTALL_PROGRESS_CHANNEL, event);
        }
      },
      revealPackageDirectory: (absoluteDirectory) => {
        shell.showItemInFolder(absoluteDirectory);
      },
      afterMutation: async ({ requestType, libraryId, libraryDirectory }) => {
        const coordinator = pluginActivationCoordinator;
        if (coordinator === undefined) return;
        try {
          if (requestType === 'plugin-manager.resolve'
            || requestType === 'plugin-manager.safe-mode'
            || requestType === 'plugin-manager.install-local'
            || requestType === 'plugin-manager.install-github'
            || requestType === 'plugin-manager.install-community'
            || requestType === 'plugin-manager.uninstall'
            || requestType === 'plugin-manager.trust'
            || requestType === 'plugin-manager.reload') {
            // Enable/disable (especially user-scoped) and package lifecycle can
            // change contributions in every open library Host.
            await coordinator.refreshOpenLibraries();
          } else if (libraryId !== undefined && libraryDirectory !== undefined) {
            await coordinator.refreshLibrary({ libraryId, libraryDirectory });
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            broadcastToWorkspaceWindows(workspaceContext, PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL, {
              libraryId: libraryId ?? null,
              requestType,
            });
          }
          embeddedMcpServer?.notifyToolsChanged();
        } catch (error) {
          logger?.error('plugin.activation.after-mutation', error, { requestType, libraryId });
        }
      },
      logger,
    });
  ipcMain.handle(PLUGIN_MANAGER_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || pluginPackageRequest === undefined) {
      logger?.info('plugin.ipc', 'Rejected plugin manager request.', {
        reason: pluginPackageRequest === undefined ? 'unavailable' : 'unauthorized-sender',
      });
      return { ok: false, code: 'operation-failed' };
    }
    return pluginPackageRequest(input);
  });

  ipcMain.handle(STARTUP_PREFERENCES_GET_CHANNEL, (event): StartupPreferencesSnapshot => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return readStartupPreferencesSnapshot();
    }
    return readStartupPreferencesSnapshot();
  });

  ipcMain.handle(SHORTCUT_BINDINGS_GET_CHANNEL, (event) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return DEFAULT_SHORTCUT_BINDINGS;
    }
    return readShortcutBindingsSnapshot();
  });

  ipcMain.handle(
    SHORTCUT_BINDINGS_EXPORT_CHANNEL,
    async (event): Promise<ShortcutFileExportResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return exportShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_IMPORT_CHANNEL,
    async (event): Promise<ShortcutFileImportResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
        return { ok: false, error: "unauthorized-sender" };
      }
      return importShortcutBindingsFile();
    },
  );

  ipcMain.handle(
    SHORTCUT_BINDINGS_SET_CHANNEL,
    (event, input: unknown): ShortcutBindingsSetResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
        logger?.info("ipc.shortcuts", "Rejected shortcut update.", {
          code: "unauthorized-sender",
        });
        return {
          ok: false,
          bindings: DEFAULT_SHORTCUT_BINDINGS,
          error: "unauthorized-sender",
        };
      }
      try {
        return storeShortcutBindings(input);
      } catch (error) {
        logger?.error("shortcuts.store", error);
        return {
          ok: false,
          bindings: readShortcutBindingsSnapshot(),
          error: "shortcut-save-failed",
        };
      }
    },
  );

  ipcMain.handle(STARTUP_PREFERENCES_SET_CHANNEL, (event, input: unknown): StartupPreferencesSnapshot => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info("ipc.startup-preferences", "Rejected startup preference update.", {
        code: "unauthorized-sender",
      });
      return readStartupPreferencesSnapshot();
    }
    try {
      return storeStartupPreferences(input);
    } catch (error) {
      logger?.error("startup.login-item", error);
      return {
        ...readStartupPreferencesSnapshot(),
        registrationFailed: true,
      };
    }
  });

  ipcMain.handle(NETWORK_SETTINGS_GET_CHANNEL, (event) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return DEFAULT_NETWORK_SETTINGS_SNAPSHOT;
    }
    return ensureOnlineWebSettings().getSnapshot();
  });

  ipcMain.handle(NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL, (event) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return null;
    }
    let bookmark: { title?: string; url?: string } | null;
    try {
      bookmark = clipboard.readBookmark?.() ?? null;
    } catch {
      bookmark = null;
    }
    return extractOnlineLinkFromClipboard(clipboard.readText(), clipboard.readHTML(), bookmark);
  });

  ipcMain.handle(NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL, async (event, rawUrl: unknown) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return null;
    }
    if (typeof rawUrl !== 'string') return null;
    const valid = validateOnlineHttpUrl(rawUrl);
    if (!valid) return null;
    const resolved = await ensureOnlineMediaService().resolveUrl({ url: valid });
    if (!resolved.ok) return null;
    return {
      url: resolved.url,
      ...(resolved.title ? { title: resolved.title } : {}),
      kind: resolved.kind,
    };
  });

  ipcMain.handle(NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL, async (event, rawEmbedUrl: unknown) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return null;
    }
    if (typeof rawEmbedUrl !== 'string') return null;
    onlineEmbedHost ??= new OnlineEmbedHostServer();
    try {
      return await onlineEmbedHost.resolveFrameUrl(rawEmbedUrl);
    } catch (error) {
      logger?.error('online-embed-host.resolve', error);
      return null;
    }
  });

  ipcMain.handle(NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const allow = Boolean(
      typeof input === "object" && input !== null && "allowAnyWebpage" in input
        ? (input as { allowAnyWebpage?: unknown }).allowAnyWebpage
        : false,
    );
    return ensureOnlineWebSettings().setAllowAnyWebpage(allow);
  });

  ipcMain.handle(NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const domain =
      typeof input === "object" && input !== null && "domain" in input && typeof (input as { domain?: unknown }).domain === "string"
        ? (input as { domain: string }).domain
        : "";
    return ensureOnlineWebSettings().addTrustedDomain(domain);
  });

  ipcMain.handle(NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, code: "unauthorized-sender" } as const;
    }
    const domain =
      typeof input === "object" && input !== null && "domain" in input && typeof (input as { domain?: unknown }).domain === "string"
        ? (input as { domain: string }).domain
        : "";
    return ensureOnlineWebSettings().removeTrustedDomain(domain);
  });

  ipcMain.handle(
    APP_UPDATE_CHECK_CHANNEL,
    async (event): Promise<AppUpdateCheckResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info('ipc.app-update', 'Rejected update check request.', {
          code: 'unauthorized-sender',
        });
        return { ok: false, status: 'error', code: 'unauthorized-sender' };
      }
      if (appUpdateService === undefined) {
        return { ok: false, status: 'error', code: 'service-unavailable' };
      }
      return appUpdateService.checkForUpdates();
    },
  );

  ipcMain.handle(
    APP_UPDATE_INSTALL_CHANNEL,
    async (event): Promise<AppUpdateInstallResult> => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info('ipc.app-update', 'Rejected update install request.', {
          code: 'unauthorized-sender',
        });
        return { ok: false, status: 'error', code: 'unauthorized-sender' };
      }
      if (appUpdateService === undefined) {
        return { ok: false, status: 'error', code: 'service-unavailable' };
      }
      const result = await appUpdateService.downloadAndInstall();
      if (result.ok && result.action === 'installer-opened') {
        beginUpdateHandoff();
        setImmediate(() => {
          app.quit();
        });
      }
      return result;
    },
  );

  ipcMain.on(APP_UPDATE_CANCEL_CHANNEL, (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info('ipc.app-update', 'Rejected update cancel request.', {
        code: 'unauthorized-sender',
      });
      return;
    }
    appUpdateService?.cancelDownload();
  });

  // 渲染进程请求在系统浏览器打开外部链接（检查器「源链接」跳转）。
  // 发送者与 URL 双重校验，仅放行不含凭据的 HTTP(S)。失败回传公开错误码；日志不含 URL。
  ipcMain.handle(
    OPEN_EXTERNAL_URL_CHANNEL,
    async (event, input: unknown): Promise<OpenExternalUrlResult> => {
      if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
        logger?.info("ipc.open-external-url", "Rejected open-external-url request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const resolved = resolveOpenExternalUrlTarget(input);
      if (!resolved.ok) {
        logger?.info("ipc.open-external-url", "Rejected open-external-url request.", {
          code: resolved.code,
        });
        return resolved;
      }
      try {
        await shell.openExternal(resolved.url);
        return { ok: true };
      } catch (error) {
        logger?.error("ipc.open-external-url", error, { code: "shell_failure" });
        return { ok: false, code: "shell_failure" };
      }
    },
  );

  ipcMain.handle(
    CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
    (event, input: unknown): boolean => {
      if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) return false;
      const dataUrl =
        typeof input === "object" && input !== null && "dataUrl" in input
          ? (input as { dataUrl?: unknown }).dataUrl
          : undefined;
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) return false;
      try {
        const img = nativeImage.createFromDataURL(dataUrl);
        if (img.isEmpty()) return false;
        clipboard.writeImage(img);
        return true;
      } catch {
        return false;
      }
    },
  );

  ipcMain.handle(
    CLIPBOARD_WRITE_TEXT_CHANNEL,
    (event, input: unknown): boolean => {
      if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) return false;
      const text =
        typeof input === "object" && input !== null && "text" in input
          ? (input as { text?: unknown }).text
          : undefined;
      if (typeof text !== "string" || text.length > 65_536) return false;
      try {
        clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  );

  // Reveal worldlinebox.log in the file manager without exposing the path to Renderer.
  ipcMain.handle(
    REVEAL_APP_LOG_CHANNEL,
    (event): RevealAppLogResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.reveal-app-log", "Rejected reveal-app-log request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      if (!appLogPath || !existsSync(appLogPath)) {
        logger?.info("ipc.reveal-app-log", "App log file missing.", {
          code: "log_missing",
        });
        return { ok: false, code: "log_missing" };
      }
      try {
        shell.showItemInFolder(appLogPath);
        return { ok: true };
      } catch (error) {
        logger?.error("ipc.reveal-app-log", error, { code: "shell_failure" });
        return { ok: false, code: "shell_failure" };
      }
    },
  );

  // Read only the recent, already-redacted entries for the in-app diagnostics view.
  // The absolute log path remains Main-owned and never crosses the bridge.
  ipcMain.handle(
    READ_APP_LOG_CHANNEL,
    (event, input: unknown): ReadAppLogResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.read-app-log", "Rejected read-app-log request.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const request = parseReadAppLogRequest(input);
      if (!request) {
        logger?.info("ipc.read-app-log", "Rejected malformed app-log filter.", {
          code: "malformed_request",
        });
        return { ok: false, code: "malformed_request" };
      }
      if (!appLogPath || !existsSync(appLogPath)) {
        logger?.info("ipc.read-app-log", "App log file missing.", {
          code: "log_missing",
        });
        return { ok: false, code: "log_missing" };
      }
      try {
        return {
          ok: true,
          entries: logger?.readRecent(500, {
            redactPaths: true,
            automationCorrelationId: request.automationCorrelationId,
          }) ?? [],
          fileName: path.basename(appLogPath),
        };
      } catch (error) {
        logger?.error("ipc.read-app-log", error, { code: "read_failure" });
        return { ok: false, code: "read_failure" };
      }
    },
  );

  // 文本输入右键：仅授权主窗口弹出 role 编辑菜单；Renderer 只传坐标。
  ipcMain.handle(
    SHOW_EDIT_CONTEXT_MENU_CHANNEL,
    (event, input: unknown): ShowEditContextMenuResult => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        logger?.info("ipc.show-edit-context-menu", "Rejected edit context menu.", {
          code: "unauthorized_sender",
        });
        return { ok: false, code: "unauthorized_sender" };
      }
      const result = popupEditContextMenu(event.sender, input);
      if (!result.ok) {
        logger?.info("ipc.show-edit-context-menu", "Rejected edit context menu.", {
          code: result.code,
        });
      }
      return result;
    },
  );

  // WorldlineBox-166q: text-field ⌘C fallback when Edit menu routes through renderer.
  ipcMain.handle(NATIVE_EDIT_COPY_CHANNEL, (event): void => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    event.sender.copy();
  });
  ipcMain.handle(NATIVE_EDIT_COMMAND_CHANNEL, (event, input: unknown): void => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return;
    if (input === "paste") event.sender.paste();
    if (input === "select-all") event.sender.selectAll();
    if (input === "cut") event.sender.cut();
  });

  // Bootstrap dialog locale from OS before Renderer syncs (WorldlineBox-bwb).
  appLocale = mapSystemLocaleToAppLocale(app.getLocale());

  ipcMain.on(APP_LOCALE_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      logger?.info("ipc.app-locale", "Rejected app-locale update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseAppLocaleSync(input);
    if (!parsed.ok) {
      logger?.info("ipc.app-locale", "Dropped malformed app-locale update.", {
        code: parsed.code,
        issuePaths: parsed.issuePaths,
      });
      return;
    }
    appLocale = parsed.locale;
    installCurrentApplicationMenu();
    windowsTray?.updateLocale(appLocale);
  });

  // WorldlineBox-q0b1: the renderer syncs native menu item enabled-state (business
  // undo/redo availability). Only commands from the real window are accepted.
  ipcMain.handle(LINKED_MISSING_VISIBILITY_CHANNEL, (event, input: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    if (typeof input !== "boolean") return;
    showMissingLinkedFiles = input;
    workerClient?.publishShowMissingLinkedFiles(input);
    setApplicationMenuCommandChecked("library.show-missing-linked", input);
  });

  ipcMain.handle(APPLICATION_MENU_ITEM_STATE_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) {
      return;
    }
    const record = input as { command?: unknown; enabled?: unknown; label?: unknown } | null;
    if (record === null || typeof record !== "object") return;
    if (typeof record.command !== "string") return;
    if (typeof record.enabled === "boolean") {
      setApplicationMenuCommandEnabled(record.command, record.enabled);
    }
    if (typeof record.label === "string" && record.label.length > 0 && record.label.length <= 200) {
      setApplicationMenuCommandLabel(record.command, record.label);
    }
  });

  ipcMain.on(ACTIVE_CONTEXT_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) {
      logger?.info("ipc.active-context", "Rejected active-context update.", {
        code: "unauthorized_sender",
      });
      return;
    }
    const parsed = tryParseActiveContext(input);
    if (!parsed.ok) {
      logger?.info("ipc.active-context", "Dropped malformed active-context update.", {
        code: parsed.code,
        issuePaths: parsed.issuePaths,
      });
      return;
    }
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
    if (windowId !== undefined) {
      windowRouter.setContext(windowId, parsed.context);
      focusedContexts.set(windowId, parsed.context);
      if (parsed.context.libraryId) {
        lastExtensionTargetWindowId = windowId;
      }
      if (
        extensionBrowseFoldersStorePath &&
        parsed.context.libraryId &&
        parsed.context.selectedFolderId
      ) {
        recordExtensionBrowseFolder(
          extensionBrowseFoldersStorePath,
          parsed.context.libraryId,
          parsed.context.selectedFolderId,
        );
      }
    }
  });

  ipcMain.on(BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) return;
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    workspace.setWindowBrowseShortcutsEnabled(event.sender.id, enabled);
  });

  ipcMain.on(APPLICATION_SHORTCUTS_ENABLED_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender) || event.senderFrame !== event.sender.mainFrame) return;
    const enabled =
      typeof input === "object" &&
      input !== null &&
      "enabled" in input &&
      Boolean((input as { enabled?: unknown }).enabled);
    const fullscreenOnly = typeof input === 'object' && input !== null && 'fullscreenOnly' in input
      && (input as { fullscreenOnly?: unknown }).fullscreenOnly === true;
    workspace.setWindowApplicationShortcutsEnabled(event.sender.id, enabled, fullscreenOnly);
  });

  ipcMain.on(DESKTOP_STATE_SYNC_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) return;
    const owner = windowRouter.windowForSender(event.sender);
    if (owner) desktopUserStateStore.setForWindowFromRenderer(owner.id, input);
  });

  ipcMain.on(VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL, (event, input: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) return;
    const active =
      typeof input === "object" &&
      input !== null &&
      "active" in input &&
      (input as { active?: unknown }).active === true;
    if (active) viewerEscapeActiveContents.add(event.sender.id);
    else viewerEscapeActiveContents.delete(event.sender.id);
  });

  ipcMain.on(VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL, (event, input: unknown) => {
    const scope = typeof input === "object" && input !== null && "scope" in input
      && (input as { scope?: unknown }).scope === "viewer.audio"
      ? "viewer.audio"
      : "viewer.video";
    const active =
      typeof input === "object" &&
      input !== null &&
      "active" in input &&
      Boolean((input as { active?: unknown }).active);
    setViewerVideoShortcutCaptureActive(
      event.sender,
      active,
      readShortcutBindingsSnapshot(),
      scope,
    );
  });

  ipcMain.on(PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL, (event, payload: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) {
      logger?.info('ipc.plugin-input-capture', 'Rejected input capture event.', {
        code: 'unauthorized_sender',
      });
      return;
    }
    const parsed = parsePluginInputCapturePublishPayload(payload);
    if (parsed === null) return;
    const result = pluginInputCaptureBroker?.publish(parsed);
    if (result === 'queued') schedulePluginInputCaptureFlush();
    if (result === 'released') publishPluginInputCaptureSessionsToRenderer();
  });

  ipcMain.on(PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL, (event, payload: unknown) => {
    if (!windowRouter.windowForSender(event.sender)) {
      logger?.info('ipc.plugin-input-capture', 'Rejected system modal seam.', {
        code: 'unauthorized_sender',
      });
      return;
    }
    const parsed = parsePluginInputCaptureSystemModalPayload(payload);
    if (parsed === null) return;
    pluginInputCaptureBroker?.setSystemModalActive(parsed.active);
  });

  // Install before the first window so macOS does not keep Electron's default
  // View→Zoom accelerators that steal Cmd+=/-/0 (WorldlineBox-46i9).
  // Windows: hides menu bar for frameless shell (WorldlineBox-znex).
  installCurrentApplicationMenu();

  registerMultiWindowIpc(workspaceContext, workspace, desktopUserStateStore);
  workspace.installOsShellJumpEntries();
  setApplicationMenuNewWindowFallback(() => { void workspace.openCascadedWorkspaceWindow(); });
  registerWindowControls({
    isAuthorizedSender: sender => isAuthorizedWindowSender(workspaceContext, sender),
    getVisibleWindowCount: () => getVisibleWorkspaceWindows(workspaceContext).length,
    getMainWindow: () => mainWindow,
    logger,
  });

  const startupPreferences = readStartupPreferences(startupPreferencesPath());
  if (startupPreferences.openAtLogin) {
    try {
      applyStartupLoginItem({
        platform: process.platform,
        packaged: app.isPackaged,
        e2e: process.env.WORLDLINEBOX_E2E === "1",
        preferences: startupPreferences,
        setLoginItemSettings: (settings) => {
          app.setLoginItemSettings({
            openAtLogin: settings.openAtLogin,
            ...(settings.args === undefined ? {} : { args: [...settings.args] }),
            ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
          });
        },
      });
    } catch (error) {
      logger?.error("startup.login-item", error);
    }
  }

  startupWindow?.set("interface", "装载应用界面，随后连接本地内容");
  await workspace.createMainWindow();
  if (mainWindow) prestartLibraryWorkerAfterWindowShown(mainWindow, {
    isClosing: () => applicationClosing,
    start: () => activeWorkerClient.start(),
    report: error => logger?.error('worker.prestart', error),
  });
  try {
    await embeddedMcpServer?.initialize();
  } catch (error) {
    logger?.error('mcp.server.initialize', error);
  }
  windowsTray = createWindowsTray({
    getMainWindow: () => startupWindow?.isOpen() ? undefined : mainWindow,
    onQuit: () => app.quit(),
    onStopRecording: () => captureToolsService?.stopRecording(),
    locale: appLocale,
  });

  extensionBrowseFoldersStorePath = path.join(
    app.getPath("userData"),
    "extension-recent-browse-folders.json",
  );

  try {
    segmentedMediaTransferManager = new SegmentedMediaTransferManager(
      app.getPath("temp"),
      {
        resolveTarget: async (request) => {
          const routing = getExtensionSaveRouting();
          const context = routing.context;
          if (!context) return undefined;
          const targetFolderId = request.targetCollectionId
            ? undefined
            : request.targetFolderId !== undefined
              ? request.targetFolderId ?? undefined
              : context.selectedFolderId;
          return {
            libraryId: context.libraryId,
            ...(targetFolderId === undefined ? {} : { targetFolderId }),
            ...(request.targetCollectionId === undefined
              ? {}
              : { targetCollectionId: request.targetCollectionId }),
            targetWindowId: routing.targetWindowId,
          };
        },
        commit: commitSegmentedMediaTransfer,
        cancelCommit: cancelSegmentedMediaWorkerTransfer,
      },
    );
    await segmentedMediaTransferManager.initialize();
  } catch (error) {
    segmentedMediaTransferManager = undefined;
    logger?.error("extension-server.segmented-media.initialize", error);
  }

  // Start the browser-extension HTTP server on 127.0.0.1.
  try {
    await reapExtensionUploadStaging(uploadStagingRoot, error => logger?.error('extension-server.stale-upload', error));
    extensionServer = await createExtensionServer({
      port: 19876,
      uploadStagingRoot,
      segmentedMediaTransferManager,
      onListFolders: handleListFolders,
      onListCollections: handleListCollections,
      onSaveIntent: handleSaveIntent,
      onSaveOnline: handleSaveOnlineIntent,
      onSaveUpload: handleSaveUpload,
      onError: (err) => logger?.error("extension-server", err),
    });
    logger?.info(
      "extension-server",
      `Browser extension server started on port ${extensionServer.port}.`,
    );
  } catch (error) {
    logger?.error("extension-server", error);
    // Extension server failure is non-fatal; the app continues without it.
  }

  initializePreviewCache();

  startupComplete = true;
}

// WorldlineBox-tluf: must run before app ready — the macOS application menu's
// first item always displays the application name, and a ready-late
// setName is too late for it (dev otherwise shows "Electron").
app.setName("WorldlineBox");

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("browser-window-created", (_event, window) => {
    applyWindowsTaskbarIcon(window);
    suppressWindowDuringUpdateHandoff(window);
  });

  app.on("second-instance", handleSecondInstance);

  app
    .whenReady()
    .then(startApplication)
    .catch((error: unknown) => {
      // Closing a newly created window can interrupt its still-pending initial
      // navigation. The authorized shutdown must not open a blocking error box.
      if (applicationClosing) return;
      logger?.error("main.startup", error);
      dialog.showErrorBox(
        "WorldlineBox could not start",
        toPublicError(error).message,
      );
      app.quit();
    });

  app.on("activate", () => {
    if (!shouldHandleSecondaryLaunch({ updateHandoff, applicationQuitting })) return;
    if (!startupComplete) return;
    if (BrowserWindow.getAllWindows().length === 0) void workspace.createMainWindow();
    else focusMainWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    void embeddingTestIndex?.close().catch((error) => {
      logger?.error('embedding.local-index.close', error, { reason: 'application-quit' });
    });
    void embeddingHttpIndex?.close().catch((error) => {
      logger?.error('embedding.http-index.close', error, { reason: 'application-quit' });
    });
    void cleanupAllExternalSources();
    syncAutoScheduler?.stop();
    syncAutoScheduler = undefined;
    windowsTray?.destroy();
    windowsTray = undefined;
  });

  app.on("before-quit", (event) => {
    applicationClosing = true;
    workspace.flushMultiWindowSessionForQuit();
    applicationQuitting = true;
    aiQueueScheduler.clearAll();
    criticalConfirmationWindowManager?.dispose();
    criticalConfirmationWindowManager = undefined;
    criticalConfirmationBroker?.dispose();
    criticalConfirmationBroker = undefined;
    mcpScriptApprovalBroker?.dispose();
    mcpScriptApprovalBroker = undefined;
    if (quitAfterShutdown || (!workerClient && !embeddingTestIndex && !embeddingHttpIndex && !globalEmbeddingService && !embeddingDeviceCapability && !vcpEmbeddingGateway && !browserService && !captureToolsService && !dshLauncher && !musicService && !botService && !creatingBotService && !botDataCleanup && !localSpeechService && !closeGlobalNetwork && !onlineEmbedHost)) return;
    event.preventDefault();
    if (applicationShutdownPromise) return;

    // Slice E: fail in-flight model thumbnail renders and destroy the window.
    offscreenThumbnailRenderer?.dispose();
    offscreenThumbnailRenderer = undefined;

    pluginActivationCoordinator?.dispose('supervisor-shutdown');

    // Close loopback listeners before the worker drain so an update handoff
    // does not keep a port open while the installer starts the next process.
    const mcpClose = releaseLoopbackListeners();
    // Stop model processes before app.exit(), which bypasses will-quit.
    applicationShutdownPromise = (async (): Promise<void> => {
      await botDataCleanup?.close().catch(error => logger?.error('companion-bot.data-cleanup.shutdown', error));
      await localSpeechService?.close().catch(error => logger?.error('local-speech.shutdown', error));
      // A fresh profile can still be unpacking DSH while companion memory waits for it.
      // Cancel that operation before draining its waiters, leaving running Hosts available for cleanup.
      await dshLauncher?.cancelBundledPreparation().catch(error => logger?.error('dsh.bundle.shutdown', error));
      // Fence/requeue bot events and stop its streams before closing the shared DSH Host.
      try { await (creatingBotService ? creatingBotService.then(service => service.shutdown(), () => undefined) : botService?.shutdown()); }
      catch (error) { logger?.error('companion-bot.shutdown', error); }
      const results = await Promise.allSettled([
        mcpClose,
        embeddingTestIndex?.close(),
        embeddingHttpIndex?.close(),
        browserService?.shutdown(),
        dshLauncher?.shutdown(),
        musicService?.flush(),
        captureToolsService?.shutdown(),
        globalEmbeddingService?.close(),
        vcpEmbeddingGateway?.close(),
        embeddingDeviceCapability?.close(),
        onlineEmbedHost?.close(),
      ]);
      for (const [index, result] of results.entries()) {
        if (result.status !== "rejected") continue;
        const source = ["automation.mcp.close", "embedding.local-index.close", "embedding.http-index.close", "browser.shutdown", "dsh.shutdown", "music.flush", "capture-tools.shutdown", "embedding.global.close", "embedding.gateway.close", "embedding.device.close"][index]
          ?? "application.shutdown.close";
        logger?.error(source, result.reason, { reason: "application-quit" });
      }
      try {
        await workerClient?.shutdown();
      } catch (error) {
        logger?.error("library.worker.shutdown", error, { reason: "application-quit" });
      }
      // Keep the relay alive while managed processes drain, then release its
      // ephemeral listener and global page subscriptions before exiting.
      disposeGlobalNetworkIpc?.(); disposeGlobalNetworkIpc = undefined;
      try { await closeGlobalNetwork?.(); }
      catch (error) { logger?.error('network.shutdown', error); }
      closeGlobalNetwork = undefined;
      quitAfterShutdown = true;
      // The first app.quit() is intentionally intercepted above while owned
      // processes and the Worker drain. app.exit() then completes that quit.
      app.exit(0);
    })();
    void applicationShutdownPromise.catch((error: unknown) => {
      logger?.error("application.shutdown", error);
      quitAfterShutdown = true;
      app.exit(0);
    });
  });
}
