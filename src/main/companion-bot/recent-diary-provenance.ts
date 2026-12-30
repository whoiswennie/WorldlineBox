import type { BotMediaRef } from '../../shared/companion-bot-media';
import type { BotStore, BotTaskSql } from './store';

export interface RecentDiaryProvenanceScope {
  companionId: string;
  conversationId: string;
  securityDomainId: string;
}

export interface RecentDiaryProvenanceNote {
  id: string;
  diaryDate?: string;
  sourceEventId?: string;
  sourceMessageIds?: string[];
}

/** A bounded, human-readable source projection for the VCP short-term window.
 * It deliberately carries stable IDs and app operations instead of arbitrary
 * filesystem paths. The renderer can use those operations to open the exact
 * source record without giving the model a new capability. */
export interface RecentDiaryProvenance {
  kind: 'chat' | 'audio' | 'video' | 'screen' | 'journal' | 'event';
  at?: number;
  sender?: string;
  senderId?: string;
  conversationId?: string;
  conversationTitle?: string;
  conversationKind?: string;
  text?: string;
  sourceId?: string;
  references?: string[];
}

type Row = Record<string, unknown>;
const row = (value: unknown) => value as Row;
const stringValue = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const numberValue = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const json = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
};
const idsJson = (ids: readonly string[]) => JSON.stringify([...new Set(ids)].slice(0, 512));
const iso = (value: unknown) => {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : undefined;
};
const locator = (operation: string, values: Record<string, string | undefined>) => {
  const query = Object.entries(values).filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(value!)}`).join('&');
  return `${operation}?${query}`;
};

function attachmentReferences(value: unknown): string[] {
  const parsed = json(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const ref = item as Partial<BotMediaRef>;
    const name = stringValue(ref.name) ?? stringValue(ref.originalName);
    const url = stringValue(ref.url);
    const mime = stringValue(ref.mimeType);
    if (!name && !url) return [];
    return [url ? `附件${name ? `「${name}」` : ''}：${url}` : `附件${name ? `「${name}」` : ''}${mime ? `（${mime}）` : ''}`];
  }).slice(0, 8);
}

function conversationFields(source: Row) {
  return {
    conversationId: stringValue(source.conversationId),
    conversationTitle: stringValue(source.conversationTitle),
    conversationKind: stringValue(source.conversationKind),
  };
}

/** Resolve VCP note lineage against the local immutable timeline. This stays
 * inside the companion's visibility rules and returns no data when a source
 * was withdrawn or the caller cannot see its conversation. */
export function resolveRecentDiaryProvenance(store: BotStore, scope: RecentDiaryProvenanceScope, note: RecentDiaryProvenanceNote): RecentDiaryProvenance[] {
  const requested = [...new Set([note.sourceEventId, ...(note.sourceMessageIds ?? [])].filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, 512);
  if (!requested.length) return [];

  const sources = store.taskTransaction(sql => {
    const result: RecentDiaryProvenance[] = [];
    const has = (name: string) => !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    const sourceRows = sql.prepare(`SELECT i.id,i.source_record_id,i.occurred_at,i.sender_id,i.sender_name,i.conversation_id,
      c.title AS conversation_title,c.kind AS conversation_kind,i.source
      FROM bot_inbox i JOIN bot_conversations c ON c.id=i.conversation_id
      WHERE i.id IN (SELECT value FROM json_each(?)) OR i.source_record_id IN (SELECT value FROM json_each(?))
      ORDER BY i.occurred_at,i.sequence`).all(idsJson(requested), idsJson(requested)) as unknown[];
    const messageIds = [...new Set([...requested, ...sourceRows.map(value => stringValue(row(value).source_record_id)).filter((id): id is string => !!id)])];
    const messages = sql.prepare(`SELECT m.id,m.created_at,m.sender_id,m.sender_name,m.conversation_id,m.content,m.attachments_json,
      c.title AS conversation_title,c.kind AS conversation_kind
      FROM bot_messages m JOIN bot_conversations c ON c.id=m.conversation_id
      WHERE m.id IN (SELECT value FROM json_each(?)) AND m.status='sent' ORDER BY m.sequence`).all(idsJson(messageIds)) as unknown[];
    for (const value of messages) {
      const current = row(value);
      result.push({ kind: 'chat', at: iso(current.created_at), sender: stringValue(current.sender_name), senderId: stringValue(current.sender_id),
        ...conversationFields({ conversationId: current.conversation_id, conversationTitle: current.conversation_title, conversationKind: current.conversation_kind }),
        text: stringValue(current.content)?.slice(0, 600), sourceId: stringValue(current.id), references: attachmentReferences(current.attachments_json) });
    }
    if (!has('bot_presence_batches') || !has('bot_presence_days')) return result;
    const batches = sql.prepare(`SELECT b.id,b.kind AS batch_kind,b.started,b.ended,b.source_ids,d.day,d.companion_id,d.conversation_id,
      c.title AS conversation_title,c.kind AS conversation_kind
      FROM bot_presence_batches b JOIN bot_presence_days d ON d.id=b.day_id
      JOIN bot_conversations c ON c.id=d.conversation_id
      WHERE (b.id IN (SELECT value FROM json_each(?))
        OR EXISTS(SELECT 1 FROM json_each(COALESCE(b.source_ids,'[]')) linked WHERE linked.value IN (SELECT value FROM json_each(?))))
        AND d.companion_id=? ORDER BY b.started,b.id`).all(idsJson(requested), idsJson(requested), scope.companionId) as unknown[];
    const batchIds = batches.map(value => stringValue(row(value).id)).filter((id): id is string => !!id);
    for (const value of batches) {
      const current = row(value), day = stringValue(current.day), conversation = conversationFields({ conversationId: current.conversation_id,
        conversationTitle: current.conversation_title, conversationKind: current.conversation_kind });
      result.push({ kind: 'journal', at: numberValue(current.started), sourceId: stringValue(current.id), ...conversation,
        references: day && stringValue(current.id) ? [locator('presence.learning.observations', {
          conversationId: conversation.conversationId, companionId: scope.companionId, day, batchId: stringValue(current.id), filter: 'journal',
        })] : [] });
    }
    if (!batchIds.length) return result;
    const batchesJson = idsJson(batchIds);
    if (has('bot_presence_messages')) {
      const captured = sql.prepare(`SELECT p.message_id,p.observed_at,m.sender_id,m.sender_name,m.content,m.attachments_json,m.conversation_id,
        c.title AS conversation_title,c.kind AS conversation_kind
        FROM bot_presence_messages p JOIN bot_messages m ON m.id=p.message_id
        JOIN bot_conversations c ON c.id=m.conversation_id
        WHERE p.batch_id IN (SELECT value FROM json_each(?)) ORDER BY p.observed_at,p.message_id`).all(batchesJson) as unknown[];
      // Chat rows are already rendered with their sender and room. Keep a
      // capture marker as an additional source only when the message itself
      // was not in the note lineage.
      const seen = new Set(messages.map(value => stringValue(row(value).id)).filter((id): id is string => !!id));
      for (const value of captured) {
        const current = row(value), messageId = stringValue(current.message_id);
        if (!messageId || seen.has(messageId)) continue;
        result.push({ kind: 'chat', at: numberValue(current.observed_at), sender: stringValue(current.sender_name), senderId: stringValue(current.sender_id),
          ...conversationFields({ conversationId: current.conversation_id, conversationTitle: current.conversation_title, conversationKind: current.conversation_kind }),
          text: stringValue(current.content)?.slice(0, 600), sourceId: messageId, references: attachmentReferences(current.attachments_json) });
      }
    }
    if (has('bot_presence_transcripts') && has('bot_presence_clips')) {
      const audio = sql.prepare(`SELECT t.id,t.batch_id,t.started,t.ended,t.start_seconds,t.end_seconds,t.content,t.clip_id,d.day,d.conversation_id,
        c.title AS conversation_title,c.kind AS conversation_kind
        FROM bot_presence_transcripts t JOIN bot_presence_batches b ON b.id=t.batch_id
        JOIN bot_presence_days d ON d.id=b.day_id JOIN bot_conversations c ON c.id=d.conversation_id
        JOIN bot_presence_clips clip ON clip.id=t.clip_id
        WHERE t.batch_id IN (SELECT value FROM json_each(?)) AND clip.companion_id=?
        ORDER BY t.started,t.id`).all(batchesJson, scope.companionId) as unknown[];
      for (const value of audio) {
        const current = row(value), day = stringValue(current.day), clipId = stringValue(current.clip_id), id = stringValue(current.id), batchId = stringValue(current.batch_id);
        const refs = [
          day && batchId ? locator('presence.learning.observations', {
            conversationId: stringValue(current.conversation_id), companionId: scope.companionId, day, batchId, filter: 'audio',
          }) : undefined,
          day && clipId ? locator('presence.learning.media', {
            conversationId: stringValue(current.conversation_id), companionId: scope.companionId, day, id: clipId,
          }) : undefined,
        ].filter((item): item is string => !!item);
        result.push({ kind: 'audio', at: numberValue(current.started), sourceId: id, ...conversationFields({ conversationId: current.conversation_id,
          conversationTitle: current.conversation_title, conversationKind: current.conversation_kind }), text: stringValue(current.content)?.slice(0, 600), references: refs });
      }
    }
    if (has('bot_presence_clips') && has('bot_presence_clip_ranges')) {
      const clips = sql.prepare(`SELECT c.id,c.started,c.ended,r.started AS range_started,r.ended AS range_ended,d.day,d.conversation_id,
        cx.title AS conversation_title,cx.kind AS conversation_kind
        FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
        JOIN bot_presence_batches b ON b.id=r.batch_id JOIN bot_presence_days d ON d.id=b.day_id
        JOIN bot_conversations cx ON cx.id=d.conversation_id
        WHERE r.batch_id IN (SELECT value FROM json_each(?)) AND c.companion_id=? AND c.raw_present=1
        ORDER BY r.started,c.id`).all(batchesJson, scope.companionId) as unknown[];
      for (const value of clips) {
        const current = row(value), day = stringValue(current.day), id = stringValue(current.id);
        result.push({ kind: 'video', at: numberValue(current.range_started) ?? numberValue(current.started), sourceId: id,
          ...conversationFields({ conversationId: current.conversation_id, conversationTitle: current.conversation_title, conversationKind: current.conversation_kind }),
          references: day && id ? [locator('presence.learning.media', {
            conversationId: stringValue(current.conversation_id), companionId: scope.companionId, day, id,
          })] : [] });
      }
    }
    if (has('bot_presence_evidence')) {
      const evidence = sql.prepare(`SELECT e.id,e.kind,e.started,e.ended,e.clip_id,d.day,d.conversation_id,
        c.title AS conversation_title,c.kind AS conversation_kind
        FROM bot_presence_evidence e JOIN bot_presence_batches b ON b.id=e.batch_id JOIN bot_presence_days d ON d.id=b.day_id
        JOIN bot_conversations c ON c.id=d.conversation_id
        WHERE e.batch_id IN (SELECT value FROM json_each(?)) AND e.state='ready' ORDER BY e.started,e.id`).all(batchesJson) as unknown[];
      for (const value of evidence) {
        const current = row(value), day = stringValue(current.day), id = stringValue(current.id), kind = current.kind === 'motion' ? 'video' : 'screen';
        result.push({ kind, at: numberValue(current.started), sourceId: id, ...conversationFields({ conversationId: current.conversation_id,
          conversationTitle: current.conversation_title, conversationKind: current.conversation_kind }),
          references: day && id ? [locator('presence.learning.media', {
            conversationId: stringValue(current.conversation_id), companionId: scope.companionId, day, id,
          })] : [] });
      }
    }
    return result;
  });
  const blocked = store.withdrawnIn(scope.companionId, scope.securityDomainId, sources.map(item => item.sourceId).filter((id): id is string => !!id));
  const seen = new Set<string>();
  return sources.filter(item => {
    if (item.sourceId && (blocked.has(item.sourceId) || seen.has(`${item.kind}:${item.sourceId}`))) return false;
    if (item.kind === 'chat' && item.sourceId && !store.isMessageVisibleToCompanion(item.sourceId, scope.companionId)) return false;
    if (item.sourceId) seen.add(`${item.kind}:${item.sourceId}`);
    return true;
  }).slice(0, 32);
}
