import { z } from 'zod';

export const DSH_APPROVAL_CHANNEL = 'worldlinebox:dsh-approval';
export const DSH_APPROVAL_CHANGED_CHANNEL = 'worldlinebox:dsh-approval-changed';

export const approvalModeSchema = z.enum(['ask', 'agent', 'full']);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

export const launcherApprovalActions = [
  'runtime.delete', 'runtime.cleanup', 'runtime.bundle', 'instance.purge', 'instance.purge-archive',
  'snapshot.delete', 'pack.delete', 'pack.publish', 'pack.import-url', 'backup.export', 'cli.install-command',
  'terminal.input', 'operation.clear-finished', 'terminal.clear', 'terminal.remove', 'terminal.close',
  'instance.logs', 'instance.repair-plugins', 'instance.stop',
] as const;

export const dshApprovalSchema = z.strictObject({
  requestId: z.uuid(),
  actor: z.string().optional(),
  action: z.enum([...launcherApprovalActions, 'companion.access', 'memory.forget', 'apps.enable', 'plugin.install', 'plugin.update', 'plugin.remove',
    'plugin.enable', 'plugin.disable', 'plugin.configure', 'connector.enable', 'connector.disable']),
  instance: z.strictObject({ id: z.string(), name: z.string(), protected: z.boolean() }).optional(),
  subject: z.string().optional(),
  version: z.string().optional(),
  source: z.string().optional(),
  draft: z.boolean().optional(),
  builds: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
  changes: z.string().optional(),
  withdrawal: z.object({ count: z.number().int().positive(), excerpt: z.string().max(300), group: z.boolean() }).optional(),
  command: z.string().optional(),
  details: z.string(),
});
export const dshApprovalDecisionSchema = z.strictObject({ requestId: z.uuid(), approved: z.boolean() });
export type DshApproval = z.infer<typeof dshApprovalSchema>;
export type DshApprovalContent = Omit<DshApproval, 'requestId' | 'actor'>;
