import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalTelemetry } from "../../observability/src/index.ts";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../src/index.ts";
import { UnknownJobReconciler } from "../src/reconciler.ts";

test("reconciler resolves only jobs with explicit provider decisions and isolates failures", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-reconciler-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => 1000 });
  try {
    const jobs = [];
    for (const id of ["jam", "fail-provider", "ok-provider"]) {
      const job = await queue.enqueue({ id, queue: "external", kind: "publish", payload: {}, now: 1000 });
      const claim = await queue.claim("w1", { now: 1000, leaseMs: 100 });
      await queue.markUnknown({ jobId: job.id, workerId: "w1", fencingToken: claim!.fencingToken, expiresAt: claim!.leaseExpiresAt! }, "provider timeout", { now: 1001 });
      jobs.push(job);
    }
    assert.equal((await queue.listUnknown()).length, 3);
    const telemetry = new LocalTelemetry();
    const reconciler = new UnknownJobReconciler({
      queue,
      telemetry,
      resolve: async (job) => {
        if (job.id === "jam") return null;
        if (job.id === "fail-provider") throw new Error("provider API unavailable");
        return { resolution: "succeeded", result: { providerId: "ext-9" } };
      },
    });
    const report = await reconciler.runOnce({ now: 2000 });
    assert.equal(report.checked, 3);
    assert.equal(report.resolved, 1);
    assert.equal(report.skipped, 1);
    assert.equal(report.failed, 1);
    assert.equal((await queue.get("ok-provider"))!.state, "succeeded");
    assert.equal((await queue.get("jam"))!.state, "unknown");
    assert.equal((await queue.get("fail-provider"))!.state, "unknown");
    assert.equal((await queue.listUnknown()).length, 2);

    const retryReconciler = new UnknownJobReconciler({
      queue,
      resolve: async (job) => job.id === "fail-provider" ? { resolution: "retry", reason: "not sent" } : null,
    });
    const second = await retryReconciler.runOnce({ now: 3000 });
    assert.equal(second.resolved, 1);
    const retried = (await queue.get("fail-provider"))!;
    assert.equal(retried.state, "retrying");
    assert.ok(retried.runAfter > 3000);
    assert.equal((await queue.get("jam"))!.state, "unknown");
    const snapshot = telemetry.snapshot();
    assert.equal(snapshot.counters["reconciler.jobs.resolved"], 1);
    assert.equal(snapshot.counters["reconciler.jobs.failed"], 1);
    assert.equal(snapshot.counters["reconciler.jobs.skipped"], 1);
    assert.ok(telemetry.recentLogs().some((entry) => entry.message === "Unknown job reconciliation failed"));
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
