/**
 * Unified @squadia/contracts projection for legacy Paperclip wakeups and
 * heartbeat/native runs. Keeps the durable Paperclip tables as the single
 * execution authority (no duplicated effects) while exposing the shared
 * JobRecord/state vocabulary to diagnostics and migration tooling.
 */
import { normalizeLegacyJobState, type JobRecord } from "@squadia/contracts";

type TimestampLike = Date | string | number | null | undefined;

export interface HeartbeatRunLike {
  id: string;
  companyId: string | null;
  agentId: string;
  issueId?: string | null;
  status: string;
  runtimeMode?: string | null;
  errorCode?: string | null;
  error?: string | null;
  attempts?: number | null;
  maxAttempts?: number | null;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  startedAt?: TimestampLike;
  finishedAt?: TimestampLike;
  cancelRequested?: boolean | null;
}

export interface WakeupRequestLike {
  id: string;
  companyId: string | null;
  agentId: string;
  status: string;
  reason?: string | null;
  error?: string | null;
  runId?: string | null;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  finishedAt?: TimestampLike;
}

function toMillis(value: TimestampLike): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function baseRecord(input: {
  id: string;
  queue: string;
  kind: string;
  status: string;
  companyId: string | null;
  payload: unknown;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  finishedAt?: TimestampLike;
  error?: string | null;
  cancelRequested?: boolean | null;
}): JobRecord {
  const createdAt = toMillis(input.createdAt) ?? 0;
  return {
    id: input.id,
    queue: input.queue,
    kind: input.kind,
    payload: input.payload,
    state: normalizeLegacyJobState(input.status),
    priority: 0,
    attempts: 0,
    maxAttempts: 1,
    runAfter: createdAt,
    companyId: input.companyId,
    idempotencyKey: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    fencingToken: 0,
    lastError: input.error ?? null,
    createdAt,
    updatedAt: toMillis(input.updatedAt) ?? createdAt,
    finishedAt: toMillis(input.finishedAt),
    cancelRequested: input.cancelRequested === true,
  };
}

export function heartbeatRunToJobRecord(run: HeartbeatRunLike): JobRecord {
  const record = baseRecord({
    id: run.id,
    queue: run.runtimeMode === "native" ? "native-runs" : "heartbeat-runs",
    kind: "agent.run",
    status: run.status,
    companyId: run.companyId,
    payload: {
      agentId: run.agentId,
      issueId: run.issueId ?? null,
      runtimeMode: run.runtimeMode ?? "legacy",
    },
    createdAt: run.createdAt,
    updatedAt: run.updatedAt ?? run.startedAt,
    finishedAt: run.finishedAt,
    error: run.error ?? run.errorCode ?? null,
    cancelRequested: run.cancelRequested,
  });
  return {
    ...record,
    attempts: Math.max(0, Math.trunc(run.attempts ?? 0)),
    maxAttempts: Math.max(1, Math.trunc(run.maxAttempts ?? 1)),
  };
}

export function wakeupToJobRecord(wakeup: WakeupRequestLike): JobRecord {
  const record = baseRecord({
    id: wakeup.id,
    queue: "agent-wakeups",
    kind: "agent.wakeup",
    status: wakeup.status,
    companyId: wakeup.companyId,
    payload: {
      agentId: wakeup.agentId,
      reason: wakeup.reason ?? null,
      runId: wakeup.runId ?? null,
    },
    createdAt: wakeup.createdAt,
    updatedAt: wakeup.updatedAt,
    finishedAt: wakeup.finishedAt,
    error: wakeup.error ?? null,
    cancelRequested: wakeup.status === "cancelled" || wakeup.status === "canceled",
  });
  return record;
}

/** Aggregates the unified state vocabulary for a batch of run rows. */
export function summarizeRunContractStates(runs: readonly HeartbeatRunLike[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const run of runs) {
    const state = heartbeatRunToJobRecord(run).state;
    counts[state] = (counts[state] ?? 0) + 1;
  }
  return counts;
}
