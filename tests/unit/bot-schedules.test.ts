import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { BotMaintenanceStore } from '../../src/main/companion-bot/memory-maintenance-store';
import { BotSchedules, hasCompanionBackgroundWork, nextScheduleTime } from '../../src/main/companion-bot/schedules';
import type { ScheduleDraft } from '../../src/shared/companion-schedule';

it('wakes the desktop service from durable diary work without opening a companion or launching a model', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wlb-companion-wake-'));
  const db = path.join(root, 'bot.sqlite');
  expect(hasCompanionBackgroundWork(db)).toBe(false);
  const store = new BotStore(db);
  try {
    const journal = new BotMaintenanceStore(store);
    store.createCompanion({ id: 'alice', name: 'Alice', persona: 'test' });
    const room = store.openDirect('alice'), scope = { conversationId: room.id, companionId: 'alice', securityDomainId: room.securityDomainId };
    journal.settings(scope);
    expect(hasCompanionBackgroundWork(db)).toBe(false);
    journal.activity(scope, 'native-indexed-note');
    expect(hasCompanionBackgroundWork(db)).toBe(true);
    journal.updateSettings(scope, { enabled: false });
    expect(hasCompanionBackgroundWork(db)).toBe(false);
    journal.updateSettings(scope, { enabled: true });
    store.taskTransaction(sql => sql.prepare('UPDATE bot_maintenance_settings SET dream_planned=dirty').run());
    expect(hasCompanionBackgroundWork(db)).toBe(true);
    store.taskTransaction(sql => sql.prepare('DELETE FROM bot_maintenance_maturity').run());
    expect(hasCompanionBackgroundWork(db)).toBe(false);
    // A prior release has no dream watermark until the service actually opens.
    store.taskTransaction(sql => {
      sql.prepare('ALTER TABLE bot_maintenance_settings RENAME TO previous_settings').run();
      sql.prepare('DROP TABLE bot_maintenance_maturity').run();
      sql.prepare('CREATE TABLE bot_maintenance_settings AS SELECT settings_json,dirty FROM previous_settings').run();
    });
    expect(hasCompanionBackgroundWork(db)).toBe(true);
    store.taskTransaction(sql => sql.prepare('UPDATE bot_maintenance_settings SET dirty=0').run());
    store.enqueueMemoryJob({ kind: 'mutation', key: 'pending-note', payload: { scope, operation: 'remember' } });
    expect(hasCompanionBackgroundWork(db)).toBe(true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

it('advances daily schedules at local clock time and intervals from the dispatch time', () => {
  const day = new Date(2026, 10, 13, 19, 59, 59).getTime();
  const daily = { kind: 'daily' as const, time: '20:00' };
  const due = nextScheduleTime(daily, day);
  expect(due).toBe(new Date(2026, 10, 13, 20).getTime());
  expect(nextScheduleTime(daily, due)).toBe(new Date(2026, 10, 14, 20).getTime());
  expect(nextScheduleTime({ kind: 'interval', minutes: 15 }, due)).toBe(due + 900000);
});

it('persists schedules, catches up once, preserves the active topic and scopes edits to the owner', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wlb-schedule-'));
  const db = path.join(root, 'bot.sqlite');
  let store = new BotStore(db);
  try {
    store.createCompanion({ id: 'schedule-owner', name: '日程伙伴', persona: '按日程执行。' });
    store.createCompanion({ id: 'other-owner', name: '其他伙伴', persona: '独立的日程。' });
    const room = store.openDirect('schedule-owner');
    const active = new BotTopics(store).create(room.id, 'user-topic', '当前聊天');
    let schedules = new BotSchedules(store, new BotTopics(store));
    const draft: ScheduleDraft = { title: '喂鱼', prompt: '提醒我喂鱼', enabled: true, recurrence: { kind: 'interval', minutes: 1 } };
    const entry = schedules.manage('schedule-owner', { operation: 'save', draft }, 1000).items.find(item => item.title === draft.title)!;
    expect(hasCompanionBackgroundWork(db)).toBe(false);
    expect(schedules.tick(90000)).toBeUndefined();
    expect(() => schedules.manage('other-owner', { operation: 'delete', id: entry!.id })).toThrow();
    schedules.manage('schedule-owner', { operation: 'settings', enabled: true }, 1000);
    expect(hasCompanionBackgroundWork(db)).toBe(true);
    store.close();
    store = new BotStore(db);
    const topics = new BotTopics(store);
    schedules = new BotSchedules(store, topics);
    expect(schedules.tick(3600000)).toEqual({ kind: 'queued', room: room.id });
    expect(schedules.tick(3600000)).toBeUndefined();
    expect(topics.current(room.id)?.id).toBe(active.id);
    const after = schedules.manage('schedule-owner', { operation: 'list' }).items.find(item => item.id === entry.id)!;
    expect(after.nextAt).toBe(3660000);
    expect(after.lastRun?.topicId).not.toBe(active.id);
    expect(after.lastRun?.status).toBe('queued');
    expect(store.messagesPage(room.id).items.filter(message => message.senderId === 'schedule')).toHaveLength(1);
    const edited = schedules.manage('schedule-owner', { operation: 'save', id: after.id, draft: { ...draft, prompt: '提醒我查看鱼缸' } }, 3600010).items.find(item => item.id === entry.id)!;
    expect(edited.nextAt).toBe(after.nextAt);
    expect(edited.prompt).toBe('提醒我查看鱼缸');
    expect(schedules.manage('schedule-owner', { operation: 'delete', id: edited.id }).items.map(item => item.id)).not.toContain(edited.id);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

it('removes built-in and linked game schedules across owners, preserving unrelated reminders and pending runs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wlb-schedule-upgrade-'));
  const store = new BotStore(path.join(root, 'bot.sqlite'));
  try {
    store.createCompanion({ id: 'owner', name: '伙伴', persona: '按日程执行。' });
    store.createCompanion({ id: 'other', name: '另一位伙伴', persona: '执行提醒。' });
    const item = { title: '定时照顾小鱼', prompt: '提醒我给家里的鱼喂食', enabled: true, nextAt: 1000, recurrence: { kind: 'interval', minutes: 5 } };
    const presets = [0, 1, 2].map(index => ({ ...item, id: 'cabin-preset-' + index }));
    store.setMetadata('companion-schedule:owner', JSON.stringify({ enabled: true, presetsAdded: true, items: [
      { ...item, id: 'notes' }, ...presets, { ...item, id: 'flag', cabinWorld: true }, { ...item, id: 'tool', prompt: '调用 cabin_use' },
    ] }));
    store.setMetadata('companion-schedule:other', JSON.stringify({ enabled: true, items: presets }));
    const enqueue = (owner: string, scheduleId: string) => store.enqueue({ conversationId: store.openDirect(owner).id,
      recipientIds: [owner], source: 'schedule', senderId: 'schedule', sourceInstanceId: 'companion-schedule', sourceMessageId: owner + scheduleId,
      content: '执行日程', payload: { scheduleId } }).events[0]!.id;
    const old = enqueue('owner', 'tool'), preset = enqueue('other', 'cabin-preset-1'), keep = enqueue('owner', 'notes');
    for (let restart = 0; restart < 2; restart++) {
      const schedules = new BotSchedules(store, new BotTopics(store));
      expect(schedules.manage('owner', { operation: 'list' })).toEqual({ enabled: true, items: [{ ...item, id: 'notes' }] });
      expect(schedules.manage('other', { operation: 'list' })).toEqual({ enabled: false, items: [] });
      expect(store.getEvent(old)?.status).toBe('cancelled');
      expect(store.getEvent(preset)?.status).toBe('cancelled');
      expect(store.getEvent(keep)?.status).toBe('queued');
    }
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
