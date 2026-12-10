import { z } from 'zod';
import type { BotBrain } from './brain-router';
import { BotDshBrain, type BotDshAudience, type BotDshCallback, type BotDshRun } from './dsh-brain';
import type { BotMemoryScope, BotMemoryService } from './memory-service';
import type { BotToolCall } from './tool-server';

type Source = { id: string; checksum: string; createdAt?: string };
interface Evidence {
  scope: BotMemoryScope; revision: string; sources: readonly Source[];
  companion?: { name: string }; title: string;
}
type Turn = Omit<BotDshRun, 'callback' | 'tools' | 'role'>;
interface SessionOptions {
  brain: Pick<BotBrain, 'run' | 'archive'>;
  callback(laneId: string, eventId: string, scope: BotMemoryScope): Promise<BotDshCallback>;
  sessions?: MaintenanceSessions;
  release?(laneId: string): void;
}
const listInput = z.strictObject({ offset: z.number().int().nonnegative().optional() });
const noteInput = z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/u), offset: z.number().int().nonnegative().optional() });
const tools = [
  { name: 'memory_list', description: '分页列出本轮选定的日记编号、版本和时间。', parameters: z.toJSONSchema(listInput) },
  { name: 'memory_note', description: '读取本轮选定的 VCP 日记原文。按字符偏移翻页核对引文。', parameters: z.toJSONSchema(noteInput) },
];

/** One capability per native turn. A model can reread only the approved source versions. */
export class MaintenanceSessions {
  private readonly active = new Map<string, { evidence: Evidence; eventId: string; signal?: AbortSignal }>();
  constructor(private readonly memory: Pick<BotMemoryService, 'readNote' | 'withdrawnSources'>,
    private readonly workspace: (id: string) => string, private readonly audience: (scope: BotMemoryScope) => BotDshAudience) {}

  open(turn: Turn, evidence: Evidence) {
    const { scope, companion, title } = evidence;
    if (!companion) return;
    if (this.active.has(turn.laneId)) throw Error('维护会话已有进行中的任务。');
    const session = { cwd: this.workspace(scope.companionId), workspaceTitle: companion.name,
      sessionTitle: title, audience: this.audience(scope), tools };
    this.active.set(turn.laneId, { eventId: turn.eventId, signal: turn.signal, evidence });
    return session;
  }
  close(laneId: string) { this.active.delete(laneId); }

  async tool(call: BotToolCall, signal: AbortSignal) {
    const task = this.active.get(call.laneId);
    if (!task || call.eventId !== task.eventId || call.rootSessionId && call.rootSessionId !== BotDshBrain.sessionId(call.laneId))
      throw Error('维护工具没有有效的任务。');
    const { scope, revision, sources } = task.evidence;
    const live = task.signal ? AbortSignal.any([task.signal, signal]) : signal;
    const check = async () => {
      live.throwIfAborted();
      const current = await this.memory.withdrawnSources(scope);
      live.throwIfAborted();
      this.audience(scope);
      if (this.active.get(call.laneId) !== task || current.revision !== revision)
        throw Error('本轮日记来源已经变化。');
    };
    await check();
    if (call.name === 'memory_list') {
      const { offset = 0 } = listInput.parse(call.args);
      return { items: sources.slice(offset, offset + 20).map(({ id, checksum, createdAt }) => ({ id, checksum, createdAt })),
        nextOffset: sources.length > offset + 20 ? offset + 20 : undefined };
    }
    if (call.name !== 'memory_note') throw Error('维护工具只允许查阅本轮日记。');
    const { id, offset = 0 } = noteInput.parse(call.args);
    const source = sources.find(item => item.id === id);
    if (!source) throw Error('这篇日记不在本轮选定的来源中。');
    const note = await this.memory.readNote(scope, { id }, live) as { indexState?: string; checksum?: string; content?: string } | undefined;
    await check();
    if (note?.indexState !== 'indexed' || note.checksum !== source.checksum || typeof note.content !== 'string')
      throw Error('这篇日记的版本已变化。');
    return { id, checksum: note.checksum, content: note.content.slice(offset, offset + 3000),
      nextOffset: note.content.length > offset + 3000 ? offset + 3000 : undefined };
  }
}

export async function runMaintenanceTurn(options: SessionOptions, turn: Turn, evidence: Evidence) {
  const session = options.sessions?.open(turn, evidence);
  try {
    const callback = await options.callback(turn.laneId, turn.eventId, evidence.scope);
    return await options.brain.run({ ...turn, role: 'brain', tools: [], ...session, callback });
  } finally {
    if (session) options.sessions!.close(turn.laneId);
    options.release?.(turn.laneId);
  }
}
