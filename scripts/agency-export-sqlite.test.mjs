import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../packages/db-sqlite/src/index.ts";
import { AgencyRepository } from "../packages/db-sqlite/src/agency-repository.ts";

test("agency export/import CLI round-trips a company and refuses overwrites", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-cli-export-"));
  const sourcePath = path.join(dir, "source.db");
  const targetPath = path.join(dir, "target.db");
  const exportPath = path.join(dir, "c1.json");
  const script = path.resolve("scripts/agency-export-sqlite.mjs");
  const source = new SqliteDatabaseProvider(sourcePath);
  try {
    const repo = new AgencyRepository(source);
    await repo.saveProject("c1", { id: "p1", name: "Campanha CLI", status: "active" }, 100);
    await repo.saveLead("c2", { id: "l2", name: "Outra empresa" }, 100);

    const exported = JSON.parse(execFileSync(process.execPath, [script, "export", "--sqlite", sourcePath, "--company", "c1", "--out", exportPath], { encoding: "utf8" }));
    assert.equal(exported.action, "export");
    assert.equal(exported.companyId, "c1");
    assert.equal(exported.counts.agency_projects, 1);
    assert.match(exported.checksum, /^[0-9a-f]{64}$/);

    const overwrite = spawnSync(process.execPath, [script, "export", "--sqlite", sourcePath, "--company", "c1", "--out", exportPath], { encoding: "utf8" });
    assert.notEqual(overwrite.status, 0);
    assert.match(overwrite.stderr, /export_destination_exists/);

    const imported = JSON.parse(execFileSync(process.execPath, [script, "import", "--sqlite", targetPath, "--in", exportPath], { encoding: "utf8" }));
    assert.equal(imported.action, "import");
    assert.equal(imported.checksum, exported.checksum);

    const target = new SqliteDatabaseProvider(targetPath);
    try {
      const targetRepo = new AgencyRepository(target);
      assert.deepEqual(targetRepo.getProject("c1", "p1"), { id: "p1", name: "Campanha CLI", status: "active", data: {} });
      assert.equal(targetRepo.listLeads("c2").length, 0);
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
