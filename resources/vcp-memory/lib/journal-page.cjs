'use strict';
// Shared by the managed runtime and the desktop read-only journal reader.
function readJournalPage(db, limit, where = ["state NOT IN ('forgotten','withdrawing')"], values = [], boundary) {
  const filter = where.join(' AND '), total = db.prepare(`SELECT COUNT(*) AS n FROM mutations WHERE ${filter}`).get(...values).n;
  const liveEligibleCount = db.prepare(`SELECT COUNT(*) AS n FROM mutations m WHERE m.state='indexed'
    AND NOT EXISTS(SELECT 1 FROM managed_operation_sources s JOIN managed_operations o USING(operation_id) WHERE s.note_id=m.id AND o.state='unknown')
    AND NOT EXISTS(SELECT 1 FROM tombstones t WHERE t.kind='note' AND t.id=m.id)
    AND NOT EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=m.id)`).get().n;
  const tags = db.prepare(`SELECT j.value AS name,COUNT(*) AS count FROM mutations m,json_each(COALESCE(m.tags_json,'[]')) j WHERE ${filter}
    GROUP BY j.value ORDER BY count DESC,j.value LIMIT 100`).all(...values);
  if (boundary) { where.push('(created_at<? OR (created_at=? AND id<?))'); values.push(boundary[0], boundary[0], boundary[1]); }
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
module.exports = { readJournalPage };
