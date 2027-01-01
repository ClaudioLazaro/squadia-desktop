import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalTelemetry } from "../../observability/src/index.ts";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../src/index.ts";
import { SuspendDetector } from "../src/clock-jump.ts";
import { JobWorker } from "../src/worker.ts";

test("detects wall-clock jumps relative to monotonic time and ignores normal increments", () => {
  let wall = 100_000;
  let mono = 10;
  const detector = new SuspendDetector({ thresholdMs: 5000, wallNow: () => wall, monoNow: () => mono });
  wall += 100;
  mono += 100;
  const normal = detector.check();
  assert.equal(normal.suspended, false);
  assert.equal(normal.jumpMs, 0);
  wall += 90_000;
  mono += 50;
  const suspend = detector.check();
  assert.equal(suspend.suspended, true);
  assert.ok(suspend.jumpMs >= 89_000);
  wall += 50;
  mono += 50;
  assert.equal(detector.check().suspended, false);
  detector.reset();
  assert.equal(detector.check().jumpMs, 0);
});

test("worker reports suspend jumps on heartbeat ticks and still completes the job", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-suspend-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "queue.db"));
  const queue = SqliteJobQueue.fromProvider(provider, { now: () => 1000 });
  try {
    await queue.enqueue({ queue: "agent", kind: "turn", payload: {}, now: 1000 });
    const telemetry = new LocalTelemetry();
    let wall = 1_000_000;
    let mono = 0;
    const detector = new SuspendDetector({ thresholdMs: 100, wallNow: () => wall, monoNow: () => mono });
    const worker = new JobWorker({
      queue,
      workerId: "w1",
      now: () => 1000,
      heartbeatMs: 5,
      telemetry,
      suspendDetector: detector,
      handler: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return "ok";
      },
    });
    const running = worker.processOne();
    // Simulate a suspend/resume gap while the job handler is running.
    wall += 30_000;
    assert.equal(await running, "processed");
    const snapshot = telemetry.snapshot();
    assert.ok((snapshot.counters["worker.suspend.detected"] ?? 0) >= 1);
    assert.ok((snapshot.histograms["worker.suspend.jump_ms"]?.count ?? 0) >= 1);
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
