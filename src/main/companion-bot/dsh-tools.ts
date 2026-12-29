import type { OperationPolicy } from './operation-approval';
import { z } from 'zod';
import type { BotDshTool } from './dsh-brain';
import type { BotApprovalEntry } from '../../shared/companion-bot';
import type { DshLauncherRequest } from '../../shared/dsh-launcher';
import { toolParameters } from './companion-management-schema';

// Never change the execution default or bind a companion as part of managing another Host.
export const launcherActions = [
  'versions.refresh', 'runtime.install', 'runtime.verify', 'runtime.import', 'runtime.delete', 'runtime.cleanup', 'runtime.bundle',
  'instance.create', 'instance.rename', 'instance.clone', 'instance.start', 'instance.stop', 'instance.open', 'instance.repair-plugins',
  'instance.upgrade', 'instance.upgrade-official', 'instance.archive', 'instance.unarchive', 'instance.purge',
  'instance.purge-archive', 'instance.folder', 'instance.logs',
  'snapshot.create', 'snapshot.restore', 'snapshot.delete', 'backup.export', 'backup.import',
  'pack.create', 'pack.install', 'pack.delete', 'pack.import', 'pack.export', 'pack.inspect-url', 'pack.import-url', 'pack.distribute', 'pack.publish',
  'operation.cancel', 'operation.clear-finished', 'operation.pause', 'operation.resume', 'operation.retry',
  'cli.select', 'cli.install-command', 'terminal.open', 'terminal.input', 'terminal.resize', 'terminal.select', 'terminal.close',
  'terminal.clear', 'terminal.export', 'terminal.remove',
] as const satisfies readonly DshLauncherRequest['type'][];

const id = z.string().regex(/^[a-z0-9-]{1,80}$/);
const paging = { offset: z.int().min(0).max(100000).optional(), limit: z.int().min(1).max(25).optional() };
export const launcherList = z.strictObject({
  type: z.literal('list'), view: z.enum(['instances','archived','runtimes','versions','operations','snapshots','packs','terminals','publications']).default('instances'),
  ...paging, query: z.string().trim().max(120).optional(),
});
export const launcherStatus = z.strictObject({ type: z.literal('operation.status'), operationId: id, waitMs: z.int().min(0).max(30000).optional() });
const accountActions = ['instance.login','instance.login-status'] as const;
export const launcherHelp = z.strictObject({ type: z.literal('help'), action: z.enum([...launcherActions, ...accountActions]) });
const instanceId = id.describe('从 dsh_launcher list 读取的目标实例 ID。禁止用名字猜测。');
export const launcherAccount = z.strictObject({ type: z.enum(accountActions), instanceId });

/** Check the current user turn and accepted steering only. Old plugin work in
 * the same thread does not authorize new installs when opening an account. */
export function outsidePluginRequest(instructions: string[], target: string, action: unknown): boolean {
  const current = instructions.join('\n').normalize('NFKC').toLowerCase();
  if (action === 'install' && /(?:不需要|不要|不用|无需|别|禁止|不允许|停止|取消|不再|先不)[^,。！？\n]{0,16}(?:插件|plugin)|(?:插件|plugin)[^,。！？\n]{0,12}(?:不要装|不用装|不要安装|不需要安装)|\b(?:no|don't|do not|without|skip)\b[^\n.,]{0,30}\bplugins?\b/iu.test(current)) return true;
  const login = /登[录陆]|\b(?:log|sign)[ -]?in\b/iu.test(current);
  const instance = /实例|dsh|deepseek|启动器|harness|\binstance\b/iu.test(current);
  const mentioned = /插件|扩展|连接器|\b(?:plugins?|extensions?|connectors?)\b/iu.test(current)
    || !!target && current.includes(target.toLowerCase());
  return login && instance && !mentioned;
}
export const launcherDiagnosis = z.strictObject({ type: z.literal('instance.diagnose'), instanceId });
const target = z.string().trim().min(1).max(220);
const spec = z.string().trim().min(1).max(2048).refine(v => !/\p{Cc}|^-|:\/{2}[^/]*@|[?&](token|key|auth|access_token)=/iu.test(v));
const version = z.string().trim().min(1).max(128);
const read = { instanceId };
const write = { instanceId, target };
const kind = z.enum(['builtin','bundle','connector']).optional();
const modelRoute = z.strictObject({ provider: target, model: target });
const models = z.array(modelRoute).max(64);
const changes = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,100}$/),
  z.union([z.string().max(1000),z.boolean(),z.number(),modelRoute,models,z.array(z.string().max(360)).max(64)]));
export const pluginRead = z.discriminatedUnion('action', [
  z.strictObject({ ...read, action: z.literal('list'), ...paging, kind, query: z.string().trim().max(120).optional() }),
  z.strictObject({ ...read, action: z.literal('detail'), target }),
  z.strictObject({ ...read, action: z.literal('inspect'), spec: spec.optional(), target: target.optional() }),
  z.strictObject({ ...read, action: z.literal('versions'), target, ...paging }),
]);
export const pluginEdit = z.discriminatedUnion('action', [
  z.strictObject({ ...write, action: z.literal('toggle'), enabled: z.boolean() }),
  z.strictObject({ ...write, action: z.literal('connector'), enabled: z.boolean(), revision: target }),
  z.strictObject({ ...write, action: z.literal('configure'), ns: target, revision: z.int().nonnegative(), changes: changes.refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 16) }),
  z.strictObject({ ...write, action: z.literal('install'), version, spec: spec.optional(), enabled: z.boolean().optional(), approvedBuilds: z.array(target).max(32).optional() }),
  z.strictObject({ ...write, action: z.literal('remove') }),
  z.strictObject({ ...write, action: z.literal('update'), version, spec: spec.optional(), approvedBuilds: z.array(target).max(32).optional() }),
]);
export type DshManagementTool = 'dsh_launcher' | 'dsh_plugins_read' | 'dsh_plugins_edit';
export type DshManagementCall = (name: DshManagementTool, args: Record<string, unknown>, callerId: string, signal: AbortSignal,
  actor?: string, onApproval?: (entry: BotApprovalEntry) => void, policy?: OperationPolicy) => Promise<unknown>;

export const dshManagementTools: BotDshTool[] = [
  { name: 'dsh_launcher', description: '管理 DSH 启动器。新建后用 createdInstanceId。登录 DSH 用 instance.login 加 instanceId，用户授权后用 instance.login-status 核实。无需插件、终端、截图或桌面操作。list 查看各页，help 加 action 查单项参数。instance.diagnose 查占用和修复步骤。参数放顶层。operation.status 跟踪 operationId。runtime.install 和 instance.upgrade-official 支持 version=latest。',
    parameters: toolParameters(z.strictObject({
      type: z.enum(['list','help','instance.diagnose','operation.status',...accountActions,...launcherActions]), action: launcherHelp.shape.action.optional(),
      view: launcherList.shape.view.removeDefault().optional(), query: launcherList.shape.query, ...paging,
      operationId: id.optional(), waitMs: launcherStatus.shape.waitMs, instanceId: instanceId.optional(), runtimeId: id.optional(),
      expectedRuntimeId: id.optional(), packId: id.optional(), snapshotId: id.optional(), terminalId: target.optional(),
      name: z.string().max(100).optional(), version: version.optional(), ifStale: z.boolean().optional(),
      scope: z.enum(['home','agents','workspace','logs','root']).optional(), sourceKind: z.literal('directory').optional(),
      text: z.string().max(65536).optional(), rows: z.int().optional(), cols: z.int().optional(),
      manifestUrl: z.string().optional(), reviewedManifestSha256: z.string().optional(), downloadUrl: z.string().optional(),
      repository: target.optional(), tag: target.optional(), title: target.optional(), notes: z.string().optional(), draft: z.boolean().optional(),
    })) },
  { name: 'dsh_plugins_read', description: '读取指定实例的原生插件页，会启动该实例。list 分页搜索，detail 查 target 的状态与可编辑字段。inspect 预检官方 target 或第三方 spec。versions 查已安装包的可用更新。',
    parameters: toolParameters(z.strictObject({ ...read, action: z.enum(['list','detail','inspect','versions']), ...paging,
      query: launcherList.shape.query, kind, target: target.optional(), spec: spec.optional() })) },
  { name: 'dsh_plugins_edit', description: '只修改指定实例。toggle 必填 enabled。configure 取 detail 中的 ns、revision 和要修改的 changes 键值。install 填预检的 target 包名和精确 version，第三方同时填 spec。update 需精确 version。remove 卸载可移除插件。',
    parameters: toolParameters(z.strictObject({ ...write, action: z.enum(['toggle','connector','configure','install','update','remove']), enabled: z.boolean().optional(),
      ns: target.optional(), revision: z.union([z.int().nonnegative(),target]).optional(), changes: changes.optional(), spec: spec.optional(),
      version: version.optional(), approvedBuilds: z.array(target).max(32).optional() })) },
];
