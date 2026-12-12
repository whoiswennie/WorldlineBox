'use strict';
// Shared by the managed runtime and the desktop read-only journal reader.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const checksum = text => crypto.createHash('md5').update(text).digest('hex');
const error = (code, message) => Object.assign(new Error(message), { code });
const samePath = (a, b) => path.relative(a, b) === '';
const tagsOf = value => [...new Set((typeof value === 'string' ? value.split(/[,，、\n]/u) : Array.isArray(value) ? value : [])
  .map(tag => String(tag).trim()).filter(Boolean))].slice(0, 32).map(tag => Array.from(tag).slice(0, 64).join(''));
const idOk = id => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id);

function journalNotePath(home, relative) {
  const root = path.join(home, 'dailynote'), absolute = path.resolve(root, relative), part = path.relative(root, absolute);
  if (!part || part === '..' || part.startsWith('..' + path.sep) || path.isAbsolute(part)) throw new Error('Memory path escapes this domain');
  return absolute;
}

// Both the runtime and desktop reader verify the physical owned file. Only
// the runtime may write back tags for legacy records.
class JournalReader {
  constructor(db, home, readOnly = true) { this.db = db; this.home = home; this.readOnly = readOnly; }
  row(id) { if (!idOk(id)) throw new TypeError('Owned note ID is required.'); const row = this.db.prepare('SELECT * FROM mutations WHERE id=?').get(id);
    if (!row || ['forgotten', 'withdrawing'].includes(row.state) || this.db.prepare("SELECT 1 FROM tombstones WHERE kind='note' AND id=?").get(id)) throw error('MEMORY_NOTE_UNAVAILABLE', 'The owned note is unavailable in this domain.'); return row; }
  async physicalInfo(relative, allowMissing = false) {
    const root = path.join(this.home, 'dailynote'), absolute = journalNotePath(this.home, relative);
    const parts = path.relative(root, absolute).split(path.sep); let current = root;
    for (const part of ['', ...parts.slice(0, -1)]) {
      if (part) current = path.join(current, part);
      const info = await fs.lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await fs.realpath(current), current)) throw error('MEMORY_OUTCOME_UNKNOWN', 'Managed note directory is not a physical owned directory.');
    }
    let info; try { info = await fs.lstat(absolute); } catch (cause) { if (allowMissing && cause.code === 'ENOENT') return null; throw cause; }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || !samePath(await fs.realpath(absolute), absolute)) throw error('MEMORY_OUTCOME_UNKNOWN', 'Managed note is not an owned regular file.');
    return { absolute, info };
  }
  async physical(relative, allowMissing = false) {
    const entry = await this.physicalInfo(relative, allowMissing);
    if (!entry) return null;
    const { absolute, info } = entry;
    const text = await fs.readFile(absolute, 'utf8'), after = await fs.lstat(absolute);
    if (!after.isFile() || after.nlink !== 1 || info.size !== after.size || info.mtimeMs !== after.mtimeMs || info.ino !== after.ino) throw error('MEMORY_OUTCOME_UNKNOWN', 'Managed note changed during verification.');
    return { absolute, text, checksum: checksum(text), info: after };
  }
  async readNote({ id }) {
    const row = this.row(id);
    if (this.db.prepare("SELECT 1 FROM managed_operation_sources s JOIN managed_operations o USING(operation_id) WHERE s.note_id=? AND o.state='unknown' LIMIT 1").get(id)) throw error('MEMORY_OUTCOME_UNKNOWN', 'This note belongs to an unresolved mutation.');
    if (!row.note_path || ['writing', 'failed', 'unknown'].includes(row.state)) throw error('MEMORY_OUTCOME_UNKNOWN', 'This note has no confirmed current file version.');
    const actual = await this.physical(row.note_path);
    if (actual.checksum !== row.checksum) throw error('MEMORY_OUTCOME_UNKNOWN', 'The note file differs from its last confirmed version.');
    let tags = row.tags_json ? JSON.parse(row.tags_json) : null;
    if (!tags) { const line = actual.text.trimEnd().split('\n').at(-1); tags = /^Tag:\s*/iu.test(line) ? tagsOf(line.replace(/^Tag:\s*/iu, '')) : [];
      if (!this.readOnly) this.db.prepare('UPDATE mutations SET tags_json=? WHERE id=?').run(JSON.stringify(tags), id); }
    return { id, content: row.content || '', checksum: actual.checksum, indexState: row.state, tags, createdAt: row.created_at, updatedAt: row.updated_at || row.created_at,
      sourceEventId: row.source_root || row.source_event, sourceMessageIds: JSON.parse(row.source_messages || '[]') };
  }
}

function journalFilter({ query = '', tag = '', cursor, fromDate, toDate, indexedOnly = false, limit = indexedOnly ? 20 : 30 } = {}, dated = false, validDate) {
  if (dated && !indexedOnly) throw new TypeError('Date-filtered maintenance requires the indexed diary catalog.');
  if (typeof indexedOnly !== 'boolean' || typeof query !== 'string' || query.length > 4000 || typeof tag !== 'string' || tag.length > 64 || !Number.isSafeInteger(limit) || limit < 1 || limit > (indexedOnly ? 20 : 60)) throw new TypeError('Invalid memory catalog filter.');
  const escape = value => value.replace(/[\\%_]/gu, '\\$&');
  let boundary; if (cursor) { if (typeof cursor !== 'string' || cursor.length > 1024) throw new TypeError('Invalid memory catalog cursor.');
    try { boundary = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new TypeError('Invalid memory catalog cursor.'); }
    const valid = dated ? Array.isArray(boundary) && boundary.length === 5 && validDate(boundary[0]) && typeof boundary[1] === 'string'
      && idOk(boundary[2]) && boundary[3] === (fromDate ?? null) && boundary[4] === (toDate ?? null)
      : Array.isArray(boundary) && boundary.length === 2 && typeof boundary[0] === 'string' && idOk(boundary[1]);
    if (!valid) throw new TypeError('Invalid memory catalog cursor.'); }
  const where = ["state NOT IN ('forgotten','withdrawing')"], values = [];
  if (query) { where.push("content LIKE ? ESCAPE '\\'"); values.push('%' + escape(query) + '%'); }
  if (tag) { where.push("EXISTS(SELECT 1 FROM json_each(COALESCE(tags_json,'[]')) WHERE value=?)"); values.push(tag); }
  return { limit, where, values, boundary };
}

function readJournalPage(db, limit, where = ["state NOT IN ('forgotten','withdrawing')"], values = [], boundary, stats = {}) {
  // Only reuse aggregates on the same connection and SQLite snapshot revision.
  // Never cache note bodies or pages. Keep just the latest filter per journal.
  const filter = where.join(' AND '), key = JSON.stringify([filter, ...values]);
  if (stats.key !== key) {
    const total = db.prepare(`SELECT COUNT(*) AS n FROM mutations WHERE ${filter}`).get(...values).n;
    const tags = db.prepare(`SELECT j.value AS name,COUNT(*) AS count FROM mutations m,json_each(COALESCE(m.tags_json,'[]')) j WHERE ${filter}
      GROUP BY j.value ORDER BY count DESC,j.value LIMIT 100`).all(...values);
    Object.assign(stats, { key, total, tags });
  }
  const { total, tags } = stats;
  // With no fences the covering state index suffices. On a fenced journal
  // preserve the exact counts, including legacy unresolved mutations.
  stats.liveEligibleCount ??= !db.prepare("SELECT 1 FROM tombstones LIMIT 1").get()
    && !db.prepare("SELECT 1 FROM managed_operations WHERE state NOT IN ('indexed','conflict','withdrawn') AND state='unknown' LIMIT 1").get()
    ? db.prepare("SELECT COUNT(*) AS n FROM mutations WHERE state='indexed'").get().n
    : db.prepare(`SELECT COUNT(*) AS n FROM mutations m WHERE m.state='indexed'
    AND NOT EXISTS(SELECT 1 FROM managed_operation_sources s JOIN managed_operations o USING(operation_id) WHERE s.note_id=m.id AND o.state='unknown')
    AND NOT EXISTS(SELECT 1 FROM tombstones t WHERE t.kind='note' AND t.id=m.id)
    AND NOT EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=m.id)`).get().n;
  const liveEligibleCount = stats.liveEligibleCount;
  if (boundary) { where.push('(created_at,id)<(?,?)'); values.push(...boundary); }
  // Older journals may predate marking the organized output itself unknown.
  // Project the durable operation fence as well as the cached note state.
  const unresolved = `m.state='unknown' OR EXISTS(SELECT 1 FROM managed_operation_sources s JOIN managed_operations o USING(operation_id) WHERE s.note_id=m.id AND o.state='unknown')`;
  const rows = db.prepare(`SELECT m.id,CASE WHEN ${unresolved} THEN '' ELSE substr(m.content,1,240) END AS content,m.checksum,
    CASE WHEN ${unresolved} THEN 'unknown' ELSE m.state END AS state,m.tags_json,m.created_at,m.updated_at FROM mutations m
    WHERE ${where.join(' AND ')} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...values, limit + 1);
  const more = rows.length > limit, selected = rows.slice(0, limit), last = selected.at(-1);
  return { liveEligibleCount, items: selected.map(row => ({ id: row.id, content: row.content || '', checksum: row.checksum, indexState: row.state, tags: row.tags_json ? JSON.parse(row.tags_json) : [],
    tagsKnown: row.tags_json !== null, createdAt: row.created_at, updatedAt: row.updated_at || row.created_at })), total, tags,
    ...(more && last ? { nextCursor: Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url') } : {}) };
}
module.exports = { readJournalPage, journalFilter, JournalReader, journalNotePath, tagsOf, samePath, checksum, error, idOk };
