'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { diaryDateSql, validDate } = require('./diary-calendar.cjs');
const { trainingStatus, indexStatus, graphId } = require('./river-training.cjs');

// The worker authenticates the Companion domain. Only this private service
// registry can dispatch RiverFix. Registering the plugin as a generic runtime
// tool would expose its ticket and let a caller choose the notebook.
const sessions = new WeakMap();
const digest = /^[a-f0-9]{64}$/u;
const commands = {
  Status: [], List: [], Read: ['path'], Write: ['path', 'text'],
  Edit: ['path', 'text', 'expectedHash'], Delete: ['path', 'expectedHash', 'confirm'],
  Refresh: ['fill'], Compare: ['candidate', 'query', 'controlQuery'],
  Apply: ['candidate', 'generation', 'confirm'], Revoke: ['candidate', 'generation', 'confirm'],
  Scan: [], Repair: ['token', 'confirm'], Train: ['generation', 'confirm'],
};
const fail = code => { throw Object.assign(new Error(code), { code }); };
const isHash = value => typeof value === 'string' && digest.test(value);
function validPath(key) {
  return typeof key === 'string' && key.length <= 180 && key.trim() === key && !key.startsWith('.')
    && /^[^/\\:*?"<>|\p{Cc}\uFFFD]+\.(?:md|txt)$/iu.test(key)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(key);
}
function validate(input) {
  const command = input?.command;
  if (typeof command !== 'string' || !Object.hasOwn(commands, command)) fail('RF_UNKNOWN_COMMAND');
  const fields = commands[command];
  if (Object.keys(input).some(key => key !== 'command' && key !== 'ownerRevision' && !fields.includes(key)) ||
      input.ownerRevision !== undefined && !isHash(input.ownerRevision)) fail('RF_ARGUMENT');
  if (fields.includes('path') && !validPath(input.path)) fail('RF_INVALID_PATH');
  if (fields.includes('text') && (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 32768)) fail('RF_ARGUMENT');
  if (fields.includes('expectedHash') && !isHash(input.expectedHash) ||
      fields.includes('candidate') && !isHash(input.candidate) ||
      fields.includes('token') && !isHash(input.token) ||
      fields.includes('generation') && (!Number.isSafeInteger(input.generation) || input.generation < 0 || input.generation > 0xffffffff) ||
      fields.includes('fill') && input.fill !== undefined && typeof input.fill !== 'boolean' ||
      fields.includes('query') && (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 1000)) fail('RF_ARGUMENT');
  if (command === 'Compare' && input.controlQuery !== undefined && (typeof input.controlQuery !== 'string' ||
      !input.controlQuery.trim() || input.controlQuery.length > 1000 || input.controlQuery.trim() === input.query.trim())) fail('RF_ARGUMENT');
  if (fields.includes('confirm') && input.confirm !== true) fail('RF_APPROVAL_REQUIRED');
}
function errorCode(error) {
  // Native parse errors can include rule text. Filesystem and model errors
  // can contain absolute paths, so only return a bounded diagnostic code.
  const code = String(error?.code || '');
  if (/^MEMORY_[A-Z0-9_]{1,64}$/u.test(code)) return code;
  if (/^TAG_CONSISTENCY_(SNAPSHOT_|CONCURRENT_UPDATE|REVIEW_REQUIRED)/u.test(code)) return 'RF_PREVIEW_STALE';
  if (code === 'TAG_CONSISTENCY_BUSY') return 'RF_WORK_BUSY';
  const message = String(error?.message || error);
  if (/warped insufficient joint coverage/iu.test(message)) return 'RF_NO_WARPED_POOL';
  return message.match(/^RF_[A-Z0-9_]{1,64}/u)?.[0] || 'RF_UNAVAILABLE';
}
function assureScope(runtime, host) {
  const kb = runtime.kb, root = path.join(runtime.home, 'dailynote');
  if (runtime.closed || runtime.closing || path.resolve(host.home) !== runtime.home ||
      path.resolve(kb.config.rootPath) !== root || kb.riverFixCatalog?.owner !== kb ||
      kb.riverFixCatalog.root !== path.join(root, 'RiverFix')) fail('RF_SCOPE_REQUIRED');
  host.assertWithdrawalsSettled();
  host.managed.assertReadable();
  host.maintenance.assertReadable();
}
function getSession(runtime) {
  const existing = sessions.get(runtime);
  if (existing) return existing;
  const plugin = runtime._require('Plugin/RiverFix/RiverFix.js');
  const services = new Map([['RiverFix', plugin]]);
  plugin.initialize(runtime.runtimeConfig, {
    vectorDBManager: runtime.kb, pluginManager: { getServiceModule: name => services.get(name) },
  });
  const session = { services, pending: null, busy: false };
  sessions.set(runtime, session);
  return session;
}
async function invoke(session, command, args = {}) {
  const plugin = session.services.get('RiverFix');
  const raw = await plugin.processToolCall({ command, ...args }, { pluginName: 'RiverFix' });
  const content = raw?.result?.content;
  if (raw?.status !== 'success' || content?.length !== 1 || content[0].type !== 'text') fail('RF_OUTPUT');
  return JSON.parse(content[0].text);
}
async function listFiles(session, catalog) {
  let rows;
  try { rows = await invoke(session, 'List'); }
  catch (error) {
    // An untouched notebook has no RiverFix directory. The catalog's preview
    // distinguishes this from an offline directory with existing documents.
    if (error.code !== 'ENOENT') throw error;
    rows = await catalog.files(undefined, true);
  }
  return rows.map(({ path, hash }) => {
    if (!validPath(path) || !isHash(hash)) fail('RF_INVALID_PATH');
    return { path, hash };
  });
}
function tagSuggestions(host) {
  const counts = new Map();
  for (const row of host.managed.catalog({ indexedOnly: true, limit: 20 }).items) {
    host.checkedLineage(row.id);
    for (const tag of new Set(row.tags)) {
      if (typeof tag === 'string' && tag.trim() && tag.length <= 128) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([tag]) => tag);
}
function warningList(warnings) {
  return (warnings || []).slice(0, 20).map(item => item.code === 'RF_DORMANT_SOURCE'
    ? '来源标签尚未命中：' + item.source.slice(0, 128) + ' → ' + item.target.slice(0, 128)
    : 'RF_WARNING');
}
function statusFields(view) {
  return {
    state: view.state, drift: Boolean(view.drift), missing: view.missing, generation: view.generation,
    baseMismatch: view.baseMismatch, edges: view.edges, active: view.active, dormant: view.dormant,
  };
}
function sourceRevision(host) {
  // Reading the revision does not require copying every withdrawn source.
  return host.db.prepare("SELECT value FROM metadata WHERE key='forget-revision'").get()?.value ?? 0;
}

// One validation per managed domain. The question may quote a source, so
// invalidate it transactionally with every withdrawal, including the first.
// A failed publish must not replace the previous release's validation.
function validationStore(host) {
  host.db.exec(`CREATE TABLE IF NOT EXISTS river_validation(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    generation INTEGER NOT NULL, candidate TEXT NOT NULL, validated_at TEXT NOT NULL, question TEXT, revision INTEGER NOT NULL,
    owner_revision TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS river_validation_insert AFTER INSERT ON metadata WHEN NEW.key='forget-revision'
      BEGIN UPDATE river_validation SET question=NULL; END;
    CREATE TRIGGER IF NOT EXISTS river_validation_update AFTER UPDATE OF value ON metadata WHEN NEW.key='forget-revision'
      BEGIN UPDATE river_validation SET question=NULL; END;`);
}
function bindValidationOwner(host, session, ownerRevision = '') {
  if (session.ownerRevision === ownerRevision) return;
  session.scan = session.pending = null;
  if (host.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='river_validation'").get()) {
    host.db.prepare('UPDATE river_validation SET question=NULL WHERE question IS NOT NULL AND owner_revision<>?').run(ownerRevision);
  }
  session.ownerRevision = ownerRevision;
}
function lastValidation(host, audit) {
  if (!host.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='river_validation'").get()) return;
  const row = host.db.prepare('SELECT validated_at,question,revision FROM river_validation WHERE generation=? AND candidate=?')
    .get(audit.generation, audit.candidateId);
  if (!row) return;
  return { validatedAt: row.validated_at,
    ...(row.revision === sourceRevision(host) && row.question && { query: row.question }) };
}
async function diagnostics(runtime, host, view, audit) {
  const kb = runtime.kb;
  const index = await indexStatus(kb, host);
  const training = trainingStatus(runtime, audit.base);
  const result = { training, index };
  if (isHash(audit.candidateId)) {
    const raw = await kb.nativeKnowledgeRuntime.riverFixCandidate(kb.dbPath, audit.candidateId, true);
    const image = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (image.candidateId !== audit.candidateId) fail('RF_PREVIEW_STALE');
    // Mirror the native release pin. A publication generation survives a
    // base change even though the query no longer loads its witness index.
    result.release = { graph: graphId(image.baseSig),
      loaded: training.graphReady && !audit.baseMismatch && image.baseSig === audit.base && image.modelSig === audit.model,
      ...lastValidation(host, audit) };
  }
  if ((kb.tagMemoV10Engine.getArtifactSnapshot({ buildIfMissing: false })?.artifactSig || '') !== audit.base) fail('RF_PREVIEW_STALE');
  if (!view.drift && !view.missing && view.diff) {
    const { added, removed, changed, vectors } = view.diff;
    result.diff = { added, removed, changed, vectors };
  }
  return result;
}

// Upstream tag maintenance and training operate on the entire native store.
// Check every indexed file against the current Companion ledger before either
// operation. A missing file can be counted but must never authorize a removal.
async function inventory(runtime, host, allowMissing = false) {
  const kb = runtime.kb;
  if (host.unfinishedMutation.get()) fail('RF_INDEX_UNSETTLED');
  const raw = await kb.nativeKnowledgeRuntime.getTagConsistencySnapshot(kb.dbPath);
  const { files } = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const rows = host.db.prepare("SELECT id,note_path,checksum FROM mutations m WHERE state='indexed' " +
    "AND NOT EXISTS(SELECT 1 FROM tombstones t WHERE t.kind='note' AND t.id=m.id)").all();
  const ledger = new Map(rows.map(row => [row.note_path, row]));
  if (files.length !== rows.length || ledger.size !== rows.length) fail('RF_SCOPE_REQUIRED');
  const verified = new Map();
  for (let i = 0; i < files.length; i += 4) {
    await Promise.all(files.slice(i, i + 4).map(async file => {
      const note = ledger.get(file.path);
      if (!note || file.diary_name !== 'Companion' || !/^Companion\/[^/\\:]+\.(txt|md)$/u.test(file.path)) fail('RF_SCOPE_REQUIRED');
      ledger.delete(file.path);
      if (file.checksum !== note.checksum) fail('RF_SOURCE_CHANGED');
      host.checkedLineage(note.id);
      const physical = await host.managed.physical(file.path, allowMissing);
      if (physical && physical.checksum !== note.checksum) fail('RF_SOURCE_CHANGED');
      verified.set(file.id, { path: file.path, hash: physical ? createHash('sha256').update(physical.text).digest('hex') : null });
    }));
  }
  return verified;
}
async function previewTags(runtime, host) {
  const kb = runtime.kb, revision = sourceRevision(host);
  const verified = await inventory(runtime, host, true);
  const preview = await kb.previewTagConsistency();
  const plan = kb.tagConsistencyService.snapshots.get(preview.token)?.plan;
  assureScope(runtime, host);
  if (!plan || !isHash(preview.digest) || plan.digest !== preview.digest || sourceRevision(host) !== revision ||
      plan.files.length !== verified.size || preview.expiresAt <= Date.now()) fail('RF_PREVIEW_STALE');
  for (const file of plan.files) {
    const source = verified.get(file.fileId);
    if (!source || source.path !== file.path) fail('RF_SCOPE_REQUIRED');
    if (file.status !== 'ignored' && source.hash !== file.sourceHash) fail('RF_SOURCE_CHANGED');
  }
  const s = preview.summary;
  const scan = { scanned: s.scannedFiles, total: s.totalDatabaseFiles, affected: s.affectedFiles,
    added: s.relationsToAdd, removed: s.relationsToRemove, positions: s.positionsToUpdate,
    vectorsAdded: s.vectorsToCreate, vectorsRemoved: s.vectorsToRemove, orphans: s.orphanTagsToRemove,
    missing: s.missingFiles, ignored: s.ignoredFiles };
  if (scan.total !== verified.size || !Object.values(scan).every(n => Number.isSafeInteger(n) && n >= 0)) fail('RF_OUTPUT');
  const repairable = preview.requiresConfirmation === true && scan.total > 0 && scan.total === scan.scanned &&
    !scan.ignored && !scan.missing && plan.files.every(file => file.status === 'scanned' && isHash(file.sourceHash));
  return { preview, revision, scan, repairable };
}
async function scanTags(runtime, host, session) {
  session.scan = null;
  const { preview, revision, scan, repairable } = await previewTags(runtime, host);
  if (repairable) {
    // A one-time local reference is all the renderer needs. Neither the
    // native plan token nor its source paths leave the trusted worker.
    scan.token = randomBytes(32).toString('hex');
    scan.expires = preview.expiresAt;
    session.scan = { token: scan.token, expires: scan.expires, revision, digest: preview.digest };
  }
  return { command: 'Scan', scan };
}
async function repairTags(runtime, host, session, input) {
  const confirmed = session.scan;
  session.scan = session.pending = null;
  if (!confirmed || confirmed.token !== input.token || confirmed.expires <= Date.now() ||
      confirmed.revision !== sourceRevision(host)) fail('RF_PREVIEW_STALE');
  // Rebuild the confirmed plan against the current files, tags and model.
  // The native commit also validates its stored generation and file digests.
  const { preview, revision, repairable, scan } = await previewTags(runtime, host);
  if (!repairable || confirmed.digest !== preview.digest || revision !== confirmed.revision ||
      confirmed.expires <= Date.now()) fail('RF_PREVIEW_STALE');
  const dropsDependencies = scan.orphans > 0 || scan.vectorsRemoved > 0;
  if (dropsDependencies && (await runtime.kb.riverFixCatalog._audit()).candidateId) fail('RF_ACTIVE_RELEASE');
  assureScope(runtime, host);
  if (sourceRevision(host) !== revision) fail('RF_SOURCE_CHANGED');
  const result = await runtime.kb.applyTagConsistencyPreview(preview.token);
  if (!result?.applied || !result.factsCommitted) fail('RF_REPAIR_FAILED');
  if (!result.indexReady) fail('RF_INDEX_UNSETTLED');
  // A removed tag can invalidate a resident artifact even when the changed
  // tag threshold was not reached. Use the upstream facts-changed queue,
  // which follows a running rebuild and never publishes draft links.
  if (dropsDependencies) {
    const job = runtime.kb.requestActiveFullTraining({ reason: 'tag-consistency-commit' });
    if (!job?.queued) fail('RF_INDEX_UNSETTLED');
    return { command: 'Repair', queued: true };
  }
  return { command: 'Repair', queued: result.training?.queued === true };
}
async function train(runtime, host, session, input) {
  session.scan = session.pending = null;
  const revision = sourceRevision(host);
  await inventory(runtime, host);
  const audit = await runtime.kb.riverFixCatalog._audit();
  assureScope(runtime, host);
  if (revision !== sourceRevision(host)) fail('RF_SOURCE_CHANGED');
  if (audit.generation !== input.generation) fail('RF_GENERATION_CONFLICT');
  if (audit.candidateId) fail('RF_ACTIVE_RELEASE');
  if ((await indexStatus(runtime.kb, host)).waitingForTags) fail('RF_NEED_COOCCURRENCE');
  // The upstream admin-panel reason publishes every draft. Use the ordinary
  // rebuild path, which only schedules derived graph and warped assets.
  const job = runtime.kb.requestActiveFullTraining();
  if (!job?.queued) fail('RF_TRAIN_UNAVAILABLE');
  return { command: 'Train', queued: true };
}

function pendingFor(session, input) {
  const pending = session.pending;
  if (!pending || pending.candidate !== input.candidate || pending.expires <= Date.now()) fail('RF_REFRESH_REQUIRED');
  if (input.generation !== undefined && pending.generation !== input.generation) fail('RF_GENERATION_CONFLICT');
  return pending;
}

async function compareQuestion(runtime, host, session, pending, query) {
  const args = { candidate: pending.candidate, query, folder: 'Companion', k: 8 };
  const probe = await invoke(session, 'Probe', args);
  const search = await invoke(session, 'Search', args);
  if (probe.baseSig !== pending.base || probe.candidateId !== pending.candidate || search.candidateId !== pending.candidate ||
      probe.generation !== pending.generation || search.generation !== pending.generation ||
      !search.ticket || !['Probe', 'Search'].every(check => search.checked.includes(check)) ||
      !search.results.length || search.results.length > args.k) fail('RF_PROBE_STALE');

  // Search truncates upstream text. Hydrate the complete chunk and validate
  // its revision, source file, ledger, checksum and ancestry before showing it.
  const rows = search.results;
  const chunks = await runtime.kb.hydrateChunksByIds(rows.map(row => row.id));
  const byId = new Map(chunks.map(chunk => [chunk.id, chunk]));
  const verified = await host.verifyRetrievedSources(runtime, { results: rows.map(row => {
    const chunk = byId.get(row.id);
    if (row.dbName !== 'Companion' || chunk?.diaryName !== 'Companion' ||
        chunk.text.slice(0, 4096) !== row.text) fail('MEMORY_PROVENANCE_UNAVAILABLE');
    return { chunkId: chunk.id, text: chunk.text, score: row.score, revision: chunk.revision,
      ordinal: chunk.chunkOrdinal, documentId: chunk.fileId };
  }) });
  const before = new Map(probe.baseline.map(row => [row[0], row]));
  const date = host.db.prepare('SELECT ' + diaryDateSql() + " AS day FROM mutations WHERE id=? AND state='indexed'");
  const hits = verified.results.map((result, i) => {
    const current = probe.candidate[i], old = before.get(result.chunkId), row = rows[i];
    if (!old || current?.[0] !== result.chunkId || current[1] !== row.rank || old[1] !== row.oldRank ||
        !Number.isFinite(current[2]) || !Number.isFinite(old[2]) || Math.abs(current[2] - row.score) > 1e-6) fail('RF_POOL_MISMATCH');
    const day = date.get(result.id)?.day;
    return {
      // Match a picked journal entry across chunking and reindexing by its
      // verified note revision, never by text similarity or filename.
      noteId: result.id, checksum: result.checksum, chunkId: result.chunkId,
      rank: current[1], oldRank: old[1], score: current[2], oldScore: old[2],
      ...(Number.isFinite(current[3]) ? { genusGate: current[3] } : {}),
      ...(Number.isFinite(old[3]) ? { oldGenusGate: old[3] } : {}),
      witnesses: current[4]?.length ?? 0, oldWitnesses: old[4]?.length ?? 0,
      text: result.text.slice(0, 480).replace(/[\uD800-\uDBFF]$/u, ''), ...(validDate(day) ? { diaryDate: day } : {}),
    };
  });
  return { ticket: search.ticket, hits, total: probe.candidate.length };
}

async function compare(runtime, host, session, input) {
  const pending = pendingFor(session, input);
  pending.ticket = undefined;
  const revision = sourceRevision(host);
  const query = input.query.trim(), controlQuery = input.controlQuery?.trim();
  if (pending.revalidate) {
    if (!controlQuery) fail('RF_CONTROL_REQUIRED');
    const previous = lastValidation(host, pending.release);
    if (previous?.query && query !== previous.query) fail('RF_ORIGINAL_REQUIRED');
  }
  session.services.set('LightMemo', await runtime._tool('LightMemo'));
  const primary = await compareQuestion(runtime, host, session, pending, query);
  const control = controlQuery && await compareQuestion(runtime, host, session, pending, controlQuery);
  assureScope(runtime, host);
  pendingFor(session, input);
  if (revision !== sourceRevision(host)) fail('RF_SOURCE_CHANGED');
  if (runtime.kb.tagMemoV10Engine.getArtifactSnapshot({ buildIfMissing: false })?.artifactSig !== pending.base) fail('RF_REFRESH_STALE');
  pending.revision = revision;
  pending.ticket = control ? control.ticket : primary.ticket;
  pending.query = query;
  pending.validatedAt = new Date().toISOString();
  return { command: 'Compare', candidate: pending.candidate, generation: pending.generation,
    expires: pending.expires, checked: ['Probe', 'Search'], canApply: true, hits: primary.hits, total: primary.total,
    ...(control ? { control: { hits: control.hits, total: control.total } } : {}) };
}

async function revoke(runtime, host, input) {
  // RiverFix has no Revoke tool command. The trusted workspace can authorize
  // revocation of the exact current release via the catalog's host callback.
  const kb = runtime.kb, catalog = kb.riverFixCatalog;
  const decision = { action: 'revoke', candidate: input.candidate, expectedGeneration: input.generation };
  async function currentRelease() {
    const audit = await catalog._audit();
    assureScope(runtime, host);
    if (audit.generation !== input.generation) fail('RF_GENERATION_CONFLICT');
    if (input.confirm !== true || audit.candidateId !== input.candidate) fail('RF_REVOKE_MISMATCH');
    return audit;
  }
  await currentRelease();
  validationStore(host);
  const generation = await catalog.release(decision, async request => {
    const audit = await currentRelease();
    if (request.action !== 'revoke' ||
        request.candidate !== audit.candidateId || request.expectedGeneration !== audit.generation ||
        request.rootPath !== kb.config.rootPath || request.dbPath !== kb.dbPath ||
        request.image.candidateId !== audit.candidateId || request.image.modelSig !== audit.model) fail('RF_REVOKE_MISMATCH');
    return { ...decision, actor: 'Companion:RiverFix', approved: true };
  });
  host.db.prepare('DELETE FROM river_validation').run();
  return { command: 'Revoke', generation, canApply: false };
}

async function execute(runtime, host, session, input) {
  const catalog = runtime.kb.riverFixCatalog;
  const { command, path: key } = input;
  if (['Write', 'Edit', 'Delete', 'Apply', 'Revoke'].includes(command)) session.scan = null;
  switch (command) {
    case 'Scan': return scanTags(runtime, host, session);
    case 'Repair': return repairTags(runtime, host, session, input);
    case 'Train': return train(runtime, host, session, input);
    case 'Status': {
      const view = await invoke(session, command);
      const files = await listFiles(session, catalog);
      const audit = await catalog._audit();
      if (audit.generation !== view.generation || audit.baseMismatch !== view.baseMismatch) fail('RF_PREVIEW_STALE');
      return { command, ...statusFields(view), ...await diagnostics(runtime, host, view, audit),
        files, tags: tagSuggestions(host), warnings: warningList(audit.warnings),
        ...(isHash(audit.candidateId) ? { activeCandidate: audit.candidateId } : {}) };
    }
    case 'List': return { command, files: await listFiles(session, catalog) };
    case 'Read': {
      const file = await invoke(session, command, { path: key });
      if ((await fs.lstat(path.join(catalog.root, key))).nlink !== 1) fail('RF_INVALID_ENTRY');
      return { command, path: key, hash: file.hash, text: file.text };
    }
    case 'Write':
    case 'Edit':
    case 'Delete': {
      session.pending = null;
      const file = await invoke(session, command, { path: key, text: input.text, expectedHash: input.expectedHash });
      return { command, path: key, hash: file.hash, staged: file.staged, revision: file.revision,
        ...(file.error ? { warnings: [errorCode(file.error)] } : {}) };
    }
    case 'Refresh': {
      session.pending = null;
      const result = await invoke(session, command, { fill: input.fill === true });
      const warnings = warningList(result.warnings);
      if (!result.ready) return { command, ready: false, ...statusFields(result.view), warnings, canApply: false };
      const { candidate, generation, expires, edges } = result;
      const audit = await catalog._audit();
      if (audit.generation !== generation || session.services.get('RiverFix').current?.base !== audit.base) fail('RF_REFRESH_STALE');
      session.pending = { candidate, generation, expires, base: audit.base, revalidate: audit.baseMismatch,
        release: { generation, candidateId: audit.candidateId } };
      return { command, ready: true, candidate, generation, expires, edges, warnings, canApply: false,
        baseMismatch: audit.baseMismatch };
    }
    case 'Compare': return compare(runtime, host, session, input);
    case 'Apply': {
      const pending = pendingFor(session, input);
      if (!pending.ticket) fail('RF_VALIDATION_REQUIRED');
      session.pending = null;
      if (pending.revision !== sourceRevision(host)) fail('RF_SOURCE_CHANGED');
      if (runtime.kb.tagMemoV10Engine.getArtifactSnapshot({ buildIfMissing: false })?.artifactSig !== pending.base) fail('RF_REFRESH_STALE');
      validationStore(host);
      const result = await invoke(session, command, { candidate: pending.candidate, ticket: pending.ticket, confirm: input.confirm });
      const report = { command, generation: result.generation, activeCandidate: result.candidate, candidate: result.candidate, canApply: false };
      try {
        host.db.prepare('INSERT OR REPLACE INTO river_validation VALUES(1,?,?,?,?,?,?)').run(result.generation,
          result.candidate, pending.validatedAt, pending.revision === sourceRevision(host) ? pending.query : null,
          pending.revision, session.ownerRevision);
      } catch {
        // The native commit has succeeded. Do not invite a duplicate Apply.
        report.warnings = ['RF_VALIDATION_NOT_SAVED'];
      }
      return report;
    }
    case 'Revoke':
      session.pending = null;
      return revoke(runtime, host, input);
  }
}

async function runRiverFix(runtime, host, payload) {
  validate(payload);
  try {
    assureScope(runtime, host);
    if (!(await fs.lstat(runtime.kb.config.rootPath)).isDirectory()) fail('RF_SCOPE_REQUIRED');
    const session = getSession(runtime);
    if (session.busy) fail('RF_WORK_BUSY');
    session.busy = true;
    try {
      bindValidationOwner(host, session, payload.ownerRevision);
      const result = await execute(runtime, host, session, payload);
      assureScope(runtime, host);
      return result;
    } finally { session.busy = false; }
  } catch (error) {
    fail(errorCode(error));
  }
}

module.exports = { runRiverFix };
