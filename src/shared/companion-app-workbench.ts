import type { BotAppId } from './companion-apps';

/** Desktop-only view data. Never published as a message, model input or tool receipt. */
export interface BotAppItem {
  title: string;
  subtitle?: string;
  cover?: string;
  tabId?: string;
  videoId?: string;
  trackId?: string;
  collection?: 'artists'|'albums'|'playlists'|'creators'|'sections';
  collectionId?: string;
  access?: 'vip' | 'paid';
  url?: string;
  duration?: number;
  assetId?: string;
  libraryId?: string;
}

export interface BotAppStep {
  id: string;
  app: BotAppId;
  tool: string;
  action: string;
  subject?: string;
  playlistId?: string;
  page?: number;
  category?: string;
  libraryId?: string;
  order?: string;
  startedAt: number;
  finishedAt?: number;
  cardId?: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  tabId?: string;
  items?: BotAppItem[];
  pointer?: { x: number; y: number };
  total?: number;
  problem?: 'access' | 'network' | 'unavailable' | 'playback';
}
