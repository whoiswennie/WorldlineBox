import { createHash } from 'node:crypto';
import type { BotMemoryFullNote } from '../../shared/companion-bot-memory';
import { reviewSources } from './daily-review-store';
import type { Options, Outcome } from './experience-journal';
import { batchScope, type ExperienceBatch } from './experience-queue';
import { writeExperience, type ExperienceItem } from './experience-writer';
import type { BotMemoryWrite } from './memory-service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const bodyKey = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\s\p{P}]/gu, '')
    .toLowerCase();
const unique = (ids: string[]) => [...new Set(ids)];
const names = { active: '主动日记', conversation: '日常手记', batch: '陪伴手记' };

// Use the same DSH lane fencing, staged write, idempotency key, retry budget
// and withdrawal graph as a conversational note, but never feed its result
// back into the daily collection or treat it as independent growth evidence.
export async function writeDailyReview(
  o: Options,
  batch: ExperienceBatch,
  signal: AbortSignal,
  blocked: () => Outcome | undefined,
): Promise<Outcome> {
  const scope = batchScope(batch),
    store = o.store,
    { companionId, securityDomainId } = scope;
  const withdrawn = (ids: string[]) => store.withdrawnIn(companionId, securityDomainId, ids).size > 0;
  if (!o.memory.workspaceNote) return 'memory';
  const revision = await o.prepare(scope);
  const read = async () => {
    const refs = store.taskTransaction((sql) => reviewSources(sql, batch, batch.path, batch.revision));
    const notes: string[] = [],
      events: string[] = [],
      messages: string[] = [],
      versions: string[] = [];
    const items: ExperienceItem[] = [];
    const seen = new Set<string>();
    for (const ref of refs) {
      signal.throwIfAborted();
      const id = hash(ref.id);
      if (withdrawn([id, ref.id])) continue;
      const note = (await o.memory.workspaceNote!(scope, { id })) as BotMemoryFullNote;
      if (note?.indexState === 'archived') continue;
      if (
        note?.id !== id ||
        note.indexState !== 'indexed' ||
        !note.checksum ||
        !note.sourceEventId ||
        (ref.kind !== 'active' && note.sourceEventId !== ref.id) ||
        (ref.kind === 'active' && note.sourceEventId !== ref.id && !ref.id.startsWith(note.sourceEventId + ':'))
      )
        return;
      const key = bodyKey(note.content);
      if (!key || seen.has(key) || note.tags?.includes('一日回顾')) continue;
      seen.add(key);
      notes.push(id);
      events.push(ref.id, note.sourceEventId);
      messages.push(...(note.sourceMessageIds ?? []));
      versions.push(id + ':' + note.checksum);
      items.push({
        id,
        kind: 'entry',
        at: ref.at,
        speaker: names[ref.kind],
        speakerRole: 'self',
        text: note.content.slice(0, 1600),
      });
    }
    return {
      notes,
      events: unique(events),
      messages: unique(messages),
      items,
      seen,
      version: hash(JSON.stringify(versions)),
    };
  };
  const paused = blocked();
  if (paused) return paused;
  if (batch.payload && o.receipt) {
    const { input } = JSON.parse(batch.payload) as { input: BotMemoryWrite };
    if (input.sourceEventId !== batch.id || input.sourceRootEventId !== batch.id || input.diaryDate !== batch.day)
      return 'withdrawn';
    const state = await o.receipt(scope, input, signal);
    if (state === 'withdrawn') return 'withdrawn';
    if (state === 'indexed') return blocked() ?? 'indexed';
  }
  const source = await read();
  if (!source) return 'memory';
  if (source.items.length < 2) return batch.payload ? 'withdrawn' : 'skipped';
  const before = blocked();
  if (before) return before;
  let input: BotMemoryWrite;
  if (batch.payload) {
    const staged = JSON.parse(batch.payload) as { input: BotMemoryWrite; snapshotHash: string };
    if (
      staged.snapshotHash !== source.version ||
      staged.input.sourceEventId !== batch.id ||
      staged.input.diaryDate !== batch.day ||
      !source.notes.every((note) => staged.input.derivedNoteIds?.includes(note))
    )
      return 'withdrawn';
    input = staged.input;
  } else {
    if (!o.model().apiKey || !o.model().model) return 'model';
    let result: Outcome = 'interrupted';
    const draft = await writeExperience(o, scope, batch.path, batch.id, batch.day, source.items, signal, {
      review: true,
      number: batch.attempts,
      allowed: () => !blocked(),
      rejected: (reason) => {
        result = reason === 'keep' ? 'skipped' : reason;
      },
    });
    if (!draft) return blocked() ?? result;
    const body = bodyKey(draft.content);
    if (!body || [...source.seen].some((note) => note.includes(body) || body.includes(note))) return 'skipped';
    input = {
      content: draft.content,
      tags: draft.tags.join(','),
      diaryDate: batch.day,
      sourceEventId: batch.id,
      sourceRootEventId: batch.id,
      sourceMessageIds: [batch.id],
      expectedSourceRevision: revision,
      derivedNoteIds: unique([...source.notes, ...draft.derivedNoteIds]),
      derivedEventIds: unique([...source.events, ...draft.derivedEventIds]),
      derivedMessageIds: unique([...source.messages, ...draft.derivedMessageIds]),
    };
  }
  const refs = [...(input.derivedEventIds ?? []), ...(input.derivedMessageIds ?? []), ...(input.derivedNoteIds ?? [])];
  if (withdrawn(refs)) return 'withdrawn';
  if (!batch.payload || input.expectedSourceRevision !== revision) {
    input = { ...input, expectedSourceRevision: revision };
    if (!store.experiences.stage(batch, input, refs, source.version)) return 'withdrawn';
  }
  const after = blocked();
  if (after) return after;
  if ((await o.prepare(scope)) !== revision) return 'memory';
  const checked = await read();
  if (!checked) return 'memory';
  if (checked.version !== source.version || withdrawn(refs)) return 'withdrawn';
  const unavailable = blocked();
  if (unavailable) return unavailable;
  if (!(await o.write(scope, input, signal))) return 'withdrawn';
  return blocked() ?? 'indexed';
}
