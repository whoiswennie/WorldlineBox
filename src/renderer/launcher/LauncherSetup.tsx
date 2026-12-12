import type { DshLauncherState } from '../../shared/dsh-launcher';
import { Icon } from '../Icons';
import { useT } from '../i18n';
import { Button, Progress } from '../ui';

export function LauncherSetup({ state, disabled, onVersions, onCreate, onRestore, onOperations, onOpenModelSettings }: {
  readonly state: DshLauncherState;
  readonly disabled: boolean;
  readonly onVersions: () => void;
  readonly onCreate: () => void;
  readonly onRestore: () => void;
  readonly onOperations: () => void;
  readonly onOpenModelSettings?: () => void;
}) {
  const t = useT();
  const pending = state.operations.find(op => op.status === 'running' && [
    'runtime.bundle', 'runtime.install', 'runtime.import', 'instance.create', 'backup.import', 'pack.install', 'instance.unarchive',
  ].includes(op.kind));
  const hasRuntime = state.runtimes.length > 0;
  const settingUp = pending?.kind === 'runtime.bundle' ? t('launcher.bundledSetup', { version: pending.label })
    : pending?.kind === 'instance.create' ? t('launcher.setupCreating') : t('launcher.setupPreparing');
  const progress = pending && <>
    <Progress label={settingUp} value={pending.progress} indeterminate={pending.progress === undefined} showValue />
    <Button onClick={onOperations} size="sm">{t('launcher.viewOperation')}</Button>
  </>;
  return <section className="launcher-setup" data-dsh-setup>
    <h1>{t('launcher.noInstances')}</h1>
    <p>{t('launcher.noInstancesDescription')}</p>
    <ol className="launcher-card launcher-setup-steps">
      <li aria-current={!hasRuntime ? 'step' : undefined} data-complete={hasRuntime}>
        <span aria-hidden="true">{hasRuntime ? <Icon name="check" size={16} /> : 1}</span>
        <div>
          <h2>{t('launcher.setupRuntime')}</h2>
          <p>{hasRuntime ? t('launcher.setupInstalled', { count: state.runtimes.length }) : t('launcher.setupRuntimeNote')}</p>
        </div>
        {!hasRuntime && (progress || <Button disabled={disabled} iconName="download" onClick={onVersions} variant="primary">{t('launcher.getRuntime')}</Button>)}
      </li>
      <li aria-current={hasRuntime ? 'step' : undefined}>
        <span aria-hidden="true">2</span>
        <div><h2>{t('launcher.setupInstance')}</h2><p>{t('launcher.setupInstanceNote')}</p></div>
        {hasRuntime && (progress || <Button disabled={disabled} iconName="plus" onClick={onCreate} variant="primary">{t('launcher.create')}</Button>)}
      </li>
      <li>
        <span aria-hidden="true">3</span>
        <div><h2>{t('launcher.setupModel')}</h2><p>{t('launcher.setupModelNote')}</p></div>
        {onOpenModelSettings && <Button iconName="sliders" onClick={onOpenModelSettings} variant="quiet">{t('settings.categoryAi')}</Button>}
      </li>
    </ol>
    <div className="launcher-setup-restore">
      <span>{t('launcher.setupRestore')}</span>
      <Button disabled={disabled || !!pending} iconName="upload" onClick={onRestore} size="sm" variant="quiet">{t('launcher.importBackup')}</Button>
    </div>
  </section>;
}
