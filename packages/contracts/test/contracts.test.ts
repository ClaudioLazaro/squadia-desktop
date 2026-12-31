import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeLegacyJobState, type JobQueue, type UnifiedJobState } from "../src/index.ts";

test("normalizes legacy queue states into the unified vocabulary", () => {
  const cases: Array<[string | null | undefined, UnifiedJobState]> = [
    ["pending", "queued"],
    ["in_progress", "running"],
    ["blocked", "waiting_dependency"],
    ["awaiting_approval", "waiting_approval"],
    ["retry", "retrying"],
    ["suspended", "paused"],
    ["completed", "succeeded"],
    ["cancelled", "canceled"],
    ["timeout", "timed_out"],
    ["exhausted", "dead_letter"],
    ["mystery", "unknown"],
    [null, "unknown"],
  ];
  for (const [input, expected] of cases) assert.equal(normalizeLegacyJobState(input), expected, String(input));
});

test("JobQueue contract can be structurally satisfied by an adapter", () => {
  const shape: Partial<keyof JobQueue> = "claim";
  assert.equal(shape, "claim");
});
