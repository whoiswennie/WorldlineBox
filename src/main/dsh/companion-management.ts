import { z } from 'zod';
import { launcherApprovalActions, type DshApprovalContent } from '../../shared/dsh-approval';
import { dshLauncherRequestSchema, type DshLauncherRequest, type DshLauncherResponse, type DshLauncherState, type DshOperation } from '../../shared/dsh-launcher';
import { compareDshVersions } from '../../shared/dsh-version-order';
import { launcherAccount, launcherActions, launcherDiagnosis, launcherHelp, launcherList, launcherStatus, pluginEdit, pluginRead, type DshManagementTool } from '../companion-bot/dsh-tools';
import type { InstanceService } from './instance-service';
import { abortable } from '../companion-bot/abortable';
import { redact } from './files';
import type { NativeHostClient } from './native-host-client';

export interface CompanionLauncherPort {
  state(): DshLauncherState;
  handle(request: DshLauncherRequest): Promise<DshLauncherResponse>;
  waitFor(operationId: string): Promise<void>;
  confirm(content: DshApprovalContent): Promise<boolean>;
  host(instanceId: string, signal: AbortSignal): Promise<NativeHostClient>;
  accountWindow?(instanceId: string, start: boolean, signal: AbortSignal): Promise<boolean>;
  usage(instanceId: string, signal: AbortSignal): Promise<Awaited<ReturnType<InstanceService['inspectUsage']>> & { workbench: boolean }>;
  recordPluginChange: InstanceService['recordPluginChange'];
  lease(instanceId: string): () => void;
}

const operationSummary = ({ id, kind, instanceId, createdInstanceId, status, phase, progress, error, download }: DshOperation) =>
  ({ operationId: id, kind, instanceId, createdInstanceId, status, phase, progress, error: error && redact(error).slice(0, 800), download });
function operation(port: CompanionLauncherPort, id: string) {
  const item = port.state().operations.find(row => row.id === id);
  if (!item) throw Error('操作记录不存在，请重新查询启动器。');
  return item;
}
async function waitFor(port: CompanionLauncherPort, id: string, waitMs: number, signal: AbortSignal) {
  if (waitMs && operation(port, id).status === 'running') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await abortable(Promise.race([port.waitFor(id), new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); })]), signal);
    } finally { clearTimeout(timer); }
  }
  return operationSummary(operation(port, id));
}

function list(state: DshLauncherState, callerId: string, input: z.infer<typeof launcherList>) {
  const { view, offset = 0, limit = 10, query } = input;
  const instance = (item: DshLauncherState['instances'][number]) => ({
    instanceId: item.id, name: item.name, status: item.status, runtimeId: item.runtimeId, restartRequired: item.restartRequired,
    version: state.runtimes.find(runtime => runtime.id === item.runtimeId)?.version, bundled: !!item.isBundled,
    shared: item.isDefault, executingThisTurn: item.id === callerId,
    protected: item.isDefault || !!item.isBundled || item.id === callerId,
  });
  const rows = () => {
    switch (view) {
      case 'instances': return state.instances.map(instance);
      case 'archived': return (state.archivedInstances ?? []).map(item => ({ ...instance(item), archivedAt: item.archivedAt, purgePending: item.purgePending }));
      case 'runtimes': return state.runtimes.map(({ id, version, nodeVersion }) => ({ runtimeId: id, version, nodeVersion }));
      case 'versions': return (state.versions?.entries ?? []).map(({ version, channel, recommended, publishedAt, nodeRange }) =>
        ({ version, channel, recommended, publishedAt, nodeRange }));
      case 'operations': return state.operations.map(operationSummary);
      case 'snapshots': return state.snapshots.map(({ id, name, instanceId, runtimeId, createdAt }) => ({ snapshotId: id, name, instanceId, runtimeId, createdAt }));
      case 'packs': return state.packs.map(({ id, name, version, runtimeVersion }) => ({ packId: id, name, version, runtimeVersion }));
      case 'publications': return (state.packPublications ?? []).map(({ packId, repository, tag, releaseUrl }) => ({ packId, repository, tag, releaseUrl }));
      case 'terminals': return (state.cli?.terminals ?? []).map(({ id, instanceId, runtimeVersion, status }) => ({ terminalId: id, instanceId, runtimeVersion, status }));
    }
  };
  const all = rows().filter(row => !query || JSON.stringify(row).toLowerCase().includes(query.toLowerCase()));
  const items = all.slice(offset, offset + limit);
  return { view, callerId, sharedId: state.instances.find(item => item.isDefault)?.id, items, total: all.length,
    nextOffset: offset + items.length < all.length ? offset + items.length : null,
    ...(view === 'versions' && { stale: state.versions?.stale ?? true, fetchedAt: state.versions?.fetchedAt }) };
}

async function dispatch(port: CompanionLauncherPort, request: DshLauncherRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await port.handle(request);
  if (!result.ok) throw Error(redact(result.error));
  if (result.cancelled) return { status: 'cancelled' };
  if (result.operationId) return waitFor(port, result.operationId, 3000, signal);
  // Renderer responses can include terminal scrollback, paths, network settings and release bodies.
  return { status: 'succeeded', instanceId: result.instanceId, removedOperations: result.removedOperations,
    text: result.text && redact(result.text).slice(-4000), reviewedManifestSha256: result.reviewedManifestSha256,
    packDistribution: result.packDistribution };
}

function resolveTarget(state: DshLauncherState, id: string) {
  const item = state.instances.find(instance => instance.id === id);
  if (!item) throw Error('目标实例不存在或已归档。请先查 list，不会改用默认实例。');
  return item;
}

async function diagnose(port: CompanionLauncherPort, id: string, callerId: string, signal: AbortSignal) {
  resolveTarget(port.state(), id);
  const usage = await port.usage(id, signal);
  const state = port.state(), item = resolveTarget(state, id);
  const protectedTarget = item.isDefault || !!item.isBundled || item.id === callerId;
  const operations = state.operations.filter(op => op.instanceId === id && op.status === 'running').map(op => op.id);
  const terminals = (state.cli?.terminals ?? []).filter(t => t.instanceId === id && t.status === 'running').map(t => t.id);
  const inUse = usage.busy || usage.recoveryBlocked || usage.leases > 0 || operations.length > 0
    || usage.native === 'active' || usage.native === 'unknown';
  const blocked = inUse || terminals.length > 0 || usage.workbench;
  const next = protectedTarget ? '保持本实例和执行绑定，试验用 instance.create 新建独立实例。'
    : usage.recoveryBlocked ? '尚未确认旧进程已退出，保留原数据。请从启动器查看实例日志。'
    : inUse ? '等待任务结束后重新诊断。有操作号时用 operation.status，勿强杀进程。'
    : terminals.length ? '确认没有未保存工作后，用 terminal.close 逐个关闭目标实例的终端。'
    : usage.workbench ? '工作台打开中，保存后经用户确认用 instance.stop 关闭，再复查。'
    : usage.native === 'idle' ? '实例运行中且空闲。需要离线操作时先 instance.stop。'
    : '可进行离线维护。启动失败先用 runtime.verify 校验，再按故障原因决定是否修复插件。';
  return { instanceId: id, name: item.name, runtimeId: item.runtimeId, state: item.status, restartRequired: !!item.restartRequired,
    protected: protectedTarget, ...usage, operations, terminals, blocked, next,
    canStop: !protectedTarget && !inUse, offlineReady: !blocked && usage.native === 'offline',
    lastError: item.lastError && redact(item.lastError).slice(0, 500) };
}

function approvalDetails(value: unknown) {
  return redact(JSON.stringify(value, (key, item) =>
    /token|password|secret|api[_-]?key|authorization|cookie/i.test(key) ? '[redacted]' : item, 2));
}

function pluginApproval(input: z.infer<typeof pluginEdit>, name: string, protectedTarget: boolean): DshApprovalContent {
  const action = input.action === 'toggle' || input.action === 'connector'
    ? `${input.action === 'connector' ? 'connector' : 'plugin'}.${input.enabled ? 'enable' : 'disable'}` as const
    : `plugin.${input.action}` as const;
  return {
    action, subject: input.target, details: approvalDetails(input),
    instance: { id: input.instanceId, name, protected: protectedTarget },
    ...('version' in input && { version: input.version, source: input.spec && redact(input.spec), builds: input.approvedBuilds }),
    ...(input.action === 'install' && { enabled: input.enabled ?? true }),
    ...(input.action === 'configure' && { changes: approvalDetails(input.changes) }),
  };
}

const accountStates = z.enum(['signed-out','credential-stored','initializing','waiting-browser','exchanging','committing','failed','cancelled','expired','unavailable']);
export type AccountPort = Pick<CompanionLauncherPort, 'state' | 'host' | 'lease' | 'accountWindow'>;
export async function manageAccount(port: AccountPort, input: z.infer<typeof launcherAccount>, signal: AbortSignal) {
  const { instanceId, type } = input;
  const target = resolveTarget(port.state(), instanceId);
  const release = port.lease(instanceId);
  try {
    const client = await port.host(instanceId, signal);
    const read = async () => {
      const result = await client.request<{ status: unknown }>('/account/status', {}, signal, 8000)
        .catch(error => { if (error?.status === 404) return { status: 'unavailable' }; throw error; });
      return accountStates.catch('unavailable').parse(result?.status);
    };
    const status = await read();
    signal.throwIfAborted();
    const current = resolveTarget(port.state(), instanceId);
    if (current.runtimeId !== target.runtimeId || current.name !== target.name) throw Error('目标实例已变化，请先重新查看。');
    const identity = { instanceId, name: current.name };
    if (type === 'instance.login-status') return { ...identity, status };
    const start = ['signed-out','cancelled','expired','failed'].includes(status);
    const accepted = await port.accountWindow?.(instanceId, start, signal);
    signal.throwIfAborted();
    if (!accepted || status === 'unavailable') return { ...identity, status: 'manual',
      next: '此工作台的登录入口暂不可用。请用户在该实例的账号菜单中登录，无需安装插件或操作桌面。' };
    if (status === 'credential-stored') return { ...identity, status, next: '目标实例已有本地登录凭据，未切换账号。' };
    return { ...identity, status: 'awaiting-user', started: start,
      next: '请用户在 DSH 的官方登录窗口或浏览器完成授权。完成后用 instance.login-status 检查。不要索取验证码、密钥或反复发起登录。' };
  } finally { release(); }
}

async function plugins(port: CompanionLauncherPort, tool: DshManagementTool, args: Record<string, unknown>, callerId: string, signal: AbortSignal) {
  const edit = tool === 'dsh_plugins_edit' ? pluginEdit.parse(args) : undefined;
  const input = edit ?? pluginRead.parse(args);
  const { instanceId, ...request } = input;
  const target = resolveTarget(port.state(), instanceId);
  const shared = target.isDefault || !!target.isBundled || target.id === callerId;
  if (edit && (shared || ['install','remove','update'].includes(edit.action))) {
    if (!await port.confirm(pluginApproval(edit, target.name, shared)))
      return { status: 'cancelled', instanceId };
  }
  signal.throwIfAborted();
  const release = port.lease(instanceId);
  try {
    const client = await port.host(instanceId, signal);
    signal.throwIfAborted();
    const current = resolveTarget(port.state(), instanceId);
    if (current.runtimeId !== target.runtimeId || current.isDefault !== target.isDefault || current.name !== target.name)
      throw Error('目标实例已变化，请重新查看后操作。');
    const value = await client.request<{ application?: string }>('/plugins/page', request, signal, 600000);
    if (tool === 'dsh_plugins_edit' && value.application && ['applied','overridden','restart-required'].includes(value.application))
      await port.recordPluginChange(instanceId, value);
    return { instanceId, name: current.name, source: 'native-plugin-page', data: value };
  } finally { release(); }
}

type ApprovalAction = typeof launcherApprovalActions[number];
function needsApproval(request: DshLauncherRequest): request is Extract<DshLauncherRequest, { type: ApprovalAction }> {
  return launcherApprovalActions.some(action => action === request.type);
}
const needsOffline = new Set(['instance.repair-plugins','instance.archive','instance.purge','instance.clone','snapshot.create','backup.export','pack.create']);
const allowed = new Set<string>(launcherActions);

export async function manageDsh(port: CompanionLauncherPort, tool: DshManagementTool, args: Record<string, unknown>, callerId: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const state = port.state();
  if (!state.supported) throw Error('此平台不支持 DSH 启动器。');
  resolveTarget(state, callerId);
  if (tool !== 'dsh_launcher') return plugins(port, tool, args, callerId, signal);
  if (args.type === 'list') return list(state, callerId, launcherList.parse(args));
  if (args.type === 'instance.login' || args.type === 'instance.login-status') return manageAccount(port, launcherAccount.parse(args), signal);
  if (args.type === 'instance.diagnose') return diagnose(port, launcherDiagnosis.parse(args).instanceId, callerId, signal);
  if (args.type === 'operation.status') {
    const { operationId, waitMs } = launcherStatus.parse(args);
    return waitFor(port, operationId, waitMs ?? 0, signal);
  }
  if (args.type === 'help') {
    const { action } = launcherHelp.parse(args);
    if (action === 'instance.login' || action === 'instance.login-status') return { action,
      fields: { type: { const: action }, instanceId: { type: 'string' } }, required: ['type','instanceId'],
      note: '使用指定实例的 DeepSeek 账号。登录会打开工作台，状态查询只读取账号状态。不要索取密钥、截图或安装插件。' };
    const schema = dshLauncherRequestSchema.options.find(option => option.shape.type.value === action)!;
    const { properties, required } = z.toJSONSchema(schema, { io: 'input' });
    if (properties) delete properties.token;
    return { action, fields: properties, required: required?.filter(key => key !== 'token'),
      note: action === 'pack.publish' ? '仅使用本机配置的 GitHub 令牌，禁止在聊天中传递。' : undefined };
  }
  if (typeof args.type !== 'string' || !allowed.has(args.type) || 'token' in args)
    throw Error('请使用列出的启动器操作。伙伴不能切换共享执行实例，也不能通过聊天传入凭据。');
  const latest = args.version === 'latest' && (args.type === 'runtime.install' || args.type === 'instance.upgrade-official');
  const publishing = args.type === 'pack.publish';
  const token = publishing && (process.env.GH_TOKEN || process.env.GITHUB_TOKEN);
  if (publishing && !token) throw Error('未配置本机 GitHub 令牌，请在启动器中发布。');
  const parsed = dshLauncherRequestSchema.safeParse({ ...args, ...(latest && { version: '0.0.0' }), ...(token && { token }) });
  if (!parsed.success) throw Error('参数不匹配，请用 help 和 action 查看该操作的字段。');
  const request = parsed.data;
  if (request.type === 'operation.retry') {
    const item = operation(port, request.operationId);
    if (item.status === 'running' || !item.retryRequest) throw Error('该操作不可重试。');
    return manageDsh(port, tool, item.retryRequest, callerId, signal);
  }
  if (request.type === 'terminal.open' && !request.instanceId) throw Error('打开终端必须指定实例。');
  if ('terminalId' in request || request.type.startsWith('terminal.') && request.type !== 'terminal.open') {
    if (!('terminalId' in request) || !request.terminalId || !state.cli?.terminals?.some(row => row.id === request.terminalId))
      throw Error('请先读取 terminals，指定准确的 terminalId。');
  }
  const check = () => {
    const now = port.state();
    const id = 'instanceId' in request ? request.instanceId
      : 'terminalId' in request ? now.cli?.terminals?.find(row => row.id === request.terminalId)?.instanceId
      : 'operationId' in request ? operation(port, request.operationId).instanceId : undefined;
    const item = id && 'instanceId' in request && !['instance.unarchive','instance.purge-archive'].includes(request.type)
      ? resolveTarget(now, id) : now.instances.find(row => row.id === id);
    if (item && (item.isBundled || item.isDefault || item.id === callerId)
      && ['instance.archive','instance.purge','instance.stop','instance.repair-plugins','instance.upgrade','instance.upgrade-official','terminal.input'].includes(request.type))
      throw Error('不能中断伙伴正在使用的实例或改动其执行绑定。请创建独立实例。');
    if (request.type === 'operation.cancel' && operation(port, request.operationId).kind === 'runtime.bundle')
      throw Error('不能中断内置兜底实例的准备工作。');
    return item;
  };
  const instance = check();
  const preflight = async () => {
    if (!instance || !needsOffline.has(request.type) && !['instance.stop','instance.upgrade','instance.upgrade-official'].includes(request.type)) return;
    const info = await diagnose(port, instance.id, callerId, signal);
    const available = request.type === 'instance.stop' ? info.canStop
      : needsOffline.has(request.type) ? info.offlineReady : !info.blocked;
    if (!available) return { ...info, status: 'blocked', blocked: true };
  };
  const blocked = await preflight();
  if (blocked) return blocked;
  if (request.type === 'instance.start') {
    await port.host(request.instanceId, signal);
    return { status: 'succeeded', instanceId: request.instanceId, state: resolveTarget(port.state(), request.instanceId).status };
  }
  if (latest && (request.type === 'runtime.install' || request.type === 'instance.upgrade-official')) {
    const refresh = await port.handle({ type: 'versions.refresh' });
    if (!refresh.ok) throw Error(redact(refresh.error));
    if (refresh.cancelled) return { status: 'cancelled', step: 'versions.refresh', installationStarted: false };
    if (refresh.operationId) {
      const done = await waitFor(port, refresh.operationId, 30000, signal);
      if (done.status !== 'succeeded') return { ...done, step: 'versions.refresh', installationStarted: false };
    }
    const versions = port.state().versions;
    const next = versions?.entries.slice().sort((a, b) => compareDshVersions(b.version, a.version))[0];
    if (!next || versions?.stale) throw Error('官方版本目录不可用，未安装。');
    request.version = next.version;
    const existing = port.state().runtimes.find(runtime => runtime.version === request.version);
    if (request.type === 'runtime.install' && existing) return { status: 'installed', version: next.version, runtimeId: existing.id };
  }
  if (needsApproval(request)) {
    const target = instance ?? (request.type === 'instance.purge-archive'
      ? state.archivedInstances?.find(row => row.id === request.instanceId) : undefined);
    const subject = 'packId' in request ? state.packs.find(pack => pack.id === request.packId)?.name ?? request.packId
      : 'snapshotId' in request ? state.snapshots.find(snapshot => snapshot.id === request.snapshotId)?.name ?? request.snapshotId
      : 'runtimeId' in request ? state.runtimes.find(runtime => runtime.id === request.runtimeId)?.version ?? request.runtimeId
      : 'terminalId' in request ? request.terminalId
      : 'instanceId' in request && !target ? request.instanceId : undefined;
    if (!await port.confirm({
      action: request.type, subject,
      // Never serialize the parsed publish request, which contains a local GitHub token.
      details: approvalDetails(args),
      instance: target && { id: target.id, name: target.name, protected: !!target.isBundled || target.isDefault || target.id === callerId },
      ...(request.type === 'pack.publish' && { source: request.repository, version: request.tag, draft: request.draft }),
      ...(request.type === 'pack.import-url' && { source: redact(request.manifestUrl) }),
      ...(request.type === 'terminal.input' && { command: redact(request.text) }),
    })) return { status: 'cancelled' };
    const changed = await preflight();
    if (changed) return changed;
  }
  check();
  const result = await dispatch(port, request, signal);
  return 'version' in request ? { ...result, version: request.version } : result;
}
