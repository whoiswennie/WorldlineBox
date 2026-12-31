import type { BotDshContextTimeline } from './companion-native-context';

/** A projection of one turn. Native DSH context is bounded and read-only. */
export interface BotMemoryGraphNode {
  id: string;
  kind: 'message' | 'passive' | 'thread' | 'window' | 'history' | 'recent' | 'tool' | 'write' | 'note' | 'tag' | 'suggestion' | 'trace' | 'context' | 'growth' | 'dream' | 'review';
  /** A memory_experience receipt carries only the time span and source metadata. */
  operation?: 'overview' | 'read' | 'organize';
  from?: string;
  to?: string;
  periods?: Array<{ kind: 'presence' | 'conversation'; from: string; to: string; status: 'open' | 'queued' | 'running' | 'invalid' }>;
  audioPending?: boolean;
  recent?: Array<{kind: 'chat' | 'audio' | 'screen' | 'observation' | 'event'; date: string; role?: 'user' | 'assistant'}>;
  title: string;
  activity?: 'thread' | 'semantic' | 'windows' | 'catalog' | 'read' | 'receipt';
  /** Whitelisted function name only. Historical receipts may lack this. */
  tool?: string;
  feedback?: 'foreign' | 'snapshot' | 'fallback' | 'partial' | 'unverified' | 'requested' | 'empty';
  /** Only snippets matched to still-visible messages in this conversation. */
  previews?: Array<{ role: 'user' | 'assistant'; date?: string; excerpt: string }>;
  seq?: number;
  query?: string;
  queryPartial?: boolean;
  date?: string;
  excerpt?: string;
  noteId?: string;
  score?: number;
  count?: number;
  status?: 'ok' | 'failed' | 'pending' | 'unavailable';
  tags?: string[];
  archived?: boolean;
  traceHits?: Array<{ excerpt: string; probeOrder?: number; score?: number }>;
  citations?: Array<{ kind: 'passive' | 'thread' | 'window' | 'tool'; seq?: number; excerpt?:string; rank?: number; channel?: string; matchedTags?: string[];
    score?: number; originalScore?: number; bm25Score?: number; probeOrder?: number;
    /** Reuse an excerpt of this same note. -1 refers to the note preview. */
    excerptRef?: number }>;
}
export interface BotMemoryGraphEdge {
  from: string;
  to: string;
  via?: string;
  kind: 'retrieved' | 'derived' | 'queried' | 'written' | 'related' | 'tagged' | 'proposed' | 'followed' | 'expanded';
}
export interface BotMemoryGraph {
  nodes: BotMemoryGraphNode[];
  edges: BotMemoryGraphEdge[];
  root: string;
  partial: boolean;
  recorded: boolean;
  toolsRecorded: boolean;
  replyCompanionIds?: string[];
  replyMessageId?: string;
  query?: string;
  trace?: { status: 'complete' | 'partial' | 'unavailable'; degraded?: boolean };
  /** Read-only projection of the native DSH context used by this turn. */
  dshContext?: BotDshContextTimeline;
  revision: string;
}
