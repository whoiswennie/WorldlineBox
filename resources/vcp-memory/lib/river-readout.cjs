'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { graphId } = require('./river-training.cjs');

// ContextBridge labels every successful call as RiverMemo, even when the
// native service returned its degraded ANN pool. Observe the same call, never
// rerank or repeat it to infer the engine from a score or an index signature.
const reads = new AsyncLocalStorage();
const insufficient = error => /warped insufficient joint coverage/iu.test(error?.message ?? '');
const noJoint = reason => Object.assign(new Error('MEMORY_JOINT_QUERY_UNAVAILABLE: ' + reason),
  { code: 'MEMORY_JOINT_QUERY_UNAVAILABLE' });

function readout(engine, fallbackReason = null, graph) {
  return { engine, degraded: engine === 'knn' && !!fallbackReason, fallbackReason,
    ...(graphId(graph) ? { graph: graphId(graph) } : {}) };
}
function riverResult(result) {
  const { diagnostics: d = {} } = result;
  if (d.reason === 'empty-permission-scope') return readout('none', 'empty-permission-scope');
  if (!d.degraded && d.nativeTopologyV3?.jointUsed === true) return readout('rivermemo', null, result.artifactSig);
  if (d.degraded || d.retrievalEngine === 'warped_ann') return readout('knn',
    d.reason === 'insufficient-joint-coverage' ? d.reason : 'memo-unavailable');
  return readout('unknown', 'joint-query-unconfirmed');
}
function lightResult(result, mode) {
  const d = result.diagnostics;
  if (d?.degraded || d?.retrievalEngine === 'warped_ann') return readout('knn',
    mode === 'knn' ? null : 'memo-unavailable');
  if (d?.retrievalEngine === 'rivermemo_v5' && result.warpedRiver?.diagnostics?.tagRouting?.used === 'warped_ags') {
    return readout('rivermemo', null, result.warpedMemoObservation?.artifactSig);
  }
  return readout('unknown', 'joint-query-unconfirmed');
}

function observeRiverQueries(kb) {
  const native = kb.executeNativeRiverQuery.bind(kb);
  kb.executeNativeRiverQuery = async (query, options = {}) => {
    const request = reads.getStore();
    let result;
    try {
      result = await native(query, request?.strict ? { ...options, fallbackToLegacy: false } : options);
    } catch (error) {
      if (request?.strict) throw noJoint(insufficient(error) ? 'insufficient-joint-coverage' : 'river-query-failed');
      if (!insufficient(error) || options.fallbackToLegacy === false) {
        if (request?.kind === 'passive') request.observed.push(readout('none', 'river-query-failed'));
        throw error;
      }
      // A newly indexed notebook can fail before V5's own degraded readout.
      // Retain the exact diary scope, restrictions, query vector and limit.
      const results = await kb.searchKnn(options.diaryNames, query.vector, options.topK, options);
      result = { results, diagnostics: { reason: 'insufficient-joint-coverage', degraded: true, retrievalEngine: 'warped_ann' } };
    }
    if (request && request.kind !== 'semantic') request.observed.push(riverResult(result));
    return result;
  };
  const light = kb.executeLightMemoQuery.bind(kb);
  kb.executeLightMemoQuery = async (query, options = {}, ...rest) => {
    const result = await light(query, options, ...rest);
    const request = reads.getStore();
    // searchKnn internally calls LightMemo too. Keep those child reads out
    // of River's diagnostics and do not count laboratory comparisons.
    if (request?.kind === 'semantic' && !options.abMode) request.observed.push(lightResult(result, options.engineMode));
    return result;
  };
}

async function retrieveDiary(bridge, args) {
  const strict = args.engine === 'rivermemo' && args.fallback === 'none';
  const request = { kind: 'retrieve', strict, observed: [] };
  const result = await reads.run(request, () => bridge.retrieveDiary(args));
  const meta = result.meta;
  const actual = meta.engine === 'knn' ? readout('knn', args.engine === 'knn' ? null : 'river-query-failed')
    : request.observed[0] ?? readout('unknown', 'joint-query-unconfirmed');
  const joint = actual.engine === 'rivermemo' && meta.nativeJointQueryUsed === true;
  if (strict && !joint) throw noJoint(actual.fallbackReason ?? 'joint-query-unconfirmed');
  return { ...result, meta: { ...meta, ...actual, riverMemoUsed: joint, nativeJointQueryUsed: joint } };
}

async function runLightMemo(plugin, args) {
  const request = { kind: 'semantic', observed: [] };
  let result = await reads.run(request, () => plugin.processToolCall(args));
  let actual = request.observed[0];
  if (insufficient({ message: result?.plugin_error })) {
    if (args.fallback === 'none') throw noJoint('insufficient-joint-coverage');
    result = await plugin.processToolCall({ ...args, engineMode: 'knn' });
    actual = readout('knn', 'insufficient-joint-coverage');
  }
  if (actual?.fallbackReason && args.fallback === 'none') throw noJoint(actual.fallbackReason);
  if (!actual || result?.plugin_error) return result;
  return { ...result, retrieval: actual, ...(actual.degraded ?
    { retrievalFallback: { engine: actual.engine, reason: actual.fallbackReason } } : {}) };
}

async function preprocessDiary(run, events) {
  const request = { kind: 'passive', observed: [] };
  await reads.run(request, run);
  const observed = request.observed;
  for (const event of events) {
    if (event?.type !== 'RAG_RETRIEVAL_DETAILS' || !event.fromCache) continue;
    const river = event.riverMemo;
    if (river?.retrievalEngine === 'warped_ann') observed.push(readout('knn', 'memo-unavailable'));
    else if (river?.nativeDiagnostics?.jointUsed === true) observed.push(readout('rivermemo', null, river.artifactSig));
  }
  const actual = observed.find(item => item.degraded) ?? observed[0];
  if (!actual) return undefined;
  // Multiple RAG placeholders may resolve differently within one turn.
  if (observed.some(item => item.engine !== actual.engine)) {
    return { engine: 'mixed', degraded: actual.degraded, fallbackReason: actual.fallbackReason };
  }
  return actual;
}

module.exports = { observeRiverQueries, retrieveDiary, runLightMemo, preprocessDiary };
