import { randomUUID } from 'node:crypto';
import type { BotContactGroup, BotRequest } from '../../shared/companion-bot';
import { contactGroupName } from '../../shared/companion-relationships';
import type { BotStore, BotTaskSql } from './store';

export const contactGroupSchema = `
  CREATE TABLE IF NOT EXISTS bot_contact_groups(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, canonical TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS bot_contact_members(
    companion_id TEXT PRIMARY KEY REFERENCES bot_companions(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES bot_contact_groups(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS bot_contact_auto_members(
    companion_id TEXT PRIMARY KEY REFERENCES bot_contact_members(companion_id) ON DELETE CASCADE);
  CREATE INDEX IF NOT EXISTS bot_contact_by_group ON bot_contact_members(group_id);
`;

export function seedContactGroups(sql: BotTaskSql) {
  const insert = sql.prepare('INSERT OR IGNORE INTO bot_contact_groups VALUES(?,?,?)');
  for (const name of ['特别关心', '家人', '好友']) insert.run(randomUUID(), name, name);
}

// Remember the group identity if the user renames it. Only migrate unassigned
// contacts once so later manual moves and custom groups are respected.
export function assignFriends(sql: BotTaskSql, companionId?: string) {
  const prior = sql.prepare("SELECT value FROM bot_metadata WHERE key='contacts-default-group'").get() as
    { value: string } | undefined;
  if (!companionId && prior) return;
  const group = ((prior && sql.prepare('SELECT id FROM bot_contact_groups WHERE id=?').get(prior.value)) ||
    sql.prepare("SELECT id FROM bot_contact_groups WHERE canonical='好友'").get()) as { id: string } | undefined;
  const id = group?.id ?? randomUUID();
  if (!group) sql.prepare("INSERT INTO bot_contact_groups VALUES(?,'好友','好友')").run(id);
  if (prior?.value !== id)
    sql.prepare("INSERT OR REPLACE INTO bot_metadata VALUES('contacts-default-group',?)").run(id);
  // The default folder is organizational. It is not evidence of how the user
  // feels about a companion and must not alter a previously saved persona.
  const unassigned = companionId
    ? [{ id: companionId }]
    : (sql
        .prepare(
          "SELECT id FROM bot_companions WHERE id NOT LIKE 'linked-%' AND id NOT IN (SELECT companion_id FROM bot_contact_members)",
        )
        .all() as { id: string }[]);
  const insert = sql.prepare('INSERT OR IGNORE INTO bot_contact_members VALUES(?,?)');
  const mark = sql.prepare('INSERT OR IGNORE INTO bot_contact_auto_members VALUES(?)');
  for (const person of unassigned) if (insert.run(person.id, id).changes) mark.run(person.id);
}

type Edit = Extract<BotRequest, { type: `contacts.${string}` }>;
export function contactGroupFor(sql: BotTaskSql, owner: string, explicitOnly = false) {
  return sql
    .prepare(
      `SELECT g.id,g.name FROM bot_contact_members m JOIN bot_contact_groups g
    ON g.id=m.group_id WHERE m.companion_id=?
    AND (?=0 OR NOT EXISTS (SELECT 1 FROM bot_contact_auto_members WHERE companion_id=m.companion_id))`,
    )
    .get(owner, Number(explicitOnly)) as { id: string; name: string } | undefined;
}

export class ContactGroups {
  constructor(private store: BotStore) {}

  list(): BotContactGroup[] {
    return this.store.taskTransaction((sql) => {
      const groups = new Map<string, BotContactGroup>();
      const rows = sql
        .prepare(
          `SELECT g.id,g.name,m.companion_id AS owner
        FROM bot_contact_groups g LEFT JOIN bot_contact_members m ON g.id=m.group_id
        ORDER BY g.rowid,m.companion_id`,
        )
        .all() as { id: string; name: string; owner: string | null }[];
      for (const { id, name, owner } of rows) {
        if (!groups.has(id)) groups.set(id, { id, name, companionIds: [] });
        if (owner) groups.get(id)!.companionIds.push(owner);
      }
      return Array.from(groups.values());
    });
  }

  change(edit: Edit) {
    const affected = this.store.taskTransaction((sql) => {
      const group = 'id' in edit ? edit.id : edit.type === 'contacts.move' ? edit.groupId : null;
      if (group !== null && !sql.prepare('SELECT 1 FROM bot_contact_groups WHERE id=?').get(group))
        throw Error('分组已不存在，请刷新通讯录。');
      if ('companionId' in edit && edit.companionId && !this.store.getCompanion(edit.companionId))
        throw Error('伙伴已不在通讯录中。');
      const move = (id: string, groupId: string | null) => {
        if (this.store.getCompanion(id)?.linked) throw Error('跨设备联系人按设备分组。');
        sql.prepare('DELETE FROM bot_contact_auto_members WHERE companion_id=?').run(id);
        if (groupId === null) sql.prepare('DELETE FROM bot_contact_members WHERE companion_id=?').run(id);
        else
          sql
            .prepare(
              `INSERT INTO bot_contact_members VALUES(?,?)
          ON CONFLICT(companion_id) DO UPDATE SET group_id=excluded.group_id`,
            )
            .run(id, groupId);
        return [id];
      };
      if (edit.type === 'contacts.move') return move(edit.companionId, edit.groupId);
      if (edit.type !== 'contacts.delete') {
        const name = contactGroupName.parse(edit.name);
        const canonical = name.normalize('NFKC').toLowerCase();
        if (
          sql.prepare('SELECT 1 FROM bot_contact_groups WHERE canonical=? AND id!=?').get(canonical, group ?? '')
        )
          throw Error('已有同名分组，请换一个名称。');
        if (edit.type === 'contacts.create') {
          const id = randomUUID();
          sql.prepare('INSERT INTO bot_contact_groups VALUES(?,?,?)').run(id, name, canonical);
          return edit.companionId ? move(edit.companionId, id) : [];
        }
        sql
          .prepare(
            'DELETE FROM bot_contact_auto_members WHERE companion_id IN (SELECT companion_id FROM bot_contact_members WHERE group_id=?)',
          )
          .run(edit.id);
        sql.prepare('UPDATE bot_contact_groups SET name=?,canonical=? WHERE id=?').run(name, canonical, edit.id);
      }
      const members = sql
        .prepare('SELECT companion_id FROM bot_contact_members WHERE group_id=?')
        .all(edit.id) as {
        companion_id: string;
      }[];
      if (edit.type === 'contacts.delete') sql.prepare('DELETE FROM bot_contact_groups WHERE id=?').run(edit.id);
      return members.map((m) => m.companion_id);
    });
    if (affected.length) this.store.growth.notify(affected.length === 1 ? affected[0]! : '*');
  }
}
