import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { botPresenceResume, type BotPresenceResume } from '../../shared/companion-bot-media';
import type { BotStore } from './store';

const key = 'desktop-presence-resume';

function parse(value?: string) {
  if (!value) return;
  try { return botPresenceResume.safeParse(JSON.parse(value)).data; } catch { return; }
}

// The launcher can check the switch without initializing a companion runtime.
export function readPresenceResume(file: string, store?: BotStore) {
  if (store) return parse(store.getMetadata(key));
  if (!existsSync(file)) return;
  const Reader = Database as new (file: string, options: { readonly: boolean; fileMustExist: boolean }) => {
    prepare(sql: string): { get(...args: string[]): unknown }; close(): void;
  };
  const db = new Reader(file, { readonly: true, fileMustExist: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_metadata'").get()) return;
    const row = db.prepare('SELECT value FROM bot_metadata WHERE key=?').get(key) as { value: string } | undefined;
    return parse(row?.value);
  } finally { db.close(); }
}

function updateResume(store: BotStore, change: BotPresenceResume) {
  const previous = parse(store.getMetadata(key));
  const sameRoom = previous?.conversationId === change.conversationId && previous.companionId === change.companionId;
  if (!sameRoom && !change.energy && !change.petMode) return;
  const next = sameRoom ? { ...previous, ...change } : change;
  store.setMetadata(key, next.energy || next.petMode ? JSON.stringify(next) : '');
}

export function rememberPresence(store: BotStore, intent: Required<Pick<BotPresenceResume, 'conversationId' | 'companionId' | 'energy'>>) {
  updateResume(store, intent);
}

export function rememberPetMode(store: BotStore, conversationId: string, companionId: string, petMode: BotPresenceResume['petMode']) {
  updateResume(store, { conversationId, companionId, petMode });
}

export function forgetPresence(store: BotStore, conversationId: string) {
  const saved = parse(store.getMetadata(key));
  if (saved?.conversationId === conversationId) store.setMetadata(key, saved.petMode ? JSON.stringify({ ...saved, energy: undefined }) : '');
}

export function forgetMeeting(store: BotStore, conversationId: string) {
  if (parse(store.getMetadata(key))?.conversationId === conversationId) store.setMetadata(key, '');
}
