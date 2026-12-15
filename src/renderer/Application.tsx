import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ApplicationShell, type ApplicationShellState } from './ApplicationShell';
import { ContextMenuProvider } from './context-menu';
import { MusicProvider } from './music/MusicProvider';
import { ThemeBackground } from './theme/AnimatedBackground';
import { HoverTipHost } from './hover-tip';
import { EditTextContextMenuHost } from './edit-text-context-menu';
import { WindowsWindowControls } from './WindowsWindowControls';
import { WindowEdgeResizeHandles } from './WindowEdgeResizeHandles';
import { usesWindowsStyleShell } from './renderer-platform';
import { useT } from './i18n';
import type { AssetManagerHandle } from './App';
import type { AppSettingsCategoryId } from './app-settings-sections';
import { WORLDLINEBOX_VERSION } from './main-menu-items';
import { FastAppSettings } from './FastAppSettings';
import { McpScriptApprovalDialog } from './McpScriptApprovalDialog';
import { DshApprovalHost } from './launcher/DshApprovalDialog';
import { useMcpScriptApproval } from './use-mcp-script-approval';
import { useDialogFocusTrap } from './use-dialog-focus-trap';
import { createShellPortal } from './ui/ShellStyleScope';
import type { WorldlineBoxDshLauncherApi } from '../shared/dsh-launcher';
import type { WorldlineBoxApplicationNetworkApi } from '../shared/application-network';
import type { WorldlineBoxMusicApi } from '../shared/music';
import type { WorldlineBoxShellApi } from '../shared/external-url';
import type { BrowserRequest, WorldlineBoxBrowserApi } from '../shared/browser';
import type { BrowserPageContext } from '../shared/browser-page-context';
import type { CaptureToolTask, WorldlineBoxCaptureToolsApi } from '../shared/capture-tools';
import { CaptureToolsToolbar } from './CaptureToolsToolbar';
import { useApplicationModuleShortcuts } from './use-application-module-shortcuts';
import type { WorldlineBoxLibraryApi } from '../shared/library-api';
import type { ExtensionSaveCompletedEvent } from '../shared/protocol/responses';
import type { WorldlineBoxBotApi } from '../shared/companion-bot';
import type { CallPetApi } from '../shared/companion-call-window';
import type { BotPresenceResume, WorldlineBoxBotMediaApi } from '../shared/companion-bot-media';
import { deferredFeature } from './deferred-feature';
import { featureLoader } from './feature-loader';
import './feature-loading.css';

const launcherFeature = featureLoader(() => import('./launcher/DshLauncher').then(module => ({ default: module.DshLauncher })));
const browserFeature = featureLoader(() => import('./browser/BrowserPage').then(module => ({ default: module.BrowserPage })));
const companionsFeature = featureLoader(() => import('./companion-bot/BotWorkspace').then(module => ({ default: module.BotWorkspace })));
const ReleaseNotes = lazy(() => import('./ReleaseNotesDialog').then(module => ({ default: module.ReleaseNotesDialog })));
const assetsFeature = featureLoader(() => import('./App').then(module => ({ default: module.AssetManager })));
const networkFeature = featureLoader(() => import('./network/ApplicationNetworkPage').then(module => ({ default: module.ApplicationNetworkPage })));
const Launcher = deferredFeature(launcherFeature.load);
const Browser = deferredFeature(browserFeature.load);
const Companions = deferredFeature(companionsFeature.load);
const Network = deferredFeature(networkFeature.load);
const Assets = lazy(assetsFeature.load);
const api = (window as Window & { worldlinebox?: { dshLauncher?: WorldlineBoxDshLauncherApi; companionCallPet?: CallPetApi;
  captureTools?: WorldlineBoxCaptureToolsApi; network?: WorldlineBoxApplicationNetworkApi; companionBot?: WorldlineBoxBotApi; companionBotMedia?: WorldlineBoxBotMediaApi; music?: WorldlineBoxMusicApi; shell?: WorldlineBoxShellApi; browser?: WorldlineBoxBrowserApi; library?: WorldlineBoxLibraryApi } }).worldlinebox;

function FeatureLoading() {
  return <div className="feature-loading" role="status"><span className="feature-loading-dot" aria-hidden="true" />正在打开…</div>;
}

type AssetSettingsRequest = { category: AppSettingsCategoryId; expandPlugins?: boolean } | { log: true };
function openAssetSettings(handle: AssetManagerHandle, request: AssetSettingsRequest) {
  if ('log' in request) handle.openAppLog();
  else handle.openSettings(request.category, request.expandPlugins);
}

const ignoreShellChange = () => undefined;

// Floating asset windows share the library worker but do not mount a second
// launcher, browser, music player, capture toolbar or companion session.
export function AssetWindow() {
  const [notes, setNotes] = useState(false);
  return <ContextMenuProvider>
    <div className="application-root asset-window">
      <ThemeBackground /><HoverTipHost /><EditTextContextMenuHost />
      {usesWindowsStyleShell(navigator.userAgent) ? <><WindowsWindowControls shell={api?.shell} /><WindowEdgeResizeHandles shell={api?.shell} /></> : null}
      <Suspense fallback={<FeatureLoading />}>
        <Assets isModuleActive settingsRef={null} onShellStateChange={ignoreShellChange} onOpenReleaseNotes={() => setNotes(true)} />
        {notes && <ReleaseNotes open currentVersion={WORLDLINEBOX_VERSION} openedAfterUpdate={false} onClose={() => setNotes(false)} />}
      </Suspense>
    </div>
  </ContextMenuProvider>;
}

import { useOptionalTheme } from './theme/ThemeProvider';

/** The navigation shell has no dependency on asset editors, 3D or partner views. */
export function App({ showStartupReleaseNotes = false }: { showStartupReleaseNotes?: boolean }) {
  const theme = useOptionalTheme();
  useEffect(()=>api?.companionBot?.onEvent?.(event=>{
    if (event.type!=='box-appearance' || !theme) return;
    const {requestId,patch}=event;
    let error:string|undefined;
    try {
      if (patch.backgroundMotion!==undefined && !theme.setBackgroundMotion(patch.backgroundMotion)) throw Error('未能保存动态背景设置。');
      if (patch.theme) theme.setTheme(patch.theme);
      if (patch.accent) theme.setThemeAccent(patch.accent);
    } catch(reason){ error=String(reason).slice(0,500); }
    void api?.companionBot?.request({type:'box.appearance.result',requestId,error,settings:{
      theme:theme.preference,accent:theme.themeAccentHex??undefined,backgroundMotion:theme.backgroundMotion,...patch
    }}).catch(()=>undefined);
  }),[theme]);
  const [releaseNotes, setReleaseNotes] = useState<'updated' | 'manual' | null>(showStartupReleaseNotes ? 'updated' : null);
  const openReleaseNotes = useCallback(() => setReleaseNotes('manual'), []);
  const closeReleaseNotes = useCallback(() => setReleaseNotes(null), []);
  const t = useT();
  const [activeModuleId, activate] = useState('dsh');
  // A reply from a previous navigation must not take focus from a newer choice.
  const navigation = useRef(0);
  const setActiveModuleId = useCallback((id: string) => {
    navigation.current++;
    activate(id);
  }, []);
  const [presenceResume, setPresenceResume] = useState<BotPresenceResume>();
  const consumeResume = useCallback(() => setPresenceResume(undefined), []);
  useEffect(() => {
    if (!api?.companionCallPet?.supported) return;
    let live = true;
    void api.companionBot?.request({ type: 'presence.resume.get' }).then(result => {
      const saved = result.presenceResume;
      // Older profiles saved energy alone when quitting from a call. Restore
      // those to a floating avatar without navigating or opening a video chat.
      if (live && saved) setPresenceResume({ ...saved, petMode: saved.petMode ?? 'compact' });
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const [companionsOpened, setCompanionsOpened] = useState(false);
  if (activeModuleId === 'companions' && !companionsOpened) setCompanionsOpened(true);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [notificationTarget, setNotificationTarget] = useState<{ room: string }>();
  const clearTarget = useCallback(() => setNotificationTarget(undefined), []);
  const [desktopPet, setDesktopPet] = useState(false);
  const [browserContext, setBrowserContext] = useState<BrowserPageContext>();
  useEffect(() => api?.browser?.onCompanionRequest?.(context => { setBrowserContext(context); setActiveModuleId('companions'); }), [setActiveModuleId]);
  useApplicationModuleShortcuts(api?.shell, activeModuleId !== 'assets');
  const [toolError, setToolError] = useState('');
  const openBrowser = useCallback(async (request: Extract<BrowserRequest, { type: 'tab.new' | 'tab.select' }>) => {
    const intent = ++navigation.current;
    if (!api?.browser) { setToolError(t('appNavigation.browserUnavailable')); return; }
    try {
      const result = await api.browser.request(request);
      if (intent !== navigation.current) return;
      if (!result.ok) { setToolError(result.error); return; }
      setToolError('');
      setActiveModuleId('browser');
    } catch {
      if (intent === navigation.current) setToolError(t('appNavigation.browserFailed'));
    }
  }, [setActiveModuleId, t]);
  const openAttachedBrowser = useCallback((id: string) => {
    void openBrowser({ type: 'tab.select', id });
  }, [openBrowser]);
  const openTool = useCallback((task: CaptureToolTask, source?: 'browser') => {
    void api?.captureTools?.request({ type: 'open', task, includeSource: false, ...(source ? { source } : {}) }).then(result => setToolError(result.ok ? '' : result.error)).catch(() => setToolError('无法打开屏幕工具，请重试。'));
  }, []);
  const mcpScriptApproval = useMcpScriptApproval(api?.shell);
  useDialogFocusTrap(mcpScriptApproval.request !== null, mcpScriptApproval.request?.requestId);
  const assetManagerRef = useRef<AssetManagerHandle>(null);
  const pendingSettings = useRef<AssetSettingsRequest>(undefined);
  const [settingsRequest, setSettingsRequest] = useState<AssetSettingsRequest>();
  const [fastSettings, setFastSettings] = useState<AppSettingsCategoryId>();
  const pendingExtensionSave = useRef<ExtensionSaveCompletedEvent | null>(null);
  const [settingsController, setSettingsController] = useState<'idle' | 'opening' | 'open'>('idle');
  const [shellState, setShellState] = useState<ApplicationShellState>({ settingsOpen: false, settingsDisabled: false });
  useEffect(() => {
    const bot = api?.companionBot;
    let received = false;
    const unsubscribe = bot?.onInbox?.(event => {
      received = true; setUnread(event.counts);
      if (event.openRoom) {
        pendingSettings.current = undefined;
        setFastSettings(undefined); setSettingsRequest(undefined);
        setSettingsController(current => current === 'opening' ? 'idle' : current);
        assetManagerRef.current?.closeSettings?.();
        setActiveModuleId('companions'); setNotificationTarget({ room: event.openRoom });
      }
    });
    void bot?.inbox?.().then(counts => { if (!received) setUnread(counts); }).catch(() => undefined);
    return () => { received = true; unsubscribe?.(); };
  }, [setActiveModuleId]);
  const attachAssetManager = useCallback((handle: AssetManagerHandle | null) => {
    assetManagerRef.current = handle;
    if (handle && pendingSettings.current) {
      const request = pendingSettings.current;
      pendingSettings.current = undefined;
      openAssetSettings(handle, request);
    }
    if (handle && pendingExtensionSave.current) {
      handle.revealExtensionSave(pendingExtensionSave.current);
      pendingExtensionSave.current = null;
    }
  }, []);
  useEffect(() => api?.library?.onExtensionSaveCompleted((event) => {
    // The retained Assets view pauses effects while another module is active.
    // Retain the reveal until its lazy view and library state have resumed.
    if (assetManagerRef.current) {
      assetManagerRef.current.revealExtensionSave(event);
    } else {
      pendingExtensionSave.current = event;
    }
    setActiveModuleId('assets');
  }), [setActiveModuleId]);
  useEffect(() => api?.browser?.onCaptureOpenAssets(() => setActiveModuleId('assets')), [setActiveModuleId]);
  const reportShellState = useCallback((state: ApplicationShellState) => {
    setShellState(state);
    if (state.settingsOpen) setFastSettings(undefined);
    setSettingsController(current => state.settingsOpen ? 'open' : current === 'open' ? 'idle' : current);
  }, []);
  const closeFastSettings = useCallback(() => {
    pendingSettings.current = undefined;
    setSettingsRequest(undefined); setFastSettings(undefined);
    setSettingsController(current => current === 'opening' ? 'idle' : current);
    assetManagerRef.current?.closeSettings?.();
  }, []);
  const openSettings = useCallback((category: AppSettingsCategoryId = 'general') => {
    navigation.current++;
    if (shellState.settingsOpen && assetManagerRef.current) {
      assetManagerRef.current.openSettings(category);
      return;
    }
    pendingSettings.current = undefined;
    setFastSettings(category);
    if (category === 'general' || category === 'music') {
      setSettingsRequest(undefined);
      setSettingsController(current => current === 'opening' ? 'idle' : current);
      return;
    }
    setSettingsRequest({ category });
  }, [shellState.settingsOpen]);
  useEffect(() => {
    if (!settingsRequest) return;
    // Paint settings chrome before activating the asset manager on the cold path.
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      task = setTimeout(() => {
        const handle = assetManagerRef.current;
        setSettingsController('opening');
        if (handle) openAssetSettings(handle, settingsRequest);
        else pendingSettings.current = settingsRequest;
        setSettingsRequest(undefined);
      }, 0);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(task); };
  }, [settingsRequest]);
  const settingsVisible = !!fastSettings || shellState.settingsOpen || settingsController !== 'idle';
  const openCompanionUrl = useCallback((url: string) => {
    try {
      const address = new URL(url);
      if (['https:', 'http:'].includes(address.protocol) && !address.username && !address.password && address.href.length <= 8192) {
        void openBrowser({ type: 'tab.new', url: address.href, background: false });
        return;
      }
    } catch { /* malformed URL */ }
    navigation.current++;
    setToolError(t('appNavigation.invalidLink'));
  }, [openBrowser, t]);
  return <ContextMenuProvider><MusicProvider api={api?.music}>
    <div className="application-root"><ThemeBackground /><HoverTipHost /><EditTextContextMenuHost />
      {usesWindowsStyleShell(navigator.userAgent) ? <><WindowsWindowControls shell={api?.shell} /><WindowEdgeResizeHandles shell={api?.shell} /></> : null}
      {toolError ? <div className="application-tool-error" role="alert">{toolError}<button type="button" onClick={() => setToolError('')} aria-label={t('common.close')}>×</button></div> : null}
      <ApplicationShell activeModuleId={activeModuleId} onSelectModule={setActiveModuleId} onOpenSettings={() => openSettings()}
        tools={api?.captureTools ? <CaptureToolsToolbar onOpen={openTool} onError={setToolError} nativeMenu={activeModuleId === 'browser' && !settingsVisible ? api.captureTools : undefined} /> : null}
        settingsOpen={settingsVisible} settingsDisabled={activeModuleId === 'assets' && shellState.settingsDisabled}
        modules={[
          { id: 'dsh', preload: launcherFeature.preload, label: t('appNavigation.launcher'), icon: 'box', content: <Launcher api={api?.dshLauncher} onOpenModelSettings={() => openSettings('ai')} /> },
          { id: 'companions', badge: Object.values(unread).reduce((sum, count) => sum + count, 0), keepEffectsActive: desktopPet || !!presenceResume?.petMode || companionsOpened && !!api?.companionBot?.onPushToTalk, preload: companionsFeature.preload, label: t('appNavigation.companions'), icon: 'users', content: <Companions presenceResume={presenceResume} onResumeConsumed={consumeResume} unread={unread} notificationTarget={notificationTarget} clearTarget={clearTarget} covered={settingsVisible} api={api?.companionBot} mediaApi={api?.companionBotMedia} launcherApi={api?.dshLauncher} browserApi={api?.browser} browserContext={browserContext} onOpenBrowserContext={openAttachedBrowser} onOpenLauncher={() => setActiveModuleId('dsh')} onOpenSettings={() => openSettings('ai')} revealAppLog={api?.shell?.revealAppLog} onOpenUrl={openCompanionUrl} onDesktopPetChange={setDesktopPet} isActive={activeModuleId === 'companions'} /> },
          { id: 'assets', preload: assetsFeature.preload, label: t('appNavigation.assets'), icon: 'grid', keepEffectsActive: settingsController !== 'idle', content: <Suspense fallback={<FeatureLoading />}><Assets onOpenNetwork={() => setActiveModuleId('network')} onOpenReleaseNotes={openReleaseNotes} settingsRef={attachAssetManager} onShellStateChange={reportShellState} isModuleActive={activeModuleId === 'assets'} /></Suspense> },
          { id: 'browser', preload: browserFeature.preload, label: t('appNavigation.browser'), icon: 'globe', content: <Browser api={api?.browser} active={activeModuleId === 'browser' && !settingsVisible} onScreenshot={() => openTool('screenshot')} onOpenAssets={() => setActiveModuleId('assets')} onOpenNetwork={() => setActiveModuleId('network')} /> },
          { id: 'network', preload: networkFeature.preload, label: t('appNavigation.network'), icon: 'network', content: <Network api={api?.network} /> },
        ]} />
      {releaseNotes && createShellPortal(
        <div className="application-global-dialogs"><Suspense fallback={null}>
          <ReleaseNotes open onClose={closeReleaseNotes} currentVersion={WORLDLINEBOX_VERSION} openedAfterUpdate={releaseNotes === 'updated'} />
        </Suspense></div>, document.body)}
      {fastSettings && createShellPortal(<div className="application-global-dialogs"><FastAppSettings
        category={fastSettings} select={openSettings} close={closeFastSettings}
        openNetwork={() => { closeFastSettings(); setActiveModuleId('network'); }}
        openPlugins={() => { setFastSettings('plugins'); setSettingsRequest({ category: 'plugins', expandPlugins: true }); }}
        openLog={() => setSettingsRequest({ log: true })}
        openExtensionReleases={() => { void api?.shell?.openExternalUrl('https://github.com/dolag233/WorldlineBox-Extension/releases/latest'); }}
      /></div>, document.body)}
      <DshApprovalHost api={api?.dshLauncher} paused={!!mcpScriptApproval.request} />
      {mcpScriptApproval.request && createShellPortal(
        <div className="application-global-dialogs">
          <McpScriptApprovalDialog request={mcpScriptApproval.request} onDecide={mcpScriptApproval.decide} />
        </div>, document.body)}
    </div>
  </MusicProvider></ContextMenuProvider>;
}
