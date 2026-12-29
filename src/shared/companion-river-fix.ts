import { z } from 'zod';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const path = z.string().min(1).max(180).regex(/^[^/\\:*?"<>|\p{Cc}\uFFFD]+\.(?:md|txt)$/iu)
  .refine(s => s.trim() === s && !s.startsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(s));
const text = z.string().trim().min(1).max(32768);
const confirm = z.literal(true);
export const riverTag = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\u2028\u2029[\]→↔≡←<>∪\uFEFF\u200B:：]+$/u);
const generation = z.number().int().nonnegative().max(0xffffffff);
export const riverFixInput = z.discriminatedUnion('command', [
  z.strictObject({ command: z.literal('Status') }),
  z.strictObject({ command: z.literal('Scan') }),
  z.strictObject({ command: z.literal('Repair'), token: hash, confirm }),
  z.strictObject({ command: z.literal('Train'), generation, confirm }),
  z.strictObject({ command: z.literal('Geometry'), query: z.string().trim().min(1).max(1000),
    fromTag: riverTag.optional(), toTag: riverTag.optional() }),
  z.strictObject({ command: z.literal('List') }),
  z.strictObject({ command: z.literal('Read'), path }),
  z.strictObject({ command: z.literal('Write'), path, text }),
  z.strictObject({ command: z.literal('Edit'), path, text, expectedHash: hash }),
  z.strictObject({ command: z.literal('Delete'), path, expectedHash: hash, confirm }),
  z.strictObject({ command: z.literal('Refresh'), fill: z.boolean().optional() }),
  z.strictObject({ command: z.literal('Compare'), query: z.string().trim().min(1).max(1000), candidate: hash,
    controlQuery: z.string().trim().min(1).max(1000).optional() }),
  z.strictObject({ command: z.literal('Apply'), candidate: hash, generation, confirm }),
  z.strictObject({ command: z.literal('Revoke'), candidate: hash, generation, confirm }),
  z.strictObject({ command: z.literal('Dismiss'), id: hash }),
]);
export type RiverFixInput = z.infer<typeof riverFixInput>;
export interface RiverFixSuggestion {
  id: string; text: string; reason: string; query: string; createdAt: string;
  noteId?: string; checksum?: string;
  source?: { excerpt: string; date: string; distance: number };
}
export interface RiverFixHit {
  noteId?: string; checksum?: string;
  chunkId: number; rank: number; oldRank: number; score: number; oldScore: number;
  genusGate?: number; oldGenusGate?: number; witnesses?: number; oldWitnesses?: number;
  text?: string; diaryDate?: string;
}
export interface RiverGeometryEdge {
  from: string; to: string; distance: number; existing?: number;
  axes?: Array<{ raw: number; live: number; endpoint: number }>;
}
export interface RiverGeometryRow {
  chunkId: number; id: string; checksum: string; date: string; excerpt: string;
  tracks: Array<{ rank: number; score: number } | null>;
  queryScore?: number; transported?: number; genusGate?: number; differentia?: number; exactFocus?: boolean;
  edges: RiverGeometryEdge[];
}
export interface RiverFixReport {
  command: RiverFixInput['command'];
  tags?: string[];
  scan?: { scanned: number; total: number; affected: number; added: number; removed: number; positions: number;
    vectorsAdded: number; vectorsRemoved: number; orphans: number; missing: number; ignored: number; token?: string; expires?: number };
  queued?: boolean;
  geometry?: { rows: RiverGeometryRow[]; pairs: number; sampled?: boolean; algorithm?: string; mixingCap?: number; confidence?: number; unavailable?: string };
  state?: string; drift?: boolean; missing?: number; generation?: number; baseMismatch?: boolean;
  diff?: { added: number; removed: number; changed: number; vectors: number };
  index?: { saved: number; indexed: number; chunks: number; vectorChunks: number; vectorReady: boolean; waitingForTags: boolean };
  release?: { loaded: boolean; graph?: string; validatedAt?: string; query?: string };
  training?: { status: string; phase?: string; attempts?: number; failedPhase?: string; finishedAt?: string;
    compatible?: boolean; nodes?: number; edges?: number; graph?: string; graphReady?: boolean; scheduled?: boolean;
    lastFailure?: { failedPhase: string; finishedAt: string; reason: 'insufficient-joint-coverage' | 'training-failed';
      graph?: string; recovered: boolean }; historyUnavailable?: boolean };
  files?: Array<{ path: string; hash: string }>; suggestions?: RiverFixSuggestion[];
  path?: string; text?: string; hash?: string | null; staged?: boolean; revision?: number;
  edges?: number; active?: number; dormant?: number; warnings?: string[];
  ready?: boolean; candidate?: string; activeCandidate?: string; expires?: number;
  hits?: RiverFixHit[]; checked?: string[]; canApply?: boolean; total?: number;
  control?: { hits: RiverFixHit[]; total: number };
}
