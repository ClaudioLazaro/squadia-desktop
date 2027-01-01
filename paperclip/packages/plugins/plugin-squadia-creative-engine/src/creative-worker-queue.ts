/**
 * Adapter exposing the legacy creative_jobs table to the shared JobWorker as
 * a WorkerQueue with durable, fenced leases.
 *
 * Every state transition is confirmed by a conditional UPDATE guarded by
 * (workerId, fencingToken) before events/metrics are emitted or a result is
 * reported as succeeded. A persistence error is surfaced (never turned into
 * a false success); abandoned/expired leases transition to `unknown` and are
 * only retried after an explicit reconciliation.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { JobLease, JobRecord, UnifiedJobState } from "../../../../../packages/contracts/src/index.js";
import { computeBackoffMs, type WorkerQueue } from "../../../../../packages/queue/src/index.js";
import type { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { creativeJobToContract } from "./job-contract.js";
import { CreativeError, errorCodeOf, errorMessageOf } from "./errors.js";
import { newId, nowIso, type DataLayout } from "./paths.js";
import type { CreativeDb, HostLogger, JobPatch, JobReconcileResolution, JobRow } from "./types.js";

interface ActiveClaim {
  row: JobRow;
  workerId: string;
  fencingToken: number;
  releaseResource?: () => void;
}

interface ErrorMeta {
  code: string;
  retryable: boolean;
}

export interface CreativeWorkerQueueOptions {
  db: CreativeDb;
  layout: DataLayout;
  logger?: HostLogger;
  telemetry?: LocalTelemetry;
  tryAcquireResource?: (job: JobRow) => { release(): void } | null;
  onJobChanged?: (jobId: string) => void;
}

/** Raised when the database rejects a transition; never emitted as success. */
export class QueuePersistenceError extends Error {
  readonly persistenceFailed = true;
  readonly operation: string;
  constructor(operation: string, cause: unknown) {
    super(`Falha ao persistir transição do job (${operation}): ${errorMessageOf(cause)}`);
    this.name = "QueuePersistenceError";
    this.operation = operation;
    if (cause instanceof Error && cause.stack) this.stack = `${this.stack ?? ""}\nCausa: ${cause.stack}`;
  }
}

const PERMANENT_ERROR_CODES = new Set([
  "authorization_required",
  "permission_denied",
  "forbidden",
  "unauthorized",
  "invalid_input",
  "invalid_params",
  "invalid_request",
  "validation_failed",
  "job_not_found",
  "unknown_job_kind",
  "executor_missing",
  "unsupported_format",
  "unsupported_operation",
  "component_missing",
  "component_not_installed",
  "artifact_integrity_failed",
  "job_canceled",
  "job_timeout",
]);

function isPermanentCreativeCode(code: string): boolean {
  if (PERMANENT_ERROR_CODES.has(code)) return true;
  return /^(invalid|unsupported|unauthorized|forbidden|authorization)/.test(code);
}

export function isRetryableCreativeError(error: unknown): boolean {
  if (error && typeof error === "object") {
    if ((error as { outcomeUnknown?: unknown }).outcomeUnknown === true) return false;
    if (typeof (error as { retryable?: unknown }).retryable === "boolean") {
      return Boolean((error as { retryable?: boolean }).retryable);
    }
  }
  return !isPermanentCreativeCode(errorCodeOf(error));
}

export class CreativeWorkerQueue implements WorkerQueue {
  readonly #db: CreativeDb;
  readonly #layout: DataLayout;
  readonly #logger?: HostLogger;
  readonly #telemetry?: LocalTelemetry;
  readonly #tryAcquireResource?: (job: JobRow) => { release(): void } | null;
  readonly #onJobChanged?: (jobId: string) => void;
  readonly #active = new Map<string, ActiveClaim>();
  readonly #pending = new Set<string>();
  readonly #errorMeta = new Map<string, ErrorMeta>();

  constructor(options: CreativeWorkerQueueOptions) {
    this.#db = options.db;
    this.#layout = options.layout;
    this.#logger = options.logger;
    this.#telemetry = options.telemetry;
    this.#tryAcquireResource = options.tryAcquireResource;
    this.#onJobChanged = options.onJobChanged;
  }

  get activeCount(): number {
    return this.#active.size;
  }

  activeIds(): string[] {
    return [...this.#active.keys()];
  }

  hasActive(jobId: string): boolean {
    return this.#active.has(jobId);
  }

  timeoutMsForJob(jobId: string): number | null {
    return this.#active.get(jobId)?.row.timeoutMs ?? null;
  }

  recordError(jobId: string, error: unknown): void {
    this.#errorMeta.set(jobId, { code: errorCodeOf(error), retryable: isRetryableCreativeError(error) });
  }

  async addEvent(
    jobId: string,
    level: "info" | "warn" | "error",
    message: string,
    data: Record<string, unknown> | null = null,
  ): Promise<void> {
    try {
      await this.#db.addJobEvent({
        id: newId(),
        jobId,
        level,
        message: message.slice(0, 2000),
        data: data as never,
        createdAt: nowIso(),
      });
    } catch (err) {
      this.#telemetry?.increment("creative.jobs.event_persist_failed", 1);
      this.#logger?.warn(`Falha ao registrar evento do job ${jobId}: ${errorMessageOf(err)}`);
    }
  }

  /** Legacy non-fenced update (kept for compatibility); DB errors propagate. */
  async updateJob(jobId: string, patch: JobPatch, notify = true): Promise<boolean> {
    const updated = await this.#db.updateJob(jobId, patch);
    if (updated && notify) this.#onJobChanged?.(jobId);
    return updated;
  }

  /** Fenced progress update for the lease currently owning this job in this worker. */
  async reportProgress(jobId: string, patch: JobPatch): Promise<boolean> {
    const active = this.#active.get(jobId);
    if (!active) return false;
    let updated: boolean;
    try {
      updated = await this.#db.updateJobFenced(
        jobId,
        { workerId: active.workerId, fencingToken: active.fencingToken },
        patch,
      );
    } catch (error) {
      throw new QueuePersistenceError("progress", error);
    }
    if (updated) this.#onJobChanged?.(jobId);
    return updated;
  }

  #cleanup(jobId: string, lease?: { workerId: string; fencingToken: number }): void {
    const claim = this.#active.get(jobId);
    if (lease && claim && (claim.workerId !== lease.workerId || claim.fencingToken !== lease.fencingToken)) {
      return;
    }
    if (!claim) {
      this.#errorMeta.delete(jobId);
      return;
    }
    this.#active.delete(jobId);
    this.#errorMeta.delete(jobId);
    try {
      claim.releaseResource?.();
    } catch (err) {
      this.#logger?.warn(`Falha ao liberar recurso do job ${jobId}: ${errorMessageOf(err)}`);
    }
    this.#telemetry?.gauge("creative.jobs.active", this.#active.size);
    this.#onJobChanged?.(jobId);
  }

  /** Called by JobWorker in finally so lease-loss/DB-error paths never leak resources. */
  abandon(lease: JobLease): void {
    this.#cleanup(lease.jobId, { workerId: lease.workerId, fencingToken: lease.fencingToken });
  }

  async claim(
    workerId: string,
    options: { queues?: string[]; leaseMs?: number; now?: number; maxConcurrent?: number } = {},
  ): Promise<JobRecord | null> {
    const nowMs = options.now ?? Date.now();
    const leaseMs = Math.max(1, options.leaseMs ?? 30_000);
    const startedAt = new Date(nowMs).toISOString();
    const leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
    // Ordering/filtering happen in the database (priority DESC, created_at ASC,
    // id ASC) so older jobs cannot starve behind a newest-first memory window.
    const candidates = await this.#db.listClaimableJobs(startedAt, 50);
    for (const candidate of candidates) {
      if (this.#active.has(candidate.id) || this.#pending.has(candidate.id) || candidate.cancelRequested) continue;
      this.#pending.add(candidate.id);
      const resource = this.#tryAcquireResource?.(candidate) ?? null;
      if (this.#tryAcquireResource && !resource) {
        this.#pending.delete(candidate.id);
        continue;
      }
      try {
        const workDir = path.join(this.#layout.jobs, candidate.id, "work");
        await mkdir(path.join(workDir, ".tmp"), { recursive: true });
        await mkdir(path.join(workDir, ".cache"), { recursive: true });
        await mkdir(path.join(workDir, ".config"), { recursive: true });
        const expectedFencingToken = candidate.fencingToken ?? 0;
        const claimed = await this.#db.claimJob(candidate.id, startedAt, workDir, {
          workerId,
          fencingToken: expectedFencingToken,
          expectedFencingToken,
          startedAt,
          workDir,
          leaseExpiresAt,
        });
        this.#pending.delete(candidate.id);
        if (!claimed) {
          resource?.release();
          continue;
        }
        const fencingToken = claimed.fencingToken ?? expectedFencingToken + 1;
        this.#active.set(claimed.id, {
          row: claimed,
          workerId,
          fencingToken,
          ...(resource ? { releaseResource: () => resource.release() } : {}),
        });
        this.#telemetry?.gauge("creative.jobs.active", this.#active.size);
        this.#telemetry?.increment("creative.jobs.claimed", 1);
        this.#onJobChanged?.(claimed.id);
        return {
          ...creativeJobToContract(claimed),
          state: "running",
          leaseOwner: workerId,
          leaseExpiresAt: nowMs + leaseMs,
          fencingToken,
        };
      } catch (error) {
        this.#pending.delete(candidate.id);
        try {
          resource?.release();
        } catch (releaseError) {
          this.#logger?.warn(`Falha ao liberar recurso do job ${candidate.id}: ${errorMessageOf(releaseError)}`);
        }
        throw error;
      }
    }
    return null;
  }

  async heartbeat(lease: JobLease, leaseMs = 30_000, options: { now?: number } = {}): Promise<boolean> {
    const nowMs = options.now ?? Date.now();
    const renewed = await this.#db.renewJobLease({
      jobId: lease.jobId,
      workerId: lease.workerId,
      fencingToken: lease.fencingToken,
      leaseExpiresAt: new Date(nowMs + Math.max(1, leaseMs)).toISOString(),
      now: new Date(nowMs).toISOString(),
    });
    if (!renewed) return false;
    const active = this.#active.get(lease.jobId);
    if (active && active.workerId === lease.workerId && active.fencingToken === lease.fencingToken) {
      active.row.leaseExpiresAt = new Date(nowMs + Math.max(1, leaseMs)).toISOString();
    }
    return true;
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    const row = await this.#db.getJob(jobId);
    return row?.cancelRequested === true;
  }

  async complete(
    lease: JobLease,
    result: { outbox?: Array<{ topic: string; payload: unknown }>; result?: unknown; now?: number } = {},
  ): Promise<boolean> {
    try {
      const now = result.now !== undefined ? new Date(result.now).toISOString() : nowIso();
      const patch: JobPatch = {
        status: "succeeded",
        finishedAt: now,
        updatedAt: now,
        progress: 100,
        progressLabel: "Concluído",
        error: null,
        errorCode: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        runAfter: null,
      };
      if (result.result !== undefined) {
        patch.result = (result.result && typeof result.result === "object" && !Array.isArray(result.result)
          ? result.result
          : { value: result.result }) as JobRow["result"];
      }
      let updated: boolean;
      try {
        updated = await this.#db.updateJobFenced(
          lease.jobId,
          { workerId: lease.workerId, fencingToken: lease.fencingToken },
          patch,
          { requireNotCanceled: true },
        );
      } catch (error) {
        throw new QueuePersistenceError("complete", error);
      }
      if (!updated) return false;
      // Durable transition confirmed; only now emit event/metrics/notifications.
      await this.addEvent(lease.jobId, "info", "Job concluído");
      this.#telemetry?.increment("creative.jobs.succeeded", 1);
      return true;
    } finally {
      this.#cleanup(lease.jobId, { workerId: lease.workerId, fencingToken: lease.fencingToken });
    }
  }

  async fail(
    lease: JobLease,
    error: string,
    options: { retryable?: boolean; now?: number; timedOut?: boolean; errorCode?: string } = {},
  ): Promise<{ state: UnifiedJobState; attempts: number }> {
    try {
      const active = this.#active.get(lease.jobId);
      const row = active?.row ?? await this.#db.getJob(lease.jobId);
      if (!row) throw new Error("stale_lease");
      const nowMs = options.now ?? Date.now();
      const now = new Date(nowMs).toISOString();
      const timedOut = options.timedOut === true || error === "job_timeout";
      const meta = this.#errorMeta.get(lease.jobId);
      const code = timedOut
        ? "job_timeout"
        : meta?.code ?? options.errorCode ?? (error === "executor_missing" ? "executor_missing" : "job_failed");
      const retryable = timedOut
        ? false
        : meta?.retryable !== undefined
          ? meta.retryable
          : options.retryable === false
            ? false
            : options.errorCode && isPermanentCreativeCode(options.errorCode)
              ? false
              : options.retryable ?? true;
      const message = timedOut ? `Tempo limite excedido (${row.timeoutMs} ms)` : error;
      const attempts = row.attempts;
      const maxAttempts = Math.max(1, row.maxAttempts);
      let status: JobRow["status"];
      let state: UnifiedJobState;
      const patch: JobPatch = {
        updatedAt: now,
        error: message.slice(0, 4000),
        errorCode: code,
        leaseOwner: null,
        leaseExpiresAt: null,
      };
      if (timedOut) {
        status = "timed_out";
        state = "timed_out";
        patch.finishedAt = now;
        patch.progressLabel = "Tempo limite excedido";
      } else if (retryable && attempts < maxAttempts) {
        status = "queued";
        state = "retrying";
        const retryAfterMs = nowMs + computeBackoffMs(attempts, row.id, 500, 30_000);
        patch.finishedAt = null;
        patch.startedAt = null;
        patch.runAfter = new Date(retryAfterMs).toISOString();
        patch.progress = 0;
        patch.progressLabel = `Nova tentativa (${attempts}/${maxAttempts})`;
      } else {
        status = "failed";
        state = retryable && attempts >= maxAttempts ? "dead_letter" : "failed";
        patch.finishedAt = now;
        patch.runAfter = null;
      }
      patch.status = status;
      let updated: boolean;
      try {
        updated = await this.#db.updateJobFenced(
          lease.jobId,
          { workerId: lease.workerId, fencingToken: lease.fencingToken },
          patch,
        );
      } catch (persistError) {
        throw new QueuePersistenceError("fail", persistError);
      }
      if (!updated) throw new Error("stale_lease");
      if (timedOut) {
        await this.addEvent(lease.jobId, "error", "Job excedeu o tempo limite");
      } else if (state === "retrying") {
        await this.addEvent(lease.jobId, "warn", `Job falhou; nova tentativa agendada: ${message}`, { code, attempts, maxAttempts });
      } else {
        await this.addEvent(lease.jobId, "error", `Job falhou: ${message}`, { code });
        this.#logger?.warn(`Job ${lease.jobId} (${row.kind}) falhou: ${message}`);
      }
      if (timedOut) this.#telemetry?.increment("creative.jobs.timed_out", 1);
      else if (state === "retrying") this.#telemetry?.increment("creative.jobs.retrying", 1);
      else this.#telemetry?.increment("creative.jobs.failed", 1);
      return { state, attempts };
    } finally {
      this.#cleanup(lease.jobId, { workerId: lease.workerId, fencingToken: lease.fencingToken });
    }
  }

  async markCanceled(lease: JobLease, reason?: string, options?: { now?: number; force?: boolean }): Promise<boolean> {
    try {
      const now = options?.now !== undefined ? new Date(options.now).toISOString() : nowIso();
      let updated: boolean;
      try {
        updated = await this.#db.updateJobFenced(
          lease.jobId,
          { workerId: lease.workerId, fencingToken: lease.fencingToken },
          {
            status: "canceled",
            cancelRequested: true,
            finishedAt: now,
            updatedAt: now,
            error: "Cancelado pelo usuário",
            errorCode: "job_canceled",
            progressLabel: "Cancelado",
            leaseOwner: null,
            leaseExpiresAt: null,
            runAfter: null,
          },
          { requireCancelRequested: options?.force !== true },
        );
      } catch (error) {
        throw new QueuePersistenceError("markCanceled", error);
      }
      if (!updated) return false;
      await this.addEvent(lease.jobId, "info", reason === "canceled_by_request" ? "Job cancelado" : "Job cancelado (sem execução ativa neste worker)");
      this.#telemetry?.increment("creative.jobs.canceled", 1);
      return true;
    } finally {
      this.#cleanup(lease.jobId, { workerId: lease.workerId, fencingToken: lease.fencingToken });
    }
  }

  async markUnknown(lease: JobLease, reason?: string, options?: { now?: number }): Promise<boolean> {
    try {
      const now = options?.now !== undefined ? new Date(options.now).toISOString() : nowIso();
      const message = reason ?? "outcome_unknown";
      let updated: boolean;
      try {
        updated = await this.#db.updateJobFenced(
          lease.jobId,
          { workerId: lease.workerId, fencingToken: lease.fencingToken },
          {
            status: "unknown",
            finishedAt: null,
            updatedAt: now,
            error: message.slice(0, 4000),
            errorCode: "outcome_unknown",
            progressLabel: "Resultado incerto — requer reconciliação",
            leaseOwner: null,
            leaseExpiresAt: null,
            runAfter: null,
          },
        );
      } catch (error) {
        throw new QueuePersistenceError("markUnknown", error);
      }
      if (!updated) return false;
      await this.addEvent(lease.jobId, "error", `Resultado incerto: ${message}`, { code: "outcome_unknown" });
      this.#telemetry?.increment("creative.jobs.unknown", 1);
      return true;
    } finally {
      this.#cleanup(lease.jobId, { workerId: lease.workerId, fencingToken: lease.fencingToken });
    }
  }

  /** Reconciles jobs whose lease expired/was abandoned. Never auto-retries. */
  async recoverExpiredLeases(nowMs = Date.now()): Promise<JobRow[]> {
    const now = new Date(nowMs).toISOString();
    const recovered = await this.#db.recoverExpiredJobLeases(now);
    for (const job of recovered) {
      if (job.status === "canceled") {
        await this.addEvent(job.id, "info", "Job cancelado após expiração do lease");
        this.#telemetry?.increment("creative.jobs.canceled", 1);
      } else {
        await this.addEvent(job.id, "error", "Lease expirado: resultado incerto encaminhado para reconciliação", {
          code: "outcome_unknown",
        });
        this.#telemetry?.increment("creative.jobs.lease_expired", 1);
      }
      this.#onJobChanged?.(job.id);
    }
    return recovered;
  }

  async resolveUnknown(
    jobId: string,
    resolution: JobReconcileResolution,
    result?: Record<string, unknown> | null,
    nowMs = Date.now(),
  ): Promise<JobRow | null> {
    const now = new Date(nowMs).toISOString();
    const row = await this.#db.reconcileJob(
      jobId,
      resolution,
      now,
      result === undefined ? undefined : (result as JobRow["result"]),
    );
    if (!row) return null;
    await this.addEvent(jobId, "info", `Job reconciliado: ${resolution}`, { resolution });
    this.#telemetry?.increment(`creative.jobs.reconciled_${resolution}`, 1);
    this.#onJobChanged?.(jobId);
    return row;
  }
}

export function executorMissingError(kind: string): CreativeError {
  return new CreativeError("executor_missing", `Executor não registrado para o tipo ${kind}`);
}
