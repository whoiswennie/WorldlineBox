import type { ReflectionState, ScheduleCommand } from '../../shared/companion-schedule';
import type { BotStore } from './store';
import type { BotEvent } from './types';

const prefix = 'persona-reflection:';
const week = 7 * 24 * 3600_000;
const quiet = 10 * 60_000;
const maxAttempts = 3;
export const pendingReflectionSql = "SELECT key,value FROM bot_metadata WHERE key GLOB 'persona-reflection:*' AND json_extract(value,'$.enabled')=1 AND json_array_length(value,'$.items')>=2";
interface Reference { kind: 'chat' | 'diary'; id: string; at: number; derived?: string[]; failures?: number }
interface Queue extends Omit<ReflectionState, 'pending'> {
  items: Reference[];
  path?: string;
  room?: string;
  next?: number;
}

export interface ReflectionBatch { companionId: string; path: string; room: string; items: Reference[] }
export type ReflectionResult = NonNullable<ReflectionState['last']>['outcome'] | 'deferred' | { retain: string };

// Only IDs are queued. Re-read the audience, current card and source documents
// after the quiet period, including after a restart or a withdrawal.
export class ReflectionQueue {
  constructor(private readonly store: BotStore) {}

  private read(id: string): Queue | undefined {
    const raw = this.store.getMetadata(prefix + id);
    return raw ? JSON.parse(raw) as Queue : undefined;
  }

  private save(id: string, queue: Queue) {
    this.store.setMetadata(prefix + id, JSON.stringify(queue));
  }

  settings(id: string, command?: Extract<ScheduleCommand, {operation:'reflection'}>, now = Date.now()): ReflectionState | undefined {
    let queue = this.read(id);
    if (command) {
      queue = { ...queue, enabled: command.enabled, hours: command.hours, items: command.enabled ? queue?.items ?? [] : [] };
      if (!command.enabled) queue.next = undefined;
      this.save(id, queue);
    }
    if (!queue) return;
    const { enabled, hours, last } = queue;
    const pending = queue.path && this.store.growth.ensure(id).id === queue.path ? queue.items.filter(r => now - r.at < week).length : 0;
    return { enabled, hours, pending, last };
  }

  chat(event: BotEvent, now = Date.now()) {
    if (event.senderId !== 'user' || event.kind !== 'message' || !['user', 'gateway'].includes(event.source)) return;
    const text = event.content.replace(/[\s\p{P}\p{S}]/gu, '');
    if (text.length < 6 || /^(?:你好|谢谢|好的|收到|继续|哈哈|ok|thanks|hello)+$/iu.test(text)) return;
    const queue = this.read(event.companionId);
    if (!queue?.enabled || event.sourceInstanceId === 'reply-continuation') return;
    const room = this.store.getConversation(event.conversationId);
    if (room?.kind !== 'direct' || room.meeting) return;
    const path = this.store.getMetadata('growth-path:' + event.id);
    if (path) this.add(queue, event.companionId, path, event.conversationId, { kind:'chat', id:event.id, at:now });
  }

  diary(id: string, path: string, room: string, batch: string, now = Date.now(), derived: string[] = []) {
    const queue = this.read(id);
    // Managed note reads return the batch ID. Keep the underlying message
    // references too so its own conversation cannot corroborate this journal.
    if (queue?.enabled && derived.length <= 512) this.add(queue, id, path, room, { kind:'diary', id:batch, at:now, derived });
  }

  private add(queue: Queue, id: string, path: string, room: string, ref: Reference) {
    if (path !== this.store.growth.ensure(id).id ||
      this.store.taskTransaction(sql => sql.prepare('SELECT 1 FROM bot_growth_records WHERE path=? AND origin=?').get(path, ref.id))) return;
    const prior = queue.path === path && queue.room === room ? queue.items.filter(r => ref.at - r.at < week) : [];
    if (prior.some(r => r.id === ref.id)) return;
    if (ref.kind === 'diary' && ref.derived?.length) {
      // An interval journal can arrive half an hour after its chat. Do not
      // spend an evidence slot or a review interval re-counting that chat.
      const covered = new Set<string>();
      for (const item of prior) {
        if (item.kind !== 'chat') continue;
        const event = this.store.getEvent(item.id);
        if (event?.conversationId !== room || event.companionId !== id) continue;
        covered.add(event.id); covered.add(event.sourceMessageRecordId); covered.add(event.replyMessageId);
      }
      if (ref.derived.every(source => covered.has(source))) return;
    }
    this.save(id, { ...queue, path, room, items: [...prior, ref].slice(-8) });
  }

  take(now: number, busy: (id: string, room: string) => boolean): ReflectionBatch | undefined {
    return this.store.taskTransaction(sql => {
      const rows = sql.prepare(pendingReflectionSql).all() as {key:string; value:string}[];
      for (const row of rows) {
        const id = row.key.slice(prefix.length), queue = JSON.parse(row.value) as Queue;
        const { path, room, last, hours } = queue;
        if (!path || !room || (queue.next ?? 0) > now || !this.store.getCompanion(id)?.enabled) continue;
        const items = queue.items.filter(r => now - r.at < week);
        if (items.length !== queue.items.length) this.save(id, { ...queue, items });
        if (items.length < 2 || items.at(-1)!.at + quiet > now || (last && last.at + hours * 3600_000 > now)
          || this.store.growth.ensure(id).id !== path || busy(id, room)) continue;
        // Reserve the interval before dispatch. A crash cannot start a tight retry loop.
        this.save(id, { ...queue, items, next: now + hours * 3600_000 });
        return { companionId:id, path, room, items };
      }
    });
  }

  finish(batch: ReflectionBatch, outcome: ReflectionResult, now = Date.now()) {
    const queue = this.read(batch.companionId);
    if (!queue?.enabled || queue.path !== batch.path || queue.room !== batch.room) return;
    const current = (item: Reference) => batch.items.some(ref => ref.id === item.id && ref.at === item.at);
    if (!queue.items.some(current)) return;
    if (outcome === 'deferred') {
      queue.next = now + quiet;
    } else if (typeof outcome === 'object') {
      // Rehydration can discover additional common ancestors. Keep one
      // verified source for the next exchange without starting a cooldown.
      queue.items = queue.items.filter(item => !current(item) || item.id === outcome.retain);
      queue.next = undefined;
    } else if (outcome === 'failed') {
      // Count failures per reference, so a fresh arrival cannot renew a
      // failing batch's budget or be consumed by an earlier job.
      let retry = 0;
      queue.items = queue.items.filter(item => {
        if (!current(item)) return true;
        item.failures = (item.failures ?? 0) + 1;
        if (item.failures >= maxAttempts || now - item.at >= week) return false;
        retry = Math.max(retry, item.failures);
        return true;
      });
      queue.next = retry ? now + queue.hours * 3600_000 * 2 ** (retry - 1) : undefined;
      queue.last = { at:now, outcome };
    } else {
      queue.items = queue.items.filter(r => !current(r));
      queue.next = undefined;
      queue.last = { at:now, outcome };
    }
    this.save(batch.companionId, queue);
  }
}
