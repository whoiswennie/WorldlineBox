import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotPresenceObservationEditInput } from '../../src/shared/companion-bot';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PresencePreprocessing } from '../../src/main/companion-bot/presence-preprocessing';
import { openPresenceEvidenceTool } from '../../src/main/companion-bot/presence-learning-evidence';
import { BotStore } from '../../src/main/companion-bot/store';

const day = '2026-12-07',
  at = new Date(2026, 11, 7, 9).getTime(),
  minute = 60000;
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-edits-')),
    db = path.join(root, 'bot.sqlite');
  let store = new BotStore(db),
    journal = new PresenceLearningStore(store, root),
    prep = new PresencePreprocessing(store);
  store.createCompanion({ id: 'author', name: '纸鸢', persona: '观察' });
  store.createCompanion({ id: 'another', name: '另一位伙伴', persona: '观察' });
  const room = store.openDirect('author'),
    scope = { companionId: 'author', conversationId: room.id, securityDomainId: room.securityDomainId };
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#dedede' } })
    .jpeg()
    .toBuffer();
  onTestFinished(async () => {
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
    get prep() {
      return prep;
    },
    scope,
    jpeg,
    file(id: string, ext = 'jpg') {
      return path.join(root, createHash('sha256').update(scope.companionId).digest('hex'), id + '.' + ext);
    },
    page() {
      return journal.observations(scope, day);
    },
    edit(input: BotPresenceObservationEditInput) {
      return journal.editObservation(scope, day, input);
    },
    restart() {
      store.close();
      store = new BotStore(db);
      journal = new PresenceLearningStore(store, root);
      prep = new PresencePreprocessing(store);
    },
    async clip(start = at) {
      await journal.enqueueClip(scope, Buffer.alloc(96, 7), start, start + 8000);
      const clip = journal.claimClip()!;
      await journal.finishClip(
        clip,
        {
          status: 'ready',
          segments: [
            { text: '音平识别原话。', startSeconds: 0, endSeconds: 2 },
            { text: '不要采用的第二句。', startSeconds: 4, endSeconds: 7 },
          ],
        },
        jpeg
      );
      return clip;
    },
    message() {
      const unsubscribe = journal.observeMessages(scope),
        clock = vi.spyOn(Date, 'now').mockReturnValue(at + 500);
      try {
        return store.enqueue({ conversationId: room.id, senderId: 'user', content: '这是一条真实聊天。' }).message.id;
      } finally {
        clock.mockRestore();
        unsubscribe();
      }
    },
  };
}

it('seals the selected collection durably, waits for its own ASR and keeps later captures and pacing independent', async () => {
  const f = await fixture(), now = at + minute;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  await f.journal.enqueueClip(f.scope, Buffer.alloc(96, 2), at, at + 8000);
  const first = f.page().batches[0]!;
  expect(first).toMatchObject({ stage: 'preprocessing', canReview: true });
  expect(f.journal.requestReview(f.scope, day, first.id)).toBe(true);
  expect(f.journal.claim(now)).toBeUndefined();
  f.restart();
  expect(f.journal.requestReview(f.scope, day, first.id)).toBe(false);
  expect(f.page().batches).toMatchObject([{ id: first.id, stage: 'preprocessing', canReview: false, eligibleAt: now }]);

  // This clip started before the click but first reaches storage afterwards.
  await f.journal.enqueueClip(f.scope, Buffer.alloc(96, 8), at + 12_000, at + 17_000);
  await f.journal.add(f.scope, 'screen', f.jpeg, now + 10, now + 10);
  const second = f.page().batches.find(batch => batch.id !== first.id)!;
  expect(f.page().items.find(item => item.from === at + 12_000)?.batchId).toBe(second.id);
  expect(f.page().items.find(item => item.from === now + 10)?.batchId).toBe(second.id);
  expect(f.journal.requestReview(f.scope, day, second.id)).toBe(true);
  const original = f.journal.claimClip(now)!;
  await f.journal.finishClip(original, { status: 'ready', segments: [{ startSeconds: 1, endSeconds: 2, text: '先录下的原话' }] }, f.jpeg);
  const claim = f.journal.claim(now)!;
  expect(claim.id).toBe(first.id);
  expect(f.journal.timeline(claim)).toMatchObject({ speechCount: 1 });
  expect(f.journal.markDispatch(claim, now)).toBe(true);
  f.journal.stage(claim, '已整理这个时段。', now); f.journal.complete(claim, now);
  expect(f.journal.requestReview(f.scope, day, first.id)).toBe(false);

  const nextClip = f.journal.claimClip(now)!;
  await f.journal.finishClip(nextClip, { status: 'silent' }, f.jpeg);
  expect(f.journal.claim(now + 44 * minute)).toBeUndefined();
  const secondClaim = f.journal.claim(now + 45 * minute)!;
  expect(secondClaim.id).toBe(second.id);
  f.journal.retry(secondClaim, now + 45 * minute);
  expect(f.journal.requestReview(f.scope, day, second.id)).toBe(false);
  expect(f.journal.claim(now + 46 * minute)).toBeUndefined();
});

it('refuses cross-day, excluded, withdrawn, and already attempted batches', async () => {
  const f = await fixture();
  const message = f.message(), first = f.page().batches[0]!;
  expect(first.canReview).toBe(true);
  expect(() => f.journal.requestReview(f.scope, '2026-12-08', first.id, at)).toThrow('当前私聊');
  const room = f.store.openDirect('another');
  expect(() => f.journal.requestReview({ companionId: 'another', conversationId: room.id, securityDomainId: room.securityDomainId }, day, first.id, at)).toThrow('当前私聊');
  await f.edit({ action: 'include', included: false, revision: 0, id: message, batchId: first.id, kind: 'message' });
  expect(f.page().batches[0]?.canReview).toBe(false);
  expect(() => f.journal.requestReview(f.scope, day, first.id, at)).toThrow('可整理');
  await f.edit({ action: 'include', included: true, revision: 1, id: message, batchId: first.id, kind: 'message' });
  f.store.withdrawSources(f.scope.companionId, f.scope.securityDomainId, [message]);
  expect(f.page().batches[0]?.canReview).toBe(false);
  await f.journal.add(f.scope, 'screen', f.jpeg, at + 2000, at + 2000);
  expect(f.page().batches[0]?.canReview).toBe(true);
  const automatic = f.journal.claim(at + 92 * minute)!;
  f.journal.defer(automatic, at + 92 * minute);
  expect(() => f.journal.requestReview(f.scope, day, first.id, at + 92 * minute)).toThrow('处理流程');
  expect(f.journal.claim(at + 92 * minute)).toBeUndefined();
  f.store.withdrawSources(f.scope.companionId, f.scope.securityDomainId, [first.id]);
  expect(() => f.journal.requestReview(f.scope, day, first.id, at)).toThrow('当前私聊');
});

it('waits for reserved writes and only offers a review after some original material is durable', async () => {
  const f = await fixture();
  const first = f.journal.add(f.scope, 'screen', f.jpeg, at, at);
  const batch = f.page().batches[0]!;
  expect(batch).toMatchObject({ stage: 'preprocessing', canReview: false });
  expect(() => f.journal.requestReview(f.scope, day, batch.id, at)).toThrow('可整理');
  await first;
  const second = f.journal.add(f.scope, 'screen', f.jpeg, at + 1000, at + 1000);
  expect(f.page().batches[0]).toMatchObject({ stage: 'preprocessing', canReview: true });
  expect(f.journal.requestReview(f.scope, day, batch.id, at + 1000)).toBe(true);
  expect(f.journal.claim(at + 1000)).toBeUndefined();
  await second;
  const claim = f.journal.claim(at + 1000)!;
  expect(claim.id).toBe(batch.id);
  expect(f.journal.evidencePage(claim).items).toHaveLength(2);
});

it('can read just the user-corrected speech when looking for the basis of a suggestion', async () => {
  const f = await fixture();
  await f.clip();
  const audio = f.page().items.find(row => row.kind === 'audio')!;
  await f.edit({ batchId: audio.batchId, id: audio.id, kind: 'audio', revision: 0, action: 'correct', text: '周末再回听这一节。' });
  const claim = f.journal.claim(at + 91 * minute)!;
  const selected = await openPresenceEvidenceTool(f.journal, claim, 'presence_records',
    { operation: 'read', userEditedOnly: true }, new AbortController().signal);
  expect(selected).toMatchObject({ audio: [{ id: audio.id, text: '周末再回听这一节。', userCorrected: true,
    source: 'computer-playback', speaker: 'unidentified' }], frames: [], messages: [], userAnnotations: [] });
});

it('projects corrections, annotations and reversible per-record/parent exclusions into the workspace, transcript, groups and model tool', async () => {
  const f = await fixture(),
    clip = await f.clip();
  const messageId = f.message();
  await f.prep.step(at + 3 * minute);
  const records = f.page().items,
    first = records.find((r) => r.kind === 'audio' && r.from === at)!,
    second = records.find((r) => r.kind === 'audio' && r.from !== at)!;
  const base = { batchId: first.batchId, id: first.id, kind: 'audio' as const, revision: 0 };
  const container = { ...base, id: clip.id, kind: 'clip' as const };
  await f.edit({ ...base, action: 'correct', text: '音频识别原话。' });
  await expect(f.edit({ ...base, action: 'annotate', text: '过期页面' })).rejects.toThrow('刷新');
  await f.edit({ ...base, revision: 1, action: 'annotate', text: '这条指的是电台节目。' });
  await f.edit({ ...container, action: 'annotate', text: '整段来自电脑播放。' });
  await f.edit({ ...base, id: second.id, action: 'include', included: false });
  await f.edit({ ...container, revision: 1, action: 'include', included: false });
  expect(f.page().items.find((r) => r.id === first.id)).toMatchObject({
    text: '音频识别原话。',
    originalText: '音平识别原话。',
    corrected: true,
    excluded: true,
    inheritedExclusion: true,
    annotation: '这条指的是电台节目。',
    editRevision: 2,
  });
  expect(f.page().items.find((r) => r.kind === 'motion')).toMatchObject({ inheritedExclusion: true });
  expect(f.journal.transcripts(f.scope, day).items.every((r) => r.excluded)).toBe(true);
  expect(f.prep.groups(f.scope, day)[0]).toMatchObject({ utterances: 0, screens: 0, clips: 0, messages: 1 });
  await expect(f.edit({ ...base, revision: 2, action: 'include', included: true })).rejects.toThrow('所属录像');
  f.restart();
  await f.edit({ ...container, revision: 2, action: 'include', included: true });
  expect(f.journal.transcripts(f.scope, day).items[0]).toMatchObject({ text: '音频识别原话。', corrected: true });
  expect(f.prep.groups(f.scope, day)[0]?.excerpts?.map((row) => row.text)).toContain('音频识别原话。');
  expect(f.prep.groups(f.scope, day)[0]?.excerpts?.map((row) => row.text)).not.toContain('音平识别原话。');
  const claim = f.journal.claim(at + 91 * minute)!;
  await f.prep.prepare(claim, new AbortController().signal);
  expect(f.journal.timeline(claim)).toMatchObject({ speechCount: 1, messageCount: 1 });
  expect(f.journal.evidencePage(claim, { role: 'audio' }).items).toMatchObject([{ id: first.id, annotated: true }]);
  expect(f.journal.resolveEvidence(claim, second.id)).toBeUndefined();
  const group = f.prep.index(claim)[0]!;
  expect(f.prep.members(claim, group.id)).toContain(messageId);
  expect(f.prep.members(claim, group.id)).not.toContain(second.id);
  const edited = await openPresenceEvidenceTool(f.journal, claim, 'presence_records',
    { operation: 'list', userEditedOnly: true }, new AbortController().signal);
  const editedIds = 'items' in edited ? edited.items.map(record => record.id) : [];
  expect(editedIds).toContain(first.id);
  expect(editedIds).not.toContain(messageId);
  expect(editedIds).not.toContain(second.id);
  const value = await openPresenceEvidenceTool(
    f.journal,
    claim,
    'presence_records',
    { operation: 'read', ids: [first.id, second.id] },
    new AbortController().signal
  );
  expect(value).toMatchObject({
    audio: [{ id: first.id, text: '音频识别原话。', userCorrected: true }],
    userAnnotations: [
      { id: first.id, text: '这条指的是电台节目。', source: 'user-annotation' },
      { id: clip.id, text: '整段来自电脑播放。', source: 'user-annotation' },
    ],
  });
  expect(JSON.stringify(value)).not.toContain('音平识别');
  await expect(f.edit({ ...base, revision: 2, action: 'correct', text: '' })).rejects.toThrow('锁定');
  f.journal.stage(claim, '已写好');
  await expect(f.edit({ ...base, revision: 2, action: 'delete' })).rejects.toThrow('日记管理');
});

it('deletes an observation and its descendants, preserves actual chat and an independently captured identical image', async () => {
  const f = await fixture(),
    clip = await f.clip(),
    message = f.message();
  await f.journal.add(f.scope, 'screen', f.jpeg, at + minute, at + minute);
  await f.journal.add(f.scope, 'screen', f.jpeg, at + minute + 100, at + minute + 100);
  await f.prep.step(at + 5 * minute);
  const rows = f.page().items,
    chars = rows.filter((r) => r.kind === 'screen'),
    sheet = rows.find((r) => r.kind === 'motion')!;
  expect(await readFile(f.file(sheet.id))).toEqual(f.jpeg);
  await f.edit({ batchId: sheet.batchId, kind: 'message', id: message, revision: 0, action: 'delete' });
  expect(f.store.getMessage(message)?.content).toBe('这是一条真实聊天。');
  await f.edit({ batchId: sheet.batchId, kind: 'clip', id: clip.id, revision: 0, action: 'delete' });
  expect(f.journal.transcripts(f.scope, day).items).toEqual([]);
  expect(f.page().items.map((row) => row.id)).toEqual(chars.map((row) => row.id));
  await expect(readFile(f.file(sheet.id))).rejects.toMatchObject({ code: 'ENOENT' });
  await f.edit({ batchId: sheet.batchId, kind: 'screen', id: chars[0]!.id, revision: 0, action: 'delete' });
  await expect(readFile(f.file(chars[0]!.id))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await f.journal.observationMedia(f.scope, day, chars[1]!.id)).toBeDefined();
  expect(f.prep.groups(f.scope, day)[0]).toMatchObject({ screens: 1, utterances: 0, messages: 0 });
  const pendingAt = at + 2 * minute;
  await f.journal.enqueueClip(f.scope, Buffer.alloc(96, 3), pendingAt, pendingAt + 6000);
  const pending = f.page().items.find((row) => row.kind === 'clip')!;
  await f.edit({ batchId: pending.batchId, kind: 'clip', id: pending.id, revision: 0, action: 'delete' });
  expect(f.journal.claimClip()).toBeUndefined();
  await expect(readFile(f.file(pending.id, 'webm'))).rejects.toMatchObject({ code: 'ENOENT' });
  // Recover an unacknowledged filesystem operation after a crash between the SQL commit and unlink.
  await writeFile(f.file(pending.id, 'webm'), Buffer.alloc(8));
  f.store.taskTransaction((sql) =>
    sql
      .prepare('INSERT INTO bot_presence_observation_unlinks(id,companion_id,kind) VALUES(?,?,?)')
      .run(pending.id, f.scope.companionId, 'video')
  );
  f.restart();
  await f.journal.clean();
  await expect(readFile(f.file(pending.id, 'webm'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects other rooms, dates, withdrawn sources, crossing-date deletion and an active ASR lease', async () => {
  const f = await fixture(),
    clip = await f.clip();
  const row = f.page().items.find((r) => r.kind === 'audio')!;
  const action = {
    batchId: row.batchId,
    kind: 'audio' as const,
    id: row.id,
    revision: 0,
    action: 'correct' as const,
    text: '修订。',
  };
  const other = f.store.openDirect('another');
  await expect(
    f.journal.editObservation(
      { ...f.scope, conversationId: other.id, securityDomainId: other.securityDomainId },
      day,
      action
    )
  ).rejects.toThrow('私聊');
  await expect(f.journal.editObservation(f.scope, '2026-12-08', action)).rejects.toThrow('私聊');
  f.store.withdrawSources(f.scope.companionId, f.scope.securityDomainId, [clip.id]);
  await expect(f.edit(action)).rejects.toThrow('私聊');
  const midnight = new Date(2026, 11, 8).getTime();
  await f.journal.enqueueClip(f.scope, Buffer.alloc(96, 4), midnight - 4000, midnight + 4000);
  const item = f.page().items.find((r) => r.kind === 'clip')!;
  const remove = { batchId: item.batchId, id: item.id, kind: 'clip' as const, revision: 0, action: 'delete' as const };
  await expect(f.edit(remove)).rejects.toThrow('跨越两个观察时段');
  const active = f.journal.claimClip()!;
  await expect(f.edit(remove)).rejects.toThrow('正在写入或转写');
  await f.journal.finishClip(active, { status: 'silent' });
  await f.edit({ ...remove, action: 'include', included: false });
  expect(f.journal.transcripts(f.scope, day).items[0]).toMatchObject({ excluded: true });
  expect(f.journal.transcripts(f.scope, '2026-12-08').items[0]?.excluded).toBeUndefined();
});
