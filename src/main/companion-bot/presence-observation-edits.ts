import { removeManagedFile } from './development-cleanup';
import type { BotPresenceObservationEditInput } from '../../shared/companion-bot';
import type { PresenceLearningScope } from './presence-learning-store';
import type { BotStore, BotTaskSql } from './store';

const edits = 'bot_presence_observation_edits';
const unlinks = 'bot_presence_observation_unlinks';
const missing = () => Error('这条陪伴记录不在当前私聊的可用资料中。');
type Source = { recordingId: string | null; state: string };

/** Both lookups use the source's actual batch. One recording can have a separate range on each date. */
export function observationEditJoins(batch: string, kind: string, id: string, recording: string) {
  return `LEFT JOIN ${edits} edit ON edit.batch_id=${batch} AND edit.kind=${kind} AND edit.source_id=${id}
    LEFT JOIN ${edits} parent_edit ON parent_edit.batch_id=${batch} AND parent_edit.kind='clip' AND parent_edit.source_id=${recording}`;
}
export const observationIncluded = 'COALESCE(edit.excluded,0)=0 AND COALESCE(parent_edit.excluded,0)=0';
export const presenceEditGc = unlinks;

export function installObservationEdits(sql: BotTaskSql) {
  sql
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${edits}(batch_id TEXT NOT NULL REFERENCES bot_presence_batches(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,source_id TEXT NOT NULL,revision INTEGER NOT NULL,excluded INTEGER NOT NULL DEFAULT 0,annotation TEXT,correction TEXT,
    PRIMARY KEY(batch_id,kind,source_id))`
    )
    .run();
  // No foreign key to the removed observation: its unlink intent must survive a process exit or expiry of that day.
  sql
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${unlinks}(id TEXT NOT NULL,companion_id TEXT NOT NULL,kind TEXT NOT NULL,origin_id TEXT,
    next_due INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(companion_id,id,kind))`
    )
    .run();
  if (!sql.prepare(`SELECT 1 FROM pragma_table_info('${unlinks}') WHERE name='origin_id'`).get()) {
    sql.prepare(`ALTER TABLE ${unlinks} ADD COLUMN origin_id TEXT`).run();
    sql.prepare(`ALTER TABLE ${unlinks} ADD COLUMN next_due INTEGER NOT NULL DEFAULT 0`).run();
  }
  sql.prepare(`CREATE INDEX IF NOT EXISTS bot_presence_unlink_due ON ${unlinks}(next_due)`).run();
  for (const [table, kind, id] of [
    ['bot_presence_evidence', "CASE WHEN OLD.slot<0 THEN 'motion' ELSE 'screen' END", 'id'],
    ['bot_presence_clip_ranges', "'clip'", 'clip_id'],
    ['bot_presence_messages', "'message'", 'message_id'],
    ['bot_presence_transcripts', "'audio'", 'id'],
  ])
    sql
      .prepare(
        `CREATE TRIGGER IF NOT EXISTS ${table}_retire_edits AFTER DELETE ON ${table}
      BEGIN DELETE FROM ${edits} WHERE batch_id=OLD.batch_id AND kind=${kind} AND source_id=OLD.${id}; END`
      )
      .run();
}

export class PresenceObservationEdits {
  constructor(
    private readonly store: BotStore,
    private readonly directory: string,
    private readonly file: (owner: string, id: string, kind: 'screen' | 'video') => string
  ) {}

  private source(
    sql: BotTaskSql,
    scope: PresenceLearningScope,
    input: BotPresenceObservationEditInput
  ): Source | undefined {
    const { id, batchId, kind } = input;
    if (kind === 'message')
      return sql
        .prepare(
          `SELECT NULL AS recordingId,'ready' AS state FROM bot_presence_messages p
      JOIN bot_messages m ON m.id=p.message_id WHERE p.batch_id=? AND p.message_id=? AND m.conversation_id=?
        AND m.sender_id IN ('user',?) AND m.kind='message' AND m.status='sent' AND octet_length(m.content)>0
        AND NOT EXISTS(SELECT 1 FROM bot_reply_parts t WHERE t.publication_id=m.id)`
        )
        .get(batchId, id, scope.conversationId, scope.companionId) as Source | undefined;
    if (kind === 'screen' || kind === 'motion')
      return sql
        .prepare(
          `SELECT clip_id AS recordingId,state FROM bot_presence_evidence
      WHERE batch_id=? AND id=? AND kind='screen' AND (slot<0)=?`
        )
        .get(batchId, id, Number(kind === 'motion')) as Source | undefined;
    const transcript = kind === 'audio';
    return sql
      .prepare(
        `SELECT c.id AS recordingId,c.state FROM bot_presence_clip_ranges r JOIN bot_presence_clips c ON c.id=r.clip_id
      ${transcript ? 'JOIN bot_presence_transcripts t ON t.clip_id=c.id AND t.batch_id=r.batch_id' : ''}
      WHERE r.batch_id=? AND ${transcript ? 't.id=? AND r.expired=0' : 'c.id=?'} AND c.companion_id=? AND c.room_id=? AND c.domain_id=?`
      )
      .get(batchId, id, scope.companionId, scope.conversationId, scope.securityDomainId) as Source | undefined;
  }

  async edit(scope: PresenceLearningScope, day: string, input: BotPresenceObservationEditInput) {
    this.store.taskTransaction((sql) => {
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
        throw missing();
      const batch = sql
        .prepare(
          `SELECT b.state,b.attempted_at,b.draft IS NOT NULL AS staged FROM bot_presence_batches b JOIN bot_presence_days d ON d.id=b.day_id
        WHERE b.id=? AND b.kind='batch' AND d.day=? AND d.companion_id=? AND d.conversation_id=? AND d.domain_id=?`
        )
        .get(input.batchId, day, scope.companionId, scope.conversationId, scope.securityDomainId) as
        { state: string; attempted_at: number | null; staged: number } | undefined;
      if (!batch) throw missing();
      const source = this.source(sql, scope, input);
      if (
        !source ||
        this.store.withdrawnIn(scope.companionId, scope.securityDomainId, [
          input.batchId,
          input.id,
          ...(source.recordingId ? [source.recordingId] : []),
        ]).size
      )
        throw missing();
      if (batch.staged || batch.state === 'learned')
        throw Error('这批材料已经写成手记。请在日记管理中编辑或删除已写好的内容。');
      if (batch.attempted_at !== null || !['open', 'pending'].includes(batch.state))
        throw Error('这批材料已经进入正式整理或结束，原始输入已锁定。');
      const old = sql
        .prepare(`SELECT revision FROM ${edits} WHERE batch_id=? AND kind=? AND source_id=?`)
        .get(input.batchId, input.kind, input.id) as { revision: number } | undefined;
      if (!Number.isSafeInteger(input.revision) || input.revision !== (old?.revision ?? 0))
        throw Error('这条材料已被修改，请刷新后再编辑。');
      if (input.action === 'delete') {
        if (['writing', 'running'].includes(source.state)) throw Error('这段材料正在写入或转写，请在处理完成后删除。');
        this.remove(sql, scope, input);
        return;
      }
      let field: string, value: string | number | null;
      if (input.action === 'include') {
        if (
          input.included &&
          source.recordingId &&
          input.kind !== 'clip' &&
          sql
            .prepare(
              `SELECT 1 FROM ${edits}
          WHERE batch_id=? AND kind='clip' AND source_id=? AND excluded=1`
            )
            .get(input.batchId, source.recordingId)
        )
          throw Error('所属录像已排除，请先将录像恢复纳入整理。');
        field = 'excluded';
        value = Number(!input.included);
      } else {
        if (input.action === 'correct' && input.kind !== 'audio') throw Error('只有音轨转写原句可以校正。');
        field = input.action === 'correct' ? 'correction' : 'annotation';
        value = input.text.trim() || null;
      }
      sql
        .prepare(
          `INSERT INTO ${edits}(batch_id,kind,source_id,revision,${field}) VALUES(?,?,?,1,?)
        ON CONFLICT(batch_id,kind,source_id) DO UPDATE SET revision=revision+1,${field}=excluded.${field}`
        )
        .run(input.batchId, input.kind, input.id, value);
    });
    if (input.action === 'delete' && input.kind !== 'message' && input.kind !== 'audio')
      await this.clean({ companionId: scope.companionId, sourceId: input.id });
  }

  private remove(sql: BotTaskSql, scope: PresenceLearningScope, input: BotPresenceObservationEditInput) {
    const { id, batchId, kind } = input;
    const unlink = sql.prepare(`INSERT OR IGNORE INTO ${unlinks}(id,companion_id,kind,origin_id) VALUES(?,?,?,?)`);
    if (kind === 'message') {
      sql.prepare('DELETE FROM bot_presence_messages WHERE batch_id=? AND message_id=?').run(batchId, id);
    } else if (kind === 'audio') {
      sql.prepare('DELETE FROM bot_presence_transcripts WHERE batch_id=? AND id=?').run(batchId, id);
    } else if (kind === 'clip') {
      if (sql.prepare('SELECT 1 FROM bot_presence_clip_ranges WHERE clip_id=? AND batch_id<>?').get(id, batchId))
        throw Error('这段录像跨越两个观察时段，无法从单一时段删除整段。可以排除本时段录像，或删除本时段的单条转写。');
      sql
        .prepare(
          `INSERT OR IGNORE INTO ${unlinks}(id,companion_id,kind,origin_id) SELECT id,?,'screen',clip_id FROM bot_presence_evidence WHERE batch_id=? AND clip_id=?`
        )
        .run(scope.companionId, batchId, id);
      sql.prepare('DELETE FROM bot_presence_evidence WHERE batch_id=? AND clip_id=?').run(batchId, id);
      unlink.run(id, scope.companionId, 'video', id);
      sql.prepare('DELETE FROM bot_presence_clips WHERE id=?').run(id);
    } else {
      unlink.run(id, scope.companionId, 'screen', id);
      sql.prepare('DELETE FROM bot_presence_evidence WHERE batch_id=? AND id=?').run(batchId, id);
    }
    sql
      .prepare(
        `UPDATE bot_presence_batches SET state='discarded',finished_at=? WHERE id=? AND
      NOT EXISTS(SELECT 1 FROM bot_presence_evidence WHERE batch_id=?) AND NOT EXISTS(SELECT 1 FROM bot_presence_messages WHERE batch_id=?)
      AND NOT EXISTS(SELECT 1 FROM bot_presence_clip_ranges WHERE batch_id=?)`
      )
      .run(Date.now(), batchId, batchId, batchId, batchId);
  }

  async clean(target?: { companionId: string; sourceId: string }) {
    const pending = this.store.taskTransaction((sql) =>
      sql.prepare(`SELECT rowid AS sequence,id,companion_id,kind FROM ${unlinks}
        WHERE ${target ? 'companion_id=? AND origin_id=?' : 'next_due<=?'} ORDER BY next_due,rowid LIMIT 64`)
        .all(...(target ? [target.companionId,target.sourceId] : [Date.now()]))
    ) as { sequence: number; id: string; companion_id: string; kind: 'screen' | 'video' }[];
    for (const item of pending) {
      const file = this.file(item.companion_id, item.id, item.kind);
      try {
        const kind = item.kind === 'screen' ? 'still' : 'file';
        await removeManagedFile(this.directory, file + '.part', kind);
        await removeManagedFile(this.directory, file, kind);
        this.store.taskTransaction((sql) =>
          sql
            .prepare(`DELETE FROM ${unlinks} WHERE rowid=? AND companion_id=? AND id=? AND kind=?`)
            .run(item.sequence, item.companion_id, item.id, item.kind)
        );
      } catch (error) {
        if (!['EACCES', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        this.store.taskTransaction(sql=>sql.prepare(`UPDATE ${unlinks} SET next_due=? WHERE rowid=? AND companion_id=? AND id=? AND kind=?`)
          .run(Date.now()+60_000,item.sequence,item.companion_id,item.id,item.kind));
      }
    }
  }
}
