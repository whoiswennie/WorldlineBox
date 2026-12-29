'use strict';
const assert = require('node:assert/strict');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const { notes, queries: questions } = require('../tests/fixtures/vcp-recall-benchmark.json');
const fixture = notes.map((n, i) => ['Companion', '[09:00:' + String(i).padStart(2, '0') + ']\n' + n.content, n.tags.join(', ')]);
process.env.WORLDLINEBOX_VCP_COMPANION_ID = 'geometry-synthetic-owner';
async function verify() {
await withIndexedMemory(fixture, async ({ start, queryModelCalls }) => {
  const session = start();
  try {
    const run = (query, args = {}) => session.request('bot.riverFix', { command: 'Geometry', query, ...args }, { timeoutMs: 120000 });
    await assert.rejects(run(' '), /RF_INVALID_QUERY/u);
    await assert.rejects(run('abc', { folder: 'Elsewhere' }), /RF_INVALID_QUERY/u);
    await assert.rejects(run('[音乐检索]abc'), /RF_INVALID_QUERY/u);
    await assert.rejects(run('abc', { fromTag: 'a→b' }), /RF_INVALID_QUERY/u);
    const calls = queryModelCalls();
    let pairs = 0;
    for (const q of [questions[0].query, questions[5].query, questions[11].query]) {
      const { command, geometry: g } = await run(q);
      assert.equal(command, 'Geometry');
      assert.doesNotMatch(JSON.stringify(g), /"(vector|vectors|path|sourceFile|dbPath|sourceEventId|sourceMessageIds|manifest)":/u);
      const counts = [0,1,2,3].map(lane => g.rows.filter(r => r.tracks[lane]).length);
      const edges = g.rows.flatMap(r => r.edges);
      console.log(JSON.stringify({ algorithm: g.algorithm, size: g.rows.length, counts, pairs: g.pairs, sampled: edges.length,
        projected: edges.filter(e => e.axes).length, unavailable: g.unavailable, scored: g.rows.filter(r => Number.isFinite(r.genusGate)).length }));
      assert.ok(g.rows.length && g.rows.length <= 64 && counts.every(n => n > 0));
      for (const row of g.rows) {
        assert.match(row.id, /^[a-f0-9]{64}$/u);
        assert.match(row.checksum, /^[a-f0-9]{32}$/u);
        assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/u);
        assert.ok(row.excerpt && notes.some(n => row.excerpt.includes(n.content)));
        assert.ok(row.tracks.every(t => !t || Number.isFinite(t.score) && t.rank > 0));
      }
      assert.ok(edges.every(e => e.from !== e.to && Number.isFinite(e.distance)));
      if (!pairs && edges.length) {
        const { from, to } = edges[0];
        const { geometry: filtered } = await run(q, { fromTag: from, toTag: to });
        assert.equal(filtered.pairs, 1);
        assert.ok(filtered.rows.flatMap(r => r.edges).every(e => e.from === from && e.to === to));
        const { geometry: unknown } = await run(q, { fromTag: '未曾出现的源标签' });
        assert.equal(unknown.pairs, 0);
      }
      pairs += edges.length;
    }
    assert.ok(queryModelCalls() > calls && pairs > 0);
  } finally { await session.close(); }
}, { managed: true });
// A more specific tag supersedes the generic parent. Ordinary queries do
// not always have a limiting axis, so check the native preview data here.
await withIndexedMemory([
  ['Companion', '[09:00:00]\n今天要整理关于游戏的最新资料。', '游戏, 项目, 游戏引擎, 游戏世界观, 游戏经济系统, 游戏音效设计, 游戏排行榜'],
  ['Companion', '[09:00:01]\n关于游戏引擎的计划。', '关卡设计, 工作, 项目'],
  ['Companion', '[09:00:02]\n关卡设计的工作进度汇报。', '工作, 进度, 项目'],
], async ({ start }) => {
  const session = start();
  try {
    const { geometry: g } = await session.request('bot.riverFix', { command: 'Geometry', query: '游戏音效设计' }, { timeoutMs: 120000 });
    console.log(JSON.stringify({ sample: 'game', algorithm: g.algorithm, cap: g.mixingCap, confidence: g.confidence,
      rows: g.rows.map(r => ({ score: r.queryScore, genus: r.genusGate, differentia: r.differentia, axes: r.edges.filter(e => e.axes).length })) }));
    assert.match(g.algorithm, /omega-v6/u);
    assert.ok(g.rows.some(r => Number.isFinite(r.genusGate) && r.edges.some(e => e.axes?.length)));
  } finally { await session.close(); }
}, { managed: true });
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
