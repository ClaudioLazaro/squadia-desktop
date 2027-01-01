import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_JOB_TIMEOUT_MS,
  MAX_JOB_TIMEOUT_MS,
  TERMINAL_JOB_STATUSES,
  type JobStatus,
} from "./constants.js";
import { CreativeError, errorCodeOf, errorMessageOf } from "./errors.js";
import { newId, nowIso, type DataLayout } from "./paths.js";
import type { CreativeDb, HostLogger, JobPatch, JobRow, JsonObject } from "./types.js";
import { creativeJobToContract } from "./job-contract.js";
import type { JobRecord } from "../../../../../packages/contracts/src/index.js";
import type { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { JobWorker, type JobExecutionContext as WorkerJobContext } from "../../../../../packages/queue/src/index.js";
import { CreativeWorkerQueue, executorMissingError } from "./creative-worker-queue.js";

export interface JobExecutionContext {
  job: JobRow;
  signal: AbortSignal;
  workDir: string;
  report(progress: number, label?: string): Promise<void>;
  log(level: "info" | "warn" | "error", message: string, data?: JsonObject): Promise<void>;
}

export type JobExecutor = (job: JobRow, ctx: JobExecutionContext) => Promise<JsonObject>;

export interface EnqueueJobInput {
  companyId: string;
  issueId?: string | null;
  projectId?: string | null;
  runId?: string | null;
  agentId?: string | null;
  toolName: string;
  kind: string;
  params: JsonObject;
  timeoutMs?: number;
  maxAttempts?: number;
}

export interface JobQueueOptions {
  db: CreativeDb;
  layout: DataLayout;
  executors: Map<string, JobExecutor>;
  concurrency?: number;
  logger?: HostLogger;
  pollIntervalMs?: number;
  /** Fallback polling interval when waiting for a job if no completion notification arrives. */
  waitFallbackMs?: number;
  telemetry?: LocalTelemetry;
  /** Optional shared resource lease; null means "no capacity now, retry later". */
  tryAcquireResource?: (job: JobRow) => { release(): void } | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Durable creative job queue. Execution, lease heartbeats, cancellation,
 * timeouts and telemetry are delegated to the shared @squadia/queue JobWorker
 * through CreativeWorkerQueue (legacy creative_jobs adapter), preserving the
 * result/status/event semantics of the previous in-process implementation.
 */
export class JobQueue {
  private readonly db: CreativeDb;
  private readonly layout: DataLayout;
  private readonly executors: Map<string, JobExecutor>;
  private readonly concurrency: number;
  private readonly logger?: HostLogger;
  private readonly pollIntervalMs: number;
  private readonly waitFallbackMs: number;
  private readonly telemetry?: LocalTelemetry;
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly workerAdapter: CreativeWorkerQueue;
  private readonly worker: JobWorker;
  private disposed = false;
  private pumpScheduled = false;
  private inFlight = 0;

  constructor(options: JobQueueOptions) {
    this.db = options.db;
    this.layout = options.layout;
    this.executors = options.executors;
    const requestedConcurrency = Number(options.concurrency ?? 2);
    this.concurrency = Number.isFinite(requestedConcurrency)
      ? Math.max(1, Math.min(Math.floor(requestedConcurrency), 8))
      : 2;
    this.logger = options.logger;
    this.pollIntervalMs = options.pollIntervalMs ?? 150;
    this.waitFallbackMs = Math.max(this.pollIntervalMs, options.waitFallbackMs ?? 1000);
    this.telemetry = options.telemetry;
    this.workerAdapter = new CreativeWorkerQueue({
      db: this.db,
      layout: this.layout,
      ...(this.logger ? { logger: this.logger } : {}),
      ...(this.telemetry ? { telemetry: this.telemetry } : {}),
      ...(options.tryAcquireResource ? { tryAcquireResource: options.tryAcquireResource } : {}),
      onJobChanged: (jobId) => this.notifyWaiters(jobId),
    });
    this.worker = new JobWorker({
      queue: this.workerAdapter,
      workerId: `creative-worker-${process.pid}-${newId()}`,
      queues: ["creative"],
      now: () => Date.now(),
      cancelPollMs: 40,
      ...(this.telemetry ? { telemetry: this.telemetry } : {}),
      jobTimeoutMsForJob: (job) => this.workerAdapter.timeoutMsForJob(job.id) ?? DEFAULT_JOB_TIMEOUT_MS,
      handler: (jobRecord, context) => this.executeLegacyJob(jobRecord, context),
    });
  }

  get activeCount(): number {
    return this.workerAdapter.activeCount;
  }

  dispose(): void {
    this.disposed = true;
    for (const jobId of [...this.waiters.keys()]) this.notifyWaiters(jobId);
  }

  private async updateJob(jobId: string, patch: JobPatch, notify = true): Promise<boolean> {
    const updated = await this.db.updateJob(jobId, patch).catch(() => false);
    if (notify) this.notifyWaiters(jobId);
    return updated;
  }

  private notifyWaiters(jobId: string): void {
    const set = this.waiters.get(jobId);
    if (!set) return;
    this.waiters.delete(jobId);
    for (const notify of [...set]) notify();
  }

  private async addEvent(
    jobId: string,
    level: "info" | "warn" | "error",
    message: string,
    data: JsonObject | null = null,
  ): Promise<void> {
    await this.workerAdapter.addEvent(jobId, level, message, data);
  }

  async recoverInterrupted(): Promise<{ requeued: number; failed: number; canceled: number }> {
    let requeued = 0;
    let failed = 0;
    let canceled = 0;
    const running = await this.db.listRunningJobs();
    for (const job of running) {
      if (this.workerAdapter.hasActive(job.id)) continue;
      const now = nowIso();
      if (job.cancelRequested) {
        await this.updateJob(job.id, {
          status: "canceled",
          finishedAt: now,
          updatedAt: now,
          errorCode: "job_canceled",
          error: "Cancelado pelo usuário",
        });
        await this.addEvent(job.id, "info", "Job cancelado durante recuperação de reinício");
        canceled += 1;
        continue;
      }
      if (job.attempts < job.maxAttempts) {
        await this.updateJob(job.id, {
          status: "queued",
          progress: 0,
          progressLabel: "Reenfileirado após reinício",
          startedAt: null,
          workDir: null,
          error: null,
          errorCode: null,
          updatedAt: now,
        });
        await this.addEvent(job.id, "warn", "Job interrompido por reinício do worker; reenfileirado", {
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
        });
        requeued += 1;
      } else {
        await this.updateJob(job.id, {
          status: "failed",
          finishedAt: now,
          updatedAt: now,
          error: "Interrompido por reinício do worker após esgotar tentativas",
          errorCode: "interrupted_by_restart",
        });
        await this.addEvent(job.id, "error", "Job falhou: interrompido por reinício após esgotar tentativas");
        failed += 1;
      }
    }
    // Queued jobs whose cancellation was requested while no worker was running.
    const queued = await this.db.listJobs({ statuses: ["queued"], limit: 200 });
    for (const job of queued) {
      if (!job.cancelRequested) continue;
      const now = nowIso();
      await this.updateJob(job.id, {
        status: "canceled",
        finishedAt: now,
        updatedAt: now,
        errorCode: "job_canceled",
        error: "Cancelado pelo usuário",
      });
      canceled += 1;
    }
    return { requeued, failed, canceled };
  }

  async enqueue(input: EnqueueJobInput): Promise<JobRow> {
    if (!this.executors.has(input.kind)) {
      throw new CreativeError("unknown_job_kind", `Tipo de job desconhecido: ${input.kind}`);
    }
    const now = nowIso();
    const timeoutMs = Math.max(1000, Math.min(input.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS, MAX_JOB_TIMEOUT_MS));
    const job: JobRow = {
      id: newId(),
      companyId: input.companyId,
      issueId: input.issueId ?? null,
      projectId: input.projectId ?? null,
      runId: input.runId ?? null,
      agentId: input.agentId ?? null,
      toolName: input.toolName,
      kind: input.kind,
      status: "queued",
      progress: 0,
      progressLabel: "Na fila",
      params: input.params,
      result: null,
      error: null,
      errorCode: null,
      attempts: 0,
      maxAttempts: Math.max(1, Math.min(input.maxAttempts ?? 2, 5)),
      timeoutMs,
      cancelRequested: false,
      workDir: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    };
    await this.db.insertJob(job);
    await this.addEvent(job.id, "info", "Job enfileirado", { kind: job.kind });
    this.telemetry?.increment("creative.jobs.enqueued", 1);
    this.telemetry?.gauge("creative.jobs.active", this.workerAdapter.activeCount);
    this.kick();
    return job;
  }

  /**
   * Lists legacy creative jobs projected into the unified @squadia/contracts
   * JobRecord vocabulary (read-only migration surface).
   */
  async listContractRecords(params: { statuses?: JobStatus[]; companyId?: string; limit?: number } = {}): Promise<JobRecord[]> {
    const jobs = await this.db.listJobs({
      ...(params.statuses ? { statuses: params.statuses } : {}),
      ...(params.companyId ? { companyId: params.companyId } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    });
    return jobs.map(creativeJobToContract);
  }

  async get(jobId: string): Promise<JobRow | null> {
    return this.db.getJob(jobId);
  }

  async wait(jobId: string, timeoutMs: number): Promise<JobRow> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    this.kick();
    let job = await this.db.getJob(jobId);
    if (!job) throw new CreativeError("job_not_found", `Job não encontrado: ${jobId}`);
    while (!TERMINAL_JOB_STATUSES.has(job.status) && Date.now() < deadline) {
      await this.waitForJobUpdate(jobId, Math.min(this.waitFallbackMs, Math.max(20, deadline - Date.now())));
      const next = await this.db.getJob(jobId);
      if (!next) break;
      job = next;
      if (!TERMINAL_JOB_STATUSES.has(job.status)) this.kick();
    }
    return job;
  }

  /**
   * Resolves on the next update notification for this job (progress/terminal)
   * or on a bounded fallback timer, reducing status polling while waiting.
   */
  private waitForJobUpdate(jobId: string, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.waiters.get(jobId);
        set?.delete(finish);
        if (set && set.size === 0) this.waiters.delete(jobId);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(1, timeoutMs));
      timer.unref?.();
      let set = this.waiters.get(jobId);
      if (!set) {
        set = new Set();
        this.waiters.set(jobId, set);
      }
      set.add(finish);
    });
  }

  async cancel(jobId: string): Promise<JobRow | null> {
    const job = await this.db.getJob(jobId);
    if (!job) return null;
    if (TERMINAL_JOB_STATUSES.has(job.status)) return job;
    const now = nowIso();
    const isActiveHere = this.workerAdapter.hasActive(jobId);
    if (job.status === "queued" && !isActiveHere) {
      await this.updateJob(jobId, {
        cancelRequested: true,
        status: "canceled",
        finishedAt: now,
        updatedAt: now,
        errorCode: "job_canceled",
        error: "Cancelado pelo usuário",
      });
      await this.addEvent(jobId, "info", "Job cancelado antes de iniciar");
      return this.db.getJob(jobId);
    }
    if (isActiveHere) {
      await this.updateJob(jobId, { cancelRequested: true, updatedAt: now });
      await this.addEvent(jobId, "info", "Cancelamento solicitado");
      return this.db.getJob(jobId);
    }
    await this.updateJob(jobId, {
      cancelRequested: true,
      status: "canceled",
      finishedAt: now,
      updatedAt: now,
      errorCode: "job_canceled",
      error: "Cancelado pelo usuário",
    });
    await this.addEvent(jobId, "info", "Job cancelado (sem execução ativa neste worker)");
    return this.db.getJob(jobId);
  }

  /** Request processing of queued jobs without blocking. */
  kick(): void {
    if (this.disposed || this.pumpScheduled) return;
    this.pumpScheduled = true;
    setImmediate(() => {
      this.pumpScheduled = false;
      void this.pump().catch((err) => {
        this.logger?.warn(`Falha no processador de jobs: ${errorMessageOf(err)}`);
      });
    });
  }

  private async pump(): Promise<void> {
    if (this.disposed) return;
    while (!this.disposed && this.inFlight < this.concurrency) {
      this.inFlight += 1;
      void this.worker.processOne()
        .then((outcome) => {
          if (outcome !== "idle" && !this.disposed) this.kick();
        })
        .catch((err) => {
          this.logger?.warn(`Falha no processador de jobs: ${errorMessageOf(err)}`);
        })
        .finally(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
          this.telemetry?.gauge("creative.jobs.active", this.workerAdapter.activeCount);
        });
    }
  }

  private async executeLegacyJob(record: JobRecord, context: WorkerJobContext): Promise<{ result?: JsonObject }> {
    const job = await this.db.getJob(record.id);
    if (!job) throw new CreativeError("job_not_found", `Job não encontrado: ${record.id}`);
    const executor = this.executors.get(job.kind);
    if (!executor) throw executorMissingError(job.kind);
    const workDir = job.workDir ?? path.join(this.layout.jobs, job.id, "work");
    const report = async (progress: number, label?: string) => {
      const clamped = Math.max(0, Math.min(100, Math.round(progress * 10) / 10));
      const patch: JobPatch = { progress: clamped, updatedAt: nowIso() };
      if (label !== undefined) patch.progressLabel = label.slice(0, 200);
      await this.updateJob(job.id, patch);
    };
    try {
      await report(1, "Iniciando");
      const result = await executor(job, {
        job,
        signal: context.signal,
        workDir,
        report,
        log: (level, message, data) => this.workerAdapter.addEvent(job.id, level, message, data ?? null),
      });
      if (context.signal.aborted) {
        const reason = String((context.signal.reason as Error | undefined)?.message ?? "");
        if (reason === "job_timeout") throw Object.assign(new Error("job_timeout"), { retryable: false });
        if (await this.workerAdapter.isCancelRequested(job.id)) throw new Error("canceled_by_request");
      }
      return { result };
    } catch (error) {
      this.workerAdapter.recordError(job.id, error);
      throw error;
    }
  }

  /** Wait until no local job is active and no queued job remains (tests/tools). */
  async drain(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    this.kick();
    while (Date.now() < deadline) {
      const queued = await this.db.listJobs({ statuses: ["queued"], limit: 5 });
      if (this.workerAdapter.activeCount === 0 && queued.length === 0) return;
      this.kick();
      await sleep(Math.min(50, Math.max(10, deadline - Date.now())));
    }
    throw new CreativeError("queue_drain_timeout", "Tempo esgotado aguardando a fila esvaziar");
  }
}
