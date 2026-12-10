/* global require, module */
// The native worker journals source withdrawal and its revision atomically in
// SQLite WAL. A read-only connection can observe them during vector work.
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.file, { readOnly: true });
let result;
try {
  db.exec('PRAGMA query_only=ON; BEGIN');
  if (workerData.limit !== undefined) {
    // A legacy home must complete the managed observation migration before it can be browsed.
    const migrated = db.prepare("SELECT 1 FROM metadata WHERE key='presence-observation-isolation-v1' AND value=1").get();
    result = migrated ? module.exports.readJournalPage(db, workerData.limit) : null;
  } else {
    const revision = db.prepare("SELECT value FROM metadata WHERE key='forget-revision'").get()?.value ?? 0;
    const sourceEventIds = [], sourceMessageIds = [];
    for (const row of db.prepare("SELECT kind,id FROM tombstones WHERE kind IN ('event','message')").iterate()) {
      (row.kind === 'event' ? sourceEventIds : sourceMessageIds).push(row.id);
    }
    result = { revision: String(revision), sourceEventIds, sourceMessageIds };
  }
  db.exec('COMMIT');
} finally { db.close(); }
parentPort.postMessage(result);
