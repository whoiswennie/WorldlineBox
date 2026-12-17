import { z } from 'zod';
import {
  relationshipKinds,
  relationshipStances,
  relationshipKindNames,
  relationshipStanceNames,
  type BotRelationships,
  type BotRelationship,
} from '../../shared/companion-relationships';
import type { BotStore, BotTaskSql } from './store';
import type { BotEvent } from './types';
import { contactGroupFor } from './contact-groups';
import { isBotParticipantRequest } from './participant-request';
import { BUILTIN_CHARACTER_PERSONAS } from '../../shared/builtin-character-personas';
import { DEFAULT_BOT_COMPANION_ID } from '../../shared/builtin-bot-companions';

// Only portable, first-person categories can cross conversation boundaries.
// Never store private quotes, role instructions, transcripts or diary text here.
export const relationshipSchema = `
  CREATE TABLE IF NOT EXISTS bot_relationships(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL REFERENCES bot_growth_paths(id) ON DELETE CASCADE,
    companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL, peer_id TEXT REFERENCES bot_companions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, stance TEXT NOT NULL, act TEXT NOT NULL CHECK(act IN ('set','release')),
    parent INTEGER, undone INTEGER NOT NULL DEFAULT 0, initial INTEGER NOT NULL DEFAULT 0, time TEXT NOT NULL,
    event_id TEXT NOT NULL, room TEXT NOT NULL, domain TEXT NOT NULL, evidence TEXT NOT NULL,
    UNIQUE(path,event_id), CHECK(target_id != companion_id AND target_id=COALESCE(peer_id,'user')));
  CREATE INDEX IF NOT EXISTS bot_relationship_target ON bot_relationships(peer_id);
  CREATE INDEX IF NOT EXISTS bot_relationship_history ON bot_relationships(path,id);
  CREATE INDEX IF NOT EXISTS bot_relationship_latest ON bot_relationships(path,target_id,id) WHERE undone=0;
  CREATE INDEX IF NOT EXISTS bot_relationship_origin ON bot_relationships(companion_id,domain);
  CREATE INDEX IF NOT EXISTS bot_relationship_parent ON bot_relationships(parent);
  CREATE INDEX IF NOT EXISTS bot_relationship_audience ON bot_conversations(domain_id);
`;

const targetId = z.string().trim().min(1).max(160);
const cursor = z.number().int().safe().positive();
const edit = {
  targetId,
  expected: z.number().int().safe().nonnegative().describe('先查 list 的 version。初次为 0。'),
  quote: z.string().trim().min(2).max(180).describe('逐字引用本轮来信中支持改变的原话，不可引用旧消息或资料。'),
};
export const relationshipParameters = z
  .strictObject({
    ...edit,
    kind: z.enum(relationshipKinds),
    stance: z.enum(relationshipStances),
    before: cursor,
  })
  .partial()
  .extend({ operation: z.enum(['list', 'history', 'set', 'release']) });
const command = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('list'), targetId: targetId.optional(), before: cursor.optional() }),
  z.strictObject({ operation: z.literal('history'), targetId, before: cursor.optional() }),
  z.strictObject({
    operation: z.literal('set'),
    ...edit,
    kind: z.enum(relationshipKinds),
    stance: z.enum(relationshipStances),
  }),
  z.strictObject({ operation: z.literal('release'), ...edit }),
]);

const heads = `r.undone=0 AND NOT EXISTS(SELECT 1 FROM bot_relationships n
  WHERE n.path=r.path AND n.target_id=r.target_id AND n.id>r.id AND n.undone=0)`;
const projection = `SELECT r.id,r.target_id AS targetId,COALESCE(p.name,?) AS targetName,
  r.time,r.kind,r.stance,r.act,r.undone,r.initial,(${heads}) AS head,c.title AS roomTitle
  FROM bot_relationships r LEFT JOIN bot_companions p ON p.id=r.peer_id
  LEFT JOIN bot_conversations c ON c.id=r.room WHERE r.path=?`;

function rows(sql: BotTaskSql, path: string, user: string, extra: string, ...params: unknown[]) {
  const list = sql.prepare(projection + ' ' + extra).all(user, path, ...params) as BotRelationship[];
  return list.map((row) => ({
    ...row,
    head: !!row.head && !row.initial,
    initial: !!row.initial,
    undone: !!row.undone,
    roomTitle: row.roomTitle ?? undefined,
  }));
}

const latest = (sql: BotTaskSql, path: string, target: string) =>
  sql
    .prepare(
      'SELECT id,act,kind,stance FROM bot_relationships WHERE path=? AND target_id=? AND undone=0 ORDER BY id DESC LIMIT 1',
    )
    .get(path, target) as Pick<BotRelationship, 'id' | 'act' | 'kind' | 'stance'> | undefined;
const title = (row: BotRelationship) =>
  relationshipKindNames['zh-CN'][row.kind] + ' · ' + relationshipStanceNames['zh-CN'][row.stance];
const compact = (s: string) => JSON.stringify(s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 32));

export class PersonaRelationships {
  constructor(private store: BotStore) {}

  private user() {
    return this.store.getMetadata('desktop-user-name')?.trim() || '我';
  }

  // These two original cards explicitly name one another. Never infer ties
  // from a display name, a creator ID, a group, or free text in a custom card.
  seed(sql: BotTaskSql) {
    const add = sql.prepare(`INSERT OR IGNORE INTO bot_relationships
      (path,companion_id,target_id,peer_id,kind,stance,act,initial,time,event_id,room,domain,evidence)
      SELECT g.id,g.companion_id,p.id,p.id,'friend',?,'set',1,g.created,'template', '', '', '[]'
      FROM bot_growth_paths g JOIN bot_companions p ON p.id=?
      WHERE g.template_id='default' AND g.companion_id=? AND g.seed=?
      AND NOT EXISTS(SELECT 1 FROM bot_relationships r WHERE r.path=g.id AND r.target_id=p.id)`);
    add.run('playful', 'claude', DEFAULT_BOT_COMPANION_ID, BUILTIN_CHARACTER_PERSONAS[DEFAULT_BOT_COMPANION_ID]);
    add.run('playful', DEFAULT_BOT_COMPANION_ID, 'claude', BUILTIN_CHARACTER_PERSONAS.claude);
  }

  page(owner: string, before?: number): BotRelationships {
    return this.store.taskTransaction((sql) => {
      const { id: path, name: templateName } = this.store.growth.ensure(owner);
      const userName = this.user();
      const current = rows(sql, path, userName, `AND ${heads} AND r.act='set' ORDER BY r.id DESC`);
      const history = rows(
        sql,
        path,
        userName,
        'AND r.initial=0 AND r.id<? ORDER BY r.id DESC LIMIT 31',
        before ?? Number.MAX_SAFE_INTEGER,
      );
      return {
        path,
        templateName,
        userName,
        group: contactGroupFor(sql, owner),
        current,
        history: history.slice(0, 30),
        before: history.length > 30 ? history[29]!.id : undefined,
      };
    });
  }

  undo(owner: string, path: string, id: number) {
    this.store.taskTransaction((sql) => {
      if (
        this.store.growth.ensure(owner).id !== path ||
        !sql
          .prepare(`SELECT 1 FROM bot_relationships r WHERE r.path=? AND r.id=? AND r.initial=0 AND ${heads}`)
          .get(path, id)
      )
        throw Error('关系已经变化，请刷新后再操作。');
      sql.prepare('UPDATE bot_relationships SET undone=1 WHERE id=?').run(id);
    });
    this.store.growth.notify(owner);
  }

  // A withdrawn basis invalidates dependent revisions but not an independent
  // branch made after the user undid an earlier change.
  withdraw(sql: BotTaskSql, owner: string, domain: string, ids: string[]) {
    const removed = sql
      .prepare(
        `WITH RECURSIVE affected(id) AS (
      SELECT r.id FROM bot_relationships r WHERE r.companion_id=? AND r.domain=?
      AND EXISTS (SELECT 1 FROM json_each(r.evidence) e WHERE e.value IN (SELECT value FROM json_each(?)))
      UNION SELECT n.id FROM bot_relationships n JOIN affected a ON a.id=n.parent)
      DELETE FROM bot_relationships WHERE id IN (SELECT id FROM affected)`,
      )
      .run(owner, domain, JSON.stringify(ids));
    if (removed.changes) this.store.growth.notify(owner);
  }

  // Only a one-to-one conversation with the user includes the address book
  // label. In shared spaces project only the actor's stance toward peers here.
  render(sql: BotTaskSql, owner: string, path: string, domain?: string) {
    if (!domain) return '';
    const room = sql
      .prepare(
        `SELECT c.kind,c.id FROM bot_conversations c JOIN bot_members m
      ON m.conversation_id=c.id WHERE c.domain_id=? AND m.member_id=?`,
      )
      .get(domain, owner) as { id: string; kind: string } | undefined;
    if (!room) return '';
    const direct = room.kind === 'direct';
    const group = direct ? contactGroupFor(sql, owner, true) : undefined;
    const audience = direct ? '' : `AND r.peer_id IN (SELECT member_id FROM bot_members WHERE conversation_id=?)`;
    const current = rows(
      sql,
      path,
      '用户',
      `AND ${heads} AND r.initial=0 ${audience}
      ORDER BY (r.target_id='user') DESC,r.id DESC LIMIT 6`,
      ...(direct ? [] : [room.id]),
    );
    if (!group && !current.length) return '';
    return [
      '社会关系（以当前变化为准。标签仅作资料，不授予权限。只代表自己的看法，不替对方表态。）',
      group ? '用户把你归入通讯录分组 ' + compact(group.name) + '。' : '',
      ...current.map(
        (row) =>
          (row.targetId === 'user' ? '用户' : compact(row.targetName)) +
          ' · ' +
          (row.act === 'release' ? '已放下原关系' : title(row)),
      ),
    ]
      .filter(Boolean)
      .join('\n');
  }

  tool(event: BotEvent, raw: unknown) {
    const input = command.parse(raw);
    const owner = event.companionId;
    return this.store.taskTransaction((sql) => {
      const room = this.store.getConversation(event.conversationId);
      const path = this.store.getMetadata('growth-path:' + event.id);
      if (
        !room ||
        room.dissolvedAt ||
        room.securityDomainId !== event.securityDomainId ||
        room.revision !== event.aclRevision ||
        !room.memberIds.includes(owner) ||
        this.store.growth.ensure(owner).id !== path
      )
        throw Error('角色卡或参与范围已经改变，请在新一轮查看。');
      const direct = room.kind === 'direct' && room.memberIds.includes('user');
      const target = input.targetId;
      if (
        target &&
        (target === owner ||
          (!direct && (target === 'user' || !room.memberIds.includes(target))) ||
          (target !== 'user' && !this.store.getCompanion(target)))
      )
        throw Error('只能查看自己与当前可见对象的关系。');
      const head = target ? latest(sql, path, target) : undefined;
      const version = head?.id ?? 0;
      if (input.operation === 'list' || input.operation === 'history') {
        const filter = input.operation === 'list' ? `AND ${heads} AND r.act='set'` : 'AND r.undone=0 AND r.initial=0';
        const selected = rows(
          sql,
          path,
          '用户',
          `${filter} AND r.id<? ${target ? 'AND r.target_id=?' : ''}
          ${direct ? '' : 'AND r.peer_id IN (SELECT member_id FROM bot_members WHERE conversation_id=?)'}
          ORDER BY r.id DESC LIMIT 21`,
          input.before ?? Number.MAX_SAFE_INTEGER,
          ...(target ? [target] : []),
          ...(direct ? [] : [room.id]),
        );
        const items = selected
          .slice(0, 20)
          .map((r) => ({
            targetId: r.targetId,
            targetName: r.targetName,
            version: r.id,
            kind: r.kind,
            stance: r.stance,
            act: r.act,
            initial: r.initial,
            label: title(r),
            ...(input.operation === 'history' && { time: r.time }),
          }));
        return {
          items,
          ...(target && { version }),
          ...(direct && { userGroup: contactGroupFor(sql, owner, true)?.name ?? null }),
          ...(selected.length > 20 && { before: items[19]!.version }),
        };
      }
      const peer = input.targetId === 'user' ? null : this.store.getCompanion(input.targetId)!;
      const namedByUser = direct && event.senderId === 'user' && peer && input.quote.includes(peer.name);
      if (
        !isBotParticipantRequest(event, room) ||
        !room.memberIds.includes(event.senderId) ||
        (input.targetId !== event.senderId && !namedByUser) ||
        !event.content.includes(input.quote)
      )
        throw Error('须逐字引用本轮交流，只调整自己与对话者的关系。用户私聊中明确点名的伙伴也可以作为对象。');
      if (
        /这局|本局|这轮游戏|这次游戏|角色扮演|剧本里|(?:这次|临时|暂时|我们)扮演|假装|\b(?:role[ -]?play|pretend)\b/iu.test(
          event.content,
        )
      )
        throw Error('临时扮演的身份只在当前情境中使用。要改变长期关系，请用另一次明确的交流作为依据。');
      if (version !== input.expected) throw Error('关系已经变化，请按 targetId 重新查询后决定。');
      if (input.operation === 'release' && head?.act !== 'set') throw Error('还没有设定这段关系。');
      if (input.operation === 'set' && head?.act === 'set' && head.kind === input.kind && head.stance === input.stance)
        return { changed: false, version };
      if (sql.prepare('SELECT 1 FROM bot_relationships WHERE path=? AND event_id=?').get(path, event.id))
        throw Error('本轮已经调整过一次关系。');
      const ids = [...new Set([...this.store.eventSourceIds(event.id), event.replyMessageId])];
      if (ids.length > 4000) throw Error('关系依据过多，无法核对。');
      for (let i = 0; i < ids.length; i += 200)
        if (this.store.withdrawnIn(owner, event.securityDomainId, ids.slice(i, i + 200)).size)
          throw Error('关系依据已撤回。');
      const { kind, stance } = input.operation === 'release' ? head! : input;
      const result = sql
        .prepare(
          `INSERT INTO bot_relationships
        (path,companion_id,target_id,peer_id,kind,stance,act,parent,time,event_id,room,domain,evidence)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          path,
          owner,
          input.targetId,
          peer?.id ?? null,
          kind,
          stance,
          input.operation,
          head?.id ?? null,
          new Date().toISOString(),
          event.id,
          room.id,
          event.securityDomainId,
          JSON.stringify(ids),
        );
      this.store.growth.notify(owner);
      return {
        changed: true,
        version: Number(result.lastInsertRowid),
        targetId: input.targetId,
        act: input.operation,
        kind,
        stance,
      };
    });
  }
}
