import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../src/index.ts";
import { AgencyRepository } from "../src/agency-repository.ts";
import { exportAgencyCompanyData, importAgencyCompanyExport, writeAgencyCompanyExport } from "../src/agency-export.ts";

test("exports and imports one company with checksum validation without touching others", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-agency-export-"));
  const source = new SqliteDatabaseProvider(path.join(dir, "source.db"));
  const target = new SqliteDatabaseProvider(path.join(dir, "target.db"));
  try {
    const repo = new AgencyRepository(source);
    await repo.saveLead("c1", { id: "l1", name: "Ana", data: { source: "site" } }, 100);
    await repo.saveLead("c2", { id: "l2", name: "Outra" }, 100);
    await repo.saveProject("c1", { id: "p1", name: "Campanha", status: "active", data: { budget: 50 } }, 100);
    const approval = await repo.recordApproval("c1", { id: "a1", subjectType: "campaign", subjectId: "p1" }, 100);
    await repo.decideApproval("c1", approval.id, "approved", "owner", "ok", 200);
    const op = await repo.beginOperation("c1", { idempotencyKey: "k1", requestHash: "h1", id: "op1", now: 100 });
    await repo.completeOperation("c1", op.operation.id, { state: "completed", response: { externalId: "x1" }, now: 200 });
    await repo.saveMemory("c1", { scope: "brand", key: "tone", value: { voice: "direct" } }, 100);

    const exported = exportAgencyCompanyData(source, "c1", 1000);
    assert.equal(exported.schema, "squadia.agency.company-export.v1");
    assert.equal(exported.counts.agency_leads, 1);
    assert.equal(exported.counts.agency_projects, 1);
    assert.equal(exported.counts.agency_operations, 1);
    assert.ok(exported.tables.agency_leads.every((row) => row.company_id === "c1"));
    assert.match(exported.checksum, /^[0-9a-f]{64}$/);

    const exportPath = path.join(dir, "exports", "c1.json");
    const written = writeAgencyCompanyExport(source, "c1", exportPath, 1000);
    assert.equal(written.export.checksum, exported.checksum);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(exportPath, "utf8")));
    assert.throws(() => writeAgencyCompanyExport(source, "c1", exportPath, 1001), /export_destination_exists/);

    const targetRepo = new AgencyRepository(target);
    await targetRepo.saveProject("c2", { id: "p-other", name: "Preservado" }, 50);
    const imported = await importAgencyCompanyExport(target, exportPath);
    assert.equal(imported.companyId, "c1");
    assert.equal(imported.checksum, exported.checksum);
    assert.deepEqual(targetRepo.getProject("c1", "p1"), { id: "p1", name: "Campanha", status: "active", data: { budget: 50 } });
    assert.equal(targetRepo.getApproval("c1", "a1")?.status, "approved");
    assert.equal(targetRepo.getOperationByKey("c1", "k1")?.state, "completed");
    assert.deepEqual(targetRepo.getMemory("c1", "brand", "tone")?.value, { voice: "direct" });
    assert.equal(targetRepo.listLeads("c2").length, 0);
    assert.deepEqual(targetRepo.getProject("c2", "p-other"), { id: "p-other", name: "Preservado", status: "draft", data: {} });
    assert.equal(targetRepo.listLeads("c1").length, 1);

    await assert.rejects(() => importAgencyCompanyExport(target, exportPath), /target_not_empty:agency_leads/);
    const tampered = { ...exported, checksum: "0".repeat(64) };
    await assert.rejects(() => importAgencyCompanyExport(target, tampered), /agency_export_checksum_mismatch/);
    const wrongCompany = { ...exported, tables: { ...exported.tables, agency_leads: [{ ...exported.tables.agency_leads[0]!, company_id: "c2" }] } };
    await assert.rejects(() => importAgencyCompanyExport(target, wrongCompany), /agency_export_company_mismatch/);
  } finally {
    await source.close();
    await target.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
