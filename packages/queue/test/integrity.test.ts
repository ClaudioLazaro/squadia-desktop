import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ResourceManager } from "../../resource-manager/src/index.ts";
import { LocalTelemetry } from "../../observability/src/index.ts";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../src/index.ts";
import { JobWorker, UncertainJobOutcomeError } from "../src/worker.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function setup(options: { now?: () => number; file?: string } = {}) {
  const dir = options.file ? path.dirname(options.file) : fs.mkdtempSync(path.join(os.tmpdir(), "squadia-integrity-"));
  const file = options.file ?? path.join(dir, "queue.db");
  const provider = new SqliteDatabaseProvider(file);
  const queue = SqliteJobQueue.fromProvider(provider, {
    now: options.now ?? (() => Date.now()),
    baseBackoffMs: 50,
    maxBackoffMs: 200,
  });
  return { dir, file, provider, queue };
}

test("worker timeout is terminal for a handler that ignores AbortSignal and releases resources", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const resources = new ResourceManager({ env: { SQUADIA_AGENT_CONCURRENCY: "1" } });
    const job = await queue.enqueue({ queue: "agent", kind: "slow", payload: {}, now: nowRef.value });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      resources,
      jobTimeoutMs: 25,
      now: () => nowRef.value,
      telemetry,
      handler: async () => {
        await sleep(250);
        return { ok: true };
      },
    });
    const started = performance.now();
    const outcome = await worker.processOne();
    const elapsed = performance.now() - started;
    assert.equal(outcome, "timed_out");
    assert.ok(elapsed < 200, `worker should not wait for ignored AbortSignal (took ${elapsed}ms)`);
    assert.equal((await queue.get(job.id))!.state, "timed_out");
    // Resource lease released in finally.
    const reacquired = resources.tryAcquire("agent");
    assert.ok(reacquired);
    reacquired!.release();
    await sleep(300);
    const after = (await queue.get(job.id))!;
    assert.equal(after.state, "timed_out");
    assert.equal(after.lastError, "job_timeout");
    const events = await queue.events(job.id);
    assert.equal(events.some((event) => event.type === "succeeded"), false);
    const snapshot = telemetry.snapshot();
    assert.equal(snapshot.counters["worker.jobs.processed"] ?? 0, 0);
    assert.equal(snapshot.counters["worker.jobs.timed_out"], 1);
    assert.equal(snapshot.counters["worker.handlers.late_success"] ?? 0, 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("worker cancellation is prompt for a handler that ignores AbortSignal and late success is discarded", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const job = await queue.enqueue({ queue: "agent", kind: "long", payload: {}, now: nowRef.value });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      cancelPollMs: 5,
      jobTimeoutMs: 5000,
      now: () => nowRef.value,
      telemetry,
      handler: async () => {
        await sleep(200);
        return { ok: true };
      },
    });
    const running = worker.processOne();
    for (let index = 0; index < 50; index += 1) {
      if ((await queue.get(job.id))?.state === "running") break;
      await sleep(5);
    }
    assert.equal(await queue.cancel(job.id, "user", { now: nowRef.value }), true);
    const started = performance.now();
    const outcome = await running;
    assert.equal(outcome, "canceled");
    assert.ok(performance.now() - started < 150);
    assert.equal((await queue.get(job.id))!.state, "canceled");
    await sleep(230);
    const after = (await queue.get(job.id))!;
    assert.equal(after.state, "canceled");
    assert.match(String(after.lastError), /^canceled:/);
    assert.equal((await queue.events(job.id)).some((event) => event.type === "succeeded"), false);
    assert.equal(telemetry.snapshot().counters["worker.jobs.processed"] ?? 0, 0);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("completion persistence failure returns persistence_error, emits nothing and leaves lease abandoned", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: nowRef.value });
    const originalComplete = queue.complete.bind(queue);
    queue.complete = async () => {
      throw new Error("injected_complete_db_down");
    };
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      telemetry,
      handler: async () => ({ result: { ok: true }, outbox: [{ topic: "turn.completed", payload: {} }] }),
    });
    assert.equal(await worker.processOne(), "persistence_error");
    const row = (await queue.get(job.id))!;
    assert.equal(row.state, "running");
    assert.equal((await queue.listOutbox()).length, 0);
    assert.equal((await queue.events(job.id)).some((event) => event.type === "succeeded"), false);
    assert.equal(telemetry.snapshot().counters["worker.jobs.processed"] ?? 0, 0);
    assert.equal(telemetry.snapshot().counters["worker.jobs.persistence_error"], 1);
    // Abandoned lease is parked unknown, never auto-retried.
    assert.equal(await queue.recoverExpired({ now: nowRef.value + 60_000 }), 1);
    assert.equal((await queue.get(job.id))!.state, "unknown");
    assert.equal(await queue.claim("w2", { now: nowRef.value + 60_000 }), null);
    queue.complete = originalComplete;
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("failure persistence failure returns persistence_error and never emits failed/dead_letter events", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, maxAttempts: 1, now: nowRef.value });
    queue.fail = async () => {
      throw new Error("injected_fail_db_down");
    };
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      telemetry,
      handler: async () => { throw new Error("executor failed"); },
    });
    assert.equal(await worker.processOne(), "persistence_error");
    assert.equal((await queue.get(job.id))!.state, "running");
    const events = (await queue.events(job.id)).map((event) => event.type);
    assert.equal(events.includes("failed"), false);
    assert.equal(events.includes("dead_letter"), false);
    assert.equal(telemetry.snapshot().counters["worker.jobs.failed"] ?? 0, 0);
    assert.equal(telemetry.snapshot().counters["worker.jobs.persistence_error"], 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cancel persistence failure returns persistence_error and never reports canceled", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const job = await queue.enqueue({ queue: "agent", kind: "long", payload: {}, now: nowRef.value });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      cancelPollMs: 5,
      jobTimeoutMs: 5000,
      now: () => nowRef.value,
      telemetry,
      handler: async (_claimed, context) => {
        await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
        return { ok: true };
      },
    });
    queue.markCanceled = async () => {
      throw new Error("injected_cancel_db_down");
    };
    const running = worker.processOne();
    for (let index = 0; index < 50; index += 1) {
      if ((await queue.get(job.id))?.state === "running") break;
      await sleep(5);
    }
    assert.equal(await queue.cancel(job.id, "user", { now: nowRef.value }), true);
    assert.equal(await running, "persistence_error");
    const row = (await queue.get(job.id))!;
    assert.equal(row.state, "running");
    assert.equal(row.cancelRequested, true);
    assert.equal((await queue.events(job.id)).some((event) => event.type === "canceled"), false);
    assert.equal(telemetry.snapshot().counters["worker.jobs.canceled"] ?? 0, 0);
    assert.equal(telemetry.snapshot().counters["worker.jobs.persistence_error"], 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout persistence failure returns persistence_error and never reports timed_out", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const telemetry = new LocalTelemetry();
    const job = await queue.enqueue({ queue: "agent", kind: "slow", payload: {}, now: nowRef.value });
    queue.fail = async () => {
      throw new Error("injected_timeout_fail_db_down");
    };
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      jobTimeoutMs: 20,
      now: () => nowRef.value,
      telemetry,
      handler: async (_claimed, context) => {
        await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
        return { result: { ok: true } };
      },
    });
    assert.equal(await worker.processOne(), "persistence_error");
    assert.equal((await queue.get(job.id))!.state, "running");
    assert.equal((await queue.events(job.id)).some((event) => event.type === "timed_out"), false);
    assert.equal(telemetry.snapshot().counters["worker.jobs.timed_out"] ?? 0, 0);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("uncertain outcome has precedence over retryable=true and is never auto-repeated", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const job = await queue.enqueue({ queue: "external", kind: "publish", payload: {}, maxAttempts: 5, now: nowRef.value });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      handler: async () => {
        const error = new UncertainJobOutcomeError("provider accepted but connection dropped") as UncertainJobOutcomeError & { retryable?: boolean };
        error.retryable = true;
        throw error;
      },
    });
    assert.equal(await worker.processOne(), "unknown");
    const parked = (await queue.get(job.id))!;
    assert.equal(parked.state, "unknown");
    assert.equal(parked.attempts, 1);
    assert.equal(await queue.claim("w2", { now: nowRef.value + 100_000 }), null);
    const retried = await queue.resolveUnknown(job.id, "retry", { now: nowRef.value + 100_000 });
    assert.equal(retried!.state, "retrying");
    const claimed = await queue.claim("w2", { now: retried!.runAfter, leaseMs: 100 });
    assert.equal(claimed!.id, job.id);
    assert.ok(claimed!.fencingToken >= 2);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("completion is rejected after cancel_requested even when the handler returns success", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: nowRef.value });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      // Deliberately much larger than the handler so cancellation is only observed at commit.
      cancelPollMs: 60_000,
      now: () => nowRef.value,
      handler: async () => {
        await sleep(30);
        return { result: { ok: true } };
      },
    });
    const running = worker.processOne();
    for (let index = 0; index < 50; index += 1) {
      if ((await queue.get(job.id))?.state === "running") break;
      await sleep(2);
    }
    assert.equal(await queue.cancel(job.id, "user", { now: nowRef.value }), true);
    const outcome = await running;
    assert.equal(outcome, "canceled");
    const row = (await queue.get(job.id))!;
    assert.equal(row.state, "canceled");
    assert.equal((await queue.events(job.id)).some((event) => event.type === "succeeded"), false);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recovery surfaces database errors instead of silently swallowing them", async () => {
  const nowRef = { value: 1000 };
  const { provider, queue, dir } = await setup({ now: () => nowRef.value });
  try {
    await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: nowRef.value });
    await queue.claim("w1", { now: nowRef.value, leaseMs: 10 });
    await provider.close();
    await assert.rejects(() => queue.recoverExpired({ now: nowRef.value + 1000 }));
  } finally {
    try { await provider.close(); } catch { /* already closed */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("two queue handles on the same SQLite file process every job exactly once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-multiprocess-"));
  const file = path.join(dir, "queue.db");
  const providerA = new SqliteDatabaseProvider(file);
  const providerB = new SqliteDatabaseProvider(file);
  const now = () => Date.now();
  const queueA = SqliteJobQueue.fromProvider(providerA, { now });
  const queueB = SqliteJobQueue.fromProvider(providerB, { now });
  const processed = new Map<string, number>();
  try {
    const jobIds: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const job = await queueA.enqueue({ queue: "agent", kind: "work", payload: { index }, now: now() });
      jobIds.push(job.id);
    }
    const handler = async (claimed: { id: string }) => {
      processed.set(claimed.id, (processed.get(claimed.id) ?? 0) + 1);
      await sleep(2);
      return { result: { ok: true } };
    };
    const workerA = new JobWorker({ queue: queueA, workerId: "wa", now, handler, cancelPollMs: 2 });
    const workerB = new JobWorker({ queue: queueB, workerId: "wb", now, handler, cancelPollMs: 2 });
    let idleA = false;
    let idleB = false;
    const drain = async (worker: JobWorker) => {
      for (let iterations = 0; iterations < 200; iterations += 1) {
        const outcome = await worker.processOne();
        if (outcome === "idle") {
          const remaining = await queueA.metrics();
          if ((remaining.byState.queued ?? 0) === 0 && (remaining.byState.retrying ?? 0) === 0) return;
          await sleep(2);
        }
      }
      throw new Error("drain_timeout");
    };
    await Promise.all([drain(workerA), drain(workerB)]);
    void idleA; void idleB;
    for (const id of jobIds) {
      assert.equal((await queueA.get(id))!.state, "succeeded", `job ${id} should succeed`);
      assert.equal(processed.get(id), 1, `job ${id} must execute exactly once`);
    }
    const fencingValues = await Promise.all(jobIds.map(async (id) => (await queueA.get(id))!.fencingToken));
    assert.ok(fencingValues.every((token) => token === 1));
  } finally {
    await providerA.close().catch(() => undefined);
    await providerB.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
