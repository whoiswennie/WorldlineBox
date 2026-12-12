import { useRef, useState } from 'react';
import type { BotCompanion } from '../../shared/companion-bot';
import type { DshLauncherState, WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotErrorNotice } from './BotErrorNotice';
import { hasSharedDshBinding, sharedDshInstance } from './useBotDshBindings';
import './bot-dsh-binding.css';

type Companion = Pick<BotCompanion, 'id' | 'name'>;
export interface BotDshBindingDialogProps {
  api: WorldlineBoxDshLauncherApi; state: DshLauncherState; companions: readonly Companion[]; locale: 'zh-CN' | 'en';
  onState(state: DshLauncherState): void; onClose(): void; onOpenLauncher?(): void;
}

/** One deliberate setup serves every character. Opening this dialog never allocates an instance. */
export function BotDshBindingDialog(props: BotDshBindingDialogProps) {
  if (hasSharedDshBinding(props.state) || !props.companions.length) return null;
  return <BindingForm {...props} companion={props.companions[0]!} />;
}

function BindingForm({ api, state, companion, locale, onState, onClose, onOpenLauncher }: BotDshBindingDialogProps & { companion: Companion }) {
  const zh = locale === 'zh-CN';
  const available = state.instances.filter(value => state.runtimes.some(runtime => runtime.id === value.runtimeId));
  const [choice, setMode] = useState<'create' | 'existing'>();
  const mode = available.length ? (choice ?? 'existing') : 'create';
  const needsInstall = !state.runtimes.length;
  const canChoose = state.supported && !needsInstall;
  const name = '共享 DSH';
  const [runtimeId, setRuntimeId] = useState(''), [instanceId, setInstanceId] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), pending = useRef(false);
  useDialogFocusTrap(true, 'shared-dsh-setup');
  const selected = sharedDshInstance(state);
  const needsRepair = !!selected && !state.runtimes.some(runtime => runtime.id === selected.runtimeId);
  const valid = state.supported && (mode === 'create' ? state.runtimes.some(value => value.id === runtimeId) : available.some(value => value.id === instanceId));
  const confirm = async () => {
    if (!valid || pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const response = await api.request(mode === 'create'
        ? { type: 'companion.environment.create', companionId: companion.id, name, runtimeId }
        : { type: 'companion.environment.bind', companionId: companion.id, name, instanceId });
      if (!response.ok) { setError(response.error); return; }
      let next = response.state;
      if (!next) { const latest = await api.request({ type: 'state' }); if (latest.ok) next = latest.state; }
      if (!next || !hasSharedDshBinding(next)) { setError(zh ? '共享执行环境尚未确认，请刷新实例状态后重试。' : 'The shared executor is not confirmed. Refresh the instance state and retry.'); return; }
      onState(next);
    } catch (cause) { setError(String(cause)); }
    finally { pending.current = false; setBusy(false); }
  };
  const goToLauncher = () => { if (!busy) { onClose(); onOpenLauncher?.(); } };
  return <div className="bot-binding-backdrop" onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); } }}>
    <section className="bot-binding-dialog" role="dialog" aria-modal="true" aria-labelledby="shared-dsh-title" data-shared-dsh-setup>
      <aside className="bot-binding-character">
        <BotAvatar companion={companion as BotCompanion} large />
        <strong>{zh ? '连接所有伙伴' : 'Connect every companion'}</strong>
        <p>{zh ? '共用账号、插件和技能。每位伙伴保留自己的聊天记录与记忆。' : 'Companions share accounts, plugins and skills. Each keeps its own chats and memories.'}</p>
      </aside>
      <div className="bot-binding-main">
        <header>
          <div><span className="bot-binding-eyebrow">{zh ? '只需设置一次' : 'One-time setup'}</span>
            <h2 id="shared-dsh-title">{zh ? '连接共享 DSH' : 'Connect shared DSH'}</h2>
          </div>
          <button type="button" aria-label={zh ? '关闭 DSH 配置' : 'Close DSH setup'} disabled={busy} onClick={onClose}><BotIcon name="close" /></button>
        </header>
        <p className="bot-binding-intro">{zh ? '伙伴通过 DeepSeek Harness（DSH）回复消息、执行任务。' : 'Companions use DeepSeek Harness (DSH) to reply and run tasks.'}</p>
        <div className="bot-binding-body">
          {needsRepair && <p className="bot-binding-error" role="status">{zh ? `「${selected.name}」的运行版本不可用。请在启动器修复或选择其他版本，原有资料会保留。` : `The runtime for “${selected.name}” is unavailable. Repair it in the launcher or choose a different version. Your data is preserved.`}</p>}
          {!state.supported ? <p role="alert">{zh ? '当前系统不支持此 DSH 运行环境。' : 'This system does not support this DSH runtime.'}</p> : needsInstall ? <InstallationSteps zh={zh} /> : <>
            {!!available.length && <div className="bot-binding-modes" role="group" aria-label={zh ? '连接方式' : 'Connection method'}>
              <button type="button" aria-pressed={mode === 'create'} disabled={busy} onClick={() => setMode('create')}><BotIcon name="plus" />{zh ? '新建共享实例' : 'Create shared instance'}</button>
              <button type="button" aria-pressed={mode === 'existing'} disabled={busy} onClick={() => setMode('existing')}><BotIcon name="tasks" />{zh ? '使用已有实例' : 'Use existing instance'}</button>
            </div>}
            <div className="bot-binding-fields">
              {mode === 'create' ? <>
                <label>{zh ? 'DSH 运行版本' : 'DSH runtime version'}
                  <select data-dialog-initial-focus="true" aria-label={zh ? '选择 DSH 版本' : 'Choose DSH version'} value={runtimeId} disabled={busy} onChange={event => setRuntimeId(event.target.value)}>
                    <option value="">{zh ? '请选择已安装的版本' : 'Choose an installed version'}</option>
                    {state.runtimes.map(value => <option key={value.id} value={value.id}>DSH {value.version}</option>)}
                  </select>
                </label>
                <label>{zh ? '实例名称' : 'Instance name'}<input value={name} readOnly aria-readonly="true" /></label>
              </> : <label>{zh ? '共享执行实例' : 'Shared execution instance'}
                <select data-dialog-initial-focus="true" aria-label={zh ? '选择已有实例' : 'Choose existing instance'} value={instanceId} disabled={busy} onChange={event => setInstanceId(event.target.value)}>
                  <option value="">{zh ? '请选择已有实例' : 'Choose an existing instance'}</option>
                  {available.map(value => <option key={value.id} value={value.id}>{value.name} · DSH {state.runtimes.find(runtime => runtime.id === value.runtimeId)?.version ?? '—'}</option>)}
                </select>
              </label>}
              <p className="bot-binding-note">{mode === 'existing' && (zh ? '所有伙伴将共用所选实例的账号、插件和技能。' : 'All companions will use this instance’s accounts, plugins and skills. ')}
                {zh ? '连接后，如顶部显示「DSH 未启动」，点开后选择「启动」。首次聊天前，请在「全局模型」中选择支持 OpenAI Chat Completions 的模型。' : 'If “DSH is stopped” appears at the top, open it and select Start. In Global model, choose a model that supports OpenAI Chat Completions.'}
              </p>
            </div>
          </>}
          {error && <div className="bot-binding-error" role="alert"><BotErrorNotice message={error} zh={zh} /></div>}
        </div>
        <footer>
          {canChoose && onOpenLauncher && <button type="button" disabled={busy} onClick={goToLauncher}>{zh ? '前往启动器' : 'Open launcher'}<BotIcon name="external" /></button>}
          <div>
            <button type="button" disabled={busy} onClick={onClose}>{zh ? '稍后设置' : 'Later'}</button>
            {canChoose ? <button type="button" className="bot-binding-confirm" disabled={busy || !valid} onClick={() => void confirm()}>{busy ? zh ? '正在连接…' : 'Connecting…' : mode === 'create' ? zh ? '创建并共享' : 'Create and share' : zh ? '确认使用' : 'Use this instance'}</button>
              : state.supported && onOpenLauncher && <button type="button" data-dialog-initial-focus="true" className="bot-binding-confirm" disabled={busy} onClick={goToLauncher}>{zh ? '前往启动器' : 'Open launcher'}<BotIcon name="external" /></button>}
          </div>
        </footer>
      </div>
    </section>
  </div>;
}

function InstallationSteps({ zh }: { zh: boolean }) {
  return <ol className="bot-binding-steps">
    <li aria-current="step">
      <strong>{zh ? '先安装一个 DSH 版本' : 'Install a DSH version first'}</strong>
      <p>{zh ? '在启动器点击「获取运行版本」，在推荐版本旁点击「安装版本」。' : 'In the launcher, select Get runtime, then Install version next to the recommended release.'}</p>
    </li>
    <li>
      <strong>{zh ? '创建并启动共享实例' : 'Create and start a shared instance'}</strong>
      <p>{zh ? '安装后点击「创建实例」。回到「伙伴」，点开「DSH 未启动」并选择「启动」。' : 'Select Create instance. Back in Companions, open “DSH is stopped” and select Start.'}</p>
    </li>
    <li>
      <strong>{zh ? '确认全局模型' : 'Check your global model'}</strong>
      <p>{zh ? '在「全局模型」中选择支持 OpenAI Chat Completions 的模型。' : 'In Global model, choose a model that supports OpenAI Chat Completions.'}</p>
    </li>
  </ol>;
}
