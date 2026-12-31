import assert from "node:assert/strict";
import test from "node:test";
import {
  ResourceManager,
  computeResourceLimits,
  type ResourceSnapshot,
} from "../src/index.ts";

const snapshot: ResourceSnapshot = {
  capturedAt: new Date().toISOString(),
  platform: "linux",
  arch: "x64",
  cpu: { cores: 8, model: "test", loadAverage1m: 0.2 },
  memory: { totalBytes: 32 * 1024 ** 3, freeBytes: 16 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 },
  disk: { path: "/", freeBytes: 100 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
};

test("computes conservative limits and honors explicit overrides", () => {
  const limits = computeResourceLimits(snapshot, { SQUADIA_CREATIVE_CONCURRENCY: "3" });
  assert.equal(limits.profile, "balanced");
  assert.equal(limits.creative, 3);
  assert.ok(limits.agent >= 1 && limits.agent <= 2);
  assert.ok(limits.render >= 1 && limits.render <= 2);
  const tight = computeResourceLimits({
    ...snapshot,
    memory: { totalBytes: 4 * 1024 ** 3, freeBytes: 512 * 1024 ** 2, availableBytes: 512 * 1024 ** 2 },
  });
  assert.equal(tight.creative, 1);
  assert.equal(tight.agent, 1);
  assert.equal(tight.render, 1);
});

test("limits concurrent leases and releases slots in FIFO order", async () => {
  const manager = new ResourceManager({
    snapshot,
    env: { SQUADIA_CREATIVE_CONCURRENCY: "1" },
  });
  const first = manager.tryAcquire("creative", "company-a");
  assert.ok(first);
  assert.equal(manager.tryAcquire("creative", "company-b"), null);
  const waiting = manager.acquire("creative", { companyId: "company-b", timeoutMs: 1000 });
  assert.equal(manager.diagnostics().queued.creative, 1);
  first.release();
  const second = await waiting;
  assert.ok(second);
  assert.equal(manager.diagnostics().active.creative, 1);
  assert.equal(manager.diagnostics().released, 1);
  second.release();
  assert.equal(manager.diagnostics().active.creative, 0);
  assert.equal(manager.diagnostics().released, 2);
});

test("releases a queued waiter when aborted and never double-decrements on double release", async () => {
  const manager = new ResourceManager({ snapshot, env: { SQUADIA_CREATIVE_CONCURRENCY: "1" } });
  const lease = manager.tryAcquire("render")!;
  const controller = new AbortController();
  const waiting = manager.acquire("render", { signal: controller.signal, timeoutMs: 5000 });
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(manager.diagnostics().queued.render, 0);
  lease.release();
  lease.release();
  assert.equal(manager.diagnostics().active.render, 0);
  assert.equal(manager.diagnostics().released, 1);
});

test("times out queued acquisition without leaking waiters", async () => {
  const manager = new ResourceManager({ snapshot, env: { SQUADIA_CREATIVE_CONCURRENCY: "1" } });
  const lease = manager.tryAcquire("creative")!;
  const result = await manager.acquire("creative", { timeoutMs: 15 });
  assert.equal(result, null);
  assert.equal(manager.diagnostics().queued.creative, 0);
  lease.release();
});
