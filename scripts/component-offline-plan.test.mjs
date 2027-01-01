import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

test("offline plan CLI prints read-only plans for a component/platform and rejects unknown", () => {
  const script = path.resolve("scripts/component-offline-plan.mjs");
  const ok = spawnSync(process.execPath, [script, "--platform", "linux-x64", "--component", "ffmpeg"], { encoding: "utf8", timeout: 60_000 });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.schema, "squadia.component-offline-plan.v1");
  assert.equal(parsed.platform, "linux-x64");
  assert.equal(parsed.components[0].componentId, "ffmpeg");
  assert.ok(parsed.components[0].entries.length >= 1);
  assert.ok(parsed.components[0].entries.every((entry) => /^https:\/\//.test(entry.url)));

  const invalidPlatform = spawnSync(process.execPath, [script, "--platform", "bogus", "--component", "ffmpeg"], { encoding: "utf8", timeout: 60_000 });
  assert.notEqual(invalidPlatform.status, 0);
  const unknown = spawnSync(process.execPath, [script, "--component", "does-not-exist"], { encoding: "utf8", timeout: 60_000 });
  assert.notEqual(unknown.status, 0);
});
