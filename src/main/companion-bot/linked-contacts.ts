import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DEVICE_CHAT, FILE_COUNT, FILE_LIMIT, type LinkedContact } from '../../shared/computer-link';
import type { BotMediaRef } from '../../shared/companion-bot-media';
import type { BotStore } from './store';
import type { BotMediaService } from './media-service';
import type { ComputerLink } from './computer-link';
import { fileName, type Payload } from './computer-wire';

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const linkedId = (peer: string, agent: string) => 'linked-' + hash(JSON.stringify([peer, agent]));

// A linked contact participates in native rooms and events but has no local
// model, workspace, persona templates or credentials. Only local actors export.
export function reconcileContacts(store: BotStore, peers: ReturnType<ComputerLink['directory']>) {
  const stamp = new Date().toISOString();
  return store.taskTransaction((sql) => {
    const previous = new Set(
      (sql.prepare("SELECT id FROM bot_companions WHERE id LIKE 'linked-%'").all() as { id: string }[]).map(
        (x) => x.id,
      ),
    );
    const upsert = sql.prepare(`INSERT INTO bot_companions(id,name,persona,created_at,updated_at,profile_json)
      VALUES(?,?,'',?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at,profile_json=excluded.profile_json`);
    let changed = false;
    for (const peer of peers) {
      const duplicate = peers.some((other) => other.id !== peer.id && other.name === peer.name);
      const device = peer.name + (duplicate ? ' · ' + peer.id.slice(0, 6) : '');
      const entries = [
        ...peer.agents,
        { id: DEVICE_CHAT, name: device, avatar: undefined, summary: undefined, work: undefined },
      ];
      for (const agent of entries) {
        const id = linkedId(peer.id, agent.id);
        previous.delete(id);
        const contact: LinkedContact = {
          peer: peer.id,
          agent: agent.id,
          device,
          phone: peer.phone,
          online: peer.online,
          paused: peer.paused,
          available: true,
          label: agent.name,
        };
        const name = agent.id === DEVICE_CHAT ? device : agent.name + ' · ' + device;
        const person = store.getCompanion(id);
        const profile = agent.summary
          ? { kind: agent.work ? 'existing' : 'original', summary: agent.summary, work: agent.work }
          : undefined;
        if (
          person &&
          person.name === name &&
          JSON.stringify(person.linked) === JSON.stringify(contact) &&
          person.avatar === agent.avatar &&
          JSON.stringify(person.profile) === JSON.stringify(profile)
        )
          continue;
        upsert.run(id, name, stamp, stamp, profile ? JSON.stringify(profile) : null);
        store.setMetadata('linked:' + id, JSON.stringify(contact));
        store.setMetadata('companion-avatar:' + id, agent.avatar ?? '');
        store.setMetadata('companion-enabled:' + id, peer.paused ? '0' : '1');
        sql.prepare('UPDATE bot_conversations SET title=? WHERE direct_key=?').run(name, id);
        changed = true;
      }
    }
    for (const id of previous) {
      const prior = store.getCompanion(id)?.linked;
      if (!prior?.available) continue;
      store.setMetadata('linked:' + id, JSON.stringify({ ...prior, available: false, online: false }));
      store.setMetadata('companion-enabled:' + id, '0');
      store.setMetadata('companion-avatar:' + id, '');
      sql.prepare('UPDATE bot_companions SET profile_json=NULL WHERE id=?').run(id);
      changed = true;
    }
    return changed;
  });
}

export async function outboundFiles(
  media: BotMediaService | undefined,
  room: string,
  refs: BotMediaRef[] = [],
  signal: AbortSignal,
) {
  if (refs.length > FILE_COUNT || refs.reduce((n, f) => n + f.size, 0) > FILE_LIMIT)
    throw Error('电脑互传每条消息最多 16 个文件，合计 64 MiB。');
  const files: Payload[] = [];
  for (const ref of refs) {
    if (!media || !fileName.safeParse(ref.name).success) throw Error('附件无法传输。');
    const source = await media.verifiedLocalFile(room, ref.id, signal);
    if (source.ref.size !== ref.size) throw Error('附件大小已变化。');
    const bytes = await readFile(source.path, { signal });
    if (bytes.length !== ref.size || hash(bytes) !== source.ref.sha256) throw Error('附件内容已变化。');
    files.push({ name: ref.name, bytes });
  }
  return files;
}

// Import through the ordinary media manifest. Never trust a path or an object
// handle supplied by another host. Duplicate basenames get separate staging dirs.
export async function inboundFiles(
  media: BotMediaService | undefined,
  room: string,
  files: Payload[],
  signal: AbortSignal,
) {
  if (!files.length) return [];
  if (!media) throw Error('聊天媒体服务尚未就绪。');
  const dir = await mkdtemp(path.join(tmpdir(), 'wlb-inbox-'));
  try {
    const paths: string[] = [];
    for (const file of files) {
      const parent = path.join(dir, String(paths.length));
      await mkdir(parent);
      const target = path.join(parent, fileName.parse(file.name));
      await writeFile(target, file.bytes, { signal, flag: 'wx', mode: 0o600 });
      paths.push(target);
    }
    signal.throwIfAborted();
    return await media.importFiles({ conversationId: room, paths, mobileUpload: true });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

export async function importInbox(
  store: BotStore,
  link: ComputerLink,
  media: BotMediaService | undefined,
  signal: AbortSignal,
  notify: (room: string) => void,
) {
  const cursor = 'linked-inbox-sequence';
  while (!signal.aborted) {
    const batch = link.inbox(Number(store.getMetadata(cursor) ?? 0));
    if (!batch.length) return;
    for (const item of batch) {
      const actor = linkedId(item.peer, item.pair?.remote ?? item.agent);
      if (
        item.mirrored ||
        !store.getCompanion(actor)?.linked?.available ||
        (item.pair && !store.getCompanion(item.pair.local))
      ) {
        store.setMetadata(cursor, String(item.seq));
        continue;
      }
      const room = item.pair ? store.openPeer(item.pair.local, actor) : store.openDirect(actor);
      const files = item.files.flatMap((file) => link.file(file.id, item.peer) ?? []);
      const attachments = await inboundFiles(media, room.id, files, signal);
      signal.throwIfAborted();
      const mine = item.side === 'me';
      const sender = mine ? 'user' : item.side === 'local' && item.pair ? item.pair.local : actor;
      if (store.getCompanion(actor)?.linked?.available)
        store.taskTransaction((sql) => {
          const { message } = store.enqueue({
            conversationId: room.id,
            senderId: sender,
            senderName: mine ? store.getMetadata('desktop-user-name') : undefined,
            source: mine ? 'user' : 'gateway',
            sourceInstanceId: 'device-inbox',
            sourceMessageId: String(item.seq),
            recipientIds: [],
            attachments,
            content: (item.side === 'local' && !item.pair ? '「' + item.author + ' · 本机」' : '') + item.content,
          });
          sql
            .prepare('UPDATE bot_messages SET created_at=? WHERE id=?')
            .run(new Date(item.at).toISOString(), message.id);
          const topic = store.getMetadata('native-topic-active:' + room.id);
          if (topic)
            sql
              .prepare('INSERT OR IGNORE INTO bot_topic_transcript_sources(topic_id,message_id) VALUES(?,?)')
              .run(topic, message.id);
          store.setMetadata(cursor, String(item.seq));
        });
      notify(room.id);
    }
  }
}
