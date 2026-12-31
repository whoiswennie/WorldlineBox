import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { BrowserHistory, BrowserRequest, BrowserState, WorldlineBoxBrowserApi } from '../../shared/browser';
import type { BrowserCaptureRequest, BrowserCaptureState } from '../../shared/browser-capture';
import { Icon, type IconName } from '../Icons';
import { Button, Select, TextField } from '../ui';
import { useT } from '../i18n';
import { formatBytes } from '../format-file-meta';
import { BrowserBookmarks, SiteMark } from './BrowserBookmarks';
import { BrowserDownloadRecords } from './BrowserDownloadRecords';
import { BrowserMorePanel } from './BrowserMorePanel';
import { BrowserLoadFailure } from './BrowserLoadFailure';
import { BrowserTabStrip } from './BrowserTabStrip';
import { BrowserCompanionStatus } from './BrowserCompanionStatus';
import { BrowserPageImage } from './BrowserPageImage';
import { browserTabShortcut } from '../../shared/browser-shortcuts';
import { BrowserStartPage } from './BrowserStartPage';
import type { BrowserAiRequest } from '../../shared/browser-ai';
import { getShortcutRuntimePlatform } from '../shortcut-runtime';
import './browser.css';
import './browser-ai.css';

type Panel = 'bookmarks' | 'history' | 'downloads' | 'settings' | 'more' | 'capture' | 'ai';
const BrowserCapturePanel = lazy(() => import('./BrowserCapturePanel').then(module => ({ default: module.BrowserCapturePanel })));
const BrowserAiPanel = lazy(() => import('./BrowserAiPanel').then(module => ({ default: module.BrowserAiPanel })));
const BrowserAiSettings = lazy(() => import('./BrowserAiSettings').then(module => ({ default: module.BrowserAiSettings })));

function BrowserPermissionPrompt({ permission, respond }: {
  permission: BrowserState['permissions'][number];
  respond(allow: boolean, remember: boolean): void;
}) {
  const t = useT();
  const [remember, setRemember] = useState(false);
  const key = 'browser.permission.' + permission.permission;
  const label = t(key, {});
  return <div className="browser-permission">
    <div><strong>{t('browser.permissionRequest')}</strong><p>{permission.origin} · {label === key ? permission.permission : label}</p></div>
    <label><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />{t('browser.remember')}</label>
    <Button onClick={() => respond(false, remember)}>{t('browser.deny')}</Button>
    <Button variant="primary" onClick={() => respond(true, remember)}>{t('browser.allow')}</Button>
  </div>;
}

export function BrowserPage({ api, active, onOpenNetwork, onOpenAssets, onScreenshot, windowControls }: { windowControls?: ReactNode; api?: WorldlineBoxBrowserApi; active: boolean; onOpenNetwork(): void; onOpenAssets?(): void; onScreenshot?(): void }) {
  const inComputer = !!windowControls;
  const t = useT(); const b = (key: string) => t('browser.' + key);
  const [snapshot, setSnapshot] = useState<{ browser?: BrowserState; capture?: BrowserCaptureState }>({});
  const state = snapshot.browser; const capture = snapshot.capture;
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [activationAttempt, setActivationAttempt] = useState(0);
  const [activationError, setActivationError] = useState('');
  const [panel, setPanel] = useState<Panel>(); const [location, setLocation] = useState('');
  const locationField = useRef<HTMLInputElement>(null); const locationEditing = useRef(false); const viewport = useRef<HTMLDivElement>(null);
  const lastAddressTab = useRef<string | undefined>(undefined);
  const [findOpen, setFindOpen] = useState(false); const [findText, setFindText] = useState(''); const findField = useRef<HTMLInputElement>(null);
  const [historyQuery, setHistoryQuery] = useState(''); const [history, setHistory] = useState<BrowserHistory[]>([]); const [historyOffset, setHistoryOffset] = useState(0); const [historyTotal, setHistoryTotal] = useState(0);
  const [preferences, setPreferences] = useState<BrowserState['preferences']>();
  const [clear, setClear] = useState({ cache: true, siteData: false, history: false, downloads: false }); const [clearScope, setClearScope] = useState('all'); const [busy, setBusy] = useState(false);
  const [aiWidth, setAiWidth] = useState(() => { try { return Math.min(800, Math.max(320, Number(localStorage.getItem('worldlinebox.browser.ai-width')) || 420)); } catch { return 420; } });
  const [aiDraft, setAiDraft] = useState('');
  const previouslyActive = useRef(active);
  const accept = useCallback((next: BrowserState) => setSnapshot(previous => previous.browser && next.revision < previous.browser.revision
    ? previous
    : { browser: next, capture: next.capture ?? previous.capture }), []);
  const setCapture = useCallback((next: BrowserCaptureState) => setSnapshot(previous => ({ ...previous, capture: next })), []);
  const run = useCallback(async (request: BrowserRequest) => {
    if (!api) return undefined;
    try { const response = await api.request(request); if (!response.ok) setError(response.error); else { if (response.state) accept(response.state); if (request.type !== 'layout') setError(''); } return response; }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return undefined; }
  }, [api, accept]);
  const runCapture = useCallback(async (request: BrowserCaptureRequest) => {
    if (!api) return undefined;
    try {
      const response = await api.capture(request);
      if (response.state) setCapture(response.state);
      setError(response.ok ? '' : response.error);
      return response;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return undefined;
    }
  }, [api, setCapture]);
  const tab = state?.tabs.find(item => item.id === state.activeTabId);
  // Home titles are placeholders stored by Main. Keep real document titles intact.
  const displayTab = (item: NonNullable<typeof tab>) => item.url === 'about:blank' && !item.nativeBlank && item.title === '新标签页'
    ? { ...item, title: b('newTabTitle') } : item;
  const currentUrl = tab?.url === 'about:blank' ? '' : tab?.url ?? '';
  const bookmarked = state?.bookmarks.find(item => item.url === tab?.url);
  useEffect(() => {
    const changedTab = lastAddressTab.current !== tab?.id; lastAddressTab.current = tab?.id;
    if (changedTab || !locationEditing.current) setLocation(currentUrl);
    if (changedTab && active && tab?.url === 'about:blank') locationField.current?.focus();
  }, [tab?.id, tab?.url, active, currentUrl]);
  useEffect(() => {
    if (!api) return;
    return api.onChanged(accept);
  }, [api, accept]);
  useEffect(() => {
    if (!api || !active) return;
    return api.onFocus(target => { if (target === 'address') { locationField.current?.focus(); locationField.current?.select(); } else { setFindOpen(true); requestAnimationFrame(() => findField.current?.focus()); } });
  }, [api, active]);
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.request({ type: 'activate' }).then(response => {
      if (!current) return;
      if (response.ok && response.state) accept(response.state);
      else if (!response.ok) setActivationError(response.error);
    }).catch(cause => { if (current) setActivationError(String(cause)); });
    return () => { current = false; };
  }, [api, accept, activationAttempt]);
  const ready = state !== undefined;
  useEffect(() => {
    const resumed = active && !previouslyActive.current;
    previouslyActive.current = active;
    if (!resumed || !api || !ready) return;
    let cancelled = false;
    void api.request({ type: 'state' }).then(response => { if (!cancelled && response.ok && response.state) accept(response.state); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [active, api, accept, ready]);
  useEffect(() => {
    if (!api || !ready || !viewport.current || !active) return;
    let previous = ''; let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame); frame = requestAnimationFrame(() => {
        const box = viewport.current?.getBoundingClientRect(); if (!box) return;
        const overlay = [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], .pc-owners[open]')].some(element =>
          !(inComputer && element.contains(viewport.current)) && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
        const visible = active && !overlay && box.width > 0 && box.height > 0;
        const bounds = { x: Math.max(0, Math.round(box.x)), y: Math.max(0, Math.round(box.y)), width: Math.max(0, Math.round(box.width)), height: Math.max(0, Math.round(box.height)) };
        const key = JSON.stringify({ visible, bounds }); if (key === previous) return; previous = key;
        void api.request({ type: 'layout', visible, bounds, ...(inComputer && {computer:true}) }).catch(() => undefined);
      });
    };
    const observer = new ResizeObserver(update); observer.observe(viewport.current);
    const menus = new MutationObserver(update); menus.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'role', 'open'] });
    // Dragging the app changes its position without resizing the native page.
    const desktopWindow = inComputer && viewport.current.closest('.bot-desktop-window');
    if (desktopWindow) menus.observe(desktopWindow, { attributes:true, attributeFilter:['style'] });
    window.addEventListener('resize', update); update();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); menus.disconnect(); window.removeEventListener('resize', update); void api.request({ type: 'layout', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }).catch(() => undefined); };
  }, [api, active, ready, inComputer]);
  useEffect(() => {
    if (panel !== 'history') return;
    let cancelled = false;
    const timer = setTimeout(() => { void run({ type: 'history', query: historyQuery, offset: historyOffset, limit: 50 }).then(result => {
      if (!cancelled && result?.ok) {
        const total = result.total ?? 0;
        const lastOffset = Math.max(0, Math.ceil(total / 50) - 1) * 50;
        setHistoryTotal(total);
        if (historyOffset > lastOffset) { setHistoryOffset(lastOffset); setHistory([]); }
        else setHistory(result.history ?? []);
      }
    }); }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [panel, historyQuery, historyOffset, state?.historyCount, run]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!active || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
      const request = browserTabShortcut(event.key, true, event.shiftKey, event.altKey, state?.tabs ?? [], state?.activeTabId);
      if (request) { event.preventDefault(); void run(request); return; }
      if (event.key.toLowerCase() === 'l') { event.preventDefault(); locationField.current?.focus(); locationField.current?.select(); }
      if (event.key.toLowerCase() === 't') { event.preventDefault(); void run({ type: event.shiftKey ? 'tab.restore' : 'tab.new' }); }
      if (event.key.toLowerCase() === 'w' && tab) { event.preventDefault(); void run({ type: 'tab.close', id: tab.id }); }
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); setFindOpen(true); requestAnimationFrame(() => findField.current?.focus()); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [active, run, tab, state?.tabs, state?.activeTabId]);
  const openPanel = (next: Panel) => {
    if (panel === next) return;
    setPanel(next); setNotice('');
    if (next === 'more' && panel !== 'settings') setPreferences(undefined);
    if (next === 'ai') void run({ type: 'state' });
    if (next === 'settings' && state) { if (panel !== 'more' || !preferences) setPreferences({ ...state.preferences }); void run({ type: 'data.info' }); }
    if (next === 'capture') void runCapture({ type: 'state' });
  };
  const togglePanel = (next: Panel) => { if (panel === next) setPanel(undefined); else openPanel(next); };
  const action = (value: Extract<BrowserRequest, { type: 'tab.action' }>['action']) => void run({ type: 'tab.action', action: value });
  const iconButton = (name: IconName, label: string, click: () => void, disabled = false, selected = false) => <Button aria-label={label} title={label} aria-pressed={selected || undefined} iconName={name} variant="quiet" size="sm" onClick={click} disabled={disabled} />;
  const canClear = Object.values(clear).some(Boolean) && (clearScope === 'all' || (clearScope === 'site' && !!tab?.url.startsWith('http')));
  const clearData = async () => {
    if (!canClear || busy) return;
    setBusy(true); setNotice('');
    try {
      const result = await run({ type: 'data.clear', ...clear, ...(clearScope === 'all' ? {} : { origin: tab?.url ?? '' }) });
      if (result?.ok) setNotice(b('cleared'));
    }
    finally { setBusy(false); }
  };
  const navigate = (url: string) => { locationEditing.current = false; setLocation(url); void run({ type: 'tab.navigate', text: url }); };
  const startAi = (mode: Extract<BrowserAiRequest, { type: 'ai.start' }>['mode'], query: string) => {
    if (!state?.activeTabId) return;
    if (mode === 'research' || mode === 'page' || mode === 'followup') setPanel('ai');
    void run({ type: 'ai.start', tabId: state.activeTabId, mode, query });
  };
  const captureLibrary = capture?.libraries.find(item => item.libraryId === (capture.target?.libraryId ?? capture.activeLibraryId));
  const captureReady = Boolean(capture?.connected && captureLibrary && !captureLibrary.readOnly);
  const menuOpen = panel === 'more' || panel === 'settings';
  const activeDownloads = state?.downloads.filter(item => item.status === 'progressing').length ?? 0;
  const panelIcon: Record<Panel, IconName> = { bookmarks: 'star', history: 'clock', downloads: 'download', settings: 'settings', more: 'sliders', capture: 'save', ai: 'sparkles' };
  return <section className="web-browser" data-web-browser data-computer-fullscreen={inComputer && state?.fullscreen || undefined} aria-label={b('title')}>
    {active && state?.pageImage && <BrowserPageImage key={state.pageImage.id} state={state.pageImage} run={run} />}
    <div className="browser-titlebar">
      <BrowserTabStrip tabs={state?.tabs.map(displayTab) ?? []} activeId={state?.activeTabId} activities={state?.companions?.activities}
        focuses={state?.companions?.focuses} showCompanionAvatars={state?.preferences.showCompanionAvatars} run={run} b={b} />
      {windowControls}
    </div>
    {state ? <BrowserCompanionStatus state={state} run={run} b={b} /> : null}
    <div className="browser-toolbar" aria-label={b('toolbar')}>
      <div className="browser-navigation" role="group" aria-label={b('navigation')}>
        {iconButton('chevron-left', b('back'), () => action('back'), !tab?.canGoBack)}
        {iconButton('chevron-right', b('forward'), () => action('forward'), !tab?.canGoForward)}
        {iconButton(tab?.loading ? 'stop' : 'refresh', b(tab?.loading ? 'stop' : 'reload'), () => action(tab?.loading ? 'stop' : 'reload'), !tab)}
        <span className="browser-home-action"><Button aria-label={b('home')} title={b('home')} variant="quiet" size="sm" onClick={() => action('home')} disabled={!tab}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 10 12 3l9 7v11h-6v-7H9v7H3Z" />
          </svg>
        </Button></span>
      </div>
      <form className="browser-address" onSubmit={event => { event.preventDefault(); if (tab && location.trim()) navigate(location.trim()); }}>
        <span title={currentUrl ? currentUrl.startsWith('https:') ? 'HTTPS' : 'HTTP' : undefined}>
          <Icon name={currentUrl && location === currentUrl ? 'globe' : 'search'} size={16} />
        </span>
        <input ref={locationField} aria-label={b('address')} autoComplete="off" spellCheck={false} disabled={!tab}
          value={location} placeholder={b('address')} maxLength={8192}
          onFocus={() => { locationEditing.current = true; }} onBlur={() => { locationEditing.current = false; }}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault(); setLocation(currentUrl); event.currentTarget.blur();
          }}
          onChange={event => setLocation(event.target.value)} />
        {!location ? <kbd aria-hidden="true">{getShortcutRuntimePlatform() === 'mac' ? '⌘ L' : 'Ctrl L'}</kbd>
          : location.trim() && location !== currentUrl ? <button type="submit" aria-label={b('go')} title={b('go')}>
            <Icon name="arrow-up-right" size={16} />
          </button> : null}
      </form>
      <div className="browser-toolbar-actions">
        <Button aria-label={b('capture')} aria-expanded={panel === 'capture'} aria-controls="browser-capture-panel" aria-pressed={panel === 'capture'} className="browser-capture-trigger" disabled={!api} iconName="save" onClick={() => togglePanel('capture')} size="sm" title={b('capture') + ' · ' + (captureReady ? captureLibrary?.displayName : b('captureNoLibrary'))} variant="quiet"><span className="browser-action-label">{b('captureShort')}</span></Button>
        <Button aria-label={b('ai')} aria-expanded={panel === 'ai'} aria-controls="browser-ai-panel" aria-pressed={panel === 'ai'} className="browser-ai-trigger" iconName="sparkles" disabled={!api} onClick={() => togglePanel('ai')} size="sm" title={b('ai')} variant="quiet"><span className="browser-action-label">{b('aiShort')}</span></Button>
        <div className="browser-personal-actions" role="group" aria-label={b('personalTools')}>
          <Button aria-label={b('bookmarks')} title={b('bookmarks')} aria-pressed={panel === 'bookmarks'} className={'browser-bookmarks-trigger' + (bookmarked ? ' has-bookmark' : '')} iconName="star" variant="quiet" size="sm" onClick={() => togglePanel('bookmarks')} />
          <Button aria-label={b('downloads')} title={b('downloads') + (activeDownloads ? ' · ' + activeDownloads : '')} aria-pressed={panel === 'downloads'} className="browser-downloads-trigger" iconName="download" variant="quiet" size="sm" onClick={() => togglePanel('downloads')}>{activeDownloads ? <span className="browser-download-count">{activeDownloads > 9 ? '9+' : activeDownloads}</span> : null}</Button>
          <span className="browser-history-action">{iconButton('clock', b('history'), () => togglePanel('history'), false, panel === 'history')}</span>
        </div>
        <Button aria-label={b('menu')} title={b('menu')} aria-pressed={menuOpen} aria-expanded={menuOpen} aria-controls="browser-menu-panel" className="browser-menu-trigger" variant="quiet" size="sm" onClick={() => menuOpen ? setPanel(undefined) : openPanel('more')}><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg></Button>
      </div>
    </div>
    {state?.bookmarks.length ? <nav className="browser-bookmark-bar" aria-label={b('bookmarkBar')}>{state.bookmarks.slice(0, 10).map(item => <button key={item.id} title={item.title + '\n' + item.url} onClick={() => navigate(item.url)}><SiteMark url={item.url} /><span>{item.title}</span></button>)}<Button aria-label={b('bookmarks')} title={b('bookmarks')} iconName="chevron-right" variant="quiet" size="sm" onClick={() => togglePanel('bookmarks')} /></nav> : null}
    {findOpen ? <div className="browser-find"><input ref={findField} aria-label={b('find')} value={findText} onChange={event => { setFindText(event.target.value); void run({ type: 'find', text: event.target.value }); }} onKeyDown={event => { if (event.key === 'Enter') void run({ type: 'find', text: findText, next: true, forward: !event.shiftKey }); if (event.key === 'Escape') { setFindOpen(false); void run({ type: 'find', text: '' }); } }} /><span>{state?.find ? state.find.activeMatchOrdinal + ' / ' + state.find.matches : ''}</span>{iconButton('chevron-left', b('previous'), () => void run({ type: 'find', text: findText, next: true, forward: false }))}{iconButton('chevron-right', b('next'), () => void run({ type: 'find', text: findText, next: true, forward: true }))}{iconButton('close', b('close'), () => { setFindOpen(false); void run({ type: 'find', text: '' }); })}</div> : null}
    {state?.permissions.map(permission => <BrowserPermissionPrompt key={permission.id} permission={permission}
      respond={(allow, remember) => void run({ type: 'permission', id: permission.id, allow, remember })} />)}
    {state?.signIn ? <div className="browser-sign-in" role="note"><Icon name="globe" size={18} /><div><strong>{b('signInTitle')}</strong><p>{b('signInHint')}</p></div><Button size="sm" onClick={() => void run({ type: 'tab.openExternal', source: 'signInSite' })}>{b(state.signIn.siteUrl ? 'openSignInSite' : 'openExternal')}</Button></div> : null}
    {!state && activationError ? <div className="browser-error" role="alert">{activationError}
      <Button iconName="refresh" onClick={() => { setActivationError(''); setActivationAttempt(value => value + 1); }}>{b('reload')}</Button>
    </div> : error || state?.error ? <div className="browser-error" role="alert">{error || state?.error}{iconButton('close', b('close'), () => setError(''))}</div> : null}
    <div className="browser-loading-track">{tab?.loading ? <div className="browser-load-indicator" role="progressbar" aria-label={b('loading')} /> : null}</div>
    <div className="browser-body"><div className="browser-viewport" ref={viewport} data-browser-viewport>{!state ? <p>{api && !activationError ? b('loading') : b('unavailable')}</p> : tab?.error ? <BrowserLoadFailure error={tab.error} onReload={() => action('reload')} onOpenNetwork={onOpenNetwork} /> : tab?.url === 'about:blank' && !tab.nativeBlank ? <BrowserStartPage key={tab.id} state={state} navigate={navigate} start={startAi} settings={() => openPanel('settings')} openPanel={openPanel}
      reset={async () => !!(await run({ type: 'page.results.reset', id: tab.id }))?.ok} /> : null}</div>
      {panel === 'ai' ? <div className="browser-ai-resizer" role="separator" aria-label={b('aiResize')} aria-orientation="vertical" aria-valuemin={300} aria-valuemax={900} aria-valuenow={Math.round(aiWidth)} tabIndex={0}
        onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setAiWidth(value => Math.min(900, Math.max(300, value + (event.key === 'ArrowLeft' ? 24 : -24)))); } }}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.dataset.startX = String(event.clientX); event.currentTarget.dataset.startWidth = String(aiWidth); }}
        onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const width = Math.max(300, Math.min(900, (event.currentTarget.parentElement?.clientWidth ?? 1200) - 320, Number(event.currentTarget.dataset.startWidth) + Number(event.currentTarget.dataset.startX) - event.clientX)); setAiWidth(width); }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); try { localStorage.setItem('worldlinebox.browser.ai-width', String(aiWidth)); } catch { /* Optional layout preference. */ } }} /> : null}
      {panel ? <aside className={'browser-panel browser-panel-' + panel + (menuOpen ? ' browser-menu-panel' : '') + (panel === 'capture' ? ' browser-capture-panel' : '')} style={panel === 'ai' ? { width: aiWidth } : undefined} id={menuOpen ? 'browser-menu-panel' : panel === 'capture' ? 'browser-capture-panel' : panel === 'ai' ? 'browser-ai-panel' : undefined} aria-label={b(menuOpen ? 'menu' : panel === 'capture' ? 'captureTitle' : panel)}>{panel !== 'ai' ? <header><div className="browser-panel-heading"><span><Icon name={menuOpen ? 'sliders' : panelIcon[panel]} size={18} /></span><h2>{b(menuOpen ? 'menu' : panel === 'capture' ? 'captureTitle' : panel)}</h2></div>{iconButton('close', b('close'), () => setPanel(undefined))}</header> : null}
        {menuOpen ? <div className="browser-menu-tabs" role="tablist" aria-label={b('menu')} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault(); const next = event.key === 'Home' ? 'more' : event.key === 'End' ? 'settings' : panel === 'more' ? 'settings' : 'more';
          openPanel(next); event.currentTarget.querySelector<HTMLButtonElement>('#browser-menu-tab-' + next)?.focus();
        }}>{(['more', 'settings'] as const).map(item => <button type="button" role="tab" key={item} id={'browser-menu-tab-' + item} aria-selected={panel === item} aria-controls="browser-menu-content" tabIndex={panel === item ? 0 : -1} onClick={() => openPanel(item)}><Icon name={item === 'more' ? 'sliders' : 'settings'} size={15} />{b(item === 'more' ? 'menuActions' : 'settings')}</button>)}</div> : null}
        <div className={menuOpen ? 'browser-menu-content' : 'browser-panel-content'} id={menuOpen ? 'browser-menu-content' : undefined} role={menuOpen ? 'tabpanel' : undefined} aria-labelledby={menuOpen ? 'browser-menu-tab-' + panel : undefined}>
        {panel === 'ai' && state ? <Suspense fallback={<p role="status">{b('loading')}</p>}><BrowserAiPanel state={state} run={run} settings={() => togglePanel('settings')} close={() => setPanel(undefined)} input={aiDraft} setInput={setAiDraft} /></Suspense> : null}
        {panel === 'settings' ? <Suspense fallback={<p role="status">{b('loading')}</p>}><BrowserAiSettings config={state?.ai?.config} run={run} /></Suspense> : null}
        {panel === 'capture' ? <Suspense fallback={<p role="status">{b('loading')}</p>}><BrowserCapturePanel capture={capture} run={runCapture} onOpenAssets={onOpenAssets} onScreenshot={onScreenshot} documentKey={tab ? JSON.stringify([tab.id, tab.url, tab.loading]) : ''} /></Suspense> : null}
        {panel === 'bookmarks' && state ? <BrowserBookmarks bookmarks={state.bookmarks} tab={tab} navigate={navigate} run={run} /> : null}
        {panel === 'history' ? <><TextField label={b('searchHistory')} maxLength={200} value={historyQuery} onChange={event => { setHistoryQuery(event.target.value); setHistoryOffset(0); setHistory([]); }} />{history.length ? <ul className="browser-records">{history.map(item => <li key={item.id}><button className="browser-record-link" onClick={() => navigate(item.url)} title={item.url}><strong>{item.title}</strong><span>{new Date(item.visitedAt).toLocaleString()}</span><span>{item.url}</span></button></li>)}</ul> : <p className="browser-help">{b('emptyHistory')}</p>}<div className="browser-actions"><Button disabled={!historyOffset} onClick={() => setHistoryOffset(value => Math.max(0, value - 50))}>{b('previousPage')}</Button><span>{historyTotal} · {Math.floor(historyOffset / 50) + 1} / {Math.max(1, Math.ceil(historyTotal / 50))}</span><Button disabled={historyOffset + 50 >= historyTotal} onClick={() => setHistoryOffset(value => value + 50)}>{b('nextPage')}</Button></div></> : null}
        {panel === 'downloads' ? <BrowserDownloadRecords downloads={state?.downloads ?? []} run={run} b={b} /> : null}
        {panel === 'more' ? <BrowserMorePanel tab={tab && displayTab(tab)} run={run} b={b} openPanel={openPanel} onFind={() => { setFindOpen(true); setPanel(undefined); requestAnimationFrame(() => findField.current?.focus()); }} /> : null}
        {panel === 'settings' && preferences ? <div className="browser-form"><TextField label={b('homepage')} value={preferences.homepage} onChange={event => setPreferences({ ...preferences, homepage: event.target.value })} /><Select label={b('searchEngine')} value={preferences.searchEngine} onValueChange={value => setPreferences({ ...preferences, searchEngine: value as typeof preferences.searchEngine })} options={[{ value: 'bing', label: 'Bing' }, { value: 'baidu', label: '百度' }, { value: 'duckduckgo', label: 'DuckDuckGo' }]} /><label><input type="checkbox" checked={preferences.restoreSession} onChange={event => setPreferences({ ...preferences, restoreSession: event.target.checked })} />{b('restoreSession')}</label><label><input type="checkbox" checked={preferences.askDownloadLocation} onChange={event => setPreferences({ ...preferences, askDownloadLocation: event.target.checked })} />{b('askDownloadLocation')}</label>
        <label><input type="checkbox" checked={preferences.showCompanionAvatars !== false} onChange={event => setPreferences({ ...preferences, showCompanionAvatars: event.target.checked })} />{b('showCompanionAvatars')}</label>
        <Button onClick={() => { void run({ type: 'preferences.save', preferences }).then(result => { if (result?.ok) setNotice(b('preferencesSaved')); }); }}>{b('save')}</Button>
        {state?.companions && <><hr /><Button onClick={() => void run({ type: 'companion.pause', paused: !state.companions?.paused })}>{b(state.companions.paused ? 'resumeCompanions' : 'pauseCompanions')}</Button>
          {tab && <Button onClick={() => void run({ type: 'companion.pause', paused: !state.companions?.pausedTabIds.includes(tab.id), tabId: tab.id })}>{b(state.companions.pausedTabIds.includes(tab.id) ? 'resumeCompanionTab' : 'pauseCompanionTab')}</Button>}</>}
        <hr /><h3>{b('clearData')}</h3><p className="browser-help">{b('clearNote')}</p><p className="browser-help">{b('cacheSize')} · {state?.cacheBytes === undefined ? '…' : formatBytes(state.cacheBytes)}</p><Select label={b('clearScope')} value={clearScope} onValueChange={setClearScope} options={[{ value: 'all', label: b('allSites') }, { value: 'site', label: b('currentSite'), disabled: !tab?.url.startsWith('http') }]} />{(['cache', 'siteData', 'history', 'downloads'] as const).map(key => <label key={key}><input type="checkbox" checked={clear[key]} onChange={event => setClear({ ...clear, [key]: event.target.checked })} />{b(key === 'history' ? 'clearHistory' : key === 'downloads' ? 'clearDownloads' : key)}</label>)}<Button disabled={busy || !canClear} loading={busy} onClick={() => void clearData()}>{b('clearSelected')}</Button>{notice ? <p role="status">{notice}</p> : null}<Button iconName="globe" onClick={onOpenNetwork}>{b('network')}</Button></div> : null}
        </div>
      </aside> : null}
    </div>
  </section>;
}
