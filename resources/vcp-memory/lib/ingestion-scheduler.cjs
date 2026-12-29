'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// This revision cancels the watcher timer when a batch starts and owns its
// retry timer and vector repair cooldown. No runtime source rewrite is needed.
const SOURCE_SHA256 = 'bf06f0fc5fdee7b71045a2500095b8cdc1d45c9e535f73680c18ffb26f78bede';
const verified = new WeakMap();

function prepareManagedIngestionScheduler(runtimeDir) {
  const filename = require.resolve(path.join(runtimeDir, 'modules', 'knowledgeBase', 'ingestionPipeline.js'));
  const cached = require.cache[filename];
  if (cached) {
    if (!verified.has(cached)) throw new Error('Ingestion pipeline was loaded before managed timer ownership was verified');
    return verified.get(cached);
  }
  const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
  if (sourceSha256 !== SOURCE_SHA256) throw new Error('Unsupported ingestion pipeline revision for managed timer ownership');
  require(filename);
  const proof = Object.freeze({ revision: 2, sourceSha256, timerOwner: 'single-ingestion-batch', originalSnapshotChanged: false });
  verified.set(require.cache[filename], proof);
  return proof;
}
module.exports = { prepareManagedIngestionScheduler };
