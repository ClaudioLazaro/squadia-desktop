/**
 * Compatibility mapping between the legacy Creative Engine job rows and the
 * shared @squadia/contracts unified JobRecord/state vocabulary. Allows read
 * models and migration code to consume creative_jobs without changing storage.
 */
import { normalizeLegacyJobState, type JobRecord, type UnifiedJobState } from "../../../../../packages/contracts/src/index.js";
import type { JobStatus } from "./constants.js";
import type { JobRow } from "./types.js";

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function creativeJobToContract(job: JobRow): JobRecord {
  return {
    id: job.id,
    queue: "creative",
    kind: job.kind,
    payload: job.params,
    state: normalizeLegacyJobState(job.status),
    priority: job.priority ?? 0,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    runAfter: timestamp(job.runAfter) ?? timestamp(job.createdAt) ?? 0,
    companyId: job.companyId,
    idempotencyKey: null,
    leaseOwner: job.leaseOwner ?? null,
    leaseExpiresAt: timestamp(job.leaseExpiresAt),
    fencingToken: job.fencingToken ?? 0,
    lastError: job.error ?? null,
    createdAt: timestamp(job.createdAt) ?? 0,
    updatedAt: timestamp(job.updatedAt) ?? timestamp(job.createdAt) ?? 0,
    finishedAt: timestamp(job.finishedAt),
    cancelRequested: job.cancelRequested,
  };
}

/** Maps unified contract states back to the legacy creative_jobs status set. */
export function creativeStatusForContractState(state: UnifiedJobState): JobStatus {
  if (state === "succeeded" || state === "failed" || state === "canceled" || state === "timed_out" || state === "unknown") return state;
  if (state === "running") return "running";
  if (state === "dead_letter") return "failed";
  // queued/scheduled/retrying/waiting_*/paused are not claimable legacy
  // terminal states; queued is the conservative non-terminal bucket.
  return "queued";
}
