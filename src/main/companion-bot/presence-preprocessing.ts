import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { link, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { BotPresencePreprocessingGroup } from '../../shared/companion-bot';
import type { PresenceLearningClaim, PresenceLearningScope } from './presence-learning-store';
import { memoryBlockedCte, type BotStore, type BotTaskSql } from './store';
import { observationEditJoins, observationIncluded } from './presence-observation-edits';

const groupCapacity = 24,
  windowMs = 5 * 60_000,
  idleMs = 2 * 60_000,
  pageSize = 24;
const prefix = 'bot_presence_preprocess_';
const groups = prefix + 'groups',
  sources = prefix + 'sources',
  queue = prefix + 'queue';
const migrations = prefix + 'migrations',
  hashes = prefix + 'hashes';

/** The byte digest is of the final stored JPEG. Hard links keep every observation independently
 * addressable and deletable, even when another observation holding the same bytes is withdrawn. */
export async function writePresenceStill(store: BotStore, id: string, file: string, bytes: Uint8Array) {
  const installed = store.taskTransaction(
    (sql) => !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(hashes)
  );
  const partial = file + '.part';
  if (installed) {
    const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', new Uint8Array(bytes))).toString('hex');
    const peer = store.taskTransaction((sql) => {
      const row = sql
        .prepare(`SELECT batch_id FROM bot_presence_evidence WHERE id=? AND state='writing' AND slot>=0`)
        .get(id) as { batch_id: string } | undefined;
      if (!row) return;
      sql.prepare(`INSERT OR REPLACE INTO ${hashes}(id,batch_id,digest) VALUES(?,?,?)`).run(id, row.batch_id, digest);
      return sql
        .prepare(
          `SELECT h.id FROM ${hashes} h JOIN bot_presence_evidence e ON e.id=h.id
        WHERE h.batch_id=? AND h.digest=? AND e.state='ready' AND e.slot>=0 AND e.kind='screen'
        AND e.bytes=? AND h.id<>? LIMIT 1`
        )
        .get(row.batch_id, digest, bytes.length, id) as { id: string } | undefined;
    });
    if (peer && /^[a-f0-9-]{36}$/u.test(peer.id)) {
      try {
        await link(path.join(path.dirname(file), peer.id + '.jpg'), partial);
        return;
      } catch (error) {
        // Permission, link-count or filesystem capabilities may differ between profiles.
        if (
          !['ENOENT', 'EPERM', 'EACCES', 'EMLINK', 'EXDEV', 'ENOTSUP', 'EINVAL', 'ENOSYS', 'UNKNOWN'].includes(
            (error as NodeJS.ErrnoException).code ?? ''
          )
        )
          throw error;
      }
    }
  }
  await writeFile(partial, bytes, { flag: 'wx' });
}

type SourceKind = 'visual' | 'clip' | 'message' | 'audio';
type SourceSpec = { kind: SourceKind; table: string; id: string; start: string; end: string; recording?: string };
const originTables: SourceSpec[] = [
  { kind: 'visual', table: 'bot_presence_evidence', id: 'id', start: 'started', end: 'ended', recording: 'clip_id' },
  {
    kind: 'clip',
    table: 'bot_presence_clip_ranges',
    id: 'clip_id',
    start: 'started',
    end: 'ended',
    recording: 'clip_id',
  },
  { kind: 'message', table: 'bot_presence_messages', id: 'message_id', start: 'observed_at', end: 'observed_at' },
  { kind: 'audio', table: 'bot_presence_transcripts', id: 'id', start: 'started', end: 'ended', recording: 'clip_id' },
];

function columns(s: SourceSpec, row: string) {
  return [
    row + '.batch_id',
    "'" + s.kind + "'",
    row + '.' + s.id,
    row + '.' + s.start,
    row + '.' + s.end,
    s.recording ? row + '.' + s.recording : 'NULL',
  ].join(',');
}
const sourceColumns = '(batch_id,kind,source_id,started,ended,recording_id)';
function ready(s: SourceSpec, alias: string) {
  return s.kind === 'visual' ? `${alias}.state IN ('ready','expired')` : '1';
}

type Member = { source_id: string; kind: SourceKind; started: number; ended: number; recording_id: string | null };
type Visible = Member & {
  group_id: string;
  batch_id: string;
  digest: string | null;
  observations: number;
  visual_state: string | null;
  excerpt?: string | null;
  audio_record_id: string | null;
};
type DirectoryEntry = {
  summary: BotPresencePreprocessingGroup;
  messageIds: string[];
  utteranceIds: string[];
  recordingIds: string[];
};
type Watermark = { head: number; cursor: number };

function spacedIds(rows: Visible[]) {
  if (rows.length <= 3) return rows.map((row) => row.source_id);
  const first = rows[0]!,
    last = rows.at(-1)!,
    middleTime = (first.started + last.started) / 2;
  const middle = rows
    .slice(1, -1)
    .reduce((best, row) => (Math.abs(row.started - middleTime) < Math.abs(best.started - middleTime) ? row : best));
  return [first.source_id, middle.source_id, last.source_id];
}

function sourceExcerpts(rows: Visible[]) {
  const seen = new Set<string>();
  const candidates = rows.flatMap((row) => {
    if ((row.kind !== 'message' && row.kind !== 'audio') || !row.excerpt) return [];
    const text = Array.from(row.excerpt.trim().replace(/\s+/gu, ' ')).slice(0, 100).join('');
    const key = text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\p{P}\p{S}\s]/gu, '');
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const informative = new Set(key).size > 2 && !/^[嗯啊哦额嘿哈好对的呃]+$/u.test(key);
    return [{ id: row.source_id, at: row.started, kind: row.kind, text, informative }];
  });
  const useful = candidates.filter((candidate) => candidate.informative);
  const selected = useful.length ? useful : candidates;
  const pair = selected.length > 1 ? [selected[0]!, selected.at(-1)!] : selected;
  return pair.map(({ id, at, kind, text }) => ({ id, at, kind, text }));
}

/** The cursor covers pre-upgrade rows. Subsequent admissions (including late ASR) enter the same
 * manifest in the transaction that publishes the source. No message or transcript text is copied. */
export class PresencePreprocessing {
  constructor(private readonly store: BotStore) {
    store.taskTransaction((sql) => {
      for (const ddl of [
        `CREATE TABLE IF NOT EXISTS ${groups}(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,
          window INTEGER NOT NULL,part INTEGER NOT NULL,last_seen INTEGER NOT NULL,sealed INTEGER NOT NULL DEFAULT 0,UNIQUE(batch_id,window,part))`,
        `CREATE INDEX IF NOT EXISTS ${prefix}seal ON ${groups}(sealed,last_seen)`,
        `CREATE TABLE IF NOT EXISTS ${sources}(batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,kind TEXT NOT NULL,
          source_id TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER NOT NULL,recording_id TEXT,
          group_id TEXT REFERENCES ${groups}(id) ON DELETE CASCADE,PRIMARY KEY(batch_id,kind,source_id))`,
        `CREATE INDEX IF NOT EXISTS ${prefix}pending ON ${sources}(batch_id,started,kind,source_id) WHERE group_id IS NULL`,
        `CREATE INDEX IF NOT EXISTS ${prefix}members ON ${sources}(group_id,started)`,
        `CREATE TABLE IF NOT EXISTS ${queue}(ticket INTEGER PRIMARY KEY AUTOINCREMENT,batch_id TEXT UNIQUE NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE)`,
        `CREATE TABLE IF NOT EXISTS ${migrations}(kind TEXT PRIMARY KEY,cursor INTEGER NOT NULL,head INTEGER NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS ${hashes}(id TEXT PRIMARY KEY REFERENCES bot_presence_evidence(id) ON DELETE CASCADE,
          batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,digest TEXT NOT NULL)`,
        `CREATE INDEX IF NOT EXISTS ${prefix}duplicates ON ${hashes}(batch_id,digest)`,
        `CREATE TRIGGER IF NOT EXISTS ${prefix}enqueue AFTER INSERT ON ${sources}
          BEGIN INSERT OR IGNORE INTO ${queue}(batch_id) VALUES(NEW.batch_id); END`,
      ])
        sql.prepare(ddl).run();
      for (const spec of originTables) {
        const insert = `INSERT OR IGNORE INTO ${sources}${sourceColumns} VALUES(${columns(spec, 'NEW')})`;
        // ALTER/UPDATE on capture tables never has to fetch or decode a file.
        sql
          .prepare(
            `CREATE TRIGGER IF NOT EXISTS ${prefix}${spec.kind}_new AFTER INSERT ON ${spec.table}
          WHEN ${ready(spec, 'NEW')} BEGIN ${insert}; END`
          )
          .run();
        sql
          .prepare(
            `CREATE TRIGGER IF NOT EXISTS ${prefix}${spec.kind}_removed AFTER DELETE ON ${spec.table}
          BEGIN DELETE FROM ${sources} WHERE batch_id=OLD.batch_id AND kind='${spec.kind}' AND source_id=OLD.${spec.id}; END`
          )
          .run();
        if (spec.kind === 'visual') {
          sql
            .prepare(
              `CREATE TRIGGER IF NOT EXISTS ${prefix}visual_ready AFTER UPDATE OF state,ended ON ${spec.table}
            WHEN ${ready(spec, 'NEW')} BEGIN ${insert};
              UPDATE ${sources} SET ended=NEW.ended WHERE batch_id=NEW.batch_id AND kind='visual' AND source_id=NEW.id AND ended<>NEW.ended;
              UPDATE ${groups} SET last_seen=MAX(last_seen,NEW.ended) WHERE sealed=0 AND id=(
                SELECT group_id FROM ${sources} WHERE batch_id=NEW.batch_id AND kind='visual' AND source_id=NEW.id);
            END`
            )
            .run();
        }
        sql
          .prepare(
            `INSERT OR IGNORE INTO ${migrations}(kind,cursor,head) SELECT ?,0,COALESCE(MAX(rowid),0) FROM ${spec.table}`
          )
          .run(spec.kind);
      }
    });
  }

  private migrate(sql: BotTaskSql, spec: SourceSpec, cursor: number, head: number, batch?: string) {
    const filter = batch === undefined ? '' : ' AND batch_id=?';
    const args = batch === undefined ? [cursor, head] : [cursor, head, batch];
    const page = sql
      .prepare(
        `SELECT rowid AS seq FROM ${spec.table} WHERE rowid>? AND rowid<=?${filter}
      ORDER BY rowid LIMIT ?`
      )
      .all(...args, pageSize) as { seq: number }[];
    if (page.length) {
      sql
        .prepare(
          `INSERT OR IGNORE INTO ${sources}${sourceColumns} SELECT ${columns(spec, 's')} FROM ${spec.table} s
        WHERE rowid>? AND rowid<=?${filter} AND ${ready(spec, 's')}`
        )
        .run(...(batch === undefined ? [cursor, page.at(-1)!.seq] : [cursor, page.at(-1)!.seq, batch]));
    }
    return page.length < pageSize ? head : page.at(-1)!.seq;
  }

  private portion(sql: BotTaskSql, batch: string) {
    const items = sql
      .prepare(
        `SELECT * FROM ${sources} WHERE batch_id=? AND group_id IS NULL
      ORDER BY started,kind,source_id LIMIT ?`
      )
      .all(batch, pageSize) as Member[];
    let sealed = 0;
    for (const item of items) {
      const window = Math.floor(item.started / windowMs) * windowMs;
      // A late utterance fills the last partial group of its original time window, including after a restart.
      let group = sql
        .prepare(
          `SELECT g.id,g.part,g.sealed,(SELECT COUNT(*) FROM ${sources} s WHERE s.group_id=g.id) AS amount
        FROM ${groups} g WHERE g.batch_id=? AND g.window=? ORDER BY g.part DESC LIMIT 1`
        )
        .get(batch, window) as { id: string; part: number; sealed: number; amount: number } | undefined;
      if (!group || group.amount >= groupCapacity) {
        group = { id: randomUUID(), part: (group?.part ?? -1) + 1, amount: 0, sealed: 0 };
        sql
          .prepare(`INSERT INTO ${groups}(id,batch_id,window,part,last_seen) VALUES(?,?,?,?,?)`)
          .run(group.id, batch, window, group.part, item.ended);
      }
      sql
        .prepare(`UPDATE ${sources} SET group_id=? WHERE batch_id=? AND kind=? AND source_id=? AND group_id IS NULL`)
        .run(group.id, batch, item.kind, item.source_id);
      const full = group.amount + 1 === groupCapacity;
      sql
        .prepare(`UPDATE ${groups} SET last_seen=MAX(last_seen,?),sealed=MAX(sealed,?) WHERE id=?`)
        .run(item.ended, Number(full), group.id);
      if (full && !group.sealed) sealed++;
    }
    // A busy old batch moves behind every other ready batch after each small slice.
    sql.prepare(`DELETE FROM ${queue} WHERE batch_id=?`).run(batch);
    if (
      items.length === pageSize &&
      sql.prepare(`SELECT 1 FROM ${sources} WHERE batch_id=? AND group_id IS NULL LIMIT 1`).get(batch)
    )
      sql.prepare(`INSERT INTO ${queue}(batch_id) VALUES(?)`).run(batch);
    // Audio and private-message-heavy meetings use the same earliest dispatch interval as
    // visually dense meetings. A backlog of silent/pending recording containers alone does not qualify.
    if (items.length && items.some((item) => item.kind !== 'clip')) {
      const scope = sql
        .prepare(
          `SELECT d.companion_id,d.domain_id FROM bot_presence_batches b JOIN bot_presence_days d ON b.day_id=d.id
        WHERE b.id=? AND b.state='open' AND b.attempted_at IS NULL AND b.next_due>b.started+?`
        )
        .get(batch, 45 * 60_000) as { companion_id: string; domain_id: string } | undefined;
      if (scope) {
        const domain = createHash('sha256')
          .update(JSON.stringify([scope.companion_id, scope.domain_id]))
          .digest('hex');
        sql
          .prepare(
            `${memoryBlockedCte} UPDATE bot_presence_batches SET next_due=MIN(next_due,started+?) WHERE id=? AND EXISTS(
          SELECT 1 FROM ${sources} s WHERE s.batch_id=? AND s.group_id IS NOT NULL AND s.kind<>'clip'
            AND NOT EXISTS(SELECT 1 FROM blocked WHERE id IN (s.batch_id,s.source_id,s.recording_id))
          LIMIT 1 OFFSET ?)`
          )
          .run(domain, scope.companion_id, 45 * 60_000, batch, batch, groupCapacity - 1);
      }
    }
    return { processed: items.length, sealed };
  }

  async step(now = Date.now()) {
    await yieldTurn();
    return this.store.taskTransaction((sql) => {
      for (const spec of originTables) {
        const row = sql.prepare(`SELECT cursor,head FROM ${migrations} WHERE kind=? AND cursor<head`).get(spec.kind) as
          Watermark | undefined;
        if (row)
          sql
            .prepare(`UPDATE ${migrations} SET cursor=? WHERE kind=?`)
            .run(this.migrate(sql, spec, row.cursor, row.head), spec.kind);
      }
      const next = sql.prepare(`SELECT batch_id FROM ${queue} ORDER BY ticket LIMIT 1`).get() as
        { batch_id: string } | undefined;
      const result = next ? this.portion(sql, next.batch_id) : { processed: 0, sealed: 0 };
      result.sealed += Number(
        sql
          .prepare(
            `UPDATE ${groups} SET sealed=1 WHERE id IN (SELECT id FROM ${groups} WHERE sealed=0
        AND (last_seen<=? OR window<=?) ORDER BY last_seen LIMIT ?)`
          )
          .run(now - idleMs, now - windowMs, pageSize).changes
      );
      return result;
    });
  }

  private audience(scope: PresenceLearningScope) {
    const room = this.store.getConversation(scope.conversationId);
    if (
      scope.companionId === 'user' ||
      room?.kind !== 'direct' ||
      room.dissolvedAt ||
      room.securityDomainId !== scope.securityDomainId ||
      room.memberIds.length !== 2 ||
      !room.memberIds.includes('user') ||
      !room.memberIds.includes(scope.companionId)
    )
      throw Error('预整理记录只属于这位伙伴的私聊。');
  }

  private validate(sql: BotTaskSql, claim: PresenceLearningClaim) {
    this.audience(claim.scope);
    const row = sql
      .prepare(
        `SELECT 1 FROM bot_presence_batches b JOIN bot_presence_days d ON b.day_id=d.id
      WHERE b.id=? AND b.kind='batch' AND b.state='running' AND b.token=? AND d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day=?`
      )
      .get(
        claim.id,
        claim.token,
        claim.scope.companionId,
        claim.scope.conversationId,
        claim.scope.securityDomainId,
        claim.day
      );
    if (!row) throw Error('这批预整理记录已关闭。');
  }

  async prepare(claim: PresenceLearningClaim, signal: AbortSignal) {
    if (claim.kind !== 'batch') return;
    for (const spec of originTables) {
      let cursor: number | undefined;
      for (;;) {
        signal.throwIfAborted();
        const finished = this.store.taskTransaction((sql) => {
          this.validate(sql, claim);
          const mark = sql.prepare(`SELECT cursor,head FROM ${migrations} WHERE kind=?`).get(spec.kind) as Watermark;
          cursor = Math.max(cursor ?? 0, mark.cursor);
          if (cursor < mark.head) cursor = this.migrate(sql, spec, cursor, mark.head, claim.id);
          return cursor >= mark.head;
        });
        if (finished) break;
        await yieldTurn();
      }
    }
    for (;;) {
      signal.throwIfAborted();
      const done = this.store.taskTransaction((sql) => {
        this.validate(sql, claim);
        const { processed } = this.portion(sql, claim.id);
        if (processed === pageSize) return false;
        sql.prepare(`UPDATE ${groups} SET sealed=1 WHERE batch_id=? AND sealed=0`).run(claim.id);
        return true;
      });
      if (done) return;
      await yieldTurn();
    }
  }

  private directory(
    scope: PresenceLearningScope,
    day: string,
    batchId: string | undefined,
    offset: number,
    limit: number,
    groupId?: string,
    excerpts = false
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 64)
      throw Error('预整理分页无效。');
    this.audience(scope);
    const domain = createHash('sha256')
      .update(JSON.stringify([scope.companionId, scope.securityDomainId]))
      .digest('hex');
    // Recheck original rows and scoped withdrawals at read time. The bounded membership manifest contains no private copy of the source.
    return this.store.taskTransaction(
      (sql) =>
        sql
          .prepare(
            `${memoryBlockedCte},
      live AS NOT MATERIALIZED (
        SELECT s.*,e.state AS visual_state,e.observations,h.digest,CASE WHEN s.kind='clip' AND r.expired=0
          AND c.state NOT IN ('writing','pending','running') AND NOT EXISTS(SELECT 1 FROM bot_presence_transcripts t WHERE t.clip_id=c.id AND t.batch_id=s.batch_id)
          AND NOT EXISTS(SELECT 1 FROM blocked w WHERE w.id='clip-'||c.id||'-'||s.batch_id)
          THEN 'clip-'||c.id||'-'||s.batch_id END AS audio_record_id FROM ${sources} s
        LEFT JOIN bot_presence_evidence e ON s.kind='visual' AND e.id=s.source_id AND e.batch_id=s.batch_id
        LEFT JOIN ${hashes} h ON h.id=e.id
        LEFT JOIN bot_messages m ON s.kind='message' AND m.id=s.source_id
        LEFT JOIN bot_presence_clip_ranges r ON r.batch_id=s.batch_id AND r.clip_id=s.recording_id
        LEFT JOIN bot_presence_clips c ON c.id=r.clip_id AND c.companion_id=? AND c.room_id=? AND c.domain_id=?
        ${observationEditJoins('s.batch_id',"CASE WHEN s.kind='visual' THEN CASE WHEN e.slot<0 THEN 'motion' ELSE 'screen' END ELSE s.kind END",'s.source_id','s.recording_id')}
        WHERE NOT EXISTS(SELECT 1 FROM blocked w WHERE w.id IN (s.batch_id,s.source_id,s.recording_id))
        AND ${observationIncluded}
        AND CASE s.kind WHEN 'visual' THEN e.state IN ('ready','expired')
          WHEN 'message' THEN m.kind='message' AND m.status='sent' AND m.conversation_id=? AND m.sender_id IN ('user',?) AND length(trim(m.content))>0
            AND NOT EXISTS(SELECT 1 FROM bot_reply_parts p WHERE p.publication_id=m.id)
          WHEN 'clip' THEN c.id IS NOT NULL
          WHEN 'audio' THEN r.expired=0 AND c.id IS NOT NULL AND EXISTS(SELECT 1 FROM bot_presence_transcripts t WHERE t.id=s.source_id AND t.batch_id=s.batch_id) END
      ), selected AS MATERIALIZED (
        SELECT g.id,g.window,g.part FROM bot_presence_days d JOIN bot_presence_batches b ON b.day_id=d.id JOIN ${groups} g ON g.batch_id=b.id
        WHERE d.companion_id=? AND d.conversation_id=? AND d.domain_id=? AND d.day=? AND b.state NOT IN ('discarded','superseded')
          AND g.sealed=1 ${batchId ? 'AND b.id=?' : ''} ${groupId ? 'AND g.id=?' : ''}
          AND EXISTS(SELECT 1 FROM live l WHERE l.group_id=g.id)
        ORDER BY g.window,b.started,g.part,g.id LIMIT ? OFFSET ?)
      SELECT l.*${
        excerpts
          ? `,CASE l.kind WHEN 'message' THEN (SELECT substr(content,1,170) FROM bot_messages WHERE id=l.source_id)
            WHEN 'audio' THEN COALESCE((SELECT substr(x.correction,1,170) FROM bot_presence_observation_edits x WHERE x.batch_id=l.batch_id AND x.kind='audio' AND x.source_id=l.source_id),
              (SELECT substr(content,1,170) FROM bot_presence_transcripts WHERE id=l.source_id AND batch_id=l.batch_id)) END AS excerpt`
          : ''
      }
      FROM selected p CROSS JOIN live l ON l.group_id=p.id ORDER BY p.window,(SELECT started FROM bot_presence_batches WHERE id=l.batch_id),p.part,p.id,l.started,l.kind,l.source_id`
          )
          .all(
            domain,
            scope.companionId,
            scope.companionId,
            scope.conversationId,
            scope.securityDomainId,
            scope.conversationId,
            scope.companionId,
            scope.companionId,
            scope.conversationId,
            scope.securityDomainId,
            day,
            ...(batchId ? [batchId] : []),
            ...(groupId ? [groupId] : []),
            limit,
            offset
          ) as Visible[]
    );
  }

  private summarize(rows: Visible[], includeExcerpts = false): DirectoryEntry[] {
    const byGroup = new Map<string, Visible[]>();
    for (const row of rows) {
      const group = byGroup.get(row.group_id);
      if (group) group.push(row);
      else byGroup.set(row.group_id, [row]);
    }
    return [...byGroup.entries()].map(([id, group]) => {
      const images = group.filter((row) => row.kind === 'visual'),
        audio = group.filter((row) => row.kind === 'audio');
      const messages = group.filter((row) => row.kind === 'message'),
        clips = group.filter((row) => row.kind === 'clip');
      const unique = new Set(images.map((row) => row.digest ?? row.source_id)),
        ready = new Set<string>();
      const representatives = images.filter((row) => {
        const key = row.digest ?? row.source_id;
        if (row.visual_state !== 'ready' || ready.has(key)) return false;
        ready.add(key);
        return true;
      });
      const summary: BotPresencePreprocessingGroup = {
        id,
        batchId: group[0]!.batch_id,
        from: group[0]!.started,
        to: Math.max(...group.map((row) => row.ended)),
        screens: images.length,
        clips: clips.length,
        messages: messages.length,
        utterances: audio.length,
        duplicates: images.reduce((sum, row) => sum + row.observations, 0) - unique.size,
        representativeIds: spacedIds(representatives),
        ...(includeExcerpts ? { excerpts: sourceExcerpts(group) } : {}),
      };
      return {
        summary,
        messageIds: spacedIds(messages),
        utteranceIds: spacedIds(audio),
        recordingIds: spacedIds(clips),
      };
    });
  }

  groups(
    scope: PresenceLearningScope,
    day: string,
    batchId?: string,
    offset = 0,
    limit = 12
  ): BotPresencePreprocessingGroup[] {
    return this.summarize(this.directory(scope, day, batchId, offset, limit, undefined, true), true).map(
      (entry) => entry.summary
    );
  }

  index(claim: PresenceLearningClaim, offset = 0, limit = 12) {
    if (claim.kind !== 'batch') return [];
    this.store.taskTransaction((sql) => this.validate(sql, claim));
    return this.summarize(this.directory(claim.scope, claim.day, claim.id, offset, limit))
      .map(({ summary, ...navigation }) => ({ ...summary, ...navigation }));
  }

  members(claim: PresenceLearningClaim, groupId: string) {
    this.store.taskTransaction((sql) => this.validate(sql, claim));
    return this.directory(claim.scope, claim.day, claim.id, 0, 1, groupId).flatMap((row) => {
      if (row.kind === 'clip') return row.audio_record_id ? [row.audio_record_id] : [];
      return row.kind === 'visual' && row.visual_state !== 'ready' ? [] : [row.source_id];
    });
  }
}
