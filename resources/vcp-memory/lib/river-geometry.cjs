'use strict';

const { diaryDateSql } = require('./diary-calendar.cjs');
const finite = n => Number.isFinite(n) ? n : undefined;
const safeTag = s => typeof s === 'string' && !!s && s.trim() === s && s.length <= 128 &&
  !/[\p{Cc}\u2028\u2029[\]→↔≡←<>∪\uFEFF\u200B:：]/u.test(s);

// Same source restriction and distances as VCPChat's link lab. Project the
// native measurements only. No client estimate is ever sent to the scorer.
function inspectEdges(data, chunk, trace, fromTag, toTag) {
  const pairs = [];
  const origins = data.fileTags?.[chunk.fileId] || [];
  for (const from of origins) {
    if (!from.globalFileUnique || !safeTag(from.name) || fromTag && from.name !== fromTag) continue;
    for (const to of data.linkLab?.targets || []) {
      if (toTag && to.name !== toTag) continue;
      const distance = to.distances?.[from.id];
      if (from.id === to.id || from.name === to.name || !safeTag(to.name) || !Number.isFinite(distance)) continue;
      const edge = { from: from.name, to: to.name, distance, existing: finite(to.existing?.[from.id]) };
      const cal = data.v5?.parameters?.queryCalibration;
      if (trace?.linkTagIds?.includes(from.id) && trace.linkAxes?.length &&
          trace.linkAxes.length === cal?.supersededIds?.length) {
        const axes = trace.linkAxes.map(([id, raw, live]) => ({ raw, live, endpoint: to.cos?.[id] }));
        if (axes.every(axis => Object.values(axis).every(Number.isFinite))) edge.axes = axes;
      }
      pairs.push(edge);
    }
  }
  return pairs.sort((a,b) => a.distance - b.distance);
}

async function inspectGeometry(runtime, host, { command, query, fromTag, toTag, ...extra }) {
  if (command !== 'Geometry' || Object.keys(extra).length || typeof query !== 'string' ||
      fromTag !== undefined && !safeTag(fromTag) || toTag !== undefined && !safeTag(toTag) ||
      !query.trim() || query.length > 1000 || query.includes('[音乐检索]')) throw Error('RF_INVALID_QUERY');
  const revision = host.withdrawalRevision();
  const light = await runtime._tool('LightMemo');
  let data;
  try {
    data = await light.handleMemoryAB({ output: 'data', query: query.trim(), folders: ['Companion'],
      searchAll: false, k: 10, candidateK: 32, linkLab: true, compareJev: false });
  } catch (error) {
    if (/warped insufficient joint coverage/iu.test(error.message)) throw Error('RF_NO_WARPED_POOL');
    if (/KNOWLEDGE_STORE_DERIVED_DEPENDENCY_CONFLICT/u.test(error.message)) throw Error('RF_INDEX_UNSETTLED');
    throw Error('RF_UNAVAILABLE');
  }
  if (data.schema !== 'memo-lab-v1' || !Array.isArray(data.chunks) || data.chunks.length > 64 ||
      data.chunks.some(c => c.dbName !== 'Companion')) throw Error('RF_UNEXPECTED_POOL');
  const lanes = ['TDB 向量基线', 'RiverMemo V3/4 · TDB候选', '双曲 Chunk ANN', '双曲 RiverMemo V5'];
  const tracks = lanes.map(lane => new Map((data.ranks[lane] || []).filter(r => Number.isFinite(r.score))
    .map((item, index) => [item.id, { rank: index + 1, score: item.score }])));
  const meta = new Map((data.v5?.candidates || []).map(c => [c.chunkId ?? c.id, c]));
  const results = data.chunks.map(c => ({ chunkId: c.id, text: c.text }));
  const checked = results.length ? (await host.verifyRetrievedSources(runtime, { results })).results : [];
  const day = host.db.prepare('SELECT ' + diaryDateSql() + ' AS day FROM mutations WHERE id=?');
  let count = 0, sampled = false;
  const counted = new Set();
  const rows = data.chunks.map((c, i) => {
    const note = checked[i], trace = meta.get(c.id)?.topologyV3;
    if (note?.chunkId !== c.id) throw Error('RF_UNVERIFIED_CHUNK');
    // Filter before sampling. A real pair need not be the closest or most distant.
    const edges = inspectEdges(data, c, trace, fromTag, toTag);
    if (!counted.has(c.fileId)) { counted.add(c.fileId); count += edges.length; }
    const limit = data.chunks.length <= 10 ? 48 : 12;
    if (edges.length > limit) sampled = true;
    const excerpt = c.text.slice(0, 160).replace(/[\uD800-\uDBFF]$/u, '');
    return { chunkId: c.id, id: note.id, checksum: note.checksum, date: day.get(note.id)?.day, excerpt,
      tracks: tracks.map(lane => lane.get(c.id) ?? null), queryScore: finite(trace?.queryScore),
      transported: finite(trace?.transportedQueryScore), genusGate: finite(trace?.genusGate),
      differentia: finite(trace?.differentiaScore), exactFocus: trace?.genusExactFocusTargetId != null,
      // Sample near, middle and distant endpoints and prioritize active links.
      edges: edges.length <= limit ? edges : [...new Set([...edges.filter(e => e.existing !== undefined).slice(0, 3),
        ...edges.slice(0, 4), edges[Math.floor(edges.length / 2)], ...edges.slice(-4)])] };
  });
  const rank = row => row.tracks[3]?.rank ?? (100 + Math.min(...row.tracks.map(t => t?.rank ?? 100)));
  rows.sort((a,b) => rank(a) - rank(b));
  const cal = data.v5?.parameters?.queryCalibration;
  if (host.withdrawalRevision() !== revision) throw Error('RF_SOURCE_CHANGED');
  return { command, geometry: { rows, pairs: count, sampled, algorithm: data.v5?.algorithmVersion,
    mixingCap: finite(cal?.differentiaMixingCap), confidence: finite(cal?.differentiaConfidence),
    ...(data.linkLab?.unavailable ? { unavailable: String(data.linkLab.unavailable).slice(0,120) } : {}) } };
}
module.exports = { inspectGeometry };
