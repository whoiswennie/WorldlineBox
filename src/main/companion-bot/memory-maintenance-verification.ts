import { DIARY_SETTLING_DAYS } from '../../shared/companion-bot-maintenance';
import { type BotMemoryMaintenancePlan, maintenanceDigest } from './memory-maintenance';
import type { BotMaintenanceStore } from './memory-maintenance-store';
import type { BotMemoryScope, BotMemoryService } from './memory-service';
import type { BotStore, BotTaskSql } from './store';

const minute = 60_000;
const hour = 60 * minute;
type Source = { id: string; checksum: string };
type Proof = { id: string; revision: string; sources: Source[] };
type Check = { owner_key: string; generation: number; cursor: number; scope_json: string; first_due: number | null };

export function installVerification(sql: BotTaskSql) {
  for (const statement of [
    `CREATE TABLE IF NOT EXISTS bot_maintenance_proofs(job_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
       owner_key TEXT NOT NULL, digest TEXT NOT NULL, source_revision TEXT NOT NULL, versions_json TEXT NOT NULL,
       PRIMARY KEY(job_id,candidate_id))`,
    'CREATE INDEX IF NOT EXISTS bot_maintenance_duplicates ON bot_maintenance_proofs(owner_key,digest)',
    `CREATE TABLE IF NOT EXISTS bot_maintenance_checks(owner_key TEXT PRIMARY KEY,
       ready_at INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT 0,cursor INTEGER NOT NULL DEFAULT 0)`,
    'CREATE INDEX IF NOT EXISTS bot_maintenance_checks_ready ON bot_maintenance_checks(ready_at,owner_key)',
    `CREATE INDEX IF NOT EXISTS bot_maintenance_review_jobs ON bot_maintenance_jobs(owner_key,sequence)
       WHERE status IN('review','blocked','queued','applying')`,
    // Reconstruct legacy wakeups from small indexes only. No diary or plan reads on startup.
    `INSERT OR IGNORE INTO bot_maintenance_checks(owner_key)
       SELECT DISTINCT owner_key FROM bot_maintenance_maturity`,
    `INSERT OR IGNORE INTO bot_maintenance_checks(owner_key)
       SELECT DISTINCT j.owner_key FROM bot_maintenance_candidates c INDEXED BY bot_maintenance_pending_review
       CROSS JOIN bot_maintenance_jobs j ON j.id=c.job_id WHERE c.status='pending' AND j.status<>'cancelled'`,
    'UPDATE bot_maintenance_checks SET ready_at=0 WHERE ready_at<>0',
  ])
    sql.prepare(statement).run();
}

export function wakeVerification(sql: BotTaskSql, owner: string) {
  // A new receipt might land in an existing hourly bucket while the worker is reading.
  sql
    .prepare(
      `INSERT INTO bot_maintenance_checks(owner_key) VALUES(?)
    ON CONFLICT(owner_key) DO UPDATE SET ready_at=0,generation=generation+1`
    )
    .run(owner);
}

/** Only coalesce the very same automatic write, with unchanged cited versions
 * and audience. A manual rerun remains explicit, and an altered date, tag,
 * annotation, or supporting version makes a different proposal. */
export function recordProofs(sql: BotTaskSql, owner: string, job: string, plan: BotMemoryMaintenancePlan, automatic: boolean) {
  if (!plan.candidates.length) return plan;
  const insert = sql.prepare(`INSERT OR IGNORE INTO bot_maintenance_proofs
    (job_id,candidate_id,owner_key,digest,source_revision,versions_json) VALUES(?,?,?,?,?,?)`);
  const duplicate = sql.prepare(`SELECT 1 FROM bot_maintenance_proofs p
    JOIN bot_maintenance_candidates c ON c.job_id=p.job_id AND c.id=p.candidate_id
    JOIN bot_maintenance_jobs j ON j.id=c.job_id WHERE p.owner_key=? AND p.digest=? AND j.id<>?
    AND j.status NOT IN ('cancelled','failed') AND j.phase NOT IN ('source_withdrawn','planner_retired')
    AND ((c.status='pending' AND j.automatic=1) OR c.status IN('approved','applying','applied','rejected')) LIMIT 1`);
  const candidates = plan.candidates.filter((item) => {
    if (automatic && item.sourceIds.length === 1 && (item.type === 'insight' || item.type === 'update')) {
      const original = plan.sources.find((source) => source.id === item.sourceIds[0]);
      // A verbatim copy with the same tags cannot add a new observation.
      // Do not write anything, and do not ask a reviewer to approve a no-op.
      if (original && original.content === item.content && maintenanceDigest(item.tags) === maintenanceDigest(original.tags))
        return false;
    }
    const versions = item.sourceIds.map((id) => ({ id, checksum: plan.sources.find((source) => source.id === id)?.checksum }));
    const digest = maintenanceDigest([
      plan.kind,
      plan.mode,
      plan.sourceRevision,
      item.type,
      versions,
      item.content.trim(),
      item.tags,
      item.crystal,
      item.eventState,
      item.uncertainties,
    ]);
    if (automatic && duplicate.get(owner, digest, job)) return false;
    insert.run(job, item.id, owner, digest, plan.sourceRevision, JSON.stringify(versions));
    return true;
  });
  if (candidates.length === plan.candidates.length) return plan;
  const { id, ...body } = plan;
  void id;
  return { ...body, candidates, id: maintenanceDigest({ ...body, candidates }) };
}

function nextJob(sql: BotTaskSql, owner: string, cursor: number) {
  return sql
    .prepare(
      `SELECT j.id,j.sequence FROM bot_maintenance_jobs j WHERE j.owner_key=? AND j.sequence>?
      AND j.status IN('review','blocked','queued','applying') AND j.phase NOT IN ('source_withdrawn','planner_retired')
      AND EXISTS(SELECT 1 FROM bot_maintenance_candidates c WHERE c.job_id=j.id AND c.status='pending')
    ORDER BY j.sequence LIMIT 1`
    )
    .get(owner, cursor) as { id: string; sequence: number } | undefined;
}

function pendingProofs(sql: BotTaskSql, owner: string, id: string): Proof[] {
  const query = sql.prepare(`SELECT p.candidate_id AS id,p.source_revision AS revision,p.versions_json
    FROM bot_maintenance_candidates c JOIN bot_maintenance_proofs p ON p.job_id=c.job_id AND p.candidate_id=c.id
    WHERE c.job_id=? AND c.status='pending'`);
  let proofs = query.all(id);
  if (!proofs.length) {
    // Lazy legacy upgrade is bounded to a single pending job per check.
    const old = sql.prepare('SELECT plan_json FROM bot_maintenance_jobs WHERE id=?').get(id) as { plan_json: string | null };
    if (old.plan_json) recordProofs(sql, owner, id, JSON.parse(old.plan_json), false);
    proofs = query.all(id);
  }
  return (proofs as Array<{ id: string; revision: string; versions_json: string }>).map(({ id, revision, versions_json }) => ({
    id,
    revision,
    sources: JSON.parse(versions_json),
  }));
}

/** One audience and at most one outstanding proposal batch per idle tick.
 * A failed, incomplete or busy read never means an empty VCP queue. */
export async function verifyMaintenance(
  store: BotStore,
  memory: BotMemoryService,
  journal: BotMaintenanceStore,
  now: number,
  stopped: () => boolean,
  changed: (room: string) => void
) {
  if (!memory.maintenanceEvidence || stopped()) return;
  const check = store.taskTransaction((sql) => {
    const value = sql
      .prepare(
        `SELECT q.owner_key,q.generation,q.cursor,s.scope_json,
      (SELECT MIN(due_at) FROM bot_maintenance_maturity WHERE owner_key=q.owner_key) AS first_due
      FROM bot_maintenance_checks q JOIN bot_maintenance_settings s ON s.owner_key=q.owner_key
      WHERE q.ready_at<=? ORDER BY q.ready_at,q.owner_key LIMIT 1`
      )
      .get(now) as Check | undefined;
    if (!value) return;
    const job = nextJob(sql, value.owner_key, value.cursor) ?? (value.cursor ? nextJob(sql, value.owner_key, 0) : undefined);
    if (!job && value.first_due === null) {
      sql.prepare('DELETE FROM bot_maintenance_checks WHERE owner_key=?').run(value.owner_key);
      return;
    }
    // Rotate before opening the read-only handle, including on I/O failure.
    sql.prepare('UPDATE bot_maintenance_checks SET ready_at=? WHERE owner_key=?').run(now + minute, value.owner_key);
    return { ...value, job };
  });
  if (!check) return;
  const scope = JSON.parse(check.scope_json) as BotMemoryScope;
  const valid = () => {
    if (stopped()) return false;
    const room = store.getConversation(scope.conversationId);
    return (
      room &&
      !room.dissolvedAt &&
      room.kind !== 'world' &&
      room.securityDomainId === scope.securityDomainId &&
      check.owner_key === maintenanceDigest([scope.companionId, scope.securityDomainId, scope.conversationId]) &&
      room.memberIds.includes(scope.companionId)
    );
  };
  const { owner_key: owner, generation, job } = check;
  if (!valid()) {
    if (!stopped())
      store.taskTransaction((sql) =>
        sql.prepare('DELETE FROM bot_maintenance_checks WHERE owner_key=? AND generation=?').run(owner, generation)
      );
    return;
  }
  if (memory.isBusy?.(scope)) return;
  const proofs = job ? store.taskTransaction((sql) => pendingProofs(sql, owner, job.id)) : [];
  const sources = new Map(proofs.flatMap((p) => p.sources.map((source) => [source.id, source] as const)));
  const result = await memory.maintenanceEvidence(scope, {
    sources: [...sources.values()],
    ...(check.first_due !== null && { settlingMs: DIARY_SETTLING_DAYS * 86400000 }),
  });
  if (!result || !valid() || memory.isBusy?.(scope)) return;
  const refreshed = store.taskTransaction((sql) => {
    if (!sql.prepare('SELECT 1 FROM bot_maintenance_checks WHERE owner_key=? AND generation=?').get(owner, generation)) return;
    const more = job && nextJob(sql, owner, job.sequence);
    sql
      .prepare('UPDATE bot_maintenance_checks SET ready_at=?,cursor=? WHERE owner_key=?')
      .run(now + (more ? 5000 : hour), more ? job.sequence : 0, owner);
    let modified = false;
    const first = result.earliest;
    if (check.first_due !== null && (first === null || (first !== undefined && first > check.first_due))) {
      // Retire only the prefix proved impossible by VCP. A later note in
      // the same hour still protects that entire coalesced check.
      modified = !!sql
        .prepare('DELETE FROM bot_maintenance_maturity WHERE owner_key=? AND due_at<?')
        .run(owner, first ?? Number.MAX_SAFE_INTEGER).changes;
      if (first !== null) journal.scheduleMaturity(scope, first);
    }
    if (job) {
      const stale = proofs.filter(
        (item) => item.revision !== result.revision || item.sources.some((s) => result.stale.includes(s.id))
      );
      if (
        stale.length &&
        journal.expireCandidates(
          scope,
          job.id,
          stale.map((item) => item.id)
        )
      )
        modified = true;
    }
    return modified;
  });
  if (refreshed) changed(scope.conversationId);
}
