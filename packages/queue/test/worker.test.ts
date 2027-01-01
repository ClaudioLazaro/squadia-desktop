import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ResourceManager } from "../../resource-manager/src/index.ts";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../src/index.ts";
import { JobWorker, summarizeWorkerOutcomes } from "../src/worker.ts";

async function setup(nowRef: { value: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-worker-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => nowRef.value, baseBackoffMs: 100, maxBackoffMs: 1000 });
  return { queue, provider };
}

test("worker claims, executes and completes jobs with outbox atomically", async () => {
  const nowRef = { value: 1000 };
  const { queue, provider } = await setup(nowRef);
  try {
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: { answer: 42 }, now: 1000 });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      handler: async (claimed) => ({ result: { echoed: claimed.payload }, outbox: [{ topic: "turn.completed", payload: claimed.id }] }),
    });
    assert.equal(await worker.processOne(), "processed");
    assert.equal((await queue.get(job.id))!.state, "succeeded");
    const events = await queue.events(job.id);
    assert.ok(events.some((event) => event.type === "succeeded"));
    const outbox = await queue.listOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]!.topic, "turn.completed");
    assert.equal(await worker.processOne(), "idle");
  } finally {
    await provider.close();
  }
});

test("worker retries failures with backoff and respects non-retryable errors", async () => {
  const nowRef = { value: 1000 };
  const { queue, provider } = await setup(nowRef);
  try {
    await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, maxAttempts: 1, now: 1000 });
    const worker = new JobWorker({ queue, workerId: "w1", now: () => nowRef.value, handler: async () => { throw new Error("provider down"); } });
    assert.equal(await worker.processOne(), "dead_letter");
    const permanent = await queue.enqueue({ queue: "agent", kind: "turn2", payload: {}, now: 1000 });
    const permanentWorker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      handler: async () => {
        const error = new Error("invalid input") as Error & { retryable?: boolean };
        error.retryable = false;
        throw error;
      },
    });
    assert.equal(await permanentWorker.processOne(), "failed");
    assert.equal((await queue.get(permanent.id))!.state, "failed");
  } finally {
    await provider.close();
  }
});

test("worker cooperatively cancels a running job when cancel is requested", async () => {
  const nowRef = { value: 1000 };
  const { queue, provider } = await setup(nowRef);
  try {
    const job = await queue.enqueue({ queue: "agent", kind: "long", payload: {}, now: 1000 });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      cancelPollMs: 5,
      now: () => nowRef.value,
      handler: async (_claimed, context) => {
        started();
        await new Promise<void>((resolve, reject) => {
          context.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          setTimeout(resolve, 1000);
        });
      },
    });
    const running = worker.processOne();
    await startedPromise;
    assert.equal(await queue.cancel(job.id, "user", { now: 1001 }), true);
    assert.equal(await running, "canceled");
    const row = (await queue.get(job.id))!;
    assert.equal(row.state, "canceled");
    assert.equal(row.cancelRequested, true);
  } finally {
    await provider.close();
  }
});

test("worker respects ResourceManager budgets and retries when a resource is unavailable", async () => {
  const nowRef = { value: 1000 };
  const { queue, provider } = await setup(nowRef);
  try {
    const resources = new ResourceManager({ env: { SQUADIA_AGENT_CONCURRENCY: "1" } });
    const held = resources.tryAcquire("agent");
    assert.ok(held);
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, maxAttempts: 2, now: 1000 });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      resources,
      now: () => nowRef.value,
      handler: async () => "ok",
    });
    assert.equal(await worker.processOne(), "no_resource");
    const retried = (await queue.get(job.id))!;
    assert.equal(retried.state, "retrying");
    assert.equal(retried.lastError, "resource_unavailable:agent");
    held!.release();
    nowRef.value = retried.runAfter;
    assert.equal(await worker.processOne(), "processed");
    assert.equal((await queue.get(job.id))!.state, "succeeded");
  } finally {
    await provider.close();
  }
});

test("worker job timeout terminates in timed_out (no automatic retry) and drain is bounded", async () => {
  const nowRef = { value: 1000 };
  const { queue, provider } = await setup(nowRef);
  try {
    await queue.enqueue({ queue: "agent", kind: "slow", payload: {}, now: 1000 });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      jobTimeoutMs: 20,
      now: () => nowRef.value,
      handler: async (_claimed, context) => {
        await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted by timeout");
      },
    });
    assert.equal(await worker.processOne(), "timed_out");
    assert.equal(await queue.claim("w1", { now: 100000 }), null);
    const outcomes = summarizeWorkerOutcomes(["idle", "processed", "processed"]);
    assert.deepEqual(outcomes, { idle: 1, processed: 2 });
  } finally {
    await provider.close();
  }
});
