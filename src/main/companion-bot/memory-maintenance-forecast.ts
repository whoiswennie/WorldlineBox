import type { BotMaintenanceOpportunity as MaintenanceOpportunity } from '../../shared/companion-bot';
import { COMPANION_IDLE_MAINTENANCE as idle, DIARY_SETTLING_DAYS, VCP_DREAM_SCHEDULE as dream } from '../../shared/companion-bot-maintenance';
import type { BotStore } from './store';
import { companionQuietUntil } from './memory-maintenance-store';

export interface MaintenanceForecast {
  dream: MaintenanceOpportunity;
  organize: MaintenanceOpportunity;
}
type Row = {
  enabled: number;
  dirty: number;
  dream_planned: number;
  dream_blocked_version: number;
  dream_ready_at: number;
  held: number;
  idle_organize_version: number;
  maturity: number | null;
  original_due: number | null;
  kind: 'organize' | 'dream' | null;
  status: string;
  phase: string;
  available_at: number | null;
  lease_until: number | null;
};
const priority = { running: 5, queued: 4, retry: 4, scheduled: 4, blocked: 3, empty: 2, disabled: 1 };
const dated = (state: MaintenanceOpportunity['state'], time: number) => ({ state, at: new Date(time).toISOString() });

/** Earliest possible check, not a promise of a sampled dream. No settings
 * creation, queue mutation, VCP worker, model configuration or body reads. */
export function forecastMaintenance(
  store: BotStore,
  companionId: string,
  now: number,
  awakeSince: number,
  nextPoll: number
): MaintenanceForecast {
  return store.taskTransaction((sql) => {
    const rows = sql
      .prepare(
        `WITH owners AS (
        SELECT s.owner_key,s.dirty,s.dream_planned,s.dream_blocked_version,s.dream_ready_at,s.idle_organize_version,
          json_extract(s.settings_json,'$.enabled') AS enabled,
          EXISTS(SELECT 1 FROM bot_metadata h WHERE h.key='maintenance-organize-held:'||s.owner_key AND CAST(h.value AS INTEGER)>=s.dirty) AS held
        FROM bot_maintenance_settings s
        JOIN bot_members m ON m.member_id=? AND m.conversation_id=json_extract(s.scope_json,'$.conversationId')
        JOIN bot_conversations c ON c.id=m.conversation_id AND c.domain_id=json_extract(s.scope_json,'$.securityDomainId')
        WHERE json_extract(s.scope_json,'$.companionId')=? AND c.kind IN ('direct','group','peer')
          AND NOT EXISTS(SELECT 1 FROM bot_metadata d WHERE d.key='conversation-dissolved:'||c.id AND d.value<>'')
      ),pending AS (
        SELECT j.owner_key,j.kind,j.phase,m.status,m.available_at,m.lease_until FROM bot_memory_jobs m
        JOIN bot_maintenance_jobs j ON j.id=json_extract(m.payload_json,'$.jobId')
        WHERE m.kind='maintenance' AND m.status IN ('queued','running') AND json_extract(m.payload_json,'$.operation')='plan'
          AND j.automatic=1 AND j.status IN ('queued','running') AND json_extract(j.scope_json,'$.companionId')=?
      ) SELECT o.*,p.kind,p.phase,p.status,p.available_at,p.lease_until,
        m.ready_at AS maturity, m.due_at AS original_due
        FROM owners o LEFT JOIN pending p ON p.owner_key=o.owner_key
        LEFT JOIN bot_maintenance_maturity m ON m.owner_key=o.owner_key AND m.due_at=(
          SELECT due_at FROM bot_maintenance_maturity WHERE owner_key=o.owner_key ORDER BY ready_at,due_at LIMIT 1
        )`
      )
      .all(companionId, companionId, companionId) as Row[];
    const enabled = store.getMetadata('companion-enabled:' + companionId) !== '0';
    const initial = enabled && (!rows.length || rows.some((r) => r.enabled)) ? 'empty' : 'disabled';
    const result: MaintenanceForecast = { dream: { state: initial }, organize: { state: initial } };
    if (initial === 'disabled') return result;
    const consider = (kind: keyof MaintenanceForecast, candidate: MaintenanceOpportunity) => {
      const old = result[kind],
        delta = priority[candidate.state] - priority[old.state];
      if (delta > 0 || (delta === 0 && candidate.at && (!old.at || candidate.at < old.at))) result[kind] = candidate;
    };
    const last = sql.prepare('SELECT success_at FROM bot_maintenance_dream_clock WHERE companion_id=?').get(companionId) as
      { success_at: number } | undefined;
    const gate = Math.max(now, awakeSince + idle.wakeGraceMs, companionQuietUntil(store, companionId));
    const check = Math.max(gate, nextPoll, Number(store.getMetadata('vcp-dream-last-attempt') || 0) + dream.agentGapSeconds * 1000);
    const cooling = (last?.success_at ?? 0) + dream.frequencyHours * 3600000;
    const nextDraw = Number(store.getMetadata('vcp-dream-next-check') || now + dream.checkMinutes * 60000);
    for (const row of rows) {
      if (!row.enabled) continue;
      if (row.kind) {
        if (row.status === 'running' && Number(row.lease_until) > now) consider(row.kind, { state: 'running' });
        else
          consider(
            row.kind,
            dated(
              ['waiting_executor', 'waiting_checkpoint'].includes(row.phase) ? 'retry' : 'queued',
              Math.max(Number(row.available_at), row.kind === 'dream' ? Math.max(check, cooling) : gate)
            )
          );
      }
      if (row.held) consider('organize', { state: 'blocked' });
      else if (row.kind !== 'organize' && row.maturity !== null) {
        const next = dated('scheduled', Math.max(check, row.maturity));
        const settling = row.maturity === row.original_due && row.maturity > check;
        consider('organize', settling ? { ...next, settlingDays: DIARY_SETTLING_DAYS } : next);
      }
      if (row.dirty <= Math.max(0, row.dream_planned)) continue;
      if (row.idle_organize_version > Math.max(0, row.dream_planned)) {
        if (row.kind !== 'organize' && !row.held) consider('organize', dated('scheduled', Math.max(check, row.dream_ready_at)));
        continue;
      }
      if (row.kind === 'dream') continue;
      if (row.dirty <= row.dream_blocked_version) {
        consider('dream', { state: 'blocked' });
        continue;
      }
      const due = Math.max(check, row.dream_ready_at, cooling);
      const nextDream = (at:number) => ({
        ...dated('scheduled', at),
        ...(last && cooling>now ? { lastSuccessAt:new Date(last.success_at).toISOString() } : {}),
      });
      const date = new Date(due);
      if (date.getHours() >= dream.windowStart && date.getHours() < dream.windowEnd) {
        const end = date.setHours(dream.windowEnd, 0, 0, 0),
          step = dream.checkMinutes * 60000;
        const draw = nextDraw + Math.ceil(Math.max(0, due - nextDraw) / step) * step;
        consider('dream', nextDream(Math.min(draw, end)));
      } else consider('dream', nextDream(due));
    }
    return result;
  });
}
