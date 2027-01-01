import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { layoutFor } from "../src/paths.js";
import { CreativeError } from "../src/errors.js";
import { JobQueue } from "../src/job-queue.js";
import { CreativeWorkerQueue } from "../src/creative-worker-queue.js";
import type { JobRow } from "../src/types.js";
import { MemoryCreativeDb, COMPANY_ID } from "./helpers.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeQueue(executors: Record<string, (job: JobRow, ctx: any) => Promise<Record<string, unknown>>>, telemetry = new LocalTelemetry()) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "creative-worker-migration-"));
  const db = new MemoryCreativeDb();
  const queue = new JobQueue({
    db,
    layout: layoutFor(dir),
    executors: new Map(Object.entries(executors)) as never,
    telemetry,
    pollIntervalMs: 20,
  });
  return {
    dir,
    db,
    queue,
    telemetry,
    cleanup: async () => {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("legacy creative_jobs execution through the shared JobWorker", () => {
  it("executes legacy jobs with the shared worker and preserves result/error semantics", async () => {
    const { queue, db, telemetry, cleanup } = await makeQueue({
      ok: async (_job, ctx) => {
        await ctx.report(50, "meio");
        return { value: 42 };
      },
      bad: async () => {
        throw new CreativeError("authorization_required", "precisa autorização", { componentId: "piper" });
      },
    });
    try {
      const okJob = await queue.enqueue({ companyId: COMPANY_ID, toolName: "ok", kind: "ok", params: {} });
      const okFinished = await queue.wait(okJob.id, 5000);
      expect(okFinished.status).toBe("succeeded");
      expect(okFinished.result).toEqual({ value: 42 });
      expect((await db.listJobEvents(okJob.id)).some((event) => event.message === "Job concluído")).toBe(true);

      const badJob = await queue.enqueue({ companyId: COMPANY_ID, toolName: "bad", kind: "bad", params: {} });
      const badFinished = await queue.wait(badJob.id, 5000);
      expect(badFinished.status).toBe("failed");
      expect(badFinished.errorCode).toBe("authorization_required");
      expect(badFinished.error).toContain("autorização");

      await sleep(20);
      const snapshot = telemetry.snapshot();
      expect(snapshot.counters["worker.jobs.processed"] ?? 0).toBeGreaterThanOrEqual(1);
      expect(snapshot.counters["worker.jobs.failed"] ?? 0).toBeGreaterThanOrEqual(1);
      expect(snapshot.counters["creative.jobs.succeeded"] ?? 0).toBeGreaterThanOrEqual(1);
      expect(snapshot.counters["creative.jobs.failed"] ?? 0).toBeGreaterThanOrEqual(1);
      expect(snapshot.counters["creative.jobs.claimed"] ?? 0).toBeGreaterThanOrEqual(2);
      expect(queue.activeCount).toBe(0);
    } finally {
      await cleanup();
    }
  });

  it("maps worker timeouts and cancellations to the legacy terminal states", async () => {
    const { queue, cleanup } = await makeQueue({
      slow: async (_job, ctx) => {
        await sleep(1500);
        return { ok: true };
      },
      blocker: async (_job, ctx) => {
        await new Promise<void>((resolve) => {
          if (ctx.signal.aborted) resolve();
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new CreativeError("job_canceled", "Cancelado pelo usuário");
      },
    });
    try {
      const slow = await queue.enqueue({ companyId: COMPANY_ID, toolName: "slow", kind: "slow", params: {}, timeoutMs: 1000 });
      const slowFinished = await queue.wait(slow.id, 5000);
      expect(slowFinished.status).toBe("timed_out");
      expect(slowFinished.errorCode).toBe("job_timeout");
      expect(slowFinished.error).toContain("Tempo limite");

      const blocker = await queue.enqueue({ companyId: COMPANY_ID, toolName: "blocker", kind: "blocker", params: {} });
      for (let index = 0; index < 50; index += 1) {
        if ((await queue.get(blocker.id))?.status === "running") break;
        await sleep(20);
      }
      const requested = await queue.cancel(blocker.id);
      expect(requested?.cancelRequested).toBe(true);
      const canceled = await queue.wait(blocker.id, 5000);
      expect(canceled.status).toBe("canceled");
      expect(canceled.errorCode).toBe("job_canceled");
    } finally {
      await cleanup();
    }
  });

  it("rejects stale worker leases so a second worker cannot duplicate completion", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-worker-lease-"));
    const db = new MemoryCreativeDb();
    const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir) });
    const now = new Date().toISOString();
    const row: JobRow = {
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      companyId: COMPANY_ID,
      issueId: null, projectId: null, runId: null, agentId: null,
      toolName: "work", kind: "work", status: "queued", progress: 0, progressLabel: null,
      params: {}, result: null, error: null, errorCode: null,
      attempts: 0, maxAttempts: 2, timeoutMs: 5000, cancelRequested: false,
      workDir: null, createdAt: now, startedAt: null, finishedAt: null, updatedAt: now,
    };
    try {
      await db.insertJob(row);
      const claimed = await adapter.claim("worker-1", { now: 1000 });
      expect(claimed?.id).toBe(row.id);
      expect(adapter.hasActive(row.id)).toBe(true);
      const staleCompleted = await adapter.complete(
        { jobId: row.id, workerId: "worker-2", fencingToken: 1, expiresAt: 2000 },
        { result: { stolen: true } },
      );
      expect(staleCompleted).toBe(false);
      expect((await db.getJob(row.id))?.status).toBe("running");
      await expect(adapter.fail(
        { jobId: row.id, workerId: "worker-2", fencingToken: 1, expiresAt: 2000 },
        "stale failure",
      )).rejects.toThrow("stale_lease");
      const completed = await adapter.complete(
        { jobId: row.id, workerId: "worker-1", fencingToken: 1, expiresAt: 2000 },
        { result: { value: 7 } },
      );
      expect(completed).toBe(true);
      expect(await db.getJob(row.id)).toMatchObject({ status: "succeeded", result: { value: 7 } });
      expect(adapter.hasActive(row.id)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
