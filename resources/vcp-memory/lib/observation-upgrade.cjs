'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const key = 'presence-observation-isolation-v1';
const diaryRequest = /^presence-diary-(?:[a-f0-9-]{36}|[a-f0-9]{64})-\d+$/;
const headers = [
  '[原始发言者 {"id":"presence-system-audio","name":"电脑音轨自动转写（说话者未知）"}]',
  '[原始发言者 {"id":"presence-journal","name":"陪伴观察记录"}]',
];
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function compact(db) {
  db.exec('VACUUM');
  const checkpoint = db.pragma('wal_checkpoint(TRUNCATE)')[0];
  if (checkpoint?.busy) throw Error('Observation cleanup is waiting for a previous database reader.');
}

// The original frontend shared its OneRing stream with real private chat. Only the
// app-authored source header at the start of a user row proves automatic admission.
// In particular, a real speaker quoting such a header in the middle of a message is safe.
function retireObservationInputs(adapter, runtimeDir, companionId) {
  if (typeof companionId !== 'string' || !companionId || path.basename(companionId) !== companionId || /[\\/\0]/.test(companionId))
    return;
  if (adapter.prepare('SELECT 1 FROM metadata WHERE key=? AND value=1').get(key)) return;
  const legacy = adapter
    .prepare(
      `SELECT id,
    CASE WHEN json_valid(prepared) THEN json_extract(prepared,'$.metadata.oneRing.turnId') END AS turnId
    FROM requests WHERE id GLOB 'presence-diary-*' AND
      (CASE WHEN json_valid(prepared) THEN COALESCE(json_extract(prepared,'$.observationOnly'),0) ELSE 0 END)=0 AND
      (CASE WHEN json_valid(completion) THEN COALESCE(json_extract(completion,'$.observationOnly'),0) ELSE 0 END)=0`
    )
    .all()
    .filter((r) => diaryRequest.test(r.id));
  // Keep a persistent work marker before erasing a receipt. A crash before compaction
  // must still checkpoint the old WAL even when all old rows have already disappeared.
  const unfinished = !!adapter.prepare('SELECT 1 FROM metadata WHERE key=? AND value=0').get(key);
  const mark = () => adapter.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,0)').run(key);
  if (legacy.length) mark();
  const file = path.join(runtimeDir, 'Plugin', 'OneRing', 'data', companionId + '.db');
  if (fs.existsSync(file)) {
    const home = path.dirname(adapter.name);
    const expected = path.resolve(fs.realpathSync(home), path.relative(home, file));
    const canonical = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);
    if (canonical(fs.realpathSync(file)) !== canonical(expected))
      throw Error('Observation cleanup cannot follow a linked OneRing database.');
    const ring = new Database(path.toNamespacedPath(file), { fileMustExist: true });
    try {
      const matches = (field) => headers.map(() => `instr(${field},?)=1`).join(' OR ');
      const ids = hasTable(ring, 'messages')
        ? ring
            .prepare(
              `SELECT id FROM messages WHERE agentName=? AND frontendSource='WorldlineBox'
        AND role='user' AND (${matches('content')})`
            )
            .all(companionId, ...headers)
        : [];
      const hasSnapshots = hasTable(ring, 'oneRingPostSnapshots');
      const snapshots =
        hasSnapshots &&
        ring
          .prepare(
            `SELECT 1 FROM oneRingPostSnapshots WHERE agentName=? AND frontendSource='WorldlineBox'
        AND role='user' AND (${matches('contentPreview')}) LIMIT 1`
          )
          .get(companionId, ...headers);
      if (ids.length || snapshots || legacy.length || unfinished) {
        mark();
        ring.pragma('secure_delete = ON');
        ring.transaction(() => {
          for (const { id } of ids) {
            if (hasSnapshots) ring.prepare('DELETE FROM oneRingPostSnapshots WHERE agentName=? AND dbId=?').run(companionId, id);
            ring.prepare('DELETE FROM messages WHERE agentName=? AND id=?').run(companionId, id);
          }
          if (snapshots)
            ring
              .prepare(
                `DELETE FROM oneRingPostSnapshots WHERE agentName=? AND frontendSource='WorldlineBox'
            AND role='user' AND (${matches('contentPreview')})`
              )
              .run(companionId, ...headers);
          if (hasTable(ring, 'postTurns'))
            for (const row of legacy)
              if (typeof row.turnId === 'string')
                ring
                  .prepare('DELETE FROM postTurns WHERE agentName=? AND frontendSource=? AND turnId=?')
                  .run(companionId, 'WorldlineBox', row.turnId);
        })();
        compact(ring);
      }
    } finally {
      ring.close();
    }
  }
  if (legacy.length || unfinished) {
    adapter.pragma('secure_delete = ON');
    adapter.transaction(() => {
      // Only old unresolved preparations contain input. Completed receipts remain
      // a durable idempotency barrier for previously published diaries.
      const remove = adapter.prepare('DELETE FROM requests WHERE id=? AND completion IS NULL');
      for (const row of legacy) remove.run(row.id);
    })();
    compact(adapter);
  }
  adapter.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,1)').run(key);
}
module.exports = { retireObservationInputs, upgradeKey: key };
