import { useEffect, useRef, useState } from 'react';
import type { DshApproval } from '../../shared/dsh-approval';
import type { WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';
import { Icon } from '../Icons';
import { useT } from '../i18n';
import { createShellPortal } from '../ui/ShellStyleScope';
import { DialogShell } from '../ui/patterns/dialog';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import './dsh-approval.css';

type Respond = NonNullable<WorldlineBoxDshLauncherApi['respondApproval']>;

export function DshApprovalHost({ api, paused }: { api?: WorldlineBoxDshLauncherApi; paused: boolean }) {
  const [prompt, setPrompt] = useState<DshApproval | null>(null);
  useEffect(() => api?.onApproval?.(setPrompt), [api]);
  if (!prompt || !api?.respondApproval || paused) return null;
  return createShellPortal(
    <DshApprovalDialog key={prompt.requestId} request={prompt} respond={api.respondApproval} />,
    document.body,
  );
}

function PermissionMark() {
  return <span className="dsh-approval-mark" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
      <path d="M12 2.5 3.8 5.8v5.6c0 4.8 3.5 8.1 8.2 10.1 4.7-2 8.2-5.3 8.2-10.1V5.8Z" fill="currentColor" fillOpacity=".08" />
      <path d="m8.5 11.9 2.3 2.3 4.8-5" />
    </svg>
  </span>;
}

function PluginMark() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="M5.5 5.5H9a2.8 2.8 0 1 1 5.4 0H18a1.5 1.5 0 0 1 1.5 1.5v3.3a2.8 2.8 0 1 1 0 5.4V19a1.5 1.5 0 0 1-1.5 1.5h-3.6a2.8 2.8 0 1 0-5.4 0H5.5A1.5 1.5 0 0 1 4 19v-3.3a2.8 2.8 0 1 0 0-5.4V7a1.5 1.5 0 0 1 1.5-1.5Z" />
  </svg>;
}

function DshApprovalDialog({ request, respond }: { request: DshApproval; respond: Respond }) {
  const t = useT();
  const text = (key: string) => t('launcher.approval.' + key);
  const { action, instance, subject, enabled, version, builds, source, changes, command } = request;
  const plugin = action.startsWith('plugin.') || action.startsWith('connector.');
  const install = action === 'plugin.install' || action === 'plugin.update';
  const purge = action === 'instance.purge' || action === 'instance.purge-archive';
  const withdrawal = action === 'memory.forget' ? request.withdrawal : undefined;
  const destructive = purge || action.endsWith('.delete') || action === 'plugin.remove' || action === 'memory.forget';
  const warning = install ? 'pluginCode' : purge ? 'purge' : action === 'instance.stop' ? 'stop'
    : action === 'instance.repair-plugins' ? 'repair' : action === 'terminal.input' ? 'terminal'
    : action === 'pack.publish' ? (request.draft ? 'draft' : 'publish') : undefined;
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const sent = useRef(false);
  const details = useRef<HTMLPreElement>(null);
  useDialogFocusTrap(true, request.requestId);
  useEffect(() => {
    if (expanded) details.current?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded]);

  async function decide(approved: boolean) {
    if (sent.current) return;
    sent.current = true;
    try {
      if (await respond(request.requestId, approved)) return;
    } catch { /* Keep the prompt visible if IPC is temporarily unavailable. */ }
    sent.current = false;
    setFailed(true);
  }

  return <div className="dialog-backdrop dsh-approval-backdrop" role="presentation">
    <DialogShell dialogId="dsh-approval" className="dsh-approval" data-destructive={destructive}
      onRequestClose={() => void decide(false)}
      title={<><PermissionMark /><span>{text('title.' + action)}
        <small>{t('launcher.approval.actor', { name: request.actor || text('companion') })}</small>
      </span></>}
      headerActions={<button type="button" className="dsh-approval-close" aria-label={t('common.close')} onClick={() => void decide(false)}>
        <Icon name="close" size={20} />
      </button>}
      aria-describedby="dsh-approval-summary"
      footer={<>
        <button type="button" className="dsh-approval-toggle" aria-expanded={expanded} aria-controls="dsh-approval-details"
          onClick={() => setExpanded(value => !value)}>
          <Icon name="chevron" size={15} />{text(expanded ? 'hide' : 'details')}
        </button>
        <button type="button" className="dsh-approval-cancel" data-dialog-initial-focus="true"
          onClick={() => void decide(false)}>{t('common.cancel')}</button>
        <button type="button" className="dsh-approval-allow"
          disabled={action === 'memory.forget' && !withdrawal}
          onClick={event => { if (event.detail <= 1) void decide(true); }}>{text(withdrawal ? 'forgetNote' : builds?.length ? 'allowBuilds' : 'allow')}</button>
      </>}>
      <div id="dsh-approval-summary">
        <div className="dsh-approval-card">
          {(subject || (!instance && !source)) && <div className="dsh-approval-subject">
            <span className="dsh-approval-glyph">{plugin ? <PluginMark /> : <Icon name={action.startsWith('terminal.') ? 'code' : 'box'} size={21} />}</span>
            <div>
              <div className="dsh-approval-name"><strong><bdi>{subject || text('launcher')}</bdi></strong>
                {version && <span><bdi>{plugin && /^\d/.test(version) ? 'v' : ''}{version}</bdi></span>}
              </div>
              {enabled !== undefined && <small>{text(enabled ? 'enable' : 'disable')}</small>}
              {withdrawal && <small>{text(withdrawal.group ? 'groupRoom' : 'privateRoom')}</small>}
            </div>
          </div>}
          {instance && <div className="dsh-approval-row">
            <span>{text('target')}</span>
            <div>{instance.protected && <em>{text('protected')}</em>}<bdi>{instance.name}</bdi></div>
          </div>}
          {(source || install) && <div className="dsh-approval-row">
            <span>{text(install ? 'source' : action === 'pack.publish' ? 'repository' : 'manifest')}</span>
            <bdi>{source || text('defaultSource')}</bdi>
          </div>}
        </div>
        {withdrawal && <>
          <div className="dsh-approval-input">{text('excerpt')}<pre><bdi>{withdrawal.excerpt}</bdi></pre></div>
          <p className="dsh-approval-risk"><Icon name="alert-circle" />{t('launcher.approval.forgetScope', { count: withdrawal.count })}</p>
        </>}
        {action==='apps.enable' && <p className="dsh-approval-note"><Icon name="info" />{text(subject?.includes('盒子') ? 'boxScope':'enableScope')}</p>}
        {instance?.protected && plugin && <p className="dsh-approval-risk"><Icon name="alert-circle" />{text('risk')}</p>}
        {warning && <p className="dsh-approval-note"><Icon name="info" />{text(warning)}</p>}
        {action === 'backup.export' && <p className="dsh-approval-risk"><Icon name="alert-circle" />{t('launcher.exportDescription')}</p>}
        {!!builds?.length && <div className="dsh-approval-risk"><Icon name="alert-circle" />
          <div>{text('builds')}<strong>{builds.join(', ')}</strong></div>
        </div>}
        {(changes || command) && <div className="dsh-approval-input">
          {text(changes ? 'changes' : 'command')}<pre>{changes || JSON.stringify(command)}</pre>
        </div>}
      </div>
      <pre id="dsh-approval-details" ref={details} hidden={!expanded} tabIndex={expanded ? 0 : undefined}>{request.details}</pre>
      {failed && <p role="alert">{text('failed')}</p>}
    </DialogShell>
  </div>;
}
