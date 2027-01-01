/**
 * JobWorker — executes durable jobs with ResourceManager leases, lease
 * heartbeats, cooperative cancellation, per-job timeouts and at-least-once
 * completion semantics. Handlers must be idempotent; completion is fenced so
 * a worker that lost its lease cannot commit results or outbox entries.
 */
import { ResourceManager, type ResourceKind } from "../../resource-manager/src/index.ts";
import type { LocalTelemetry } from "../../observability/src/index.ts";
import { SuspendDetector } from "./clock-jump.ts";
import type { JobLease, JobRecord, UnifiedJobState } from "../../contracts/src/index.ts";

export interface JobExecutionContext {
  signal: AbortSignal;
  job: JobRecord;
  lease: JobLease;
  isCancelRequested(): Promise<boolean>;
}

export interface JobHandlerResult {
  result?: unknown;
  outbox?: Array<{ topic: string; payload: unknown }>;
}

/** Minimal durable queue surface required by JobWorker. */
export interface WorkerQueue {
  claim(workerId: string, options?: { queues?: string[]; leaseMs?: number; now?: number; maxConcurrent?: number }): Promise<JobRecord | null>;
  heartbeat(lease: JobLease, leaseMs?: number, options?: { now?: number }): Promise<boolean>;
  isCancelRequested(jobId: string): Promise<boolean>;
  complete(lease: JobLease, result?: { outbox?: Array<{ topic: string; payload: unknown }>; result?: unknown; now?: number }): Promise<boolean>;
  fail(lease: JobLease, error: string, options?: { retryable?: boolean; now?: number }): Promise<{ state: UnifiedJobState; attempts: number }>;
  markCanceled(lease: JobLease, reason?: string, options?: { now?: number; force?: boolean }): Promise<boolean>;
  markUnknown(lease: JobLease, reason?: string, options?: { now?: number }): Promise<boolean>;
}

export interface JobWorkerOptions {
  queue: WorkerQueue;
  workerId: string;
  handler: (job: JobRecord, context: JobExecutionContext) => Promise<unknown | JobHandlerResult>;
  resources?: ResourceManager;
  queues?: string[];
  leaseMs?: number;
  heartbeatMs?: number;
  cancelPollMs?: number;
  jobTimeoutMs?: number;
  /** Per-job timeout override (used by adapters whose rows carry timeoutMs). */
  jobTimeoutMsForJob?: (job: JobRecord) => number;
  resourceWaitMs?: number;
  maxConcurrent?: number;
  resourceKindForJob?: (job: JobRecord) => ResourceKind;
  now?: () => number;
  telemetry?: LocalTelemetry;
  suspendThresholdMs?: number;
  suspendDetector?: SuspendDetector;
}

export type JobProcessOutcome = "processed" | "idle" | "retrying" | "dead_letter" | "failed" | "canceled" | "lease_lost" | "no_resource" | "unknown";

/** Thrown by handlers when an external side effect may have happened but its outcome is unknown. */
export class UncertainJobOutcomeError extends Error {
  readonly outcomeUnknown = true;
  constructor(message = "outcome_unknown") {
    super(message);
    this.name = "UncertainJobOutcomeError";
  }
}

function defaultResourceKind(job: JobRecord): ResourceKind {
  const kind = `${job.queue} ${job.kind}`.toLowerCase();
  if (/audio|voice|whisper|tts|transcri/.test(kind)) return "audio";
  if (/video|render|motion|three|3d|hyperframes|blender|landing\.(render|audit|screenshot)/.test(kind)) return "render";
  if (/download|component|install/.test(kind)) return "download";
  if (/creative|image|studio|landing/.test(kind)) return "creative";
  return "agent";
}

function extractHandlerResult(value: unknown): JobHandlerResult {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const hasOutbox = Array.isArray(record.outbox);
    const hasResult = "result" in record;
    if (hasOutbox || hasResult) {
      return {
        ...(hasResult ? { result: record.result } : {}),
        ...(hasOutbox ? { outbox: record.outbox as Array<{ topic: string; payload: unknown }> } : {}),
      };
    }
  }
  return value === undefined ? {} : { result: value };
}

export class JobWorker {
  #queue: WorkerQueue;
  #workerId: string;
  #handler: JobWorkerOptions["handler"];
  #resources?: ResourceManager;
  #queues?: string[];
  #leaseMs: number;
  #heartbeatMs: number;
  #cancelPollMs: number;
  #jobTimeoutMs: number;
  #jobTimeoutMsForJob?: (job: JobRecord) => number;
  #resourceWaitMs: number;
  #maxConcurrent?: number;
  #resourceKindForJob: (job: JobRecord) => ResourceKind;
  #now?: () => number;
  #telemetry?: LocalTelemetry;
  #suspendDetector: SuspendDetector;

  constructor(options: JobWorkerOptions) {
    if (!options.workerId) throw new Error("worker_id_required");
    this.#queue = options.queue;
    this.#workerId = options.workerId;
    this.#handler = options.handler;
    this.#resources = options.resources;
    this.#queues = options.queues;
    this.#leaseMs = options.leaseMs ?? 30_000;
    this.#heartbeatMs = options.heartbeatMs ?? Math.max(100, Math.floor(this.#leaseMs / 3));
    this.#cancelPollMs = options.cancelPollMs ?? 100;
    this.#jobTimeoutMs = options.jobTimeoutMs ?? 5 * 60_000;
    this.#jobTimeoutMsForJob = options.jobTimeoutMsForJob;
    this.#resourceWaitMs = options.resourceWaitMs ?? 0;
    this.#maxConcurrent = options.maxConcurrent;
    this.#resourceKindForJob = options.resourceKindForJob ?? defaultResourceKind;
    this.#now = options.now;
    this.#telemetry = options.telemetry;
    this.#suspendDetector = options.suspendDetector ?? new SuspendDetector({ thresholdMs: options.suspendThresholdMs ?? 5_000 });
  }

  async processOne(): Promise<JobProcessOutcome> {
    const started = performance.now();
    const outcome = await this.#processOne();
    this.#telemetry?.increment("worker.jobs.total", 1);
    this.#telemetry?.increment(`worker.jobs.${outcome}`, 1);
    if (outcome !== "idle") this.#telemetry?.observe("worker.job.duration_ms", performance.now() - started);
    return outcome;
  }

  async #processOne(): Promise<JobProcessOutcome> {
    const now = this.#now?.();
    const job = await this.#queue.claim(this.#workerId, {
      ...(this.#queues ? { queues: this.#queues } : {}),
      leaseMs: this.#leaseMs,
      ...(now !== undefined ? { now } : {}),
      ...(this.#maxConcurrent !== undefined ? { maxConcurrent: this.#maxConcurrent } : {}),
    });
    if (!job) return "idle";
    const lease: JobLease = {
      jobId: job.id,
      workerId: this.#workerId,
      fencingToken: job.fencingToken,
      expiresAt: job.leaseExpiresAt ?? (now ?? Date.now()) + this.#leaseMs,
    };
    const kind = this.#resourceKindForJob(job);
    let resourceLease = null;
    if (this.#resources) {
      resourceLease = this.#resourceWaitMs > 0
        ? await this.#resources.acquire(kind, { companyId: job.companyId, timeoutMs: this.#resourceWaitMs }).catch(() => null)
        : this.#resources.tryAcquire(kind, job.companyId);
      if (!resourceLease) {
        const failed = await this.#queue.fail(lease, `resource_unavailable:${kind}`, { retryable: true, ...(now !== undefined ? { now } : {}) });
        return failed.state === "dead_letter" ? "dead_letter" : "no_resource";
      }
    }

    const controller = new AbortController();
    let leaseLost = false;
    let timedOut = false;
    const heartbeatTimer = setInterval(() => {
      const jump = this.#suspendDetector.check();
      if (jump.suspended) {
        this.#telemetry?.increment("worker.suspend.detected", 1);
        this.#telemetry?.observe("worker.suspend.jump_ms", jump.jumpMs);
      }
      void this.#queue.heartbeat(lease, this.#leaseMs, this.#now ? { now: this.#now!() } : {}).then((ok) => {
        if (!ok && !controller.signal.aborted) {
          leaseLost = true;
          controller.abort(new Error("lease_lost"));
        }
      }).catch(() => undefined);
    }, this.#heartbeatMs);
    heartbeatTimer.unref?.();
    const cancelTimer = setInterval(() => {
      void this.#queue.isCancelRequested(job.id).then((canceled) => {
        if (canceled && !controller.signal.aborted) controller.abort(new Error("canceled_by_request"));
      }).catch(() => undefined);
    }, this.#cancelPollMs);
    cancelTimer.unref?.();
    const jobTimeoutMs = Math.max(1, this.#jobTimeoutMsForJob?.(job) ?? this.#jobTimeoutMs);
    const timeoutTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true;
        controller.abort(new Error("job_timeout"));
      }
    }, jobTimeoutMs);
    timeoutTimer.unref?.();

    try {
      const outcome = await this.#handler(job, {
        signal: controller.signal,
        job,
        lease,
        isCancelRequested: () => this.#queue.isCancelRequested(job.id),
      });
      if (leaseLost) return "lease_lost";
      const postAbortReason = controller.signal.aborted ? String((controller.signal.reason as Error | undefined)?.message ?? "") : "";
      if (timedOut || postAbortReason === "job_timeout") {
        const failed = await this.#queue.fail(lease, "job_timeout", { retryable: true, ...(this.#now ? { now: this.#now() } : {}) });
        return failed.state === "dead_letter" ? "dead_letter" : failed.state === "failed" ? "failed" : "retrying";
      }
      if (postAbortReason === "canceled_by_request" || (controller.signal.aborted && await this.#queue.isCancelRequested(job.id).catch(() => false))) {
        const canceled = await this.#queue.markCanceled(lease, "canceled_by_request", this.#now ? { now: this.#now() } : {});
        return canceled ? "canceled" : "lease_lost";
      }
      const parsed = extractHandlerResult(outcome);
      const completed = await this.#queue.complete(lease, {
        ...(parsed.result !== undefined ? { result: parsed.result } : {}),
        ...(parsed.outbox ? { outbox: parsed.outbox } : {}),
        ...(this.#now ? { now: this.#now() } : {}),
      });
      return completed ? "processed" : "lease_lost";
    } catch (error) {
      const abortReason = controller.signal.aborted ? String((controller.signal.reason as Error | undefined)?.message ?? "") : "";
      if (leaseLost) return "lease_lost";
      if (abortReason === "canceled_by_request" || (await this.#queue.isCancelRequested(job.id).catch(() => false))) {
        const canceled = await this.#queue.markCanceled(lease, "canceled_by_request", this.#now ? { now: this.#now() } : {});
        return canceled ? "canceled" : "lease_lost";
      }
      if (timedOut || abortReason === "job_timeout") {
        const failed = await this.#queue.fail(lease, "job_timeout", { retryable: true, ...(this.#now ? { now: this.#now() } : {}) });
        return failed.state === "dead_letter" ? "dead_letter" : failed.state === "failed" ? "failed" : "retrying";
      }
      const message = error instanceof Error ? error.message : String(error);
      if ((error as { outcomeUnknown?: unknown })?.outcomeUnknown === true) {
        const parked = await this.#queue.markUnknown(lease, message, this.#now ? { now: this.#now() } : {});
        return parked ? "unknown" : "lease_lost";
      }
      const retryable = typeof (error as { retryable?: unknown })?.retryable === "boolean" ? Boolean((error as { retryable?: boolean }).retryable) : true;
      const failed = await this.#queue.fail(lease, message, { retryable, ...(this.#now ? { now: this.#now() } : {}) }).catch(() => null);
      if (!failed) return "lease_lost";
      return failed.state === "dead_letter" ? "dead_letter" : failed.state === "failed" ? "failed" : "retrying";
    } finally {
      clearInterval(heartbeatTimer);
      clearInterval(cancelTimer);
      clearTimeout(timeoutTimer);
      resourceLease?.release();
    }
  }

  /** Drains currently available work up to a bound; never loops unboundedly. */
  async drain(maxIterations = 100): Promise<{ outcomes: JobProcessOutcome[]; processed: number }> {
    const outcomes: JobProcessOutcome[] = [];
    let processed = 0;
    for (let index = 0; index < maxIterations; index += 1) {
      const outcome = await this.processOne();
      outcomes.push(outcome);
      if (outcome === "idle") break;
      if (outcome === "processed") processed += 1;
    }
    return { outcomes, processed };
  }
}

export function summarizeWorkerOutcomes(outcomes: readonly JobProcessOutcome[]): Partial<Record<JobProcessOutcome, number>> {
  const summary: Partial<Record<JobProcessOutcome, number>> = {};
  for (const outcome of outcomes) summary[outcome] = (summary[outcome] ?? 0) + 1;
  return summary;
}

export type { UnifiedJobState };
