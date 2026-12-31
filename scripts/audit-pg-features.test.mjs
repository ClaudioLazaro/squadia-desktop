import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { auditPostgresFeatures, classifyLine } from "./audit-pg-features.mjs";

test("classifies PostgreSQL-specific constructs", () => {
  assert.deepEqual(classifyLine("SELECT * FROM runs WHERE id = $1 FOR UPDATE SKIP LOCKED"), ["for_update", "skip_locked"]);
  assert.deepEqual(classifyLine("SELECT pg_notify('channel', payload::jsonb)"), ["jsonb", "listen_notify"]);
  assert.deepEqual(classifyLine("SELECT pg_advisory_xact_lock(42)"), ["advisory_lock"]);
  assert.deepEqual(classifyLine("SELECT plain FROM table WHERE value = 1"), []);
});

test("audits files recursively and skips build/dependency directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-pg-audit-"));
  try {
    fs.mkdirSync(path.join(root, "server/src"), { recursive: true });
    fs.mkdirSync(path.join(root, "server/node_modules"), { recursive: true });
    fs.writeFileSync(path.join(root, "server/src/a.ts"), "INSERT INTO x VALUES (gen_random_uuid()) ON CONFLICT DO NOTHING RETURNING *;\n");
    fs.writeFileSync(path.join(root, "server/node_modules/hidden.ts"), "SELECT pg_advisory_lock(1);\n");
    const result = auditPostgresFeatures(root, ["server/src", "missing"]);
    assert.equal(result.filesScanned, 1);
    assert.equal(result.byCategory.uuid, 1);
    assert.equal(result.byCategory.on_conflict, 1);
    assert.equal(result.byCategory.returning, 1);
    assert.equal(result.byCategory.advisory_lock, 0);
    assert.equal(result.topFiles[0].file, "server/src/a.ts");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
