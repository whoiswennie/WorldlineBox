import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { scheduleDraft, type CompanionSchedule, type CompanionScheduleState, type ScheduleCommand, type ScheduleDraft } from '../../shared/companion-schedule';
import type { BotStore } from './store';
import type { BotTopics } from './topics';
import { hasPresenceLearningWork } from './presence-learning-store';
import { pendingReflectionSql } from './persona-reflection-queue';

const source = 'companion-schedule';
const key = (id: string) => `companion-schedule:${id}`;

export function hasCompanionBackgroundWork(file: string): boolean {
  if (!existsSync(file)) return false;
  const ReadonlyDatabase = Database as new (filename: string, options: { readonly: boolean; fileMustExist: boolean }) => BotScheduleReader;
  const db = new ReadonlyDatabase(file, { readonly: true, fileMustExist: true });
  try {
    if (hasPresenceLearningWork(db)) return true;
    const hasTable = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (hasTable('bot_experience_events') && db.prepare('SELECT 1 FROM bot_experience_events LIMIT 1').get()) return true;
    // A lone entry is already useful. Desktop material wakes its own worker.
    if (hasTable('bot_diary_days') && db.prepare(`SELECT 1 FROM bot_diary_days d WHERE job IS NULL AND
      (SELECT count(*) FROM bot_experience_journals j WHERE j.companion_id=d.companion_id AND j.conversation_id=d.conversation_id
        AND j.domain=d.domain AND j.day=d.day AND j.status='indexed') +
      (SELECT count(*) FROM bot_diary_entries a WHERE a.companion_id=d.companion_id AND a.conversation_id=d.conversation_id
        AND a.domain=d.domain AND a.day=d.day AND a.status='indexed') >= 2 LIMIT 1`).get()) return true;
    if (hasTable('bot_experience_journals') && db.prepare(`SELECT 1 FROM bot_experience_journals j
      WHERE status IN ('running','writing') OR (status='failed'
        ${hasTable('bot_experience_work')?'AND NOT EXISTS(SELECT 1 FROM bot_experience_work w WHERE w.journal_id=j.id)':''})
      LIMIT 1`).get()) return true;
    if (hasTable('bot_presence_live_transcripts') && db.prepare('SELECT 1 FROM bot_presence_live_transcripts LIMIT 1').get()) return true;
    if (hasTable('bot_metadata') && db.prepare(pendingReflectionSql + ' LIMIT 1').get()) return true;
    if (hasTable('bot_metadata') && db.prepare("SELECT 1 FROM bot_metadata WHERE key GLOB 'companion-schedule:*' AND json_extract(value,'$.enabled')=1 LIMIT 1").get()) return true;
    if (hasTable('bot_memory_jobs') && db.prepare("SELECT 1 FROM bot_memory_jobs WHERE status IN ('queued','running') LIMIT 1").get()) return true;
    if (hasTable('bot_maintenance_index_intents') && db.prepare('SELECT 1 FROM bot_maintenance_index_intents LIMIT 1').get()) return true;
    if (!hasTable('bot_maintenance_settings')) return false;
    const canHold = hasTable('bot_metadata') && db.prepare("SELECT 1 FROM pragma_table_info('bot_maintenance_settings') WHERE name='idle_organize_version'").get();
    const unblocked = "NOT EXISTS(SELECT 1 FROM bot_metadata h WHERE h.key='maintenance-organize-held:'||s.owner_key AND CAST(h.value AS INTEGER)>=s.dirty)";
    if (hasTable('bot_maintenance_maturity') && db.prepare(`SELECT 1 FROM bot_maintenance_maturity m JOIN bot_maintenance_settings s ON s.owner_key=m.owner_key
      WHERE json_extract(s.settings_json,'$.enabled')=1 ${canHold ? 'AND '+unblocked : ''} LIMIT 1`).get()) return true;
    const hasDreamClock = db.prepare("SELECT 1 FROM pragma_table_info('bot_maintenance_settings') WHERE name='dream_planned'").get();
    const hasDreamBlock = db.prepare("SELECT 1 FROM pragma_table_info('bot_maintenance_settings') WHERE name='dream_blocked_version'").get();
    const pending = hasDreamBlock ? 'dirty>dream_planned AND dirty>dream_blocked_version' : hasDreamClock ? 'dirty>dream_planned' : 'dirty>0';
    return !!db.prepare(`SELECT 1 FROM bot_maintenance_settings s WHERE json_extract(settings_json,'$.enabled')=1 AND dirty>0 AND ${pending}
      ${canHold && hasDreamClock ? 'AND (idle_organize_version<=MAX(0,dream_planned) OR '+unblocked+')' : ''} LIMIT 1`).get();
  } finally { db.close(); }
}
interface BotScheduleReader { prepare(sql: string): { get(...args: string[]): unknown }; close(): void }

export function nextScheduleTime(recurrence: ScheduleDraft['recurrence'], after: number): number {
  if (recurrence.kind !== 'daily') return after + recurrence.minutes * 60000;
  const [hours, minutes] = recurrence.time.split(':').map(Number);
  const next = new Date(after);
  next.setHours(hours!, minutes!, 0, 0);
  if (next.getTime() <= after) {
    next.setDate(next.getDate() + 1);
    next.setHours(hours!, minutes!, 0, 0);
  }
  return next.getTime();
}

type Entry = Omit<CompanionSchedule, 'lastRun'> & { last?: { at: number; topicId: string; eventId: string } | { at: number; skipped: string } };
type Settings = { enabled: boolean; items: Entry[] };

function advanceSchedule(entry: Entry, now: number): void {
  if (entry.recurrence.kind === 'once') {
    entry.enabled = false;
    entry.nextAt = 0;
  } else {
    entry.nextAt = nextScheduleTime(entry.recurrence, now);
  }
}

export class BotSchedules {
  constructor(private readonly store: BotStore, private readonly topics: BotTopics) {
    // Upgrade schedules saved before the bundled game was retired.
    store.taskTransaction(sql => {
      const marker = 'migration:retired-game-schedules:2';
      if (store.getMetadata(marker)) return;
      const rows = sql.prepare("SELECT key,value FROM bot_metadata WHERE key GLOB 'companion-schedule:*'").all() as Array<{ key: string; value: string }>;
      const removed = new Map<string, Set<string>>();
      for (const row of rows) {
        const settings = JSON.parse(row.value) as { enabled: boolean; items: Array<Entry & { cabinWorld?: boolean }> };
        const retiredIds = new Set<string>();
        const items: Entry[] = [];
        for (const { cabinWorld, ...item } of settings.items) {
          // The old scheduler identified custom game tasks by flag or prompt, and seeded three stable preset IDs.
          if (item.id.startsWith('cabin-preset-') || cabinWorld === true || /小屋世界|cabin[ _-]world|\bcabin_\w+/i.test(item.prompt)) {
            retiredIds.add(item.id);
          } else {
            items.push(item);
          }
        }
        if (retiredIds.size) removed.set(row.key.slice('companion-schedule:'.length), retiredIds);
        const cleared = retiredIds.size > 0 && items.length === 0;
        store.setMetadata(row.key, JSON.stringify({ enabled: settings.enabled && !cleared, items }));
      }
      const pending = sql.prepare(`SELECT id,companion_id AS owner,json_extract(payload_json,'$.scheduleId') AS scheduleId,
        json_extract(payload_json,'$.cabinWorld') AS game FROM bot_inbox WHERE source_instance_id=? AND status IN ('queued','running')`)
        .all(source) as Array<{ id: string; owner: string; scheduleId: string; game: number | null }>;
      for (const run of pending) {
        if (run.game || run.scheduleId?.startsWith('cabin-preset-') || removed.get(run.owner)?.has(run.scheduleId)) store.cancelEvent(run.id);
      }
      store.setMetadata(marker, '1');
    });
  }

  private read(id: string): Settings {
    const json = this.store.getMetadata(key(id));
    return json ? JSON.parse(json) as Settings : { enabled: false, items: [] };
  }

  manage(id: string, command: ScheduleCommand, now = Date.now()): CompanionScheduleState {
    if (!this.store.getCompanion(id)) throw Error('伙伴不存在。');
    return this.store.taskTransaction(() => {
      const settings = this.read(id);
      const index = 'id' in command && command.id ? settings.items.findIndex(item => item.id === command.id) : -1;
      if ('id' in command && command.id && index < 0) throw Error('这位伙伴没有这项日程。');
      if (command.operation === 'settings' && settings.enabled !== command.enabled) {
        settings.enabled = command.enabled;
        if (settings.enabled) for (const item of settings.items) {
          if (item.enabled) item.nextAt = nextScheduleTime(item.recurrence, now);
        }
      }
      if (command.operation === 'save') {
        const draft = scheduleDraft.parse(command.draft), current = settings.items[index];
        if (!current && settings.items.length >= 64) throw Error('每位伙伴最多保存 64 项日程。');
        const keepTime = current?.enabled === draft.enabled && JSON.stringify(current.recurrence) === JSON.stringify(draft.recurrence);
        const item = { ...current, ...draft, id: current?.id ?? randomUUID(), nextAt: keepTime ? current.nextAt : nextScheduleTime(draft.recurrence, now) };
        if (current) settings.items[index] = item; else settings.items.push(item);
      }
      if (command.operation === 'toggle') {
        const item = settings.items[index]!;
        if (item.enabled !== command.enabled) {
          item.enabled = command.enabled;
          item.nextAt = nextScheduleTime(item.recurrence, now);
        }
      }
      if (command.operation === 'delete') settings.items.splice(index, 1);
      if (command.operation !== 'list' && command.operation !== 'reflection') this.store.setMetadata(key(id), JSON.stringify(settings));
      const reflection = this.store.reflections.settings(id, command.operation === 'reflection' ? command : undefined, now);
      return { enabled: settings.enabled, ...(reflection && { reflection }), items: settings.items.map(({ last, ...item }) => ({ ...item,
        ...(last ? { lastRun: 'skipped' in last ? { at: last.at, status: 'skipped' }
          : { at: last.at, topicId: last.topicId, status: this.store.getEvent(last.eventId)?.status ?? 'unknown' } } : {}),
      })) };
    });
  }

  tick(now = Date.now()): { kind: 'queued'; room: string } | undefined {
    return this.store.taskTransaction(sql => {
      const active = sql.prepare("SELECT companion_id AS id FROM bot_inbox WHERE source_instance_id=? AND status IN ('queued','running')").all(source) as Array<{ id: string }>;
      const busy = new Set(active.map(run => run.id));
      const rows = sql.prepare("SELECT key,value FROM bot_metadata WHERE key GLOB 'companion-schedule:*' AND json_extract(value,'$.enabled')=1 ORDER BY key").all() as Array<{key: string; value: string}>;
      const due = rows.flatMap(row => {
        const id = row.key.slice('companion-schedule:'.length), companion = this.store.getCompanion(id);
        if (!companion || companion.enabled === false || busy.has(id)) return [];
        const settings = JSON.parse(row.value) as Settings;
        return settings.items.filter(item => item.enabled && item.nextAt <= now).map(item => ({ id, key: row.key, item, settings }));
      }).sort((a, b) => a.item.nextAt - b.item.nextAt)[0];
      if (due) {
        const { id, item, settings } = due;
        const room = this.store.openDirect(id);
        const runId = `${item.id}:${item.nextAt}`;
        const topic = this.topics.create(room.id, runId, `日程 · ${item.title}`, false);
        const result = this.store.enqueue({ conversationId: room.id, recipientIds: [id], source: 'schedule', senderId: 'schedule', senderName: '日程',
          sourceInstanceId: source, sourceMessageId: runId, content: item.prompt,
          payload: { scheduleId: item.id, scheduleTitle: item.title } });
        this.topics.bind(result.events, topic);
        item.last = { at: now, eventId: result.events[0]!.id, topicId: topic.id };
        advanceSchedule(item, now);
        this.store.setMetadata(due.key, JSON.stringify(settings));
        return { kind: 'queued', room: room.id };
      }
      return undefined;
    });
  }
}
