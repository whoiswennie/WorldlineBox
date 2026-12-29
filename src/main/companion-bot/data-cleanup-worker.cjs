/* global require, setTimeout, process */
/* eslint-disable @typescript-eslint/no-require-imports -- This fixed source runs in a CommonJS worker, including packaged Electron. */
// Trusted worker code. Paths arrive as data; no caller-supplied SQL is executed.
const { parentPort, workerData } = require('node:worker_threads');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const Database = require(workerData.nativeModule);
const { root, job, legacy } = workerData;
const memoryDirs = ['vcp-memory-v5', ...(legacy.pending ? ['memory'] : []), ...(legacy.archive ? [path.join(legacy.archive, 'memory')] : [])];
// Persist original relative locations in the plan. A retry after an upgrade
// must apply those same verified job IDs to both capture directories.
const captureLocations = file => legacy.archive ? [file, path.join(root, legacy.archive, path.relative(root, file))] : [file];
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const pause = () => new Promise(resolve => setTimeout(resolve, 1));
let removed = 0, lastProgress = 0, database, plan;
const progress = (phase, force = false) => {
  if (force || Date.now() - lastProgress > 150) { lastProgress = Date.now(); parentPort.postMessage({ phase, removed }); }
};
const kept = new Set(['bot_companions','bot_contact_groups','bot_contact_members','bot_persona_templates','bot_persona_settings','bot_conversations','bot_members','bot_maintenance_settings']);
const metadataSetting = key => /^(approval-mode:|workspace-exact:|workspace-parent:|workspace-folders:|companion-portrait:|companion-avatar:|companion-figures:|companion-appearance:|companion-enabled:|conversation-participation:|group-announcement:|world:)/.test(key);
async function physicalChild(target, kind) {
  const absolute = path.resolve(target), relative = path.relative(path.resolve(root), absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('清理路径越出伙伴资料目录。');
  let current = path.resolve(root);
  for (const part of ['', ...relative.split(path.sep)]) {
    if (part) current = path.join(current, part);
    let info;
    try { info = await fs.lstat(current); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    const expected = current === absolute ? kind : 'directory';
    if (info.isSymbolicLink() || (expected === 'directory' && !info.isDirectory()) ||
        (expected === 'file' && (!info.isFile() || info.nlink !== 1)))
      throw Error('伙伴清理目录包含链接或非独立文件，已保留清理任务等待处理。');
  }
  const base = await fs.realpath(root);
  if (path.relative(path.resolve(base, relative), await fs.realpath(absolute)) !== '') throw Error('清理目标的真实路径越出伙伴目录。');
  return true;
}
async function removePhysical(target, kind = 'directory') {
  for (let attempt = 0; ; attempt++) {
    try {
      if (!await physicalChild(target, kind)) return;
      if (kind === 'directory') await fs.rm(target, { recursive: true, force: true });
      else await fs.unlink(target);
      return;
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (attempt >= 5 || !['EBUSY','EPERM','EACCES','ENOTEMPTY','EMFILE','ENFILE'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 100));
    }
  }
}
async function clearMedia(home) {
  if (!await physicalChild(home, 'directory')) return;
  const file = path.join(home, 'manifest.json');
  if (!await physicalChild(file, 'file')) { await removePhysical(home); return; }
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  const packs=manifest.packs||[], legacy=packs.some(pack=>!Array.isArray(pack.ids));
  const active=new Set(packs.flatMap(pack=>pack.ids||[]));
  const stickers=(manifest.media||[]).filter(item=>item.kind==='sticker' && (legacy || active.has(item.id)));
  if(!stickers.length && !manifest.packs?.length){await removePhysical(home);return;}
  // Imported sticker collections are user assets, not chat history.
  const objects=new Set(stickers.flatMap(item=>[item.object,item.previewObject].filter(Boolean)));
  const directory = path.join(home, 'objects');
  const exists = await physicalChild(directory, 'directory');
  const temporary = path.join(home, 'manifest.json.' + randomUUID() + '.cleanup.tmp');
  await fs.writeFile(temporary, JSON.stringify({...manifest, media:stickers}), {flag:'wx', mode:0o600});
  try { await fs.rename(temporary, file); }
  catch (error) { await removePhysical(temporary, 'file'); throw error; }
  if (exists) for (const item of await fs.readdir(directory)) {
    if (!objects.has('objects/'+item)) await removePhysical(path.join(directory,item), 'file');
  }
}
function insert(kind, value) { if (typeof value === 'string' && value) plan.prepare(`INSERT OR IGNORE INTO ${kind}(id) VALUES(?)`).run(value); }
async function* ids(table) {
  let cursor='';
  for (;;) { const rows=plan.prepare(`SELECT id FROM ${table} WHERE id>? ORDER BY id LIMIT 500`).all(cursor); if(!rows.length)return;
    for(const row of rows)yield row; cursor=rows.at(-1).id; await pause(); }
}
function addScope(scope) {
  if (!scope || typeof scope.companionId !== 'string' || typeof scope.securityDomainId !== 'string') return;
  if (!job.all && scope.companionId !== job.companionId) return;
  const home = digest([scope.companionId, scope.securityDomainId]);
  insert('domains', home);
}
function columns(db, name) { return db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(column => column.name); }
const mappings = {
  conversation_id:'rooms', source_conversation_id:'rooms', peer_conversation_id:'rooms', target_conversation_id:'rooms',
  event_id:'events', source_event_id:'events', result_event_id:'events', return_event_id:'events', causation_id:'events', authorizing_event_id:'events',
  message_id:'messages', source_record_id:'messages', reply_message_id:'messages', target_message_id:'messages',
  task_id:'tasks', proxy_task_id:'tasks', lane_id:'lanes', domain_key:'domains', owner_key:'owners',
  job_id:'jobs', brain_id:'brains', delegation_id:'delegations', workflow_id:'workflows', plan_id:'workflows',
  grant_id:'grants',
};
function predicate(db, table, all = job.all) {
  if (all) return '1';
  const fields = columns(db, table), clauses = [];
  // Domain ledgers belong to one companion, even when their evidence names a
  // message that another participant saw. Shared original records belong to
  // the conversation, including their inbox and topic bindings.
  if (fields.includes('owner_key')) return '(owner_key IN (SELECT id FROM cleanup.owners) OR owner_key IN (SELECT id FROM cleanup.domains))';
  if (fields.includes('domain_key')) return 'domain_key IN (SELECT id FROM cleanup.domains)';
  if (fields.includes('conversation_id')) return 'conversation_id IN (SELECT id FROM cleanup.rooms)';
  if (table.startsWith('bot_presence_') && fields.includes('batch_id')) return 'batch_id IN (SELECT id FROM cleanup.presence_batches)';
  if (table === 'bot_presence_memory_sources') return 'event_id IN (SELECT id FROM cleanup.presence_turns)';
  if (table.startsWith('bot_presence_') && fields.includes('day_id')) return 'day_id IN (SELECT id FROM cleanup.presence_days)';
  for (const field of fields) {
    if (mappings[field]) clauses.push(`${quote(field)} IN (SELECT id FROM cleanup.${mappings[field]})`);
    if (field === 'owner_key') clauses.push(`${quote(field)} IN (SELECT id FROM cleanup.domains)`);
    if (field === 'companion_id') clauses.push(`${quote(field)}=${quoteLiteral(job.companionId)}`);
  }
  if (table === 'bot_deferred_task_notices') clauses.push("json_valid(payload_json) AND json_extract(payload_json,'$.conversationId') IN (SELECT id FROM cleanup.rooms)");
  if (table === 'bot_inbox') clauses.push('id IN (SELECT id FROM cleanup.events)');
  if (table === 'bot_messages') clauses.push('id IN (SELECT id FROM cleanup.messages)');
  if (table === 'bot_memory_jobs') clauses.push("json_valid(payload_json) AND (json_extract(payload_json,'$.sourceEventId') IN (SELECT id FROM cleanup.events) OR json_extract(payload_json,'$.prepared.requestId') IN (SELECT id FROM cleanup.events))");
  return clauses.length ? '(' + clauses.join(' OR ') + ')' : '0';
}
const quoteLiteral = value => "'" + value.replaceAll("'", "''") + "'";
async function batches(db, table, where) {
  // Tiny committed batches hold no long write lock; no message bodies cross to Main.
  // Advance by rowid so unrelated years of history are scanned at most once,
  // even on legacy tables that have no index for every ownership predicate.
  const select = db.prepare(`SELECT rowid AS cursor FROM ${quote(table)} WHERE rowid>? AND ${where} ORDER BY rowid LIMIT 200`);
  const statement = db.prepare(`DELETE FROM ${quote(table)} WHERE rowid>? AND rowid<=? AND ${where}`);
  let cursor=Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows=select.all(cursor);if(!rows.length)break;
    const next=rows.at(-1).cursor,result=statement.run(cursor,next);cursor=next;
    removed += result.changes;
    plan.prepare("INSERT OR REPLACE INTO state(key,value) VALUES('removed',?)").run(String(removed));
    progress('records'); await pause();
  }
}
async function planCleanup() {
  progress('planning', true);
  const sets = ['rooms','messages','events','tasks','lanes','domains','owners','jobs','brains','delegations','workflows','tokens','media','files','grants'];
  for (const name of sets) plan.exec(`CREATE TABLE IF NOT EXISTS ${name}(id TEXT PRIMARY KEY)`);
  if (plan.prepare("SELECT value FROM state WHERE key='planned'").get()?.value === 'owner-v2') return;
  // A saved plan from a broader single-companion cleanup must never carry its
  // inherited list of co-members into a retry after upgrading.
  plan.transaction(() => { for (const name of sets) plan.exec(`DELETE FROM ${name}`); })();
  const all = job.all, has = name => !!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (all) plan.exec('INSERT OR IGNORE INTO rooms SELECT id FROM source.bot_conversations');
  else plan.prepare(`INSERT OR IGNORE INTO rooms SELECT c.id FROM source.bot_conversations c JOIN source.bot_members m ON m.conversation_id=c.id
    WHERE c.kind='direct' AND m.member_id=? AND NOT EXISTS(SELECT 1 FROM source.bot_members other WHERE other.conversation_id=c.id AND other.member_id NOT IN ('user',?))`).run(job.companionId, job.companionId);
  if (job.deleteProfile) {
    plan.prepare("INSERT OR IGNORE INTO rooms SELECT c.id FROM source.bot_conversations c JOIN source.bot_members m ON m.conversation_id=c.id WHERE m.member_id=? AND c.kind IN ('peer','direct')").run(job.companionId);
    plan.prepare('INSERT OR IGNORE INTO messages SELECT id FROM source.bot_messages WHERE sender_id=?').run(job.companionId);
    plan.prepare('INSERT OR IGNORE INTO events SELECT id FROM source.bot_inbox WHERE companion_id=? OR sender_id=?').run(job.companionId, job.companionId);
    for (const [kind, table] of [['lanes','bot_lanes'], ['tasks','bot_tasks']])
      plan.prepare(`INSERT OR IGNORE INTO ${kind} SELECT id FROM source.${table} WHERE companion_id=?`).run(job.companionId);
    plan.prepare('INSERT OR IGNORE INTO tokens SELECT native_lane_id FROM source.bot_topic_bindings WHERE companion_id=?').run(job.companionId);
  }
  for (const [kind, table] of [['messages','bot_messages'],['events','bot_inbox'],['tasks','bot_tasks'],['lanes','bot_lanes']]) {
    if (has(table)) plan.exec(`INSERT OR IGNORE INTO ${kind} SELECT id FROM source.${table} WHERE conversation_id IN (SELECT id FROM rooms)`);
  }
  // Returned results reference the actual peer publication in another room.
  // Remove only those dependent notifications/replies, not that room's other
  // conversations, credentials, personas or native DSH workspace.
  for (;;) {
    const added=plan.prepare(`INSERT OR IGNORE INTO events SELECT id FROM source.bot_inbox WHERE source_instance_id='peer-return-v1'
      AND conversation_id IN (SELECT id FROM rooms) AND source_record_id IN (SELECT id FROM messages)`).run().changes;
    plan.exec('INSERT OR IGNORE INTO messages SELECT reply_message_id FROM source.bot_inbox WHERE id IN (SELECT id FROM events)');
    if(!added)break;
    await pause();
  }
  for (const kind of ['messages','events','tasks','lanes','rooms']) plan.exec(`INSERT OR IGNORE INTO tokens SELECT id FROM ${kind}`);
  for (const raw of database.prepare('SELECT DISTINCT m.member_id AS companionId,c.id AS conversationId,c.domain_id AS securityDomainId FROM bot_members m JOIN bot_conversations c ON c.id=m.conversation_id WHERE m.member_id<>?').iterate('user')) {
    addScope(raw);
  }
  if (has('bot_media_grants')) plan.exec('INSERT OR IGNORE INTO grants SELECT id FROM source.bot_media_grants WHERE conversation_id IN (SELECT id FROM rooms)');
  for (const dir of memoryDirs) {
    const memoryRoot = path.join(root, dir);
    if (all || !await physicalChild(memoryRoot, 'directory')) continue;
    for (const home of await fs.readdir(memoryRoot,{withFileTypes:true})) {
      if (!home.isDirectory() || !/^[a-f0-9]{64}$/.test(home.name)) continue;
      const manifest = path.join(memoryRoot,home.name,'worldlinebox-scope.json');
      if (await physicalChild(manifest, 'file')) {
        const scope = JSON.parse(await fs.readFile(manifest, 'utf8'));
        if (scope && digest([scope.companionId, scope.securityDomainId]) === home.name) addScope(scope);
      }
    }
  }
  for (const raw of database.prepare('SELECT id,domain_key,payload_json FROM bot_memory_jobs').iterate()) {
    let payload; try { payload = JSON.parse(raw.payload_json); } catch { continue; }
    const scope = payload.scope || payload.prepared?.scope;
    if (!scope || !all && scope.companionId !== job.companionId) continue;
    addScope(scope); insert('jobs', raw.id);
    if (payload.sourceEventId && !all) {
      const version = payload.policyVersion || 1;
      const key = digest({ jobId: raw.id, scope, sourceEventId: payload.sourceEventId, ...(version === 1 ? {} : { policyVersion: version }) });
      const filename = path.join(root, 'memory-encoder','capture-plans',key + '.json'); insert('files',filename);
      for (const location of captureLocations(filename)) if (await physicalChild(location, 'file')) {
        const saved = JSON.parse(await fs.readFile(location,'utf8'));
        const fragments = saved.segmented ? saved.parts.map(pieces => `capture-part-${digest({jobId:raw.id,pieces,sourceHash:saved.sourceHash})}`) : [`capture${version === 1 ? '' : '-v' + version}-${raw.id}`];
        for (const fragment of fragments) insert('files',path.join(root,'memory-encoder','capture-results',digest({jobId:raw.id,fragment,policy:version}) + '.json'));
      }
    }
    await pause();
  }
  if (has('bot_maintenance_settings')) for (const row of database.prepare('SELECT owner_key,scope_json FROM bot_maintenance_settings').iterate()) {
    const scope = JSON.parse(row.scope_json);
    if (all || scope.companionId === job.companionId) { addScope(scope); insert('owners',row.owner_key); }
  }
  for (const [kind, table] of [['jobs','bot_maintenance_jobs'],['brains','bot_brains'],['delegations','bot_delegations'],['workflows','bot_workflows']]) if (has(table)) {
    const where = predicate(database,table);
    // The retired local brain keyed its state by companion_id, not id.
    const key = columns(database,table).includes('id') ? 'id' : 'companion_id';
    plan.exec(`INSERT OR IGNORE INTO ${kind} SELECT ${key} FROM source.${quote(table)} WHERE ${where.replaceAll('cleanup.','')}`);
  }
  for await (const row of ids('rooms')) insert('media',digest(row.id));
  for (const kind of ['domains','owners','jobs','brains','delegations','workflows']) plan.exec(`INSERT OR IGNORE INTO tokens SELECT id FROM ${kind}`);
  plan.exec("INSERT OR IGNORE INTO tokens SELECT correlation_id FROM source.bot_messages WHERE id IN(SELECT id FROM messages)");
  let cursor='';
  for (;;) {
    const rows=plan.prepare('SELECT id FROM tokens WHERE id>? ORDER BY id LIMIT 1000').all(cursor); if(!rows.length)break;
    for(const row of rows)for(const match of row.id.matchAll(/[a-f0-9]{64}/g))insert('tokens',match[0]);
    cursor=rows.at(-1).id; await pause();
  }
  plan.exec("INSERT OR REPLACE INTO state(key,value) VALUES('planned','owner-v2')");
}
async function eraseMetadata() {
  const match = plan.prepare('SELECT 1 FROM tokens WHERE id=?'); let cursor = '';
  for (;;) {
    const rows = database.prepare('SELECT key,value FROM bot_metadata WHERE key>? ORDER BY key LIMIT 100').all(cursor); if (!rows.length) break;
    const ids = rows.filter(row => {
      if (metadataSetting(row.key) && !job.deleteProfile) return false;
      if (job.deleteProfile && row.key.startsWith('effect:')) {
        try { if (JSON.parse(row.value).result?.id === job.companionId) return true; } catch { /* old non-JSON receipt */ }
      }
      if (job.all || row.key.split(':').includes(job.companionId)) return true;
      if ((row.key.startsWith('native-memory-owner:') || row.key.startsWith('native-workspace-owner:')) && row.value === job.companionId) return true;
      if (row.key.startsWith('native-continue-command:') && match.get(row.value)) return true;
      const tokens = [...(row.key.match(/(?:event-|lane-|task-|reply-)?[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/g) || [])];
      return tokens.some(token => match.get(token) || match.get(token.replace(/^(event-|lane-|task-|reply-)/,'')));
    });
    database.transaction(() => {
      const erase = database.prepare('DELETE FROM bot_metadata WHERE key=?');
      for (const row of ids) {
        removed += erase.run(row.key).changes;
        if (row.key.startsWith('native-memory-owner:'))
          removed += erase.run('native-host:' + row.key.slice('native-memory-owner:'.length)).changes;
      }
    })();
    cursor = rows.at(-1).key; progress('records'); await pause();
  }
}
async function resetMaintenance() {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_maintenance_settings'").get()) return;
  const fields = columns(database,'bot_maintenance_settings');
  const resetDream = ['dream_planned','dream_blocked_version','dream_ready_at','idle_organize_version'].filter(field => fields.includes(field)).map(field => `,${field}=0`).join('');
  const update = database.prepare(`UPDATE bot_maintenance_settings SET dirty=0,planned=0,last_activity=?,next_due=?,settings_json=?${resetDream} WHERE owner_key=?`);
  let cursor='';
  for (;;) {
    const rows=database.prepare(`SELECT owner_key,settings_json FROM bot_maintenance_settings WHERE owner_key>? AND ${predicate(database,'bot_maintenance_settings')} ORDER BY owner_key LIMIT 200`).all(cursor);
    if(!rows.length)break;
    database.transaction(()=>{for(const row of rows){
      const previous=JSON.parse(row.settings_json),now=Date.now(),next=now+15*60000;
      const settings={enabled:previous.enabled,autoReview:previous.autoReview,automaticDreamProposals:previous.automaticDreamProposals,nextEligibleAt:new Date(next).toISOString(),lastActivityAt:new Date(now).toISOString()};
      update.run(now,next,JSON.stringify(settings),row.owner_key);
    }})();
    cursor=rows.at(-1).owner_key;await pause();
  }
}
// Plan every dependent row before deleting any parent. Some historical tables
// record ownership without an FK, while newer tables reference their parent's
// keys. The transaction keeps either the entire profile or the complete purge.
function eraseProfile(tables) {
  const selected = tables.filter(t => t !== 'bot_metadata' && !t.startsWith('bot_message_search'));
  const owner = quoteLiteral(job.companionId);
  database.transaction(() => {
    database.exec('CREATE TEMP TABLE erased(t TEXT, rid INTEGER, PRIMARY KEY(t,rid)) WITHOUT ROWID');
    for (const table of selected) {
      const fields = columns(database, table);
      const matches = [];
      for (const field of fields) {
        if (mappings[field]) matches.push(`${quote(field)} IN (SELECT id FROM cleanup.${mappings[field]})`);
        if (['companion_id','member_id','source_owner','sender_id'].includes(field)) matches.push(`${quote(field)}=${owner}`);
      }
      if (table === 'bot_companions') matches.push('id=' + owner);
      if (table === 'bot_conversations') matches.push('id IN (SELECT id FROM cleanup.rooms)');
      if (table === 'bot_messages') matches.push('id IN (SELECT id FROM cleanup.messages)');
      if (table === 'bot_inbox') matches.push('id IN (SELECT id FROM cleanup.events)');
      if (table === 'bot_deferred_task_notices') matches.push(predicate(database,table));
      if (table.startsWith('bot_presence_') && fields.includes('day_id')) matches.push('day_id IN (SELECT id FROM cleanup.presence_days)');
      if (table.startsWith('bot_presence_') && fields.includes('batch_id')) matches.push('batch_id IN (SELECT id FROM cleanup.presence_batches)');
      if (matches.length) database.exec(`INSERT OR IGNORE INTO erased SELECT ${quoteLiteral(table)},rowid FROM ${quote(table)} WHERE ${matches.join(' OR ')}`);
    }
    const dependencies = [];
    for (const table of selected) {
      const groups = new Map();
      for (const fk of database.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all()) {
        if (!selected.includes(fk.table)) continue;
        if (!groups.has(fk.id)) groups.set(fk.id, []);
        groups.get(fk.id).push(fk);
      }
      for (const keys of groups.values()) {
        const parent = keys[0].table;
        const join = keys.map(key => `c.${quote(key.from)}=p.${quote(key.to)}`).join(' AND ');
        dependencies.push(database.prepare(`INSERT OR IGNORE INTO erased SELECT ${quoteLiteral(table)},c.rowid FROM erased e
          JOIN ${quote(parent)} p ON p.rowid=e.rid JOIN ${quote(table)} c ON ${join} WHERE e.t=${quoteLiteral(parent)}`));
      }
    }
    let changes;
    do { changes = 0; for (const child of dependencies) changes += child.run().changes; } while (changes);
    const groupRooms = database.prepare("SELECT c.id FROM bot_conversations c JOIN bot_members m ON m.conversation_id=c.id WHERE m.member_id=? AND c.kind='group'").all(job.companionId);
    for (const table of selected) removed += database.prepare(`DELETE FROM ${quote(table)} WHERE rowid IN (SELECT rid FROM erased WHERE t=?)`).run(table).changes;
    for (const room of groupRooms) {
      if (!database.prepare("SELECT 1 FROM bot_members WHERE conversation_id=? AND member_id!='user'").get(room.id))
        database.prepare('INSERT OR REPLACE INTO bot_metadata(key,value) VALUES(?,?)').run('conversation-dissolved:'+room.id,new Date().toISOString());
    }
    if (database.prepare('PRAGMA main.foreign_key_check').get()) throw Error('删除伙伴后仍有未处理的关联记录。');
  })();
}
// A retry can start from an already populated plan. Never treat a plan ID
// as a relative path or allow it to select arbitrary files in the bot root.
async function checkTargets() {
  for (const directory of ['presence-learning-media','presence-learning','presence-live-media']) {
    const home = path.join(root, directory);
    await physicalChild(job.all ? home : path.join(home, digest(job.companionId)), 'directory');
  }
  if (job.all) {
    for (const dir of [...memoryDirs,'media/conversations','router'])
      await physicalChild(path.join(root, dir), 'directory');
    for (const name of ['capture-plans','capture-results']) for (const dir of captureLocations(path.join(root,'memory-encoder', name)))
      await physicalChild(dir, 'directory');
    return;
  }
  if (job.deleteProfile) await physicalChild(path.join(root,'workspaces',digest(job.companionId)), 'directory');
  for (const [kind, dir] of [...memoryDirs.map(dir => ['domains', dir]),['media','media/conversations']]) {
    for await (const row of ids(kind)) {
      if (!/^[a-f0-9]{64}$/.test(row.id)) throw Error('清理清单中的伙伴目录无效。');
      const target = path.join(root, dir, row.id);
      if (!await physicalChild(target, 'directory')) continue;
      if (kind === 'media' && !job.deleteProfile) {
        await physicalChild(path.join(target, 'manifest.json'), 'file');
        await physicalChild(path.join(target, 'objects'), 'directory');
      }
      if (kind === 'domains' && job.deleteProfile)
        await physicalChild(path.join(root, 'vcp-maintenance-v2', 'plans', row.id), 'directory');
    }
  }
  for await (const row of ids('files')) {
    const parts = path.relative(root, row.id).split(path.sep);
    if (!path.isAbsolute(row.id) || parts.length !== 3 || parts[0] !== 'memory-encoder'
      || !['capture-plans','capture-results'].includes(parts[1]) || !/^[a-f0-9]{64}\.json$/.test(parts[2]))
      throw Error('清理清单中的记忆文件无效。');
    for (const file of captureLocations(row.id)) await physicalChild(file, 'file');
  }
}
async function main() {
  if (path.basename(path.resolve(root)) !== 'companion-bot-v2' || !path.isAbsolute(root)) throw Error('不是有效的伙伴资料目录。');
  if ((await fs.lstat(root)).isSymbolicLink()) throw Error('伙伴资料目录不能是链接。');
  const file = path.join(root,'bot.sqlite'), directory = path.join(root,'data-cleanup');
  const planFile = path.join(directory, job.id + '.plan.sqlite');
  if (!await physicalChild(directory, 'directory')) throw Error('未找到伙伴清理目录。');
  for (const db of [file, planFile]) {
    for (const suffix of ['', '-shm', '-wal', '-journal']) await physicalChild(db + suffix, 'file');
  }
  plan = new Database(planFile);
  plan.exec('CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT)');
  removed = Number(plan.prepare("SELECT value FROM state WHERE key='removed'").get()?.value || 0);
  const scope = digest([job.id, job.companionId, !!job.all, !!job.deleteProfile]);
  plan.prepare("INSERT OR IGNORE INTO state VALUES ('scope',?)").run(scope);
  if (plan.prepare("SELECT value FROM state WHERE key='scope'").get()?.value !== scope) throw Error('伙伴清理计划所属范围已变更。');
  database = new Database(file, {fileMustExist: true}); database.pragma('foreign_keys=OFF'); database.pragma('secure_delete=ON'); database.pragma('busy_timeout=1000');
  plan.prepare('ATTACH DATABASE ? AS source').run(file);
  database.prepare('ATTACH DATABASE ? AS cleanup').run(planFile);
  await planCleanup();
  await checkTargets();
  // The cleanup worker disables foreign keys while erasing in small batches.
  // Keep the day IDs in the persistent plan even after their parent rows go.
  plan.exec('CREATE TABLE IF NOT EXISTS presence_days(id TEXT PRIMARY KEY)');
  plan.exec('CREATE TABLE IF NOT EXISTS presence_batches(id TEXT PRIMARY KEY)');
  plan.exec('CREATE TABLE IF NOT EXISTS presence_turns(id TEXT PRIMARY KEY)');
  if (!job.all && database.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_presence_days'").get()) {
    plan.prepare('INSERT OR IGNORE INTO presence_days SELECT id FROM source.bot_presence_days WHERE companion_id=?').run(job.companionId);
    plan.exec('INSERT OR IGNORE INTO presence_batches SELECT id FROM source.bot_presence_batches WHERE day_id IN (SELECT id FROM presence_days)');
    if (database.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_presence_memory_turns'").get())
      plan.exec('INSERT OR IGNORE INTO presence_turns SELECT event_id FROM source.bot_presence_memory_turns WHERE batch_id IN (SELECT id FROM presence_batches)');
  }
  progress('memory',true);
  for (const dir of memoryDirs) {
    if (job.all) await removePhysical(path.join(root,dir));
    else for await (const row of ids('domains')) await removePhysical(path.join(root,dir,row.id));
  }
  progress('records',true);
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bot_%'").all().map(row=>row.name);
  // Message triggers own their FTS shadow rows. Never write shadow/config tables.
  if (job.deleteProfile) eraseProfile(tables);
  else for (const table of tables) if (!kept.has(table) && table !== 'bot_metadata' && !table.startsWith('bot_message_search')) await batches(database,table,predicate(database,table));
  await eraseMetadata();
  if (!job.all && !job.deleteProfile) {
    // Shared history remains available to its participants. Resume this
    // companion's original-message archive from the next live publication.
    const cursor = database.prepare(`SELECT c.id,c.domain_id,COALESCE(MAX(h.sequence),0) AS head FROM bot_conversations c
      JOIN bot_members m ON m.conversation_id=c.id LEFT JOIN bot_history_projection h ON h.conversation_id=c.id
      WHERE m.member_id=? AND c.id NOT IN(SELECT id FROM cleanup.rooms) GROUP BY c.id,c.domain_id`);
    const set = database.prepare('INSERT OR REPLACE INTO bot_metadata(key,value) VALUES(?,?)');
    for (const room of cursor.all(job.companionId)) set.run('history-projection:' + digest([job.companionId,room.id,room.domain_id]),String(room.head));
  }
  await resetMaintenance();
  progress('attachments',true);
  for (const directory of ['presence-learning-media','presence-learning','presence-live-media']) {
    const home = path.join(root,directory);
    await removePhysical(job.all ? home : path.join(home,digest(job.companionId)));
  }
  if (job.all) {
    const conversations = path.join(root, 'media','conversations');
    if (await physicalChild(conversations,'directory')) for (const home of await fs.readdir(conversations)) {
      if (/^[a-f0-9]{64}$/.test(home)) await clearMedia(path.join(conversations,home));
    }
    await removePhysical(path.join(root,'router'));
    for (const name of ['capture-plans','capture-results']) for (const dir of captureLocations(path.join(root,'memory-encoder', name)))
      await removePhysical(dir);
  } else {
    for await (const row of ids('media')) {
      const target = path.join(root,'media','conversations',row.id);
      if (job.deleteProfile) await removePhysical(target); else await clearMedia(target);
    }
    for await (const row of ids('files')) for (const file of captureLocations(row.id)) await removePhysical(file, 'file');
    if (job.deleteProfile) {
      await removePhysical(path.join(root,'workspaces',digest(job.companionId)));
      for await (const row of ids('domains')) await removePhysical(path.join(root,'vcp-maintenance-v2','plans',row.id));
    }
  }
  // Even with secure_delete, old plaintext can remain in the WAL while an
  // external reader pins a snapshot. A busy checkpoint is not a receipt.
  if (database.pragma('main.wal_checkpoint(TRUNCATE)')[0]?.busy)
    throw Error('伙伴账本仍被占用，正在等待释放。');
  // Free unused pages in the background; no whole-history VACUUM on Main.
  database.pragma('optimize');
  progress('completed',true); parentPort.postMessage({ complete:true, removed });
}
main().catch(error => { parentPort.postMessage({ error:error.stack || String(error) }); process.exitCode=1; }).finally(() => { database?.close(); plan?.close(); });
