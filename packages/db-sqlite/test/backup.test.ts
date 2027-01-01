import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../src/index.ts";
import { AgencyRepository } from "../src/agency-repository.ts";
import { createSqliteBackup, inspectSqliteFile, restoreSqliteBackup } from "../src/backup.ts";

test("backup, verify and restore preserve agency data without overwriting destinations", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-backup-"));
  const sourcePath = path.join(dir, "source.db");
  const backupPath = path.join(dir, "backups", "snapshot.db");
  const restoredPath = path.join(dir, "restored.db");
  const provider = new SqliteDatabaseProvider(sourcePath);
  try {
    const repo = new AgencyRepository(provider);
    await repo.saveProject("c1", { id: "p1", name: "Projeto backup", data: { step: 1 } }, 100);
    await repo.recordApproval("c1", { id: "a1", subjectType: "delivery", subjectId: "p1" }, 100);
    await repo.beginOperation("c1", { idempotencyKey: "key-1", requestHash: "h1", id: "op1", now: 100 });

    const backup = createSqliteBackup(provider, backupPath);
    assert.equal(backup.integrity, "ok");
    assert.ok(backup.bytes > 0);
    assert.match(backup.sha256, /^[0-9a-f]{64}$/);
    const inspected = inspectSqliteFile(backupPath);
    assert.equal(inspected.ok, true);
    assert.ok(inspected.tables.includes("agency_projects"));
    assert.ok(inspected.tables.includes("agency_operations"));

    assert.throws(() => createSqliteBackup(provider, backupPath), /backup_destination_exists/);
    assert.throws(() => restoreSqliteBackup(backupPath, sourcePath), /restore_destination_exists/);
    assert.throws(() => restoreSqliteBackup(backupPath, restoredPath, { expectedSha256: "0".repeat(64) }), /backup_checksum_mismatch/);
    assert.equal(fs.existsSync(restoredPath), false);

    const restored = restoreSqliteBackup(backupPath, restoredPath, { expectedSha256: backup.sha256 });
    assert.equal(restored.sha256, backup.sha256);
    assert.ok(restored.tables.includes("agency_approvals"));

    const restoredProvider = new SqliteDatabaseProvider(restoredPath);
    try {
      const restoredRepo = new AgencyRepository(restoredProvider);
      assert.deepEqual(restoredRepo.getProject("c1", "p1"), { id: "p1", name: "Projeto backup", status: "draft", data: { step: 1 } });
      assert.equal(restoredRepo.getApproval("c1", "a1")?.status, "pending");
      assert.equal(restoredRepo.getOperationByKey("c1", "key-1")?.state, "pending");
    } finally {
      await restoredProvider.close();
    }
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("corrupt backups are rejected and never restored", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-backup-bad-"));
  try {
    const broken = path.join(dir, "broken.db");
    fs.writeFileSync(broken, "not a sqlite database");
    const inspection = inspectSqliteFile(broken);
    assert.equal(inspection.ok, false);
    const destination = path.join(dir, "restored.db");
    assert.throws(() => restoreSqliteBackup(broken, destination), /backup_invalid/);
    assert.equal(fs.existsSync(destination), false);
    assert.equal(inspectSqliteFile(path.join(dir, "missing.db")).integrity, "missing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
