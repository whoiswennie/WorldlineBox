import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { buildBotMemoryInspection } from '../../src/main/companion-bot/memory-inspection';
import { BotMemoryRecallStatus } from '../../src/renderer/companion-bot/BotMemoryRecallStatus';

const local = createRequire(import.meta.url);
const { observeRiverQueries, retrieveDiary, preprocessDiary, runLightMemo } = local('../../resources/vcp-memory/lib/river-readout.cjs');
const { observeTraining } = local('../../resources/vcp-memory/lib/river-training.cjs');
const args = { engine: 'rivermemo', fallback: 'knn', diaryNames: ['Companion'], topK: 1, fallbackToLegacy: true };
const graph = 'abc012345678'.repeat(4);

it('rejects a native fallback even if the bridge claims success, without leaking native errors', async () => {
  const fallback = { results: [{ id: 1, score: -4.1 }], diagnostics: { degraded: true, reason: 'memo-unavailable', retrievalEngine: 'warped_ann' } };
  const native = vi.fn<(query: object, options: object) => Promise<typeof fallback>>().mockResolvedValue(fallback);
  const kb = { executeNativeRiverQuery: native, executeLightMemoQuery: async () => fallback };
  observeRiverQueries(kb);
  const bridge = { retrieveDiary: async () => ({ results: (await kb.executeNativeRiverQuery({}, args)).results,
    meta: { engine: 'rivermemo', nativeJointQueryUsed: false, riverMemoUsed: true } }) };
  const result = await retrieveDiary(bridge, args);
  expect(result.results).toBe(fallback.results);
  expect(result.meta).toMatchObject({ engine: 'knn', degraded: true, nativeJointQueryUsed: false,
    riverMemoUsed: false, fallbackReason: 'memo-unavailable' });
  await expect(retrieveDiary(bridge, { ...args, fallback: 'none' })).rejects.toMatchObject({ code: 'MEMORY_JOINT_QUERY_UNAVAILABLE' });
  expect(native.mock.calls.at(-1)?.[1]).toMatchObject({ fallbackToLegacy: false });
  native.mockRejectedValueOnce(Error('EACCES C:/private-path/file'));
  await expect(retrieveDiary(bridge, { ...args, fallback: 'none' })).rejects.toMatchObject({
    code: 'MEMORY_JOINT_QUERY_UNAVAILABLE', message: 'MEMORY_JOINT_QUERY_UNAVAILABLE: river-query-failed' });
  const plugin = { processToolCall: async () => { await kb.executeLightMemoQuery(); return { status: 'success' }; } };
  expect(await runLightMemo(plugin, {})).toMatchObject({ retrieval: { engine: 'knn', degraded: true } });
  await expect(runLightMemo(plugin, { fallback: 'none' })).rejects.toMatchObject({ code: 'MEMORY_JOINT_QUERY_UNAVAILABLE' });
});

it('distinguishes native joint retrieval, cached broadcasts, partial fallback and an unobserved inspection', async () => {
  const kb = {
    executeNativeRiverQuery: async () => ({ results: [], artifactSig: graph, diagnostics: { nativeTopologyV3: { jointUsed: true } } }),
    executeLightMemoQuery: vi.fn(),
  };
  observeRiverQueries(kb);
  const cached = [{ type: 'RAG_RETRIEVAL_DETAILS', fromCache: true, riverMemo: { retrievalEngine: 'warped_ann' } }];
  const [joint, mixed, reported, unobserved] = await Promise.all([
    preprocessDiary(() => kb.executeNativeRiverQuery(), []), preprocessDiary(() => kb.executeNativeRiverQuery(), cached),
    preprocessDiary(async () => {}, cached), preprocessDiary(async () => {}, []),
  ]);
  expect(joint).toEqual({ engine: 'rivermemo', degraded: false, graph: graph.slice(0, 12), fallbackReason: null });
  expect(mixed).toMatchObject({ engine: 'mixed', degraded: true });
  expect(reported).toMatchObject({ engine: 'knn', degraded: true });
  expect(unobserved).toBeUndefined();
  const show = (retrieval: unknown) => {
    const result = buildBotMemoryInspection({ query: '试查', mode: 'passive', requestId: 'test', totalMs: 10,
      result: { retrieval, events: [{ type: 'RAG_RETRIEVAL_DETAILS', results: [] }] } });
    return renderToStaticMarkup(<BotMemoryRecallStatus result={result} locale="zh-CN" />);
  };
  expect(show(joint)).toContain('RiverMemo 联合检索');
  expect(show(joint)).toContain('abc012345678');
  expect(show(reported)).toContain('双曲向量检索');
  expect(show({ ...reported, fallbackReason: 'insufficient-joint-coverage' })).toContain('可联合检索的标签不足');
  expect(show(unobserved)).toContain('本次未记录实际检索引擎');
});

it('keeps transient retries, stops repeating known sparse builds and stores no raw native failure', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'river-failure-'));
  const task = { phase: 'warped-tags', attempts: 1, maxAttempts: 3, artifactSig: graph };
  const make = () => ({ tagMemoEngine: { modelSig: 'local', _currentDerivedTask: task,
    doMatrixRebuild: vi.fn<(options: object) => Promise<boolean>>().mockResolvedValue(true) } });
  try {
    const kb = make(), rebuild = kb.tagMemoEngine.doMatrixRebuild;
    observeTraining(kb, home);
    rebuild.mockRejectedValueOnce(Error('EACCES C:/private-path/file'));
    await expect(kb.tagMemoEngine.doMatrixRebuild({})).rejects.toThrow('EACCES');
    expect(task.maxAttempts).toBe(3);
    expect(await readFile(path.join(home, 'river-training.json'), 'utf8')).not.toContain('private-path');
    expect(observeTraining(make(), home).lastFailure).toMatchObject({ reason: 'training-failed', recovered: false });
    rebuild.mockRejectedValueOnce(Error('MEMO_WARPED_PREPARATION_FAILED: warped insufficient joint coverage'));
    await expect(kb.tagMemoEngine.doMatrixRebuild({})).rejects.toThrow('insufficient');
    expect(task.maxAttempts).toBe(1);
    expect(observeTraining(make(), home).lastFailure).toMatchObject({ reason: 'insufficient-joint-coverage', recovered: false });
    await kb.tagMemoEngine.doMatrixRebuild({ includeWarped: true });
    expect(observeTraining(make(), home).lastFailure.recovered).toBe(true);
  } finally { await rm(home, { recursive: true, force: true }); }
});
