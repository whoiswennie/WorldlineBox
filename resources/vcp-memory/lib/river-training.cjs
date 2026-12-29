'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicJson } = require('./workspace.cjs');

const phase = value => typeof value === 'string' && /^[a-z][a-z-]{0,31}$/u.test(value) ? value : undefined;
const graphId = value => typeof value === 'string' && /^[a-f0-9]{12,64}$/u.test(value) ? value.slice(0, 12) : undefined;
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
  ? new Date(value).toISOString() : undefined;

// Automatic and manual jobs share this entry point. The native queue keeps
// only the last task in RAM. Persist a bounded failure receipt as it happens,
// even when no client is polling. Never persist native error text or paths.
function observeTraining(kb, home) {
  const file = path.join(home, 'river-training.json');
  const engine = kb.tagMemoEngine, rebuild = engine.doMatrixRebuild.bind(engine);
  const history = {};
  try {
    const item = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (item?.model === engine.modelSig && timestamp(item.time) && phase(item.failedPhase)) {
      history.lastFailure = { time: item.time, failedPhase: item.failedPhase, graph: graphId(item.graph),
        reason: item.reason === 'insufficient-joint-coverage' ? item.reason : 'training-failed', recovered: item.recovered === true };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') history.unavailable = true;
  }
  const save = failure => {
    history.lastFailure = failure;
    try {
      atomicJson(file, { model: engine.modelSig, ...failure });
      history.unavailable = false;
    } catch { history.unavailable = true; }
  };
  engine.doMatrixRebuild = async (options = {}) => {
    const task = engine._currentDerivedTask;
    try {
      const result = await rebuild(options);
      if (result && options.includeWarped && history.lastFailure && !history.lastFailure.recovered) {
        save({ ...history.lastFailure, recovered: true });
      }
      return result;
    } catch (error) {
      const insufficient = /warped insufficient joint coverage/iu.test(error.message);
      // This is a property of the published corpus. Retrying the identical
      // task cannot add co-occurrences. The next facts change still schedules
      // the native threshold rebuild. Transient errors keep the native retry.
      if (insufficient && task) task.maxAttempts = task.attempts;
      save({ time: Date.now(), failedPhase: phase(task?.phase) ?? 'unknown', graph: graphId(task?.artifactSig),
        reason: insufficient ? 'insufficient-joint-coverage' : 'training-failed', recovered: false });
      throw error;
    }
  };
  return history;
}

function trainingStatus(runtime, base) {
  const { kb, trainingHistory } = runtime, engine = kb.tagMemoEngine;
  const task = engine.getTrainingStatus(), bundle = engine.getArtifactBundleSnapshot('v9');
  const graph = base && kb.tagMemoV10Engine.getArtifactSnapshot({ buildIfMissing: false });
  const compatible = Boolean(graph && graph.artifactSig === base &&
    bundle?.artifactSig && graph.sourceArtifactSig === bundle.artifactSig);
  const training = { status: phase(task.status) || 'unknown', compatible, scheduled: !!engine._matrixRebuildTimer,
    phase: phase(task.phase), failedPhase: phase(task.failedPhase), finishedAt: timestamp(task.finishedAt) };
  if (Number.isSafeInteger(task.attempts)) training.attempts = task.attempts;
  if (compatible) {
    training.graph = graphId(graph.artifactSig);
    training.nodes = graph.nodeCount;
    training.edges = graph.edgeCount;
  }
  const failure = trainingHistory?.lastFailure;
  if (failure) training.lastFailure = { failedPhase: failure.failedPhase, finishedAt: timestamp(failure.time),
    reason: failure.reason, graph: failure.graph, recovered: failure.recovered };
  if (trainingHistory?.unavailable) training.historyUnavailable = true;
  // Compatible empty manifests are intentional on bootstrap. A graph needs
  // edges and at least two eligible tags. A recorded failure preparing this
  // graph's warped fields overrides the structural test.
  const failed = failure && !failure.recovered && failure.graph === training.graph;
  training.graphReady = compatible && graph.nodeCount >= 2 && graph.edgeCount > 0 && !failed;
  return training;
}

async function indexStatus(kb, host) {
  // Never count unowned files or a previous revision of a changed passage.
  // These are native ingestion facts, separate from the query provider.
  const owned = host.db.prepare("SELECT state,note_path,checksum FROM mutations m WHERE state IN ('pending','indexed') " +
    "AND NOT EXISTS(SELECT 1 FROM tombstones t WHERE t.kind='note' AND t.id=m.id)").all();
  const indexed = owned.filter(note => note.state === 'indexed');
  let chunks = 0, vectorChunks = 0, current = 0, cooccurrence = false;
  for (let i = 0; i < indexed.length; i += 128) {
    const batch = indexed.slice(i, i + 128);
    const files = await kb.probeIngestionFiles(batch.map(note => note.note_path));
    for (const [j, note] of batch.entries()) {
      const file = files[j];
      if (!file?.exists || file.path !== note.note_path || file.checksum !== note.checksum) continue;
      chunks += file.chunkCount;
      vectorChunks += file.validVectorCount;
      if (file.completeVectors && file.completeTags) current++;
      if (file.tagCount >= 2) cooccurrence = true;
    }
  }
  return { saved: owned.length, indexed: current, chunks, vectorChunks, vectorReady: vectorChunks > 0 && chunks === vectorChunks,
    waitingForTags: current > 0 && current === indexed.length && !cooccurrence };
}

module.exports = { observeTraining, trainingStatus, indexStatus, graphId };
