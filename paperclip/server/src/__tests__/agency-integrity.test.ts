import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgencyRepository, SqliteDatabaseProvider } from "@squadia/db-sqlite";
import {
  AgencyStorageCorruptionError,
  agencyRepositoryDiagnostics,
  closeAgencyRepositoryHandles,
} from "../routes/squadia/agency-repository-bridge.js";
import {
  agencyHash,
  mutateAgencyCollection,
  readAgencyCollection,
  repairAgencyJsonExport,
} from "../routes/squadia/agency-store.js";
import {
  createAgencyProject,
  listAgencyProjectsRaw,
} from "../routes/squadia/projects.js";
import { getAgencyOperation, listAgencyOperations, runIdempotentOperation } from "../routes/squadia/operations.js";
import { companySquadiaDataDir, loadSchedules, runWithSquadiaCompany, saveSchedules } from "../routes/squadia/storage.js";

const COMPANY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("agency canonical storage integrity", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agency-integrity-"));
    vi.stubEnv("SQUADIA_DATA_DIR", tmpDir);
    vi.stubEnv("SQUADIA_CONTEXT_DIR", path.join(tmpDir, "context"));
    vi.stubEnv("SQUADIA_DISABLE_SCHEDULER", "1");
    vi.stubEnv("SQUADIA_DISABLE_PLUGIN_SYNC", "1");
    delete process.env.SQUADIA_AGENCY_REPOSITORY;
    closeAgencyRepositoryHandles();
  });

  afterEach(() => {
    closeAgencyRepositoryHandles();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("never treats corrupted JSON as empty nor overwrites it; canonical data survives and explicit repair preserves a backup", () => {
    const project = runWithSquadiaCompany(COMPANY, () => createAgencyProject({
      name: "Pizzaria Íntegra",
      objective: "sales",
      offer: "Combo",
      audience: "Famílias",
      investmentCents: 100000,
      days: 20,
    }));
    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    const projectFile = path.join(companyDir, "agency-projects.json");
    const corrupt = "{ this is not valid json";
    fs.writeFileSync(projectFile, corrupt);

    expect(() => runWithSquadiaCompany(COMPANY, () => readAgencyCollection("agency-projects.json")))
      .toThrow(AgencyStorageCorruptionError);
    // Corrupt bytes remain untouched after a failed read.
    expect(fs.readFileSync(projectFile, "utf8")).toBe(corrupt);

    // A mutation must fail closed before touching the canonical transaction or file.
    expect(() => runWithSquadiaCompany(COMPANY, () => mutateAgencyCollection("agency-projects.json", (rows) => ({
      rows: [...rows, { ...project, id: "new-id" }],
      result: null,
    })))).toThrow(AgencyStorageCorruptionError);
    expect(fs.readFileSync(projectFile, "utf8")).toBe(corrupt);

    // Explicit repair quarantines the corrupt file and regenerates from SQLite.
    const repaired = runWithSquadiaCompany(COMPANY, () => repairAgencyJsonExport("agency-projects.json"));
    expect(repaired.repaired).toBe(true);
    expect(repaired.backupPath).toBeTruthy();
    expect(fs.readFileSync(repaired.backupPath!, "utf8")).toBe(corrupt);
    const restored = JSON.parse(fs.readFileSync(projectFile, "utf8")) as Array<{ id: string }>;
    expect(restored.map((row) => row.id)).toContain(project.id);
    expect(runWithSquadiaCompany(COMPANY, () => listAgencyProjectsRaw()).map((row) => row.id)).toContain(project.id);
  });

  it("fails closed on corrupted legacy JSON when no canonical data exists", () => {
    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    fs.mkdirSync(companyDir, { recursive: true });
    const file = path.join(companyDir, "agency-projects.json");
    fs.writeFileSync(file, JSON.stringify({ not: "an array" }));
    expect(() => runWithSquadiaCompany(COMPANY, () => listAgencyProjectsRaw())).toThrow(AgencyStorageCorruptionError);
    expect(fs.readFileSync(file, "utf8")).toBe(JSON.stringify({ not: "an array" }));
  });

  it("deleted records never resurrect from stale legacy JSON; new legacy ids still import once", () => {
    const a = runWithSquadiaCompany(COMPANY, () => createAgencyProject({ name: "Projeto A", objective: "sales", offer: "A", audience: "X", investmentCents: 1000, days: 5 }));
    const b = runWithSquadiaCompany(COMPANY, () => createAgencyProject({ name: "Projeto B", objective: "sales", offer: "B", audience: "Y", investmentCents: 1000, days: 5 }));
    runWithSquadiaCompany(COMPANY, () => mutateAgencyCollection("agency-projects.json", (rows) => ({
      rows: rows.filter((row) => (row as { id: string }).id !== b.id),
      result: null,
    })));
    expect(runWithSquadiaCompany(COMPANY, () => listAgencyProjectsRaw()).map((row) => row.id)).toEqual([a.id]);

    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    const projectFile = path.join(companyDir, "agency-projects.json");
    const exported = JSON.parse(fs.readFileSync(projectFile, "utf8")) as Array<Record<string, unknown>>;
    // Simulate a stale legacy JSON that still contains the deleted record plus a brand-new legacy id.
    const stale = [
      ...exported,
      { id: b.id, companyId: COMPANY, name: "Projeto B (fantasma)", status: "active", updatedAt: new Date().toISOString() },
      { id: "legacy-new", companyId: COMPANY, name: "Legado Novo", status: "active", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    ];
    fs.writeFileSync(projectFile, JSON.stringify(stale, null, 2));
    closeAgencyRepositoryHandles();

    const rows = runWithSquadiaCompany(COMPANY, () => listAgencyProjectsRaw());
    const ids = rows.map((row) => row.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain("legacy-new");
    expect(ids).not.toContain(b.id);
  });

  it("keeps idempotency persistent beyond 1000 operations and replays old keys atomically", async () => {
    runWithSquadiaCompany(COMPANY, () => readAgencyCollection("agency-operations.json"));
    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    const dbPath = path.join(companyDir, "agency-repository.sqlite");
    const provider = new SqliteDatabaseProvider(dbPath);
    try {
      const repo = new AgencyRepository(provider);
      const now = Date.now();
      for (let index = 0; index < 1005; index += 1) {
        const summary = { n: index };
        const requestHash = agencyHash({
          action: "legacy.seed",
          provider: "meta",
          resourceType: "campaign",
          resourceId: null,
          summary,
        });
        repo.upsertOperationSync(COMPANY, {
          id: `op_seed_${index}`,
          companyId: COMPANY,
          idempotencyKey: `seed-key-${index}`,
          requestHash,
          state: "completed",
          response: { seeded: index },
          error: null,
          attempts: 1,
          createdAt: now - index,
          updatedAt: now - index,
          finishedAt: now - index,
        }, {
          id: `op_seed_${index}`,
          companyId: COMPANY,
          idempotencyKey: `seed-key-${index}`,
          action: "legacy.seed",
          provider: "meta",
          resourceType: "campaign",
          resourceId: null,
          state: "confirmed",
          requestHash,
          requestSummary: summary,
          response: { seeded: index },
          error: null,
          attempts: 1,
          createdAt: new Date(now - index).toISOString(),
          updatedAt: new Date(now - index).toISOString(),
          confirmedAt: new Date(now - index).toISOString(),
          reconciledAt: null,
        });
      }
    } finally {
      await provider.close();
    }

    // Replaying the oldest key (well beyond a 1000-row window) must find and replay it.
    const oldSummary = { n: 0 };
    const replay = await runWithSquadiaCompany(COMPANY, () => runIdempotentOperation({
      idempotencyKey: "seed-key-0",
      action: "legacy.seed",
      provider: "meta",
      resourceType: "campaign",
      requestSummary: oldSummary,
      execute: async () => ({ result: { shouldNotRun: true } }),
    }));
    expect(replay.replayed).toBe(true);
    expect(replay.operation.id).toBe("op_seed_0");

    // A new operation must not be truncated by any 1000-row cap.
    const created = await runWithSquadiaCompany(COMPANY, () => runIdempotentOperation({
      idempotencyKey: "beyond-1000",
      action: "test.create",
      provider: "meta",
      resourceType: "campaign",
      requestSummary: { n: 2000 },
      execute: async () => ({ result: { ok: true }, response: { ok: true } }),
    }));
    expect(created.replayed).toBe(false);
    const all = runWithSquadiaCompany(COMPANY, () => listAgencyOperations());
    expect(all.length).toBe(1006);
    expect(runWithSquadiaCompany(COMPANY, () => getAgencyOperation("op_seed_0"))).not.toBeNull();
    expect(all.some((row) => row.idempotencyKey === "beyond-1000")).toBe(true);
  });

  it("stores publication schedules canonically in SQLite without truncating at 500 and fails closed on corruption", () => {
    const now = new Date().toISOString();
    const schedules = Array.from({ length: 505 }, (_, index) => ({
      id: `sched_${index}`,
      imageUrl: `https://example.invalid/${index}.png`,
      caption: `Post ${index}`,
      scheduledAt: new Date(Date.now() + index * 1000).toISOString(),
      status: "pendente",
      createdAt: now,
      processedAt: null,
      resultId: null,
      error: null,
      attempts: 0,
      nextAttemptAt: null,
      approvalId: null,
      operationId: null,
    }));
    runWithSquadiaCompany(COMPANY, () => saveSchedules(schedules as never));
    const loaded = runWithSquadiaCompany(COMPANY, () => loadSchedules());
    expect(loaded).toHaveLength(505);
    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    const file = path.join(companyDir, "squadia-instagram-schedules.json");
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, "{ corrupted schedules");
    expect(() => runWithSquadiaCompany(COMPANY, () => loadSchedules())).toThrow(AgencyStorageCorruptionError);
    expect(fs.readFileSync(file, "utf8")).toBe("{ corrupted schedules");
  });

  it("reports export failures in diagnostics and repairs them from canonical SQLite", async () => {
    runWithSquadiaCompany(COMPANY, () => createAgencyProject({
      name: "Projeto Export", objective: "sales", offer: "O", audience: "A", investmentCents: 1000, days: 5,
    }));
    const companyDir = companySquadiaDataDir(COMPANY, tmpDir);
    const projectFile = path.join(companyDir, "agency-projects.json");
    const before = fs.readFileSync(projectFile, "utf8");
    // Simulate an export failure after canonical commit by making the export file unreadable
    // only during the post-commit snapshot verification? Instead remove write permission from dir.
    fs.chmodSync(companyDir, 0o500);
    let updatedId: string | null = null;
    try {
      const updated = runWithSquadiaCompany(COMPANY, () => mutateAgencyCollection<Record<string, unknown>, { id: string }>(
        "agency-projects.json",
        (rows) => {
          const target = rows[0] as Record<string, unknown>;
          target.name = "Projeto Export Atualizado";
          return { rows, result: { id: String(target.id) } };
        },
      ));
      updatedId = updated.id;
    } finally {
      fs.chmodSync(companyDir, 0o700);
    }
    expect(updatedId).toBeTruthy();
    // Canonical SQLite kept the change even though the JSON export failed.
    expect(runWithSquadiaCompany(COMPANY, () => listAgencyProjectsRaw())[0]?.name).toBe("Projeto Export Atualizado");
    // The JSON export was not corrupted/overwritten with partial content.
    expect(fs.readFileSync(projectFile, "utf8")).toBe(before);
    const diagnostics = agencyRepositoryDiagnostics(COMPANY, companyDir);
    expect(diagnostics.exports?.["agency-projects.json"]?.lastError).toBeTruthy();
    // Explicit repair writes the new snapshot from canonical data.
    const repaired = runWithSquadiaCompany(COMPANY, () => repairAgencyJsonExport("agency-projects.json"));
    expect(repaired.repaired).toBe(true);
    const after = JSON.parse(fs.readFileSync(projectFile, "utf8")) as Array<{ name: string }>;
    expect(after[0]?.name).toBe("Projeto Export Atualizado");
  });
});
