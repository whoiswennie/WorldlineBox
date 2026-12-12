import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { encodePresenceStill } from '../../src/main/companion-bot/presence-images';
import { presencePhysicalSize, BOT_PRESENCE_STILL_EDGE, BOT_PRESENCE_CAPTURE_EDGE } from '../../src/shared/companion-bot-media';
import { PresenceLearningStore, hasPresenceLearningWork, type PresenceLearningClaim } from '../../src/main/companion-bot/presence-learning-store';
import { openPresenceEvidenceTool, previewPresenceEvidence } from '../../src/main/companion-bot/presence-learning-evidence';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMaintenanceStore, companionQuietUntil } from '../../src/main/companion-bot/memory-maintenance-store';
import { COMPANION_IDLE_MAINTENANCE } from '../../src/shared/companion-bot-maintenance';

const scope = { companionId: 'alice', conversationId: 'private', securityDomainId: 'domain' };
const minute = 60000;
const at = new Date(2026, 11, 7, 9, 0).getTime();
const tomorrow = new Date(2026, 11, 8, 1, 0).getTime();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'presence-journal-'));
  const db = path.join(root, 'store.sqlite'), media = path.join(root, 'media');
  let bot = new BotStore(db);
  let journal = new PresenceLearningStore(bot, media);
  cleanups.push(async () => { await journal.drain(); bot.close(); await rm(root, { recursive: true, force: true }); });
  return { get bot() { return bot; }, get journal() { return journal; }, media,
    firstFile(claim: PresenceLearningClaim) { return journal.resolveEvidence(claim, journal.evidencePage(claim, { limit: 1 }).items[0]!.id)!.path!; },
    restart() { bot.close(); bot = new BotStore(db); journal = new PresenceLearningStore(bot, media); },
    add(time: number, other = scope) { return journal.add(other, 'screen', Buffer.from('picture-' + time), time, time); } };
}

it('keeps silent baselines local across batches and restarts, while respecting edits and explicit review', async () => {
  const f = await fixture(), still = Buffer.from('same desktop');
  const companion = f.bot.createCompanion({ id: 'reader', name: '纸鸢', persona: '留意细节' });
  const room = f.bot.openDirect(companion.id);
  const owner = { companionId: companion.id, conversationId: room.id, securityDomainId: room.securityDomainId };
  const day = '2026-12-07';
  await f.journal.add(owner, 'screen', still, at, at, 'baseline');
  await f.journal.add(owner, 'screen', still, at, at + 3 * minute);
  await f.journal.add(owner, 'screen', still, at + 89 * minute, at + 92 * minute);
  f.restart();
  for (let i = 0; i < 2; i++) {
    const claim = f.journal.claim(at + 200 * minute)!;
    expect(f.journal.hasExperience(claim)).toBe(false);
    f.journal.finishWithoutDiary(claim);
  }
  for (const [index, mode] of ['manual', 'annotated', 'changed', 'excluded'].entries()) {
    const now = at + (210 + 100 * index) * minute;
    await f.journal.add(owner, 'screen', still, now, now, 'baseline');
    if (mode === 'changed' || mode === 'excluded') await f.journal.add(owner, 'screen', Buffer.from('new work'), now + 1, now + 1);
    const item = f.journal.observations(owner, day).items[0]!;
    if (mode === 'manual') expect(f.journal.requestReview(owner, day, item.batchId, now)).toBe(true);
    if (mode === 'annotated' || mode === 'excluded') {
      await f.journal.editObservation(owner, day, { id: item.id, batchId: item.batchId, kind: 'screen', revision: 0,
        ...(mode === 'annotated' ? { action: 'annotate' as const, text: '今天终于通过了' } : { action: 'include' as const, included: false }) });
    }
    const claim = f.journal.claim(now + 95 * minute)!;
    expect(f.journal.hasExperience(claim), mode).toBe(mode !== 'excluded');
    f.journal.finishWithoutDiary(claim);
  }
  expect(f.journal.claim(tomorrow)).toBeUndefined();
});

it('preserves physical screen pixels including close-together changes; an overview and a detail use distinct resolutions',async()=>{
  const display={size:{width:1920,height:1080},scaleFactor:2};
  expect(presencePhysicalSize(display,BOT_PRESENCE_STILL_EDGE)).toEqual({width:3840,height:2160});
  expect(presencePhysicalSize(display,BOT_PRESENCE_CAPTURE_EDGE)).toEqual({width:2560,height:1440});
  expect(presencePhysicalSize({size:{width:800,height:1280},scaleFactor:1},BOT_PRESENCE_STILL_EDGE)).toEqual({width:800,height:1280});
  const actual={width:1920,height:1080}, bitmap=Buffer.alloc(actual.width*actual.height*4);
  // Alternating red and black four-pixel bars, in Electron's BGRA order.
  for(let x=0;x<actual.width*actual.height;x++){bitmap[x*4+2]=x%8<4?255:0;bitmap[x*4+3]=255;}
  const pixels=vi.fn(()=>bitmap);
  const still=await encodePresenceStill({getScaleFactors:()=>[1,2],getSize:()=>({width:960,height:540}),toBitmap:pixels} as unknown as Electron.NativeImage,actual);
  expect(pixels).toHaveBeenCalledWith({scaleFactor:2});
  expect(await sharp(still).metadata()).toMatchObject(actual);
  const rgb=await sharp(still).removeAlpha().raw().toBuffer();
  expect(rgb[3]).toBeGreaterThan(240); expect(rgb[3*5]).toBeLessThan(15); expect(rgb[5]).toBeLessThan(15);
  const f=await fixture();
  await f.journal.add(scope,'screen',still,at,at);
  await f.journal.add(scope,'screen',still,at+3000,at+3000);
  const claim=f.journal.claim(tomorrow)!, signal=new AbortController().signal, id=f.journal.evidencePage(claim).items[1]!.id;
  expect(await readFile(f.journal.resolveEvidence(claim,id)!.path!)).toEqual(still);
  const preview=await previewPresenceEvidence(f.journal,claim,signal);
  const previewInfo=await sharp(Buffer.from(preview.images[0]!.data,'base64')).metadata();
  expect(previewInfo.width).toBeLessThanOrEqual(1024);
  const detail=await openPresenceEvidenceTool(f.journal,claim,'presence_records',{operation:'read',ids:[id]},signal);
  expect(Buffer.from(detail.observationImages[0]!.data,'base64')).toEqual(still);
  const region=await openPresenceEvidenceTool(f.journal,claim,'presence_records',{operation:'read',ids:[id],crop:{x:0.5,y:0,width:0.5,height:1}},signal);
  expect(await sharp(Buffer.from(region.observationImages[0]!.data,'base64')).metadata()).toMatchObject({width:960,height:1080});
  expect(region.sourceEventIds).toEqual([id]);
});

it('leaves a chatting owner editable, leases a quiet peer and resumes at the last foreground deadline across restart', async () => {
  const f = await fixture();
  const quiet = COMPANION_IDLE_MAINTENANCE.quietMs, due = at + 100 * minute;
  const bob = {companionId:'bob', conversationId:'bob-room', securityDomainId:'bob-dm'};
  await f.add(at);
  await f.journal.add(bob,'screen',Buffer.from('second picture'),at+1,at+1);
  const activity = new BotMaintenanceStore(f.bot);
  activity.recordForeground(scope.companionId, due);
  activity.recordForeground(scope.companionId, due + quiet - 10_000);
  const resumeAt = due + 2 * quiet - 10_000;
  expect(companionQuietUntil(f.bot,scope.companionId)).toBe(resumeAt);
  expect(companionQuietUntil(f.bot,bob.companionId)).toBe(0);
  expect(f.journal.claim(due, candidate => candidate.companionId === bob.companionId)).toBeUndefined();
  const peer = f.journal.claim(due)!;
  expect(peer.scope).toEqual(bob);
  f.journal.stage(peer,'我在另一扇窗边等到了太阳。',due); f.journal.complete(peer,due);
  f.restart();
  expect(f.journal.claim(resumeAt - 1)).toBeUndefined();
  expect(f.bot.taskTransaction(sql=>sql.prepare(`SELECT attempts,attempted_at,token,state FROM bot_presence_batches b
    JOIN bot_presence_days d ON b.day_id=d.id WHERE d.companion_id=?`).get(scope.companionId)))
    .toEqual({attempts:0,attempted_at:null,token:null,state:'open'});
  const first = f.journal.claim(resumeAt)!;
  expect(first.scope).toEqual(scope);
  const restored = new BotMaintenanceStore(f.bot);
  // Foreground arrived after admission, before the native /turn boundary.
  restored.recordForeground(scope.companionId, resumeAt+1);
  expect(f.journal.markDispatch(first,resumeAt+1)).toBe(false);
  f.journal.defer(first,resumeAt+1);
  expect(f.journal.claim(resumeAt+quiet)).toBeUndefined();
  const second = f.journal.claim(resumeAt+quiet+1)!;
  expect(second).toMatchObject({id:first.id,attempt:first.attempt});
  expect(f.journal.markDispatch(second,resumeAt+quiet+1)).toBe(true);
  f.journal.stage(second,'窗外的光慢慢亮了起来。',resumeAt+quiet+2);
  f.journal.defer(second,resumeAt+quiet+2,1);
  restored.recordForeground(scope.companionId,resumeAt+quiet+3);
  expect(f.journal.claim(resumeAt+quiet+3,()=>true)).toBeUndefined();
  const index = f.journal.claim(resumeAt+quiet+3)!;
  expect(index).toMatchObject({id:first.id,draft:'窗外的光慢慢亮了起来。'});
  f.journal.complete(index,resumeAt+quiet+3);
  restored.recordForeground(scope.companionId,tomorrow);
  // The other owner's previous-day summary can run while this owner remains quiet.
  const otherDay = f.journal.claim(tomorrow)!;
  expect(otherDay).toMatchObject({kind:'day',scope:bob});
  f.journal.stage(otherDay,'我的窗边故事。',tomorrow); f.journal.complete(otherDay,tomorrow);
  expect(f.journal.claim(tomorrow+quiet-1,candidate=>candidate.companionId===bob.companionId)).toBeUndefined();
  expect(f.journal.claim(tomorrow+quiet,candidate=>candidate.companionId===bob.companionId)).toMatchObject({kind:'day',scope});
});

it('paces a backlog of daily reviews independently of the owner’s current batches, private peers and true native replays', async () => {
  const f = await fixture(), day = 24*60*minute, now = at+3*day+3*60*minute;
  const peer = {companionId:'bob',conversationId:'bob-room',securityDomainId:'bob-dm'};
  for (const start of [at,at+day,at+2*day]) await f.add(start);
  await f.journal.add(peer,'screen',Buffer.from('peer still'),at+1,at+1);
  // The batch diaries already existed when the application came back online.
  f.bot.taskTransaction(sql=>sql.prepare("UPDATE bot_presence_batches SET state='learned',draft='已完成的时段手记。',finished_at=ended").run());
  const onlyAlice = (candidate: typeof scope) => candidate.companionId !== scope.companionId;
  const a1 = f.journal.claim(now,onlyAlice)!;
  expect(a1).toMatchObject({kind:'day',day:'2026-12-07',scope});
  expect(f.journal.markDispatch(a1,now)).toBe(true);
  f.journal.defer(a1,now,90*minute+1);
  expect(f.journal.claim(now+1,onlyAlice)).toBeUndefined();
  await f.add(now-2*60*minute);
  const today = f.journal.claim(now+2,onlyAlice)!;
  expect(today).toMatchObject({kind:'batch',scope});
  expect(f.journal.markDispatch(today,now+2)).toBe(true);
  f.journal.stage(today,'今天上午的手记。',now+2); f.journal.complete(today,now+2);
  const bob = f.journal.claim(now+3)!;
  expect(bob).toMatchObject({kind:'day',scope:peer});
  expect(f.journal.markDispatch(bob,now+3)).toBe(true);
  f.journal.stage(bob,'另一位伙伴的一日回顾。',now+3); f.journal.complete(bob,now+3);
  f.restart();
  expect(f.journal.claim(now+45*minute-1)).toBeUndefined();
  const a2 = f.journal.claim(now+45*minute)!;
  expect(a2).toMatchObject({kind:'day',day:'2026-12-08'});
  expect(f.journal.markDispatch(a2,now+45*minute)).toBe(true);
  f.journal.stage(a2,'第二天的手记。',now+45*minute); f.journal.defer(a2,now+45*minute,1);
  const receipt = f.journal.claim(now+45*minute+1)!;
  expect(receipt).toMatchObject({id:a2.id,draft:'第二天的手记。'}); f.journal.complete(receipt,now+45*minute+1);
  expect(f.journal.claim(now+90*minute-1)).toBeUndefined();
  const a3 = f.journal.claim(now+90*minute)!;
  expect(a3).toMatchObject({kind:'day',day:'2026-12-09'});
  expect(f.journal.markDispatch(a3,now+90*minute)).toBe(true);
  f.journal.stage(a3,'第三天的手记。',now+90*minute); f.journal.complete(a3,now+90*minute);
  const replay = f.journal.claim(now+90*minute+1)!;
  expect(replay).toMatchObject({id:a1.id,attempt:a1.attempt});
  expect(f.journal.markDispatch(replay,now+90*minute+1)).toBe(true);
  expect(f.bot.taskTransaction(sql=>sql.prepare('SELECT dispatched_at FROM bot_presence_batches WHERE id=?').get(a1.id)))
    .toEqual({dispatched_at:now});
});

it('recovers partial windows before a learning event, then stages, indexes and consolidates independently', async () => {
  const f = await fixture();
  await f.add(at);
  expect(f.journal.claim(at + 10 * minute)).toBeUndefined();
  f.restart();
  expect(f.bot.taskTransaction(sql => hasPresenceLearningWork(sql))).toBe(true);
  const first = f.journal.claim(at + 90 * minute)!;
  expect(first).toMatchObject({ kind: 'batch', day: '2026-12-07', scope });
  const file = f.firstFile(first);
  expect(await readFile(file, 'utf8')).toBe('picture-' + at);
  f.journal.stage(first, '上午写作。');
  f.restart();
  const retry = f.journal.claim(at + 94 * minute)!;
  expect(retry).toMatchObject({ id: first.id, draft: '上午写作。', attempt: 0 });
  expect(() => f.journal.complete(first)).toThrow();
  f.journal.complete(retry, at + 95 * minute);
  expect(f.journal.progress(scope, at + 96 * minute)).toMatchObject({ organized: 1, pending: 0 });
  await f.journal.clean(tomorrow);
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  const daily = f.journal.claim(tomorrow)!;
  expect(daily).toMatchObject({ kind: 'day', day: first.day, scope, summaries: ['上午写作。'], sourceIds: [first.id] });
  f.journal.stage(daily, '记得今天上午的写作时光。');
  f.journal.complete(daily, tomorrow);
  expect(f.journal.claim(tomorrow)).toBeUndefined();
  expect(f.journal.history(scope)).toEqual([{ day: first.day, organized: 1, pending: 0, indexing: 0, skipped: 0, learnedAt: tomorrow, dayOrganized: true }]);
  expect(f.journal.history({ ...scope, securityDomainId: 'other' })).toEqual([]);
});

it('extends the duration of a static scene without filling a batch with identical frames', async () => {
  const f = await fixture();
  await f.add(at);
  for (let end = 3; end <= 60; end += 3) {
    await f.journal.add(scope, 'screen', Buffer.from('same view'), at + (end - 3) * minute, at + end * minute);
  }
  expect(f.journal.claim(at + 61 * minute)).toBeUndefined();
  f.restart();
  const batch = f.journal.claim(at + 90 * minute)!;
  expect(f.journal.evidencePage(batch).items).toHaveLength(1);
  expect(f.journal.evidencePage(batch).items[0]).toMatchObject({ from: at, to: at + 60 * minute, observations: 21 });
});

it('fences only previously dispatched unstaged native attempts when upgrading the old representative-frame schema', async () => {
  const f = await fixture();
  for (const companionId of ['old-running','old-draft','already-indexed','fresh']) await f.add(at, { ...scope, companionId });
  f.bot.taskTransaction(sql => {
    sql.prepare('ALTER TABLE bot_presence_evidence DROP COLUMN observations').run();
    const set = sql.prepare(`UPDATE bot_presence_batches SET state=?,token=?,draft=?,attempted_at=? WHERE day_id=
      (SELECT id FROM bot_presence_days WHERE companion_id=?)`);
    set.run('running','old-lease',null,at,'old-running');
    set.run('pending',null,'durable draft',at,'old-draft');
    set.run('learned',null,'indexed diary',at,'already-indexed');
  });
  const read = () => f.bot.taskTransaction(sql => sql.prepare(`SELECT b.id,b.started,d.companion_id AS owner,d.day,b.native_attempt AS attempt,
    b.state,b.draft,b.token FROM bot_presence_batches b JOIN bot_presence_days d ON d.id=b.day_id ORDER BY owner`).all()) as
    {id:string;started:number;owner:string;day:string;attempt:number;state:string;draft:string|null;token:string|null}[];
  const prior = read();
  f.restart();
  const expected = prior.map(r => r.owner === 'old-running' ? { ...r, attempt: 1, state: 'pending', token: null } : r);
  expect(read()).toEqual(expected);
  f.restart();
  expect(read()).toEqual(expected);
});

it('pages every change across a dense window, paces independent batches, and fences terminal native retries', async () => {
  const f = await fixture();
  for (let i = 0; i < 90; i++) await f.add(at + i * minute);
  const first = f.journal.claim(at + 90 * minute)!;
  expect(f.journal.timeline(first)).toMatchObject({ mediaCount: 45, messageCount: 0 });
  const manifest = f.journal.evidencePage(first, { limit: 40 });
  expect(manifest.items[0]!.from).toBe(at);
  const rest = f.journal.evidencePage(first, { offset: manifest.nextOffset });
  expect(rest.items).toHaveLength(5);
  expect(rest.items.at(-1)!.to).toBe(at + 44 * minute);
  expect(first.to).toBeLessThan(at + 45 * minute);
  expect(f.journal.markDispatch(first, at + 90 * minute)).toBe(true);
  f.journal.retry(first, at + 90 * minute, true);
  expect(f.journal.claim(at + 91 * minute)).toBeUndefined();
  const secondAttempt = f.journal.claim(at + 96 * minute)!;
  expect(secondAttempt).toMatchObject({ id: first.id, attempt: 1 });
  expect(f.journal.markDispatch(secondAttempt, at + 96 * minute)).toBe(true);
  f.journal.discard(secondAttempt, at + 96 * minute);
  expect(f.journal.claim(at + 97 * minute)).toBeUndefined();
  expect(f.journal.claim(at + 142 * minute)?.id).not.toBe(first.id);
});

it('starts the spacing at the first native send, including racing leases, without moving it on replay or VCP receipt checks', async () => {
  const f = await fixture(), now = at + 300 * minute;
  await f.add(at); await f.add(at + 91 * minute);
  const first = f.journal.claim(now)!, second = f.journal.claim(now)!;
  expect(first.id).not.toBe(second.id);
  expect(f.journal.markDispatch(first, now + minute)).toBe(true);
  expect(f.journal.markDispatch(second, now + minute)).toBe(false);
  f.journal.defer(second, now + minute);
  f.journal.retry(first, now + minute);
  f.restart();
  const replay = f.journal.claim(now + 7 * minute)!;
  expect(replay).toMatchObject({ id:first.id, attempt:first.attempt });
  expect(f.journal.markDispatch(first, now + 7 * minute)).toBe(false);
  expect(f.journal.markDispatch(replay, now + 7 * minute)).toBe(true);
  f.journal.stage(replay, '已写好', now + 7 * minute);
  f.journal.defer(replay, now + 7 * minute, 5 * minute);
  const receipt = f.journal.claim(now + 12 * minute)!;
  expect(receipt.id).toBe(first.id);
  expect(f.journal.markDispatch(receipt, now + 12 * minute)).toBe(false);
  f.journal.complete(receipt, now + 12 * minute);
  expect(f.journal.claim(now + 45 * minute)).toBeUndefined();
  const ready = f.journal.claim(now + 46 * minute)!;
  expect(ready.id).toBe(second.id);
  expect(f.journal.markDispatch(ready, now + 50 * minute)).toBe(false);
});

it('conservatively migrates old lease-only pacing once, and skips staged receipt checks after the upgrade', async () => {
  const f = await fixture(), now = at + 300 * minute;
  await f.add(at); await f.add(at + 91 * minute);
  const first = f.journal.claim(now)!;
  f.journal.stage(first, '旧版本草稿', now + minute);
  f.journal.defer(first, now + 15 * minute);
  f.bot.taskTransaction(sql => {
    sql.prepare('DROP INDEX bot_presence_model_dispatch').run();
    sql.prepare('ALTER TABLE bot_presence_batches DROP COLUMN dispatched_at').run();
    sql.prepare('ALTER TABLE bot_presence_batches DROP COLUMN dispatch_attempt').run();
    sql.prepare("UPDATE bot_presence_batches SET attempted_at=? WHERE id=?").run(now + 15 * minute, first.id);
  });
  f.restart();
  const receipt = f.journal.claim(now + 16 * minute)!;
  f.journal.complete(receipt, now + 16 * minute);
  f.restart();
  expect(f.journal.claim(now + 45 * minute)).toBeUndefined();
  expect(f.journal.claim(now + 46 * minute)?.id).not.toBe(first.id);
});

it('starts a fresh native session for each current legacy prepared batch or day while preserving its due time, sources and staged drafts', async () => {
  const f=await fixture();
  for (const companionId of ['prepared-batch','prepared-day','staged','previous-attempt','never-prepared'])
    await f.add(at,{...scope,companionId});
  f.bot.taskTransaction(sql=>{
    sql.prepare('DROP INDEX bot_presence_model_dispatch').run();
    sql.prepare('ALTER TABLE bot_presence_batches DROP COLUMN dispatched_at').run();
    sql.prepare('ALTER TABLE bot_presence_batches DROP COLUMN dispatch_attempt').run();
    sql.prepare(`CREATE TABLE bot_presence_memory_turns(event_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id)
      ON DELETE CASCADE,revision TEXT NOT NULL)`).run();
    const batches=sql.prepare(`SELECT b.id,d.companion_id AS name FROM bot_presence_batches b JOIN bot_presence_days d ON b.day_id=d.id`).all() as {id:string;name:string}[];
    for (const {id,name} of batches) {
      const isDay=name==='prepared-day';
      sql.prepare(`UPDATE bot_presence_batches SET kind=?,state=?,token=?,attempted_at=?,native_attempt=3,draft=? WHERE id=?`)
        .run(isDay?'day':'batch',isDay?'pending':'running',isDay?null:'legacy-token',at,name==='staged'?'已有正文':null,id);
      if (name!=='never-prepared') sql.prepare("INSERT INTO bot_presence_memory_turns VALUES(?,?,'0')")
        .run('presence-diary-'+id+'-'+(name==='previous-attempt'?2:3),id);
    }
  });
  const read=()=>f.bot.taskTransaction(sql=>sql.prepare(`SELECT b.id,d.companion_id AS name,b.state,b.token,b.kind,b.next_due,b.native_attempt,b.draft,
    (SELECT COUNT(*) FROM bot_presence_evidence e WHERE e.batch_id=b.id) AS originals FROM bot_presence_batches b
    JOIN bot_presence_days d ON b.day_id=d.id ORDER BY name`).all()) as {name:string;state:string;token:string|null;native_attempt:number}[];
  const expected=read().map(row=>row.name.startsWith('prepared-')?{...row,state:'pending',token:null,native_attempt:4}:row);
  f.restart(); expect(read()).toEqual(expected);
  f.restart(); expect(read()).toEqual(expected);
});

it('retains every offline scene and motion record until the draft is staged, then indexes without original files', async () => {
  const f = await fixture();
  for (let i = 0; i < 44; i += 2) await f.add(at + i * minute);
  const motionAt = at + 9 * minute;
  await f.journal.add(scope, 'screen', Buffer.from('motion sheet'), motionAt - 3000, motionAt, 'motion');
  const mediaCount = () => f.bot.taskTransaction(sql => sql.prepare("SELECT count(*) AS n FROM bot_presence_evidence WHERE state<>'expired'").get()) as { n: number };
  expect(mediaCount().n).toBeGreaterThan(6);
  await f.journal.clean(at + 60 * minute);
  expect(mediaCount().n).toBe(23);
  const first = f.journal.claim(at + 60 * minute)!;
  expect(f.journal.evidencePage(first, { role: 'motion' }).items.map(f => f.to)).toContain(motionAt);
  f.journal.stage(first, '摘录', at + 61 * minute);
  expect(f.journal.progress(scope, at + 61 * minute)).toEqual({ pending: 0, organized: 1, learnedAt: undefined });
  await f.journal.clean(at + 122 * minute);
  expect(mediaCount().n).toBe(0);
  const resumed = f.journal.claim(at + 122 * minute)!;
  expect(resumed).toMatchObject({ id: first.id, draft: '摘录' });
  expect(f.journal.evidencePage(resumed).items).toHaveLength(0);
  f.journal.complete(resumed, at + 122 * minute);
  expect(f.journal.progress(scope, at + 122 * minute).learnedAt).toBe(at + 122 * minute);
});

it('resumes a week of partial days without mixing original media or merging daily diary scopes', async () => {
  const f = await fixture();
  const dayMs = 24 * 60 * minute;
  for (let d = 0; d < 7; d++) {
    await f.add(at + d * dayMs);
    await f.add(at + d * dayMs + 6 * 60 * minute);
    f.restart();
  }
  const days = new Set<string>();
  const rollups = new Set<string>();
  for (let step = 0; step < 35; step++) {
    const now = at + 8 * dayMs + step * 46 * minute;
    const claim = f.journal.claim(now);
    if (!claim) continue;
    expect(claim.scope).toEqual(scope);
    if (claim.kind === 'batch') {
      days.add(claim.day);
      expect(f.journal.timeline(claim).mediaCount).toBe(1);
      expect(await readFile(f.firstFile(claim), 'utf8')).toBe('picture-' + claim.from);
    } else {
      expect(f.journal.timeline(claim).mediaCount).toBe(0);
      expect(claim.summaries).toEqual([claim.day, claim.day]);
      rollups.add(claim.day);
    }
    f.journal.stage(claim, claim.day, now);
    f.journal.complete(claim, now);
    await f.journal.clean(now);
  }
  expect(rollups.size).toBe(7);
  expect(rollups).toEqual(days);
  expect(f.journal.history(scope).map(d => d.organized)).toEqual([2, 2, 2, 2, 2, 2, 2]);
});

it('lets a licensed diary browse dense visual changes and real private messages by id, excludes synthetic and withdrawn material, and fences stale reads', async () => {
  const f = await fixture();
  f.bot.createCompanion({ id: 'diarist', name: '纸鸢', persona: '收集手工纸。' });
  const room = f.bot.openDirect('diarist');
  const privateScope = { companionId: 'diarist', conversationId: room.id, securityDomainId: room.securityDomainId };
  const publish = (content: string, source: 'user' | 'presence', when: number) => {
    const time = vi.spyOn(Date, 'now').mockReturnValue(when);
    try { return f.bot.enqueue({ conversationId: room.id, content, senderId: source, source, sourceMessageId: content,
      sourceInstanceId: 'fixture-source', kind: source === 'user' ? 'message' : 'attention' }).message.id; }
    finally { time.mockRestore(); }
  };
  const unsubscribe = f.journal.observeMessages(privateScope);
  const user = publish('回来的时候可以叫我一声。', 'user', at + minute);
  const forgotten = publish('已撤回的内容', 'user', at + minute);
  const synthetic = publish('internal screen capture', 'presence', at + minute);
  unsubscribe();
  publish('区间之后', 'user', tomorrow);
  f.bot.taskTransaction(sql => sql.prepare('INSERT INTO bot_withdrawn_sources(domain_key,source_id) VALUES(?,?)')
    .run(createHash('sha256').update(JSON.stringify(['diarist', room.securityDomainId])).digest('hex'), forgotten));
  const jpeg = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#235' } }).jpeg().toBuffer();
  for (let i = 0; i < 30; i++) await f.journal.add(privateScope, 'screen', jpeg, at + i * 15_000, at + i * 15_000);
  const claim = f.journal.claim(tomorrow)!;
  const late = publish('在派发后迟到的原话。', 'user', at + minute);
  const tx = f.bot.taskTransaction.bind(f.bot);
  const plans: string[] = [];
  const explaining = vi.spyOn(f.bot, 'taskTransaction').mockImplementation(op => tx(sql => op({ prepare(query) {
    const statement = sql.prepare(query);
    if (!query.includes('private_messages AS')) return statement;
    return { get: (...args) => statement.get(...args), run: (...args) => statement.run(...args), all: (...args) => {
      const plan = sql.prepare('EXPLAIN QUERY PLAN ' + query).all(...args) as { detail: string }[];
      plans.push(...plan.map(line => line.detail));
      return statement.all(...args);
    } };
  } })));
  expect(f.journal.timeline(claim)).toMatchObject({ mediaCount: 30, messageCount: 1 });
  explaining.mockRestore();
  expect(plans.join('\n')).toMatch(/SEARCH p USING .*\(batch_id=\?\)/u);
  expect(plans.join('\n')).toContain('bot_reply_parts_publication');
  expect(plans.join('\n')).not.toMatch(/SCAN (?:p|m|part)(?:$|\s)/mu);
  const signal = new AbortController().signal;
  const preview = await previewPresenceEvidence(f.journal, claim, signal);
  expect(preview.images).toHaveLength(1);
  expect(preview.frames).toHaveLength(2);
  const page = f.journal.evidencePage(claim, { role: 'screen', offset: 21, limit: 1 }).items[0]!;
  expect(preview.frames.map(f => f.id)).not.toContain(page.id);
  const read = await openPresenceEvidenceTool(f.journal, claim, 'presence_records', { operation: 'read', ids: [user, page.id, forgotten, synthetic, late] }, signal);
  expect(read).toMatchObject({ sourceMessageIds: [user], messages: [{ id: user, content: '回来的时候可以叫我一声。' }],
    observationImages: [{ data: expect.any(String) }], frames: [{ id: page.id }] });
  expect(JSON.stringify(read)).not.toContain(f.media);
  expect(await openPresenceEvidenceTool(f.journal, claim, 'presence_records', { operation: 'read', ids: [user, page.id] }, signal, false))
    .toMatchObject({ sourceMessageIds: [user], observationImages: [], frames: [] });
  for (const {id} of preview.frames) await rm(f.journal.resolveEvidence(claim, id)!.path!);
  const fallback = await previewPresenceEvidence(f.journal, claim, signal);
  expect(fallback.images).toHaveLength(1);
  expect(preview.frames.map(frame => frame.id)).not.toContain(fallback.frames[0]!.id);
  f.journal.retry(claim);
  expect(() => f.journal.resolveEvidence(claim, user)).toThrow('已关闭');
});

it('recovers a renamed complete file, removes a torn temporary file, and keeps other companions isolated during deletion', async () => {
  const f = await fixture();
  const bob = { ...scope, companionId: 'bob' };
  await f.add(at);
  await f.add(at + 4 * minute);
  await f.add(at, bob);
  const owned = f.bot.taskTransaction(sql => sql.prepare(`SELECT e.id FROM bot_presence_evidence e JOIN bot_presence_batches b ON b.id=e.batch_id
    JOIN bot_presence_days d ON d.id=b.day_id WHERE d.companion_id=? ORDER BY e.started`).all('alice')) as {id:string}[];
  const folder = path.join(f.media, createHash('sha256').update('alice').digest('hex'));
  const torn = path.join(folder, owned[1]!.id + '.jpg');
  await rm(torn);
  await mkdir(folder, { recursive: true });
  await writeFile(torn + '.part', 'incomplete');
  f.bot.taskTransaction(sql => {
    for (const row of owned) sql.prepare("UPDATE bot_presence_evidence SET state='writing' WHERE id=?").run(row.id);
  });
  f.restart();
  await f.journal.clean(at + 90 * minute);
  await expect(readFile(torn + '.part')).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(path.join(folder, owned[0]!.id + '.jpg'), 'utf8')).toBe('picture-' + at);
  await f.journal.clearCompanion('alice');
  expect(f.journal.history(scope)).toEqual([]);
  const saved = f.journal.claim(tomorrow)!;
  expect(saved.scope.companionId).toBe('bob');
  expect(await readFile(f.firstFile(saved), 'utf8')).toBe('picture-' + at);
});

it('recovers the last spoken turn without a later screenshot and never subscribes across a meeting gap or a restart', async () => {
  const f = await fixture();
  f.bot.createCompanion({ id: 'speaker', name: '小叶', persona: '我会听你说。' });
  const room = f.bot.openDirect('speaker');
  const owner = { companionId: 'speaker', conversationId: room.id, securityDomainId: room.securityDomainId };
  const say = (time: number, content: string) => {
    const clock = vi.spyOn(Date,'now').mockReturnValue(time);
    try { return f.bot.enqueue({ conversationId: room.id, senderId: 'user', content, sourceMessageId: content }).message.id; }
    finally { clock.mockRestore(); }
  };
  say(at - minute, '开启之前');
  const close = f.journal.observeMessages(owner);
  await f.journal.add(owner, 'screen', Buffer.from('last screen'), at, at);
  const farewell = say(at + minute, '这就是最后一句。');
  close();
  say(at + 2 * minute, '私下说话');
  const second = f.journal.observeMessages(owner);
  const spoken = say(at + 3 * minute, '新的会面里。');
  second();
  // A later meeting has only text and starts a new window after the first matures.
  const third = f.journal.observeMessages(owner);
  const noFrame = say(at + 3 * 60 * minute, '我今天只想聊聊。');
  third();
  f.restart();
  say(at + 4 * 60 * minute, '应用重启，没有重新陪伴。');
  const batch = f.journal.claim(tomorrow)!;
  expect(batch.to).toBe(at + 3 * minute);
  expect(f.journal.evidencePage(batch, {role:'message'}).items.map(i=>i.id)).toEqual([farewell, spoken]);
  f.journal.stage(batch, '时段手记', tomorrow);
  f.journal.complete(batch, tomorrow);
  const chat = f.journal.claim(tomorrow + 46 * minute)!;
  expect(f.journal.timeline(chat)).toMatchObject({mediaCount:0,messageCount:1});
  expect(f.journal.evidencePage(chat).items[0]!.id).toBe(noFrame);
});

it('journals a clip before ASR, resumes its lease, publishes one transcript and releases raw video independently of diary indexing', async () => {
  const f = await fixture();
  const clipBytes = Buffer.alloc(100, 3);
  await Promise.all([f.journal.enqueueClip(scope, clipBytes, at, at + 4000), f.journal.enqueueClip(scope, clipBytes, at, at + 4000)]);
  const first = f.journal.claimClip(at)!;
  expect(first).toMatchObject({ scope, day:'2026-12-07', attempt:1 });
  expect(await readFile(first.path)).toEqual(clipBytes);
  expect(f.journal.transcripts(scope, first.day).items).toMatchObject([{ status:'pending', recordingId:first.id }]);
  expect(f.journal.claim(tomorrow)).toBeUndefined();
  f.restart();
  expect(f.journal.claimClip(at + 2*minute)).toBeUndefined();
  const resumed = f.journal.claimClip(at + 4*minute)!;
  expect(resumed).toMatchObject({id:first.id, attempt:2});
  expect(f.journal.retryClip(first)).toBe(false);
  await expect(f.journal.finishClip(first,{status:'silent'})).rejects.toThrow('已失效');
  expect(f.journal.retryClip(resumed,at+4*minute)).toBe(true);
  expect(f.journal.claimClip(at+5*minute)).toBeUndefined();
  const retry = f.journal.claimClip(at+7*minute)!;
  await f.journal.finishClip(retry,{status:'ready',segments:[
    {startSeconds:-0.1,endSeconds:2,text:'第一句'},
    {startSeconds:3,endSeconds:4.6,text:'第二句'},
  ]},Buffer.from('motion sheet'));
  expect(await readFile(first.path)).toEqual(clipBytes);
  await f.journal.enqueueClip(scope,clipBytes,at,at+4000);
  expect(f.journal.claimClip(tomorrow)).toBeUndefined();
  f.restart();
  expect(await readFile(first.path)).toEqual(clipBytes);
  const batch = f.journal.claim(tomorrow)!;
  expect(f.journal.timeline(batch)).toMatchObject({speechCount:2,audioCount:2,mediaCount:1});
  const references = f.journal.evidencePage(batch,{role:'audio',speechOnly:true}).items;
  expect(references).toHaveLength(2);
  expect(f.journal.resolveEvidence(batch,references[1]!.id)).toMatchObject({path:undefined,content:'第二句',recordingId:retry.id,
    recordedAt:at,from:at+3000,to:at+4000,startSeconds:3,endSeconds:4});
  expect(f.journal.resolveEvidence(batch,f.journal.evidencePage(batch,{role:'motion'}).items[0]!.id)?.from).toBe(at);
  const page = f.journal.transcripts(scope,first.day,0,1);
  expect(page).toMatchObject({items:[{text:'第一句',status:'ready',startSeconds:0,endSeconds:2}],nextOffset:1});
  expect(f.journal.transcripts({...scope,conversationId:'elsewhere'},first.day).items).toEqual([]);
  expect(f.journal.transcripts(scope,first.day,1,1).items[0]).not.toHaveProperty('path');
  const forget = (id:string) => f.bot.taskTransaction(sql => sql.prepare('INSERT INTO bot_withdrawn_sources VALUES(?,?)')
    .run(createHash('sha256').update(JSON.stringify([scope.companionId,scope.securityDomainId])).digest('hex'),id));
  forget(references[0]!.id);
  await f.journal.clean();
  await expect(readFile(first.path)).rejects.toMatchObject({code:'ENOENT'});
  expect(f.journal.transcripts(scope,first.day).items.map(s=>s.text)).toEqual(['第二句']);
  expect(f.journal.evidencePage(batch,{speechOnly:true}).items).toHaveLength(1);
  f.journal.stage(batch,'时段已整理',tomorrow);
  f.restart();
  await f.journal.clean(tomorrow+6*24*60*minute);
  expect(f.journal.transcripts(scope,first.day).items.map(s=>s.text)).toEqual(['第二句']);
  await f.journal.clean(tomorrow+7*24*60*minute);
  expect(f.journal.transcripts(scope,first.day).items).toMatchObject([{status:'expired',text:null}]);
  forget(first.id);
  expect(f.journal.transcripts(scope,first.day).items).toEqual([]);
});

it('assigns utterances to local calendar days within a single recorded clip without decoding it twice', async () => {
  const f = await fixture();
  const midnight = new Date(2026,11,8).getTime(), origin = midnight - 2000;
  await f.journal.enqueueClip(scope,Buffer.alloc(48),origin,midnight+2000);
  expect(f.journal.history(scope).map(d=>d.day)).toEqual(['2026-12-08','2026-12-07']);
  expect(f.journal.claim(tomorrow+100*minute)).toBeUndefined();
  await f.journal.finishClip(f.journal.claimClip()!,{status:'ready',segments:[
    {startSeconds:0.5,endSeconds:2.25,text:'昨天开始的句子'},
    {startSeconds:2.75,endSeconds:3.5,text:'今天才说的句子'},
  ]},Buffer.from('mixed dates'));
  const yesterday = f.journal.transcripts(scope,'2026-12-07').items;
  const today = f.journal.transcripts(scope,'2026-12-08').items;
  expect(yesterday).toMatchObject([{from:origin+500,to:midnight-1,endSeconds:2.25,text:'昨天开始的句子'}]);
  expect(today).toMatchObject([{from:midnight+750,to:midnight+1500,recordedAt:origin,text:'今天才说的句子'}]);
  expect(yesterday[0]!.recordingId).toBe(today[0]!.recordingId);
  const batch = f.journal.claim(tomorrow)!;
  expect(f.journal.timeline(batch)).toMatchObject({mediaCount:0,audioCount:1,speechCount:1});
  expect(batch.to).toBeLessThan(midnight);
  expect(f.journal.resolveEvidence(batch,today[0]!.id)).toBeUndefined();
});

it('resumes bounded replay cleanup after a long shutdown without reprocessing completed clips',async()=>{
  const f=await fixture(), clock=vi.spyOn(Date,'now').mockReturnValue(at);
  try {
    for(let i=0;i<66;i++){
      const start=at+i*4000;
      await f.journal.enqueueClip(scope,Buffer.alloc(40,7),start,start+4000);
      await f.journal.finishClip(f.journal.claimClip()!,{status:'silent'});
    }
    const retained=()=>f.bot.taskTransaction(sql=>sql.prepare('SELECT count(*) AS n FROM bot_presence_clips WHERE raw_present=1').get());
    f.restart();
    await f.journal.clean(at+60*minute-1);
    expect(retained()).toEqual({n:66});
    clock.mockReturnValue(tomorrow);
    expect(await f.journal.clean()).toBe(true);
    expect(retained()).toEqual({n:2});
    expect(f.journal.claimClip()).toBeUndefined();
    expect(await f.journal.clean()).toBe(false);
    expect(retained()).toEqual({n:0});
  } finally { clock.mockRestore(); }
});

it('does not restore playback rights to terminal media left by an older journal', async()=>{
  const f=await fixture(), bytes=Buffer.alloc(44,2);
  await f.journal.enqueueClip(scope,bytes,at,at+4000);
  const clip=f.journal.claimClip()!;
  await f.journal.finishClip(clip,{status:'silent'});
  f.bot.taskTransaction(sql=>{
    sql.prepare('DROP TRIGGER bot_presence_withdraw_replay').run();
    sql.prepare('DROP INDEX bot_presence_replay_expiry').run();
    sql.prepare('ALTER TABLE bot_presence_clips DROP COLUMN raw_until').run();
    sql.prepare('ALTER TABLE bot_presence_clips DROP COLUMN replay_domain').run();
  });
  f.restart();
  expect(f.bot.taskTransaction(sql=>sql.prepare('SELECT raw_until,state FROM bot_presence_clips WHERE id=?').get(clip.id)))
    .toEqual({raw_until:null,state:'silent'});
  expect(f.journal.claimClip()).toBeUndefined();
  await f.journal.clean();
  await expect(readFile(clip.path)).rejects.toMatchObject({code:'ENOENT'});
});

it('recovers full temporary WebMs, reports torn files explicitly, and preserves the result of each completed recording', async () => {
  const f = await fixture();
  for (const i of [0,1,2,3]) await f.journal.enqueueClip(scope,Buffer.alloc(70,i),at+i*minute,at+i*minute+3000);
  const clips = f.bot.taskTransaction(sql=>sql.prepare('SELECT id,started FROM bot_presence_clips ORDER BY started').all()) as {id:string;started:number}[];
  const folder = path.join(f.media,createHash('sha256').update(scope.companionId).digest('hex'));
  for (const [idx,clip] of clips.slice(0,2).entries()) {
    const filename = path.join(folder,clip.id+'.webm');
    await rm(filename);
    await writeFile(filename+'.part',Buffer.alloc(idx === 0 ? 70 : 17));
    f.bot.taskTransaction(sql=>sql.prepare("UPDATE bot_presence_clips SET state='writing',next_due=0 WHERE id=?").run(clip.id));
  }
  f.restart();
  await f.journal.clean(at+5*minute);
  await expect(readFile(path.join(folder,clips[1]!.id+'.webm.part'))).rejects.toMatchObject({code:'ENOENT'});
  for (const status of ['silent','no-audio','unavailable'] as const) {
    const claim = f.journal.claimClip(tomorrow)!;
    await f.journal.finishClip(claim,{status});
  }
  expect(f.journal.transcripts(scope,'2026-12-07').items.map(r=>r.status)).toEqual(['silent','failed','no-audio','unavailable']);
  const batch = f.journal.claim(tomorrow)!;
  expect(f.journal.timeline(batch)).toMatchObject({audioCount:4,speechCount:0});
  expect(f.journal.evidencePage(batch,{speechOnly:true}).items).toEqual([]);
  f.journal.discard(batch,tomorrow);
  expect(f.journal.transcripts(scope,'2026-12-07').items.map(r=>r.status)).toEqual(['silent','failed','no-audio','unavailable']);
});

it('recovers old unfenced video evidence in its original batch without invalidating staged diaries', async () => {
  const f = await fixture();
  await f.add(at);
  await f.add(at,{...scope,companionId:'indexed'});
  f.bot.taskTransaction(sql=>{
    sql.prepare('DROP VIEW bot_presence_audio_records').run();
    for (const table of ['bot_presence_transcripts','bot_presence_clip_ranges','bot_presence_clips']) sql.prepare('DROP TABLE '+table).run();
    sql.prepare("UPDATE bot_presence_evidence SET kind='video',ended=started+3000").run();
    sql.prepare("UPDATE bot_presence_batches SET state='running',attempted_at=?,token='original',ended=started+3000").run(at);
    sql.prepare("UPDATE bot_presence_batches SET draft='已暂存' WHERE day_id=(SELECT id FROM bot_presence_days WHERE companion_id='indexed')").run();
  });
  const legacy = f.bot.taskTransaction(sql=>sql.prepare(`SELECT e.id,e.batch_id,d.companion_id FROM bot_presence_evidence e JOIN bot_presence_batches b
    ON b.id=e.batch_id JOIN bot_presence_days d ON b.day_id=d.id WHERE d.companion_id=?`).get(scope.companionId)) as {id:string;batch_id:string};
  const folder = path.join(f.media,createHash('sha256').update(scope.companionId).digest('hex'));
  const file = path.join(folder,legacy.id+'.webm');
  await writeFile(file,'picture-'+at);
  await rm(path.join(folder,legacy.id+'.jpg'));
  f.restart();
  f.restart();
  const clip = f.journal.claimClip(at)!;
  expect(clip).toMatchObject({id:legacy.id,path:file,from:at,to:at+3000});
  expect(f.journal.claimClip(at)).toBeUndefined();
  await f.journal.finishClip(clip,{status:'no-audio'});
  const rows = f.bot.taskTransaction(sql=>sql.prepare(`SELECT d.companion_id AS owner,b.id,b.native_attempt,b.draft
    FROM bot_presence_batches b JOIN bot_presence_days d ON d.id=b.day_id ORDER BY owner`).all());
  expect(rows).toMatchObject([{owner:'alice',id:legacy.batch_id,native_attempt:1,draft:null},{owner:'indexed',native_attempt:0,draft:'已暂存'}]);
});

it('keeps a pending ASR job in its own batch while a later independent window proceeds', async () => {
  const f = await fixture();
  await f.journal.enqueueClip(scope,Buffer.alloc(48),at,at+16_000);
  await f.add(at + 3*60*minute);
  const busy = f.journal.claimClip(tomorrow)!;
  f.journal.retryClip(busy,tomorrow);
  const independent = f.journal.claim(tomorrow)!;
  expect(independent.from).toBe(at+3*60*minute);
  f.journal.stage(independent,'下一时段',tomorrow);
  f.journal.complete(independent,tomorrow);
  expect(f.journal.claim(tomorrow+2*60*minute)).toBeUndefined();
  expect(f.journal.history(scope)[0]).toMatchObject({pending:1,organized:1,dayOrganized:false});
  await f.journal.finishClip(f.journal.claimClip(tomorrow+2*60*minute)!,{status:'silent'});
  expect(f.journal.claim(tomorrow+2*60*minute)).toMatchObject({from:at,to:at+16_000,kind:'batch'});
});

it('holds the original unclaimed batch when speech crosses its scheduled diary boundary', async () => {
  const f = await fixture();
  await f.add(at);
  const boundary = at+90*minute;
  await f.journal.enqueueClip(scope,Buffer.alloc(64),boundary-7000,boundary+9000);
  expect(f.journal.history(scope)[0]!.pending).toBe(1);
  expect(f.journal.claim(boundary+10_000)).toBeUndefined();
  const clip = f.journal.claimClip(boundary+10_000)!;
  await f.journal.finishClip(clip,{status:'silent'});
  const batch = f.journal.claim(boundary+11_000)!;
  expect(batch).toMatchObject({from:at,to:boundary+9000});
  expect(f.journal.timeline(batch)).toMatchObject({mediaCount:1,audioCount:1});
});
