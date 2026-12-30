import { z } from 'zod';

const key = z.string().min(1).max(256);
export const workStep = z.strictObject({
  instruction: z.string().trim().min(1).max(4000),
  executor: key, // self | peer:<companion id> | cli:<provider id>
  after: z.array(z.number().int().min(0).max(7)).max(7),
});
export const workPlan = z.strictObject({
  goal: z.string().trim().min(1).max(8000),
  acceptance: z.string().trim().max(1000),
  steps: z.array(workStep).min(1).max(8),
});
export const workRequest = z.strictObject({
  type: z.literal('work.start'), conversationId: key, topicId: key.optional(), requestId: key,
  plan: workPlan, workspace: z.enum(['separate','project']), allowWrite: z.boolean(),
});
export const workAction = z.strictObject({
  type: z.literal('work.action'), conversationId: key, workId: key,
  revision: z.number().int().nonnegative(), step: z.number().int().min(0).max(7).optional(),
  action: z.enum(['approve','pause','resume','cancel','retry','handoff','accept','resolve']),
  executor: key.optional(), note: z.string().trim().max(2000).optional(),
});
export type WorkPlan = z.infer<typeof workPlan>;
export type WorkRequest = z.infer<typeof workRequest>;
export type WorkAction = z.infer<typeof workAction>;
export type WorkNoteTarget = { executor: string; label: string };
export type ParsedWorkNote = { goal: string; steps: WorkPlan['steps']; mentions: WorkNoteTarget[] };

const noteMention = /@([^\s@，,。！？!?；;：:、]+)/gu;
const noteTrim = (value: string) => value.replace(/^[\s,，。！？!?；;：:、-]+|[\s,，。！？!?；;：:、-]+$/gu, '').trim();

/** Turns a note with @mentions into the existing executable work plan shape. */
export function parseWorkNote(note: string, targets: readonly WorkNoteTarget[]): ParsedWorkNote {
  const text = note.trim();
  const byName = new Map<string, WorkNoteTarget>();
  const normalize = (value: string) => value.toLocaleLowerCase().replace(/[\s_\-]+/gu, '');
  for (const target of targets) {
    byName.set(normalize(target.label), target);
    byName.set(normalize(target.executor), target);
  }
  const matches = [...text.matchAll(noteMention)].flatMap(match => {
    const label = match[1] ?? '';
    const target = byName.get(normalize(label));
    const index = match.index;
    return target && index !== undefined ? [{ target, start: index, end: index + match[0].length }] : [];
  });
  const unique = matches.filter((item, index) => matches.findIndex(other => other.target.executor === item.target.executor) === index);
  const goal = text || '完成这项工作';
  if (!unique.length) return { goal, mentions: [], steps: [{ executor: 'self', instruction: goal.slice(0, 4000), after: [] }] };
  const steps = unique.map((item, index) => {
    const next = unique[index + 1];
    const segment = noteTrim(text.slice(item.end, next?.start ?? text.length));
    return { executor: item.target.executor, instruction: (segment || goal.replace(noteMention, '').trim() || goal).slice(0, 4000), after: [] };
  });
  return { goal, mentions: unique.map(item => item.target), steps };
}
export type WorkState = 'proposed' | 'queued' | 'running' | 'pausing' | 'paused' | 'review' | 'failed' | 'unknown' | 'cancelled' | 'done';
export type WorkEvent = {
  id: string; at: string; kind: 'status' | 'tool' | 'file' | 'message' | 'error';
  title: string; detail?: string; state?: 'running' | 'done' | 'failed';
};
export type WorkAttempt = {
  id: string; executor: string; label: string; started: string; ended?: string;
  state: WorkState; detail: string; output?: string; events?: WorkEvent[];
};
export type WorkTask = WorkPlan['steps'][number] & {
  state: WorkState; label: string; attempts: WorkAttempt[]; note?: string;
};
export type TopicWork = Omit<WorkPlan,'steps'> & {
  id: string; conversationId: string; topicId: string; topicTitle: string; owner: string; messageId: string;
  state: WorkState; revision: number; created: string; updated: string; steps: WorkTask[];
  workspace: WorkRequest['workspace']; allowWrite: boolean; deliveryId?: string;
};
export interface WorkExecutor { id: string; label: string; protocol: 'codex' | 'acp' }
export interface WorkOptions { executors: WorkExecutor[]; workspace: string; config: string; warning?: string }
