'use strict';

// Native offline acceptance. Every journal and receipt below lives in the
// isolated temporary directory owned by withIndexedMemory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const { buildBotMemoryCitations, projectMemoryThread, projectDiaryWindows } = require('../src/main/companion-bot/memory-evidence.ts');

const hash = value => createHash('sha256').update(value).digest('hex');
const scope = { companionId: 'synthetic-owner', conversationId: 'game-chat', securityDomainId: 'game-audience' };
process.env.WORLDLINEBOX_VCP_COMPANION_ID = scope.companionId;
const requestId = 'game-turn';
const query = '我的游戏开发进度怎么样？';
const notes = [
  ['我的游戏是一次《蓝色小岛》的冒险，昨晚已完成测试。', '游戏, 游戏开发, 蓝色小岛, 冒险, 测试'],
  ['《蓝色小岛》的灵感来自去公园看蝴蝶散步。', '自然, 公园, 散步'],
  ['正在开发一个新游戏，想法是古堡探险。', '游戏, 开发, 古堡, 冒险'],
];
const denied = error => error.code === 'MEMORY_PROVENANCE_UNAVAILABLE';

// Keep the actual upstream frontier, gate and review. Give each probe just
// one deterministic candidate in reverse diary order so dates cannot supply
// an apparently correct edge. The live native worker is tested separately.
async function verifyProbeOrder() {
  const memory = process.env.WORLDLINEBOX_PACKAGE_ROOT ?
    path.resolve(process.env.WORLDLINEBOX_PACKAGE_ROOT, 'resources', 'vcp-memory') :
    path.resolve(__dirname, '../.tools/bot-memory-release/vcp-memory');
  const { traceDiaryThread, takeThreadPage } = require(path.join(memory, 'lib/memory-thread.cjs'));
  const runtimeDir = path.join(memory, 'upstream/toolbox');
  const chunks = [1, 2, 3].map(id => {
    const text = 'island adventure ' + id;
    return { id, fileId: id, diaryName: 'Companion', sourceFile: 'Companion/2026-01-0' + (4 - id) + '-x.txt',
      text, chunkOrdinal: 0, vector: [1, 2, 3].map(i => Number(i === id)), revision: createHash('md5').update(text).digest('hex') };
  });
  const host = {
    db: { prepare: () => ({ get: file => ({ checksum: chunks.find(c => c.sourceFile === file).revision,
      tags_json: '["island"]', created_at: '2026-01-01' }) }) },
    verifyRetrievedSources: (_, data) => ({ results: data.results.map(hit =>
      ({ id: hash(hit.text), checksum: hit.revision, chunkId: hit.id, text: hit.text })) }),
  };
  const runtime = {
    runtimeDir, start() {}, _require: file => require(path.join(runtimeDir, file)),
    kb: {
      executeNativeRiverQuery({ text }) {
        const id = 1 + (chunks.find(hit => hit.text === text)?.id ?? 0);
        return { results: id > 3 ? [] : [{ chunkId: id, score: 0.999 }] };
      },
      hydrateChunksByIds: ids => chunks.filter(hit => ids.includes(hit.id)),
    },
    rag: { semanticGroups: { detectAndActivateGroups: () => new Map() },
      directDiaryTextProcessor: { tokenize: () => ['island'], selectBM25PrefilterTerms: terms => terms,
        isStrongBM25PrefilterTerm: () => true },
      getBatchEmbeddings: () => [[1, 0, 0]], _getBM25FileCandidates: () => ({ files: [] }) },
  };
  const trace = () => traceDiaryThread(runtime, host, { query: 'island adventure' });
  const { results } = await trace();
  assert.deepEqual(results.map(hit => hit.probeOrder), [3, 2, 1]);
  assert.deepEqual(results.map(hit => hit.parentNoteId), [results[1].id, results[2].id, undefined]);
  const proof = takeThreadPage(host);
  assert.deepEqual(proof.map(hit => hit.parentOrder), [2, 1, undefined]);
  assert.doesNotMatch(JSON.stringify(proof), /island/u);
  assert.equal(takeThreadPage(host), undefined);
  chunks[1].text += 'x'.repeat(12000);
  chunks[1].revision = createHash('md5').update(chunks[1].text).digest('hex');
  const clipped = await trace();
  assert.deepEqual(clipped.results.map(hit => hit.probeOrder), [3, 1]);
  assert.ok(clipped.results.every(hit => !hit.parentNoteId));
}

// The ledger-only read must handle a dense cycle of 98 mutually dependent
// entries plus an independent entry. No application data or index is copied.
async function verifyLarge({ home, start }) {
  const audience = { ...scope, securityDomainId: 'large-synthetic-audience' };
  const domain = path.join(home, hash(JSON.stringify([scope.companionId, audience.securityDomainId])));
  fs.mkdirSync(domain);
  fs.copyFileSync(path.join(home, 'config.json'), path.join(domain, 'config.json'));
  const index = i => hash('fixture-note-' + i);
  const turn = 'fixture-event-97';
  const references = Array.from({ length: 99 }, (_, i) => ({ id: index(i) }));
  let session = start(domain);
  const graph = (extra = {}) => session.request('bot.messageMemory', {
    scope: audience, requestId: turn, references, blockedIds: [], ...extra,
  });
  try {
    await session.request('bot.status', {});
    await session.close();
    const { DatabaseSync } = require('node:sqlite');
    const file = path.join(domain, 'bot-adapter.sqlite');
    const db = new DatabaseSync(file);
    const now = new Date().toISOString();
    try {
      db.exec('BEGIN');
      const note = db.prepare("INSERT INTO mutations(id,hash,state,note_path,checksum,created_at,source_event,source_root," +
        "source_messages,content,tags_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
      const source = db.prepare('INSERT INTO mutation_sources(note_id,kind,id) VALUES(?,?,?)');
      const read = db.prepare('INSERT INTO diary_read_sources(kind,id,note_id) VALUES(?,?,?)');
      for (let i = 0; i < references.length; i++) {
        const id = index(i), event = 'fixture-event-' + i, message = 'fixture-message-' + i;
        const body = '第' + i + '次游戏开发记录。', text = body + '\nTag: 游戏';
        const relative = i === 0 ? '已整理/' + id + '-maintenance-0123456789abcdef.txt' : 'Companion/' + id + '.txt';
        const target = path.join(domain, 'dailynote', relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
        const checksum = createHash('md5').update(text).digest('hex');
        if (i === 0) references[i].checksum = checksum;
        note.run(id, hash(body), i === 0 ? 'archived' : 'indexed', relative, checksum,
          now, event, event, JSON.stringify([message]), body, '["游戏"]');
        source.run(id, 'event', event);
        source.run(id, 'message', message);
        if (i === 98) continue;
        for (let j = 1; j <= 48; j++) read.run('note', index((i + 98 - j) % 98), id);
        for (let j = 0; j < 47; j++) read.run('event', 'derived-' + i + '-' + j, id);
      }
      db.exec('COMMIT');
    } finally { db.close(); }
    session = start(domain);
    const citation = { requestId: turn, id: 'host-memory-' + hash(turn).slice(0, 24) + '-thread-0',
      origin: 'vcp-memory-thread', source: index(97), text: '第97次游戏开发记录。',
      probeOrder: 2, parentNoteId: index(1) };
    await session.request('bot.prepared.put', { id: turn, prepared: {
      requestId: turn, scope: audience, status: 'ready', citations: [citation], sourceMessageIds: ['fixture-message-97'],
    } });
    const started = performance.now();
    const full = await graph();
    const elapsed = Math.round(performance.now() - started);
    assert.equal(full.notes.length, 99);
    assert.ok(full.notes.some(item => item.id === index(0) && item.archived));
    assert.ok(full.truncated);
    assert.equal(full.dependencies.length, 4096);
    assert.equal(new Set(full.dependencies.map(item => item.childId)).size, 98);
    assert.equal(new Set(full.dependencies.map(item => item.childId + item.parentId)).size, 4096);
    const archived = index(0);
    assert.ok(full.dependencies.every(item => item.kind === 'read' && item.parentId !== archived));
    assert.equal(full.citations[0].noteId, index(97));
    assert.equal(full.citations[0].probeOrder, undefined);
    assert.equal(full.citations[0].parentNoteId, undefined);
    assert.equal(full.writes[0].id, index(97));
    assert.deepEqual(full.notes.find(item => item.id === index(97)).sourceEventIds, [turn]);
    assert.ok(full.notes.every(item => item.sourceMessageIds.length === 1));
    assert.doesNotMatch(JSON.stringify(full), /derived-|blockedIds|maintenance-0123/u);
    const again = performance.now();
    const warm = await graph();
    const denseWarmMs = Math.round(performance.now() - again);
    assert.deepEqual(warm, full);
    for (const checksum of [undefined, 'f'.repeat(32)]) {
      const invalid = await graph({ requestId: 'archive-only', references: [{ id: archived, checksum }] });
      assert.ok(invalid.truncated && !invalid.notes.length && !invalid.dependencies.length);
    }
    const old = await graph({ references: [], blockedIds: undefined });
    assert.ok(old.truncated && !old.notes.length);
    const blocked = await graph({ blockedIds: ['derived-1-7'] });
    assert.deepEqual(blocked.notes.map(item => item.id), [index(98)]);
    assert.ok(!blocked.writes.length && !blocked.citations.length);
    await assert.rejects(graph({ blockedIds: ['duplicate', 'duplicate'] }), denied);
    await assert.rejects(graph({ blockedIds: Array.from({ length: 16385 }, (_, i) => 'event' + i) }), denied);
    await assert.rejects(graph({ references: Array(129).fill(references[0]) }), denied);
    await session.close();
    const changed = new DatabaseSync(file);
    try {
      changed.prepare('INSERT INTO tombstones(kind,id,created_at) VALUES(?,?,?)').run('event', 'derived-33-0', now);
    } finally { changed.close(); }
    session = start(domain);
    const local = await graph();
    assert.deepEqual(local.notes.map(item => item.id), [index(98)]);
    return { denseNotes: full.notes.length, denseEdges: full.dependencies.length, denseMs: elapsed, denseWarmMs, transitiveBlock: true };
  } finally { await session.close(); }
}

async function verify({ home, start }) {
  const domain = path.join(home, hash(JSON.stringify([scope.companionId, scope.securityDomainId])));
  fs.mkdirSync(domain);
  fs.copyFileSync(path.join(home, 'config.json'), path.join(domain, 'config.json'));
  let session = start(domain);
  const request = (operation, payload = {}) => session.request(operation, payload, { timeoutMs: 120000 });
  const graph = (payload = {}) => request('bot.messageMemory', { requestId, scope, ...payload });
  const history = [{ role: 'system', content: '[[Companion日记本]]' }, { role: 'user', content: query }];
  try {
    const ids = [];
    for (const [i, [text, tags]] of notes.entries()) {
      const receipt = await request('bot.remember', {
        sourceEventId: 'source-' + i, sourceRootEventId: i === 2 ? requestId : 'source-' + i,
        sourceMessageIds: ['message-' + i], ...(i === 2 && { derivedNoteIds: [ids[0]] }),
        content: '[09:' + (i + 1) + '0:00]\n' + text, tags, hostAuthor: '记录员',
      });
      ids.push(receipt.id);
    }
    await request('sync');
    for (const id of ids) await request('bot.sync', { id });
    const original = await graph();
    assert.equal(original.status, 'unavailable');
    assert.ok(original.writes.some(row => row.kind === 'remember' && row.id === ids[2]));
    assert.ok(original.dependencies.some(edge => edge.kind === 'read' && edge.parentId === ids[0] && edge.childId === ids[2]));
    const job = await request('invoke', { target: 'knowledge', method: 'requestActiveFullTraining', args: [{}] });
    const deadline = Date.now() + 120000;
    for (;;) {
      const task = await request('invoke', { target: 'training', method: 'getTrainingStatus', args: [] });
      if (task.taskId === job.taskId && task.finishedAt) { assert.equal(task.status, 'completed'); break; }
      assert.ok(Date.now() < deadline); await delay(250);
    }
    const raw = await request('preprocess', { messages: history, options: { folding: false } });
    const search = { query, diaries: ['Companion'], k: 3, engine: 'rivermemo', fallback: 'none' };
    const baseline = await request('retrieve', search);
    const annotated = await request('retrieve', { ...search, turnReferences: true });
    assert.ok(annotated.results.length && annotated.results.every(item => ids.includes(item.noteId) &&
      /^[a-f0-9]{32}$/u.test(item.checksum)));
    assert.deepEqual(annotated.results, baseline.results.map((item, i) => ({
      ...item, noteId: annotated.results[i].noteId, checksum: annotated.results[i].checksum,
    })));
    // Old search receipts have a numeric chunk id and no managed diary id.
    // Never accept a reused id, a newer revision or a withdrawn source.
    const hit = annotated.results[0];
    const proof = { chunkId: hit.chunkId ?? hit.id, at: Date.now(),
      digest: hash(JSON.stringify([hit.fileId, hit.sourceFile.replaceAll('\\', '/'), hit.text])) };
    const legacy = (chunks, blockedIds = []) => graph({ requestId: 'legacy-search', blockedIds, chunks });
    const recovered = await legacy([proof, { ...proof, digest: hash('wrong') }, { ...proof, at: 1 }]);
    assert.deepEqual(recovered.verifiedChunks, [{ index: 0, id: hit.noteId, checksum: hit.checksum }]);
    assert.equal(recovered.truncated, true);
    assert.equal((await legacy([proof], [hit.noteId])).verifiedChunks, undefined);
    await assert.rejects(legacy([{ ...proof, path: hit.sourceFile }]), denied);
    const events = raw.events, messages = [{ role: 'system', content: 'NEVER_ECHO_SYSTEM' }, { role: 'user', content: 'NEVER_ECHO_ONE_RING' }];
    const projection = buildBotMemoryCitations({ requestId, messages, events, injectedHistory: [
      { index: 1, timeline: { timestamp: '2026-12-10 11:22:33' } },
    ] });
    const thread = await request('bot.thread', { query });
    assert.ok(thread.results.length && thread.results.every(hit =>
      Number.isSafeInteger(hit.probeOrder) && hit.probeOrder > 0 && hit.probeOrder <= 64));
    assert.equal(new Set(thread.results.map(hit => hit.probeOrder)).size, thread.results.length);
    assert.ok(thread.results.some(hit => hit.id === ids[1] && hit.parentNoteId === ids[0]),
      'The park inspiration should be reached through the shared title 《蓝色小岛》.');
    for (const hit of thread.results) if (hit.parentNoteId) {
      assert.notEqual(hit.parentNoteId, hit.id);
      assert.ok(thread.results.some(parent => parent.id === hit.parentNoteId && parent.probeOrder < hit.probeOrder));
    }
    const modelThread = projectMemoryThread(requestId, thread, projection);
    assert.doesNotMatch(modelThread.content, /probeOrder|parentNoteId/u);
    const windows = await request('bot.diary.windows', { keywords: ['蓝色小岛'], limit: 3 });
    projectDiaryWindows(requestId, projection, ['蓝色小岛'], [], windows.items, false);
    const forged = { ...projection.citations.find(item => item.origin === 'vcp-rag-result'), text: 'NEVER_ECHO_UNVERIFIED' };
    const prepared = { scope, requestId, events, messages, metadata: {}, inputHash: hash('prompt'), status: 'ready',
      sourceMessageIds: ['message-0', 'message-2'], nativeContext: 'NEVER_ECHO_CONTEXT',
      citations: [...projection.citations, forged], evidenceCoverage: projection.coverage };
    const admission = await request('bot.prepared.put', { id: requestId, prepared });
    assert.deepEqual(JSON.parse(admission.prepared), JSON.parse(JSON.stringify(prepared)));
    const active = await graph();
    assert.equal(active.status, 'ready');
    assert.ok(active.truncated);
    assert.equal(active.context.history, 1);
    assert.deepEqual(active.context.historyProofs, [hash(JSON.stringify(['user', 'NEVER_ECHO_ONE_RING']))]);
    assert.equal(active.context.system, 1);
    assert.equal(active.context.systemKind, 'snapshot');
    assert.equal(active.context.passiveCount, projection.coverage.ragResults);
    assert.equal(active.context.thread.count, thread.results.length);
    assert.equal(active.context.windowsCount, projection.coverage.diaryWindows.count);
    assert.equal(active.context.thread.status, thread.thread.status);
    assert.ok(active.citations.some(item => item.origin === 'vcp-rag-result' && item.rank && Number.isFinite(item.score)));
    assert.ok(active.citations.some(item => item.origin === 'vcp-memory-thread'));
    const route = item => [item.noteId ?? item.id, item.probeOrder, item.parentNoteId];
    const linked = active.citations.filter(item => item.origin === 'vcp-memory-thread');
    assert.deepEqual(linked.map(route), thread.results.map(route));
    assert.ok(active.citations.some(item => item.origin === 'vcp-diary-window'));
    assert.ok(active.citations.every(item => item.excerpt && active.notes.some(note => note.id === item.noteId)));
    assert.ok(active.notes.every(note => note.sourceEventIds.length && note.sourceMessageIds.length));
    assert.ok(active.notes.find(note => note.id === ids[2]).sourceMessageIds.includes('message-0'));
    assert.doesNotMatch(JSON.stringify(active), /NEVER_ECHO|messageEvidence|fullPath|sourceFile|\.txt|\.md|nativeContext|vector|plan_json/u);
    const completion = { recorded: true, completed: true };
    assert.deepEqual(await request('bot.prepared.complete', { id: requestId, completion }), completion);
    const saved = await request('bot.prepared.get', { id: requestId });
    assert.equal(saved.prepared, null);
    assert.deepEqual(JSON.parse(saved.completion), completion);
    await session.close();
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(domain, 'bot-adapter.sqlite'), { readOnly: true });
    try {
      const frozen = db.prepare('SELECT completion FROM requests WHERE id=?').get(requestId).completion;
      assert.match(frozen, /messageEvidence/u);
      assert.doesNotMatch(frozen, /NEVER_ECHO|蓝色小岛|游戏|古堡|蝴蝶|\.txt|sourceFile|fullPath|nativeContext/u);
      assert.ok(Buffer.byteLength(frozen) < 32768);
    } finally { db.close(); }
    session = start(domain);
    assert.deepEqual(await graph(), active);
    for (const parent of new Set(linked.map(item => item.parentNoteId).filter(Boolean))) {
      const hidden = await graph({ blockedIds: [parent] });
      assert.ok(hidden.truncated && hidden.notes.every(item => item.id !== parent));
      assert.ok(hidden.citations.every(item => item.parentNoteId !== parent));
    }
    for (const key of Object.keys(scope)) await assert.rejects(graph({ scope: { ...scope, [key]: 'outside' } }), denied);
    await assert.rejects(graph({ references: [{ id: '../outside' }] }), denied);
    await assert.rejects(graph({ references: Array(51).fill({ id: ids[0] }) }), denied);
    const only = { requestId: 'legacy-tool' };
    const current = await graph({ ...only, references: [{ id: ids[1] }] });
    assert.equal(current.notes[0].id, ids[1]);
    const stale = await graph({ ...only, references: [{ id: ids[1], checksum: 'f'.repeat(32) }] });
    assert.ok(stale.truncated && !stale.notes.length);

    // Updating a note between preparation and completion must not retarget
    // even a quote that happens to survive unchanged in the new version.
    const other = 'window-turn', windowQuote = {
      id: 'host-memory-' + hash(other).slice(0, 24) + '-window-0',
      origin: 'vcp-diary-window', source: ids[1], requestId: other, text: '公园',
    };
    await request('bot.prepared.put', { id: other, prepared: { ...prepared, requestId: other,
      sourceMessageIds: ['message-1'], citations: [windowQuote] } });
    assert.equal((await graph({ requestId: other })).citations.length, 1);
    await request('bot.update', { id: ids[1], expectedChecksum: current.notes[0].checksum, content: '公园已经关闭。',
      tags: '公园', operationId: 'park-call', sourceEventId: 'park-call', sourceRootEventId: 'park-turn',
      sourceMessageIds: ['message-park'] });
    await request('bot.prepared.complete', { id: other, completion });
    assert.equal((await graph({ requestId: other })).citations.length, 0);
    const before = active.notes.find(note => note.id === ids[0]);
    await request('bot.update', { id: ids[0], expectedChecksum: before.checksum, content: '新的开发里程碑。',
      tags: '游戏, 开发', operationId: 'update-call', sourceEventId: 'update-call', sourceRootEventId: 'update-turn',
      sourceMessageIds: ['message-update'] });
    const changed = await graph();
    assert.ok(!changed.citations.some(ref => ref.noteId === ids[0]));
    assert.ok(!changed.citations.some(ref => ref.parentNoteId === ids[0] || ref.parentNoteId === ids[1]));
    assert.doesNotMatch(JSON.stringify(changed), /昨晚已完成测试/u);
    assert.ok((await graph({ requestId: 'update-turn' })).writes.some(item => item.kind === 'update'));

    const sources = [];
    for (let i = 0; i < 2; i++) {
      const created = await request('bot.remember', { sourceEventId: 'archive-' + i, sourceMessageIds: ['source-archive-' + i],
        content: '游戏原画第' + (i + 1) + '稿。', tags: '游戏, 原画' });
      sources.push({ id: created.id, expectedChecksum: created.checksum });
    }
    const independent = await request('bot.remember', { sourceEventId: 'separate-note', sourceMessageIds: ['separate-note-message'],
      content: '周末观鸟，池塘里有白鹭。', tags: '观鸟, 白鹭' });
    await request('sync');
    for (const source of [...sources, independent]) await request('bot.sync', { id: source.id });
    const separate = 'independent-turn';
    const independentQuote = { ...windowQuote, id: 'host-memory-' + hash(separate).slice(0, 24) + '-window-0',
      source: independent.id, text: '白鹭', requestId: separate };
    await request('bot.prepared.put', { id: separate, prepared: { ...prepared, requestId: separate,
      sourceMessageIds: ['independent-message'], citations: [independentQuote] } });
    await request('bot.prepared.complete', { id: separate, completion });
    const preserved = await graph({ requestId: separate });
    assert.equal(preserved.citations.length, 1);
    assert.equal(preserved.citations[0].noteId, independent.id);
    await request('bot.organize', { sources, operationId: 'organize-call', sourceEventId: 'organize-call',
      sourceRootEventId: 'organize-turn', sourceMessageIds: ['message-merge'], content: '游戏原画共两稿。', tags: '游戏, 原画' });
    const merged = await graph({ requestId: 'organize-turn' });
    assert.ok(merged.writes.some(item => item.kind === 'organize'));
    assert.equal(merged.dependencies.filter(item => item.kind === 'organize').length, 2);
    assert.equal(merged.notes.filter(note => note.archived).length, 2);

    await request('bot.sources.withdraw', { companionId: scope.companionId, sourceEventIds: ['source-0'] });
    await session.close();
    session = start(domain);
    // The derived note linked to the main event is withdrawn recursively.
    await assert.rejects(graph(), denied);
    const withdrawn = await graph({ requestId: other });
    assert.ok(!withdrawn.citations.length && !withdrawn.notes.length && !withdrawn.writes.length);
    assert.equal(withdrawn.status, 'unavailable');
    // A different turn can still prove its own citation after withdrawal and restart.
    const verified = await graph({ requestId: separate });
    assert.equal(verified.status, 'ready');
    assert.deepEqual(verified.context, { history: 0, system: 0 });
    assert.deepEqual(verified.citations, preserved.citations);
    assert.deepEqual(verified.notes, preserved.notes);
    await assert.rejects(graph({ requestId: 'source-0' }), denied);
    await session.close();
    const scale = await verifyLarge({ home, start });
    console.log(JSON.stringify({ messageMemory: 'verified', citations: active.citations.length, ...scale,
      threadOrders: linked.map(hit => hit.probeOrder), threadEdges: linked.filter(hit => hit.parentNoteId).length,
      annotated: annotated.results.length,
      notes: active.notes.length, dependencies: active.dependencies.length, completion: true, withdrawal: true }));
  } finally { await session.close(); }
}
verifyProbeOrder().then(() => withIndexedMemory([], verify, { managed: true, automaticTraining: true }))
  .catch(error => { console.error(error); process.exitCode = 1; });
