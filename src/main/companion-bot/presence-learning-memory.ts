import { z } from 'zod';
import { createHash } from 'node:crypto';
import { BOT_TOOLS } from './tools';
import type { BotMemoryPrepared, BotMemoryService } from './memory-service';
import type { PresenceLearningClaim } from './presence-learning-store';
import type { BotStore } from './store';

const schemas = {
  memory_search: z.strictObject({ query: z.string().trim().min(1).max(4000) }),
  memory_note: z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/u) }),
  memory_list: z.strictObject({ query: z.string().max(4000).optional(), tag: z.string().max(64).optional(),
    cursor: z.string().max(1000).optional(), limit: z.number().int().min(1).max(60).default(12) }),
  memory_recall_details: z.strictObject({ citationId: z.string().min(1).max(160).optional(), offset: z.number().int().min(0).optional() }),
};
export const diaryMemoryTools = BOT_TOOLS.filter(tool => Object.hasOwn(schemas, tool.name)).map(tool => {
  const parameters = tool.parameters as { properties: Record<string, unknown> };
  return { ...tool, description: ({
    memory_search: '按语义查询我和用户在本私聊的 VCP 记忆。',
    memory_note: '按本私聊的日记编号阅读正文和来源。', memory_list: '按关键词或标签分页找本私聊的日记。',
    memory_recall_details: '分页阅读本轮被动召回的 VCP 引用。',
  })[tool.name] ?? tool.description, parameters: { ...parameters, properties: Object.fromEntries(Object.entries(parameters.properties).filter(([key]) => key !== 'conversationId')) } };
});
export const presenceRequestId = (claim: PresenceLearningClaim) => 'presence-diary-' + claim.id + '-' + claim.attempt;

export class PresenceDiaryMemory {
  constructor(private readonly store: BotStore, private readonly memory: BotMemoryService) {
    store.taskTransaction(sql => {
      sql.prepare(`CREATE TABLE IF NOT EXISTS bot_presence_memory_turns(event_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL
        REFERENCES bot_presence_batches(id) ON DELETE CASCADE,revision TEXT NOT NULL)`).run();
      sql.prepare(`CREATE TABLE IF NOT EXISTS bot_presence_memory_sources(event_id TEXT NOT NULL REFERENCES bot_presence_memory_turns(event_id)
        ON DELETE CASCADE,kind TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(event_id,kind,id))`).run();
    });
  }

  revision(claim: PresenceLearningClaim) {
    const row = this.store.taskTransaction(sql => sql.prepare('SELECT revision FROM bot_presence_memory_turns WHERE event_id=?')
      .get(presenceRequestId(claim))) as {revision: string} | undefined;
    return row?.revision;
  }

  retain(claim: PresenceLearningClaim, kind: 'message' | 'event' | 'note', ids: string[]) {
    this.store.taskTransaction(sql => {
      const insert = sql.prepare('INSERT OR IGNORE INTO bot_presence_memory_sources(event_id,kind,id) VALUES(?,?,?)');
      for (const id of ids) insert.run(presenceRequestId(claim), kind, id);
    });
  }

  sources(claim: PresenceLearningClaim) {
    const rows = this.store.taskTransaction(sql => sql.prepare('SELECT kind,id FROM bot_presence_memory_sources WHERE event_id=? ORDER BY kind,id')
      .all(presenceRequestId(claim))) as {kind: string; id: string}[];
    return { sourceMessageIds: rows.filter(r => r.kind === 'message').map(r => r.id),
      sourceEventIds: rows.filter(r => r.kind === 'event').map(r => r.id), sourceNoteIds: rows.filter(r => r.kind === 'note').map(r => r.id) };
  }

  async dayEntries(claim: PresenceLearningClaim, signal: AbortSignal) {
    const entries: { source: string; content: string; checksum: string; unchanged: boolean }[] = [];
    for (const [index, source] of claim.sourceIds.entries()) {
      signal.throwIfAborted();
      const id = createHash('sha256').update(source).digest('hex');
      const note = await this.memory.readNote(claim.scope, { id }, signal) as {
        id?: string; content?: string; checksum?: string; sourceEventId?: string; indexState?: string;
      };
      if (note?.id === id && note.sourceEventId === source && note.indexState === 'archived') continue;
      if (note?.id !== id || note.sourceEventId !== source || typeof note.content !== 'string' || !note.checksum || note.indexState !== 'indexed')
        throw Error('一日回顾等候核实来源手记的当前版本。');
      entries.push({ source, checksum: note.checksum, unchanged: note.content === claim.summaries[index],
        content: note.content.slice(0, Math.max(180, Math.min(1500, Math.floor(12000 / claim.sourceIds.length)))) });
    }
    return entries;
  }

  async prepare(claim: PresenceLearningClaim, revision: string, task: string, sourceIds: string[], signal: AbortSignal) {
    const { scope } = claim, requestId = presenceRequestId(claim);
    this.store.taskTransaction(sql => sql.prepare('INSERT OR IGNORE INTO bot_presence_memory_turns(event_id,batch_id,revision) VALUES(?,?,?)')
      .run(requestId, claim.id, revision));
    let prepared: BotMemoryPrepared;
    try { prepared = await this.memory.resumePrepared({ scope, requestId, observationOnly: true, signal }); }
    catch (error) {
      if ((error as {code?: string}).code !== 'MEMORY_PREPARED_MISSING') throw error;
      // VCP supplies existing memory and checks source withdrawals by ID. Observation
      // content is hydrated independently into the current model call.
      prepared = await this.memory.prepareTurn({ scope, requestId, observationSourceIds: sourceIds,
        messages: [{ id: claim.id, role: 'user', senderId: 'presence-journal', senderName: '陪伴手记',
          content: task, timestamp: claim.from }],
        topicId: 'presence-diary-' + scope.conversationId + '-' + claim.day, signal });
    }
    signal.throwIfAborted();
    const referenced = (prepared.citations ?? []).flatMap(c => {
      if (c.origin !== 'vcp-rag-result') return [];
      const id = /(?:^|[-/\\])([a-f0-9]{64})(?:\(\d+\))?\.(?:txt|md)$/iu.exec(c.fullPath || c.sourceFile || c.source || '')?.[1];
      return id ? [id] : [];
    });
    this.retain(claim, 'note', referenced);
    return prepared;
  }

  response(claim: PresenceLearningClaim, text: string, completed: boolean) {
    if (this.revision(claim) === undefined) return;
    const requestId = presenceRequestId(claim);
    this.store.enqueueMemoryJob({ key: 'response:' + requestId, kind: 'response', payload: { scope: claim.scope, presenceRequestId: requestId,
      sourceRevision: this.revision(claim), text, completed } });
  }

  async read(claim: PresenceLearningClaim, name: string, args: Record<string, unknown>, revision: string, signal: AbortSignal) {
    if (name === 'memory_recall_details') return this.memory.recallDetails({ scope: claim.scope, requestId: presenceRequestId(claim), ...schemas[name].parse(args), signal });
    if (name !== 'memory_search' && name !== 'memory_list' && name !== 'memory_note') throw Error('陪伴手记没有这项工具。');
    const value = await this.memory.readScoped(claim.scope, name, schemas[name].parse(args), signal, true) as {
      available: boolean; provenance?: { revision: string; sourceEventIds: string[]; sourceMessageIds: string[] }; records?: {id?:string}[];
    };
    signal.throwIfAborted();
    if (value.available) {
      if (value.provenance?.revision !== revision) throw Error('记忆来源已变化，稍后重新阅读。');
      this.retain(claim, 'event', value.provenance.sourceEventIds);
      this.retain(claim, 'message', value.provenance.sourceMessageIds);
      this.retain(claim, 'note', (value.records ?? []).flatMap(r => typeof r.id === 'string' && /^[a-f0-9]{64}$/u.test(r.id) ? [r.id] : []));
    }
    return value;
  }
}
