import { sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";

/** Only display/streaming progress rows are eligible; audit/usage/approval/terminal events are never selected. */
export const NON_CRITICAL_RETENTION_EVENT_TYPES = ["item.delta", "tool.execution.progressed"] as const;
const TERMINAL_RUN_STATUSES = ["succeeded", "failed", "cancelled", "timed_out", "interrupted"] as const;

export interface EventRetentionPolicy {
  enabled: boolean;
  retentionDays: number;
  batchSize: number;
  dryRun: boolean;
}

export function resolveEventRetentionPolicy(env: NodeJS.ProcessEnv = process.env): EventRetentionPolicy {
  const rawDays = Number(env.SQUADIA_RUN_EVENT_RETENTION_DAYS ?? "0");
  const retentionDays = Number.isFinite(rawDays) ? Math.floor(rawDays) : 0;
  const rawBatch = Number(env.SQUADIA_RUN_EVENT_RETENTION_BATCH ?? "5000");
  const batchSize = Number.isFinite(rawBatch) ? Math.max(100, Math.min(50_000, Math.floor(rawBatch))) : 5000;
  const dryRun = env.SQUADIA_RUN_EVENT_RETENTION_DRY_RUN !== "0";
  return {
    enabled: retentionDays > 0,
    retentionDays: retentionDays > 0 ? retentionDays : 0,
    batchSize,
    dryRun,
  };
}

export function retentionCutoff(now: Date, retentionDays: number): Date | null {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return null;
  return new Date(now.getTime() - retentionDays * 86_400_000);
}

export function isNonCriticalRetentionEventType(eventType: string): boolean {
  return (NON_CRITICAL_RETENTION_EVENT_TYPES as readonly string[]).includes(eventType);
}

export interface EventRetentionResult {
  enabled: boolean;
  dryRun: boolean;
  cutoffIso: string | null;
  eligibleRows: number;
  deletedRows: number;
  batches: number;
}

/**
 * Prunes only old streaming-progress event rows belonging to terminal runs.
 * Disabled by default; enabling requires an explicit positive retention env
 * and dry-run must be turned off explicitly. Critical events, approvals,
 * checkpoints, accounting/usage and pending runs are never touched.
 */
export async function pruneNonCriticalRunEvents(
  db: Pick<Db, "execute">,
  options: { now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<EventRetentionResult> {
  const policy = resolveEventRetentionPolicy(options.env);
  const now = options.now ?? new Date();
  const cutoff = retentionCutoff(now, policy.retentionDays);
  const base: EventRetentionResult = {
    enabled: policy.enabled,
    dryRun: policy.dryRun,
    cutoffIso: cutoff?.toISOString() ?? null,
    eligibleRows: 0,
    deletedRows: 0,
    batches: 0,
  };
  if (!policy.enabled || !cutoff) return base;
  const types = sql.join(NON_CRITICAL_RETENTION_EVENT_TYPES.map((type) => sql`${type}`), sql`, `);
  const statuses = sql.join(TERMINAL_RUN_STATUSES.map((status) => sql`${status}`), sql`, `);
  const countResult = await db.execute(sql`
    select count(*)::int as count
    from heartbeat_run_events event
    inner join heartbeat_runs run on run.id = event.run_id and run.company_id = event.company_id
    where event.event_type in (${types})
      and run.status in (${statuses})
      and run.finished_at is not null
      and run.finished_at < ${cutoff.toISOString()}::timestamptz
  `);
  const countRow = (Array.isArray(countResult) ? countResult[0] : (countResult as { rows?: unknown[] }).rows?.[0]) as { count?: unknown } | undefined;
  base.eligibleRows = Math.max(0, Number(countRow?.count ?? 0) || 0);
  if (policy.dryRun || base.eligibleRows === 0) return base;
  for (let batch = 0; batch < 10 && base.deletedRows < base.eligibleRows; batch += 1) {
    const result = await db.execute(sql`
      with doomed as (
        select event.id
        from heartbeat_run_events event
        inner join heartbeat_runs run on run.id = event.run_id and run.company_id = event.company_id
        where event.event_type in (${types})
          and run.status in (${statuses})
          and run.finished_at is not null
          and run.finished_at < ${cutoff.toISOString()}::timestamptz
        limit ${policy.batchSize}
        for update skip locked
      )
      delete from heartbeat_run_events event
      using doomed
      where event.id = doomed.id
      returning event.id
    `);
    const rows = (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows ?? []) as unknown[];
    const deleted = rows.length;
    base.batches += 1;
    base.deletedRows += deleted;
    if (deleted < policy.batchSize) break;
  }
  return base;
}
