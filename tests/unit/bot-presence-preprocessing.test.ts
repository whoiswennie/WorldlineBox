import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PresencePreprocessing } from '../../src/main/companion-bot/presence-preprocessing';

const minute = 60_000,
  dayMs = 24 * 60 * minute;
const start = new Date(2026, 11, 7, 9).getTime(),
  day = '2026-12-07';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'presence-groups-')),
    db = path.join(root, 'journal.sqlite'),
    media = path.join(root, 'media');
  let store = new BotStore(db),
    journal = new PresenceLearningStore(store, media);
  const scopes = ['first', 'second'].map((id) => {
    store.createCompanion({ id, name: id, persona: '测试' });
    const room = store.openDirect(id);
    return { companionId: id, conversationId: room.id, securityDomainId: room.securityDomainId };
  });
  cleanups.push(async () => {
    await journal.drain();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    get journal() {
      return journal;
    },
    first: scopes[0]!,
    second: scopes[1]!,
    restart() {
      store.close();
      store = new BotStore(db);
      journal = new PresenceLearningStore(store, media);
      return new PresencePreprocessing(store);
    },
  };
}

it('serves dense and sparse groups fairly across days, preserves dense changes and seals sparse windows on idle', async () => {
  const f = await fixture(),
    prep = new PresencePreprocessing(f.store);
  for (let i = 0; i < 58; i++)
    await f.journal.add(f.first, 'screen', Buffer.from('independent change ' + i), start + i * 100, start + i * 100);
  await f.journal.add(f.second, 'screen', Buffer.from('another day'), start - dayMs, start - dayMs);
  expect(await prep.step(start + minute)).toEqual({ processed: 24, sealed: 1 });
  expect(prep.groups(f.first, day)).toMatchObject([{ screens: 24 }]);
  expect(await prep.step(start + minute)).toEqual({ processed: 1, sealed: 1 });
  expect(prep.groups(f.second, '2026-12-06')).toMatchObject([{ screens: 1 }]);
  await prep.step(start + minute);
  await prep.step(start + minute);
  expect(prep.groups(f.first, day).map((g) => g.screens)).toEqual([24, 24]);
  await prep.step(start + 3 * minute);
  const entries = prep.groups(f.first, day);
  expect(entries.map((g) => g.screens)).toEqual([24, 24, 10]);
  const freeze = f.journal.claim(start + dayMs + 90 * minute)!;
  // The older companion is selected first; this check also verifies scope stays independent across days.
  expect(freeze.scope.companionId).toBe(f.second.companionId);
  expect(prep.groups(f.first, day, undefined, 1, 1)).toEqual(entries.slice(1, 2));
  const frozen = f.restart();
  await frozen.step(start + 4 * minute);
  expect(frozen.groups(f.first, day)).toEqual(entries);
});

it('keeps source identity, scope and time intact when exact duplicates share a file and when an individual source is withdrawn', async () => {
  const f = await fixture(),
    prep = new PresencePreprocessing(f.store);
  for (const [i, bytes] of ['same actual pixels', 'same actual pixels', 'different image'].entries())
    await f.journal.add(f.first, 'screen', Buffer.from(bytes), start + i, start + i);
  const claim = f.journal.claim(start + 90 * minute)!;
  await prep.prepare(claim, new AbortController().signal);
  const first = prep.index(claim)[0]!;
  expect(first).toMatchObject({ screens: 3, duplicates: 1, from: start, to: start + 2 });
  const ids = prep.members(claim, first.id);
  expect(ids).toHaveLength(3);
  expect(first.representativeIds).toEqual([ids[0], ids[2]]);
  const files = ids.map((id) => f.journal.resolveEvidence(claim, id)!.path!);
  const metadata = await Promise.all(files.map((file) => stat(file, { bigint: true })));
  expect(metadata[0]!.ino).toEqual(metadata[1]!.ino);
  expect(metadata[1]!.nlink).toBeGreaterThanOrEqual(2n);
  expect(metadata[1]!.ino).not.toBe(metadata[2]!.ino);
  f.store.withdrawSources(f.first.companionId, f.first.securityDomainId, [ids[0]!]);
  expect(prep.index(claim)[0]).toMatchObject({
    screens: 2,
    duplicates: 0,
    from: start + 1,
    representativeIds: ids.slice(1),
  });
  expect(prep.members(claim, first.id)).toEqual(ids.slice(1));
  expect(await readFile(files[1]!, 'utf8')).toBe('same actual pixels');
  expect(prep.groups(f.second, day, claim.id)).toEqual([]);
  const group = f.store.createGroup({ title: '其他房间', memberIds: ['first', 'second'] });
  expect(() =>
    prep.groups({ ...f.first, conversationId: group.id, securityDomainId: group.securityDomainId }, day)
  ).toThrow('私聊');
  expect(() => prep.index({ ...claim, token: 'another-lease' })).toThrow('关闭');
  f.store.withdrawSources(f.first.companionId, f.first.securityDomainId, [claim.id]);
  expect(prep.groups(f.first, day)).toEqual([]);
});

it('adds late ASR and signed private message references to the same sealed interval without copying their text', async () => {
  const f = await fixture(),
    prep = new PresencePreprocessing(f.store);
  await f.journal.enqueueClip(f.first, Buffer.alloc(80, 7), start, start + 12_000);
  const unsub = f.journal.observeMessages(f.first);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 20_000);
  let message: string;
  try {
    message = f.store.enqueue({
      conversationId: f.first.conversationId,
      senderId: 'user',
      content: '来自私聊的未复制文本',
    }).message.id;
  } finally {
    clock.mockRestore();
    unsub();
  }
  await prep.step(start + 4 * minute);
  const group = prep.groups(f.first, day)[0]!;
  expect(group).toMatchObject({ clips: 1, messages: 1, utterances: 0 });
  const clip = f.journal.claimClip()!;
  await f.journal.finishClip(clip, {
    status: 'ready',
    segments: [{ startSeconds: 1.5, endSeconds: 3, text: '不该复制的音轨原句' }],
  });
  const recovered = f.restart();
  await recovered.step(start + 5 * minute);
  const claim = f.journal.claim(start + 91 * minute)!;
  await recovered.prepare(claim, new AbortController().signal);
  const speech = f.journal.transcripts(f.first, day).items[0]!.id;
  expect(recovered.index(claim)[0]).toMatchObject({
    id: group.id,
    utterances: 1,
    utteranceIds: [speech],
    recordingIds: [clip.id],
    messageIds: [message!],
  });
  expect(recovered.index(claim)[0]).not.toHaveProperty('excerpts');
  expect(recovered.groups(f.first, day)[0]?.excerpts).toEqual([
    { id: speech, at: start + 1500, kind: 'audio', text: '不该复制的音轨原句' },
    { id: message, at: start + 20000, kind: 'message', text: '来自私聊的未复制文本' },
  ]);
  expect(recovered.members(claim, group.id)).toEqual([speech, message!]);
  expect(
    JSON.stringify(f.store.taskTransaction((sql) => sql.prepare('SELECT * FROM bot_presence_preprocess_sources').all()))
  ).not.toMatch(/未复制文本|音轨原句/u);
  f.store.withdrawSources(f.first.companionId, f.first.securityDomainId, [clip.id]);
  expect(recovered.index(claim)[0]).toMatchObject({ clips: 0, messages: 1, utterances: 0 });
  expect(recovered.groups(f.first, day)[0]?.excerpts?.map((item) => item.id)).toEqual([message]);
  await f.journal.clearCompanion(f.first.companionId);
  expect(recovered.groups(f.first, day)).toEqual([]);
});

it('schedules a speech-heavy window at 45 minutes and offers distinct early, middle and late transcript references', async () => {
  const f = await fixture(),
    prep = new PresencePreprocessing(f.store);
  await f.journal.enqueueClip(f.first, Buffer.alloc(80, 7), start, start + 12_000);
  const clip = f.journal.claimClip()!;
  const segments = Array.from({ length: 24 }, (_, i) => ({
    startSeconds: i * 0.4,
    endSeconds: i * 0.4 + 0.3,
    text:
      i === 0 ? '第一条简报。' : i === 1 ? '第一条简报！' : i < 20 ? '嗯。' : '最后几条都是新的讲解，第' + i + '条。',
  }));
  await f.journal.finishClip(clip, { status: 'ready', segments });
  expect(f.journal.claim(start + 44 * minute)).toBeUndefined();
  await prep.step(start + 3 * minute);
  await prep.step(start + 3 * minute);
  expect(f.journal.claim(start + 44 * minute)).toBeUndefined();
  const claim = f.journal.claim(start + 45 * minute)!;
  expect(claim.from).toBe(start);
  await prep.prepare(claim, new AbortController().signal);
  const transcript = f.journal.transcripts(f.first, day).items;
  const first = prep.index(claim)[0]!;
  expect(first.utteranceIds).toEqual([transcript[0]!.id, transcript[11]!.id, transcript[22]!.id]);
  expect(prep.groups(f.first, day)[0]?.excerpts?.map((item) => item.text)).toEqual([
    segments[0]!.text,
    segments[22]!.text,
  ]);
  expect(prep.members(claim, first.id)).toHaveLength(23);
  expect(f.journal.evidencePage(claim, { role: 'audio', limit: 32 }).items).toHaveLength(24);
});

it('catches up the frozen legacy batch before a first model dispatch, supports interruption and does not await later days', async () => {
  const f = await fixture();
  for (let i = 0; i < 60; i++)
    await f.journal.add(f.first, 'screen', Buffer.from('legacy frame ' + i), start + i, start + i);
  await f.journal.add(f.second, 'screen', Buffer.from('later day'), start + dayMs, start + dayMs);
  const prep = new PresencePreprocessing(f.store),
    claim = f.journal.claim(start + dayMs + 90 * minute)!;
  const stop = new AbortController();
  setImmediate(() => stop.abort());
  await expect(prep.prepare(claim, stop.signal)).rejects.toThrow();
  await prep.prepare(claim, new AbortController().signal);
  const entries = prep.index(claim);
  expect(entries.map((g) => g.screens)).toEqual([24, 24, 12]);
  expect(entries.flatMap((g) => prep.members(claim, g.id))).toHaveLength(60);
  expect(prep.groups(f.second, '2026-12-08')).toEqual([]);
  const restart = f.restart();
  await restart.prepare(claim, new AbortController().signal);
  expect(restart.index(claim)).toEqual(entries);
  await restart.step(start + dayMs + 3 * minute);
  expect(restart.groups(f.second, '2026-12-08')).toHaveLength(0);
  for (let i = 0; i < 3; i++) await restart.step(start + dayMs + 3 * minute);
  expect(restart.groups(f.second, '2026-12-08')).toMatchObject([{ screens: 1 }]);
});
