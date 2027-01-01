/**
 * JobWorker — executes durable jobs with ResourceManager leases, persistent
 * lease heartbeats, cooperative cancellation, per-job timeouts and fenced
 * completion semantics. Handlers must be idempotent; completion is only
 * reported after the queue confirms the durable transition. A handler that
 * ignores AbortSignal can never record success after timeout/cancel/lease loss.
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
  fail(lease: JobLease, error: string, options?: { retryable?: boolean; timedOut?: boolean; errorCode?: string; now?: number }): Promise<{ state: UnifiedJobState; attempts: number }>;
  markCanceled(lease: JobLease, reason?: string, options?: { now?: number; force?: boolean }): Promise<boolean>;
  markUnknown(lease: JobLease, reason?: string, options?: { now?: number }): Promise<boolean>;
  /** Optional local cleanup hook called in finally (lease lost / persistence errors). */
  abandon?(lease: JobLease): void | Promise<void>;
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

export type JobProcessOutcome =
  | "processed"
  | "idle"
  | "retrying"
  | "dead_letter"
  | "failed"
  | "timed_out"
  | "canceled"
  | "lease_lost"
  | "no_resource"
  | "unknown"
  | "persistence_error";

/** Thrown by handlers when an external side effect may have happened but its outcome is unknown. */
export class UncertainJobOutcomeError extends Error {
  readonly outcomeUnknown = true;
  constructor(message = "outcome_unknown") {
    super(message);
    this.name = "UncertainJobOutcomeError";
  }
}

type HandlerRaceResult =
  | { kind: "resolved"; value: unknown }
  | { kind: "rejected"; error: unknown }
  | { kind: "aborted" };

function isOutcomeUnknown(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { outcomeUnknown?: unknown }).outcomeUnknown === true);
}

function isPersistentlyUnknownFailure(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { persistenceFailed?: unknown }).persistenceFailed === true);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    let outcome: JobProcessOutcome;
    try {
      outcome = await this.#processOne();
    } catch (error) {
      // Queue infrastructure failures must never surface as success/idle.
      this.#telemetry?.increment("worker.jobs.persistence_error", 1);
      this.#telemetry?.increment("worker.jobs.total", 1);
      this.#telemetry?.increment("worker.jobs.persistence_error_detail", 1);
      void error;
      return "persistence_error";
    }
    this.#telemetry?.increment("worker.jobs.total", 1);
    this.#telemetry?.increment(`worker.jobs.${outcome}`, 1);
    if (outcome !== "idle") this.#telemetry?.observe("worker.job.duration_ms", performance.now() - started);
    return outcome;
  }

  #nowOptions(): { now?: number } {
    return this.#now ? { now: this.#now() } : {};
  }

  #classifyQueueError(error: unknown): JobProcessOutcome {
    if (isPersistentlyUnknownFailure(error)) return "persistence_error";
    const message = errorMessage(error);
    if (message.includes("stale_lease") || message.includes("lease_lost")) return "lease_lost";
    return "persistence_error";
  }

  async #failJob(
    lease: JobLease,
    error: string,
    options: { retryable?: boolean; timedOut?: boolean; errorCode?: string } = {},
  ): Promise<JobProcessOutcome> {
    try {
      const failed = await this.#queue.fail(lease, error, { ...options, ...this.#nowOptions() });
      if (failed.state === "dead_letter") return "dead_letter";
      if (failed.state === "failed") return "failed";
      if (failed.state === "timed_out") return "timed_out";
      if (failed.state === "canceled") return "canceled";
      if (failed.state === "unknown") return "unknown";
      return "retrying";
    } catch (failError) {
      return this.#classifyQueueError(failError);
    }
  }

  async #cancelJob(lease: JobLease): Promise<JobProcessOutcome> {
    try {
      const canceled = await this.#queue.markCanceled(lease, "canceled_by_request", this.#nowOptions());
      return canceled ? "canceled" : "lease_lost";
    } catch (error) {
      return this.#classifyQueueError(error);
    }
  }

  async #parkUnknown(lease: JobLease, reason: string): Promise<JobProcessOutcome> {
    try {
      const parked = await this.#queue.markUnknown(lease, reason, this.#nowOptions());
      return parked ? "unknown" : "lease_lost";
    } catch (error) {
      return this.#classifyQueueError(error);
    }
  }

  async #isCancelRequested(jobId: string): Promise<boolean> {
    try {
      return await this.#queue.isCancelRequested(jobId);
    } catch {
      return false;
    }
  }

  /**
   * Races a handler against the abort signal so an executor that ignores
   * AbortSignal cannot keep the worker blocked forever nor commit late success.
   * Late settlements are observed only for telemetry (rejections are always
   * attached to avoid unhandled rejections).
   */
  #awaitHandler(job: JobRecord, lease: JobLease, controller: AbortController): Promise<HandlerRaceResult> {
    return new Promise<HandlerRaceResult>((resolve) => {
      let settled = false;
      const finish = (result: HandlerRaceResult) => {
        if (settled) return;
        settled = true;
        controller.signal.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => finish({ kind: "aborted" });
      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      controller.signal.addEventListener("abort", onAbort, { once: true });
      let handlerPromise: Promise<unknown>;
      try {
        handlerPromise = Promise.resolve(this.#handler(job, {
          signal: controller.signal,
          job,
          lease,
          isCancelRequested: () => this.#queue.isCancelRequested(job.id),
        }));
      } catch (error) {
        finish({ kind: "rejected", error });
        return;
      }
      handlerPromise.then(
        (value) => {
          if (!settled) finish({ kind: "resolved", value });
          else this.#telemetry?.increment("worker.handlers.late_success", 1);
        },
        (error) => {
          if (!settled) finish({ kind: "rejected", error });
          else this.#telemetry?.increment("worker.handlers.late_error", 1);
        },
      );
    });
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
        const failed = await this.#failJob(lease, `resource_unavailable:${kind}`, { retryable: true });
        if (failed === "dead_letter") return "dead_letter";
        if (failed === "persistence_error" || failed === "lease_lost") return failed;
        return "no_resource";
      }
    }

    const controller = new AbortController();
    let leaseLost = false;
    let timedOut = false;
    const markLeaseLost = (reason: string) => {
      if (controller.signal.aborted) {
        leaseLost = true;
        return;
      }
      leaseLost = true;
      controller.abort(new Error(reason));
    };
    const heartbeatTimer = setInterval(() => {
      const jump = this.#suspendDetector.check();
      if (jump.suspended) {
        this.#telemetry?.increment("worker.suspend.detected", 1);
        this.#telemetry?.observe("worker.suspend.jump_ms", jump.jumpMs);
      }
      void this.#queue.heartbeat(lease, this.#leaseMs, this.#nowOptions()).then((ok) => {
        if (!ok) markLeaseLost("lease_lost");
      }).catch((error) => {
        this.#telemetry?.increment("worker.lease.heartbeat_error", 1);
        void error;
        markLeaseLost("lease_heartbeat_failed");
      });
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

    let outcome: JobProcessOutcome;
    try {
      outcome = await (async (): Promise<JobProcessOutcome> => {
      const result = await this.#awaitHandler(job, lease, controller);
      const abortReason = controller.signal.aborted
        ? String((controller.signal.reason as Error | undefined)?.message ?? "")
        : "";
      if (leaseLost) return "lease_lost";

      // Uncertain outcome always wins over retry/timeout classification.
      if (result.kind === "rejected" && isOutcomeUnknown(result.error)) {
        return this.#parkUnknown(lease, errorMessage(result.error));
      }
      if (timedOut || abortReason === "job_timeout") {
        return this.#failJob(lease, "job_timeout", { retryable: false, timedOut: true });
      }
      if (abortReason === "canceled_by_request" || await this.#isCancelRequested(job.id)) {
        return this.#cancelJob(lease);
      }
      if (result.kind === "rejected") {
        const error = result.error;
        if (isPersistentlyUnknownFailure(error)) return "persistence_error";
        const message = errorMessage(error);
        const retryable = typeof (error as { retryable?: unknown })?.retryable === "boolean"
          ? Boolean((error as { retryable?: boolean }).retryable)
          : true;
        const errorCode = typeof (error as { code?: unknown })?.code === "string"
          ? String((error as { code: string }).code)
          : undefined;
        return this.#failJob(lease, message, { retryable, ...(errorCode ? { errorCode } : {}) });
      }
      if (result.kind === "aborted") {
        // Abort without a recognized reason: never assume success.
        return leaseLost ? "lease_lost" : this.#failJob(lease, abortReason || "aborted", { retryable: false });
      }

      const parsed = extractHandlerResult(result.value);
      let completed: boolean;
      try {
        completed = await this.#queue.complete(lease, {
          ...(parsed.result !== undefined ? { result: parsed.result } : {}),
          ...(parsed.outbox ? { outbox: parsed.outbox } : {}),
          ...this.#nowOptions(),
        });
      } catch (error) {
        if (isPersistentlyUnknownFailure(error)) return "persistence_error";
        const code = (error as { code?: unknown })?.code;
        if (code === "outbox_backpressure") {
          return this.#failJob(lease, errorMessage(error), { retryable: true });
        }
        if (code === "outbox_topic_required") {
          return this.#failJob(lease, errorMessage(error), { retryable: false });
        }
        return this.#classifyQueueError(error);
      }
      if (!completed) {
        // Completion was rejected (cancel requested, fencing/lease mismatch or
        // an ownership change). Re-check cancel so user cancellation wins.
        if (await this.#isCancelRequested(job.id)) return this.#cancelJob(lease);
        return "lease_lost";
      }
      return "processed";
      })();
    } finally {
      clearInterval(heartbeatTimer);
      clearInterval(cancelTimer);
      clearTimeout(timeoutTimer);
      try {
        await this.#queue.abandon?.(lease);
      } catch {
        // Local cleanup errors must not mask the durable outcome.
      }
      resourceLease?.release();
    }
    return outcome;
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
