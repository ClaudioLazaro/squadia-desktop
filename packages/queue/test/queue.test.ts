import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue, computeBackoffMs } from "../src/index.ts";

async function openQueue(now = 1000): Promise<{ queue: SqliteJobQueue; provider: SqliteDatabaseProvider }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-queue-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => now, baseBackoffMs: 100, maxBackoffMs: 1000 });
  return { queue, provider };
}

test("enqueue is idempotent by key and preserves payload of the first request", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const first = await queue.enqueue({ queue: "agent", kind: "turn", payload: { x: 1 }, idempotencyKey: "key-1", now: 1000 });
    const duplicate = await queue.enqueue({ queue: "agent", kind: "turn", payload: { x: 2 }, idempotencyKey: "key-1", now: 1100 });
    assert.equal(duplicate.id, first.id);
    assert.deepEqual(duplicate.payload, { x: 1 });
    await assert.rejects(() => queue.enqueue({ queue: "agent", kind: "turn", payload: {}, idempotencyKey: "  ", now: 1200 }), /idempotency_key_empty/);
  } finally {
    await provider.close();
  }
});

test("schedules future jobs and claims by priority then FIFO", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const low = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, priority: 1, now: 1000 });
    const high = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, priority: 10, now: 1000 });
    const future = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, priority: 100, runAfter: 5000, now: 1000 });
    assert.equal(future.state, "scheduled");
    const first = await queue.claim("w1", { now: 1000 });
    assert.equal(first!.id, high.id);
    assert.equal(first!.attempts, 1);
    assert.equal(first!.state, "running");
    const second = await queue.claim("w1", { now: 1000 });
    assert.equal(second!.id, low.id);
    assert.equal(await queue.claim("w1", { now: 1000 }), null);
    const later = await queue.claim("w1", { now: 5000 });
    assert.equal(later!.id, future.id);
  } finally {
    await provider.close();
  }
});

test("expired leases are parked as unknown and stale workers are fenced after explicit reconciliation", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const job = await queue.claim("worker-a", { now: 1000, leaseMs: 100 });
    const leaseA = { jobId: job!.id, workerId: "worker-a", fencingToken: job!.fencingToken, expiresAt: job!.leaseExpiresAt! };
    assert.equal(await queue.heartbeat(leaseA, 100, { now: 1100 }), true);
    assert.equal(await queue.recoverExpired({ now: 1200 }), 1);
    assert.equal((await queue.get(job!.id))!.state, "unknown");
    // Expired lease is never auto-reclaimed: outcome may be uncertain.
    assert.equal(await queue.claim("worker-b", { now: 1200, leaseMs: 100 }), null);
    assert.equal(await queue.heartbeat(leaseA, 100, { now: 1250 }), false);
    assert.equal(await queue.complete(leaseA, { now: 1250 }), false);
    await assert.rejects(() => queue.fail(leaseA, "late", { now: 1250 }), /stale_lease/);
    // Explicit reconciliation retry enables a new claim with a higher fencing token.
    const retried = await queue.resolveUnknown(job!.id, "retry", { now: 1200 });
    assert.equal(retried!.state, "retrying");
    const jobB = await queue.claim("worker-b", { now: retried!.runAfter, leaseMs: 100 });
    assert.equal(jobB!.id, job!.id);
    assert.ok(jobB!.fencingToken > job!.fencingToken);
    const leaseB = { jobId: jobB!.id, workerId: "worker-b", fencingToken: jobB!.fencingToken, expiresAt: jobB!.leaseExpiresAt! };
    assert.equal(await queue.heartbeat(leaseA, 100, { now: 1250 }), false);
    assert.equal(await queue.complete(leaseA, { now: 1250 }), false);
    await assert.rejects(() => queue.fail(leaseA, "late", { now: 1250 }), /stale_lease/);
    assert.equal(await queue.complete(leaseB, { now: 1250 }), true);
    assert.equal((await queue.get(job!.id))!.state, "succeeded");
  } finally {
    await provider.close();
  }
});

test("retries with bounded backoff and dead-letters exhausted jobs", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const enqueued = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, maxAttempts: 2, now: 1000 });
    const first = await queue.claim("w1", { now: 1000, leaseMs: 10_000 });
    const lease1 = { jobId: first!.id, workerId: "w1", fencingToken: first!.fencingToken, expiresAt: first!.leaseExpiresAt! };
    const failed1 = await queue.fail(lease1, "transient", { now: 1000 });
    assert.equal(failed1.state, "retrying");
    assert.equal(failed1.attempts, 1);
    const retryRow = (await queue.get(enqueued.id))!;
    assert.ok(retryRow.runAfter > 1000);
    assert.equal(await queue.claim("w1", { now: 1000 }), null);
    const second = await queue.claim("w1", { now: retryRow.runAfter, leaseMs: 10_000 });
    const lease2 = { jobId: second!.id, workerId: "w1", fencingToken: second!.fencingToken, expiresAt: second!.leaseExpiresAt! };
    const failed2 = await queue.fail(lease2, "still broken", { now: retryRow.runAfter });
    assert.equal(failed2.state, "dead_letter");
    assert.equal((await queue.get(enqueued.id))!.state, "dead_letter");

    const permanent = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 2000 });
    const claimPermanent = await queue.claim("w1", { now: 2000 });
    const leasePermanent = { jobId: permanent.id, workerId: "w1", fencingToken: claimPermanent!.fencingToken, expiresAt: claimPermanent!.leaseExpiresAt! };
    // claim above may pick another queued job; pick the permanent job explicitly when needed.
    if (claimPermanent!.id !== permanent.id) {
      await queue.complete(leasePermanent, { now: 2000 });
      const retryClaim = await queue.claim("w1", { now: 2000 });
      assert.equal(retryClaim!.id, permanent.id);
      const leaseP = { jobId: permanent.id, workerId: "w1", fencingToken: retryClaim!.fencingToken, expiresAt: retryClaim!.leaseExpiresAt! };
      assert.equal((await queue.fail(leaseP, "bad input", { now: 2000, retryable: false })).state, "failed");
    } else {
      assert.equal((await queue.fail(leasePermanent, "bad input", { now: 2000, retryable: false })).state, "failed");
    }
    assert.ok(computeBackoffMs(1, "a", 100, 1000) >= 80 && computeBackoffMs(3, "a", 100, 1000) <= 1000);
  } finally {
    await provider.close();
  }
});

test("dependencies block claims until all parents succeed and then promote", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const parent = await queue.enqueue({ queue: "agent", kind: "research", payload: {}, now: 1000 });
    const child = await queue.enqueue({ queue: "agent", kind: "publish", payload: {}, dependsOn: [parent.id], now: 1000 });
    assert.equal(child.state, "waiting_dependency");
    assert.equal((await queue.claim("w1", { now: 1000 }))!.id, parent.id);
    assert.equal(await queue.claim("w2", { now: 1000 }), null);
    const lease = { jobId: parent.id, workerId: "w1", fencingToken: 1, expiresAt: 40_000 };
    assert.equal(await queue.complete(lease, { now: 1001 }), true);
    const promoted = (await queue.get(child.id))!;
    assert.equal(promoted.state, "queued");
    assert.equal((await queue.claim("w2", { now: 1002 }))!.id, child.id);
  } finally {
    await provider.close();
  }
});

test("cooperative cancellation marks running jobs and cancels queued jobs", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const queued = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    assert.equal(await queue.cancel(queued.id, "user", { now: 1001 }), true);
    assert.equal((await queue.get(queued.id))!.state, "canceled");
    assert.equal(await queue.cancel(queued.id, "again", { now: 1002 }), false);

    const running = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const claimed = await queue.claim("w1", { now: 1000 });
    assert.equal(claimed!.id, running.id);
    assert.equal(await queue.cancel(running.id, "stop", { now: 1001 }), true);
    const row = (await queue.get(running.id))!;
    assert.equal(row.state, "running");
    assert.equal(row.cancelRequested, true);
    assert.equal(await queue.isCancelRequested(running.id), true);
  } finally {
    await provider.close();
  }
});

test("recovers expired jobs as unknown (requires explicit reconciliation, even past max attempts)", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, maxAttempts: 1, now: 1000 });
    await queue.claim("w1", { now: 1000, leaseMs: 10 });
    assert.equal(await queue.recoverExpired({ now: 2000 }), 1);
    const row = (await queue.get(job.id))!;
    assert.equal(row.state, "unknown");
    assert.equal(row.lastError, "lease_expired");
    assert.equal(await queue.claim("w2", { now: 3000 }), null);
    assert.equal((await queue.resolveUnknown(job.id, "failed", { now: 3000 }))!.state, "failed");
  } finally {
    await provider.close();
  }
});

test("enforces per-company concurrency caps without starving other companies", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const a1 = await queue.enqueue({ id: "a1", queue: "creative", kind: "render", payload: {}, companyId: "c1", now: 1000 });
    const a2 = await queue.enqueue({ id: "a2", queue: "creative", kind: "render", payload: {}, companyId: "c1", now: 1000 });
    const b1 = await queue.enqueue({ id: "b1", queue: "creative", kind: "render", payload: {}, companyId: "c2", now: 1000 });
    const first = await queue.claim("w1", { now: 1000, maxConcurrent: 1 });
    assert.equal(first!.id, a1.id);
    const second = await queue.claim("w2", { now: 1000, maxConcurrent: 1 });
    assert.equal(second!.id, b1.id);
    assert.equal(await queue.claim("w3", { now: 1000, maxConcurrent: 1 }), null);
    await queue.complete({ jobId: first!.id, workerId: "w1", fencingToken: first!.fencingToken, expiresAt: first!.leaseExpiresAt! }, { now: 1001 });
    const third = await queue.claim("w3", { now: 1001, maxConcurrent: 1 });
    assert.equal(third!.id, a2.id);
  } finally {
    await provider.close();
  }
});

test("completion writes outbox records transactionally and stale workers write nothing", async () => {
  const { queue, provider } = await openQueue(1000);
  try {
    const job = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const claimed = await queue.claim("w1", { now: 1000, leaseMs: 100 });
    const lease = { jobId: job.id, workerId: "w1", fencingToken: claimed!.fencingToken, expiresAt: claimed!.leaseExpiresAt! };
    assert.equal(await queue.complete(lease, { now: 1001, outbox: [{ topic: "deliverable.created", payload: { id: "d1" } }] }), true);
    const outbox = await queue.listOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]!.topic, "deliverable.created");
    assert.deepEqual(outbox[0]!.payload, { id: "d1" });
    assert.equal(await queue.markOutboxPublished(outbox[0]!.id, 1002), true);
    assert.equal((await queue.listOutbox()).length, 0);

    const second = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 2000 });
    const claimed2 = await queue.claim("w1", { now: 2000, leaseMs: 10 });
    const staleLease = { jobId: second.id, workerId: "w1", fencingToken: claimed2!.fencingToken, expiresAt: claimed2!.leaseExpiresAt! };
    await queue.recoverExpired({ now: 3000 });
    assert.equal((await queue.get(second.id))!.state, "unknown");
    const retryRow = await queue.resolveUnknown(second.id, "retry", { now: 3000 });
    const claimedByB = await queue.claim("w2", { now: retryRow!.runAfter, leaseMs: 100 });
    assert.equal(claimedByB!.id, second.id);
    assert.equal(await queue.complete(staleLease, { now: 3001, outbox: [{ topic: "should.not", payload: {} }] }), false);
    assert.equal((await queue.listOutbox()).length, 0);
    const events = await queue.events(second.id);
    assert.ok(events.some((event) => event.type === "unknown"));
    assert.ok(events.some((event) => event.type === "reconciled_retry"));
    const stats = await queue.metrics();
    assert.equal(stats.byState.running, 1);
  } finally {
    await provider.close();
  }
});

test("bounds pending outbox growth and rejects completion with actionable backpressure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-outbox-backpressure-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => 1000, maxOutboxPending: 1 });
  try {
    const job1 = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const claim1 = await queue.claim("w1", { now: 1000 });
    const lease1 = { jobId: job1.id, workerId: "w1", fencingToken: claim1!.fencingToken, expiresAt: claim1!.leaseExpiresAt! };
    assert.equal(await queue.complete(lease1, { now: 1001, outbox: [{ topic: "t1", payload: {} }] }), true);

    const job2 = await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const claim2 = await queue.claim("w1", { now: 1000 });
    const lease2 = { jobId: job2.id, workerId: "w1", fencingToken: claim2!.fencingToken, expiresAt: claim2!.leaseExpiresAt! };
    await assert.rejects(
      () => queue.complete(lease2, { now: 1002, outbox: [{ topic: "t2", payload: {} }] }),
      (error: unknown) => (error as { code?: string }).code === "outbox_backpressure" && /limite 1/.test(String(error)),
    );
    assert.equal((await queue.get(job2.id))!.state, "running");
    assert.equal((await queue.listOutbox()).length, 1);

    // Publishing frees capacity; completing without new outbox also works.
    const pending = await queue.listOutbox();
    assert.equal(await queue.markOutboxPublished(pending[0]!.id, 1003), true);
    assert.equal(await queue.complete(lease2, { now: 1004, outbox: [{ topic: "t2", payload: {} }] }), true);
    assert.equal((await queue.listOutbox()).length, 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
