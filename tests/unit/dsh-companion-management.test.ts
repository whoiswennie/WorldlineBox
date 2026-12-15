import { describe, expect, it, vi } from 'vitest';
import { launcherActions, outsidePluginRequest, type DshManagementTool } from '../../src/main/companion-bot/dsh-tools';
import { manageDsh, type CompanionLauncherPort } from '../../src/main/dsh/companion-management';
import { NativeHostClient } from '../../src/main/dsh/native-host-client';
import type { DshInstance, DshLauncherState, DshOperation } from '../../src/shared/dsh-launcher';

function fixture() {
  const instance = (id: string): DshInstance => ({
    id, name: id, isDefault: id === 'shared', runtimeId: 'runtime', status: 'running', profile: 'web',
    createdAt: '', updatedAt: '', homePath: 'private-home', agentsPath: 'private-agents', workspacePath: 'private-folder', browserPartition: 'private',
  });
  const state: DshLauncherState = {
    supported: true, rootPath: 'private', instances: ['caller','shared','other'].map(instance), operations: [], snapshots: [], packs: [],
    runtimes: [{ id: 'runtime', version: '0.3.0-rc.2', nodeVersion: '24', platform: 'win32-x64', adapter: 'node-cli-web-v1',
      source: 'private-source', sourceSha256: '', contentSha256: '', installedAt: '', fileCount: 1, byteLength: 1 }],
    versions: { source: 'github-npm', stale: false, entries: ['0.3.0-rc.2','0.3.0-rc.10','0.2.0'].map(version => ({
      version, channel: 'rc', recommended: false, nodeRange: '24', releaseUrl: '', integrity: '', notes: 'private-notes',
    })) },
  };
  const client = new NativeHostClient(12345, 'a'.repeat(64), 1);
  const request = vi.spyOn(client, 'request').mockResolvedValue({ items: [] });
  const handle = vi.fn<CompanionLauncherPort['handle']>().mockResolvedValue({ ok: true, state });
  const confirm = vi.fn<CompanionLauncherPort['confirm']>().mockResolvedValue(true);
  const release = vi.fn();
  const host = vi.fn(async () => client);
  const usage = vi.fn<CompanionLauncherPort['usage']>().mockResolvedValue({ native: 'offline', leases: 0, recoveryBlocked: false, busy: false, workbench: false });
  const recordPluginChange = vi.fn<CompanionLauncherPort['recordPluginChange']>().mockResolvedValue(undefined);
  const accountWindow = vi.fn().mockResolvedValue(true);
  const port: CompanionLauncherPort = { state: () => state, handle, confirm, host, usage, accountWindow, recordPluginChange, waitFor: vi.fn(), lease: () => release };
  const run = (args: Record<string, unknown>, tool: DshManagementTool = 'dsh_launcher') =>
    manageDsh(port, tool, args, 'caller', new AbortController().signal);
  return { run, state, handle, confirm, host, request, release, usage, recordPluginChange, accountWindow };
}

const failed: DshOperation = { id: 'job', kind: 'versions.refresh', status: 'failed', label: '', phase: 'checking', startedAt: '', error: 'Authorization: Bearer private-key' };

describe('companion launcher', () => {
  it('uses only current intent and accepted guidance to distinguish login and plugin work', () => {
    const block = (messages: string[], action = 'install') => outsidePluginRequest(messages, 'dsh-bili-scroll', action);
    expect(block(['创建一个新实例，然后帮我登陆'])).toBe(true);
    expect(block(['Sign in to my new DSH instance'])).toBe(true);
    expect(block(['新实例安装插件并登录', '不需要安装插件'])).toBe(true);
    expect(block(['不需要安装插件，但请启用已有插件'], 'toggle')).toBe(false);
    expect(block(['在新实例安装 dsh-bili-scroll 并登录'])).toBe(false);
  });
  it('only initiates a fresh sign-in on the specified instance, without projecting private account fields', async () => {
    const { run, request, accountWindow, release, host } = fixture();
    const login = {type:'instance.login',instanceId:'other'};
    await expect(run({type:'instance.login'})).rejects.toThrow();
    await expect(run({...login,instanceId:'missing'})).rejects.toThrow();
    expect(host).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({status:'signed-out'}).mockResolvedValueOnce({status:'waiting-browser'})
      .mockResolvedValue({status:'credential-stored',url:'private-url',email:'private-email'});
    expect(await run(login)).toMatchObject({status:'awaiting-user',started:true});
    expect(await run(login)).toMatchObject({status:'awaiting-user',started:false});
    expect(await run(login)).toMatchObject({status:'credential-stored'});
    expect(await run({...login,type:'instance.login-status'})).toEqual({status:'credential-stored',instanceId:'other',name:'other'});
    expect(accountWindow.mock.calls.map(([id,start]) => [id,start])).toEqual([['other',true],['other',false],['other',false]]);
    expect(release).toHaveBeenCalledTimes(4);
    request.mockRejectedValueOnce(Object.assign(Error(),{status:404}));
    expect(await run(login)).toMatchObject({status:'manual'});
    expect(accountWindow).toHaveBeenLastCalledWith('other',false,expect.any(AbortSignal));
  });
  it('provides each action schema on demand, omitting secrets and unrelated state', async () => {
    const { run } = fixture();
    for (const action of launcherActions) {
      const help = await run({ type: 'help', action });
      expect(help).toMatchObject({ action, fields: { type: { const: action } } });
      expect(help).not.toHaveProperty('fields.token');
    }
    const result = await run({ type: 'list', limit: 1 });
    expect(result).toMatchObject({ callerId: 'caller', sharedId: 'shared', total: 3, nextOffset: 1, items: [{ instanceId: 'caller', executingThisTurn: true }] });
    for (const view of ['instances','versions','runtimes']) expect(JSON.stringify(await run({ type: 'list', view }))).not.toContain('private');
  });

  it('refreshes and orders official releases numerically, reuses installed versions and never selects a default', async () => {
    const { run, handle, state } = fixture();
    const args = { type: 'runtime.install', version: 'latest' };
    expect(await run(args)).toEqual({ status: 'succeeded', version: '0.3.0-rc.10' });
    expect(handle.mock.calls).toEqual([[{ type: 'versions.refresh' }], [{ type: 'runtime.install', version: '0.3.0-rc.10' }]]);
    state.runtimes[0]!.version = '0.3.0-rc.10';
    expect(await run(args)).toMatchObject({ status: 'installed', runtimeId: 'runtime' });
    expect(handle).toHaveBeenCalledTimes(3);
    await run({ type: 'instance.upgrade-official', instanceId: 'other', expectedRuntimeId: 'previous', version: 'latest' });
    expect(handle).toHaveBeenLastCalledWith({ type: 'instance.upgrade-official', instanceId: 'other', expectedRuntimeId: 'previous', version: '0.3.0-rc.10' });
  });

  it('does not install from a stale catalogue, cancelled or failed refresh', async () => {
    const { run, handle, state } = fixture();
    const args = { type: 'runtime.install', version: 'latest' };
    state.versions!.stale = true;
    await expect(run(args)).rejects.toThrow(/未安装/);
    state.versions!.stale = false;
    handle.mockResolvedValueOnce({ ok: true, cancelled: true });
    expect(await run(args)).toMatchObject({ installationStarted: false });
    state.operations.push(failed);
    handle.mockResolvedValueOnce({ ok: true, operationId: 'job' });
    const result = await run(args);
    expect(result).toMatchObject({ installationStarted: false, status: 'failed' });
    expect(JSON.stringify(result)).not.toContain('private-key');
    expect(handle.mock.calls.every(([item]) => item.type === 'versions.refresh')).toBe(true);
  });

  it('protects both caller and shared instance including operation retries', async () => {
    const { run, state, handle } = fixture();
    state.operations.push({ ...failed, retryRequest: { type: 'instance.upgrade-official', instanceId: 'caller', expectedRuntimeId: 'runtime', version: '0.4.0' } });
    await expect(run({ type: 'operation.retry', operationId: 'job' })).rejects.toThrow(/中断/);
    for (const instanceId of ['caller','shared']) for (const type of ['instance.stop','instance.purge','instance.archive'])
      await expect(run({ type, instanceId })).rejects.toThrow(/中断/);
    await expect(run({ type: 'instance.default', instanceId: 'other' })).rejects.toThrow(/切换/);
    state.instances[2]!.isBundled = true;
    await expect(run({ type: 'instance.stop', instanceId: 'other' })).rejects.toThrow(/中断/);
    await expect(run({ type: 'instance.repair-plugins', instanceId: 'other' })).rejects.toThrow();
    await expect(run({ type: 'terminal.open' })).rejects.toThrow(/指定实例/);
    await expect(run({ type: 'pack.publish', token: 'private' })).rejects.toThrow(/凭据/);
    expect(handle).not.toHaveBeenCalled();
  });

  it('never falls back to the caller and never proceeds after a declined edit', async () => {
    const { run, confirm, host, handle } = fixture();
    await expect(run({ type: 'instance.start', instanceId: 'gone' })).rejects.toThrow(/不存在/);
    await expect(run({ action: 'list', instanceId: 'gone' }, 'dsh_plugins_read')).rejects.toThrow(/不存在/);
    confirm.mockResolvedValue(false);
    for (const instanceId of ['caller','shared']) {
      expect(await run({ action: 'toggle', instanceId, target: 'ui-cua', enabled: true }, 'dsh_plugins_edit')).toMatchObject({ status: 'cancelled' });
    }
    expect(await run({ action: 'install', instanceId: 'other', target: 'pkg', spec: 'pkg', version: '1.0.0' }, 'dsh_plugins_edit')).toMatchObject({ status: 'cancelled' });
    expect(await run({ type: 'instance.purge', instanceId: 'other' })).toMatchObject({ status: 'cancelled' });
    expect(host).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it('shows the exact plugin source, target, build permissions and protected context before installation', async () => {
    const { run, confirm, host } = fixture();
    confirm.mockResolvedValue(false);
    await run({ action: 'install', instanceId: 'caller', target: 'dsh-bili-scroll', spec: 'dsh-bili-scroll@2.5.4',
      version: '2.5.4', approvedBuilds: ['dep'] }, 'dsh_plugins_edit');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ action: 'plugin.install', instance: { id: 'caller', protected: true },
      subject: 'dsh-bili-scroll', source: 'dsh-bili-scroll@2.5.4', version: '2.5.4', enabled: true, builds: ['dep'] });
    expect(host).not.toHaveBeenCalled();
  });

  it('keeps local publishing credentials out of the dialog, including technical details', async () => {
    const { run, confirm } = fixture();
    confirm.mockResolvedValue(false);
    vi.stubEnv('GH_TOKEN', 'private-publish-token');
    try {
      await run({ type: 'pack.publish', packId: 'demo', repository: 'user/demo', tag: 'v1' });
      expect(confirm.mock.calls[0]?.[0]).toMatchObject({ action: 'pack.publish', subject: 'demo', source: 'user/demo', version: 'v1', draft: true });
      expect(JSON.stringify(confirm.mock.calls)).not.toContain('private-publish-token');
    } finally { vi.unstubAllEnvs(); }
  });

  it('diagnoses held instances, rechecks after consent and leaves the active host untouched', async () => {
    const { run, handle, confirm, usage, state, host } = fixture();
    const idle = { native: 'idle' as const, leases: 0, recoveryBlocked: false, busy: false, workbench: true };
    usage.mockResolvedValueOnce(idle);
    expect(await run({ type: 'instance.diagnose', instanceId: 'other' }))
      .toMatchObject({ workbench: true, protected: false, canStop: true, blocked: true, offlineReady: false });
    expect(host).not.toHaveBeenCalled();
    usage.mockResolvedValueOnce(idle);
    expect(await run({ type: 'instance.upgrade', instanceId: 'other', runtimeId: 'new' })).toMatchObject({ status: 'blocked' });
    usage.mockResolvedValueOnce(idle).mockResolvedValueOnce({ ...idle, native: 'active', leases: 1 });
    expect(await run({ type: 'instance.stop', instanceId: 'other' })).toMatchObject({ status: 'blocked', leases: 1 });
    expect(confirm).toHaveBeenCalledOnce();
    expect(handle).not.toHaveBeenCalled();
    state.instances[2]!.status = 'failed';
    await run({ type: 'instance.repair-plugins', instanceId: 'other' });
    expect(handle).toHaveBeenCalledExactlyOnceWith({ type: 'instance.repair-plugins', instanceId: 'other' });
    await expect(run({ type: 'instance.repair-plugins', instanceId: 'caller' })).rejects.toThrow(/中断/);
  });

  it('records a restart requirement for the target without restarting a shared host', async () => {
    const { run, confirm, request, recordPluginChange, handle } = fixture();
    request.mockResolvedValue({ application: 'restart-required' });
    await run({ action: 'toggle', instanceId: 'caller', target: 'demo', enabled: true }, 'dsh_plugins_edit');
    expect(confirm).toHaveBeenCalledOnce();
    expect(recordPluginChange).toHaveBeenCalledExactlyOnceWith('caller', { application: 'restart-required' });
    expect(handle).not.toHaveBeenCalled();
  });

  it('rejects unknown arguments and credentials, scopes the bridge request and releases the lease on failure', async () => {
    const { run, request, release, host } = fixture();
    const args = { action: 'inspect', instanceId: 'other', spec: 'pkg' };
    await expect(run({ ...args, instance: 'caller' }, 'dsh_plugins_read')).rejects.toThrow();
    await expect(run({ ...args, spec: 'https://user:password@site/pkg' }, 'dsh_plugins_read')).rejects.toThrow();
    expect(host).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(Error('disconnected'));
    await expect(run(args, 'dsh_plugins_read')).rejects.toThrow('disconnected');
    expect(host).toHaveBeenCalledWith('other', expect.any(AbortSignal));
    expect(request).toHaveBeenCalledWith('/plugins/page', { action: 'inspect', spec: 'pkg' }, expect.any(AbortSignal), 600000);
    expect(release).toHaveBeenCalledOnce();
  });
});
