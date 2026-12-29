'use strict';
// Run after stage-bot-memory.mjs. Only disposable journals, the bundled
// embedding server and the upstream native worker participate in this check.
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');

process.env.WORLDLINEBOX_VCP_COMPANION_ID = 'river-status-synthetic';
// Use the upstream scheduler with a shorter quiet interval in this fixture.
process.env.TAGMEMO_MATRIX_REBUILD_QUIET_MS = '4500';
const games = [
  ['Companion', '[09:00:00]\n今天要整理关于游戏的最新资料。', '游戏, 项目, 游戏引擎, 游戏世界观, 游戏经济系统, 游戏音效设计, 游戏排行榜'],
  ['Companion', '[09:00:01]\n关于游戏引擎的计划。', '关卡设计, 工作, 项目'],
  ['Companion', '[09:00:02]\n关卡设计的工作进度汇报。', '工作, 进度, 项目'],
];
const query = '游戏音效设计', controlQuery = '如何给窗台上的薄荷浇水？';

function journal(start) {
  let worker = start();
  const call = (name, args) => worker.request(name, args, { timeoutMs: 120000 });
  const run = (command, args = {}) => call('bot.riverFix', { command, ...args });
  const status = () => run('Status');
  const task = () => call('invoke', { target: 'training', method: 'getTrainingStatus' });
  async function finished(type) {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const current = await task();
      if (current.type === type && current.finishedAt) return current;
      await delay(250);
    }
    throw Error('Timed out waiting for ' + type);
  }
  return { call, run, status, finished,
    async write(id, content, tags) {
      const note = await call('bot.remember', { sourceEventId: id, sourceMessageIds: [id + '-msg'], hostAuthor: '记录员', content, tags });
      assert.equal((await call('bot.sync', { id: note.id })).receipts[0].state, 'indexed');
    },
    retrieve: (query, fallback) => call('retrieve', { query, diaries: ['Companion'], k: 3, fallback, managedSources: true }),
    passive: query => call('preprocess', { messages: [{ role: 'system', content: '[[Companion日记本::Group::Time::RiverMemo]]' },
      { role: 'user', content: query }], options: { folding: false, sync: false } }),
    semantic: query => call('search', { query, options: { folder: 'Companion', sync: false, k: 3 } }),
    async restart() { await worker.close(); worker = start(); }, close: () => worker.close() };
}

async function sparse({ start }) {
  const j = journal(start), question = '青鹭湾集合地点';
  try {
    await j.write('first', '青鹭湾集合地点已确定在南门。', '青鹭湾');
    const initial = await j.status();
    assert.deepEqual(initial.index, { saved: 1, indexed: 1, chunks: 1, vectorChunks: 1, vectorReady: true, waitingForTags: true });
    assert.equal(initial.training.graphReady, false);
    const check = async () => {
      const response = await j.retrieve(question, 'knn');
      assert.equal(response.meta.engine, 'knn');
      assert.equal(response.meta.riverMemoUsed, false);
      assert.equal(response.meta.nativeJointQueryUsed, false);
      assert.equal(response.meta.fallbackReason, 'insufficient-joint-coverage');
      assert.ok(response.results.some(hit => hit.sourceEventId === 'first'));
      await assert.rejects(j.retrieve(question, 'none'), { code: 'MEMORY_JOINT_QUERY_UNAVAILABLE' });
      const passive = await j.passive(question);
      assert.match(passive.messages[0].content, /南门/u);
      for (const read of [passive, await j.semantic(question)]) {
        assert.equal(read.retrieval?.engine, 'knn', JSON.stringify(read.retrieval));
        assert.equal(read.retrieval.degraded, true);
        assert.equal(read.retrieval.fallbackReason, 'insufficient-joint-coverage');
      }
    };
    await check();
    await j.write('second', '上次说的集合地最近改成了北门。', '青鹭湾');
    await j.write('third', '白塔书店正在装修，星期天不开放。', '白塔书店');
    await assert.rejects(j.run('Train', { generation: 0, confirm: true }), /RF_NEED_COOCCURRENCE/u);
    // Exercise the lower-level native command even though the workbench
    // already knows this corpus lacks a co-occurrence.
    await j.call('invoke', { target: 'knowledge', method: 'requestActiveFullTraining', args: [{}] });
    assert.equal((await j.finished('active-full-training')).status, 'failed');
    const failed = await j.status();
    assert.equal(failed.training.lastFailure.failedPhase, 'warped-tags');
    assert.equal(failed.training.lastFailure.reason, 'insufficient-joint-coverage');
    await j.restart();
    const restored = await j.status();
    assert.equal(restored.training.status, 'idle');
    assert.equal(restored.training.graphReady, false);
    assert.deepEqual(restored.training.lastFailure, failed.training.lastFailure);
    await check();
    console.log('Sparse graph, fallback, strict refusal and persisted training failure verified.');
  } finally { await j.close(); }
}

async function rebuild({ start }) {
  const j = journal(start);
  const top = async () => (await j.retrieve(query, 'none')).results[0].sourceEventId;
  try {
    const initial = await j.status();
    assert.equal(initial.training.graphReady, true);
    for (const read of [await j.passive(query), await j.semantic(query)]) {
      assert.equal(read.retrieval?.engine, 'rivermemo', JSON.stringify(read.retrieval));
      assert.equal(read.retrieval.degraded, false);
      assert.equal(read.retrieval.graph, initial.training.graph);
    }
    assert.equal(await top(), 'sample-1');
    await j.run('Write', { path: '游戏开发.md', text: ['Title: 游戏开发', 'Reason: 工作进度属于游戏项目，与音效无关',
      'Link: 工作 → 游戏 [1.5]', 'Link: 工作 → 游戏音效设计 [-1]', 'Link: 工作 → 巨人岛 [1]', 'Link: 从未出现的地名 → 游戏'].join('\n') });
    const fresh = () => j.run('Refresh', { fill: true });
    const decision = ({ candidate, generation }) => ({ candidate, generation, confirm: true });
    const preview = await fresh();
    const compared = await j.run('Compare', { candidate: preview.candidate, query });
    const gated = compared.hits.find(hit => hit.oldRank === 1);
    assert.equal(gated.genusGate, 0);
    const gate = async () => (await j.run('Geometry', { query })).geometry.rows.find(hit => hit.chunkId === gated.chunkId).genusGate;
    assert.equal((await j.run('Apply', decision(preview))).generation, 1);
    const live = await j.status();
    assert.ok(live.release.loaded && live.release.validatedAt && live.release.query === query);
    assert.equal(await top(), 'sample-0');
    assert.equal(await gate(), 0);
    const old = await fresh();
    await j.run('Compare', { candidate: old.candidate, query });
    await j.write('update', '冬季的苇塘调查改用远摄镜头，先去西坡领取三脚架。', '苇塘,调查,西坡,三脚架,远摄镜头,冬季');
    assert.equal((await j.finished('threshold-rebuild')).status, 'completed');
    await assert.rejects(j.run('Apply', decision(old)), /RF_REFRESH_STALE/u);
    const stale = await j.status();
    assert.equal(stale.generation, 1);
    assert.equal(stale.release.loaded, false);
    assert.equal(stale.baseMismatch, true);
    assert.notEqual(stale.training.graph, stale.release.graph);
    assert.equal(stale.release.graph, initial.training.graph);
    assert.equal(stale.release.validatedAt, live.release.validatedAt);
    assert.deepEqual(stale.files, live.files);
    await j.restart();
    assert.deepEqual((await j.status()).release, stale.release);
    assert.equal(await top(), 'sample-1');
    assert.equal(await gate(), 1);
    await assert.rejects(j.run('Apply', decision(old)), /RF_REFRESH_REQUIRED/u);
    const next = await fresh(), candidate = next.candidate;
    await assert.rejects(j.run('Compare', { query, candidate }), /RF_CONTROL_REQUIRED/u);
    await assert.rejects(j.run('Compare', { query: '其他问题', controlQuery, candidate }), /RF_ORIGINAL_REQUIRED/u);
    await assert.rejects(j.run('Apply', decision(next)), /RF_VALIDATION_REQUIRED/u);
    const second = await j.run('Compare', { query, controlQuery, candidate });
    assert.ok(second.control.hits.length && second.hits.length && second.canApply);
    assert.equal((await j.status()).generation, 1);
    await assert.rejects(j.run('Apply', { ...decision(next), confirm: false }), /RF_APPROVAL_REQUIRED/u);
    assert.equal((await j.run('Apply', decision(next))).generation, 2);
    assert.ok((await j.status()).release.loaded);
    assert.equal(await top(), 'sample-0');
    assert.equal(await gate(), 0);
    // The trusted host rotates this binding on an authorization change.
    // A stale ticket cannot publish and the question must not reappear if
    // an old client reconnects later. Timestamps and drafts remain useful.
    const pending = await fresh();
    await j.run('Compare', { candidate: pending.candidate, query });
    const changedOwner = { ownerRevision: 'a'.repeat(64) };
    const secured = await j.run('Status', changedOwner);
    assert.ok(secured.release.validatedAt && !secured.release.query);
    await assert.rejects(j.run('Apply', { ...decision(pending), ...changedOwner }), /RF_REFRESH_REQUIRED/u);
    assert.equal((await j.status()).release.query, undefined);
    assert.equal((await j.run('Revoke', { candidate, generation: 2, confirm: true })).generation, 3);
    assert.equal((await j.status()).release, undefined);
    assert.equal(await top(), 'sample-1');
    assert.equal(await gate(), 1);
    // Exercise both the first creation and subsequent increment of the
    // withdrawal revision. The test event has no journal dependencies.
    for (const source of ['privacy-1', 'privacy-2']) {
      const test = await fresh();
      await j.run('Compare', { candidate: test.candidate, query });
      await j.run('Apply', decision(test));
      assert.equal((await j.status()).release.query, query);
      const withdrawn = await j.call('bot.sources.withdraw', { companionId: process.env.WORLDLINEBOX_VCP_COMPANION_ID,
        sourceEventIds: [source], sourceMessageIds: [] });
      assert.equal(withdrawn.withdrawn, true);
      assert.equal((await j.status()).release.query, undefined);
    }
    console.log('Rebuild, stale ticket, restart, controlled revalidation, republish and revocation verified against native ranks and gates.');
  } finally { await j.close(); }
}

withIndexedMemory([], sparse, { managed: true, automaticTraining: true })
  .then(() => withIndexedMemory(games, rebuild, { managed: true }))
  .catch(error => { console.error(error); process.exitCode = 1; });
