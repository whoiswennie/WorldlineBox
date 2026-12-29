import { riverTag, type RiverFixReport, type RiverFixSuggestion, type RiverGeometryEdge, type RiverGeometryRow } from '../../shared/companion-river-fix';

export type CalibrationSource = { id: string; checksum: string };
export type CalibrationChoice = {
  from: string; to: string; query: string; sources: CalibrationSource[]; chunkId?: number; suggestion?: RiverFixSuggestion;
};
type Geometry = NonNullable<RiverFixReport['geometry']>;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

// VCPChat memo-link-lab.preview. This estimate stays in the view. The real
// candidate must go through Probe and Search before the user can publish it.
export function estimate(g: Geometry, row: RiverGeometryRow, edge: RiverGeometryEdge, weight: number) {
  if (edge.existing != null || !edge.axes?.length ||
      ![row.genusGate, row.differentia, g.mixingCap, g.confidence].every(Number.isFinite)) return;
  const axes = edge.axes.map(a => ({ ...a, result: Math.max(a.live, Math.min(1, a.raw + weight * Math.max(0, a.endpoint - a.raw))) }));
  const gate = row.exactFocus ? 1 : Math.min(...axes.map(a => clamp((a.result - .5) / .22)));
  return { axes, gate, delta: Math.max(0, gate - row.genusGate!) * clamp(g.mixingCap!) * clamp(g.confidence!) * clamp(row.differentia!) };
}

export function usableTag(tag: string) {
  const parsed = riverTag.safeParse(tag);
  return parsed.success && parsed.data === tag;
}

// Keep the original passage on the detail view. VCP's daily-note header and
// the tag footer otherwise use up most of a two-line preview.
export function passagePreview(raw: string) {
  return raw.replace(/^\[\d{4}-\d{2}-\d{2}\]\s*-\s*[^\r\n]*\r?\n/u, '')
    .replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/u, '').replace(/\r?\nTag:[^\r\n]*\s*$/iu, '').trim() || raw;
}

// Preserve the engine's passage order and link direction. Only order the
// options *within* one passage. Distance alone is not evidence of rank gain.
export function linkOptions(geometry: Geometry, row: RiverGeometryRow, query: string) {
  const question = query.toLowerCase();
  return row.edges.filter(edge => edge.existing == null && Number.isFinite(edge.distance) &&
    edge.from !== edge.to && usableTag(edge.from) && usableTag(edge.to))
    .map(edge => ({
      edge, mentioned: question.includes(edge.to.toLowerCase()),
      delta: estimate(geometry, row, edge, 1)?.delta ?? 0,
    }))
    .sort((a, b) => Number(b.mentioned) - Number(a.mentioned) || b.delta - a.delta || a.edge.distance - b.edge.distance);
}

// Keep user questions and journal bodies out of file names. Names are stable
// across retries. A matching file still requires a hash and content check.
export function calibrationName(label: string) {
  const safe = label.replace(/[/\\:*?"<>|\p{Cc}\uFFFD]/gu, '_').trim().replace(/^[. ]+/u, '');
  const stem = Array.from(safe).slice(0, 66).join('').replace(/[. ]+$/u, '') || 'RiverFix';
  return (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(stem) ? '_' : '') + stem + '.md';
}

// Only the single-link format produced by RiverSuggestions can skip the
// expert editor. Keep the reviewed weight and declaration byte for byte.
export function suggestedCalibration(item: RiverFixSuggestion): CalibrationChoice | undefined {
  const match = /^Title: 伙伴建议\nLink: (.+) → (.+) \[([^\]]+)\]$/u.exec(item.text);
  if (!item.noteId || !item.checksum || !item.query.trim() || !match) return;
  const from = match[1]!, to = match[2]!, weight = Number(match[3]);
  if (!usableTag(from) || !usableTag(to) || from === to || !(weight > 0 && weight <= 2) || String(weight) !== match[3]) return;
  return { from, to, query: item.query, sources: [{ id: item.noteId, checksum: item.checksum }], suggestion: item };
}

export function calibrationDraft({ from, to, suggestion }: CalibrationChoice) {
  const title = from + ' → ' + to;
  return { path: calibrationName(title), text: suggestion?.text ?? ('Title: ' + title + '\nLink: ' + title + ' [1]') };
}
