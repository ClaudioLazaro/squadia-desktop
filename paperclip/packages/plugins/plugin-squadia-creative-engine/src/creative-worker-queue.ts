/**
 * Adapter exposing the legacy creative_jobs table to the shared JobWorker as
 * a WorkerQueue. Claim/heartbeat/complete/fail/cancel/unknown semantics are
 * mapped onto the existing JobRow states without changing the schema, so the
 * unified worker can execute legacy jobs with parity (terminal failures and
 * timeouts included) and without duplicating effects.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { JobLease, JobRecord, UnifiedJobState } from "../../../../../packages/contracts/src/index.js";
import type { WorkerQueue } from "../../../../../packages/queue/src/index.js";
import type { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { creativeJobToContract } from "./job-contract.js";
import { CreativeError, errorCodeOf, errorMessageOf } from "./errors.js";
import { newId, nowIso, type DataLayout } from "./paths.js";
import type { CreativeDb, HostLogger, JobPatch, JobRow } from "./types.js";

interface ActiveClaim {
  row: JobRow;
  workerId: string;
  releaseResource?: () => void;
}

export interface CreativeWorkerQueueOptions {
  db: CreativeDb;
  layout: DataLayout;
  logger?: HostLogger;
  telemetry?: LocalTelemetry;
  tryAcquireResource?: (job: JobRow) => { release(): void } | null;
  onJobChanged?: (jobId: string) => void;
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
  readonly #errorCodes = new Map<string, string>();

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
    this.#errorCodes.set(jobId, errorCodeOf(error));
  }

  async addEvent(jobId: string, level: "info" | "warn" | "error", message: string, data: Record<string, unknown> | null = null): Promise<void> {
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
      this.#logger?.warn(`Falha ao registrar evento do job ${jobId}: ${errorMessageOf(err)}`);
    }
  }

  async updateJob(jobId: string, patch: JobPatch, notify = true): Promise<boolean> {
    const updated = await this.#db.updateJob(jobId, patch).catch(() => false);
    if (notify) this.#onJobChanged?.(jobId);
    return updated;
  }

  #cleanup(jobId: string): void {
    const claim = this.#active.get(jobId);
    this.#active.delete(jobId);
    this.#errorCodes.delete(jobId);
    try {
      claim?.releaseResource?.();
    } catch (err) {
      this.#logger?.warn(`Falha ao liberar recurso do job ${jobId}: ${errorMessageOf(err)}`);
    }
    this.#telemetry?.gauge("creative.jobs.active", this.#active.size);
    this.#onJobChanged?.(jobId);
  }

  async claim(workerId: string, options: { queues?: string[]; leaseMs?: number; now?: number; maxConcurrent?: number } = {}): Promise<JobRecord | null> {
    const nowMs = options.now ?? Date.now();
    const leaseMs = Math.max(1, options.leaseMs ?? 30_000);
    const queued = await this.#db.listJobs({ statuses: ["queued"], limit: 25 });
    const candidates = queued
      .filter((job) => !this.#active.has(job.id) && !this.#pending.has(job.id) && !job.cancelRequested)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    for (const candidate of candidates) {
      if (this.#pending.has(candidate.id)) continue;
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
        const startedAt = nowIso();
        const claimed = await this.#db.claimJob(candidate.id, startedAt, workDir);
        if (!claimed) {
          resource?.release();
          this.#pending.delete(candidate.id);
          continue;
        }
        this.#pending.delete(candidate.id);
        this.#active.set(claimed.id, {
          row: claimed,
          workerId,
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
          fencingToken: 1,
        };
      } catch (error) {
        this.#pending.delete(candidate.id);
        resource?.release();
        throw error;
      }
    }
    return null;
  }

  async heartbeat(lease: JobLease, _leaseMs?: number, _options?: { now?: number }): Promise<boolean> {
    const active = this.#active.get(lease.jobId);
    if (!active || active.workerId !== lease.workerId) return false;
    const row = await this.#db.getJob(lease.jobId);
    return row?.status === "running";
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    const row = await this.#db.getJob(jobId);
    return row?.cancelRequested === true;
  }

  async complete(lease: JobLease, result: { outbox?: Array<{ topic: string; payload: unknown }>; result?: unknown; now?: number } = {}): Promise<boolean> {
    const active = this.#active.get(lease.jobId);
    if (!active || active.workerId !== lease.workerId) return false;
    const now = nowIso();
    const patch: JobPatch = {
      status: "succeeded",
      finishedAt: now,
      updatedAt: now,
      progress: 100,
      progressLabel: "Concluído",
    };
    if (result.result !== undefined) {
      patch.result = (result.result && typeof result.result === "object" && !Array.isArray(result.result)
        ? result.result
        : { value: result.result }) as JobRow["result"];
    }
    await this.updateJob(lease.jobId, patch, false);
    await this.addEvent(lease.jobId, "info", "Job concluído");
    this.#telemetry?.increment("creative.jobs.succeeded", 1);
    this.#cleanup(lease.jobId);
    return true;
  }

  async fail(lease: JobLease, error: string, _options: { retryable?: boolean; now?: number } = {}): Promise<{ state: UnifiedJobState; attempts: number }> {
    const active = this.#active.get(lease.jobId);
    if (!active || active.workerId !== lease.workerId) throw new Error("stale_lease");
    const now = nowIso();
    const timedOut = error === "job_timeout";
    const code = timedOut ? "job_timeout" : (this.#errorCodes.get(lease.jobId) ?? (error === "executor_missing" ? "executor_missing" : "job_failed"));
    const message = timedOut ? `Tempo limite excedido (${active.row.timeoutMs} ms)` : error;
    const patch: JobPatch = {
      status: timedOut ? "timed_out" : "failed",
      finishedAt: now,
      updatedAt: now,
      error: message.slice(0, 4000),
      errorCode: code,
    };
    await this.updateJob(lease.jobId, patch, false);
    await this.addEvent(
      lease.jobId,
      "error",
      timedOut ? "Job excedeu o tempo limite" : `Job falhou: ${message}`,
      timedOut ? null : { code },
    );
    if (!timedOut) this.#logger?.warn(`Job ${lease.jobId} (${active.row.kind}) falhou: ${message}`);
    this.#telemetry?.increment(`creative.jobs.${timedOut ? "timed_out" : "failed"}`, 1);
    const attempts = active.row.attempts;
    this.#cleanup(lease.jobId);
    return { state: "failed", attempts };
  }

  async markCanceled(lease: JobLease, reason?: string, _options?: { now?: number; force?: boolean }): Promise<boolean> {
    const active = this.#active.get(lease.jobId);
    if (!active || active.workerId !== lease.workerId) return false;
    const now = nowIso();
    await this.updateJob(lease.jobId, {
      status: "canceled",
      cancelRequested: true,
      finishedAt: now,
      updatedAt: now,
      error: "Cancelado pelo usuário",
      errorCode: "job_canceled",
    }, false);
    await this.addEvent(lease.jobId, "info", reason === "canceled_by_request" ? "Job cancelado" : "Job cancelado (sem execução ativa neste worker)");
    this.#telemetry?.increment("creative.jobs.canceled", 1);
    this.#cleanup(lease.jobId);
    return true;
  }

  async markUnknown(lease: JobLease, reason?: string, _options?: { now?: number }): Promise<boolean> {
    const active = this.#active.get(lease.jobId);
    if (!active || active.workerId !== lease.workerId) return false;
    const now = nowIso();
    const message = reason ?? "outcome_unknown";
    await this.updateJob(lease.jobId, {
      status: "failed",
      finishedAt: now,
      updatedAt: now,
      error: message.slice(0, 4000),
      errorCode: "outcome_unknown",
    }, false);
    await this.addEvent(lease.jobId, "error", `Job falhou: ${message}`, { code: "outcome_unknown" });
    this.#telemetry?.increment("creative.jobs.failed", 1);
    this.#cleanup(lease.jobId);
    return true;
  }
}

export function executorMissingError(kind: string): CreativeError {
  return new CreativeError("executor_missing", `Executor não registrado para o tipo ${kind}`);
}
