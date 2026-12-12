/* global require, module */
// The adapter commits withdrawal fences and journal revisions in SQLite WAL.
// This worker is serialized by MemoryJournal. It never opens a writer or
// contacts the model, and retains only one audience at a time.
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { lstatSync } = require('node:fs');
const { dirname } = require('node:path');
let current;

function connection(file) {
  const info = lstatSync(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) throw Error('来源账本路径无效。');
  const identity = [info.dev, info.ino, info.birthtimeNs].join(':');
  if (current && current.file === file && current.identity === identity) return current;
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (sidecar && (!sidecar.isFile() || sidecar.nlink !== 1)) throw Error('来源账本辅助文件路径无效。');
  }
  current?.db.close();
  current = undefined;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');
    current = { db, file, identity };
    return current;
  } catch (error) { db.close(); throw error; }
}

// Native maintenance_work is the authority for age-based rechecks. An initial
// pending version has no available_at until its first analysis. The other
// pending versions are indexed in chronological order. Never read note bodies
// or enumerate inactive/reviewed/derived versions just to verify a reminder.
function earliestOrganization(db, settlingMs) {
  if (!db.prepare("SELECT 1 FROM metadata WHERE key='maintenance-work-v1' AND value=1").get()) return;
  const work = db.prepare(`SELECT w.available_at,w.error,w.checksum,m.state,m.created_at,m.checksum AS current,
    EXISTS(SELECT 1 FROM tombstones WHERE kind='note' AND id=w.note_id) OR
    EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=w.note_id) AS blocked
    FROM maintenance_work w INDEXED BY maintenance_work_ready LEFT JOIN mutations m ON m.id=w.note_id
    WHERE w.kind='organize' AND w.state=? ORDER BY w.available_at,w.sequence LIMIT 129`);
  let first = Infinity;
  for (const state of ['processing','review','pending']) {
    let examined = 0;
    for (const item of work.iterate(state)) {
      if (++examined > 128) return; // An inconclusive probe cannot retire a check.
      if (item.blocked || ['archived','forgotten'].includes(item.state)) continue;
      if (item.state !== 'indexed' || item.checksum !== item.current || item.error) return;
      const scheduled = state === 'pending' && item.available_at > 0;
      const due = scheduled ? item.available_at : Date.parse(item.created_at) + settlingMs;
      if (!Number.isSafeInteger(due)) return;
      first = Math.min(first, due);
      if (scheduled) break;
    }
  }
  return first === Infinity ? null : first;
}

async function read(entry, request) {
  const { db } = entry;
  if (request.kind === 'sources') {
    const revision = db.prepare("SELECT value FROM metadata WHERE key='forget-revision'").get()?.value ?? 0;
    const sourceEventIds = [], sourceMessageIds = [];
    for (const row of db.prepare("SELECT kind,id FROM tombstones WHERE kind IN ('event','message')").iterate()) {
      (row.kind === 'event' ? sourceEventIds : sourceMessageIds).push(row.id);
    }
    return { revision: String(revision), sourceEventIds, sourceMessageIds };
  }
  // A legacy home must finish the managed observation migration before browsing.
  if (!db.prepare("SELECT 1 FROM metadata WHERE key='presence-observation-isolation-v1' AND value=1").get()) return null;
  if (request.kind === 'maintenance') {
    const { sources, settlingMs } = request.input;
    if (sources.length > 48) return null;
    const revision = String(db.prepare("SELECT value FROM metadata WHERE key='forget-revision'").get()?.value ?? 0);
    const note = db.prepare(`SELECT state,checksum,EXISTS(SELECT 1 FROM tombstones WHERE kind='note' AND id=m.id) OR
      EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=m.id) AS blocked
      FROM mutations m WHERE id=?`);
    const stale = [];
    for (const { id, checksum } of sources) {
      const row = note.get(id);
      if (row && (row.blocked || ['archived','forgotten'].includes(row.state) ||
        row.state === 'indexed' && /^[a-f0-9]{32}$/u.test(row.checksum) && /^[a-f0-9]{32}$/u.test(checksum) &&
        row.checksum !== checksum)) stale.push(id);
    }
    return { revision, stale, earliest: settlingMs ? earliestOrganization(db, settlingMs) : undefined };
  }
  if (request.kind === 'indexed') {
    // Probe only outstanding writer receipts by primary key. Never enumerate
    // the user's archive, send bodies across threads or index derived output.
    const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
    const operation = db.prepare(`SELECT state,json_extract(receipt_json,'$.id') AS note,updated_at
      FROM managed_operations WHERE operation_id=? AND kind=?`);
    const note = db.prepare(`SELECT state,source_event,created_at,checksum,
      EXISTS(SELECT 1 FROM mutation_sources s WHERE s.note_id=m.id AND s.kind='event') AS sourced,
      EXISTS(SELECT 1 FROM tombstones WHERE kind='note' AND id=m.id) OR
      EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=m.id) AS blocked
      FROM mutations m WHERE id=?`);
    return request.input.slice(0,32).map(({ id, operation:kind }) => {
      let noteId = digest(id), at;
      const discard = { id, state:'discard' }, pending = { id, state:'pending' };
      if (kind !== 'remember') {
        const op = operation.get(id,kind);
        if (!op) return pending;
        if (['withdrawn','conflict','unknown'].includes(op.state)) return discard;
        if (op.state !== 'indexed' || !op.note) return pending;
        noteId = op.note; at = op.updated_at;
      }
      const row = note.get(noteId);
      if (!row) return { ...pending, missing:true };
      if (['writing','pending'].includes(row.state)) return pending;
      if (row.blocked || !row.sourced || row.state !== 'indexed' || !/^[a-f0-9]{32}$/u.test(row.checksum) ||
        kind==='remember' && row.source_event !== id) return discard;
      return { id, state:'indexed', noteId, at:at ?? row.created_at };
    });
  }
  if (request.kind === 'note') return new module.exports.JournalReader(db, dirname(entry.file)).readNote(request.input);
  const { limit, where, values, boundary } = module.exports.journalFilter(request.input);
  // data_version is meaningful only across reads on this same connection.
  // Query inside the transaction, after the migration check pins the snapshot.
  const version = db.prepare('PRAGMA data_version').get().data_version;
  if (entry.version !== version) { entry.stats = {}; entry.version = version; }
  return module.exports.readJournalPage(db, limit, where, values, boundary, entry.stats);
}

parentPort.on('message', async ({ file, request }) => {
  if (!file) { current?.db.close(); parentPort.close(); return; }
  try {
    const entry = connection(file);
    entry.db.exec('BEGIN');
    const previous = entry.stats?.tags;
    let result;
    try { result = await read(entry, request); entry.db.exec('COMMIT'); }
    catch (error) { entry.db.exec('ROLLBACK'); throw error; }
    parentPort.postMessage({ result, reused: request.kind === 'catalog' && !!previous && result?.tags === previous });
  } catch (error) {
    parentPort.postMessage({ error: { message: error.message, code: error.code } });
  }
});
