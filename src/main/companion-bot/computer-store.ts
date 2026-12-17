import { randomUUID } from 'node:crypto';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { BotTaskSql } from './store';
import { DEVICE_CHAT, type ComputerAgent, type ComputerFile, type ComputerMessage } from '../../shared/computer-link';
import type { Endpoint } from './computer-transport';
import type { Payload } from './computer-wire';

export interface Pair {
  id: string;
  name: string;
  hash: string;
  paused: boolean;
  agents: ComputerAgent[];
  dial?: { address: Endpoint; encrypted: string };
  phone?: boolean;
  encrypted?: string;
}
export interface Room {
  peer: string;
  agent: string;
  inbound: boolean;
  pair?: { local: string; remote: string };
}
interface Connection extends BotTaskSql {
  pragma(sql: string): unknown;
  exec(sql: string): void;
  close(): void;
  transaction(fn: () => void): () => void;
}
export class ComputerStore {
  private db: Connection;
  readonly peers = new Map<string, Pair>();

  constructor(root: string) {
    const Database = BetterSqlite3 as new (file: string) => Connection;
    this.db = new Database(path.join(root, 'computer-links.sqlite'));
    this.db.pragma('foreign_keys = ON');
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY,data TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT REFERENCES peers(id) ON DELETE CASCADE,' +
        'agent TEXT, name TEXT, inbound INTEGER, at INTEGER, body TEXT);' +
        'CREATE INDEX IF NOT EXISTS computer_thread ON messages(peer,agent,inbound,seq);' +
        'CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, peer TEXT REFERENCES peers(id) ON DELETE CASCADE, name TEXT, data BLOB);' +
        'CREATE INDEX IF NOT EXISTS computer_files ON files(peer);' +
        'CREATE TABLE IF NOT EXISTS avatars(peer TEXT REFERENCES peers(id) ON DELETE CASCADE, hash TEXT, data TEXT, PRIMARY KEY(peer,hash));' +
        'CREATE TABLE IF NOT EXISTS received(peer TEXT REFERENCES peers(id) ON DELETE CASCADE, id TEXT, PRIMARY KEY(peer,id));',
    );
    for (const { data } of this.db.prepare('SELECT data FROM peers').all() as { data: string }[]) {
      const peer: Pair & { shared?: string[]; toolGrant?: string } = JSON.parse(data);
      if ('shared' in peer || 'toolGrant' in peer) {
        delete peer.toolGrant;
        delete peer.shared;
        this.save(peer);
      }
      this.peers.set(peer.id, peer);
    }
  }

  avatar(peer: string, hash: string) {
    return (
      this.db.prepare('SELECT data FROM avatars WHERE peer=? AND hash=?').get(peer, hash) as
        { data: string } | undefined
    )?.data;
  }
  cacheAvatar(peer: string, hash: string, data: string) {
    this.db.prepare('INSERT OR IGNORE INTO avatars VALUES(?,?,?)').run(peer, hash, data);
  }
  save(peer: Pair) {
    this.db
      .prepare('DELETE FROM avatars WHERE peer=? AND hash NOT IN (SELECT value FROM json_each(?))')
      .run(peer.id, JSON.stringify(peer.agents.flatMap((a) => (a.avatarHash ? [a.avatarHash] : []))));
    this.db
      .prepare('INSERT INTO peers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(peer.id, JSON.stringify(peer));
    this.peers.set(peer.id, peer);
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM peers WHERE id=?').run(id);
    this.peers.delete(id);
  }
  claim(peer: string, id: string) {
    return !!this.db.prepare('INSERT OR IGNORE INTO received VALUES(?,?)').run(peer, id).changes;
  }
  receiveNote(peer: string, name: string, id: string, content: string, files: Payload[]) {
    // Deduplication and delivery must commit together before acknowledging.
    this.db.transaction(() => {
      if (this.claim(peer, id)) this.append({peer,agent:DEVICE_CHAT,inbound:false},name,'remote',name,content,files);
    })();
  }
  append(
    room: Room,
    name: string,
    side: ComputerMessage['side'],
    author: string,
    content: string,
    payload: Payload[] = [],
    mirrored = false,
  ) {
    this.db.transaction(() => {
      const files: ComputerFile[] = [];
      if (payload.length) {
        const used = this.db
          .prepare('SELECT COALESCE(SUM(length(data)),0) AS bytes FROM files WHERE peer=?')
          .get(room.peer) as { bytes: number };
        if (used.bytes + payload.reduce((n, f) => n + f.bytes.length, 0) > 512 * 1024 * 1024)
          throw Error('该电脑的附件已达到 512 MB 上限。');
        for (const file of payload) {
          const id = randomUUID();
          this.db.prepare('INSERT INTO files VALUES(?,?,?,?)').run(id, room.peer, file.name, file.bytes);
          files.push({ id, name: file.name, size: file.bytes.length });
        }
      }
      this.db
        .prepare('INSERT INTO messages(peer,agent,name,inbound,at,body) VALUES(?,?,?,?,?,?)')
        .run(
          room.peer,
          room.agent,
          name,
          Number(room.inbound),
          Date.now(),
          JSON.stringify({
            side,
            author,
            content,
            files,
            ...(mirrored && { mirrored }),
            ...(room.pair && { pair: room.pair }),
          }),
        );
    })();
  }
  file(id: string, peer?: string): Payload | undefined {
    return this.db
      .prepare('SELECT name,data AS bytes FROM files WHERE id=? AND (? IS NULL OR peer=?)')
      .get(id, peer ?? null, peer ?? null) as Payload | undefined;
  }
  history(room: Room, before = Number.MAX_SAFE_INTEGER, limit = 40) {
    const rows = this.db
      .prepare(
        'SELECT seq,at,body FROM messages WHERE peer=? AND agent=? AND inbound=? AND seq<? ORDER BY seq DESC LIMIT ?',
      )
      .all(room.peer, room.agent, Number(room.inbound), before, limit + 1) as {
      seq: number;
      at: number;
      body: string;
    }[];
    const messages: ComputerMessage[] = rows
      .slice(0, limit)
      .reverse()
      .map(({ seq, at, body }) => ({ seq, at, ...JSON.parse(body) }));
    return { messages, more: rows.length > limit };
  }
  inbox(after: number) {
    const rows = this.db
      .prepare(
        "SELECT seq,peer,agent,at,body FROM messages WHERE seq>? AND (inbound=0 OR json_type(body,'$.pair')='object') ORDER BY seq LIMIT 40",
      )
      .all(after) as { seq: number; peer: string; agent: string; at: number; body: string }[];
    return rows.map(({ body, ...row }) => ({
      ...row,
      ...(JSON.parse(body) as Omit<ComputerMessage, 'seq' | 'at'> & { mirrored?: boolean; pair?: Room['pair'] }),
    }));
  }
  close() {
    this.db.close();
  }
}
