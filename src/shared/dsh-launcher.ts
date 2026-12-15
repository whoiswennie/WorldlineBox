import { z } from 'zod';
import type { DshApproval } from './dsh-approval';
import { dshPackDistributionSchema, dshPackPublicationSchema, dshRepositorySchema } from './dsh-pack-distribution';
import { dshTaskCapabilitiesSchema } from './dsh-task-spec';
import { dshVersionPattern } from './dsh-version-order';

export const DSH_LAUNCHER_CHANNEL = 'worldlinebox:dsh-launcher';
export const DSH_LAUNCHER_CHANGED_CHANNEL = 'worldlinebox:dsh-launcher:changed';
export const DSH_TERMINAL_OUTPUT_CHANNEL = 'worldlinebox:dsh-launcher:terminal-output';

const id = z.string().regex(/^[a-z0-9-]{1,80}$/);
const name = z.string().trim().min(1).max(100);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const officialVersion = z.string().max(128).regex(dshVersionPattern);
const officialUpgradeRequest = z.strictObject({ type: z.literal('instance.upgrade-official'), instanceId: id, expectedRuntimeId: id, version: officialVersion });
const packImportUrlRequest = z.strictObject({ type: z.literal('pack.import-url'), manifestUrl: z.string().max(4096), reviewedManifestSha256: sha256 });
export const dshPackPublicationRecordSchema = dshPackPublicationSchema.extend({ packId: id, createdAt: z.string() });
export const dshRuntimeSchema = z.object({
  id, version: z.string().min(1).max(128), nodeVersion: z.string().max(128), npmVersion: z.string().max(128).optional(),
  platform: z.literal('win32-x64'), adapter: z.literal('node-cli-web-v1'),
  source: z.string().max(4096), sourceSha256: sha256, contentSha256: sha256,
  npmIntegrity:z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/).optional(),dependencyLockSha256:sha256.optional(),
  installedAt: z.string(), fileCount: z.number(), byteLength: z.number(),
});
export type DshRuntime = z.infer<typeof dshRuntimeSchema>;
export const dshInstanceStatusSchema = z.enum(['stopped', 'starting', 'running', 'stopping', 'failed']);
export const dshInstanceSchema = z.object({
  id, name, runtimeId: id, createdAt: z.string(), updatedAt: z.string(),
  profile: z.literal('web'), status: dshInstanceStatusSchema,
  homePath: z.string(), agentsPath: z.string(), workspacePath: z.string(),
  browserPartition: z.string(), pid: z.number().optional(), port: z.number().optional(),
  lastError: z.string().optional(), lastExitCode: z.number().nullable().optional(),
  parentInstanceId: id.optional(), isDefault: z.boolean(),
  defaultSelectedByUser: z.literal(true).optional(),
  isBundled: z.literal(true).optional(),
  restartRequired: z.boolean().optional(),
  /** Historical owner metadata from private environments; not an exclusive binding. */
  companionId: z.string().min(1).max(160).optional(), companionName: name.optional(), keepAlive: z.boolean().optional(),
});
export type DshInstance = z.infer<typeof dshInstanceSchema>;
/** An explicit shared selection stays protected until the user selects another instance. */
export function protectedDshInstance(instance: DshInstance): boolean {
  return !!instance.isBundled || !!(instance.isDefault && instance.defaultSelectedByUser);
}
export const dshArchivedInstanceSchema = dshInstanceSchema.extend({ archivedAt: z.string(), runtimeVersion: z.string().min(1).max(128), purgePending: z.literal(true).optional() });
export type DshArchivedInstance = z.infer<typeof dshArchivedInstanceSchema>;
export const dshCompanionEnvironmentSchema = z.object({ mode: z.enum(['shared', 'private']), instance: dshInstanceSchema });
export type DshCompanionEnvironment = z.infer<typeof dshCompanionEnvironmentSchema>;
export interface DshCompanionCapabilityState {
  mode: 'shared' | 'private'; instanceId?: string; runtimeVersion?: string; revision: string;
  status: DshInstance['status'] | 'unconfigured'; configured: boolean; keepAlive?: boolean;
}
export const dshSnapshotSchema = z.object({
  id, instanceId: id, name, runtimeId: id, createdAt: z.string(),
  contentSha256: sha256, fileCount: z.number(), byteLength: z.number(),
  upgradeFromVersion: officialVersion.optional(),
});
export type DshSnapshot = z.infer<typeof dshSnapshotSchema>;
export const dshPackSchema = z.object({
  id, name, version: z.string(), runtimeId: id, runtimeVersion: z.string(),
  contentSha256: sha256, createdAt: z.string(), fileCount: z.number(), byteLength: z.number(),
});
export type DshPack = z.infer<typeof dshPackSchema>;
export const dshOperationTerminalStatuses = ['succeeded', 'failed', 'interrupted', 'cancelled'] as const;
export const dshOperationSchema = z.object({
  id, kind: z.string(), label: z.string(), instanceId: id.optional(), createdInstanceId: id.optional(),
  status: z.enum(['running', ...dshOperationTerminalStatuses]),
  phase: z.string(), progress: z.number().min(0).max(100).optional(),
  startedAt: z.string(), finishedAt: z.string().optional(), error: z.string().optional(),
  download: z.object({ transferredBytes: z.number().int().nonnegative(), totalBytes: z.number().int().positive().optional(),
    speedBytesPerSecond: z.number().nonnegative(), paused: z.boolean(), canPause: z.boolean() }).optional(),
  // Old journals retain their history, but imports without a recorded review must be inspected again.
  retryRequest: z.preprocess(value =>
    value && typeof value === 'object' && 'type' in value && value.type === 'pack.import-url' && !('reviewedManifestSha256' in value)
      ? undefined : value, z.discriminatedUnion('type', [
    z.object({ type: z.literal('runtime.bundle') }),
    z.object({ type: z.literal('runtime.install'), version: z.string().max(128) }),
    officialUpgradeRequest,
    packImportUrlRequest,
  ]).optional()),
});
export type DshOperation = z.infer<typeof dshOperationSchema>;
export function isDshOperationTerminal(operation: DshOperation): boolean {
  return (dshOperationTerminalStatuses as readonly string[]).includes(operation.status);
}
export const dshTerminalSchema = z.object({
  id: z.string(), instanceId: id, runtimeVersion: z.string(), status: z.enum(['running', 'stopped']), cwd: z.string(),
  pid: z.number().optional(), lastExitCode: z.number().nullable().optional(), output: z.string(),
  outputOffset: z.number().int().min(0), outputRevision: z.number().int().min(0), cols: z.number().int(), rows: z.number().int(),
  transport: z.enum(['conpty', 'pipe']),
});
export type DshTerminal = z.infer<typeof dshTerminalSchema>;
export const dshTerminalOutputSchema = z.object({ terminalId: z.string(), text: z.string(), stream: z.enum(['stdout', 'stderr', 'system']),
  outputOffset: z.number().int().min(0), outputRevision: z.number().int().min(0), endOffset: z.number().int().min(0) });
export type DshTerminalOutput = z.infer<typeof dshTerminalOutputSchema>;
export const dshCliStateSchema = z.object({
  selectedInstanceId: id.optional(), commandPath: z.string(), binPath: z.string(), pathEnabled: z.boolean(), output: z.string(),
  terminals: z.array(dshTerminalSchema).optional(), activeTerminalId: z.string().optional(),
  terminal: z.object({ id: z.string(), instanceId: id, runtimeVersion: z.string(), status: z.enum(['running', 'stopped']),
    cwd: z.string(), pid: z.number().optional(), lastExitCode: z.number().nullable().optional() }).optional(),
});
export type DshCliState = z.infer<typeof dshCliStateSchema>;
export const dshNetworkSettingsSchema = z.object({
  proxyMode: z.enum(['system', 'direct', 'custom']), proxyUrl: z.string().trim().max(2048),
  proxyRouting: z.enum(['smart', 'global']).optional(),
  proxyResumeMode: z.enum(['system', 'custom']).optional(),
  proxyPresetsVersion: z.number().int().min(0).optional(),
  proxyProfiles: z.array(z.object({ id, name, url: z.string().trim().max(2048) })).max(30),
  npmRegistry: z.string().trim().max(2048), pythonIndex: z.string().trim().max(2048),
  npmDownloadRoute: z.enum(['auto', 'registry']).default('auto'),
  githubMirror: z.enum(['auto', 'direct', 'gh-proxy', 'ghfast', 'ghproxy', 'custom']), githubMirrorUrl: z.string().trim().max(2048),
  sourceProfiles: z.array(z.object({ id, name, kind: z.enum(['npm', 'python', 'github']), url: z.string().trim().max(2048) })).max(30).optional(),
});
export type DshNetworkSettings = z.infer<typeof dshNetworkSettingsSchema>;
export const dshNetworkPatchSchema = dshNetworkSettingsSchema.pick({ proxyMode: true, proxyUrl: true, proxyRouting: true, npmRegistry: true,
  npmDownloadRoute: true, pythonIndex: true, githubMirror: true, githubMirrorUrl: true, proxyProfiles: true, sourceProfiles: true }).partial()
  // Zod defaults still run inside optional fields: a proxy-only patch must not reset this policy.
  .extend({ npmDownloadRoute: z.enum(['auto', 'registry']).optional() }).strict();
export type DshNetworkPatch = z.infer<typeof dshNetworkPatchSchema>;
export const dshNetworkSourceKindSchema = z.enum(['npm', 'python', 'github']);
export type DshNetworkSourceKind = z.infer<typeof dshNetworkSourceKindSchema>;
const networkRouteSchema = z.object({ kind: dshNetworkSourceKindSchema, url: z.string(), proxy: z.string(), error: z.string().optional() });
const networkAttemptSchema = z.object({ url: z.string(), proxy: z.string(), elapsedMs: z.number(), ok: z.boolean(), status: z.number().optional(), error: z.string().optional() });
export const dshNetworkStateSchema = z.object({
  settings: dshNetworkSettingsSchema, revision: z.number().int().min(0), error: z.string().optional(),
  smartDirectHosts: z.array(z.string().max(253)).max(10).optional(),
  inspection: z.object({ revision: z.number().int(), inspectedAt: z.string(), routes: z.array(networkRouteSchema),
    npmSelection: z.object({ registry: z.string(), checkedAt: z.string(), elapsedMs: z.number(), probed: z.boolean() }).optional(),
    githubSelection: z.object({ url: z.string(), checkedAt: z.string() }).optional(),
  }).optional(),
  checks: z.object({ revision: z.number().int(), checkedAt: z.string(), results: z.array(z.object({
    kind: dshNetworkSourceKindSchema, ok: z.boolean(), attempts: z.array(networkAttemptSchema),
  })) }).optional(),
});
export type DshNetworkState = z.infer<typeof dshNetworkStateSchema>;
export const dshOfficialVersionSchema = z.object({
  version: z.string().max(128), channel: z.enum(['stable', 'rc', 'alpha', 'beta', 'preview']), recommended: z.boolean(),
  publishedAt: z.string().optional(), releaseUrl: z.string().max(4096), notes: z.string().max(30000).optional(),
  nodeRange: z.string().max(128), integrity: z.string().max(1024),
});
export type DshOfficialVersion = z.infer<typeof dshOfficialVersionSchema>;
export const dshVersionsStateSchema = z.object({ entries: z.array(dshOfficialVersionSchema), fetchedAt: z.string().optional(),
  source: z.enum(['github-npm', 'cache']), stale: z.boolean(), error: z.string().optional() });
export type DshVersionsState = z.infer<typeof dshVersionsStateSchema>;
export const dshLauncherStateSchema = z.object({
  supported: z.boolean(), rootPath: z.string(), runtimes: z.array(dshRuntimeSchema),
  instances: z.array(dshInstanceSchema), archivedInstances: z.array(dshArchivedInstanceSchema).optional(), snapshots: z.array(dshSnapshotSchema),
  packs: z.array(dshPackSchema),
  pendingRuntimeDeletions: z.array(z.string()).optional(),
  operations: z.array(dshOperationSchema),
  cli: dshCliStateSchema.optional(),
  network: dshNetworkStateSchema.optional(), versions: dshVersionsStateSchema.optional(),
  packPublications: z.array(dshPackPublicationRecordSchema).optional(),
  companionCapabilityRevisions: z.record(z.string(), z.number().int().nonnegative()).optional(),
  executionReadiness: z.object({ instanceId: id, status: z.enum(['warming', 'ready', 'cold', 'failed']), updatedAt: z.string() }).optional(),
});
export type DshLauncherState = z.infer<typeof dshLauncherStateSchema>;

export const dshLauncherRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state') }),
  z.strictObject({ type: z.literal('companion.environment.state'), companionId: z.string().min(1).max(160), name }),
  z.strictObject({ type: z.literal('companion.environment.create'), companionId: z.string().min(1).max(160), name, runtimeId: id }),
  z.strictObject({ type: z.literal('companion.environment.bind'), companionId: z.string().min(1).max(160), name, instanceId: id }),
  z.strictObject({ type: z.literal('companion.environment.ensure'), companionId: z.string().min(1).max(160), name }),
  z.strictObject({ type: z.literal('companion.environment.open'), companionId: z.string().min(1).max(160), name }),
  z.strictObject({ type: z.literal('companion.environment.configure'), companionId: z.string().min(1).max(160), name, keepAlive: z.boolean() }),
  z.strictObject({ type: z.literal('companion.environment.refresh'), companionId: z.string().min(1).max(160), name }),
  z.strictObject({ type: z.literal('companion.environment.upgrade'), companionId: z.string().min(1).max(160), name, runtimeId: id }),
  z.strictObject({ type: z.literal('versions.refresh'), ifStale: z.boolean().optional() }),
  z.strictObject({ type: z.literal('runtime.install'), version: officialVersion }),
  z.strictObject({ type: z.literal('runtime.bundle') }),
  z.strictObject({ type: z.literal('network.save'), settings: dshNetworkSettingsSchema }),
  z.strictObject({ type: z.literal('network.patch'), patch: dshNetworkPatchSchema }),
  z.strictObject({ type: z.literal('network.proxy.toggle'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('network.test') }),
  z.strictObject({ type: z.literal('network.inspect') }),
  z.strictObject({ type: z.literal('runtime.import'), sourceKind: z.literal('directory') }),
  z.strictObject({ type: z.literal('runtime.verify'), runtimeId: id }),
  z.strictObject({ type: z.literal('runtime.cleanup') }),
  z.strictObject({ type: z.literal('runtime.delete'), runtimeId: id }),
  z.strictObject({ type: z.literal('operation.cancel'), operationId: id }),
  z.strictObject({ type: z.literal('operation.clear-finished') }),







  z.strictObject({ type: z.literal('instance.upgrade'), instanceId: id, runtimeId: id }),
  officialUpgradeRequest,
  z.strictObject({ type: z.literal('instance.create'), name, runtimeId: id }),
  z.strictObject({ type: z.literal('instance.rename'), instanceId: id, name }),
  z.strictObject({ type: z.literal('instance.default'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.clone'), instanceId: id, name, runtimeId: id.optional() }),
  z.strictObject({ type: z.literal('instance.start'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.stop'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.repair-plugins'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.open'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.login'), instanceId: id }),
  // Legacy clients send instance.delete for a reversible archive.
  z.strictObject({ type: z.literal('instance.delete'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.purge'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.archive'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.unarchive'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.purge-archive'), instanceId: id }),
  z.strictObject({ type: z.literal('instance.folder'), instanceId: id, scope: z.enum(['home', 'agents', 'workspace', 'logs', 'root']) }),
  z.strictObject({ type: z.literal('cli.select'), instanceId: id }),
  z.strictObject({ type: z.literal('cli.install-command') }),
  z.strictObject({ type: z.literal('terminal.open'), instanceId: id.optional() }),
  z.strictObject({ type: z.literal('terminal.input'), terminalId: z.string().optional(), text: z.string().min(1).max(65536) }),
  z.strictObject({ type: z.literal('terminal.close'), terminalId: z.string().optional() }),
  z.strictObject({ type: z.literal('terminal.clear'), terminalId: z.string().optional() }),
  z.strictObject({ type: z.literal('terminal.resize'), terminalId: z.string(), cols: z.number().int().min(20).max(400), rows: z.number().int().min(5).max(200) }),
  z.strictObject({ type: z.literal('terminal.select'), terminalId: z.string() }),
  z.strictObject({ type: z.literal('terminal.export'), terminalId: z.string() }),
  z.strictObject({ type: z.literal('terminal.remove'), terminalId: z.string() }),
  z.strictObject({ type: z.literal('operation.pause'), operationId: id }),
  z.strictObject({ type: z.literal('operation.resume'), operationId: id }),
  z.strictObject({ type: z.literal('operation.retry'), operationId: id }),
  z.strictObject({ type: z.literal('instance.logs'), instanceId: id }),
  z.strictObject({ type: z.literal('snapshot.create'), instanceId: id, name }),
  z.strictObject({ type: z.literal('snapshot.restore'), snapshotId: id, name, runtimeId: id.optional() }),
  z.strictObject({ type: z.literal('snapshot.delete'), snapshotId: id }),
  z.strictObject({ type: z.literal('backup.export'), instanceId: id }),
  z.strictObject({ type: z.literal('backup.import'), name }),
  z.strictObject({ type: z.literal('pack.create'), instanceId: id, name, version: name }),
  z.strictObject({ type: z.literal('pack.install'), packId: id, name }),
  z.strictObject({ type: z.literal('pack.import') }),
  z.strictObject({ type: z.literal('pack.export'), packId: id }),
  z.strictObject({ type: z.literal('pack.distribute'), packId: id, downloadUrl: z.string().max(4096).optional() }),
  z.strictObject({ type: z.literal('pack.inspect-url'), manifestUrl: z.string().max(4096) }),
  packImportUrlRequest,
  z.strictObject({ type: z.literal('pack.publish'), packId: id, repository: dshRepositorySchema, tag: z.string().min(1).max(100),
    token: z.string().min(1).max(1024), title: z.string().max(200).optional(), notes: z.string().max(30000).optional(), draft: z.boolean().default(true) }),
  z.strictObject({ type: z.literal('pack.delete'), packId: id }),
]);
export type DshLauncherRequest = z.infer<typeof dshLauncherRequestSchema>;

export function blocksDuringBundledDshUpdate(
  state: Pick<DshLauncherState, 'instances' | 'operations' | 'snapshots' | 'cli'>,
  request: DshLauncherRequest,
): boolean {
  if (!state.operations.some(operation => operation.kind === 'runtime.bundle' && operation.status === 'running')) return false;
  if (request.type === 'instance.logs' || (request.type === 'instance.folder' && request.scope === 'logs')) return false;
  switch (request.type) {
    case 'companion.environment.ensure': case 'companion.environment.open': case 'companion.environment.configure':
    case 'companion.environment.refresh': case 'companion.environment.upgrade': {
      const shared = state.instances.find(instance => instance.isDefault);
      return !!shared?.isBundled || !shared?.defaultSelectedByUser;
    }
  }
  const instanceId = request.type === 'terminal.open' ? request.instanceId ?? state.cli?.selectedInstanceId ?? state.instances.find(instance => instance.isDefault)?.id
    : request.type === 'cli.install-command' ? state.cli?.selectedInstanceId
    : request.type === 'terminal.input' ? state.cli?.terminals?.find(terminal => terminal.id === (request.terminalId ?? state.cli?.activeTerminalId))?.instanceId
    : 'instanceId' in request ? request.instanceId
    : 'snapshotId' in request ? state.snapshots.find(snapshot => snapshot.id === request.snapshotId)?.instanceId : undefined;
  return !!instanceId && state.instances.some(instance => instance.id === instanceId && instance.isBundled);
}

export const dshLauncherResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), state: dshLauncherStateSchema.optional(),
    companionEnvironment: dshCompanionEnvironmentSchema.optional(),
    taskCapabilities: dshTaskCapabilitiesSchema.optional(),
    packDistribution: dshPackDistributionSchema.optional(),
    reviewedManifestSha256: sha256.optional(),
    instanceId: id.optional(), operationId: id.optional(), text: z.string().optional(), cancelled: z.boolean().optional(), removedOperations: z.number().int().min(0).optional() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type DshLauncherResponse = z.infer<typeof dshLauncherResponseSchema>;
export interface WorldlineBoxDshLauncherApi {
  onApproval?(listener: (request: DshApproval | null) => void): () => void;
  respondApproval?(requestId: string, approved: boolean): Promise<boolean>;
  request(input: DshLauncherRequest): Promise<DshLauncherResponse>;
  onChanged(listener: (state: DshLauncherState) => void): () => void;
  onTerminalOutput?(listener: (output: DshTerminalOutput) => void): () => void;
}
