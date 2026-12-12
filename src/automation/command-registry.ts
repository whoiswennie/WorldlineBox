import { assetSummarySchema } from '../shared/asset-types';
import { lifecycleSources, noInputSchema, nonBlankString } from './registry/capabilities-and-helpers';
import { z } from 'zod';
import type { WorkerCommand, WorkerRequest } from '../shared/protocol/requests';
import { workerResultSchema, type WorkerResult } from '../shared/protocol/responses';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_DEFAULT_PAGE_SIZE,
  AUTOMATION_MAX_PAGE_SIZE,
  automationCapabilityRegistry,
  automationCapabilitySchema,
  automationCriticalOperationRegistry,
  automationSourceSchema,
  getAutomationCapabilityDefinition,
  type AutomationApprovalPolicy,
  type AutomationAtomicity,
  type AutomationCapability,
  type AutomationCapabilityDefinition,
  type AutomationCriticalOperationDefinition,
  type AutomationCriticalOperationId,
  type AutomationFileOperationPlanProof,
  type AutomationHistoryDescriptor,
  type AutomationHistoryGroup,
  type AutomationHistoryPolicy,
  type AutomationImpact,
  type AutomationLibraryContext,
  type AutomationMcpMetadata,
  type AutomationRiskTier,
  type AutomationSource,
} from './registry/capabilities-and-helpers';
import {
  domainACommandDescriptors,
  domainACommandInputSchemas,
  domainACommandResultSchemas,
} from './registry/domain-a-library-folder-commands';
import {
  domainB1CommandDescriptors,
  domainB1CommandInputSchemas,
  domainB1CommandResultSchemas,
} from './registry/domain-b1-asset-commands';
import {
  domainB2CommandDescriptors,
  domainB2CommandInputSchemas,
  domainB2CommandResultSchemas,
} from './registry/domain-b2-org-commands';
import {
  domainCCommandDescriptors,
  domainCCommandInputSchemas,
  domainCCommandResultSchemas,
} from './registry/domain-c-ai-media-desktop-commands';

export {
  AUTOMATION_API_VERSION,
  AUTOMATION_DEFAULT_PAGE_SIZE,
  AUTOMATION_MAX_PAGE_SIZE,
  automationCapabilityRegistry,
  automationCapabilitySchema,
  automationCriticalOperationRegistry,
  automationSourceSchema,
  getAutomationCapabilityDefinition,
  type AutomationApprovalPolicy,
  type AutomationAtomicity,
  type AutomationCapability,
  type AutomationCapabilityDefinition,
  type AutomationCriticalOperationDefinition,
  type AutomationCriticalOperationId,
  type AutomationFileOperationPlanProof,
  type AutomationHistoryDescriptor,
  type AutomationHistoryGroup,
  type AutomationHistoryPolicy,
  type AutomationImpact,
  type AutomationLibraryContext,
  type AutomationMcpMetadata,
  type AutomationRiskTier,
  type AutomationSource,
};
export { generateAutomationTypeDeclaration } from './registry/type-declaration-generator';

export const automationCommandInputSchemas = {
  'sync.preview-bound': noInputSchema,
  'sync.run-bound': noInputSchema,
  'linked-folder.convert': z.strictObject({
    folderId: nonBlankString,
    targetFolderId: nonBlankString.optional(),
  }),
  'linked-folder.move-managed': z.strictObject({
    folderId: nonBlankString,
    linkedFolderId: nonBlankString,
    relativePath: z.string().max(4096).default(''),
  }),
  ...domainACommandInputSchemas,
  ...domainB1CommandInputSchemas,
  ...domainB2CommandInputSchemas,
  ...domainCCommandInputSchemas,
} as const;

const boundSyncResultSchema = z.strictObject({
  uploads: z.number().int().nonnegative(),
  downloads: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  remoteDeletes: z.number().int().nonnegative(),
  localRecycles: z.number().int().nonnegative(),
});

const linkedFolderConvertedResultSchema = z.strictObject({
  managedFolderId: nonBlankString,
  convertedCount: z.number().int().nonnegative(),
});

const linkedFolderMovedResultSchema = z.strictObject({
  folderId: nonBlankString,
  linkedFolderId: nonBlankString,
  relativePath: z.string(),
  movedAssetCount: z.number().int().nonnegative(),
});

export const automationCommandResultSchemas = {
  'sync.preview-bound': boundSyncResultSchema,
  'sync.run-bound': boundSyncResultSchema,
  'linked-folder.convert': linkedFolderConvertedResultSchema,
  'linked-folder.move-managed': linkedFolderMovedResultSchema,
  ...domainACommandResultSchemas,
  ...domainB1CommandResultSchemas,
  ...domainB2CommandResultSchemas,
  ...domainCCommandResultSchemas,
} as const;

export type AutomationCommandId = keyof typeof automationCommandInputSchemas;
export type AutomationCommandInput<Id extends AutomationCommandId> = z.infer<
  (typeof automationCommandInputSchemas)[Id]
>;
export type AutomationCommandResult<Id extends AutomationCommandId> = z.infer<
  (typeof automationCommandResultSchemas)[Id]
>;

export interface AutomationCommandDescriptor<Id extends AutomationCommandId = AutomationCommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof automationCommandInputSchemas)[Id];
  resultSchema: (typeof automationCommandResultSchemas)[Id];
  workerResultSchema: z.ZodType;
  requiredCapabilities: readonly AutomationCapability[];
  allowedSources: readonly AutomationSource[];
  impact: AutomationImpact;
  targetScope: 'library' | 'asset' | 'asset-set' | 'job-set';
  supportsBatch: boolean;
  supportsDryRun: boolean;
  supportsIdempotencyKey: boolean;
  supportsCancellation: boolean;
  supportsDetach: boolean;
  /** @deprecated Use `history.policy`; retained for older host descriptions. */
  supportsUndo: boolean;
  history?: AutomationHistoryDescriptor;
  atomicity: AutomationAtomicity;
  approvalPolicy: AutomationApprovalPolicy;
  criticalOperation?: boolean;
  mcp: AutomationMcpMetadata;
  libraryContext?: AutomationLibraryContext;
  hostCapabilities?: readonly ('desktop-ui')[];
  mainLibraryOperation?: true;
  toWorkerCommand(
    libraryId: string,
    input: AutomationCommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: AutomationCommandInput<Id>,
  ): AutomationCommandResult<Id> | undefined;
}

function readDescriptor<Id extends AutomationCommandId>(
  descriptor: Omit<AutomationCommandDescriptor<Id>, 'apiVersion' | 'deprecated' | 'impact' | 'supportsDryRun' | 'supportsIdempotencyKey' | 'supportsCancellation' | 'supportsDetach' | 'supportsUndo' | 'atomicity' | 'approvalPolicy' | 'history'>
    & { supportsDetach?: boolean },
): AutomationCommandDescriptor<Id> {
  return {
    ...descriptor,
    apiVersion: AUTOMATION_API_VERSION,
    deprecated: false,
    impact: 'read',
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: descriptor.supportsDetach ?? false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'none',
  };
}

export const mainLibraryOperationIds = [
  'sync.preview-bound', 'sync.run-bound',
] as const;
export type MainLibraryOperationId = (typeof mainLibraryOperationIds)[number];

function mainLibraryRead<Id extends Exclude<MainLibraryOperationId, 'sync.run-bound'>>(
  commandId: Id,
  summary: string,
  toolName: string,
) {
  return readDescriptor<Id>({
    commandId,
    summary,
    inputSchema: automationCommandInputSchemas[commandId],
    resultSchema: automationCommandResultSchemas[commandId],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: { public: true, toolName, outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    mainLibraryOperation: true,
    toWorkerCommand: () => { throw new Error('Main-owned library operation'); },
    projectResult: () => undefined,
  });
}

export const automationCommandRegistry = [
  mainLibraryRead('sync.preview-bound', '预览已绑定 WebDAV 的上传、下载、冲突和删除数量，不申请密码。', 'worldlinebox_sync_preview_bound'),
  {
    commandId: 'sync.run-bound',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '同步到资源库已绑定的 WebDAV；桌面确认后开始传输。',
    deprecated: false,
    inputSchema: automationCommandInputSchemas['sync.run-bound'],
    resultSchema: automationCommandResultSchemas['sync.run-bound'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read', 'sync.write'],
    allowedSources: lifecycleSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'worldlinebox_sync_run_bound', outputLimit: 1 },
    mainLibraryOperation: true,
    toWorkerCommand: () => { throw new Error('Main-owned WebDAV synchronization'); },
    projectResult: () => undefined,
  },
  {
    commandId: 'linked-folder.convert',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将链接文件夹转换为普通托管文件夹。',
    deprecated: false,
    inputSchema: automationCommandInputSchemas['linked-folder.convert'],
    resultSchema: automationCommandResultSchemas['linked-folder.convert'],
    workerResultSchema: linkedFolderConvertedResultSchema.extend({
      ok: z.literal(true), type: z.literal('linked-folder.converted'), assets: z.array(assetSummarySchema),
    }),
    requiredCapabilities: ['library.read', 'folder.write', 'file.import'],
    allowedSources: lifecycleSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'worldlinebox_linked_folder_convert', outputLimit: 1 },
    toWorkerCommand: (libraryId: string, input: AutomationCommandInput<'linked-folder.convert'>) => ({
      type: 'linked-folder.convert', libraryId, ...input,
    }),
    projectResult: (result: WorkerResult) => result.ok && result.type === 'linked-folder.converted'
      ? { managedFolderId: result.managedFolderId, convertedCount: result.convertedCount }
      : undefined,
  },
  {
    commandId: 'linked-folder.move-managed',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将托管文件夹子树移入链接目录；离开托管区后不可通过历史撤回。',
    deprecated: false,
    inputSchema: automationCommandInputSchemas['linked-folder.move-managed'],
    resultSchema: automationCommandResultSchemas['linked-folder.move-managed'],
    workerResultSchema: linkedFolderMovedResultSchema.extend({ ok: z.literal(true), type: z.literal('linked-folder.managed-moved') }),
    requiredCapabilities: ['library.read', 'file.move', 'folder.write'],
    allowedSources: ['mcp', 'test'],
    impact: 'destructive',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    criticalOperation: true,
    mcp: { public: false, toolName: 'worldlinebox_linked_folder_move_managed', outputLimit: 1 },
    toWorkerCommand: (libraryId: string, input: AutomationCommandInput<'linked-folder.move-managed'>) => ({
      type: 'linked-folder.move-managed', libraryId, ...input,
    }),
    projectResult: (result: WorkerResult) => result.ok && result.type === 'linked-folder.managed-moved'
      ? { folderId: result.folderId, linkedFolderId: result.linkedFolderId, relativePath: result.relativePath,
        movedAssetCount: result.movedAssetCount }
      : undefined,
  },
  ...domainACommandDescriptors,
  ...domainB1CommandDescriptors,
  ...domainB2CommandDescriptors,
  ...domainCCommandDescriptors,
] as unknown as readonly AutomationCommandDescriptor[];

const descriptorsById = new Map<string, AutomationCommandDescriptor>(
  automationCommandRegistry.map((descriptor) => [descriptor.commandId, descriptor]),
);

if (descriptorsById.size !== automationCommandRegistry.length) {
  throw new Error('Automation command registry contains duplicate command IDs.');
}

export function getAutomationCommandDescriptor(commandId: string): AutomationCommandDescriptor | undefined {
  return descriptorsById.get(commandId);
}

export interface AutomationCommandPermissionMetadata {
  riskTier: AutomationRiskTier;
  requiresPlan: boolean;
  requiresCriticalConfirmation: boolean;
  requestableCapabilities: readonly AutomationCapability[];
  canPersist: boolean;
}

export function getAutomationCommandPermissionMetadata(
  descriptor: AutomationCommandDescriptor,
): AutomationCommandPermissionMetadata {
  const riskTier: AutomationRiskTier = descriptor.criticalOperation === true
    ? 'critical'
    : descriptor.impact === 'read' ? 'safe' : 'controlled';
  const requestableCapabilities = riskTier === 'critical'
    ? []
    : descriptor.requiredCapabilities.filter((capability) => {
      const definition = getAutomationCapabilityDefinition(capability);
      return definition?.defaultPolicy === 'ask';
    });
  return {
    riskTier,
    requiresPlan: descriptor.approvalPolicy === 'plan',
    requiresCriticalConfirmation: descriptor.criticalOperation === true,
    requestableCapabilities,
    canPersist: riskTier === 'controlled'
      && requestableCapabilities.every((capability) => getAutomationCapabilityDefinition(capability)?.canPersist === true),
  };
}

export function describeAutomationCommands(): {
  apiVersion: typeof AUTOMATION_API_VERSION;
  commands: Array<{
    commandId: AutomationCommandId;
    summary: string;
    deprecated: false;
    inputSchema: object;
    resultSchema: object;
    requiredCapabilities: readonly AutomationCapability[];
    allowedSources: readonly AutomationSource[];
    impact: AutomationImpact;
    riskTier: AutomationRiskTier;
    requestableCapabilities: readonly AutomationCapability[];
    canPersist: boolean;
    requiresCriticalConfirmation: boolean;
    targetScope: AutomationCommandDescriptor['targetScope'];
    supportsBatch: boolean;
    supportsDryRun: boolean;
    supportsIdempotencyKey: boolean;
    supportsCancellation: boolean;
    supportsDetach: boolean;
    supportsUndo: boolean;
    history: AutomationHistoryDescriptor;
    atomicity: AutomationAtomicity;
    approvalPolicy: AutomationApprovalPolicy;
    mcp: AutomationMcpMetadata;
  }>;
} {
  return {
    apiVersion: AUTOMATION_API_VERSION,
    commands: automationCommandRegistry.map((descriptor) => ({
      commandId: descriptor.commandId,
      summary: descriptor.summary,
      deprecated: descriptor.deprecated,
      inputSchema: descriptor.inputSchema.toJSONSchema(),
      resultSchema: descriptor.resultSchema.toJSONSchema(),
      requiredCapabilities: descriptor.requiredCapabilities,
      allowedSources: descriptor.allowedSources,
      impact: descriptor.impact,
      ...getAutomationCommandPermissionMetadata(descriptor),
      targetScope: descriptor.targetScope,
      supportsBatch: descriptor.supportsBatch,
      supportsDryRun: descriptor.supportsDryRun,
      supportsIdempotencyKey: descriptor.supportsIdempotencyKey,
      supportsCancellation: descriptor.supportsCancellation,
      supportsDetach: descriptor.supportsDetach,
      supportsUndo: descriptor.history?.policy === 'reversible' || descriptor.supportsUndo,
      history: descriptor.history ?? { policy: 'none' },
      atomicity: descriptor.atomicity,
      approvalPolicy: descriptor.approvalPolicy,
      mcp: descriptor.mcp,
    })),
  };
}

export function makeAutomationWorkerRequest(
  requestId: string,
  command: WorkerCommand,
): WorkerRequest {
  return { requestId, command, dispatch: 'automation-readonly' };
}

export const automationWorkerResultSchema = workerResultSchema;
