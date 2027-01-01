import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { JobWorker, UncertainJobOutcomeError } from "../../../../../packages/queue/src/index.js";
import { CreativeWorkerQueue, QueuePersistenceError } from "../src/creative-worker-queue.js";
import { CreativeError } from "../src/errors.js";
import { JobQueue, type JobExecutor } from "../src/job-queue.js";
import { layoutFor } from "../src/paths.js";
import type { ArtifactRow, JobClaimInput, JobPatch, JobRow } from "../src/types.js";
import { COMPANY_ID, MemoryCreativeDb } from "./helpers.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FaultyDb extends MemoryCreativeDb {
  failFencedStatus: string | null = null;
  failFencedAlways = false;
  failEvents = false;
  failRenew = false;

  override async updateJobFenced(
    id: string,
    guard: { workerId: string; fencingToken: number },
    patch: JobPatch,
    options: { requireNotCanceled?: boolean; requireCancelRequested?: boolean } = {},
  ): Promise<boolean> {
    if (this.failFencedAlways || (this.failFencedStatus && patch.status === this.failFencedStatus)) {
      throw new Error("injected_db_failure");
    }
    return super.updateJobFenced(id, guard, patch, options);
  }

  override async addJobEvent(event: Parameters<MemoryCreativeDb["addJobEvent"]>[0]): Promise<void> {
    if (this.failEvents) throw new Error("injected_event_db_failure");
    return super.addJobEvent(event);
  }

  override async renewJobLease(renewal: Parameters<MemoryCreativeDb["renewJobLease"]>[0]): Promise<boolean> {
    if (this.failRenew) throw new Error("injected_heartbeat_db_failure");
    return super.renewJobLease(renewal);
  }
}

function makeJob(overrides: Partial<JobRow> = {}): JobRow {
  const now = new Date().toISOString();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    companyId: COMPANY_ID,
    issueId: null,
    projectId: null,
    runId: null,
    agentId: null,
    toolName: "work",
    kind: "work",
    status: "queued",
    progress: 0,
    progressLabel: null,
    params: {},
    result: null,
    error: null,
    errorCode: null,
    attempts: 0,
    maxAttempts: 2,
    timeoutMs: 60_000,
    cancelRequested: false,
    workDir: null,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    updatedAt: now,
    leaseOwner: null,
    leaseExpiresAt: null,
    fencingToken: 0,
    priority: 0,
    runAfter: null,
    ...overrides,
  };
}

async function withDir<T>(prefix: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("creative queue integrity — no false success without durable confirmation", () => {
  it("never records success/events/metrics when completion persistence fails and releases resources", async () => {
    await withDir("creative-queue-dbfail-complete-", async (dir) => {
      const db = new FaultyDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob();
      await db.insertJob(job);
      let released = 0;
      const adapter = new CreativeWorkerQueue({
        db,
        layout: layoutFor(dir),
        telemetry,
        tryAcquireResource: () => ({ release: () => { released += 1; } }),
      });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        handler: async () => ({ result: { ok: true } }),
        telemetry,
      });
      db.failFencedStatus = "succeeded";
      const outcome = await worker.processOne();
      expect(outcome).toBe("persistence_error");
      expect((await db.getJob(job.id))?.status).toBe("running");
      expect((await db.getJob(job.id))?.result).toBeNull();
      expect(await db.listJobEvents(job.id)).toHaveLength(0);
      expect(telemetry.snapshot().counters["creative.jobs.succeeded"] ?? 0).toBe(0);
      expect(adapter.activeCount).toBe(0);
      expect(released).toBe(1);
      // The abandoned lease is later parked as unknown, never auto-retried.
      const recovered = await adapter.recoverExpiredLeases(Date.now() + 120_000);
      expect(recovered.map((row) => row.id)).toEqual([job.id]);
      expect((await db.getJob(job.id))?.status).toBe("unknown");
    });
  });

  it("rejects a direct complete on a failing database instead of returning true", async () => {
    await withDir("creative-queue-dbfail-direct-", async (dir) => {
      const db = new FaultyDb();
      const job = makeJob();
      await db.insertJob(job);
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir) });
      const claimed = await adapter.claim("w1", { now: 1000, leaseMs: 1000 });
      expect(claimed).not.toBeNull();
      db.failFencedAlways = true;
      await expect(adapter.complete({
        jobId: job.id,
        workerId: "w1",
        fencingToken: claimed!.fencingToken,
        expiresAt: claimed!.leaseExpiresAt!,
      }, { result: { ok: true } })).rejects.toBeInstanceOf(QueuePersistenceError);
      expect((await db.getJob(job.id))?.status).toBe("running");
      expect(await db.listJobEvents(job.id)).toHaveLength(0);
      expect(adapter.activeCount).toBe(0);
    });
  });

  it("keeps a durable completion successful even if post-commit event persistence fails", async () => {
    await withDir("creative-queue-eventfail-", async (dir) => {
      const db = new FaultyDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob();
      await db.insertJob(job);
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir), telemetry });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        handler: async () => ({ result: { ok: true } }),
        telemetry,
      });
      db.failEvents = true;
      expect(await worker.processOne()).toBe("processed");
      expect((await db.getJob(job.id))?.status).toBe("succeeded");
      expect(await db.listJobEvents(job.id)).toHaveLength(0);
      const counters = telemetry.snapshot().counters;
      expect(counters["creative.jobs.succeeded"]).toBe(1);
      expect(counters["creative.jobs.event_persist_failed"]).toBe(1);
    });
  });

  it("aborts without completion when a heartbeat persistence error happens", async () => {
    await withDir("creative-queue-heartbeatfail-", async (dir) => {
      const db = new FaultyDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ timeoutMs: 5_000 });
      await db.insertJob(job);
      let completed = false;
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir), telemetry });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        leaseMs: 30,
        heartbeatMs: 5,
        jobTimeoutMs: 5_000,
        telemetry,
        handler: async (_record, context) => {
          await new Promise<void>((resolve) => {
            context.signal.addEventListener("abort", () => resolve(), { once: true });
            setTimeout(resolve, 500);
          });
          completed = true;
          return { result: { shouldNeverPersist: true } };
        },
      });
      db.failRenew = true;
      expect(await worker.processOne()).toBe("lease_lost");
      expect((await db.getJob(job.id))?.status).toBe("running");
      expect((await db.getJob(job.id))?.result).toBeNull();
      expect(telemetry.snapshot().counters["creative.jobs.succeeded"] ?? 0).toBe(0);
      expect(adapter.activeCount).toBe(0);
      void completed;
    });
  });

  it("frees resources when failure persistence itself throws and never emits a failure metric", async () => {
    await withDir("creative-queue-dbfail-fail-", async (dir) => {
      const db = new FaultyDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ maxAttempts: 1 });
      await db.insertJob(job);
      let released = 0;
      const adapter = new CreativeWorkerQueue({
        db,
        layout: layoutFor(dir),
        telemetry,
        tryAcquireResource: () => ({ release: () => { released += 1; } }),
      });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        handler: async () => { throw new Error("executor boom"); },
        telemetry,
      });
      db.failFencedStatus = "failed";
      expect(await worker.processOne()).toBe("persistence_error");
      expect((await db.getJob(job.id))?.status).toBe("running");
      expect(await db.listJobEvents(job.id)).toHaveLength(0);
      expect(telemetry.snapshot().counters["creative.jobs.failed"] ?? 0).toBe(0);
      expect(adapter.activeCount).toBe(0);
      expect(released).toBe(1);
    });
  });
});

describe("creative queue fencing, leases and multi-worker ownership", () => {
  it("allows only one concurrent claimant and persists lease owner, expiry and monotonic fencing", async () => {
    await withDir("creative-queue-concurrent-", async (dir) => {
      const db = new MemoryCreativeDb();
      const job = makeJob();
      await db.insertJob(job);
      const layout = layoutFor(dir);
      const adapterA = new CreativeWorkerQueue({ db, layout });
      const adapterB = new CreativeWorkerQueue({ db, layout });
      const [a, b] = await Promise.all([
        adapterA.claim("worker-a", { now: 1000, leaseMs: 50 }),
        adapterB.claim("worker-b", { now: 1000, leaseMs: 50 }),
      ]);
      const claimed = a ?? b;
      expect([a, b].filter(Boolean)).toHaveLength(1);
      expect(claimed).not.toBeNull();
      const winner = a ? "worker-a" : "worker-b";
      expect(claimed!.fencingToken).toBe(1);
      expect(claimed!.leaseOwner).toBe(winner);
      expect(claimed!.leaseExpiresAt).toBe(1050);
      const row = (await db.getJob(job.id))!;
      expect(row.status).toBe("running");
      expect(row.leaseOwner).toBe(winner);
      expect(row.fencingToken).toBe(1);
      expect(row.leaseExpiresAt).toBe(new Date(1050).toISOString());
      expect(row.attempts).toBe(1);
      // A second claim by another worker is rejected while the lease is live.
      expect(await adapterB.claim("worker-b", { now: 1020, leaseMs: 50 })).toBeNull();
    });
  });

  it("fences stale workers across lease expiry and explicit reconciliation", async () => {
    await withDir("creative-queue-stale-", async (dir) => {
      const db = new MemoryCreativeDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ timeoutMs: 60_000 });
      await db.insertJob(job);
      const layout = layoutFor(dir);
      const adapterA = new CreativeWorkerQueue({ db, layout, telemetry });
      const adapterB = new CreativeWorkerQueue({ db, layout, telemetry });
      const claimedA = await adapterA.claim("worker-a", { now: 1000, leaseMs: 50 });
      expect(claimedA).not.toBeNull();
      const leaseA = { jobId: job.id, workerId: "worker-a", fencingToken: claimedA!.fencingToken, expiresAt: 1050 };
      expect(await adapterA.heartbeat(leaseA, 50, { now: 1010 })).toBe(true);
      expect((await db.getJob(job.id))?.leaseExpiresAt).toBe(new Date(1060).toISOString());
      // Expired lease is parked unknown, not automatically handed to another worker.
      const recovered = await adapterB.recoverExpiredLeases(1100);
      expect(recovered).toHaveLength(1);
      expect((await db.getJob(job.id))?.status).toBe("unknown");
      expect(await adapterA.heartbeat(leaseA, 50, { now: 1100 })).toBe(false);
      expect(await adapterA.complete(leaseA, { result: { stale: true }, now: 1100 })).toBe(false);
      await expect(adapterA.fail(leaseA, "late", { now: 1100 })).rejects.toThrow("stale_lease");
      expect(await adapterB.claim("worker-b", { now: 1100, leaseMs: 50 })).toBeNull();
      // Explicit reconciliation retry re-queues; new claim gets a higher fencing token.
      const requeued = await adapterB.resolveUnknown(job.id, "retry", undefined, 1100);
      expect(requeued?.status).toBe("queued");
      const claimedB = await adapterB.claim("worker-b", { now: 1200, leaseMs: 100 });
      expect(claimedB).not.toBeNull();
      expect(claimedB!.fencingToken).toBeGreaterThan(claimedA!.fencingToken);
      const leaseB = { jobId: job.id, workerId: "worker-b", fencingToken: claimedB!.fencingToken, expiresAt: 1300 };
      expect(await adapterA.complete(leaseA, { result: { stale: true }, now: 1250 })).toBe(false);
      expect(await adapterB.complete(leaseB, { result: { ok: true }, now: 1250 })).toBe(true);
      const finished = (await db.getJob(job.id))!;
      expect(finished.status).toBe("succeeded");
      expect(finished.result).toEqual({ ok: true });
      expect(finished.fencingToken).toBe(2);
      expect(finished.leaseOwner).toBeNull();
      expect(finished.leaseExpiresAt).toBeNull();
    });
  });

  it("rejects completion/cancel from a different worker or fencing token", async () => {
    await withDir("creative-queue-guard-", async (dir) => {
      const db = new MemoryCreativeDb();
      const job = makeJob();
      await db.insertJob(job);
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir) });
      const claimed = await adapter.claim("worker-a", { now: 1000, leaseMs: 1000 });
      const wrongWorker = { jobId: job.id, workerId: "worker-b", fencingToken: claimed!.fencingToken, expiresAt: 2000 };
      const wrongToken = { jobId: job.id, workerId: "worker-a", fencingToken: claimed!.fencingToken + 1, expiresAt: 2000 };
      expect(await adapter.complete(wrongWorker, { result: { bad: true }, now: 1100 })).toBe(false);
      expect(await adapter.complete(wrongToken, { result: { bad: true }, now: 1100 })).toBe(false);
      expect(await adapter.markUnknown(wrongWorker, "x", { now: 1100 })).toBe(false);
      expect(await adapter.markCanceled(wrongWorker, "x", { now: 1100 })).toBe(false);
      await expect(adapter.fail(wrongToken, "x", { now: 1100 })).rejects.toThrow("stale_lease");
      expect((await db.getJob(job.id))?.status).toBe("running");
    });
  });
});

describe("creative queue timeout, cancellation, retry classification and unknown", () => {
  it("does not wait forever or succeed for an executor that ignores AbortSignal (timeout)", async () => {
    await withDir("creative-queue-ignore-timeout-", async (dir) => {
      const db = new MemoryCreativeDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ timeoutMs: 30 });
      await db.insertJob(job);
      let released = 0;
      const adapter = new CreativeWorkerQueue({
        db,
        layout: layoutFor(dir),
        telemetry,
        tryAcquireResource: () => ({ release: () => { released += 1; } }),
      });
      let started = false;
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        jobTimeoutMsForJob: () => adapter.timeoutMsForJob(job.id) ?? 30,
        telemetry,
        handler: async () => {
          started = true;
          await sleep(300);
          return { result: { ok: true } };
        },
      });
      const begin = performance.now();
      const outcome = await worker.processOne();
      const elapsed = performance.now() - begin;
      expect(started).toBe(true);
      expect(outcome).toBe("timed_out");
      expect(elapsed).toBeLessThan(250);
      expect((await db.getJob(job.id))?.status).toBe("timed_out");
      expect((await db.getJob(job.id))?.errorCode).toBe("job_timeout");
      expect(adapter.activeCount).toBe(0);
      expect(released).toBe(1);
      await sleep(350);
      // Late success from the abandoned executor must not overwrite timed_out.
      const after = (await db.getJob(job.id))!;
      expect(after.status).toBe("timed_out");
      expect(after.result).toBeNull();
      expect(telemetry.snapshot().counters["creative.jobs.succeeded"] ?? 0).toBe(0);
      expect(telemetry.snapshot().counters["worker.handlers.late_success"] ?? 0).toBe(1);
    });
  });

  it("cancels promptly even when the executor ignores AbortSignal and never records late success", async () => {
    await withDir("creative-queue-ignore-cancel-", async (dir) => {
      const db = new MemoryCreativeDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ timeoutMs: 5_000 });
      await db.insertJob(job);
      let released = 0;
      const adapter = new CreativeWorkerQueue({
        db,
        layout: layoutFor(dir),
        telemetry,
        tryAcquireResource: () => ({ release: () => { released += 1; } }),
      });
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => { started = resolve; });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        cancelPollMs: 5,
        jobTimeoutMs: 5_000,
        telemetry,
        handler: async () => {
          started();
          await sleep(250);
          return { result: { late: true } };
        },
      });
      const running = worker.processOne();
      await startedPromise;
      await db.requestJobCancel(job.id, new Date().toISOString());
      const outcome = await running;
      expect(outcome).toBe("canceled");
      const canceled = (await db.getJob(job.id))!;
      expect(canceled.status).toBe("canceled");
      expect(canceled.cancelRequested).toBe(true);
      expect(adapter.activeCount).toBe(0);
      expect(released).toBe(1);
      await sleep(300);
      expect((await db.getJob(job.id))?.status).toBe("canceled");
      expect(telemetry.snapshot().counters["creative.jobs.succeeded"] ?? 0).toBe(0);
    });
  });

  it("cannot complete a job after cancellation was requested (guarded transition)", async () => {
    await withDir("creative-queue-cancel-race-", async (dir) => {
      const db = new MemoryCreativeDb();
      const job = makeJob();
      await db.insertJob(job);
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir) });
      const claimed = await adapter.claim("w1", { now: 1000, leaseMs: 1000 });
      const lease = { jobId: job.id, workerId: "w1", fencingToken: claimed!.fencingToken, expiresAt: 2000 };
      await db.requestJobCancel(job.id, new Date().toISOString());
      expect(await adapter.complete(lease, { result: { ok: true }, now: 1200 })).toBe(false);
      expect((await db.getJob(job.id))?.status).toBe("running");
      expect(await adapter.markCanceled(lease, "canceled_by_request", { now: 1200 })).toBe(true);
      expect((await db.getJob(job.id))?.status).toBe("canceled");
    });
  });

  it("classifies permanent errors as immediate terminal failures and transient errors inside bounded retries", async () => {
    await withDir("creative-queue-classify-", async (dir) => {
      const layout = layoutFor(dir);
      const permanentDb = new MemoryCreativeDb();
      const permanentJob = makeJob({ id: "22222222-2222-4222-8222-222222222222", maxAttempts: 3 });
      await permanentDb.insertJob(permanentJob);
      const permanentAdapter = new CreativeWorkerQueue({ db: permanentDb, layout });
      const permanentWorker = new JobWorker({
        queue: permanentAdapter,
        workerId: "w1",
        handler: async () => { throw new CreativeError("authorization_required", "precisa autorização"); },
      });
      expect(await permanentWorker.processOne()).toBe("failed");
      const failedPermanent = (await permanentDb.getJob(permanentJob.id))!;
      expect(failedPermanent.status).toBe("failed");
      expect(failedPermanent.attempts).toBe(1);
      expect(failedPermanent.runAfter).toBeNull();
      expect(failedPermanent.errorCode).toBe("authorization_required");

      const transientDb = new MemoryCreativeDb();
      const transientJob = makeJob({ id: "33333333-3333-4333-8333-333333333333", maxAttempts: 2 });
      await transientDb.insertJob(transientJob);
      const transientAdapter = new CreativeWorkerQueue({ db: transientDb, layout });
      const transientWorker = new JobWorker({
        queue: transientAdapter,
        workerId: "w1",
        handler: async () => { throw new Error("temporary network failure"); },
      });
      expect(await transientWorker.processOne()).toBe("retrying");
      const retried = (await transientDb.getJob(transientJob.id))!;
      expect(retried.status).toBe("queued");
      expect(retried.attempts).toBe(1);
      expect(retried.errorCode).toBe("job_failed");
      expect(retried.runAfter).toBeTruthy();
      expect(await transientAdapter.claim("w1", { now: Date.now() })).toBeNull();
      const retryAt = Date.parse(retried.runAfter!);
      const transientWorkerLater = new JobWorker({
        queue: transientAdapter,
        workerId: "w1",
        now: () => retryAt + 1,
        handler: async () => { throw new Error("still failing"); },
      });
      expect(await transientWorkerLater.processOne()).toBe("dead_letter");
      const exhausted = (await transientDb.getJob(transientJob.id))!;
      expect(exhausted.status).toBe("failed");
      expect(exhausted.attempts).toBe(2);
    });
  });

  it("parks uncertain outcomes as unknown (precedence over retry) and only retries after reconciliation", async () => {
    await withDir("creative-queue-unknown-", async (dir) => {
      const db = new MemoryCreativeDb();
      const telemetry = new LocalTelemetry();
      const job = makeJob({ maxAttempts: 3 });
      await db.insertJob(job);
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir), telemetry });
      const worker = new JobWorker({
        queue: adapter,
        workerId: "w1",
        telemetry,
        handler: async () => {
          const error = new UncertainJobOutcomeError("provider accepted request but connection dropped") as UncertainJobOutcomeError & { retryable?: boolean };
          error.retryable = true;
          throw error;
        },
      });
      expect(await worker.processOne()).toBe("unknown");
      const parked = (await db.getJob(job.id))!;
      expect(parked.status).toBe("unknown");
      expect(parked.errorCode).toBe("outcome_unknown");
      expect(parked.runAfter).toBeNull();
      expect(telemetry.snapshot().counters["creative.jobs.attempts_retry"] ?? 0).toBe(0);
      expect(await adapter.claim("w2", { now: Date.now() + 120_000 })).toBeNull();
      const succeeded = await adapter.resolveUnknown(job.id, "succeeded", { providerId: "p1" });
      expect(succeeded?.status).toBe("succeeded");
      expect(succeeded?.result).toEqual({ providerId: "p1" });
    });
  });

  it("selects claim candidates in the database by priority and oldest-first (no newest-first starvation)", async () => {
    await withDir("creative-queue-fairness-", async (dir) => {
      const db = new MemoryCreativeDb();
      const base = Date.parse("2026-01-01T00:00:00.000Z");
      for (let index = 0; index < 40; index += 1) {
        const stamp = new Date(base + index * 1000).toISOString();
        await db.insertJob(makeJob({
          id: `job-${String(index).padStart(3, "0")}`,
          createdAt: stamp,
          updatedAt: stamp,
        }));
      }
      const adapter = new CreativeWorkerQueue({ db, layout: layoutFor(dir) });
      const first = await adapter.claim("w1", { now: base + 100_000, leaseMs: 1000 });
      expect(first?.id).toBe("job-000");
      const second = await adapter.claim("w1", { now: base + 100_000, leaseMs: 1000 });
      expect(second?.id).toBe("job-001");
      // Priority beats FIFO while both remain DB-ordered.
      const db2 = new MemoryCreativeDb();
      await db2.insertJob(makeJob({ id: "low", createdAt: "2026-01-01T00:00:00.000Z", priority: 0 }));
      await db2.insertJob(makeJob({ id: "high", createdAt: "2026-01-01T00:00:01.000Z", priority: 5 }));
      const adapter2 = new CreativeWorkerQueue({ db: db2, layout: layoutFor(dir) });
      expect((await adapter2.claim("w1", { now: base + 10_000 }))?.id).toBe("high");
      expect((await adapter2.claim("w1", { now: base + 10_000 }))?.id).toBe("low");
    });
  });
});

describe("creative queue artifact validation before completion", () => {
  it("fails the job before completion when a registered artifact is missing or tampered", async () => {
    await withDir("creative-queue-artifacts-", async (dir) => {
      const db = new MemoryCreativeDb();
      const telemetry = new LocalTelemetry();
      let releaseExecutor!: () => void;
      const gate = new Promise<void>((resolve) => { releaseExecutor = resolve; });
      const executors: Record<string, JobExecutor> = {
        bad_artifact: async () => {
          await gate;
          return { ok: true };
        },
      };
      const queue = new JobQueue({
        db,
        layout: layoutFor(dir),
        executors: new Map(Object.entries(executors)),
        concurrency: 1,
        telemetry,
        pollIntervalMs: 15,
      });
      try {
        const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "bad_artifact", kind: "bad_artifact", params: {} });
        for (let index = 0; index < 100; index += 1) {
          if ((await db.getJob(job.id))?.status === "running") break;
          await sleep(10);
        }
        const missingPath = path.join(dir, "does-not-exist.png");
        const artifact: ArtifactRow = {
          id: "44444444-4444-4444-8444-444444444444",
          companyId: COMPANY_ID,
          issueId: null,
          jobId: job.id,
          filename: "missing.png",
          slug: "missing",
          version: 1,
          contentType: "image/png",
          byteSize: 10,
          sha256: "0".repeat(64),
          filePath: missingPath,
          attachmentId: null,
          workProductId: null,
          reviewState: "unreviewed",
          metadata: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await db.insertArtifact(artifact);
        releaseExecutor();
        const finished = await queue.wait(job.id, 5000);
        expect(finished.status).toBe("failed");
        expect(finished.errorCode).toBe("artifact_integrity_failed");
        expect(finished.attempts).toBe(1);
        expect(telemetry.snapshot().counters["creative.jobs.succeeded"] ?? 0).toBe(0);

        // Tampered file with mismatching sha256 also fails before completion.
        await withDir("creative-queue-artifacts-tamper-", async (tamperDir) => {
          const db2 = new MemoryCreativeDb();
          let release2!: () => void;
          const gate2 = new Promise<void>((resolve) => { release2 = resolve; });
          const queue2 = new JobQueue({
            db: db2,
            layout: layoutFor(tamperDir),
            executors: new Map([["tamper", async () => { await gate2; return { ok: true }; }]]),
            concurrency: 1,
            pollIntervalMs: 15,
          });
          try {
            const job2 = await queue2.enqueue({ companyId: COMPANY_ID, toolName: "tamper", kind: "tamper", params: {} });
            for (let index = 0; index < 100; index += 1) {
              if ((await db2.getJob(job2.id))?.status === "running") break;
              await sleep(10);
            }
            const filePath = path.join(tamperDir, "tampered.bin");
            await writeFile(filePath, "tampered");
            const bytes = Buffer.from("expected");
            await db2.insertArtifact({
              id: "55555555-5555-4555-8555-555555555555",
              companyId: COMPANY_ID,
              issueId: null,
              jobId: job2.id,
              filename: "tampered.bin",
              slug: "tampered",
              version: 1,
              contentType: "application/octet-stream",
              byteSize: bytes.length,
              sha256: createHash("sha256").update(bytes).digest("hex"),
              filePath,
              attachmentId: null,
              workProductId: null,
              reviewState: "unreviewed",
              metadata: {},
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
            release2();
            const finished2 = await queue2.wait(job2.id, 5000);
            expect(finished2.status).toBe("failed");
            expect(finished2.errorCode).toBe("artifact_integrity_failed");
            expect(finished2.error).toContain("divergente");
          } finally {
            queue2.dispose();
          }
        });
      } finally {
        queue.dispose();
      }
    });
  });
});
