import { useEffect, useState } from 'react';

import { protectedDshInstance, type DshInstance, type DshLauncherState, type WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';
import { Icon } from '../Icons';
import { useT } from '../i18n';
import { formatBytes } from '../format-file-meta';
import { Button } from '../ui';
import { formatDate, instanceCanEdit, Meta, type LauncherRunRequest } from './DshLauncher';
import type { LauncherDialogState } from './LauncherDialog';

type DetailTab = 'overview' | 'logs' | 'snapshots';

export function SnapshotList({ snapshots, instanceName, busy, onDialog }: {
  snapshots: DshLauncherState['snapshots']; instanceName?: string; busy: boolean; onDialog(dialog: LauncherDialogState): void;
}) {
  const t = useT();
  return <div className="launcher-snapshot-list">{snapshots.map(snapshot => (
    <div className="launcher-snapshot-item" key={snapshot.id}>
      <div><strong>{snapshot.name}</strong><span>{formatDate(snapshot.createdAt)} · {formatBytes(snapshot.byteLength)}</span><code>{snapshot.contentSha256}</code></div>
      <div className="launcher-actions">
        <Button disabled={busy} iconName="undo" onClick={() => onDialog({ kind: 'restore', snapshot, name: `${instanceName ?? snapshot.name} · ${t('launcher.restoredSuffix')}` })}>{t('launcher.snapshotRestore')}</Button>
        <Button aria-label={`${t('launcher.snapshotDelete')} · ${snapshot.name}`} disabled={busy} iconName="trash" onClick={() => onDialog({ kind: 'delete-snapshot', snapshot })} variant="quiet" />
      </div>
    </div>
  ))}</div>;
}

export function InstanceDetails({ api, busy, bundledUpdating, instance, state, run, onDialog, onError, onOpenVersions, onOpenModelSettings, preparingStart = false }: {
  readonly api: WorldlineBoxDshLauncherApi;
  readonly busy: boolean;
  readonly bundledUpdating: boolean;
  readonly instance: DshInstance;
  readonly state: DshLauncherState;
  readonly run: LauncherRunRequest;
  readonly onDialog: (dialog: LauncherDialogState) => void;
  readonly onError?: (message: string) => void;
  readonly onOpenVersions: () => void;
  readonly onOpenModelSettings?: () => void;
  readonly preparingStart?: boolean;
}) {
  const t = useT();
  const [tab, setTab] = useState<DetailTab>('overview');
  const [logs, setLogs] = useState('');
  const [logError, setLogError] = useState<string | null>(null);
  useEffect(() => { if (logError) onError?.(logError); }, [logError, onError]);
  const runtime = state.runtimes.find((item) => item.id === instance.runtimeId);
  const bundled = instance.isBundled;
  const protectedInstance = protectedDshInstance(instance);
  const editable = instanceCanEdit(instance) && !busy;
  const upgrade = () => state.runtimes.some(item => item.id !== instance.runtimeId)
    ? onDialog({ kind: 'upgrade', instance, runtimeId: instance.runtimeId })
    : onOpenVersions();
  const snapshots = state.snapshots.filter((item) => item.instanceId === instance.id);
  const pendingStart = state.operations.find((item) => item.instanceId === instance.id && item.kind === 'instance.start' && item.status === 'running');
  const readiness = state.executionReadiness;
  const prewarming = instance.status === 'stopped' && readiness?.instanceId === instance.id && readiness.status === 'warming';
  const starting = instance.status === 'starting' || preparingStart || !!pendingStart || prewarming;
  const updateHint = bundledUpdating ? t('launcher.bundledUpdatingHint') : undefined;
  const readinessStatus = readiness?.instanceId === instance.id ? (starting ? 'warming' : readiness.status) : undefined;

  useEffect(() => {
    if (tab !== 'logs') return;
    let active = true;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await api.request({ type: 'instance.logs', instanceId: instance.id });
        if (!active) return;
        if (result.ok) { setLogs(result.text ?? ''); setLogError(null); }
        else setLogError(result.error);
      } catch (cause) {
        if (active) setLogError(cause instanceof Error ? cause.message : String(cause));
      } finally { pending = false; }
    };
    void load();
    const timer = window.setInterval(() => void load(), 2_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [api, instance.id, tab]);

  const openFolder = (scope: 'home' | 'agents' | 'workspace' | 'logs' | 'root') => void run({ type: 'instance.folder', instanceId: instance.id, scope });

  return <div className="launcher-page launcher-instance-details">
    {instance.restartRequired && instance.status === 'running' ? <p className="launcher-help" role="status" data-dsh-restart-required>{t('launcher.pluginRestartRequired')}</p> : null}
    <section className="launcher-card launcher-instance-summary">
    <div className="launcher-page-heading">
      <div>
        <div className="launcher-instance-title">
          <h1>{instance.name}</h1>
          {instance.isDefault && <span className="launcher-badge">{t('launcher.default')}</span>}
          {bundled && <span className="launcher-badge">{t('launcher.bundledInstance')}</span>}
        </div>
        <p><span className={`launcher-status-dot is-${instance.status}`} />{t(`launcher.status.${instance.status}`)}<span className="launcher-inline-divider">·</span>DSH {runtime?.version ?? instance.runtimeId}</p>
      </div>
      <div className="launcher-actions">
        {instance.status === 'running'
          ? <Button aria-disabled={bundledUpdating || undefined} title={updateHint} data-dsh-open-workbench iconName="external-link" onClick={() => void run({ type: 'instance.open', instanceId: instance.id })} variant="primary">{t('launcher.open')}</Button>
          : <Button aria-disabled={bundledUpdating || undefined} title={updateHint} disabled={!bundledUpdating && (busy || instance.status === 'stopping')} loading={starting && !bundledUpdating} iconName={starting && !bundledUpdating ? undefined : 'activity'} onClick={() => void run({ type: 'instance.start', instanceId: instance.id })} variant="primary">{starting && !bundledUpdating ? `${t('launcher.status.starting')}…` : t('launcher.start')}</Button>}
        <Button disabled={!pendingStart && (busy || !['running', 'starting'].includes(instance.status))} iconName="stop" onClick={() => void run(pendingStart ? { type: 'operation.cancel', operationId: pendingStart.id } : { type: 'instance.stop', instanceId: instance.id })}>{t(pendingStart ? 'launcher.cancelOperation' : 'launcher.stop')}</Button>
        <Button disabled={bundled || busy || instance.status === 'starting' || instance.status === 'stopping'} iconName="download" onClick={upgrade}>{t('launcher.upgrade')}</Button>
      </div>
    </div>
    <div className="launcher-execution-hint">
      {updateHint ? <p role="status">{updateHint}</p>
        : pendingStart ? <p role="status">{t(`launcher.${pendingStart.phase === 'cancelling' ? 'cataloguePhases' : 'phases'}.${pendingStart.phase}`)}</p>
        : instance.status === 'failed' && instance.lastError ? <p role="status" className="launcher-dialog-error">{instance.lastError}</p>
        : readinessStatus ? <p role="status" data-execution-readiness={readinessStatus}>{t(`launcher.executionReadiness.${readinessStatus}`)}</p>
        : <p>{t(instance.isDefault ? 'launcher.sharedInstanceNote' : 'launcher.localInstanceNote')}</p>}
      {instance.isDefault && onOpenModelSettings && <Button iconName="sliders" onClick={onOpenModelSettings} size="sm" variant="quiet">{t('settings.categoryAi')}</Button>}
      {!instance.isDefault && <Button disabled={busy} iconName="star" onClick={() => void run({ type: 'instance.default', instanceId: instance.id })}>{t('launcher.setDefault')}</Button>}
    </div>
    </section>
    <div aria-label={instance.name} className="launcher-tabs" role="tablist">{(['overview', 'logs', 'snapshots'] as const).map((item, index, tabs) => <button aria-controls={`dsh-detail-${instance.id}-${item}`} aria-selected={tab === item} id={`dsh-tab-${instance.id}-${item}`} key={item} onClick={() => setTab(item)} onKeyDown={(event) => {
      const nextIndex = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
      if (nextIndex === undefined) return;
      event.preventDefault();
      const next = tabs[nextIndex]!;
      setTab(next);
      document.getElementById(`dsh-tab-${instance.id}-${next}`)?.focus();
    }} role="tab" tabIndex={tab === item ? 0 : -1} type="button">{t(`launcher.${item}`)}</button>)}</div>
    <div aria-labelledby={`dsh-tab-${instance.id}-${tab}`} id={`dsh-detail-${instance.id}-${tab}`} role="tabpanel">
      {tab === 'overview' ? <>
        <section className="launcher-card launcher-runtime-info">
          <h2>{t('launcher.runtimeInfo')}</h2>
          <dl className="launcher-metadata">
            <Meta label={t('launcher.nodeVersion')} value={runtime?.nodeVersion ?? '—'} />
            <Meta label={t('launcher.profile')} value={instance.profile} />
            <Meta label={t('launcher.process')} value={instance.pid ?? t('launcher.notRunning')} />
            <Meta label={t('launcher.port')} value={instance.port ?? '—'} />
            <Meta label={t('launcher.createdAt')} value={formatDate(instance.createdAt)} />
            {instance.parentInstanceId && <Meta label={t('launcher.parent')} value={state.instances.find(item => item.id === instance.parentInstanceId)?.name ?? instance.parentInstanceId} />}
            {instance.lastExitCode !== undefined && <Meta label={t('launcher.exitCode')} value={instance.lastExitCode ?? '—'} />}
          </dl>
          {instance.status === 'running' && <p className="launcher-help">{t('launcher.workbenchNote')}</p>}
        </section>
        <section className="launcher-card launcher-storage">
          <div className="launcher-card-heading">
            <div><h2>{t('launcher.isolated')}</h2><p>{t('launcher.isolatedDescription')}</p></div>
            <Button iconName="folder" onClick={() => openFolder('root')} variant="quiet">{t('launcher.openRoot')}</Button>
          </div>
          <dl className="launcher-paths">
            {([{ key: 'home', path: instance.homePath }, { key: 'agents', path: instance.agentsPath }, { key: 'workspace', path: instance.workspacePath }] as const).map(item =>
              <Meta key={item.key} label={t(`launcher.${item.key}`)} mono value={item.path}>
                <button aria-label={`${t('launcher.openFolder')} · ${t(`launcher.${item.key}`)}`} className="launcher-path-button" onClick={() => openFolder(item.key)} type="button"><Icon name="external-link" size={16} /></button>
              </Meta>)}
            <Meta label={t('launcher.browser')} mono value={instance.browserPartition} />
          </dl>
        </section>
        <section className="launcher-card launcher-management">
          <h2>{t('launcher.manageInstance')}</h2>
          {bundled && <p className="launcher-help">{t('launcher.bundledInstanceNote')}</p>}
          {protectedInstance && <p className="launcher-help">{t('launcher.protectedInstanceNote')}</p>}
          <div className="launcher-actions">
            <Button disabled={busy} iconName="edit" onClick={() => onDialog({ kind: 'rename', instance })}>{t('launcher.rename')}</Button>
            <Button disabled={!editable} iconName="copy" onClick={() => onDialog({ kind: 'clone', instance, name: `${instance.name} · ${t('launcher.copySuffix')}`, runtimeId: instance.runtimeId })}>{t('launcher.clone')}</Button>
            <Button disabled={!editable} iconName="undo" onClick={() => onDialog({ kind: 'repair-plugins', instance })} variant="quiet">{t('launcher.repairPlugins')}</Button>
            <Button disabled={protectedInstance || !editable} iconName="archive" onClick={() => onDialog({ kind: 'archive-instance', instance })} variant="quiet">{t('launcher.archiveInstance')}</Button>
            <Button disabled={protectedInstance || !editable} iconName="trash" onClick={() => onDialog({ kind: 'delete-instance', instance })} variant="quiet">{t('launcher.deleteInstance')}</Button>
          </div>
        </section>
      </> : tab === 'logs' ? <section className="launcher-card"><div className="launcher-card-heading"><div><h2>{t('launcher.logs')}</h2><p>{t('launcher.logHint')}</p></div><Button iconName="folder" onClick={() => openFolder('logs')} variant="quiet">{t('launcher.openFolder')}</Button></div><pre className="launcher-command-output launcher-logs" data-dsh-logs>{logs || t('launcher.noLogs')}</pre></section> : <>
        <section className="launcher-card"><div className="launcher-card-heading"><div><h2>{t('launcher.snapshots')}</h2><p>{t('launcher.snapshotNote')}</p></div><Button disabled={!editable} iconName="archive" onClick={() => onDialog({ kind: 'snapshot', instance, name: `${t('launcher.snapshotDefaultName')} ${new Date().toLocaleDateString()}` })} variant="primary">{t('launcher.snapshotCreate')}</Button></div>{snapshots.length === 0 ? <p className="launcher-inline-empty">{t('launcher.noSnapshots')}</p> : <SnapshotList snapshots={snapshots} instanceName={instance.name} busy={busy} onDialog={onDialog} />}</section>
        <section className="launcher-card"><div className="launcher-card-heading"><div><h2>{t('launcher.packs')}</h2><p>{t('launcher.packNote')}</p></div><Button disabled={!editable} iconName="box" onClick={() => onDialog({ kind: 'pack-create', instance, name: instance.name })}>{t('launcher.packCreate')}</Button></div><p className="launcher-help">{t('launcher.packPrivacy')}</p></section>
        <section className="launcher-card"><div className="launcher-card-heading"><div><h2>{t('launcher.exportBackup')}</h2><p>{t('launcher.backupNote')}</p></div><Button disabled={!editable} iconName="download" onClick={() => onDialog({ kind: 'export', instance })}>{t('launcher.exportBackup')}</Button></div></section>
      </>}
    </div>
  </div>;
}
