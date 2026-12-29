'use strict';

// A bounded excerpt, as in DailyNoteSearcher window mode. SQLite's built-in
// lower() folds ASCII only. Keep positions identical to the original text.
const fold = value => value.replace(/[A-Z]/g, c => c.toLowerCase());
function matchWindow(text, terms) {
  const folded = fold(text);
  // Use the last hit to expose late details hidden by prefix previews.
  const position = Math.max(...terms.map(term => folded.lastIndexOf(term)));
  if (position < 0) throw unavailable();
  const width = 160;
  let start = Math.min(Math.max(0, position - 80), Math.max(0, text.length - width));
  if (start && /[\uDC00-\uDFFF]/u.test(text[start])) start--;
  let end = Math.min(start + width, text.length);
  if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
  return { content: text.slice(start, end), offset: start, excerpt: !!start || end < text.length };
}

function unavailable() {
  return Object.assign(new Error('Diary sources changed during search'), { code: 'MEMORY_PROVENANCE_UNAVAILABLE' });
}

async function readDiaryWindows(host, { keywords, tag, fromDate, toDate, cursor, limit, ...extra }) {
  if (Object.keys(extra).length || !Array.isArray(keywords) || !keywords.length || keywords.length > 12 ||
      keywords.some(t => typeof t !== 'string' || !t.trim() || t.length > 64 || t.includes('\0')))
    throw new TypeError('Expected 1–12 literal diary keywords');
  const terms = [...new Set(keywords.map(word => fold(word.trim())))];
  host.assertWithdrawalsSettled();
  const before = host.withdrawalRevision();
  const page = host.managed.catalog({ indexedOnly: true, tag, fromDate, toDate, cursor, limit }, terms);
  const records = [];
  for (let i = 0; i < page.items.length; i += 4) {
    // Do not expose text from the SQL prefilter. Reopen the owned file
    // through the journal's physical and revision checks first.
    const batch = await Promise.allSettled(page.items.slice(i, i + 4).map(async item => {
      const note = await host.readNote({ id: item.id });
      if (note.indexState !== 'indexed' || note.checksum !== item.checksum) throw unavailable();
      return { id: item.id, checksum: item.checksum, indexState: 'indexed', diaryDate: item.diaryDate,
        ...matchWindow(note.content, terms), sourceEventId: note.sourceEventId, ...host.checkedLineage(item.id) };
    }));
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason;
      records.push(result.value);
    }
  }
  host.assertWithdrawalsSettled();
  const current = host.db.prepare("SELECT checksum FROM mutations WHERE id=? AND state='indexed'");
  if (host.withdrawalRevision() !== before || records.some(row => current.get(row.id)?.checksum !== row.checksum)) throw unavailable();
  return { items: records, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
}

module.exports = { readDiaryWindows };
