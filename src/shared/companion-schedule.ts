import { z } from 'zod';

const id = z.string().min(1).max(160);
export const scheduleRecurrence = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('daily'), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }),
  z.strictObject({ kind: z.literal('interval'), minutes: z.number().int().min(1).max(10080) }),
  z.strictObject({ kind: z.literal('once'), minutes: z.number().int().min(1).max(10080) }),
]);
export const scheduleDraft = z.strictObject({ title: z.string().trim().min(1).max(80), prompt: z.string().trim().min(1).max(8000), recurrence: scheduleRecurrence, enabled: z.boolean() });
export const scheduleCommand = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('list') }),
  z.strictObject({ operation: z.literal('reflection'), enabled: z.boolean(), hours: z.union([z.literal(3), z.literal(6), z.literal(12), z.literal(24)]) }),
  z.strictObject({ operation: z.literal('settings'), enabled: z.boolean() }),
  z.strictObject({ operation: z.literal('save'), id: id.optional(), draft: scheduleDraft }),
  z.strictObject({ operation: z.literal('toggle'), id, enabled: z.boolean() }),
  z.strictObject({ operation: z.literal('delete'), id }),
]);
export type ScheduleCommand = z.infer<typeof scheduleCommand>;
export type ScheduleDraft = z.infer<typeof scheduleDraft>;
export type ScheduleRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'skipped' | 'unknown';
export interface CompanionSchedule extends ScheduleDraft {
  id: string;
  nextAt: number;
  lastRun?: { at: number; topicId?: string; status: ScheduleRunStatus };
}
export interface ReflectionState {
  enabled: boolean;
  hours: Extract<ScheduleCommand, {operation:'reflection'}>['hours'];
  pending: number;
  last?: { at: number; outcome: 'changed' | 'unchanged' | 'failed' | 'insufficient' };
}
export interface CompanionScheduleState { enabled: boolean; items: CompanionSchedule[]; reflection?: ReflectionState }
