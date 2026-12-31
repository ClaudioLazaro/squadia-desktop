import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDuKiB, parseProcessSnapshot } from "./benchmark-baseline.mjs";

test("parses du KiB output to bytes", () => {
  assert.equal(parseDuKiB("1234\t/path/to/dir\n"), 1234 * 1024);
  assert.equal(parseDuKiB(""), null);
  assert.equal(parseDuKiB("not-a-number"), null);
});

test("parses ps snapshot rows without inventing malformed entries", () => {
  const rows = parseProcessSnapshot(
    "  123   1  5000  1.5 ./src-tauri/target/debug/squadia-desktop\n" +
    "bad line\n" +
    "  124 123  2048  0.0 postgres: checkpointer  \n",
  );
  assert.deepEqual(rows, [
    { pid: 123, ppid: 1, rssBytes: 5000 * 1024, cpuPercent: 1.5, command: "./src-tauri/target/debug/squadia-desktop" },
    { pid: 124, ppid: 123, rssBytes: 2048 * 1024, cpuPercent: 0, command: "postgres: checkpointer" },
  ]);
});
