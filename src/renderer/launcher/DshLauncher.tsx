import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';

import {
  blocksDuringBundledDshUpdate,
  type DshInstance,
  type DshPack,
  type DshLauncherRequest,
  type DshLauncherResponse,
  type DshLauncherState,
  type WorldlineBoxDshLauncherApi,
} from '../../shared/dsh-launcher';
import { Icon, type IconName } from '../Icons';
import { useT, type TranslateFn } from '../i18n';
import { formatBytes } from '../format-file-meta';
import { Button } from '../ui';
import { InstanceDetails, SnapshotList } from './InstanceDetails';
import { LauncherDialog, type LauncherDialogState } from './LauncherDialog';
import { initialOperationNotifications, operationNotificationsReducer } from './operation-notifications';
import { LauncherNotification } from './LauncherNotification';
import { LauncherSetup } from './LauncherSetup';
import { OfficialVersionPicker } from './OfficialVersionPicker';
import { LauncherOperationsPage, operationTitle } from './LauncherOperationsPage';
import { PackSharing, PackUrlImport } from './PackSharing';
import { runtimeReferences } from '../../shared/dsh-runtime-references';
import './launcher.css';

export type LauncherRunRequest = (request: DshLauncherRequest) => Promise<DshLauncherResponse>;
type LauncherPage = 'instances' | 'runtimes' | 'packs' | 'operations' | 'archived';
const navigation: readonly { page: LauncherPage; label: string; icon: IconName }[] = [
  { page: 'instances', label: 'instances', icon: 'box' }, { page: 'runtimes', label: 'runtimes', icon: 'download' },
  { page: 'packs', label: 'packs', icon: 'archive' },
  { page: 'operations', label: 'operations', icon: 'activity' },
];

export function DshLauncher({ api, onOpenModelSettings }: {
  readonly api?: WorldlineBoxDshLauncherApi;
  readonly onOpenModelSettings?: () => void;
}): ReactNode {
  const t = useT();
  const [state, setState] = useState<DshLauncherState | null>(null);
  const [page, setPage] = useState<LauncherPage>('instances');
  const [runtimeView, setRuntimeView] = useState<RuntimeView>('installed');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const [refreshFailure, setRefreshFailure] = useState<{ message?: string; dismissed?: boolean } | null>(null);
  const error = actionError ?? (refreshFailure && !refreshFailure.dismissed ? refreshFailure.message || t('launcher.unavailable') : null);
  const dismissError = () => {
    if (actionError) setError(null);
    else if (refreshFailure) setRefreshFailure({ ...refreshFailure, dismissed: true });
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<LauncherDialogState | null>(null);
  const refreshEpoch = useRef(0);
  const nextRefreshEpoch = useCallback(() => ++refreshEpoch.current, []);
  const stateRef = useRef<DshLauncherState | null>(null);
  const cliRequest = useRef<{ instanceId: string; promise: Promise<DshLauncherResponse> } | null>(null);
  const cliEpoch = useRef(0);
  const [preparingCli, setPreparingCli] = useState<string | null>(null);
  const [queuedStart, setQueuedStart] = useState<string | null>(null);
  const [notifications, dispatchNotification] = useReducer(operationNotificationsReducer, initialOperationNotifications);
  const reportBundledUpdate = useCallback(() => {
    const message = t('launcher.bundledUpdatingHint');
    setError(message);
    return { ok: false as const, error: message };
  }, [t]);
  const acceptState = useCallback((next: DshLauncherState) => {
    // A live update or command result supersedes outstanding snapshot reads.
    nextRefreshEpoch();
    stateRef.current = next;
    setState(next);
    dispatchNotification({ type: 'observe', operations: next.operations.filter(operation => operation.kind !== 'versions.refresh') });
    setRefreshFailure(null);
  }, [nextRefreshEpoch]);

  const refresh = useCallback(async () => {
    if (!api) return;
    const epoch = nextRefreshEpoch();
    try {
      const result = await api.request({ type: 'state' });
      if (epoch !== refreshEpoch.current) return;
      if (result.ok && result.state) acceptState(result.state);
      else setRefreshFailure({ message: result.ok ? undefined : result.error });
    } catch (cause) {
      if (epoch === refreshEpoch.current) setRefreshFailure({ message: cause instanceof Error ? cause.message : String(cause) });
    }
  }, [api, acceptState, nextRefreshEpoch]);

  useEffect(() => {
    if (!api) return;
    let active = true;
    const unsubscribe = api.onChanged((next) => {
      if (active) acceptState(next);
    });
    queueMicrotask(() => { if (active) void refresh(); });
    return () => { active = false; nextRefreshEpoch(); unsubscribe(); };
  }, [api, acceptState, nextRefreshEpoch, refresh]);

  const run = useCallback<LauncherRunRequest>(async (request) => {
    if (!api) return { ok: false, error: t('launcher.unavailable') };
    const blockedByUpdate = () => stateRef.current && blocksDuringBundledDshUpdate(stateRef.current, request);
    if (blockedByUpdate()) return reportBundledUpdate();
    if (request.type === 'versions.refresh') {
      try { return await api.request(request); }
      catch (cause) { return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }; }
    }
    if (request.type === 'terminal.input' || request.type === 'terminal.resize') {
      try { return await api.request(request); }
      catch { return { ok: false, error: t('launcher.errorFallback') }; }
    }
    if (request.type === 'network.inspect') {
      try { const result = await api.request(request); if (result.ok && result.state) acceptState(result.state); return result; }
      catch (cause) { return { ok: false, error: cause instanceof Error ? cause.message : t('launcher.errorFallback') }; }
    }
    if (request.type === 'cli.select') {
      if (cliRequest.current?.instanceId === request.instanceId) return cliRequest.current.promise;
      if (!cliRequest.current && stateRef.current?.cli?.selectedInstanceId === request.instanceId) return { ok: true, state: stateRef.current };
      const epoch = ++cliEpoch.current;
      setPreparingCli(request.instanceId);
      const promise = (async (): Promise<DshLauncherResponse> => {
        try {
          const result = await api.request(request);
          if (epoch !== cliEpoch.current) return { ok: true, cancelled: true };
          if (!result.ok) setError(result.error);
          else if (result.state) acceptState(result.state);
          return result;
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : t('launcher.errorFallback');
          if (epoch === cliEpoch.current) setError(message);
          return { ok: false, error: message };
        } finally {
          if (epoch === cliEpoch.current) { cliRequest.current = null; setPreparingCli(null); }
        }
      })();
      cliRequest.current = { instanceId: request.instanceId, promise };
      return promise;
    }
    if (request.type.startsWith('terminal.') || request.type.startsWith('operation.')) {
      dispatchNotification({ type: 'request', request });
      try {
        const result = await api.request(request);
        if (!result.ok) setError(result.error);
        else if (result.state) acceptState(result.state);
        else if (request.type.startsWith('operation.')) await refresh();
        if (result.ok && result.removedOperations !== undefined) setNotice(t('launcher.operationsCleared', { count: result.removedOperations }));
        return result;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : t('launcher.errorFallback');
        setError(message); return { ok: false, error: message };
      }
    }
    if (['pack.inspect-url', 'instance.open'].includes(request.type)) {
      try {
        const result = await api.request(request);
        if (!result.ok) setError(result.error);
        return result;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : t('launcher.errorFallback');
        setError(message); return { ok: false, error: message };
      }
    }
    if (request.type === 'instance.start' && cliRequest.current?.instanceId === request.instanceId) {
      setQueuedStart(request.instanceId);
      const result = await cliRequest.current.promise;
      setQueuedStart(null);
      if (!result.ok || result.cancelled) return result;
      if (blockedByUpdate()) return reportBundledUpdate();
    }
    const creatingFirst = request.type === 'instance.create' && !stateRef.current?.instances.length;
    setRequesting(true);
    setError(null);
    setNotice(null);
    dispatchNotification({ type: 'request', request });
    try {
      const result = await api.request(request);
      if (!result.ok) setError(result.error);
      else {
        if (result.state) acceptState(result.state);
        if (creatingFirst && !result.cancelled) setPage('instances');
        if (result.instanceId) {
          setSelectedId(result.instanceId); setPage('instances');
          const cli = await api.request({ type: 'cli.select', instanceId: result.instanceId });
          if (!cli.ok) setError(cli.error); else if (cli.state) acceptState(cli.state);
        }
        if (result.removedOperations !== undefined) setNotice(t('launcher.operationsCleared', { count: result.removedOperations }));
        else if (!result.cancelled && !result.operationId && !request.type.startsWith('terminal.') && !['cli.select', 'network.test'].includes(request.type)) setNotice(t('launcher.succeeded'));
        await refresh();
      }
      return result;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : t('launcher.errorFallback');
      setError(message);
      return { ok: false, error: message };
    } finally { setRequesting(false); }
  }, [api, t, acceptState, refresh, reportBundledUpdate]);

  const selected = state?.instances.find((instance) => instance.id === selectedId)
    ?? state?.instances.find((instance) => instance.isDefault)
    ?? state?.instances.find((instance) => instance.id === state.cli?.selectedInstanceId)
    ?? state?.instances[0];
  const runningOperations = state?.operations.filter((operation) => operation.status === 'running') ?? [];
  const bundledSetup = runningOperations.find(operation => operation.kind === 'runtime.bundle');
  const bundledUpdating = !!bundledSetup && !!selected?.isBundled;
  const latestFailure = notifications.failures[0];
  const selectedBusy = requesting || queuedStart === selected?.id || runningOperations.some((operation) => operation.instanceId === selected?.id);
  const disabled = requesting || !state?.supported;
  const openCreate = () => setDialog({ kind: 'create', name: t('launcher.newInstanceName'), runtimeId: state?.runtimes[0]?.id ?? '' });
  const openVersions = () => { setRuntimeView('catalog'); setPage('runtimes'); };
  const openRestore = () => setDialog({ kind: 'import', name: t('launcher.importedName') });

  return (
    <section aria-label={t('launcher.title')} className="dsh-launcher" data-dsh-launcher>
      <header className="launcher-titlebar">
        <div className="launcher-titlebar-heading"><Icon name="box" size={19} /><strong>{t('launcher.title')}</strong></div>
        <Button disabled={requesting || !api} iconName="refresh" onClick={() => void refresh()} variant="quiet">{t('launcher.refresh')}</Button>
      </header>
      <div className="launcher-layout">
        <aside className="launcher-sidebar">
          <nav aria-label={t('launcher.applications')} className="launcher-app-list">
            <button type="button" aria-label={t('launcher.dshApp')} aria-current="page" className="launcher-app-item" onClick={() => setPage('instances')}>
              <span className="launcher-app-icon"><Icon name="layers" size={20} /></span>
              <span className="launcher-app-label"><strong>{t('launcher.dshApp')}</strong><span>{t('launcher.dshAppSummary')}</span></span>
            </button>
          </nav>
          {api && state?.supported && <nav aria-label={t('launcher.dshManagement')} className="launcher-navigation">
            {navigation.map(item => <button aria-current={page === item.page ? 'page' : undefined} className={page === item.page ? 'is-active' : ''} key={item.page} onClick={() => setPage(item.page)} type="button">
              <Icon name={item.icon} size={17} /><span>{t(`launcher.${item.label}`)}</span>
              {item.page === 'operations' && runningOperations.length > 0 ? <span className="launcher-count">{runningOperations.length}</span> : null}
            </button>)}
            {(page === 'archived' || !!state.archivedInstances?.length) && <button aria-current={page === 'archived' ? 'page' : undefined} className={page === 'archived' ? 'is-active' : ''} onClick={() => setPage('archived')} type="button">
              <Icon name="clock" size={17} /><span>{t('launcher.archivedInstances')}</span>
            </button>}
          </nav>}
        </aside>
        <main className="launcher-main" key={page}>
          {!api || !state ? <EmptyState icon="box" title={api && !refreshFailure ? t('launcher.loading') : t('launcher.unavailable')} /> : !state.supported ? <EmptyState icon="info" title={t('launcher.unsupported')} /> : <>
            <div className="launcher-dsh-workspace">
              {page === 'instances' && selected && <div className="launcher-instance-toolbar">
                <label>
                  <span>{t('launcher.instanceSelection')}</span>
                  <select value={selected.id} onChange={event => setSelectedId(event.target.value)}>
                    {state.instances.map(instance => <option key={instance.id} value={instance.id}>
                      {instance.isBundled ? `${instance.name} · ${t('launcher.bundledInstance')}` : instance.name}
                    </option>)}
                  </select>
                </label>
                <div className="launcher-actions">
                  <Button disabled={disabled || !state.runtimes.length} iconName="plus" onClick={openCreate} size="sm">{t('launcher.create')}</Button>
                  <Button disabled={disabled} iconName="upload" onClick={openRestore} size="sm" variant="quiet">{t('launcher.importBackup')}</Button>
                </div>
              </div>}
              {page === 'runtimes' ? <RuntimePage state={state} disabled={requesting} run={run} view={runtimeView} setView={setRuntimeView} instance={selected} onDialog={setDialog} />
              : page === 'packs' ? <PackPage state={state} disabled={requesting} onDialog={setDialog} run={run} />
              : page === 'operations' ? <LauncherOperationsPage state={state} disabled={requesting} run={run} />
              : page === 'archived' ? <ArchivedInstances state={state} disabled={requesting} run={run} onOpenVersions={openVersions} onDelete={instance => setDialog({ kind: 'delete-instance', instance })} />
              : selected ? <InstanceDetails api={api} busy={selectedBusy} bundledUpdating={bundledUpdating} instance={selected} key={selected.id} onDialog={bundledUpdating ? reportBundledUpdate : setDialog} onError={setError} onOpenVersions={openVersions} preparingStart={queuedStart === selected.id} run={run} state={state} onOpenModelSettings={onOpenModelSettings} />
              : <LauncherSetup disabled={disabled} onCreate={openCreate} onVersions={openVersions} onRestore={openRestore} onOperations={() => setPage('operations')} state={state} onOpenModelSettings={onOpenModelSettings} />}
            </div>
          </>}
        </main>
      </div>
      {error ? <LauncherNotification error key={`error:${error}`} message={error} onDismiss={dismissError} />
        : latestFailure ? <LauncherNotification error key={latestFailure.id} message={latestFailure.error ?? operationPhase(t, latestFailure.phase)} onDismiss={() => dispatchNotification({ type: 'dismiss', operationId: latestFailure.id })} onViewOperation={() => { dispatchNotification({ type: 'dismiss', operationId: latestFailure.id }); setPage('operations'); }} operationId={latestFailure.id} title={`${operationTitle(t, latestFailure)} · ${t(`launcher.operationStatus.${latestFailure.status}`)}`} />
          : notice ? <LauncherNotification key={`notice:${notice}`} message={notice} onDismiss={() => setNotice(null)} /> : page === 'instances' && preparingCli === selected?.id ? <LauncherNotification pending key={`cli:${preparingCli}`} message={`${selected?.name} · DSH ${state?.runtimes.find(runtime => runtime.id === selected?.runtimeId)?.version ?? ''}`} title={t('launcher.preparingCli')} onDismiss={() => undefined} /> : null}
      {dialog && state ? <LauncherDialog busy={requesting} dialog={dialog} key={dialog.kind} onClose={() => setDialog(null)} onBackup={instance => setDialog({ kind: 'export', instance })} onSubmit={run} runtimes={state.runtimes} /> : null}
    </section>
  );
}

function EmptyState({ icon, title, description, children }: { icon: 'box' | 'info' | 'download' | 'activity' | 'archive'; title: string; description?: string; children?: ReactNode }) {
  return <div className="launcher-empty"><div className="launcher-empty-icon"><Icon name={icon} size={32} /></div><h1>{title}</h1>{description ? <p>{description}</p> : null}{children}</div>;
}

function ArchivedInstances({ state, disabled, run, onOpenVersions, onDelete }: { state: DshLauncherState; disabled: boolean; run: LauncherRunRequest; onOpenVersions: () => void; onDelete: (instance: DshInstance) => void }) {
  const t = useT();
  return <div className="launcher-page">
    <div className="launcher-page-heading"><div><h1>{t('launcher.archivedInstances')}</h1><p>{t('launcher.archivedInstancesDescription')}</p></div></div>
    {state.archivedInstances?.length ? state.archivedInstances.map(instance => {
      const available = state.runtimes.some(runtime => runtime.id === instance.runtimeId || runtime.version === instance.runtimeVersion);
      const busy = disabled || state.operations.some(operation => operation.status === 'running' && operation.instanceId === instance.id);
      return <section className="launcher-card" key={instance.id} data-dsh-archived-instance={instance.id}>
        <div className="launcher-card-heading"><div><h2>{instance.name}</h2><p>DSH {instance.runtimeVersion} · {formatDate(instance.archivedAt)}</p></div>
          <div className="launcher-actions">
            {!instance.purgePending && (available ? <Button disabled={busy} iconName="undo" onClick={() => void run({ type: 'instance.unarchive', instanceId: instance.id })}>{t('launcher.unarchiveInstance')}</Button>
              : <Button disabled={busy} onClick={onOpenVersions}>{t('launcher.getRuntime')}</Button>)}
            <Button disabled={busy || instance.isBundled} iconName="trash" onClick={() => onDelete(instance)} variant="quiet">{t('launcher.deleteInstancePermanently')}</Button>
          </div>
        </div>
        {instance.purgePending ? <p className="launcher-help" role="status">{t('launcher.archivePurgePending')}</p> : !available ? <p className="launcher-help">{t('launcher.archiveNeedsRuntime', { version: instance.runtimeVersion })}</p> : null}
      </section>;
    }) : <EmptyState icon="archive" title={t('launcher.noArchivedInstances')} />}
  </div>;
}

type RuntimeView = 'installed' | 'catalog' | 'import';
function RuntimePage({ state, disabled, run, instance, onDialog, view, setView }: { state: DshLauncherState; disabled: boolean; run: LauncherRunRequest; instance?: DshInstance; onDialog: (dialog: LauncherDialogState) => void; view: RuntimeView; setView: (view: RuntimeView) => void }) {
  const t = useT();
  const activeIds = new Set(state.instances.map(item => item.id));
  const retainedSnapshots = state.snapshots.filter(snapshot => !activeIds.has(snapshot.instanceId));
  const creating = state.operations.some(operation => operation.status === 'running' && operation.kind === 'instance.create');
  const createForRuntime = (runtimeId: string) => onDialog({ kind: 'create', name: t('launcher.newInstanceName'), runtimeId });
  return <div className="launcher-page">
    <div className="launcher-page-heading">
      <div><h1>{t('launcher.runtimes')}</h1><p>{t('launcher.installedRuntimeSummary', { count: state.runtimes.length, size: formatBytes(state.runtimes.reduce((sum, item) => sum + item.byteLength, 0)) })}</p></div>
      {view !== 'catalog' && !!state.runtimes.length && <Button iconName="plus" onClick={() => setView('catalog')} variant="primary">{t('launcher.addRuntime')}</Button>}
    </div>
    <div className="launcher-tabs" role="tablist" aria-label={t('launcher.runtimes')}>
      {(['installed', 'catalog', 'import'] as const).map((tab, index, tabs) => <button
        type="button" key={tab} id={`dsh-runtime-tab-${tab}`} role="tab" aria-controls="dsh-runtime-panel"
        aria-selected={view === tab} tabIndex={view === tab ? 0 : -1} onClick={() => setView(tab)}
        onKeyDown={event => {
          const target = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
          if (target === undefined) return;
          event.preventDefault();
          const next = tabs[target]!;
          setView(next);
          document.getElementById(`dsh-runtime-tab-${next}`)?.focus();
        }}>
        {t(`launcher.runtimeViews.${tab}`)}{tab === 'installed' ? ` · ${state.runtimes.length}` : ''}
      </button>)}
    </div>
    <div role="tabpanel" id="dsh-runtime-panel" aria-labelledby={`dsh-runtime-tab-${view}`}>
    {view === 'installed' && state.pendingRuntimeDeletions?.length ? <p className="launcher-runtime-cleanup-status" role="status">
      <Icon name="clock" size={16} />{t('launcher.runtimeCleanupPending', { versions: state.pendingRuntimeDeletions.join(', ') })}
    </p> : null}
    {view === 'catalog' ? <OfficialVersionPicker state={state} run={run} disabled={disabled} instance={instance} onManage={() => setView('installed')} onUpgrade={onDialog} onCreate={instance ? undefined : createForRuntime} /> : null}
    {view === 'import' ?
    <section className="launcher-card launcher-acquisition"><div><h2>{t('launcher.localRuntimeImport')}</h2><p>{t('launcher.localRuntimeImportNote')}</p></div><div className="launcher-actions"><Button disabled={disabled} iconName="folder" onClick={() => void run({ type: 'runtime.import', sourceKind: 'directory' })}>{t('launcher.importDirectory')}</Button></div></section> : null}
    {view === 'installed' ? state.runtimes.length === 0 ? <EmptyState icon="download" title={t('launcher.noRuntimes')} description={t('launcher.noRuntimesDescription')}>
      <Button iconName="download" onClick={() => setView('catalog')} variant="primary">{t('launcher.addRuntime')}</Button>
    </EmptyState> : state.runtimes.map((runtime) => {
      const count = state.instances.filter((instance) => instance.runtimeId === runtime.id).length;
      const bundled = state.instances.some(instance => instance.isBundled && instance.runtimeId === runtime.id);
      const references = runtimeReferences(state, runtime.id);
      const referenced = references.length > 0;
      const runtimeBusy = state.operations.some((operation) => operation.status === 'running' && operation.kind.startsWith('runtime.'));
      return <section className="launcher-card" data-dsh-runtime={runtime.id} key={runtime.id}>
        <div className="launcher-card-heading">
          <div className="launcher-heading-icon"><Icon name="layers" size={22} />
            <div><h2>{t('launcher.runtimeIdentity', { version: runtime.version })}</h2><span>{t('launcher.referenced', { count })}</span></div>
            {bundled && <span className="launcher-badge">{t('launcher.bundledRuntime')}</span>}
          </div>
          <div className="launcher-actions">
            <Button disabled={disabled || runtimeBusy || creating} iconName="plus" onClick={() => createForRuntime(runtime.id)} variant={instance ? 'secondary' : 'primary'}>{t('launcher.create')}</Button>
            <Button disabled={disabled || runtimeBusy} iconName="check" onClick={() => void run({ type: 'runtime.verify', runtimeId: runtime.id })}>{t('launcher.verify')}</Button>
            <Button disabled={disabled || bundled || referenced || runtimeBusy} iconName="trash" onClick={() => onDialog({ kind: 'delete-runtime', runtime })} variant="quiet">{t('launcher.deleteRuntime')}</Button>
          </div>
        </div>
        <dl className="launcher-metadata"><Meta label={t('launcher.nodeVersion')} value={runtime.nodeVersion} />{runtime.npmVersion ? <Meta label={t('launcher.npmVersion')} value={runtime.npmVersion} /> : null}<Meta label={t('launcher.installedAt')} value={formatDate(runtime.installedAt)} /><Meta label={t('launcher.storage')} value={t('launcher.files', { count: runtime.fileCount, size: formatBytes(runtime.byteLength) })} /></dl>
        <details className="launcher-runtime-details"><summary>{t('launcher.runtimeArtifactDetails')}</summary><dl className="launcher-paths"><Meta label={t('launcher.adapter')} value={t('launcher.nodeAdapterDescription')} /><Meta label={t('launcher.source')} value={runtime.source} mono /><Meta label={t('launcher.sourceDigest')} value={runtime.sourceSha256} mono /><Meta label={t('launcher.contentDigest')} value={runtime.contentSha256} mono /></dl></details>
        {references.length ? <div className="launcher-runtime-references"><strong>{t('launcher.runtimeReferences')}</strong><ul>{references.map((reference, index) => <li key={index}>{t(`launcher.referenceKinds.${reference.kind}`)} - {reference.name}</li>)}</ul></div> : null}
      </section>;
    }) : null}
    {view === 'installed' && retainedSnapshots.length > 0 && <section className="launcher-card">
      <div className="launcher-card-heading"><h2>{t('launcher.retainedSnapshots')}</h2></div>
      <SnapshotList snapshots={retainedSnapshots} busy={disabled} onDialog={onDialog} />
    </section>}
    </div>
  </div>;
}

function PackPage({ state, disabled, run, onDialog }: { state: DshLauncherState; disabled: boolean; run: LauncherRunRequest; onDialog: (dialog: LauncherDialogState) => void }) {
  const t = useT();
  return <div className="launcher-page"><div className="launcher-page-heading"><div><h1>{t('launcher.packs')}</h1><p>{t('launcher.packNote')}</p></div><Button disabled={disabled} iconName="upload" onClick={() => void run({ type: 'pack.import' })} variant="primary">{t('launcher.packImport')}</Button></div><p className="launcher-help launcher-pack-help">{t('launcher.packPrivacy')}</p><PackUrlImport run={run} disabled={disabled} />{state.packs.length === 0 ? <EmptyState icon="box" title={t('launcher.noPacks')} /> : state.packs.map((pack: DshPack) => <section className="launcher-card" data-dsh-pack={pack.id} key={pack.id}><div className="launcher-card-heading"><div className="launcher-heading-icon"><Icon name="archive" size={22} /><div><h2>{pack.name} <span className="launcher-help">{pack.version}</span></h2><span>DSH {pack.runtimeVersion}</span></div></div><div className="launcher-actions"><Button disabled={disabled} iconName="plus" onClick={() => onDialog({ kind: 'pack-install', pack, name: pack.name })} variant="primary">{t('launcher.packInstall')}</Button><Button disabled={disabled} iconName="download" onClick={() => void run({ type: 'pack.export', packId: pack.id })}>{t('launcher.packExport')}</Button><Button disabled={disabled} iconName="trash" onClick={() => onDialog({ kind: 'delete-pack', pack })} variant="quiet">{t('launcher.packDelete')}</Button></div></div><dl className="launcher-metadata"><Meta label={t('launcher.createdAt')} value={formatDate(pack.createdAt)} /><Meta label={t('launcher.storage')} value={t('launcher.files', { count: pack.fileCount, size: formatBytes(pack.byteLength) })} /></dl><dl className="launcher-paths"><Meta label={t('launcher.contentDigest')} mono value={pack.contentSha256} /></dl><PackSharing pack={pack} state={state} run={run} disabled={disabled} /></section>)}</div>;
}

function operationPhase(t: TranslateFn, phase: string): string {
  const key = `launcher.phases.${phase.split(":", 1)[0]}`;
  const translated = t(key);
  return translated === key ? phase : translated;
}

export function Meta({ label, value, mono = false, children }: { readonly label: string; readonly value: ReactNode; readonly mono?: boolean; readonly children?: ReactNode }) {
  return <div><dt>{label}</dt><dd className={mono ? 'launcher-mono' : undefined}>{value}{children}</dd></div>;
}

export function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function instanceCanEdit(instance: DshInstance): boolean {
  return instance.status === 'stopped' || instance.status === 'failed';
}
