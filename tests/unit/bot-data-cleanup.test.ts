import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { retryBusyFile } from '../../src/main/companion-bot/development-cleanup';
import { BotDataCleanupService } from '../../src/main/companion-bot/data-cleanup';
import { openNativeMemoryGeneration } from '../../src/main/companion-bot/memory-generation';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PresencePreprocessing } from '../../src/main/companion-bot/presence-preprocessing';
import { LivePresenceTranscripts } from '../../src/main/companion-bot/live-presence-transcripts';
import { PresenceDiaryMemory, presenceRequestId } from '../../src/main/companion-bot/presence-learning-memory';
import { BotMaintenanceStore, maintenanceOwner } from '../../src/main/companion-bot/memory-maintenance-store';
import BetterSqlite3 from 'better-sqlite3';
const Database = BetterSqlite3 as { new(file: string): {
  exec(sql: string): void; close(): void;
  prepare(sql: string): { get(...args: unknown[]): unknown };
} };

const owned: Array<() => Promise<void>> = [];
it('erases only the selected companion’s queued live audio, including its raw file, before a full erase', async () => {
  const f = await fixture(), db = path.join(f.root,'bot.sqlite'), media = path.join(f.root,'presence-live-media');
  const store = new BotStore(db), queue = new LivePresenceTranscripts(store,media);
  const from = Date.now() - 5000, to = Date.now();
  const entries = await Promise.all([['alice',f.a.id],['bob',f.b.id]].map(async ([owner,room]) => {
    const id = await queue.accept(owner!,room!,Buffer.from('private-' + owner),from,to);
    return path.join(media,createHash('sha256').update(owner!).digest('hex'),id + '.webm');
  }));
  await queue.close(); store.close();
  await f.cleaner.begin('alice','erase-live-audio');
  await f.cleaner.whenAvailable();
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  expect(entries.map(file => existsSync(file))).toEqual([false,true]);
  const after = new BotStore(db);
  try { expect(after.taskTransaction(sql => sql.prepare('SELECT companion_id FROM bot_presence_live_transcripts').all())).toEqual([{companion_id:'bob'}]); }
  finally { after.close(); }
  await f.cleaner.begin('*','erase-all-live-audio',true);
  await until(async () => (await f.cleaner.status('*'))?.status === 'completed');
  expect(existsSync(media)).toBe(false);
  const empty = new BotStore(db);
  try { expect(empty.taskTransaction(sql => sql.prepare('SELECT id FROM bot_presence_live_transcripts').all())).toEqual([]); }
  finally { empty.close(); }
});
afterEach(async () => { for (const cleanup of owned.splice(0).reverse()) await cleanup(); });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function until(check: () => Promise<boolean>, timeout = 30000) {
  const end = Date.now() + timeout;
  while (!await check()) { if (Date.now() > end) throw Error('Cleanup timed out'); await new Promise(resolve => setTimeout(resolve, 15)); }
}
async function fixture(eraseNativeProfile?: (id: string) => Promise<void>) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wlb-native-clear-')), root = path.join(temporary,'companion-bot-v2');
  const store = new BotStore(path.join(root,'bot.sqlite'));
  for (const id of ['alice','bob']) store.createCompanion({id,name:id,persona:`PRIVATE_PERSONA_${id}`});
  const a = store.openDirect('alice'), b = store.openDirect('bob'), group = store.createGroup({title:'shared',memberIds:['alice','bob']});
  for (const room of [a,b,group]) store.enqueue({conversationId:room.id,senderId:'user',content:'OLD_HISTORY_' + room.id,sourceMessageId:room.id});
  const maintenance=new BotMaintenanceStore(store);
  for (const room of [a,b,group]) for (const companionId of room.memberIds.filter(id=>id!=='user')) {
    const scope={companionId,conversationId:room.id,securityDomainId:room.securityDomainId}, home=path.join(root,'vcp-memory-v5',digest([companionId,room.securityDomainId]));
    await mkdir(home,{recursive:true}); await writeFile(path.join(home,'worldlinebox-scope.json'),JSON.stringify(scope)); await writeFile(path.join(home,'diary.txt'),'OLD_DIARY');
    store.enqueueMemoryJob({key:'old-'+room.id+companionId,kind:'projection',payload:{scope}});
    maintenance.updateSettings(scope,{enabled:false});maintenance.activity(scope,'old-'+room.id);
  }
  await mkdir(path.join(root,'workspaces','alice'),{recursive:true}); await writeFile(path.join(root,'workspaces','alice','KEEP-DSH.txt'),'KEEP_DSH_WORKSPACE');
  let cleaner: BotDataCleanupService;
  const create = () => cleaner = new BotDataCleanupService({root,eraseNativeProfile,quiesce:async()=>undefined,resume:()=>undefined,changed:()=>undefined});
  store.close(); create(); await cleaner!.ready();
  owned.push(async()=>{await cleaner.close();await rm(temporary,{recursive:true,force:true});});
  return {root,a,b,group,get cleaner(){return cleaner;},create};
}
it('limits Windows sharing retries to transient failures', async () => {
  let attempts = 0;
  await expect(retryBusyFile(async () => {
    if (++attempts <= 2) throw Object.assign(Error(), {code:attempts === 1 ? 'EBUSY' : 'EPERM'});
    return 'released';
  })).resolves.toBe('released');
  expect(attempts).toBe(3);
  await expect(retryBusyFile(async () => {
    attempts++; throw Object.assign(Error('unexpected file'), {code:'EINVAL'});
  })).rejects.toThrow('unexpected file');
  expect(attempts).toBe(4);
});

it('includes isolated legacy backups in scoped and full erasure without assigning unknown records to a companion', async () => {
  const f = await fixture(), backup = path.join(f.root, 'legacy-memory-backup');
  const writeLegacy = async (relative: string, content: string) => {
    const file = path.join(f.root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    return path.join(backup, relative);
  };
  const scope = { companionId: 'alice', conversationId: 'retired-chat', securityDomainId: 'retired-domain' };
  const owner = path.join('memory', digest([scope.companionId, scope.securityDomainId]));
  await writeLegacy(path.join(owner, 'worldlinebox-scope.json'), JSON.stringify(scope));
  const alice = await writeLegacy(path.join(owner, 'diary.txt'), 'alice-old');
  const bob = await writeLegacy(path.join('memory', digest(['bob', f.b.securityDomainId]), 'diary.txt'), 'bob-old');
  const store = new BotStore(path.join(f.root, 'bot.sqlite'));
  const sourceEventId = 'legacy-source', jobId = 'retained-capture-job';
  try { store.enqueueMemoryJob({ id: jobId, kind: 'projection', payload: { scope, sourceEventId } }); }
  finally { store.close(); }
  const plan = await writeLegacy(path.join('memory-encoder', 'capture-plans', digest({ jobId, scope, sourceEventId }) + '.json'), '{"segmented":false}');
  const resultKey = digest({ jobId, fragment: 'capture-' + jobId, policy: 1 });
  const capture = await writeLegacy(path.join('memory-encoder', 'capture-results', resultKey + '.json'), 'private-alice');
  const unknown = await writeLegacy(path.join('memory-encoder', 'capture-results', digest('unknown') + '.json'), 'unassigned');
  const generation = openNativeMemoryGeneration(path.dirname(f.root));
  await f.cleaner.begin('alice', 'legacy-single');
  await generation.retirement;
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  for (const file of [alice, plan, capture]) expect(existsSync(file)).toBe(false);
  expect(await readFile(bob, 'utf8')).toBe('bob-old');
  expect(await readFile(unknown, 'utf8')).toBe('unassigned');
  await f.cleaner.begin('*', 'legacy-all', true);
  await until(async () => (await f.cleaner.status('*'))?.status === 'completed');
  for (const file of [bob, unknown]) expect(existsSync(file)).toBe(false);
});

it('persists the native retirement receipt across a blocked local deletion and refuses a directory junction', async () => {
  const retired: string[] = [];
  const f = await fixture(async id => { retired.push(id); });
  const external = path.join(path.dirname(f.root),'outside'), sentinel = path.join(external,'private.txt');
  const ownedHome = path.join(f.root,'presence-learning-media',createHash('sha256').update('alice').digest('hex'));
  await mkdir(external);
  await writeFile(sentinel, 'KEEP');
  await mkdir(path.dirname(ownedHome), {recursive:true});
  await symlink(external, ownedHome, 'junction');
  await f.cleaner.begin('alice','profile-with-linked-media',false,true);
  await until(async () => (await f.cleaner.status('alice'))?.status === 'retrying');
  expect((await f.cleaner.status('alice'))?.error).toContain('链接');
  expect(await readFile(sentinel, 'utf8')).toBe('KEEP');
  expect(existsSync(path.join(f.root, 'vcp-memory-v5', digest(['alice',f.a.securityDomainId]), 'diary.txt'))).toBe(true);
  await f.cleaner.close();
  await unlink(ownedHome);
  f.create();
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  expect(retired).toEqual(['alice']);
  expect(await readFile(sentinel, 'utf8')).toBe('KEEP');
  expect(existsSync(path.join(f.root, 'vcp-memory-v5', digest(['alice',f.a.securityDomainId])))).toBe(false);
});

it('does not acknowledge completion until an inaccessible plan and its sidecars are gone, without replaying a finished target', async () => {
  const retired: string[] = [];
  const f = await fixture(async id => { retired.push(id); });
  await f.cleaner.close();
  const id = randomUUID(), job = path.join(f.root, 'data-cleanup', id), plan = job + '.plan.sqlite';
  await writeFile(job + '.json', JSON.stringify({id, requestId:'plan-busy', companionId:'alice', deleteProfile:true,
    status:'running', phase:'attachments', removed:1, createdAt:new Date().toISOString(), finished:1, nativeFinished:1}));
  await mkdir(plan);
  f.create();
  await until(async () => (await f.cleaner.status('alice'))?.status === 'retrying');
  expect(f.cleaner.busy).toBe(true);
  await f.cleaner.close();
  await rm(plan, {recursive:true});
  const paths = ['', '-wal', '-journal', '-shm'].map(suffix => plan + suffix);
  await Promise.all(paths.map(file => writeFile(file, 'pending')));
  f.create();
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  expect(paths.some(file => existsSync(file))).toBe(false);
  expect(retired).toEqual([]);
  const after = new BotStore(path.join(f.root,'bot.sqlite'));
  try { expect(after.getCompanion('alice')).toBeDefined(); } finally { after.close(); }
});

it('keeps the cleanup fenced while a long SQLite reader pins a snapshot and resumes after release', async () => {
  const f = await fixture(), blocker = new Database(path.join(f.root, 'bot.sqlite'));
  const before = new BotStore(path.join(f.root, 'bot.sqlite'));
  const untouched = before.messagesPage(f.b.id).items;
  before.close();
  blocker.exec('BEGIN; SELECT COUNT(*) FROM bot_messages');
  try {
    await f.cleaner.begin('alice','reader-pinning-old-data');
    await until(async () => (await f.cleaner.status('alice'))?.status === 'retrying', 10000);
    expect((await f.cleaner.status('alice'))?.error).toContain('账本仍被占用');
    expect(f.cleaner.busy).toBe(true);
    await f.cleaner.close();
  } finally { blocker.exec('ROLLBACK'); blocker.close(); }
  f.create();
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  const after = new BotStore(path.join(f.root,'bot.sqlite'));
  try {
    expect(after.messagesPage(f.a.id).items).toEqual([]);
    expect(after.messagesPage(f.b.id).items).toEqual(untouched);
  } finally { after.close(); }
}, 30000);

it('deletes a custom profile, private conversations and knowledge while preserving the remaining group and built-ins', async () => {
  const retired: string[] = [];
  let release!: () => void;
  const deleting = new Promise<void>(resolve=>{ release=resolve; });
  const f = await fixture(async id => { retired.push(id); await deleting; });
  await expect(f.cleaner.begin('builtin-dafeiyu','remove-builtin',false,true)).rejects.toThrow('内置');
  const before=new BotStore(path.join(f.root,'bot.sqlite'));
  const peer=before.openPeer('alice','bob');
  before.contacts.change({type:'contacts.create',name:'读书会',companionId:'alice'});
  const turn=before.enqueue({conversationId:peer.id,senderId:'alice',source:'companion',content:'我们做长期搭档吧'}).events[0]!;
  before.relationships.tool(turn,{operation:'set',targetId:'alice',expected:0,quote:'长期搭档',kind:'teammate',stance:'collaborate'});
  expect(before.relationships.page('bob').current).toHaveLength(1);
  before.close();
  await f.cleaner.begin('alice','delete-alice',false,true);
  await until(async()=>retired.includes('alice'));
  let available=false;
  const waiting=f.cleaner.whenAvailable().then(()=>{available=true;});
  try {
    await new Promise(resolve=>setTimeout(resolve,10));
    expect(available).toBe(false);
  } finally { release(); }
  await waiting;
  expect(f.cleaner.busy).toBe(false);
  await until(async () => {
    const job=await f.cleaner.status('alice');
    if (job?.status==='retrying') throw Error(job.error);
    return job?.status==='completed';
  });
  expect(retired).toEqual(['alice']);
  const after = new BotStore(path.join(f.root,'bot.sqlite'));
  try {
    expect(after.getCompanion('alice')).toBeUndefined();
    expect(after.contacts.list().find(g=>g.name==='读书会')?.companionIds).toEqual([]);
    expect(after.relationships.page('bob')).toMatchObject({current:[],history:[]});
    expect(after.getConversation(peer.id)).toBeUndefined();
    expect(after.getConversation(f.a.id)).toBeUndefined();
    expect(after.getConversation(f.group.id)?.memberIds).toEqual(expect.arrayContaining(['bob','user']));
    expect(after.getConversation(f.group.id)?.memberIds).not.toContain('alice');
    expect(after.getCompanion('bob')).toBeDefined();
    expect(after.taskTransaction(sql=>sql.prepare('PRAGMA foreign_key_check').all())).toEqual([]);
    for(const [person,room] of [['alice',f.a],['alice',f.group],['bob',f.b],['bob',f.group]] as const)
      expect(existsSync(path.join(f.root,'vcp-memory-v5',digest([person,room.securityDomainId])))).toBe(person==='bob');
  } finally { after.close(); }
});
it('deduplicates concurrent batches and resumes remaining profile deletions after a transient failure and restart', async () => {
  const erased: string[] = [];
  let fail = true;
  const f = await fixture(async id => {
    if (id === 'bob' && fail) { fail = false; throw Error('workspace is closing'); }
    erased.push(id);
  });
  const begin = () => f.cleaner.begin('alice','batch-request',false,true,['alice','bob']);
  const [one, duplicate] = await Promise.all([begin(),begin()]);
  expect(duplicate.id).toBe(one.id);
  await until(async () => (await f.cleaner.status('bob'))?.status === 'retrying');
  await f.cleaner.close();
  f.create();
  await until(async () => (await f.cleaner.status('bob'))?.status === 'completed');
  expect(erased).toEqual(['alice','bob']);
  const after = new BotStore(path.join(f.root,'bot.sqlite'));
  try {
    expect(after.getCompanion('alice')).toBeUndefined();
    expect(after.getCompanion('bob')).toBeUndefined();
    expect(after.taskTransaction(sql => sql.prepare('PRAGMA foreign_key_check').all())).toEqual([]);
  } finally { after.close(); }
});

it('clears the selected companion’s private history, VCP stores and idle work, retaining shared history and other companions’ schedules',async()=>{
  const f=await fixture(), before=new BotStore(path.join(f.root,'bot.sqlite'));
  const event=before.taskTransaction(sql=>sql.prepare('SELECT id FROM bot_inbox WHERE conversation_id=? LIMIT 1').get(f.a.id)) as {id:string};
  const topics=new BotTopics(before),topic=topics.create(f.a.id,'old-topic','旧话题');topics.bind([before.getEvent(event.id)!],topic);
  expect(before.contactPeer(before.getEvent(event.id)!,'bob','cleanup-return-route','请协作').accepted).toBe(true);
  before.taskTransaction(sql=>{
    sql.prepare("UPDATE bot_maintenance_settings SET dream_planned=3,dream_blocked_version=5,dream_ready_at=1234567,idle_organize_version=4,settings_json=json_set(settings_json,'$.automaticDreamProposals',json('true'))").run();
    sql.prepare("INSERT INTO bot_topic_title_sync(topic_id,conversation_id,native_lane_id,companion_id,revision,title,status) VALUES(?,?,?,?,1,'待同步旧话题','pending')").run(topic.id,f.a.id,'old-lane','alice');
    sql.prepare('INSERT INTO bot_reply_parts(message_id,event_id,conversation_id,id,sequence,payload_json) VALUES(?,?,?,?,1,?)').run(before.getEvent(event.id)!.replyMessageId,event.id,f.a.id,'old-native-part',JSON.stringify({id:'old-native-part',kind:'text',sequence:1,text:'OLD_REPLY_PART'}));
  });
  before.taskTransaction(sql=>sql.prepare("INSERT INTO bot_guidance VALUES(?,?,?,?,'pending',NULL)").run('old-guidance',event.id,f.a.id,'OLD_GUIDANCE_DATA'));
  before.setMetadata('native-context:'+f.a.id+':session','{"tokens":123}');
  before.setMetadata('browser-context:' + event.id, 'OLD_BROWSER_CONTEXT');
  before.setMetadata('browser-context-ingress:' + f.a.id + ':old-request', 'OLD_BROWSER_INGRESS');
  before.setMetadata('native-interrupted:' + event.id, '1');
  before.setMetadata('vcp-dream-foreground:alice','111');
  before.setMetadata('vcp-dream-foreground:bob','222');
  for (const id of ['alice', 'bob']) {
    const lane = 'memory-review-' + digest(id);
    before.setMetadata('native-memory-owner:' + lane, id);
    before.bindNativeHost(lane, 'shared');
  }
  before.setMetadata('native-continue-command:opaque-request',event.id);before.setMetadata('native-continue-command:other-request','unrelated-event');before.close();
  const request=await f.cleaner.begin('alice','single');
  expect((await f.cleaner.begin('alice','single')).id).toBe(request.id);
  await until(async()=> (await f.cleaner.status('alice'))?.status==='completed');
  const store=new BotStore(path.join(f.root,'bot.sqlite'));
  try {
    expect(store.messagesPage(f.a.id).items).toEqual([]);
    expect(store.messagesPage(f.group.id).items.some(message => message.content === 'OLD_HISTORY_' + f.group.id)).toBe(true);
    expect(store.taskTransaction(sql=>sql.prepare('SELECT count(*) AS count FROM bot_peer_returns').get())).toMatchObject({count:0});
    expect(store.getMetadata('native-context:'+f.a.id+':session')).toBeUndefined();
    expect(store.getMetadata('browser-context:' + event.id)).toBeUndefined(); expect(store.getMetadata('browser-context-ingress:' + f.a.id + ':old-request')).toBeUndefined(); expect(store.getMetadata('native-interrupted:' + event.id)).toBeUndefined();
    for(const table of ['bot_native_topics','bot_topic_bindings','bot_topic_events','bot_guidance','bot_topic_title_sync','bot_reply_parts'])expect(store.taskTransaction(sql=>sql.prepare(`SELECT count(*) AS count FROM ${table} WHERE conversation_id=?`).get(f.a.id))).toMatchObject({count:0});
    expect(store.messagesPage(f.b.id).items.some(message=>message.content.startsWith('OLD_HISTORY_'))).toBe(true);
    expect(store.getCompanion('alice')?.persona).toBe('PRIVATE_PERSONA_alice');
    expect(store.getMetadata('native-continue-command:opaque-request')).toBeUndefined();expect(store.getMetadata('native-continue-command:other-request')).toBe('unrelated-event');
    const scope={companionId:'alice',conversationId:f.a.id,securityDomainId:f.a.securityDomainId};
    expect(new BotMaintenanceStore(store).settings(scope)).toMatchObject({enabled:false,automaticDreamProposals:true});
    const idleState=(companionId:string)=>store.taskTransaction(sql=>sql.prepare('SELECT dream_planned,dream_blocked_version,dream_ready_at,idle_organize_version FROM bot_maintenance_settings WHERE owner_key=?').get(maintenanceOwner({companionId,conversationId:f.group.id,securityDomainId:f.group.securityDomainId})));
    expect(idleState('alice')).toEqual({dream_planned:0,dream_blocked_version:0,dream_ready_at:0,idle_organize_version:0});
    expect(idleState('bob')).toEqual({dream_planned:3,dream_blocked_version:5,dream_ready_at:1234567,idle_organize_version:4});
    expect(store.getMetadata('vcp-dream-foreground:alice')).toBeUndefined();
    expect(store.getMetadata('vcp-dream-foreground:bob')).toBe('222');
    for (const prefix of ['native-host:', 'native-memory-owner:']) {
      expect(store.getMetadata(prefix + 'memory-review-' + digest('alice'))).toBeUndefined();
      expect(store.getMetadata(prefix + 'memory-review-' + digest('bob'))).toBeDefined();
    }
    expect(store.taskTransaction(sql=>sql.prepare('SELECT dirty,planned FROM bot_maintenance_settings WHERE owner_key=?').get(maintenanceOwner(scope)))).toEqual({dirty:0,planned:0});
  } finally {store.close();}
  await expect(readFile(path.join(f.root,'vcp-memory-v5',digest(['alice',f.a.securityDomainId]),'diary.txt'))).rejects.toMatchObject({code:'ENOENT'});
  expect(await readFile(path.join(f.root,'vcp-memory-v5',digest(['bob',f.b.securityDomainId]),'diary.txt'),'utf8')).toBe('OLD_DIARY');
  expect(await readFile(path.join(f.root,'vcp-memory-v5',digest(['bob',f.group.securityDomainId]),'diary.txt'),'utf8')).toBe('OLD_DIARY');
  await expect(readFile(path.join(f.root,'vcp-memory-v5',digest(['alice',f.group.securityDomainId]),'diary.txt'))).rejects.toMatchObject({code:'ENOENT'});
  expect(await readFile(path.join(f.root,'workspaces','alice','KEEP-DSH.txt'),'utf8')).toBe('KEEP_DSH_WORKSPACE');
});
const release = path.resolve('.tools/bot-memory-release/vcp-memory'), nodePath = process.env.WORLDLINEBOX_BOT_NODE || path.resolve('resources/portable-tools/win32-x64/node/node.exe');
it.skipIf(!existsSync(nodePath) || !existsSync(path.join(release,'lib/client.cjs')) || !existsSync('resources/embedding-models/runtime-cpu/llama-server.exe'))('clears one member of a group without erasing the other member’s published chat, indexed native diary or source controls',async()=>{
  const f=await fixture(), fromRelease=createRequire(path.join(release,'package.json'));
  const model=await fromRelease('./lib/local-embedding.cjs').startLocalEmbedding({bundleDirectory:path.resolve('resources/embedding-models'),backend:'cpu'});
  const scope = (id:string)=>({companionId:id,conversationId:f.group.id,securityDomainId:f.group.securityDomainId});
  const home = (id:string)=>path.join(f.root,'vcp-memory-v5',digest([id,f.group.securityDomainId]));
  const options = { root: path.join(f.root, 'vcp-memory-v5'), runtime: async () => ({ nodePath, packageRoot: release }),
    embedding: async () => ({ baseUrl: model.documentUrl, queryBaseUrl: model.queryUrl, model: model.model,
      dimension: model.dimension, modelSignature: model.modelSignature, apiKey: model.apiKey }) };
  let memory = new BotMemoryService(options);
  try {
    for (const id of ['alice','bob']) {
      const receipt = await memory.remember(scope(id), { sourceEventId: 'native-' + id, content: id + ' 把备用钥匙放在白色信封里。',
        tags: '钥匙,信封', waitForIndex: true, indexTimeoutMs: 30000 });
      expect(receipt).toMatchObject({ indexed: 1 });
    }
    await memory.close();
    const db=new BotStore(path.join(f.root,'bot.sqlite')), domain=digest(['bob',f.group.securityDomainId]);
    const bobSettings=new BotMaintenanceStore(db).settings(scope('bob'));
    db.setMetadata('withdrawal-revision:'+domain,'2'); db.close();
    await f.cleaner.begin('alice','group-native-clear'); await until(async()=> (await f.cleaner.status('alice'))?.status==='completed');
    expect(existsSync(home('alice'))).toBe(false);
    memory = new BotMemoryService(options);
    const remaining = await memory.readScoped(scope('bob'), 'memory_search', { query: '钥匙在哪里' });
    expect(remaining).toMatchObject({ available: true, provenance: { sourceEventIds: ['native-bob'] },
      records: expect.arrayContaining([expect.objectContaining({ sourceEventId: 'native-bob', text: expect.stringContaining('bob 把备用钥匙') })]) });
    const after=new BotStore(path.join(f.root,'bot.sqlite'));
    try { expect(new BotMaintenanceStore(after).settings(scope('bob'))).toEqual(bobSettings); expect(after.getMetadata('withdrawal-revision:'+domain)).toBe('2');
      expect(after.messagesPage(f.group.id).items.some(row=>row.content==='OLD_HISTORY_'+f.group.id)).toBe(true);
      expect(after.getMetadata('history-projection:'+digest(['alice',f.group.id,f.group.securityDomainId]))).toBe(String(after.historyProjectionHead(f.group.id)));
    } finally { after.close(); }
  } finally { await memory.close(); await model.close(); }
},90000);

it('resumes a saved pending erasure after restart and never resumes old memory jobs',async()=>{
  const f=await fixture(); await f.cleaner.close();
  const id=crypto.randomUUID();
  await writeFile(path.join(f.root,'data-cleanup',id+'.json'),JSON.stringify({id,companionId:'alice',requestId:'restart',status:'running',phase:'records',removed:0,createdAt:new Date().toISOString()}));
  f.create(); await f.cleaner.ready(); expect(f.cleaner.busy).toBe(true);
  await until(async()=> (await f.cleaner.status('alice'))?.status==='completed');
  const store=new BotStore(path.join(f.root,'bot.sqlite'));
  try {expect(store.listPendingMemory().every(job=>(job.payload.scope as {companionId:string;conversationId:string}).companionId==='bob')).toBe(true);}finally{store.close();}
});
it('preserves the coordinator’s original request and its retained peer return notification when clearing the sender',async()=>{
  const f=await fixture(),store=new BotStore(path.join(f.root,'bot.sqlite'));
  const sourceRow=store.taskTransaction(sql=>sql.prepare('SELECT id FROM bot_inbox WHERE conversation_id=? LIMIT 1').get(f.a.id)) as {id:string},source=store.getEvent(sourceRow.id)!;
  const contact=store.contactPeer(source,'bob','clear-return','请说近况');if(!contact.accepted)throw Error(contact.reason);
  const finish=(id:string)=>{const event=store.getEvent(id)!,exclude=store.taskTransaction(sql=>sql.prepare("SELECT DISTINCT lane_id FROM bot_inbox WHERE lane_id<>?").all(event.laneId)) as Array<{lane_id:string}>;const claim=store.claim({workerId:'fixture',excludeLaneIds:exclude.map(row=>row.lane_id)})!;expect(claim.event.id).toBe(id);store.settle({eventId:id,leaseToken:claim.leaseToken,status:'done',content:'已完成'});};
  finish(source.id);finish(contact.events[0]!.id);
  const notification=store.taskTransaction(sql=>sql.prepare("SELECT id,reply_message_id FROM bot_inbox WHERE source_instance_id='peer-return-v1'").get()) as {id:string;reply_message_id:string};expect(notification).toBeTruthy();store.close();
  await f.cleaner.begin('bob','clear-peer-origin');await until(async()=>(await f.cleaner.status('bob'))?.status==='completed');
  const cleaned=new BotStore(path.join(f.root,'bot.sqlite'));try{expect(cleaned.getEvent(notification.id)).toBeDefined();expect(cleaned.getMessage(notification.reply_message_id)).toBeDefined();expect(cleaned.getMessage(source.sourceMessageRecordId)).toBeDefined();expect(cleaned.getMessage(source.replyMessageId)).toBeDefined();expect(cleaned.taskTransaction(sql=>sql.prepare('SELECT count(*) AS n FROM bot_inbox WHERE source_record_id NOT IN (SELECT id FROM bot_messages)').get())).toEqual({n:0});}finally{cleaned.close();}
});
it('removes capture files and pending study for the cleared companion only', async () => {
  const f = await fixture(), db = path.join(f.root, 'bot.sqlite');
  const bot = new BotStore(db);
  const spool = path.join(f.root, 'presence-learning-media');
  const journal = new PresenceLearningStore(bot, spool);
  const preprocessing = new PresencePreprocessing(bot);
  const memory = new BotMemoryService({ root: f.root, runtime: async () => { throw Error('unused'); }, embedding: async () => { throw Error('unused'); } });
  const lineage = new PresenceDiaryMemory(bot, memory);
  const now = Date.now();
  for (const [id, room] of [['alice', f.a], ['bob', f.b]] as const) {
    const scope = { companionId: id, conversationId: room.id, securityDomainId: room.securityDomainId };
    await journal.add(scope, 'screen', Buffer.from(id), now, now);
      await journal.enqueueClip(scope, Buffer.alloc(64), now, now + 4000);
      const clip = journal.claimClip()!;
      await journal.finishClip(clip, { status: 'ready', segments: [{ startSeconds: 1, endSeconds: 2, text: 'audio-' + id }] });
    const stop = journal.observeMessages(scope);
    bot.enqueue({ conversationId: room.id, senderId: 'user', content: '私下对话', sourceMessageId: 'presence-' + id });
    stop();
  }
  for (let i = 0; i < 2; i++) {
    const claim = journal.claim(now + 91 * 60_000)!;
    await preprocessing.prepare(claim, new AbortController().signal);
    const request = presenceRequestId(claim);
    bot.taskTransaction(sql => sql.prepare('INSERT INTO bot_presence_memory_turns(event_id,batch_id,revision) VALUES(?,?,?)').run(request, claim.id, '0'));
    lineage.retain(claim, 'message', ['private-message-' + claim.scope.companionId]);
    lineage.response(claim, 'private indexed response', true);
  }
  await memory.close();
  bot.close();
  await f.cleaner.begin('alice', 'clear-daily-presence');
  await until(async () => (await f.cleaner.status('alice'))?.status === 'completed');
  const after = new BotStore(db);
  try {
    expect(after.taskTransaction(sql => sql.prepare('SELECT companion_id FROM bot_presence_days').all())).toEqual([{ companion_id: 'bob' }]);
    for (const table of ['bot_presence_batches', 'bot_presence_evidence', 'bot_presence_messages', 'bot_presence_memory_sources', 'bot_presence_memory_turns',
      'bot_presence_clips','bot_presence_clip_ranges','bot_presence_transcripts'])
      expect(after.taskTransaction(sql => sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get())).toEqual({ n: 1 });
    expect(after.taskTransaction(sql => sql.prepare('SELECT id FROM bot_presence_memory_sources').get())).toEqual({ id: 'private-message-bob' });
    for (const suffix of ['sources','groups','hashes']) {
      const rows = after.taskTransaction(sql => sql.prepare(`SELECT DISTINCT d.companion_id FROM bot_presence_preprocess_${suffix} p
        LEFT JOIN bot_presence_batches b ON p.batch_id=b.id LEFT JOIN bot_presence_days d ON d.id=b.day_id`).all());
      expect(rows).toEqual([{ companion_id: 'bob' }]);
    }
    expect(after.taskTransaction(sql => sql.prepare("SELECT json_extract(payload_json,'$.scope.companionId') AS owner FROM bot_memory_jobs WHERE kind='response'").all())).toEqual([{ owner: 'bob' }]);
    for (const id of ['alice', 'bob'])
      expect(existsSync(path.join(spool, createHash('sha256').update(id).digest('hex')))).toBe(id === 'bob');
  } finally { after.close(); }
  await f.cleaner.begin('*', 'clear-all-presence', true);
  await until(async () => (await f.cleaner.status('*'))?.status === 'completed');
  const empty = new BotStore(db);
  try {
    for (const table of ['bot_presence_days','bot_presence_batches','bot_presence_evidence','bot_presence_messages','bot_presence_memory_sources','bot_presence_memory_turns','bot_memory_jobs',
      'bot_presence_clips','bot_presence_clip_ranges','bot_presence_transcripts','bot_presence_preprocess_sources','bot_presence_preprocess_groups','bot_presence_preprocess_hashes'])
      expect(empty.taskTransaction(sql => sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get())).toEqual({ n: 0 });
  } finally { empty.close(); }
});

it('erases a large history on the worker while the main event loop remains responsive',async()=>{
  const f=await fixture(),store=new BotStore(path.join(f.root,'bot.sqlite'));
  store.taskTransaction(sql=>{
    const insert=sql.prepare("INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES(?,?,?,'user','User','user',?,'sent','message','bulk',?)");
    for(let i=0;i<50000;i++)insert.run('bulk-'+i,'event-'+i,f.a.id,'Message '+i+' searchable history',new Date(0).toISOString());
  }); store.close();
  let ticks=0,last=performance.now(),maxDelay=0;
  const timer=setInterval(()=>{const now=performance.now();maxDelay=Math.max(maxDelay,now-last);last=now;ticks++;},5);
  try {
    await f.cleaner.begin('alice','large');
    await until(async()=> (await f.cleaner.status('alice'))!.removed>200);
    await f.cleaner.close(); f.create(); await f.cleaner.ready();
    await until(async()=> (await f.cleaner.status('alice'))?.status==='completed',60000);
  }finally{clearInterval(timer);}
  expect(ticks).toBeGreaterThan(20);expect(maxDelay).toBeLessThan(500);
  const clean=new BotStore(path.join(f.root,'bot.sqlite'));try{expect(clean.messagesPage(f.a.id).items).toEqual([]);}finally{clean.close();}
},90000);
it('retries a database held by another process without blocking the main loop and completes after release',async()=>{
  const f=await fixture(), blocker=new Database(path.join(f.root,'bot.sqlite'));
  blocker.exec('BEGIN IMMEDIATE');
  let ticks=0;const timer=setInterval(()=>ticks++,10);
  try {
    await f.cleaner.begin('alice','locked');
    await until(async()=> (await f.cleaner.status('alice'))?.status==='retrying');
    await expect(f.cleaner.whenAvailable()).rejects.toThrow('清理正在重试');
    expect(f.cleaner.busy).toBe(true);expect(ticks).toBeGreaterThan(20);
  }finally{blocker.exec('ROLLBACK');blocker.close();clearInterval(timer);}
  await until(async()=> (await f.cleaner.status('alice'))?.status==='completed');
  expect(f.cleaner.busy).toBe(false);
});
it('clears legacy local brain state in an all-companion reset, preserving sticker collections and external originals',async()=>{
  const f=await fixture(),store=new BotStore(path.join(f.root,'bot.sqlite'));
  store.taskTransaction(sql=>{
    sql.prepare('CREATE TABLE bot_brains(companion_id TEXT PRIMARY KEY,sequence INTEGER,updated_at TEXT)').run();
    sql.prepare("INSERT INTO bot_brains VALUES('alice',5,'old')").run();
    sql.prepare('CREATE TABLE bot_brain_messages(brain_id TEXT,content TEXT)').run();
    sql.prepare("INSERT INTO bot_brain_messages VALUES('alice','OLD_LOCAL_AGENT_CONTEXT')").run();
  });store.close();
  const home=path.join(f.root,'media','conversations',createHash('sha256').update(f.a.id).digest('hex'));
  await mkdir(path.join(home,'objects'),{recursive:true});
  for(const name of ['keep-sticker.png','old-attachment.txt'])await writeFile(path.join(home,'objects',name),name);
  const manifest={packs:[{id:'my-pack',name:'My stickers'}],media:[{id:'keep',kind:'sticker',object:'objects/keep-sticker.png'},{id:'remove',kind:'file',object:'objects/old-attachment.txt'}]};
  await writeFile(path.join(home,'manifest.json'),JSON.stringify(manifest));
  const original=path.join(path.dirname(f.root),'ORIGINAL.txt');await writeFile(original,'KEEP_ORIGINAL');
  await f.cleaner.begin('*','all',true);await until(async()=> (await f.cleaner.status('*'))?.status==='completed');
  const db=new Database(path.join(f.root,'bot.sqlite'));
  try{for(const table of ['bot_messages','bot_message_search','bot_inbox','bot_memory_jobs','bot_brains','bot_brain_messages'])expect(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({n:0});}finally{db.close();}
  expect(JSON.parse(await readFile(path.join(home,'manifest.json'),'utf8'))).toEqual({...manifest,media:[manifest.media[0]]});
  expect(await readFile(path.join(home,'objects','keep-sticker.png'),'utf8')).toBe('keep-sticker.png');
  await expect(readFile(path.join(home,'objects','old-attachment.txt'))).rejects.toMatchObject({code:'ENOENT'});
  expect(await readFile(original,'utf8')).toBe('KEEP_ORIGINAL');
});
it('admits only one cleanup when IPC requests arrive concurrently',async()=>{
  const f=await fixture();
  const results=await Promise.allSettled([f.cleaner.begin('alice','race-a'),f.cleaner.begin('bob','race-b')]);
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  expect(results.filter(result=>result.status==='rejected')).toHaveLength(1);
  await until(async()=> (await f.cleaner.status('alice'))?.status==='completed');
});
