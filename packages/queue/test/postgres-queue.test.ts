import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PostgresDatabaseProvider } from "../../db-postgres/src/index.ts";
import { PostgresJobQueue } from "../src/postgres.ts";
import { OutboxDispatcher, PostgresEventBus } from "../src/events.ts";
import { JobWorker, UncertainJobOutcomeError } from "../src/worker.ts";

function findEmbeddedPostgresEntry(): string | null {
  const base = path.resolve(import.meta.dirname, "../../../paperclip/node_modules/.pnpm");
  if (!fs.existsSync(base)) return null;
  const entry = fs.readdirSync(base).find((name) => name.startsWith("embedded-postgres@"));
  if (!entry) return null;
  const candidate = path.join(base, entry, "node_modules", "embedded-postgres", "dist", "index.js");
  return fs.existsSync(candidate) ? candidate : null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function withPgQueue(run: (queue: PostgresJobQueue, nowRef: { value: number }, provider: PostgresDatabaseProvider) => Promise<void>, options: { maxOutboxPending?: number } = {}): Promise<void> {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) return;
  const entry = findEmbeddedPostgresEntry();
  if (!entry) return;
  const { default: EmbeddedPostgres } = await import(entry);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-pg-queue-"));
  const port = await freePort();
  const cluster = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), user: "postgres", password: "postgres", port, persistent: false });
  let client: any = null;
  let provider: PostgresDatabaseProvider | null = null;
  try {
    await cluster.initialise();
    await cluster.start();
    await cluster.createDatabase("squadia_queue");
    client = cluster.getPgClient("squadia_queue", "127.0.0.1");
    await client.connect();
    provider = new PostgresDatabaseProvider({ query: (text: string, params?: unknown[]) => client!.query(text, params) });
    const nowRef = { value: 1000 };
    const queue = await PostgresJobQueue.open(provider, { now: () => nowRef.value, baseBackoffMs: 100, maxBackoffMs: 1000, maxOutboxPending: options.maxOutboxPending });
    await run(queue, nowRef, provider);
  } finally {
    await provider?.close().catch(() => undefined);
    await client?.end?.().catch(() => undefined);
    await cluster.stop().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("PostgreSQL queue: idempotency, priority, fencing and lease recovery", async () => {
  await withPgQueue(async (queue, nowRef) => {
    const first = await queue.enqueue({ queue: "agent", kind: "turn", payload: { x: 1 }, idempotencyKey: "key-1", now: 1000 });
    const duplicate = await queue.enqueue({ queue: "agent", kind: "turn", payload: { x: 2 }, idempotencyKey: "key-1", now: 1001 });
    assert.equal(duplicate.id, first.id);
    assert.deepEqual(duplicate.payload, { x: 1 });

    const low = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, priority: 1, id: "a-low", now: 1000 });
    const high = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, priority: 10, id: "b-high", now: 1000 });
    const future = await queue.enqueue({ queue: "creative", kind: "render", payload: {}, runAfter: 5000, now: 1000 });
    assert.equal(future.state, "scheduled");
    const c1 = await queue.claim("w1", { queues: ["creative"], now: 1000, leaseMs: 100 });
    assert.equal(c1!.id, high.id);
    const c2 = await queue.claim("w1", { queues: ["creative"], now: 1000, leaseMs: 100 });
    assert.equal(c2!.id, low.id);
    assert.equal(await queue.claim("w1", { queues: ["creative"], now: 1000 }), null);

    const leaseHigh = { jobId: high.id, workerId: "w1", fencingToken: c1!.fencingToken, expiresAt: c1!.leaseExpiresAt! };
    nowRef.value = 1100;
    assert.equal(await queue.recoverExpired({ now: 1100 }), 2);
    assert.equal((await queue.get(high.id))!.state, "unknown");
    assert.equal((await queue.get(low.id))!.state, "unknown");
    // Expired leases are never auto-reclaimed; reconciliation is explicit.
    assert.equal(await queue.claim("w2", { queues: ["creative"], now: 1100, leaseMs: 100 }), null);
    const highRetry = await queue.resolveUnknown(high.id, "retry", { now: 1100 });
    const takeover = await queue.claim("w2", { queues: ["creative"], now: highRetry!.runAfter, leaseMs: 100 });
    assert.equal(takeover!.id, high.id);
    assert.ok(takeover!.fencingToken > c1!.fencingToken);
    assert.equal(await queue.heartbeat(leaseHigh, 100, { now: 1101 }), false);
    assert.equal(await queue.complete(leaseHigh, { now: 1101 }), false);
    await assert.rejects(() => queue.fail(leaseHigh, "late", { now: 1101 }), /stale_lease/);
    const takeoverLease = { jobId: takeover!.id, workerId: "w2", fencingToken: takeover!.fencingToken, expiresAt: takeover!.leaseExpiresAt! };
    assert.equal(await queue.complete(takeoverLease, { now: takeoverLease.expiresAt }), true);
    assert.equal((await queue.get(high.id))!.state, "succeeded");
    const lowRetry = await queue.resolveUnknown(low.id, "retry", { now: 5000 });
    const lowRecovered = await queue.claim("w3", { queues: ["creative"], now: lowRetry!.runAfter, leaseMs: 100 });
    assert.equal(lowRecovered!.id, low.id);
    assert.equal(await queue.complete({ jobId: low.id, workerId: "w3", fencingToken: lowRecovered!.fencingToken, expiresAt: lowRecovered!.leaseExpiresAt! }, { now: 5100 }), true);
    assert.equal((await queue.claim("w3", { queues: ["creative"], now: 5100 }))!.id, future.id);
  });
});

test("PostgreSQL queue: dependencies, retries/DLQ, cancel and unknown reconciliation with JobWorker", async () => {
  await withPgQueue(async (queue, nowRef) => {
    const parent = await queue.enqueue({ id: "parent", queue: "agent", kind: "research", payload: {}, now: 1000 });
    const child = await queue.enqueue({ id: "child", queue: "agent", kind: "publish", payload: {}, dependsOn: [parent.id], now: 1000 });
    assert.equal(child.state, "waiting_dependency");
    const parentClaim = await queue.claim("w1", { now: 1000 });
    assert.equal(parentClaim!.id, parent.id);
    assert.equal(await queue.claim("w2", { now: 1000 }), null);
    await queue.complete({ jobId: parent.id, workerId: "w1", fencingToken: parentClaim!.fencingToken, expiresAt: parentClaim!.leaseExpiresAt! }, { now: 1001 });
    assert.equal((await queue.get(child.id))!.state, "queued");
    assert.equal((await queue.claim("w2", { now: 1001 }))!.id, child.id);

    const retryJob = await queue.enqueue({ id: "retry", queue: "agent", kind: "turn", payload: {}, maxAttempts: 2, runAfter: 2000, now: 2000 });
    const retryClaim = await queue.claim("w1", { queues: ["agent"], now: 2000, leaseMs: 100 });
    assert.equal(retryClaim!.id, retryJob.id);
    const failed = await queue.fail({ jobId: retryJob.id, workerId: "w1", fencingToken: retryClaim!.fencingToken, expiresAt: retryClaim!.leaseExpiresAt! }, "transient", { now: 2000 });
    assert.equal(failed.state, "retrying");
    const retryRow = (await queue.get(retryJob.id))!;
    const second = await queue.claim("w1", { queues: ["agent"], now: retryRow.runAfter, leaseMs: 100 });
    assert.equal(second!.id, retryJob.id);
    const dead = await queue.fail({ jobId: retryJob.id, workerId: "w1", fencingToken: second!.fencingToken, expiresAt: second!.leaseExpiresAt! }, "still broken", { now: retryRow.runAfter });
    assert.equal(dead.state, "dead_letter");
    assert.equal((await queue.get(retryJob.id))!.state, "dead_letter");

    const cancelJob = await queue.enqueue({ id: "cancel-me", queue: "agent", kind: "turn", payload: {}, runAfter: 9000, now: 9000 });
    assert.equal(await queue.cancel(cancelJob.id, "user", { now: 9001 }), true);
    assert.equal((await queue.get(cancelJob.id))!.state, "canceled");
    assert.equal(await queue.cancel(cancelJob.id, "again", { now: 9002 }), false);

    const uncertain = await queue.enqueue({ id: "uncertain", queue: "external", kind: "publish", payload: {}, now: 10_000 });
    const worker = new JobWorker({
      queue: queue as never,
      workerId: "worker-u",
      now: () => 10_000,
      handler: async () => { throw new UncertainJobOutcomeError("provider timeout"); },
    });
    assert.equal(await worker.processOne(), "unknown");
    assert.equal((await queue.get(uncertain.id))!.state, "unknown");
    assert.equal((await queue.listUnknown()).length, 1);
    assert.equal(await queue.claim("w-other", { now: 99_999 }), null);
    assert.equal((await queue.resolveUnknown(uncertain.id, "retry", { now: 11_000 }))!.state, "retrying");
  });
});

test("PostgreSQL queue: transactional outbox, backpressure and metrics", async () => {
  await withPgQueue(async (queue, nowRef) => {
    const job1 = await queue.enqueue({ id: "j1", queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const c1 = await queue.claim("w1", { now: 1000 });
    assert.equal(await queue.complete({ jobId: job1.id, workerId: "w1", fencingToken: c1!.fencingToken, expiresAt: c1!.leaseExpiresAt! }, { now: 1001, outbox: [{ topic: "deliverable.created", payload: { id: "d1" } }] }), true);
    const outbox = await queue.listOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]!.topic, "deliverable.created");
    assert.equal(await queue.markOutboxPublished(outbox[0]!.id, 1002), true);
    assert.equal((await queue.listOutbox()).length, 0);

    const job2 = await queue.enqueue({ id: "j2", queue: "agent", kind: "turn", payload: {}, now: 2000 });
    const c2 = await queue.claim("w1", { now: 2000 });
    assert.equal(await queue.complete({ jobId: job2.id, workerId: "w1", fencingToken: c2!.fencingToken, expiresAt: c2!.leaseExpiresAt! }, { now: 2001, outbox: [{ topic: "t2", payload: {} }] }), true);
    const job3 = await queue.enqueue({ id: "j3", queue: "agent", kind: "turn", payload: {}, now: 2000 });
    const c3 = await queue.claim("w1", { now: 2000 });
    const job4 = await queue.enqueue({ id: "j4", queue: "agent", kind: "turn", payload: {}, now: 2000 });
    const c4 = await queue.claim("w1", { now: 2000 });
    await assert.rejects(
      () => queue.complete({ jobId: job3.id, workerId: "w1", fencingToken: c3!.fencingToken, expiresAt: c3!.leaseExpiresAt! }, { now: 2001, outbox: [{ topic: "t3", payload: {} }] }),
      /outbox_backpressure/,
    );
    assert.equal((await queue.get(job3.id))!.state, "running");
    assert.equal(await queue.complete({ jobId: job4.id, workerId: "w1", fencingToken: c4!.fencingToken, expiresAt: c4!.leaseExpiresAt! }, { now: 2001 }), true);
    const metrics = await queue.metrics();
    assert.equal(metrics.byState.succeeded, 3);
    assert.equal(metrics.outboxPending, 1);
    assert.ok(metrics.byState.running >= 1);
    const events = await queue.events(job1.id);
    assert.ok(events.some((event) => event.type === "succeeded"));
    nowRef.value = 2002;
  }, { maxOutboxPending: 1 });
});

test("PostgreSQL outbox dispatcher publishes to PostgreSQL EventBus consumers once", async () => {
  await withPgQueue(async (queue, nowRef, provider) => {
    const bus = await PostgresEventBus.open(provider, { pollIntervalMs: 10 });
    const received: Array<{ type: string; companyId: string | null; payload: unknown }> = [];
    const unsubscribe = bus.subscribe("deliverable.created", (event) => {
      received.push({ type: event.type, companyId: event.companyId, payload: event.payload });
    });
    const job = await queue.enqueue({ id: "bus-job", queue: "agent", kind: "turn", payload: {}, companyId: "c1", now: 1000 });
    const claimed = await queue.claim("w1", { now: 1000 });
    await queue.complete({ jobId: job.id, workerId: "w1", fencingToken: claimed!.fencingToken, expiresAt: claimed!.leaseExpiresAt! }, {
      now: 1001,
      outbox: [
        { topic: "deliverable.created", payload: { id: "d1", companyId: "c1" } },
        { topic: "deliverable.created", payload: { id: "d2" } },
      ],
    });
    const dispatcher = new OutboxDispatcher({ queue, bus });
    assert.equal((await dispatcher.dispatchOnce(1002)).published, 2);
    assert.equal(await bus.pollOnce(), 2);
    assert.equal(received.length, 2);
    assert.equal(received[0]!.companyId, "c1");
    assert.deepEqual(received[0]!.payload, { id: "d1", companyId: "c1" });
    assert.equal((await queue.listOutbox()).length, 0);
    assert.equal((await dispatcher.dispatchOnce(1003)).published, 0);
    assert.equal(await bus.pollOnce(), 0);
    unsubscribe();
    bus.stop();
    nowRef.value = 1004;
  });
});
