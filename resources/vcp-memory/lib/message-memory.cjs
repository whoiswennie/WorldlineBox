'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { diaryDateSql, validDate } = require('./diary-calendar.cjs');
const { idOk, tagsOf } = require('./journal-page.cjs');

const hash = text => createHash('sha256').update(text).digest('hex');
const validId = id => typeof id === 'string' && !!id && id.length <= 512 && !/[\p{Cc}]/u.test(id);
const validSum = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
const clean = text => text.replace(/\r\n?/gu, '\n').trim();
const finite = n => Number.isFinite(n) ? n : undefined;
const scopeFields = ['companionId', 'conversationId', 'securityDomainId'];
const originKinds = new Map([['vcp-rag-result', 'rag'], ['vcp-memory-thread', 'thread'], ['vcp-diary-window', 'window']]);
const channels = new Set(['rag', 'vector', 'bm25', 'bm25_tag', 'time', 'associate']);
const revision = host => host.withdrawalRevision();
const maxCitations = 64;
const unavailable = () => { throw Object.assign(new Error('Message memory is unavailable in this scope'),
  { code: 'MEMORY_PROVENANCE_UNAVAILABLE' }); };

function authorization(home, owner, scope, requestId) {
  if (!validId(requestId) || /^presence-diary-/u.test(requestId) || owner !== scope?.companionId ||
      scopeFields.some(key => !validId(scope[key]) || /[/\\]/u.test(scope[key])) ||
      path.basename(home) !== hash(JSON.stringify([owner, scope.securityDomainId]))) unavailable();
  return hash(JSON.stringify([requestId, ...scopeFields.map(key => scope[key])]));
}
function guard(host, requestId) {
  host.assertWithdrawalsSettled();
  host.managed.assertReadable();
  host.maintenance.assertReadable();
  if (host.blocked('event', requestId)) unavailable();
}
function companionFile(home, item) {
  const root = path.join(home, 'dailynote');
  const names = [item.fullPath, item.sourceFile].filter(Boolean).map(name => {
    if (typeof name !== 'string' || name.length > 4096 || name.includes('\0')) return null;
    const target = /[\\/]/u.test(name) ? path.resolve(root, name) : path.resolve(root, 'Companion', name);
    const relative = path.relative(root, target).replaceAll('\\', '/');
    return /^Companion\/[^/:\\]+\.(?:txt|md)$/iu.test(relative) ? relative : null;
  });
  return names[0] && names.every(name => name === names[0]) ? names[0] : null;
}
function excerpt(text) {
  return clean(text).replace(/^\[\d{4}[-.]\d{2}[-.]\d{2}\] - [^\n]*\n/u, '')
    .replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/u, '')
    .split(/\n(?:Tag:|受管修订时间：|整理时间：|来源记忆：|修订来源事件：)/u)[0]
    .trim().slice(0, 320).replace(/[\uD800-\uDBFF]$/u, '');
}

// OneRing supplies text, not the host message ID. A digest permits a bounded
// exact match to an authorized chat message later. Never freeze the prompt,
// sender, attachment metadata or the original chat text in this receipt.
function historyProof(item) {
  if (item.referenceOnly || !['user', 'assistant'].includes(item.role) ||
      typeof item.text !== 'string' || item.text.length > 131072) return;
  const body = clean(item.text)
    .replace(/(?:\n\[OneRing通知:[^\]\n]*?于\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?发送于[^\]\n]*\])+$/u, '')
    .replace(/^\[原始发言者 \{[^\n]*\}\]\n/u, '').trim();
  if (!body || body.includes('【实际附件元数据：') || /^\[(?:系统|VCP上下文|OneRing通知)/u.test(body)) return;
  return hash(JSON.stringify([item.role, body]));
}

// The normal completion deliberately drops prepared (including the entire
// prompt). Keep only opaque locators, evidence counts and numeric scores in
// the same completion record. A later withdrawal requires a fresh proof.
// No disk scans, embedding requests or native retrieval on the turn path.
function locate(host, owner, requestId, prepared) {
  if (prepared.requestId !== requestId || prepared.observationOnly) unavailable();
  const audience = authorization(host.home, owner, prepared.scope, requestId);
  const messages = prepared.sourceMessageIds ?? [];
  if (!Array.isArray(messages) || messages.length > 4096 ||
      messages.some(id => !validId(id) || host.blocked('message', id))) unavailable();
  const coverage = prepared.evidenceCoverage, thread = coverage?.thread;
  const context = { history: 0, system: 0 };
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 4096 ? n : undefined;
  if (coverage?.broadcastEvents > 0) context.passiveCount = count(coverage.ragResults);
  if (['partial', 'complete'].includes(thread?.status))
    context.thread = { status: thread.status, degraded: thread.degraded === true, count: count(thread.count) };
  if (coverage?.diaryWindows) {
    context.windowsMore = coverage.diaryWindows.moreMatches === true;
    context.windowsCount = count(coverage.diaryWindows.count);
  }
  const record = { audience, revision: revision(host), status: prepared.status === 'ready' ? 'ready' : 'pending',
    context, citations: [], truncated: !!thread?.truncated };
  const rows = Array.isArray(prepared.citations) ? prepared.citations : [];
  const threadPage = require('./memory-thread.cjs').takeThreadPage(host);
  const prefix = 'host-memory-' + hash(requestId).slice(0, 24) + '-';
  const fields = "SELECT id,checksum,content,tags_json FROM mutations WHERE state='indexed' AND ";
  const byId = host.db.prepare(fields + 'id=?');
  const byPath = host.db.prepare(fields + 'note_path=? LIMIT 2');
  if (rows.length > 512) record.truncated = true;
  for (const item of rows.slice(0, 512)) {
    if (item?.requestId !== requestId || typeof item.id !== 'string' || !item.id.startsWith(prefix)) continue;
    const suffix = item.id.slice(prefix.length);
    if (item.origin === 'vcp-onering-history' && /^onering-\d+$/u.test(suffix)) {
      context.history++;
      const proof = historyProof(item);
      if (proof && (context.historyProofs ??= []).length < 32) context.historyProofs.push(proof);
      continue;
    }
    if (['vcp-system-snapshot', 'vcp-system-fallback'].includes(item.origin) && /^system-\d+$/u.test(suffix)) {
      context.system++;
      context.systemKind = item.origin === 'vcp-system-snapshot' ? 'snapshot' : 'fallback';
      continue;
    }
    const kind = originKinds.get(item.origin);
    if (!kind || !/^(rag-\d+-\d+|thread-\d+|window-\d+)$/u.test(suffix) || !suffix.startsWith(kind + '-') ||
        suffix.length > 48 || typeof item.text !== 'string' || !item.text.trim() ||
        item.text.length > 262144 || record.citations.length >= maxCitations) { record.truncated = true; continue; }
    let row, result;
    if (kind === 'rag') {
      const key = companionFile(host.home, item), matches = key ? byPath.all(key) : [];
      if (matches.length === 1) row = matches[0];
      const event = prepared.events?.[item.eventIndex];
      if (event?.type === 'RAG_RETRIEVAL_DETAILS' && event.dbName === 'Companion') {
        const entry = event.results?.[item.resultIndex];
        if (entry?.text === item.text && companionFile(host.home, entry) === key) result = entry;
      }
    } else if (idOk(item.source)) row = byId.get(item.source);
    if (!row || !idOk(row.id) || !validSum(row.checksum)) { record.truncated = true; continue; }
    const text = clean(item.text), body = clean(row.content || ''), digest = hash(text);
    let route;
    if (kind === 'thread' && (item.probeOrder !== undefined || item.parentNoteId !== undefined)) {
      const index = Number(suffix.slice('thread-'.length)), proof = threadPage?.[index];
      if (proof && proof.noteId === row.id && proof.checksum === row.checksum && proof.digest === digest &&
          proof.probeOrder === item.probeOrder && proof.parentNoteId === item.parentNoteId) {
        route = { probeOrder: proof.probeOrder, parentOrder: proof.parentOrder };
        threadPage[index] = undefined;
      } else record.truncated = true;
    }
    const matched = new Set(Array.isArray(result?.matchedTags) ? result.matchedTags : []);
    const tags = tagsOf(JSON.parse(row.tags_json || '[]')).slice(0, 12);
    record.citations.push({
      id: item.id, origin: item.origin, noteId: row.id, checksum: row.checksum,
      offset: body.indexOf(text), size: text.length, digest, ...route,
      score: finite(item.score), originalScore: finite(result?.originalScore), bm25Score: finite(result?.bm25Score),
      channel: channels.has(result?.source) ? result.source : undefined,
      rank: result && Number.isSafeInteger(item.resultIndex) ? item.resultIndex + 1 : undefined,
      tagIndexes: tags.flatMap((tag, index) => matched.has(tag) ? [index] : []),
    });
  }
  // One bounded receipt per request, including when supplied score fields
  // require the longest valid floating-point representation.
  if (context.historyProofs && Buffer.byteLength(JSON.stringify(record)) > 32768) delete context.historyProofs;
  while (Buffer.byteLength(JSON.stringify(record)) > 32768 && record.citations.length) {
    record.citations.pop();
    record.truncated = true;
  }
  return record;
}

function publicReceipt(row) {
  for (const key of ['prepared', 'completion']) {
    if (!row?.[key]?.includes('"messageEvidence"')) continue;
    const data = JSON.parse(row[key]);
    delete data.messageEvidence;
    row = { ...row, [key]: JSON.stringify(data) };
  }
  return row;
}
function saveTurn(host, owner, { id, prepared }) {
  // Pin the ledger version at preparation. A tool invoked in the same turn
  // may update that note before the answer is committed.
  const stored = { ...prepared };
  delete stored.messageEvidence;
  if (!stored.observationOnly) {
    try {
      guard(host, id);
      stored.messageEvidence = locate(host, owner, id, stored);
    } catch { /* A missing projection cannot change normal preparation. */ }
  }
  return publicReceipt(host.savePrepared(id, stored));
}
function preparedEvidence(host, owner, id, prepared) {
  // Older unfinished requests predate locator storage. They still have the
  // original quotations, which can be checked against the current files.
  const audience = authorization(host.home, owner, prepared.scope, id);
  if (prepared.requestId !== id || prepared.observationOnly) unavailable();
  const record = prepared.messageEvidence ?? locate(host, owner, id, prepared);
  if (record.audience !== audience || record.revision !== revision(host)) unavailable();
  return record;
}
function completeTurn(host, owner, { id, completion }) {
  const result = { ...completion };
  delete result.messageEvidence;
  let evidence;
  if (completion?.completed === true && !completion.withdrawn && !completion.observationOnly) {
    try {
      guard(host, id);
      const row = host.getPrepared(id);
      if (row?.prepared) evidence = preparedEvidence(host, owner, id, JSON.parse(row.prepared));
      else if (row?.completion) return JSON.parse(publicReceipt(row).completion);
    } catch { /* Missing evidence must never prevent prompt disposal. */ }
  }
  if (!evidence) return host.completePrepared(id, result);
  host.completePrepared(id, { ...result, messageEvidence: evidence });
  return result;
}

function verifiedQuote(note, ref) {
  if (note?.checksum !== ref.checksum || !idOk(ref.digest) || !Number.isSafeInteger(ref.size) || ref.size <= 0) return;
  const { raw, body } = note;
  // The host stores a body without the DailyNote header and Tag suffix.
  // A chunk can also include either end or span the entire physical file.
  const candidates = [raw.slice(0, ref.size), raw.slice(-ref.size)];
  if (ref.offset >= 0) candidates.push(body.slice(ref.offset, ref.offset + ref.size));
  return candidates.find(text => text.length === ref.size && hash(text) === ref.digest && raw.includes(text));
}

const indexedStores = new WeakSet();
function ownedPath(row) {
  if (row.state === 'archived') return row.note_path?.startsWith('已整理/' + row.id + '-') &&
    /^已整理\/[a-f0-9]{64}-(?:maintenance-)?[a-f0-9]{16}\.(txt|md)$/iu.test(row.note_path);
  return row.state === 'indexed' && /^Companion\/[^/\\:]+\.(?:txt|md)$/iu.test(row.note_path);
}

// The same parents are often cited by hundreds of diaries. Load their direct
// relationships once per request. UNION keeps cycles finite, and reverse
// propagation rejects every descendant of an unverified or withdrawn source.
function sourceGraph(host, roots, blockedIds, result) {
  const db = host.db, blocked = new Set(blockedIds);
  for (const row of db.prepare('SELECT id FROM tombstones').iterate()) blocked.add(row.id);
  if (blocked.has(result.requestId)) unavailable();
  if (!indexedStores.has(db)) {
    db.exec('CREATE INDEX IF NOT EXISTS diary_read_sources_note ON diary_read_sources(note_id,kind,id)');
    indexedStores.add(db);
  }
  const ids = JSON.stringify([...new Set(roots.filter(idOk))]);
  const nodes = new Map();
  const rows = db.prepare(
    "WITH RECURSIVE refs(id) AS (SELECT value FROM json_each(?)" +
    " UNION SELECT d.parent_id FROM refs r JOIN note_dependencies d ON d.child_id=r.id" +
    " UNION SELECT s.id FROM refs r JOIN diary_read_sources s ON s.note_id=r.id AND s.kind='note' LIMIT 2001)" +
    " SELECT r.id,m.state,m.note_path FROM refs r LEFT JOIN mutations m ON m.id=r.id");
  for (const row of rows.iterate(ids)) {
    if (nodes.size >= 2000) { result.truncated = true; break; }
    nodes.set(row.id, { unsafe: !idOk(row.id) || blocked.has(row.id) || !ownedPath(row), hasManagedParents: false,
      parents: new Set(), children: new Set(), reads: [], events: [], messages: [] });
  }
  const edges = db.prepare(
    "WITH selected(id) AS (SELECT value FROM json_each(?))" +
    " SELECT note_id AS child,id AS source,kind,0 AS derived FROM mutation_sources WHERE note_id IN selected" +
    " UNION ALL SELECT note_id,id,kind,1 FROM diary_read_sources WHERE note_id IN selected" +
    " UNION ALL SELECT child_id,parent_id,'note',2 FROM note_dependencies WHERE child_id IN selected" +
    " ORDER BY child LIMIT 200001");
  let count = 0;
  for (const edge of edges.iterate(JSON.stringify([...nodes.keys()]))) {
    if (++count > 200000) {
      // The current group was only partially read. No partial group may
      // authorize a note. Identifiers use the same ASCII order as SQLite.
      for (const [id, node] of nodes) if (id >= edge.child) node.unsafe = true;
      result.truncated = true;
      break;
    }
    const node = nodes.get(edge.child);
    if (!validId(edge.source) || blocked.has(edge.source)) node.unsafe = true;
    if (edge.kind === 'note') {
      const parent = nodes.get(edge.source);
      if (!parent) { node.unsafe = true; continue; }
      node.parents.add(parent);
      parent.children.add(node);
      if (edge.derived === 1) node.reads.push(edge.source);
      if (edge.derived === 2) node.hasManagedParents = true;
    } else if (edge.kind !== 'event' && edge.kind !== 'message') node.unsafe = true;
    else if (!edge.derived || blockedIds === undefined) {
      (edge.kind === 'event' ? node.events : node.messages).push(edge.source);
    }
  }
  const rejected = [];
  for (const node of nodes.values()) {
    if (!node.events.length) node.unsafe = true;
    if (node.unsafe) rejected.push(node);
  }
  for (const node of rejected) for (const child of node.children) {
    if (!child.unsafe) { child.unsafe = true; rejected.push(child); }
  }
  return id => {
    const node = nodes.get(id);
    if (!node || node.unsafe) return;
    // With the authoritative main-process deny list all ancestry was checked
    // above. Older clients need every transitive ID to do that check themselves.
    const events = new Set(node.events), messages = new Set(node.messages);
    if (blockedIds === undefined) {
      const seen = new Set([node]);
      for (const item of seen) {
        for (const event of item.events) events.add(event);
        for (const message of item.messages) messages.add(message);
        if (events.size + messages.size > 512) return;
        for (const parent of item.parents) seen.add(parent);
      }
    }
    return { reads: node.reads, hasManagedParents: node.hasManagedParents, sourceEventIds: [...events], sourceMessageIds: [...messages] };
  };
}

// VCP's native ingest normalizes blank lines and some symbols. A real hit
// need not be a byte substring of the journal. Compare the exact indexed
// chunk, document and path, then bind the index checksum to the managed
// journal. Never open a path supplied by a receipt or rerun retrieval.
function indexedReceipts(host, proofs) {
  const matches = new Map();
  if (!proofs.length) return matches;
  let db;
  try {
    const directory = path.join(host.home, 'VectorStore');
    const file = path.join(directory, 'knowledge_base.sqlite');
    if (!fs.lstatSync(directory).isDirectory() || !fs.lstatSync(file).isFile()) return matches;
    const Database = require('better-sqlite3');
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
    const chunk = db.prepare("SELECT c.file_id,c.content,f.path,f.checksum FROM chunks c JOIN files f ON f.id=c.file_id" +
      " WHERE c.id=? AND f.diary_name='Companion' AND length(c.content) BETWEEN 1 AND 262144");
    const journal = host.db.prepare("SELECT id,checksum,COALESCE(updated_at,created_at) AS changed FROM mutations" +
      " WHERE note_path=? AND state='indexed' LIMIT 2");
    const found = new Map();
    db.transaction(() => {
      for (const proof of proofs) {
        const { chunkId, digest, at } = proof;
        if (!found.has(chunkId)) {
          const row = chunk.get(chunkId);
          const key = row && companionFile(host.home, { sourceFile: row.path });
          const entries = key && journal.all(key);
          const note = entries?.length === 1 && entries[0];
          found.set(chunkId, note && idOk(note.id) && validSum(note.checksum) && note.checksum === row.checksum
            ? { id: note.id, checksum: note.checksum, changed: Date.parse(note.changed),
              digest: hash(JSON.stringify([row.file_id, key, row.content])) } : null);
        }
        const current = found.get(chunkId);
        if (current && current.digest === digest && (at === undefined || current.changed <= at)) {
          matches.set(proof, { id: current.id, checksum: current.checksum });
        }
      }
    })();
  } catch { matches.clear(); } // An unavailable or rebuilt index cannot prove an old hit.
  finally { db?.close(); }
  return matches;
}

async function project(host, requestId, references, receipt, blockedIds, chunks) {
  const result = { requestId, status: receipt?.status ?? 'unavailable', truncated: !!receipt?.truncated,
    citations: [], notes: [], writes: [], dependencies: [], ...(receipt && { context: receipt.context }) };
  const cache = new Map(), published = new Set();
  const writes = host.db.prepare("SELECT m.id,m.checksum,COALESCE(m.source_root,m.source_event) AS root FROM mutation_sources s" +
    " JOIN mutations m ON m.id=s.note_id WHERE s.kind='event' AND s.id=? AND m.state='indexed' LIMIT 21").all(requestId);
  const matched = indexedReceipts(host, chunks);
  const requested = new Set(references.map(ref => ref.id));
  for (const ref of matched.values()) if (requested.size < 128) requested.add(ref.id);
  const roots = [...(receipt?.citations ?? []).map(c => c.noteId),
    ...writes.slice(0, 20).map(row => row.id), ...requested];
  const sourcesFor = sourceGraph(host, roots, blockedIds, result);
  const maxNotes = blockedIds === undefined ? 80 : 160;
  let remaining = blockedIds === undefined ? 256 * 1024 : 512 * 1024, bytes = 0;
  const rowById = host.db.prepare("SELECT m.id,m.checksum,m.note_path,m.content,m.tags_json,m.state," +
    diaryDateSql('m') + " AS day FROM mutations m WHERE m.id=? AND m.state IN ('indexed','archived')" +
    " AND NOT EXISTS (SELECT 1 FROM managed_operation_sources s JOIN managed_operations o USING(operation_id)" +
    " WHERE s.note_id=m.id AND o.state NOT IN ('indexed','conflict','withdrawn'))");
  async function verify(id) {
    if (!idOk(id)) return;
    if (cache.has(id)) return cache.get(id);
    if (cache.size >= maxNotes * 2 || bytes >= 16 * 1024 * 1024) { result.truncated = true; return; }
    cache.set(id, null);
    const sources = sourcesFor(id);
    if (!sources) return;
    const row = rowById.get(id);
    if (!row || !ownedPath(row) || !validSum(row.checksum) || !validDate(row.day)) return;
    const archived = row.state === 'archived';
    const { reads, sourceEventIds, sourceMessageIds } = sources;
    const actual = await host.managed.physical(row.note_path, true);
    if (actual?.checksum !== row.checksum) return;
    bytes += actual.info.size;
    const raw = clean(actual.text), body = clean(row.content || '');
    const tagOrder = tagsOf(JSON.parse(row.tags_json || '[]')).slice(0, 12);
    const tags = tagOrder.filter(tag => raw.includes(tag));
    const note = { id, checksum: row.checksum, diaryDate: row.day, tags,
      excerpt: excerpt(body && raw.includes(body) ? body : raw), sourceEventIds, sourceMessageIds, ...(archived && { archived: true }) };
    const entry = { raw, body, checksum: row.checksum, note, reads, hasManagedParents: sources.hasManagedParents, tagOrder };
    cache.set(id, entry);
    return entry;
  }
  async function preload(ids) {
    // Keep verification identical to a managed journal read. Bound open
    // files, and wait for every read before releasing this domain's lock.
    const pending = [...new Set(ids)].filter(id => !cache.has(id));
    for (let i = 0; i < pending.length; i += 8) {
      const batch = await Promise.allSettled(pending.slice(i, i + 8).map(verify));
      for (const item of batch) if (item.status === 'rejected') throw item.reason;
    }
  }
  function include(entry, expected, allowArchived = false) {
    if (!entry || expected && entry.checksum !== expected || entry.note.archived && !allowArchived) {
      result.truncated = true; return false;
    }
    const note = entry.note;
    if (published.has(note.id)) return true;
    const size = Buffer.byteLength(JSON.stringify(note));
    if (published.size >= maxNotes || size > remaining) { result.truncated = true; return false; }
    remaining -= size;
    published.add(note.id);
    result.notes.push(note);
    return true;
  }
  await preload(roots);
  const admitted = new Map();
  for (const ref of receipt?.citations ?? []) {
    const entry = cache.get(ref.noteId);
    const text = verifiedQuote(entry, ref);
    if (!text || !include(entry, ref.checksum, true)) { result.truncated = true; continue; }
    const { id, origin, noteId, rank, score, originalScore, bm25Score, channel } = ref;
    const matchedTags = ref.tagIndexes.map(i => entry.tagOrder[i]).filter(tag => entry.note.tags.includes(tag));
    const citation = { id, origin, noteId, rank, score, originalScore, bm25Score, channel,
      excerpt: excerpt(text), ...(matchedTags.length && { matchedTags }) };
    if (origin === 'vcp-memory-thread' && Number.isSafeInteger(ref.probeOrder) && ref.probeOrder > 0 &&
        ref.probeOrder <= 64 && !admitted.has(ref.probeOrder)) {
      citation.probeOrder = ref.probeOrder;
      admitted.set(ref.probeOrder, { citation, parentOrder: ref.parentOrder });
    }
    result.citations.push(citation);
  }
  // The exact parent chunk must still have a valid quote on this page.
  // Another chunk of the same note cannot stand in for a missing parent.
  for (const { citation, parentOrder } of admitted.values()) {
    if (parentOrder === undefined) continue;
    const parent = admitted.get(parentOrder)?.citation;
    if (parent && parentOrder < citation.probeOrder && parent.noteId !== citation.noteId) citation.parentNoteId = parent.noteId;
    else result.truncated = true;
  }
  // An update adds a source to the existing note. Only the operation whose
  // output checksum is still current may be shown as a write by this turn.
  const operation = host.db.prepare("SELECT o.kind,COALESCE(json_extract(o.plan_json,'$.payload.sourceRootEventId')," +
    " json_extract(o.plan_json,'$.payload.sourceEventId')) AS root FROM managed_operation_sources s" +
    " JOIN managed_operations o USING(operation_id) WHERE s.note_id=? AND o.state='indexed' AND" +
    " (json_extract(o.plan_json,'$.newChecksum')=? OR json_extract(o.plan_json,'$.crystal.checksum')=?) LIMIT 1");
  if (writes.length > 20) result.truncated = true;
  for (const row of writes.slice(0, 20)) {
    const change = operation.get(row.id, row.checksum, row.checksum);
    if ((change || row).root !== requestId || !include(cache.get(row.id), row.checksum)) continue;
    result.writes.push({ id: row.id, checksum: row.checksum, kind: change?.kind ?? 'remember' });
  }
  // A legacy receipt with only a note ID can locate a current indexed note,
  // but cannot establish which archived revision was read at the time.
  for (const ref of references) include(cache.get(ref.id), ref.checksum, validSum(ref.checksum));
  for (const [index, proof] of chunks.entries()) {
    const ref = matched.get(proof);
    if (!ref || !requested.has(ref.id) || !include(cache.get(ref.id), ref.checksum)) {
      result.truncated = true;
      continue;
    }
    (result.verifiedChunks ??= []).push({ index, ...ref });
  }
  // One hop of verified sources, including the exact archived originals of
  // an organization operation. Never expose plan_json, oldText or paths.
  const maxEdges = blockedIds === undefined ? 80 : 4096;
  const perChild = blockedIds === undefined ? 20 : 128;
  const parents = host.db.prepare("SELECT d.parent_id AS id,o.kind,json_extract(j.value,'$.expectedChecksum') AS expected" +
    " FROM note_dependencies d JOIN managed_operations o USING(operation_id)" +
    " JOIN json_each(o.plan_json,CASE WHEN o.kind='organize' THEN '$.sources' ELSE '$.evidence' END) j" +
    " WHERE d.child_id=? AND o.state='indexed' AND json_extract(j.value,'$.id')=d.parent_id LIMIT ?");
  const groups = [];
  for (const childId of published) {
    const child = cache.get(childId);
    if (!child.hasManagedParents && !child.reads.length) continue;
    const managed = child.hasManagedParents ? parents.all(childId, perChild + 1) : [];
    const known = [], extra = [];
    function queue(link) {
      if (link.id === childId || link.kind !== 'read' && !validSum(link.expected)) return;
      const list = published.has(link.id) ? known : extra;
      if (list.length < perChild) list.push(link);
      else result.truncated = true;
    }
    for (const link of managed) queue(link);
    for (const id of child.reads) queue({ id, kind: 'read' });
    if (known.length + extra.length > perChild) result.truncated = true;
    groups.push({ childId, known, extra: extra.slice(0, perChild - known.length) });
  }
  // Prefer edges whose endpoints have already been checked. In a dense graph
  // distribute a bounded edge budget across roots instead of losing whole
  // branches from the end of the list. Only new endpoints need file reads.
  function connect(childId, link) {
    if (result.dependencies.length >= maxEdges) { result.truncated = true; return; }
    if (!include(cache.get(link.id), link.expected, link.kind === 'organize')) return;
    result.dependencies.push({ parentId: link.id, childId, kind: link.kind === 'update' ? 'annotation' : link.kind });
  }
  const pending = new Set(), deferred = [];
  for (let i = 0; i < perChild; i++) {
    for (const { childId, known, extra } of groups) {
      if (known[i]) connect(childId, known[i]);
      const link = extra[i];
      if (!link) continue;
      if (!pending.has(link.id) && pending.size >= maxNotes - published.size) { result.truncated = true; continue; }
      pending.add(link.id);
      deferred.push({ childId, link });
    }
  }
  if (deferred.length) {
    if (result.dependencies.length >= maxEdges) result.truncated = true;
    else {
      await preload(pending);
      for (const { childId, link } of deferred) connect(childId, link);
    }
  }
  return result;
}

async function readMessageMemory(home, owner, getHost, payload) {
  try {
    const { requestId, scope, references = [], chunks = [], blockedIds, ...extra } = payload;
    const audience = authorization(home, owner, scope, requestId);
    const maxReferences = blockedIds === undefined ? 50 : 128;
    if (!Array.isArray(chunks) || chunks.length > 512 || (chunks.length && blockedIds === undefined) ||
        chunks.some(c => !Number.isSafeInteger(c?.chunkId) || c.chunkId <= 0 || !idOk(c.digest) ||
          !Number.isSafeInteger(c.at) || c.at <= 0 || Object.keys(c).some(k => !['chunkId','digest','at'].includes(k)))) unavailable();
    if (blockedIds !== undefined && (!Array.isArray(blockedIds) || blockedIds.length > 16384 ||
        !blockedIds.every(validId) || new Set(blockedIds).size !== blockedIds.length)) unavailable();
    if (Object.keys(extra).length || !Array.isArray(references) || references.length > maxReferences ||
        references.some(r => !idOk(r?.id) || r.checksum !== undefined && !validSum(r.checksum) ||
          Object.keys(r).some(key => key !== 'id' && key !== 'checksum'))) unavailable();
    const host = getHost();
    guard(host, requestId);
    const version = revision(host);
    const stored = host.getPrepared(requestId);
    const completed = stored?.completion && JSON.parse(stored.completion);
    const receipt = stored?.prepared ? preparedEvidence(host, owner, requestId, JSON.parse(stored.prepared)) : completed?.messageEvidence;
    if (receipt && receipt.audience !== audience) unavailable();
    const changed = !!receipt && receipt.revision !== version;
    if (changed && (stored.prepared || !completed?.completed || completed.withdrawn ||
      !/^\d+$/u.test(receipt.revision) || Number(receipt.revision) >= Number(version))) unavailable();
    // A withdrawn context can no longer attest to OneRing or system counts.
    // Only re-open exact, locally provable locators. project() checks the
    // entire dependency chain and physical text, not just the note ID.
    const result = await project(host, requestId, references,
      changed ? { ...receipt, context: { history: 0, system: 0 } } : receipt, blockedIds, chunks);
    if (changed && !result.citations.length) result.status = 'unavailable';
    guard(host, requestId);
    if (revision(host) !== version) unavailable();
    return result;
  } catch (error) {
    // The host may need to reopen a source-only worker to finish a pending
    // withdrawal. Preserve this signal without returning filesystem errors.
    if (error.code === 'MEMORY_SOURCE_WITHDRAWAL_PENDING') throw error;
    unavailable();
  }
}

// Same-domain tool receipts can retain the native ranks and IDs. Add a
// separate noteId only if the file, content, version and ancestry still match.
// This optional projection cannot change whether the tool returns its hits.
async function attachTurnReferences(host, retrieval) {
  try {
    const hits = retrieval.results;
    if (!Array.isArray(hits) || !hits.length || hits.length > 64) return retrieval;
    const version = revision(host);
    const find = host.db.prepare("SELECT id,checksum FROM mutations WHERE note_path=? AND state='indexed' LIMIT 2");
    const paths = new Map();
    const keys = hits.map(hit => {
      if (!hit?.text || typeof hit.text !== 'string' || hit.diaryName && hit.diaryName !== 'Companion') return;
      const key = companionFile(host.home, hit);
      if (key && !paths.has(key)) {
        const rows = find.all(key);
        if (rows.length === 1 && idOk(rows[0].id) && validSum(rows[0].checksum)) paths.set(key, rows[0]);
      }
      return key;
    });
    if (!paths.size) return retrieval;
    const sources = sourceGraph(host, [...paths.values()].map(row => row.id), [], {});
    const files = [...paths];
    for (let i = 0; i < files.length; i += 4) {
      await Promise.allSettled(files.slice(i, i + 4).map(async ([key, row]) => {
        if (!sources(row.id)) return;
        const actual = await host.managed.physical(key, true);
        if (actual?.checksum === row.checksum) row.text = clean(actual.text);
      }));
    }
    host.assertWithdrawalsSettled();
    if (revision(host) !== version) return retrieval;
    const proofs = hits.map((hit, i) => {
      const key = keys[i], row = paths.get(key);
      const chunkId = hit.chunkId ?? hit.id;
      if (!row?.text || !Number.isSafeInteger(chunkId) || !Number.isSafeInteger(hit.fileId) ||
          !hit.text.trim() || row.text.includes(clean(hit.text))) return;
      return { chunkId, digest: hash(JSON.stringify([hit.fileId, key, hit.text])) };
    });
    const indexed = indexedReceipts(host, proofs.filter(Boolean));
    return { ...retrieval, results: hits.map((hit, index) => {
      const row = paths.get(keys[index]);
      const match = indexed.get(proofs[index]);
      if (!row?.text || !hit.text.trim() || (!row.text.includes(clean(hit.text)) &&
          !(match?.id === row.id && match.checksum === row.checksum)) ||
          hit.checksum && hit.checksum !== row.checksum || hit.noteId && hit.noteId !== row.id) return hit;
      return { ...hit, noteId: row.id, checksum: row.checksum };
    }) };
  } catch { return retrieval; }
}

module.exports = { readMessageMemory, saveTurn, completeTurn, publicReceipt, attachTurnReferences };
