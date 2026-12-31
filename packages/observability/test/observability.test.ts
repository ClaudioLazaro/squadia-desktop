import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalTelemetry, redactValue } from "../src/index.ts";

test("redacts sensitive fields recursively and keeps safe values", () => {
  const redacted = redactValue({ apiKey: "abc", nested: { password: "x", count: 2, authorization: "Bearer y" }, list: [{ token: "z" }] }) as Record<string, any>;
  assert.deepEqual(redacted, { apiKey: "[redacted]", nested: { password: "[redacted]", count: 2, authorization: "[redacted]" }, list: [{ token: "[redacted]" }] });
});

test("computes histograms, bounds log retention and awaits spans", async () => {
  const telemetry = new LocalTelemetry({ maxLogs: 2, maxSamples: 100 });
  telemetry.increment("runs", 2);
  telemetry.gauge("queue_depth", 3);
  for (const value of [10, 20, 30, 40]) telemetry.observe("latency_ms", value);
  const result = await telemetry.span("work_ms", async () => 42);
  assert.equal(result, 42);
  telemetry.log("info", "one", { token: "hidden", ok: true });
  telemetry.log("warn", "two");
  telemetry.log("error", "three");
  const snap = telemetry.snapshot();
  assert.equal(snap.counters.runs, 2);
  assert.equal(snap.gauges.queue_depth, 3);
  assert.equal(snap.histograms.latency_ms.count, 4);
  assert.equal(snap.histograms.latency_ms.p95, 40);
  assert.equal(snap.histograms.work_ms.count, 1);
  const logs = telemetry.recentLogs();
  assert.equal(logs.length, 2);
  assert.equal(logs[0]!.message, "two");
  const full = new LocalTelemetry();
  full.log("info", "safe", { token: "secret", safe: 1 });
  assert.deepEqual(full.recentLogs()[0]!.fields, { token: "[redacted]", safe: 1 });
});
