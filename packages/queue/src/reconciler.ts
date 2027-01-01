/**
 * Reconciles jobs parked in `unknown` state after explicit provider checks.
 * Jobs without a resolver stay parked (never auto-retried). Failures in a
 * resolver are isolated per job and leave the job untouched for a next pass.
 */
import type { JobRecord } from "../../contracts/src/index.ts";
import type { LocalTelemetry } from "../../observability/src/index.ts";

export interface UnknownJobResolution {
  resolution: "succeeded" | "failed" | "retry";
  result?: unknown;
  reason?: string;
}

export type UnknownJobResolver = (job: JobRecord) => Promise<UnknownJobResolution | null>;

export interface UnknownJobQueueLike {
  listUnknown(limit?: number): Promise<JobRecord[]>;
  resolveUnknown(jobId: string, resolution: "succeeded" | "failed" | "retry", options?: { now?: number; result?: unknown }): Promise<JobRecord | null>;
}

export interface UnknownReconciliationReport {
  checked: number;
  resolved: number;
  skipped: number;
  failed: number;
  results: Array<{ jobId: string; outcome: "resolved" | "skipped" | "failed"; resolution?: UnknownJobResolution["resolution"]; error?: string }>;
}

export class UnknownJobReconciler {
  #queue: UnknownJobQueueLike;
  #resolve: UnknownJobResolver;
  #maxPerRun: number;
  #telemetry?: LocalTelemetry;

  constructor(options: { queue: UnknownJobQueueLike; resolve: UnknownJobResolver; maxPerRun?: number; telemetry?: LocalTelemetry }) {
    this.#queue = options.queue;
    this.#resolve = options.resolve;
    this.#maxPerRun = Math.max(1, Math.min(1000, Math.trunc(options.maxPerRun ?? 100)));
    this.#telemetry = options.telemetry;
  }

  async runOnce(options: { now?: number } = {}): Promise<UnknownReconciliationReport> {
    const jobs = await this.#queue.listUnknown(this.#maxPerRun);
    const report: UnknownReconciliationReport = { checked: jobs.length, resolved: 0, skipped: 0, failed: 0, results: [] };
    for (const job of jobs) {
      try {
        const resolution = await this.#resolve(job);
        if (!resolution) {
          report.skipped += 1;
          report.results.push({ jobId: job.id, outcome: "skipped" });
          this.#telemetry?.increment("reconciler.jobs.skipped", 1);
          continue;
        }
        const resolved = await this.#queue.resolveUnknown(job.id, resolution.resolution, {
          ...(options.now !== undefined ? { now: options.now } : {}),
          ...(resolution.result !== undefined ? { result: resolution.result } : {}),
        });
        if (!resolved) {
          report.skipped += 1;
          report.results.push({ jobId: job.id, outcome: "skipped" });
          continue;
        }
        report.resolved += 1;
        report.results.push({ jobId: job.id, outcome: "resolved", resolution: resolution.resolution });
        this.#telemetry?.increment("reconciler.jobs.resolved", 1);
        this.#telemetry?.increment(`reconciler.resolution.${resolution.resolution}`, 1);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        report.failed += 1;
        report.results.push({ jobId: job.id, outcome: "failed", error: message });
        this.#telemetry?.increment("reconciler.jobs.failed", 1);
        this.#telemetry?.log("warn", "Unknown job reconciliation failed", { jobId: job.id, error: message });
      }
    }
    return report;
  }
}
