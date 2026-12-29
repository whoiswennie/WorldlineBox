'use strict';

const { validDate, dateRange, diaryDateSql } = require('./diary-calendar.cjs');
const { createHash } = require('node:crypto');
const { idOk } = require('./journal-page.cjs');

// A managed prepare immediately follows its thread query in the same
// serialized host. Retain a single page of digests for that handoff, never
// its text, vectors or native diagnostics. A missing handoff omits the route.
const threadPages = new WeakMap();
function takeThreadPage(host) {
  const page = threadPages.get(host);
  threadPages.delete(host);
  return page;
}

function recordThreadPage(host, results, selected) {
  // review() is serialized. Its Map contains the actual accepted order,
  // including chunks that missed the visible page. Dates have no bearing on it.
  const orders = new Map([...selected.keys()].map((id, index) => [id, index + 1]));
  const visible = new Map(results.map(hit => [hit.chunkId, hit]));
  const page = results.map(hit => {
    const probeOrder = orders.get(hit.chunkId);
    if (!probeOrder || !idOk(hit.id)) return;
    hit.probeOrder = probeOrder;
    const parent = visible.get(selected.get(hit.chunkId)?.parentId);
    const parentOrder = parent && orders.get(parent.chunkId);
    if (parentOrder && parentOrder < probeOrder && idOk(parent.id) && parent.id !== hit.id) hit.parentNoteId = parent.id;
    return { noteId: hit.id, checksum: hit.checksum, probeOrder, parentNoteId: hit.parentNoteId,
      parentOrder: hit.parentNoteId ? parentOrder : undefined,
      digest: createHash('sha256').update(hit.text.replace(/\r\n?/gu, '\n').trim()).digest('hex') };
  });
  threadPages.set(host, page);
}

// A query owns all of its frontier state. No HTTP admin endpoint, replay
// archive or external Jev request is involved in this desktop projection.
function threadInput({ query, leads = [], fromDate, toDate, ...extra }) {
  dateRange(fromDate, toDate);
  const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
  if (Object.keys(extra).length || !text(query, 4000) || !Array.isArray(leads) ||
      leads.length > 3 || leads.some(value => !text(value, 160))) throw new TypeError('Invalid memory thread query');
  return { query: query.trim(), diaries: ['Companion'], fromDate, toDate,
    subqueries: leads.map(value => ({ text: value.trim(), weight: 1 })) };
}

// Use the diary's recorded day, never the indexer's timestamp. Same-day
// entries may describe earlier events, so keep the write time separate.
function recordedDay(file) {
  const match = /^Companion\/(\d{4}[-.]\d{2}[-.]\d{2})[-_.]/u.exec(file);
  const day = match?.[1].replaceAll('.', '-');
  return validDate(day) ? day : null;
}

const titlesIn = text => [...text.matchAll(/《([^《》\r\n]{1,64})》/gu)].map(match => match[1]);
const requestWords = /^(?:帮我|梳理|一下|之前|以前|最早|当时|最初|后来|最后|最终|怎样|哪些|怎么|过程|经过|追溯|回顾|做的|做过|recap|timeline|trace|history|what|when|how)$/iu;

// The upstream frontier is deliberately generous: a title or a parent
// vector can find a renamed event. Only the primary question can define the
// subject and attribute of a quotation. Leads never relax these constraints.
const revision = /最初|最早|原定|原先|原来|起初|第一版|初版|旧版|最终|最后|定稿|敲定|更正|修订|改[为成到在期]|移[至到]|变[成更]|取消|作废|推翻|替换|不再|撤回/u;
const generic = /^(?:地点|地址|集合|时间|日期|安排|约定|进度|活动|计划|更正|变更|确认|通知|取消|原定|旧版|版本|项目|参加|开始|结束)$/u;
// Only apply these dimensions to disambiguating a named event. An ordinary
// semantic lookup can be a paraphrase with none of these literal words.
const attributes = [
  [/费用|价格|价钱|金额|预算|收费|多少钱|[\p{Script=Han}]{1,4}费|票价|报价|售价|定金|押金|折扣/u,
    /免费|免单|[¥￥$€]|[零一二三四五六七八九十百千万\d]+(?:元|块钱|美元)/u],
  [/地点|地址|场地|在哪[里儿]|位置/u, /集合|碰头|见面|会合|移[至到]|改[至到在]|搬[到去]|约在|[东西南北]门/u],
  [/日期|时间|何时|哪天|几点/u, /[周星期][一二三四五六日天]|[零一二三四五六七八九十\d]+[年月日号点时分]|\d{1,2}:\d{2}|上午|中午|下午|晚上|明天|昨天/u],
  [/人数|名额|几人|多少人/u, /[零一二三四五六七八九十百千万\d]+(?:人|位|名)|满员|不限人数/u],
  [/联系[人方]|电话|邮箱/u, /手机|座机|邮件|微信|@|\d{7,}/u],
];
function questionFocus(question) {
  const query = question.toLowerCase();
  const names = titlesIn(query);
  const compare = /(?:最初|原先|最早|原定|起初|一开始|原来|第一版|初版|旧版).{0,32}(?:最终|最后|现在|后来|新版|定稿|终版|最新版)|(?:两|二|几|各|多|2)(?:个)?版(?:本)?|(?:哪|什么).{0,8}作废/u.test(query);
  if (names.length !== 1 && !compare) return;
  const title = names.length === 1 ? names[0] : undefined;
  const prefix = title ? query.slice(0, query.indexOf('《')) : '';
  const actor = /([\p{L}\d]{1,10}(?:组|班|队|社|团|部))(?:的)?\s*$/u.exec(
    prefix.replace(/^.*(?:回顾|追溯|复盘|回溯|核对|梳理|看看|帮我|查查|查询|关于|一下|这次|上次|之前|请问)/u, ''))?.[1];
  // Preserve discontiguous activity words, e.g. a workshop and its trial
  // may appear in different clauses. Ignore generic timeline vocabulary.
  const suffix = title ? query.slice(query.indexOf('》') + 1) : '';
  const activity = suffix.split(/的|[，。？！\s]|集合|地点|地址|费用|时间|报名|从|怎么|如何|何时|哪|最初|最终|后来|最后|经历|进展|变更|安排|发生/u, 1)[0];
  return { title, actor, query, compare, suffix, activity };
}

function primaryEvidence(hits, rows, focus) {
  if (!focus) return hits;
  const { title, actor, query, compare, suffix, activity } = focus;
  const rowOf = hit => rows.get(hit.chunkId);
  const clues = activity && activity.length <= 12 ? [...activity.matchAll(/(?=([\p{L}\d]{2}))/gu)]
    .map(match => match[1]).filter(word => !generic.test(word) && !requestWords.test(word)) : [];
  const participants = new Set(hits.flatMap(hit => rowOf(hit).tags)
    .filter(tag => query.includes(tag) && !generic.test(tag) && !requestWords.test(tag)));
  const requested = attributes.filter(([name]) => name.test(suffix));
  const attribute = body => !requested.length || requested.some(([name, supporting]) => name.test(body) || supporting.test(body));
  const matching = hits.filter(hit => {
    const { body } = rowOf(hit);
    if (!attribute(body) || compare && !revision.test(body)) return false;
    if (title && !body.includes(title) || actor && !body.includes(actor)) return false;
    if (clues.length && !clues.some(word => body.includes(word))) return false;
    return !!title || !participants.size || [...participants].some(word => body.includes(word));
  });
  if (!title || !matching.length) return matching;
  // Accept a title-less correction only if a verified direct source links it
  // through multiple concrete details. Do not follow a chain of weak matches.
  const anchors = matching.map(rowOf);
  return hits.filter(hit => {
    const row = rowOf(hit);
    if (anchors.includes(row)) return true;
    if (row.titles.length || !revision.test(row.body) || !attribute(row.body)) return false;
    if (actor && !row.body.includes(actor) && row.tags.some(tag => tag.endsWith(actor.at(-1)) && row.body.includes(tag))) return false;
    if (clues.length && !clues.some(word => row.body.includes(word))) return false;
    return anchors.some(parent => {
      if (parent.documentId === row.documentId && parent.revision === row.revision && Math.abs(parent.ordinal - row.ordinal) === 1) return true;
      const shared = new Set([...parent.tags, ...row.tags].filter(word => word !== actor && word !== title &&
        !generic.test(word) && !requestWords.test(word) && parent.body.includes(word) && row.body.includes(word)));
      return [...shared].filter(word => ![...shared].some(other => word !== other && other.includes(word))).length >= 2;
    });
  });
}

// The upstream stream is chronological. Taking its first page would discard
// later corrections. Prefer direct matches and repeated named works, pick a
// representative per day first, then restore chronology for the reader.
function pageOfEvidence(hits, rows, selected) {
  const titles = new Map();
  for (const hit of hits) {
    const row = rows.get(hit.chunkId);
    for (const title of row.titles) {
      if (!titles.has(title)) titles.set(title, new Set());
      titles.get(title).add(row.documentId);
    }
  }
  const ranked = hits.map(hit => {
    const row = rows.get(hit.chunkId), edge = selected.get(hit.chunkId);
    const recurring = row.titles.some(title => titles.get(title).size >= 2);
    const priority = Number(row.preferredDay) * 4 + Number(row.titleHit) * 4 + Number(recurring) * 2 + Math.min(3, row.matches)
      + Number(!!edge.route) + 1 / edge.rank;
    return { hit, row, edge, priority };
  }).sort((a, b) => b.priority - a.priority);
  const days = new Set(), first = [], rest = [];
  for (const candidate of ranked) {
    const day = candidate.row.recordedAt;
    (day && !days.has(day) ? first : rest).push(candidate);
    days.add(day);
  }
  const results = [];
  let remaining = 12000;
  for (const { hit, row, edge } of [...first, ...rest]) {
    if (results.length >= 12 || hit.text.length > remaining) continue;
    remaining -= hit.text.length;
    results.push({ ...hit, recordedAt: row.recordedAt, writtenAt: row.writtenAt, ordinal: row.ordinal, via: edge.source });
  }
  return results.sort((a, b) => (a.recordedAt || '9999').localeCompare(b.recordedAt || '9999')
    || a.writtenAt.localeCompare(b.writtenAt) || a.ordinal - b.ordinal);
}

async function traceDiaryThread(runtime, host, payload) {
  threadPages.delete(host);
  const input = threadInput(payload);
  await runtime.start({ vectors: true });
  const { createMemoryThread, makeLocalGate } = runtime._require('modules/memoryThread.js');
  const { loadMemoryThreadConfig } = runtime._require('modules/memoryThreadConfig.js');
  const gate = makeLocalGate(loadMemoryThreadConfig(runtime.runtimeDir).policy);
  const { kb, rag } = runtime;
  const aliases = await addGroupRoute(rag, input);
  const periods = preferredPeriods(rag, input);
  const processor = rag.directDiaryTextProcessor;
  const find = host.db.prepare("SELECT checksum, tags_json, created_at FROM mutations WHERE note_path=? AND state='indexed'");
  const rows = new Map(), selected = new Map();
  const topics = [input.query, ...input.subqueries.map(item => item.text)].map(text => text.toLowerCase());
  const terms = new Set(topics.flatMap(text => processor.tokenize(text)).filter(token => token.length >= 2 && !requestWords.test(token)));
  const named = topics.flatMap(titlesIn);
  const queryChars = new Set(topics.join('').match(/\p{Script=Han}/gu));
  const strong = processor.selectBM25PrefilterTerms([...terms]);
  const focus = questionFocus(input.query);
  if (focus?.title && /追溯|回顾|复盘|改|变|调整|取消|作废|最初|最终|版本|两版/u.test(input.query)) {
    // A single change-oriented probe can omit the initial proposal entirely.
    // Route both states through the same VCP frontier and date/identity gates.
    // These rewrites do not add terms to local evidence matching above.
    const subject = (focus.actor || '') + '《' + focus.title + '》' + focus.activity.slice(0, 12);
    for (const state of ['原定安排', '最后确认']) input.subqueries.push({ text: subject + state, weight: 0.85 });
  }
  const engines = new Set(), sparse = scopedSparseLookup(rag, host, input);
  let sparseFiles = 0;
  const service = createMemoryThread({
    concurrency: 1, probeK: 48, maxCandidates: 128, maxCenters: 4,
    embed: (texts, signal) => rag.getBatchEmbeddings(texts, { signal }),
    async search({ vector, text, diaries, k, signal, seed }) {
      signal.throwIfAborted();
      const files = seed ? await sparse(text) : [];
      sparseFiles += files.length;
      signal.throwIfAborted();
      let result;
      try {
        result = await kb.executeNativeRiverQuery({ vector, text }, { diaryNames: diaries, topK: k, signal,
          ...(files.length ? { hybridPlan: { fileCandidates: files, bm25Mode: 'body' } } : {}) });
      } catch (error) {
        signal.throwIfAborted();
        // A single frontier vector can fail the native solver's convergence
        // check. Retain the exact same scope and flag this read as degraded.
        if (!/\bMEMO_NNLS_KKT\b/u.test(error.message)) throw error;
        result = { results: await kb.searchKnn(diaries, vector, k, { signal }), diagnostics: { degraded: true } };
      }
      const engine = result.diagnostics?.degraded ? 'warped_ann' : 'river';
      engines.add(engine);
      return result.results.map((hit, index) => ({ id: Number(hit.chunkId ?? hit.id), rank: index + 1,
        score: hit.score, baseScore: hit.baseScore, matchedTags: hit.matchedTags, fileSource: hit.source, engine }));
    },
    async hydrate(ids, signal) {
      const chunks = await kb.hydrateChunksByIds(ids);
      signal.throwIfAborted();
      const hydrated = [];
      for (const chunk of chunks) {
        if (chunk.diaryName !== 'Companion' || typeof chunk.text !== 'string') continue;
        if (!Number.isSafeInteger(chunk.chunkOrdinal) || chunk.chunkOrdinal < 0 || !chunk.revision) {
          throw Object.assign(new Error('MemoryThread requires native chunk version metadata'), { code: 'MEMORY_THREAD_UNSUPPORTED' });
        }
        const file = chunk.sourceFile.replaceAll('\\', '/');
        if (!/^Companion\/[^/]+\.(?:txt|md)$/iu.test(file)) continue;
        const note = find.get(file);
        if (!note || note.checksum !== chunk.revision) continue;
        const recordedAt = recordedDay(file);
        const tags = (JSON.parse(note.tags_json || '[]') || []).map(tag => tag.toLowerCase()).filter(tag => tag.length >= 2);
        const body = chunk.text.toLowerCase().replace(/^\[\d{4}[-.]\d{2}[-.]\d{2}\]\s*-[^\n]*\n/u, '')
          .replace(/^\[\d{2}:\d{2}(?::\d{2})?\]\s*/u, '').replace(/(?:^|\n)\s*tags?\s*[:：][^\n]*\s*$/iu, '');
        const tagHit = tags.some(tag => topics.some(text => text.includes(tag)));
        const words = [...terms].filter(term => body.includes(term));
        const titles = titlesIn(body), titleHit = named.some(title => body.includes(title));
        const aliasHit = [...aliases].some(name => body.includes(name.toLowerCase()));
        const preferredDay = recordedAt && periods.some(range => recordedAt >= range.start && recordedAt <= range.end);
        const anchored = tagHit || titleHit || aliasHit || words.length >= 2 || strong.some(term => body.includes(term));
        const row = { id: chunk.id, index: chunk.diaryName, documentId: chunk.fileId, ordinal: chunk.chunkOrdinal,
          revision: chunk.revision, recordedAt, timePrecision: recordedAt ? 'day' : null, writtenAt: note.created_at,
          vector: chunk.vector, text: chunk.text, tags, edges: [], body, anchored, titles, titleHit, preferredDay, matches: words.length };
        rows.set(row.id, row);
        hydrated.push(row);
      }
      return hydrated;
    },
    gate(edge, row) {
      if ((input.fromDate || input.toDate) && (!row.recordedAt || input.fromDate && row.recordedAt < input.fromDate
        || input.toDate && row.recordedAt > input.toDate)) return 'weak';
      const band = gate(edge, row);
      const parent = rows.get(edge.parentId);
      const related = parent && (parent.documentId === row.documentId && parent.revision === row.revision
        && Math.abs(parent.ordinal - row.ordinal) === 1 || parent.titles.some(title => row.titles.includes(title)) || parent.tags.some(tag =>
        processor.isStrongBM25PrefilterTerm(tag) && parent.body.includes(tag)
          && (row.tags.includes(tag) || row.body.includes(tag))));
      // Hold unrelated hits in the frontier. A later parent can still supply
      // an alias, and VCP retains the full probe distribution for screening.
      if (!row.anchored && !related && (!edge.route || edge.rank > (row.matches ? 3 : 1))) return 'weak';
      row.edges.push(edge);
      // A small notebook can use native ANN before the tag graph is ready.
      // Its scores are not calibrated on the River scale. Require a local
      // match in review and report the degraded engine to the caller.
      return band === 'unconfigured' && edge.mode.endsWith(':warped_ann') && Number.isFinite(edge.score)
        ? (row.anchored || related ? 'strong' : 'gray') : band;
    },
    async review({ target }) {
      // These are binary routing decisions, not probabilities of truth. VCP
      // has already screened and clustered the probe. The answering companion
      // compares the quoted originals, including mutually inconsistent states.
      const edges = target.edges.filter(edge => edge.band === 'strong' || edge.band === 'gray').sort((a, b) => a.rank - b.rank);
      // A paraphrase with no whole-word match still needs corroboration.
      // Count distinct characters from the note's own tags, not function words
      // shared with an unrelated sentence.
      const fragments = new Set([...target.tags.join('')].filter(ch => queryChars.has(ch) && target.body.includes(ch)));
      const via = edges.find(edge => edge.route && (target.anchored || edge.evidence?.semantic
        && (target.matches || fragments.size >= 3)))
        || edges.find(edge => edge.parentId && selected.has(edge.parentId));
      if (!via) return { include: 0, expand: 0 };
      selected.set(target.id, via);
      // VCP sorts expansion centers by this value, then by native chunk id.
      // Keep all above the expansion gate but prefer a higher-ranked lead.
      return { include: 1, expand: 0.75 + 0.25 / via.rank };
    },
  });
  const result = await service.run({ ...input, signal: AbortSignal.timeout(5000) });
  // Re-read all admitted chunks, including parents that may not fit in the
  // returned page. Never project paths, vectors or unverified diagnostics.
  const verified = await host.verifyRetrievedSources(runtime, { results: result.chunks });
  const evidence = primaryEvidence(verified.results, rows, focus);
  const results = pageOfEvidence(evidence, rows, selected);
  recordThreadPage(host, results, selected);
  const truncated = results.length < evidence.length;
  return { results, thread: { status: truncated || result.status !== 'complete' ? 'partial' : 'complete',
    evidence: results.length ? 'matched' : 'insufficient', excluded: verified.results.length - evidence.length,
    truncated, degraded: engines.has('warped_ann'), probes: result.diagnostics.probes.length,
    sparseFiles, relatedNames: aliases.size, reasons: result.reasons, review: 'local' } };
}

// Use upstream BM25 tokenization, scoring and normalization. Only its input
// provider changes. Do not send private keywords to a shared HTTP port or let
// a miss fall back to scanning arbitrary files alongside managed diaries.
function scopedSparseLookup(rag, host, input) {
  const scoped = Object.create(rag);
  const processor = scoped.directDiaryTextProcessor = Object.create(rag.directDiaryTextProcessor);
  const day = diaryDateSql('m');
  const query = host.db.prepare("SELECT note_path,content,created_at FROM mutations m INDEXED BY mutations_indexed_calendar " +
    "WHERE m.state='indexed' AND (" + day + ") BETWEEN ? AND ? AND m.note_path GLOB 'Companion/*' " +
    "AND NOT EXISTS(SELECT 1 FROM tombstones t WHERE t.kind='note' AND t.id=m.id) " +
    "AND NOT EXISTS(SELECT 1 FROM mutation_sources s JOIN tombstones t ON t.kind=s.kind AND t.id=s.id WHERE s.note_id=m.id) " +
    "ORDER BY (" + day + ") DESC, m.created_at DESC, m.id DESC LIMIT 256");
  let candidates;
  processor.getRecentDiaryFileMetas = async () => [];
  processor.tryDailyNoteSearcherKeywordPrefilterViaHttp = async (diary, tokens) => {
    const terms = processor.selectBM25PrefilterTerms(tokens).filter(t => !requestWords.test(t));
    if (diary !== 'Companion' || !terms.length) return [];
    // This bounded supplement never narrows the full River vector search.
    candidates ??= query.all(input.fromDate || '0001-01-01', input.toDate || '9999-12-31');
    const matches = [];
    for (const row of candidates) {
      if (!/^Companion\/[^/\\]+\.(?:txt|md)$/iu.test(row.note_path) || !row.content) continue;
      const body = row.content.toLowerCase();
      if (!terms.some(term => body.includes(term))) continue;
      // extractBodyForBM25 drops the header. The ledger already omits it.
      matches.push({ relativePath: row.note_path, file: row.note_path.slice(10), timeMs: Date.parse(row.created_at),
        content: '\n' + row.content });
      if (matches.length >= 32) break;
    }
    return matches;
  };
  return async text => {
    const result = await scoped._getBM25FileCandidates(input.diaries, text, '', 4, 'body');
    return result.files.filter(file => file.bm25Score > 0);
  };
}

// Reuse the active domain's VCP groups. Keep the main query intact, and
// supply related names as a lower-weight route, never as quoted evidence.
async function addGroupRoute(rag, input) {
  const groups = rag.semanticGroups;
  await groups._ready;
  const query = [input.query, ...input.subqueries.map(sub => sub.text)].join('\n');
  const activated = groups.detectAndActivateGroups(query);
  const aliases = new Set();
  for (const group of [...activated.values()].sort((a, b) => b.strength - a.strength)) {
    if (!group.matchedWords.some(word => word.length >= 2)) continue;
    for (const word of group.allWords) {
      if (typeof word === 'string' && word.length >= 2 && word.length <= 40 && !groups.flexibleMatch(query, word)) aliases.add(word);
      if (aliases.size === 6) break;
    }
    if (aliases.size === 6) break;
  }
  if (aliases.size) input.subqueries.push({ text: [...aliases].join(' '), weight: 0.7 });
  return aliases;
}

// Implicit time references can describe an event, not its diary date. Give
// them preference without excluding later corrections. Explicit bounds in
// the tool contract are strict and checked before any frontier expansion.
function preferredPeriods(rag, input) {
  if (input.fromDate || input.toDate) return [];
  const clues = input.query.match(/大前天|前天|昨天|今天|本周|这周|上周|本月|这个月|上个月(?:初|中|末)?|[1-9]\d{0,2}(?:天|周|个月)前/gu);
  if (!clues) return [];
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: rag.timeParser.defaultTimezone });
  return rag.timeParser.parse(clues.slice(0, 4).join(' ')).map(period =>
    ({ start: formatter.format(period.start), end: formatter.format(period.end) }));
}

module.exports = { traceDiaryThread, takeThreadPage };
