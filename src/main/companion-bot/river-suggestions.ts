import { createHash } from 'node:crypto';
import { z } from 'zod';
import { riverFixInput, riverTag as tag, type RiverFixInput, type RiverFixReport, type RiverFixSuggestion } from '../../shared/companion-river-fix';
import { BotAgentMemoryScopes } from './agent-memory-scope';
import type { BotMemoryScope, BotMemoryService } from './memory-service';
import type { BotStore } from './store';
import type { BotEvent } from './types';

const query = z.string().trim().min(1).max(1000);
const operation = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('geometry'), query, fromTag: tag.optional(), toTag: tag.optional() }),
  z.strictObject({ operation: z.literal('propose_link'), query, fromTag: tag, toTag: tag,
    reason: z.string().trim().min(1).max(300), weight: z.number().min(0).max(2).default(1) }),
]);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
interface Pending extends RiverFixSuggestion {
  revision: string; eventId: string; note: string; checksum: string;
}
const maxPending = 12;

/** The assistant can inspect measured pairs or leave one proposal. Only a
 * separate workbench request can touch a RiverFix file or a release. */
export class RiverSuggestions {
  constructor(private readonly store: BotStore, private readonly memory: Pick<BotMemoryService, 'riverFix' | 'readNote'>) {}

  private guard(scope: BotMemoryScope) {
    const check = () => {
      const room = this.store.getConversation(scope.conversationId), owner = this.store.getCompanion(scope.companionId);
      if (!owner?.enabled || owner.linked || this.store.isRetiredDevelopmentDefault(scope.companionId) ||
          !room || room.dissolvedAt || !['direct', 'group'].includes(room.kind) ||
          room.securityDomainId !== scope.securityDomainId || !room.memberIds.includes('user') || !room.memberIds.includes(scope.companionId))
        throw Error('只能在本人参与的本地会话校准当前伙伴的记忆。');
      return [room.revision, room.audienceScopeId, this.store.memoryInspectionRevision(scope.companionId, scope.securityDomainId)].join('|');
    };
    const revision = check();
    return { revision, assert() { if (check() !== revision) throw Error('会话授权或记忆已变化，请重新诊断。'); } };
  }
  private inbox(scope: BotMemoryScope) {
    // Cleared transactionally with inspection history after a mutation or withdrawal.
    const key = 'river-suggestions:' + digest([scope.companionId, scope.securityDomainId]);
    return { read: () => JSON.parse(this.store.getMetadata(key) || '[]') as Pending[],
      write: (items: Pending[]) => this.store.setMetadata(key, JSON.stringify(items.slice(0, maxPending))) };
  }
  async workbench(scope: BotMemoryScope, request: RiverFixInput, prepare: () => Promise<void>): Promise<RiverFixReport> {
    const input = riverFixInput.parse(request), guard = this.guard(scope);
    await prepare();
    guard.assert();
    const box = this.inbox(scope);
    if (input.command === 'Dismiss') {
      box.write(box.read().filter(item => item.id !== input.id));
      return { command: input.command };
    }
    // Only the host can bind local revalidation data to the same audience
    // and inspection revision as the suggestion inbox. Never accept this
    // value from a renderer or a model.
    const secured = input.command === 'Geometry' ? input : { ...input, ownerRevision: digest([scope, guard.revision]) };
    const report = await this.memory.riverFix(scope, secured);
    guard.assert();
    if (input.command !== 'Status') return report;
    const snapshot = box.read(), valid: Pending[] = [];
    for (const item of snapshot) {
      if (item.revision !== guard.revision || this.store.getEvent(item.eventId)?.conversationId !== scope.conversationId ||
          this.store.withdrawnIn(scope.companionId, scope.securityDomainId,
        [item.eventId, ...this.store.eventSourceIds(item.eventId)]).size) continue;
      const note = await this.memory.readNote(scope, { id: item.note }).catch(() => undefined) as {
        id?: string; checksum?: string; indexState?: string } | undefined;
      guard.assert();
      if (note?.id === item.note && note.checksum === item.checksum && note.indexState === 'indexed') valid.push(item);
    }
    // Suppress stale notes and never put a concurrently dismissed proposal back.
    const current = box.read();
    const suggestions = valid.filter(item => current.some(c => c.id === item.id && c.createdAt === item.createdAt))
      .map(({ id, text, reason, query, createdAt, source, note, checksum }) => ({ id, text, reason, query, createdAt, source, noteId: note, checksum }));
    return { ...report, suggestions };
  }
  async explore(event: BotEvent, args: Record<string, unknown>, signal: AbortSignal) {
    if (event.source !== 'user' || event.senderType !== 'user' || event.senderId !== 'user')
      throw Error('记忆校准诊断仅用于用户对话。');
    const input = operation.parse(args);
    const selected = new BotAgentMemoryScopes(this.store).resolve(event), scope = selected.scope;
    const guard = this.guard(scope);
    signal.throwIfAborted();
    // Recompute rather than trusting a pair, file, or score supplied by a model.
    const { geometry } = await this.memory.riverFix(scope, { command: 'Geometry', query: input.query,
      fromTag: input.fromTag, toTag: input.toTag }, signal);
    signal.throwIfAborted(); selected.assertCurrent(); guard.assert();
    if (!geometry) throw Error('缺少原生检索读数。');
    if (input.operation === 'geometry') {
      const candidates = input.fromTag || input.toTag ? geometry.rows.filter(r => r.edges.length) : geometry.rows;
      const rows = candidates.slice(0, 12).map(r => ({
        id: r.id, checksum: r.checksum, date: r.date, excerpt: r.excerpt, ranks: r.tracks.map(t => t?.rank ?? null),
        genusGate: r.genusGate, edges: r.edges.filter(e => tag.safeParse(e.from).success && tag.safeParse(e.to).success)
          .map(({ from, to, distance, existing }) => ({ from, to, distance, existing })),
      }));
      return { algorithm: geometry.algorithm, lanes: ['TDB', 'RiverMemo V3/4', 'ANN', 'RiverMemo'], rows,
        total: candidates.length, pairs: geometry.pairs, unavailable: geometry.unavailable,
        sampled: geometry.sampled || candidates.length > rows.length, published: false };
    }
    const row = geometry.rows.find(r => r.edges.some(e => e.from === input.fromTag && e.to === input.toTag && e.existing == null));
    const edge = row?.edges.find(e => e.from === input.fromTag && e.to === input.toTag);
    if (!row || !edge || !Number.isFinite(edge.distance) || input.fromTag === input.toTag)
      throw Error('仅能建议本次诊断测得且尚未发布的单向关系。');
    const id = digest([scope.companionId, scope.securityDomainId, input.fromTag, input.toTag]);
    const box = this.inbox(scope), pending = box.read().filter(i => i.revision === guard.revision);
    const duplicate = pending.some(item => item.id === id && item.checksum === row.checksum);
    if (!duplicate) {
      const item: Pending = { id, note: row.id, checksum: row.checksum, revision: guard.revision, eventId: event.id,
        createdAt: new Date().toISOString(), query: input.query, reason: input.reason,
        source: { excerpt: row.excerpt, date: row.date, distance: edge.distance },
        text: 'Title: 伙伴建议\nLink: ' + input.fromTag + ' → ' + input.toTag + ' [' + String(input.weight) + ']' };
      box.write([item, ...pending.filter(old => old.id !== id)]);
    }
    return { pending: true, duplicate, published: false, id };
  }
}
