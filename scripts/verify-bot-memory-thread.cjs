'use strict';

// End-to-end, offline acceptance of the scoped thread worker. Use the same
// corpus as the top-3 benchmark, report candidate coverage separately.
const assert = require('node:assert/strict');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const { notes, queries } = require('../tests/fixtures/vcp-recall-benchmark.json');
const { asksForMemoryThread } = require('../src/main/companion-bot/memory-thread.ts');
const { setTimeout: delay } = require('node:timers/promises');

const fixture = notes.map((note, i) => ['Companion',
  '[09:00:' + String(i).padStart(2, '0') + ']\n' + note.content, note.tags.join(', ')]);

withIndexedMemory(fixture, async ({ start }) => {
  let session = start();
  const trace = (query, extra) => session.request('bot.thread', { query, ...extra });
  const stats = { questions: 0, allExpected: 0, multiAll: 0, negativeEmpty: 0, candidates: 0, partial: 0, degraded: 0, hybrid: 0 };
  const durations = [], missing = [];
  try {
    await assert.rejects(trace('probe', { diaries: ['another'] }), /Invalid memory thread query/);
    await assert.rejects(trace('probe', { leads: ['1', '2', '3', '4'] }), /Invalid memory thread query/);
    for (const item of queries) {
      const startTime = performance.now();
      const { results, thread } = await trace(item.query);
      durations.push(performance.now() - startTime);
      assert.ok(['complete', 'partial'].includes(thread.status) && thread.review === 'local');
      assert.ok(results.length <= 12 && results.reduce((size, row) => size + row.text.length, 0) <= 12000);
      const found = new Set();
      for (const row of results) {
        const index = Number(row.sourceEventId.split('-')[1]);
        const note = notes[index];
        assert.ok(note && row.text.includes(note.content));
        assert.deepEqual(row.sourceMessageIds, ['message-' + index]);
        assert.match(row.id, /^[a-f0-9]{64}$/);
        assert.match(row.recordedAt, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(!('path' in row) && !('vector' in row));
        found.add(note.id);
      }
      const days = results.map(row => row.recordedAt);
      assert.deepEqual(days, [...days].sort());
      stats.questions++;
      stats.candidates += results.length;
      stats.partial += Number(thread.status === 'partial');
      stats.degraded += Number(thread.degraded);
      stats.hybrid += Number(thread.sparseFiles > 0);
      if (!item.expectedIds.length) stats.negativeEmpty += Number(!results.length);
      else if (item.expectedIds.every(id => found.has(id))) {
        stats.allExpected++;
        stats.multiAll += Number(item.expectedIds.length > 1);
      } else missing.push(item.id);
    }
    durations.sort((a, b) => a - b);
    const percentile = p => Math.round(durations[Math.ceil(durations.length * p) - 1]);
    console.log(JSON.stringify({ ...stats, p50Ms: percentile(.50), p95Ms: percentile(.95), missing }));
    assert.deepEqual(missing, []);
    assert.ok(stats.hybrid > 0, 'No BM25 file candidates reached native RiverMemo');
    assert.equal(stats.negativeEmpty, queries.filter(q => !q.expectedIds.length).length);
    const correction = queries.find(q => q.id === 'q41');
    assert.equal(asksForMemoryThread(correction.query), true);
    await assert.rejects(trace(correction.query, { fromDate: '2026-02-30' }), /Invalid inclusive diary date range/);
    assert.equal((await trace(correction.query, { toDate: '2000-01-01' })).results.length, 0);
    const today = (await trace('今天记录的青鹭湾集合安排')).results[0].recordedAt;
    const dated = await trace(correction.query, { fromDate: today, toDate: today });
    assert.ok(dated.results.some(row => row.sourceEventId === 'sample-1'));
    assert.ok(dated.results.every(row => row.recordedAt === today));
    await session.request('tool', { name: 'SemanticGroupEditor', args: { command: 'UpdateGroups',
      groupname: '地点旧称', groupwords: '霞屿,青鹭湾' } });
    const byAlias = await trace('霞屿那次是怎么安排的？');
    assert.equal(byAlias.thread.relatedNames, 1);
    assert.ok(byAlias.results.some(row => row.sourceEventId === 'sample-1'));
    await session.request('bot.sources.withdraw', { companionId: 'owner', sourceEventIds: ['sample-0'] });
    await session.close();
    session = start();
    const replay = await trace(correction.query, { leads: ['青鹭湾'] });
    assert.ok(replay.results.some(row => row.sourceEventId === 'sample-1'));
    assert.ok(replay.results.every(row => row.sourceEventId !== 'sample-0' && !row.text.includes(notes[0].content)));
    console.log('Verified withdrawal and surviving correction after restart.');
  } finally { await session.close(); }
}, { managed: true }).then(verifyNamedEvents).catch(error => { console.error(error); process.exitCode = 1; });

// Independent diary dates and a homonymous event, including a final change
// which has neither a title nor the original group label.
async function verifyNamedEvents() {
  const records = [
    ['2026-04-04','A1','甲组《灯塔》桌游原定青鹭湾南门集合，下周六做纸面原型试玩。','甲组,灯塔,桌游,南门,青鹭湾,集合,试玩'],
    ['2026-04-05','B1','乙组《灯塔》摄影原定青鹭湾西门集合，下周六拍风景。','乙组,灯塔,摄影,西门,青鹭湾,集合,拍风景'],
    ['2026-04-06','A2','更正甲组《灯塔》桌游试玩的集合地点，从南门改到白塔书店。','甲组,灯塔,桌游,试玩,白塔书店,集合,南门'],
    ['2026-04-07','B2','乙组《灯塔》摄影集合地点从西门改到车站，摄影活动确定改期。','乙组,灯塔,摄影,车站,西门,集合,改期'],
    ['2026-04-08','A3','白塔书店装修，林队确认那场纸面原型试玩最后移到云雀咖啡馆，之前两个地址都作废。','白塔书店,装修,原型,试玩,林队,云雀咖啡馆'],
    ['2026-05-01','N1','《灯塔》电影的海报色彩采用蓝白配色，影院上映日期待定。','灯塔,电影,海报,蓝白,影院'],
    ['2026-05-04','N2','甲组决定把下次读书会安排在白塔书店集合。','甲组,读书会,白塔书店,集合'],
    ['2026-06-03','N3','新立项的《灯塔》桌游电子版确定明天开会，讨论故事结局设计。','灯塔,桌游,电子版,故事,结局'],
  ];
  return withIndexedMemory([], async ({ start }) => {
    const session = start(), request = (op, payload) => session.request(op, payload, { timeoutMs: 120000 });
    try {
      const ids = new Map();
      for (const [diaryDate, sourceEventId, content, tags] of records) {
        const { id } = await request('bot.remember', { diaryDate, sourceEventId, content, tags,
          hostAuthor: '记录员', sourceMessageIds: ['synthetic-' + sourceEventId] });
        assert.equal((await request('bot.sync', { id })).receipts[0].state, 'indexed');
        ids.set(sourceEventId, id);
      }
      const job = await request('invoke', { target: 'knowledge', method: 'requestActiveFullTraining', args: [{}] });
      const deadline = Date.now() + 180000;
      for (;;) {
        const state = await request('invoke', { target: 'training', method: 'getTrainingStatus', args: [] });
        if (state.taskId === job.taskId && state.finishedAt) { assert.equal(state.status, 'completed'); break; }
        if (Date.now() >= deadline) throw Error('VCP native training timed out');
        await delay(500);
      }
      const expectEvents = async (query, expected, extra = {}) => {
        const { results, thread } = await request('bot.thread', { query, ...extra });
        assert.deepEqual(results.map(item => item.sourceEventId), expected, query);
        assert.equal(thread.evidence, expected.length ? 'matched' : 'insufficient');
      };
      const query = '帮我追溯甲组《灯塔》桌游试玩的集合地点怎么改的？';
      const range = { fromDate: '2026-04-06', toDate: '2026-04-08' };
      await expectEvents(query, ['A1','A2','A3']);
      await expectEvents(query, ['A2','A3'], range);
      await expectEvents(query, ['A1','A2','A3'], { leads: ['白塔书店','林队','云雀咖啡馆'] });
      await expectEvents('帮我追溯乙组《灯塔》摄影集合地点怎么改的？', ['B1','B2']);
      await expectEvents('帮我追溯丙组《灯塔》桌游的集合地点怎么改的？', []);
      await expectEvents('帮我追溯《北极星》桌游试玩的集合地点怎么改的？', []);
      await expectEvents('帮我追溯甲组《灯塔》桌游试玩的报名费怎么变的？', []);
      await assert.rejects(request('bot.note.read', { id: ids.get('A1'), ...range }), /不可用|范围/u);
      assert.equal((await request('bot.note.read', { id: ids.get('A2'), ...range })).diaryDate, range.fromDate);
      console.log('Verified event identity, correction, diary bounds and missing evidence.');
    } finally { await session.close(); }
  }, { managed: true, automaticTraining: true });
}
