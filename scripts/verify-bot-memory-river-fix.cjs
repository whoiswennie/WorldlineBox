'use strict';

// Run after stage-bot-memory.mjs. This uses a fresh synthetic journal, the
// shipped embedding server, and the unmodified Win32 RiverFix implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const corpus = [
  { content: '今天要整理关于游戏的最新资料。', tags: ['游戏', '项目', '游戏引擎', '游戏世界观', '游戏经济系统', '游戏音效设计', '游戏排行榜'] },
  { content: '关于游戏引擎的计划。', tags: ['关卡设计', '工作', '项目'] },
  { content: '关卡设计的工作进度汇报。', tags: ['工作', '进度', '项目'] },
];
const fixture = corpus.map((note, i) => ['Companion',
  '[09:00:' + String(i).padStart(2, '0') + ']\n' + note.content, note.tags.join(', ')]);
const file = '游戏开发.md';
const query = '游戏音效设计';
const draft = [
  'Title: 游戏开发', 'Reason: 工作进度属于游戏项目，与音效无关',
  'Link: 工作 → 游戏 [1.25]', 'Link: 工作 → 游戏音效设计 [-1]',
  'Link: 工作 → 巨人岛 [1]', 'Link: 从未出现的地名 → 游戏',
].join('\n');

function misplaceFixtureTag(home) {
  // Only damage a disposable, closed fixture index. This leaves all real
  // journal files, their checksums and their managed ownership intact.
  assert.match(path.basename(home), /^worldline-vcp5-acceptance-/u);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'VectorStore', 'knowledge_base.sqlite'));
  try {
    assert.equal(db.prepare('UPDATE file_tags SET position=90 WHERE rowid=(SELECT min(rowid) FROM file_tags)').run().changes, 1);
    assert.equal(db.prepare("INSERT INTO tags(name, vector) SELECT '未关联的测试标签', vector FROM tags WHERE vector IS NOT NULL LIMIT 1").run().changes, 1);
  } finally { db.close(); }
}

async function verify({ home, start, queryModelCalls }) {
  let session = start();
  const disk = path.join(home, 'dailynote', 'RiverFix', file);
  async function run(command, args = {}) {
    const result = await session.request('bot.riverFix', { command, ...args }, { timeoutMs: 120000 });
    assert.equal(result.command, command);
    const data = JSON.stringify(result, function (key, value) {
      if (key === 'vectors') assert.ok(this === result.diff && Number.isSafeInteger(value));
      return value;
    });
    assert.doesNotMatch(data, /"(ticket|vector|baseSig|artifactSig|sourceFile|dbPath|rootPath|modelSig|sourceMessageIds|sourceEventId|manifest)":/u);
    assert.ok(!data.includes(JSON.stringify(home).slice(1, -1)));
    return result;
  }
  async function recall() {
    const result = await session.request('retrieve', { query, diaries: ['Companion'], k: 3,
      engine: 'rivermemo', fallback: 'none', managedSources: true });
    assert.equal(result.meta.riverMemoUsed, true);
    return result.results.map(hit => ({ source: hit.sourceEventId, score: hit.score }));
  }
  try {
    const initial = await run('Status');
    assert.equal(initial.generation, 0);
    assert.ok(['idle', 'queued', 'running', 'completed'].includes(initial.training.status));
    assert.equal(initial.training.compatible, true);
    assert.ok(initial.training.nodes > 0 && initial.training.edges > 0);
    assert.match(initial.training.graph, /^[a-f0-9]{12}$/u);
    assert.deepEqual(initial.diff, { added: 0, removed: 0, changed: 0, vectors: 0 });
    assert.ok(initial.tags.includes('游戏'));
    assert.deepEqual(initial.files, []);
    assert.deepEqual((await run('List')).files, []);
    const clean = (await run('Scan')).scan;
    assert.deepEqual(clean, { scanned: 3, total: 3, affected: 0, added: 0, removed: 0,
      positions: 0, vectorsAdded: 0, vectorsRemoved: 0, orphans: 0, missing: 0, ignored: 0 });
    await assert.rejects(run('Scan', { folder: 'Other' }), /RF_ARGUMENT/u);
    await assert.rejects(run('Repair', { confirm: true, token: 'f'.repeat(64) }), /RF_PREVIEW_STALE/u);
    await assert.rejects(run('Write', { path: '../Companion/unsafe.md', text: draft }), /RF_INVALID_PATH/u);
    await assert.rejects(run('Write', { path: file, text: 'Title: 非法\nLink: a → b [3]' }), /RF_INVALID_LINE/u);
    await assert.rejects(run('Status', { folder: 'Other' }), /RF_ARGUMENT/u);
    await assert.rejects(run('Search', { folder: 'Other' }), /RF_UNKNOWN_COMMAND/u);
    const created = await run('Write', { path: file, text: draft });
    assert.equal(created.staged, true);
    assert.equal(fs.readFileSync(disk, 'utf8'), draft);
    await assert.rejects(run('Write', { path: file, text: draft }), /RF_FILE_CONFLICT/u);
    const text = draft.replace('1.25', '1.5');
    const edited = await run('Edit', { path: file, text, expectedHash: created.hash });
    assert.equal(edited.staged, true);
    assert.ok(edited.revision > created.revision && edited.hash !== created.hash);
    await assert.rejects(run('Edit', { path: file, text: draft, expectedHash: created.hash }), /RF_FILE_CONFLICT/u);
    assert.equal((await run('Read', { path: file })).text, text);
    assert.deepEqual((await run('List')).files, [{ path: file, hash: edited.hash }]);
    const pending = await run('Refresh');
    assert.ok(!pending.ready && pending.missing > 0 && pending.dormant === 1, JSON.stringify(pending));
    const preview = await run('Refresh', { fill: true });
    assert.equal(preview.ready, true, JSON.stringify(preview));
    assert.ok(preview.expires > Date.now() && preview.generation === 0 && preview.edges === 3);
    const { candidate, generation } = preview;
    const approve = { candidate, generation, confirm: true };
    await assert.rejects(run('Apply', approve), /RF_VALIDATION_REQUIRED/u);
    await assert.rejects(run('Apply', { ...approve, ticket: 'forged' }), /RF_ARGUMENT/u);
    await assert.rejects(run('Compare', { candidate, query, folder: 'Other' }), /RF_ARGUMENT/u);
    await assert.rejects(run('Compare', { candidate, query: '[音乐检索]跨库' }), /RF_SCOPE_REQUIRED/u);
    // A broad question can legitimately produce no gate or score change.
    const general = await run('Compare', { candidate, query: '游戏世界观' });
    assert.ok(general.hits.every(hit => hit.witnesses === 0 && hit.score === hit.oldScore));
    await session.close();
    session = start();
    await assert.rejects(run('Apply', approve), /RF_REFRESH_REQUIRED/u);
    assert.equal((await run('Refresh')).candidate, candidate);
    const calls = queryModelCalls();
    const comparison = await run('Compare', { candidate, query });
    assert.ok(queryModelCalls() > calls, 'Expected a real query embedding');
    assert.deepEqual(comparison.checked, ['Probe', 'Search']);
    assert.equal(comparison.canApply, true);
    assert.equal(comparison.candidate, candidate);
    assert.ok(comparison.total >= comparison.hits.length && comparison.hits.length > 0);
    for (const hit of comparison.hits) {
      const source = await session.request('bot.note.read', { id: hit.noteId });
      assert.ok(source.checksum && source.checksum === hit.checksum && source.indexState === 'indexed');
    }
    assert.ok(comparison.hits.every(row => [row.score, row.oldScore, row.rank, row.oldRank].every(Number.isFinite)
      && corpus.some(note => row.text.includes(note.content)) && /^\d{4}-\d{2}-\d{2}$/u.test(row.diaryDate)));
    assert.ok(comparison.hits.some(row => row.witnesses && row.genusGate < row.oldGenusGate && row.score < row.oldScore));
    const before = await run('Status');
    assert.ok(!before.activeCandidate && before.generation === 0 && before.active === 3 && before.dormant === 1);
    assert.ok(before.diff.added === 3 && before.diff.vectors > 0);
    assert.equal(before.training.graph, initial.training.graph);
    const baseline = await recall();
    await assert.rejects(run('Apply', { ...approve, confirm: false }), /RF_APPROVAL_REQUIRED/u);
    await assert.rejects(run('Apply', { ...approve, generation: 1 }), /RF_GENERATION_CONFLICT/u);
    const published = await run('Apply', approve);
    assert.equal(published.generation, 1);
    assert.equal(published.activeCandidate, candidate);
    await assert.rejects(run('Apply', approve), /RF_REFRESH_REQUIRED/u);
    // Exercise the ordinary Companion retrieval path, outside the lab probe.
    const live = await recall();
    assert.equal(live[0].source, 'sample-0');
    assert.ok(live.some(hit => hit.source !== 'sample-0' &&
      baseline.find(item => item.source === hit.source)?.score > hit.score + 0.01));

    await session.close();
    session = start();
    const restored = await run('Status');
    assert.equal(restored.generation, 1);
    assert.equal(restored.activeCandidate, candidate);
    assert.equal(restored.state, 'consistent');
    assert.deepEqual(restored.diff, initial.diff);
    assert.equal(restored.training.graph, initial.training.graph);
    await assert.rejects(run('Train', { generation: 1, confirm: true }), /RF_ACTIVE_RELEASE/u);
    const fresh = await run('Refresh');
    assert.ok((await run('Compare', { query, candidate: fresh.candidate })).canApply);
    const changed = await run('Edit', { path: file, text: text.replace('1.5', '1.75'), expectedHash: edited.hash });
    assert.ok(changed.staged);
    await assert.rejects(run('Apply', { ...approve, generation: 1, candidate: fresh.candidate }), /RF_REFRESH_REQUIRED/u);
    const staged = await run('Status');
    assert.ok(staged.state === 'pending' && staged.activeCandidate === candidate && staged.generation === 1);
    assert.deepEqual(staged.diff, { added: 0, removed: 0, changed: 1, vectors: 0 });
    await assert.rejects(run('Revoke', approve), /RF_GENERATION_CONFLICT/u);
    await assert.rejects(run('Revoke', { ...approve, generation: 1, candidate: 'a'.repeat(64) }), /RF_REVOKE_MISMATCH/u);
    await assert.rejects(run('Revoke', { ...approve, generation: 1, confirm: false }), /RF_APPROVAL_REQUIRED/u);
    const revoked = await run('Revoke', { ...approve, generation: 1 });
    assert.equal(revoked.generation, 2);
    assert.ok(!(await run('Status')).activeCandidate);
    const reset = await recall();
    assert.equal(reset[0].source, baseline[0].source);
    assert.ok(reset.every(item => Math.abs(item.score - baseline.find(hit => hit.source === item.source)?.score) < 1e-5));

    // A valid, unpublished draft is present throughout the entire rebuild.
    const train = { generation: 2, confirm: true };
    await assert.rejects(run('Train', { ...train, confirm: false }), /RF_APPROVAL_REQUIRED/u);
    await assert.rejects(run('Train', { ...train, reason: 'admin-panel-active-full-training' }), /RF_ARGUMENT/u);
    await assert.rejects(run('Train', { ...train, generation: 1 }), /RF_GENERATION_CONFLICT/u);
    const prior = await run('Refresh', { fill: true });
    assert.ok(prior.ready);
    assert.equal((await run('Train', train)).queued, true);
    await assert.rejects(run('Compare', { candidate: prior.candidate, query }), /RF_REFRESH_REQUIRED/u);
    const deadline = Date.now() + 180000;
    let trained;
    do {
      await delay(200);
      trained = await run('Status');
      assert.ok(Date.now() < deadline && trained.training.status !== 'failed', JSON.stringify(trained.training));
    } while (trained.training.status !== 'completed');
    assert.ok(trained.training.compatible && trained.training.finishedAt && trained.training.attempts >= 1);
    assert.ok(trained.generation === 2 && !trained.activeCandidate);
    assert.deepEqual(trained.files, [{ path: file, hash: changed.hash }]);
    const remove = { path: file, expectedHash: changed.hash, confirm: true };
    await assert.rejects(run('Delete', { ...remove, confirm: false }), /RF_APPROVAL_REQUIRED/u);
    await assert.rejects(run('Delete', { ...remove, expectedHash: created.hash }), /RF_FILE_CONFLICT/u);
    const removed = await run('Delete', remove);
    assert.ok(removed.staged && removed.hash === null && !fs.existsSync(disk));
    assert.deepEqual((await run('List')).files, []);

    await session.close();
    misplaceFixtureTag(home);
    session = start();
    const stale = (await run('Scan')).scan;
    assert.ok(stale.positions === 1 && stale.affected === 1 && stale.orphans === 1 && stale.expires > Date.now());
    assert.match(stale.token, /^[a-f0-9]{64}$/u);
    await session.close();
    session = start();
    await assert.rejects(run('Repair', { confirm: true, token: stale.token }), /RF_PREVIEW_STALE/u);
    const repair = { confirm: true, token: (await run('Scan')).scan.token };
    await assert.rejects(run('Repair', { ...repair, confirm: false }), /RF_APPROVAL_REQUIRED/u);
    await assert.rejects(run('Repair', { ...repair, target: 'riverFix' }), /RF_ARGUMENT/u);
    assert.equal((await run('Repair', repair)).queued, true);
    await assert.rejects(run('Repair', repair), /RF_PREVIEW_STALE/u);
    const repairDeadline = Date.now() + 120000;
    while ((await run('Status')).training?.status !== 'completed') {
      assert.ok(Date.now() < repairDeadline, 'Post-repair rebuild did not finish');
      await delay(250);
    }
    assert.ok((await run('Geometry', { query })).geometry.rows.length);
    assert.deepEqual((await run('Scan')).scan, clean);
    const repaired = await run('Status');
    assert.ok(repaired.generation === 2 && !repaired.activeCandidate);

    // An unmanaged notebook in the same disposable store must fence both
    // store-wide commands instead of silently including its data.
    await session.request('tool', { name: 'DailyNote', args: { command: 'create', maid: '记录员',
      folder: 'Foreign', Date: '2026-12-01', Content: '非受管的合成记录。', Tag: '测试' } });
    await session.request('sync', {}, { timeoutMs: 120000 });
    await assert.rejects(run('Scan'), /RF_SCOPE_REQUIRED/u);
    await assert.rejects(run('Train', train), /RF_SCOPE_REQUIRED/u);
    console.log(JSON.stringify({ riverFix: 'verified', pool: comparison.total, checked: comparison.checked,
      verifiedHits: comparison.hits.length, witnesses: comparison.hits.reduce((n, row) => n + row.witnesses, 0),
      topSource: [baseline[0].source, live[0].source, reset[0].source],
      graphReady: restored.training.compatible, draftChanges: staged.diff.changed,
      trained: trained.training.status, repairedPositions: stale.positions, orphanCleanup: stale.orphans, scoped: true,
      generation: published.generation, revoked: revoked.generation }));
  } finally { await session.close(); }
}

process.env.WORLDLINEBOX_VCP_COMPANION_ID = 'river-fix-synthetic-owner';
withIndexedMemory(fixture, verify, { managed: true }).catch(error => { console.error(error); process.exitCode = 1; });
