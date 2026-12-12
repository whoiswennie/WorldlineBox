import type { IndexProbe } from './memory-journal';
import type { BotMemoryScope, BotMemoryService } from './memory-service';
import { type BotMaintenanceStore, maintenanceOwner } from './memory-maintenance-store';
import type { BotStore } from './store';

const minute = 60_000;
interface Intent extends IndexProbe {
  scope_json: string;
  owner_key: string;
  attempts: number;
}

/** A crash between the VCP commit and the desktop acknowledgement must not
 * lose a diary. Store identifiers before dispatch, not copies of the diary.
 * Recovery can mark a change but can never issue or replay a write. */
export class MaintenanceIndex {
  private readonly untrack?: () => void;
  private closed = false;
  constructor(
    private readonly store: BotStore,
    private readonly memory: BotMemoryService,
    private readonly journal: BotMaintenanceStore,
    private readonly changed: (room: string) => void
  ) {
    this.store.taskTransaction((sql) => {
      // Only the latest two weeks of confirmed local learning receipts are
      // eligible for the one-time upgrade check. No directory/catalog crawl.
      const key = 'maintenance-index-receipts-v1';
      if (!this.store.getMetadata(key) && typeof memory.indexedReceipts === 'function') {
        const has = (table: string) => sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        const recent = Date.now() - 14 * 86400000;
        for (const query of [
          has('bot_experience_journals') &&
            `SELECT id,companion_id,conversation_id,domain FROM
            (SELECT id,companion_id,conversation_id,domain,status,updated_at FROM bot_experience_journals ORDER BY rowid DESC LIMIT 32)
            WHERE status='indexed' AND updated_at>=?`,
          has('bot_presence_batches') &&
            has('bot_presence_days') &&
            `SELECT b.id,d.companion_id,d.conversation_id,d.domain_id AS domain
            FROM (SELECT id,day_id,state,finished_at FROM bot_presence_batches ORDER BY rowid DESC LIMIT 32) b
            JOIN bot_presence_days d ON d.id=b.day_id WHERE b.state='learned' AND b.finished_at>=?`,
        ]) {
          if (typeof query !== 'string') continue;
          for (const row of sql.prepare(query).all(recent) as Array<{
            id: string;
            companion_id: string;
            conversation_id: string;
            domain: string;
          }>) {
            this.track(
              { companionId: row.companion_id, conversationId: row.conversation_id, securityDomainId: row.domain },
              { id: row.id, operation: 'remember' },
              Date.now()
            );
          }
        }
        store.setMetadata(key, '1');
      }
      sql
        .prepare('UPDATE bot_maintenance_index_intents SET ready_at=? WHERE attempts=0 AND ready_at>?')
        .run(Date.now(), Date.now());
    });
    this.untrack = memory.onIndexIntent?.((scope, change) => this.track(scope, change));
  }
  close() {
    this.closed = true;
    this.untrack?.();
  }
  private track(scope: BotMemoryScope, change: IndexProbe, ready = Date.now() + minute) {
    if (this.closed || !change.id || /^maintenance-[a-f0-9]{64}$/u.test(change.id)) return;
    const room = this.store.getConversation(scope.conversationId);
    if (
      !room ||
      room.dissolvedAt ||
      room.kind === 'world' ||
      room.securityDomainId !== scope.securityDomainId ||
      !room.memberIds.includes(scope.companionId)
    )
      return;
    if (!this.journal.hasSettings(scope)) this.journal.settings(scope);
    const owner = maintenanceOwner(scope);
    this.store.taskTransaction((sql) =>
      sql
        .prepare(
          `INSERT OR IGNORE INTO bot_maintenance_index_intents(owner_key,id,operation,scope_json,ready_at)
      SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM bot_maintenance_changes WHERE owner_key=? AND change_id=?)`
        )
        .run(owner, change.id, change.operation, JSON.stringify(scope), ready, owner, change.id)
    );
  }
  async recover(now: number) {
    if (this.closed || !this.memory.indexedReceipts) return;
    const intents = this.store.taskTransaction((sql) =>
      sql
        .prepare(
          `SELECT * FROM bot_maintenance_index_intents WHERE owner_key=(
      SELECT owner_key FROM bot_maintenance_index_intents WHERE ready_at<=? ORDER BY ready_at,owner_key LIMIT 1)
      AND ready_at<=? ORDER BY ready_at,id LIMIT 32`
        )
        .all(now, now)
    ) as Intent[];
    const first = intents[0];
    if (!first) return;
    const scope = JSON.parse(first.scope_json) as BotMemoryScope;
    const valid = () => {
      const room = this.store.getConversation(scope.conversationId);
      return (
        room &&
        !room.dissolvedAt &&
        room.kind !== 'world' &&
        room.securityDomainId === scope.securityDomainId &&
        room.memberIds.includes(scope.companionId) &&
        maintenanceOwner(scope) === first.owner_key
      );
    };
    const owner = first.owner_key;
    // Rotate unconfirmed work to the back before reading. Repeated failures
    // cannot starve another audience or keep an empty home awake indefinitely.
    const busy = this.memory.isBusy?.(scope);
    this.store.taskTransaction((sql) => {
      const defer = sql.prepare('UPDATE bot_maintenance_index_intents SET ready_at=? WHERE owner_key=? AND id=?');
      const remove = sql.prepare('DELETE FROM bot_maintenance_index_intents WHERE owner_key=? AND id=?');
      const live = valid();
      for (const item of intents) {
        if (!live) remove.run(owner, item.id);
        else defer.run(now + minute * (busy ? 1 : Math.min(240, 2 ** item.attempts)), owner, item.id);
      }
    });
    if (!valid() || busy) return;
    const receipts = await this.memory.indexedReceipts(
      scope,
      intents.map(({ id, operation }) => ({ id, operation }))
    );
    if (this.closed || !valid()) return;
    let changed = false;
    this.store.taskTransaction((sql) => {
      const remove = sql.prepare('DELETE FROM bot_maintenance_index_intents WHERE owner_key=? AND id=?');
      for (const r of receipts) {
        if (r.state === 'pending' || !remove.run(owner, r.id).changes) continue;
        if (
          r.state !== 'indexed' ||
          !r.noteId ||
          this.store.withdrawnIn(scope.companionId, scope.securityDomainId, [r.id, r.noteId]).size
        )
          continue;
        const at = Date.parse(r.at ?? '');
        this.journal.activity(scope, r.id, { preserveIdle: true, indexedAt: Number.isFinite(at) ? Math.min(now, at) : now });
        changed = true;
      }
      // Count only completed probes, never busy workers or time offline.
      // A late confirmed index always wins over retiring the pending probe.
      const count = sql.prepare('UPDATE bot_maintenance_index_intents SET attempts=attempts+1 WHERE owner_key=? AND id=?');
      for (const item of intents) {
        if (item.attempts >= 11) remove.run(owner, item.id);
        else count.run(owner, item.id);
      }
    });
    if (changed) this.changed(scope.conversationId);
  }
}
