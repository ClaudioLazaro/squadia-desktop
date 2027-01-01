import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalTelemetry } from "../../observability/src/index.ts";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../src/index.ts";
import { SqliteEventBus, SqliteOutboxDispatcher } from "../src/events.ts";
import { JobWorker, UncertainJobOutcomeError } from "../src/worker.ts";

test("worker parks uncertain external outcomes for reconciliation instead of retrying", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-unknown-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const nowRef = { value: 1000 };
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => nowRef.value });
  try {
    const job = await queue.enqueue({ queue: "external", kind: "publish", payload: {}, now: 1000 });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => nowRef.value,
      handler: async () => { throw new UncertainJobOutcomeError("provider timeout after request sent"); },
    });
    assert.equal(await worker.processOne(), "unknown");
    const parked = (await queue.get(job.id))!;
    assert.equal(parked.state, "unknown");
    assert.equal(parked.lastError, "provider timeout after request sent");
    assert.equal(await queue.claim("w2", { now: 9999 }), null);
    assert.equal((await queue.listUnknown()).length, 1);

    const retried = await queue.resolveUnknown(job.id, "retry", { now: 2000 });
    assert.equal(retried!.state, "retrying");
    assert.ok(retried!.runAfter > 2000);

    const second = await queue.enqueue({ queue: "external", kind: "publish2", payload: {}, now: 2500 });
    const worker2 = new JobWorker({
      queue,
      workerId: "w2",
      now: () => nowRef.value,
      handler: async () => { throw new UncertainJobOutcomeError(); },
    });
    nowRef.value = 2500;
    assert.equal(await worker2.processOne(), "unknown");
    assert.equal((await queue.get(second.id))!.state, "unknown");
    const done = await queue.resolveUnknown(second.id, "succeeded", { now: 2600, result: { providerId: "abc" } });
    assert.equal(done!.state, "succeeded");
    assert.equal(await queue.resolveUnknown(second.id, "failed"), null);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("outbox dispatcher publishes transactional outbox events to subscribers once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-events-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => 1000 });
  try {
    const bus = new SqliteEventBus({ provider, pollIntervalMs: 10 });
    const received: Array<{ type: string; companyId: string | null; payload: unknown }> = [];
    const unsubscribe = bus.subscribe("deliverable.created", (event) => {
      received.push({ type: event.type, companyId: event.companyId, payload: event.payload });
    });
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, companyId: "c1", now: 1000 });
    const claimed = await queue.claim("w1", { now: 1000 });
    await queue.complete({ jobId: job.id, workerId: "w1", fencingToken: claimed!.fencingToken, expiresAt: claimed!.leaseExpiresAt! }, {
      now: 1001,
      outbox: [
        { topic: "deliverable.created", payload: { id: "d1", companyId: "c1" } },
        { topic: "deliverable.created", payload: { id: "d2" } },
      ],
    });
    const dispatcher = new SqliteOutboxDispatcher({ queue, bus });
    const first = await dispatcher.dispatchOnce(1100);
    assert.equal(first.published, 2);
    const delivered = await bus.pollOnce();
    assert.equal(delivered, 2);
    assert.equal(received.length, 2);
    assert.equal(received[0]!.companyId, "c1");
    assert.deepEqual(received[0]!.payload, { id: "d1", companyId: "c1" });
    assert.equal((await queue.listOutbox()).length, 0);
    assert.equal((await dispatcher.dispatchOnce(1200)).published, 0);
    assert.equal(await bus.pollOnce(), 0);
    unsubscribe();
    bus.stop();
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("worker emits telemetry counters and duration histograms", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-worker-metrics-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => 1000 });
  try {
    await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const telemetry = new LocalTelemetry();
    const worker = new JobWorker({ queue, workerId: "w1", now: () => 1000, telemetry, handler: async () => "ok" });
    assert.equal(await worker.processOne(), "processed");
    assert.equal(await worker.processOne(), "idle");
    const snapshot = telemetry.snapshot();
    assert.equal(snapshot.counters["worker.jobs.total"], 2);
    assert.equal(snapshot.counters["worker.jobs.processed"], 1);
    assert.equal(snapshot.counters["worker.jobs.idle"], 1);
    assert.equal(snapshot.histograms["worker.job.duration_ms"]?.count, 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
