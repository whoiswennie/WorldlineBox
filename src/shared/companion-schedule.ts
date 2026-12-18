import { z } from 'zod';

const id = z.string().min(1).max(160);
export const scheduleRecurrence = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('daily'), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }),
  z.strictObject({ kind: z.literal('interval'), minutes: z.number().int().min(1).max(10080) }),
  z.strictObject({ kind: z.literal('once'), minutes: z.number().int().min(1).max(10080) }),
]);
export const scheduleDraft = z.strictObject({ title: z.string().trim().min(1).max(80), prompt: z.string().trim().min(1).max(8000), recurrence: scheduleRecurrence, enabled: z.boolean() });
const reflectionHours = z.union([z.literal(3), z.literal(6), z.literal(12), z.literal(24)]);
export const scheduleCommand = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('list') }),
  z.strictObject({ operation: z.literal('reflection'), enabled: z.boolean(), hours: reflectionHours }),
  z.strictObject({ operation: z.literal('settings'), enabled: z.boolean() }),
  z.strictObject({ operation: z.literal('save'), id: id.optional(), draft: scheduleDraft }),
  z.strictObject({ operation: z.literal('toggle'), id, enabled: z.boolean() }),
  z.strictObject({ operation: z.literal('delete'), id }),
]);
export type ScheduleCommand = z.infer<typeof scheduleCommand>;
export type ScheduleDraft = z.infer<typeof scheduleDraft>;
const runStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled', 'skipped', 'unknown']);
const scheduleItem = scheduleDraft.extend({
  id, nextAt: z.number(),
  lastRun: z.strictObject({ at: z.number(), topicId: id.optional(), status: runStatus }).optional(),
});
const reflectionState = z.strictObject({
  enabled: z.boolean(), hours: reflectionHours, pending: z.number().int().nonnegative(),
  last: z.strictObject({ at: z.number(), outcome: z.enum(['changed', 'unchanged', 'failed', 'insufficient']) }).optional(),
});
export const companionScheduleState = z.strictObject({
  enabled: z.boolean(), items: z.array(scheduleItem).max(64), reflection: reflectionState.optional(),
});
export type ScheduleRunStatus = z.infer<typeof runStatus>;
export type CompanionSchedule = z.infer<typeof scheduleItem>;
export type ReflectionState = z.infer<typeof reflectionState>;
export type CompanionScheduleState = z.infer<typeof companionScheduleState>;
