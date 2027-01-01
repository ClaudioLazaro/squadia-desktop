import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CreativeError } from "../src/errors.js";
import { JobQueue, type JobExecutor } from "../src/job-queue.js";
import { LocalTelemetry } from "../../../../../packages/observability/src/index.js";
import { layoutFor } from "../src/paths.js";
import type { JobRow } from "../src/types.js";
import { MemoryCreativeDb, COMPANY_ID } from "./helpers.js";

async function makeQueue(options: {
  db?: MemoryCreativeDb;
  executors: Record<string, JobExecutor>;
  concurrency?: number;
}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "creative-queue-"));
  const db = options.db ?? new MemoryCreativeDb();
  const queue = new JobQueue({
    db,
    layout: layoutFor(dir),
    executors: new Map(Object.entries(options.executors)),
    concurrency: options.concurrency ?? 2,
    pollIntervalMs: 25,
  });
  return {
    dir,
    db,
    queue,
    cleanup: async () => {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("persistent job queue", () => {
  it("falls back to concurrency 2 when given NaN/undefined", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-queue-nan-"));
    const db = new MemoryCreativeDb();
    const queue = new JobQueue({
      db,
      layout: layoutFor(dir),
      executors: new Map([["work", async () => ({ ok: true })]]),
      concurrency: Number(undefined) as unknown as number,
      pollIntervalMs: 25,
    });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "work", kind: "work", params: {} });
      const finished = await queue.wait(job.id, 5000);
      expect(finished.status).toBe("succeeded");
    } finally {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs a job, tracks progress and persists result events", async () => {
    const { queue, db, cleanup } = await makeQueue({
      executors: {
        demo: async (_job, ctx) => {
          await ctx.report(40, "meio");
          await ctx.log("info", "etapa intermediária", { step: 1 });
          return { value: 42 };
        },
      },
    });
    try {
      const job = await queue.enqueue({
        companyId: COMPANY_ID,
        toolName: "demo_tool",
        kind: "demo",
        params: { a: 1 },
      });
      const finished = await queue.wait(job.id, 5000);
      expect(finished.status).toBe("succeeded");
      expect(finished.result).toEqual({ value: 42 });
      expect(finished.progress).toBe(100);
      const events = await db.listJobEvents(job.id);
      expect(events.some((e) => e.message.includes("etapa intermediária"))).toBe(true);
      expect(events.some((e) => e.message === "Job concluído")).toBe(true);
    } finally {
      await cleanup();
    }
  });

  it("marks executor errors as failed with code and message", async () => {
    const { queue, cleanup } = await makeQueue({
      executors: {
        bad: async () => {
          throw new CreativeError("authorization_required", "precisa autorização", { componentId: "piper" });
        },
      },
    });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "bad", kind: "bad", params: {} });
      const finished = await queue.wait(job.id, 5000);
      expect(finished.status).toBe("failed");
      expect(finished.errorCode).toBe("authorization_required");
      expect(finished.error).toContain("autorização");
    } finally {
      await cleanup();
    }
  });

  it("enforces timeouts and aborts the job signal", async () => {
    let aborted = false;
    const { queue, cleanup } = await makeQueue({
      executors: {
        slow: async (_job, ctx) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
          });
          await sleep(2500);
          return { ok: true };
        },
      },
    });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "slow", kind: "slow", params: {}, timeoutMs: 1000 });
      const finished = await queue.wait(job.id, 6000);
      expect(finished.status).toBe("timed_out");
      expect(finished.errorCode).toBe("job_timeout");
      expect(aborted).toBe(true);
    } finally {
      await cleanup();
    }
  });

  it("cancels running and queued jobs", async () => {
    const { queue, db, cleanup } = await makeQueue({
      concurrency: 1,
      executors: {
        blocker: async (_job, ctx) => {
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) resolve();
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          throw new CreativeError("job_canceled", "Cancelado pelo usuário");
        },
        never: async () => ({ ok: true }),
      },
    });
    try {
      const first = await queue.enqueue({ companyId: COMPANY_ID, toolName: "blocker", kind: "blocker", params: {} });
      for (let i = 0; i < 50; i += 1) {
        const row = await db.getJob(first.id);
        if (row?.status === "running") break;
        await sleep(20);
      }
      const queued = await queue.enqueue({ companyId: COMPANY_ID, toolName: "never", kind: "never", params: {} });
      const canceledQueued = await queue.cancel(queued.id);
      expect(canceledQueued?.status).toBe("canceled");
      const canceledFirst = await queue.cancel(first.id);
      expect(canceledFirst?.cancelRequested).toBe(true);
      const finished = await queue.wait(first.id, 5000);
      expect(finished.status).toBe("canceled");
    } finally {
      await cleanup();
    }
  });

  it("respects the concurrency limit", async () => {
    let active = 0;
    let maxActive = 0;
    const { queue, cleanup } = await makeQueue({
      concurrency: 1,
      executors: {
        work: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await sleep(80);
          active -= 1;
          return { ok: true };
        },
      },
    });
    try {
      const jobs = await Promise.all([0, 1, 2].map(() => queue.enqueue({ companyId: COMPANY_ID, toolName: "work", kind: "work", params: {} })));
      await queue.drain(8000);
      for (const job of jobs) {
        expect((await queue.get(job.id))?.status).toBe("succeeded");
      }
      expect(maxActive).toBe(1);
    } finally {
      await cleanup();
    }
  });

  it("respects the shared resource lease before claiming a job", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-queue-resource-"));
    const db = new MemoryCreativeDb();
    let allowed = false;
    let leases = 0;
    const releases: string[] = [];
    const queue = new JobQueue({
      db,
      layout: layoutFor(dir),
      executors: new Map([["render", async () => ({ ok: true })]]),
      concurrency: 2,
      pollIntervalMs: 20,
      tryAcquireResource: (job) => {
        if (!allowed) return null;
        leases += 1;
        return { release: () => releases.push(job.id) };
      },
    });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "render", kind: "render", params: {} });
      await sleep(80);
      expect((await db.getJob(job.id))?.status).toBe("queued");
      allowed = true;
      const finished = await queue.wait(job.id, 5000);
      expect(finished.status).toBe("succeeded");
      expect(leases).toBe(1);
      expect(releases).toEqual([job.id]);
    } finally {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("recovers interrupted running jobs after a restart", async () => {
    const db = new MemoryCreativeDb();
    const now = new Date().toISOString();
    const base: JobRow = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      companyId: COMPANY_ID,
      issueId: null,
      projectId: null,
      runId: null,
      agentId: null,
      toolName: "work",
      kind: "work",
      status: "running",
      progress: 55,
      progressLabel: "quase",
      params: {},
      result: null,
      error: null,
      errorCode: null,
      attempts: 1,
      maxAttempts: 2,
      timeoutMs: 60_000,
      cancelRequested: false,
      workDir: "/tmp/old",
      createdAt: now,
      startedAt: now,
      finishedAt: null,
      updatedAt: now,
    };
    await db.insertJob(base);
    const exhausted: JobRow = {
      ...base,
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      attempts: 2,
      maxAttempts: 2,
    };
    await db.insertJob(exhausted);
    const canceled: JobRow = {
      ...base,
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      status: "queued",
      cancelRequested: true,
    };
    await db.insertJob(canceled);
    const { queue, cleanup } = await makeQueue({
      db,
      executors: { work: async () => ({ recovered: true }) },
    });
    try {
      const result = await queue.recoverInterrupted();
      expect(result).toEqual({ unknown: 2, canceled: 1, skipped: 0 });
      // Abandoned/expired running jobs are never auto-requeued: outcome is uncertain.
      expect((await db.getJob(base.id))?.status).toBe("unknown");
      expect((await db.getJob(base.id))?.errorCode).toBe("outcome_unknown");
      expect((await db.getJob(exhausted.id))?.status).toBe("unknown");
      expect((await db.getJob(canceled.id))?.status).toBe("canceled");
      queue.kick();
      await sleep(80);
      expect((await db.getJob(base.id))?.status).toBe("unknown");
      // Explicit reconciliation is required before a retry.
      const requeued = await queue.reconcileUnknown(base.id, "retry");
      expect(requeued?.status).toBe("queued");
      const finished = await queue.wait(base.id, 5000);
      expect(finished.status).toBe("succeeded");
      expect(finished.attempts).toBe(2);
      expect(finished.result).toEqual({ recovered: true });
    } finally {
      await cleanup();
    }
  });
});

describe("job queue waiter notifications", () => {
  it("wakes waiters on job updates instead of polling at the fallback interval", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-queue-wait-"));
    const db = new MemoryCreativeDb();
    const queue = new JobQueue({
      db,
      layout: layoutFor(dir),
      executors: new Map<string, JobExecutor>([["slow", async (_job, ctx) => {
        await ctx.report(50, "metade");
        await sleep(25);
        return { done: true };
      }]]),
      pollIntervalMs: 25,
      waitFallbackMs: 5000,
    });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "slow", kind: "slow", params: {} });
      const started = Date.now();
      const finished = await queue.wait(job.id, 5000);
      const elapsed = Date.now() - started;
      expect(finished.status).toBe("succeeded");
      expect(elapsed).toBeLessThan(1000);
    } finally {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});


describe("queue contract projection", () => {
  it("lists contract records with unified states", async () => {
    const { queue, cleanup } = await makeQueue({
      executors: {
        ok: async () => ({ done: true }),
        fail: async () => { throw new CreativeError("boom", "falhou"); },
      },
    });
    try {
      const first = await queue.enqueue({ companyId: COMPANY_ID, toolName: "ok_tool", kind: "ok", params: { a: 1 } });
      await queue.wait(first.id, 5000);
      const second = await queue.enqueue({ companyId: COMPANY_ID, toolName: "fail_tool", kind: "fail", params: { b: 2 } });
      await queue.wait(second.id, 5000);
      const records = await queue.listContractRecords({ companyId: COMPANY_ID });
      expect(records).toHaveLength(2);
      const byId = new Map(records.map((record) => [record.id, record]));
      expect(byId.get(first.id)).toMatchObject({ queue: "creative", kind: "ok", state: "succeeded", payload: { a: 1 } });
      expect(byId.get(second.id)).toMatchObject({ kind: "fail", state: "failed", lastError: "falhou" });
    } finally {
      await cleanup();
    }
  });
});


describe("queue telemetry", () => {
  it("records enqueue/completion counters and active gauge via shared LocalTelemetry", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-queue-telemetry-"));
    const db = new MemoryCreativeDb();
    const telemetry = new LocalTelemetry();
    const queue = new JobQueue({ db, layout: layoutFor(dir), executors: new Map([["ok", async () => ({ ok: true })]]), telemetry, pollIntervalMs: 25 });
    try {
      const job = await queue.enqueue({ companyId: COMPANY_ID, toolName: "ok", kind: "ok", params: {} });
      await queue.wait(job.id, 5000);
      const snapshot = telemetry.snapshot();
      expect(snapshot.counters["creative.jobs.enqueued"]).toBe(1);
      expect(snapshot.counters["creative.jobs.succeeded"]).toBe(1);
      expect(snapshot.gauges["creative.jobs.active"]).toBe(0);
    } finally {
      queue.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
