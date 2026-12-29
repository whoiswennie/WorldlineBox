'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const { notes } = require('../tests/fixtures/vcp-recall-benchmark.json');

// The ordinary retrieval benchmark explicitly builds a comparable graph.
// Here the worker has to bootstrap and refresh its own graph across evictions.
withIndexedMemory(notes.slice(0, 20).map(note => ['Companion', note.content, note.tags.join(', ')]), async ({ start }) => {
  let worker = start();
  const status = () => worker.request('invoke', { target: 'training', method: 'getTrainingStatus', args: [] });
  const retrieve = () => worker.request('retrieve', { query: '青鹭湾原定在哪里观鸟？', diaries: ['Companion'], k: 3, fallback: 'none' });
  try {
    await status();
    const initial = Date.now();
    let previous;
    for (;;) {
      await delay(500);
      previous = await status();
      assert.notEqual(previous.status, 'failed', JSON.stringify(previous));
      if (previous.status === 'completed' || previous.status === 'idle' && Date.now() - initial > 2000) {
        const ready = await retrieve().catch(() => null);
        if (ready?.meta.nativeJointQueryUsed) break;
      }
      assert.ok(Date.now() - initial < 90000, JSON.stringify(previous));
    }
    console.log('Native joint search available without manual training.', previous.type ?? previous.status);
    const receipt = await worker.request('bot.remember', { sourceEventId: 'additional', sourceMessageIds: ['update'],
      hostAuthor: '记录员', content: '冬季的苇塘调查改用远摄镜头，先去西坡领取三脚架。', tags: '苇塘,调查,西坡,三脚架,远摄镜头,冬季' });
    await worker.request('sync', {});
    await worker.request('bot.sync', { id: receipt.id });
    const changed = Date.now();
    let current;
    do {
      await delay(500);
      current = await status();
      assert.notEqual(current.status, 'failed', JSON.stringify(current));
      assert.ok(Date.now() - changed < 90000, JSON.stringify(current));
    } while (current.type !== 'threshold-rebuild' || current.taskId === previous.taskId || current.status !== 'completed');
    console.log('Automatic threshold refresh completed in', Date.now() - changed, 'ms.');
    await worker.close(); worker = start();
    const restored = await retrieve();
    assert.equal(restored.meta.nativeJointQueryUsed, true);
    assert.ok(restored.results.some(hit => hit.text.includes('青鹭湾')));
    console.log('Verified native joint search after another cold start.');
  } finally { await worker.close(); }
}, { managed: true, automaticTraining: true }).catch(error => { console.error(error); process.exitCode = 1; });
