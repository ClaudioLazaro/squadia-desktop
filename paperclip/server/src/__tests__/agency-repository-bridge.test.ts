import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgencyRepository, SqliteDatabaseProvider, SqliteRecordRepository } from "@squadia/db-sqlite";
import {
  closeAgencyRepositoryHandles,
  AGENCY_REPOSITORY_DB_FILE,
  agencyRepositoryDiagnostics,
  mirrorAgencyCollection,
  resolveAgencyRepositoryMode,
} from "../routes/squadia/agency-repository-bridge.js";
import {
  mutateAgencyCollection,
  readAgencyCollection,
} from "../routes/squadia/agency-store.js";
import {
  createAgencyProject,
  listAgencyProjectsRaw,
  updateAgencyProject,
} from "../routes/squadia/projects.js";
import {
  createAgencyApproval,
  decideAgencyApproval,
  listAgencyApprovals,
} from "../routes/squadia/approvals.js";
import {
  createAgencyMemoryEntry,
  deleteAgencyMemoryEntry,
  listAgencyMemory,
} from "../routes/squadia/memory.js";
import {
  listAgencyOperations,
  markAgencyOperationReconciled,
  runIdempotentOperation,
} from "../routes/squadia/operations.js";
import {
  companySquadiaDataDir,
  createLead,
  loadLeads,
  runWithSquadiaCompany,
  updateLeadStatus,
} from "../routes/squadia/storage.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("agency repository dual-read/dual-write bridge", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agency-bridge-"));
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

  it("mirrors mutations into AgencyRepository while keeping legacy JSON files", async () => {
    const project = runWithSquadiaCompany(COMPANY_A, () => createAgencyProject({
      name: "Pizzaria Bridge",
      objective: "sales",
      offer: "Combo",
      audience: "Famílias",
      investmentCents: 150000,
      days: 30,
    }));
    runWithSquadiaCompany(COMPANY_A, () => updateAgencyProject(project.id, { name: "Pizzaria Atualizada" }));
    const approval = runWithSquadiaCompany(COMPANY_A, () => createAgencyApproval({
      type: "strategy",
      title: "Aprovar plano",
      resourceType: "project",
      resourceId: project.id,
      conditions: { mode: "plan" },
    }));
    runWithSquadiaCompany(COMPANY_A, () => decideAgencyApproval(approval.id, "approve", "owner", "ok"));
    const memory = runWithSquadiaCompany(COMPANY_A, () => createAgencyMemoryEntry({
      kind: "offer",
      title: "Oferta principal",
      content: "Combo completo para famílias.",
    }));
    const lead = runWithSquadiaCompany(COMPANY_A, () => createLead({ name: "Ana", email: "ana@example.com" }));
    runWithSquadiaCompany(COMPANY_A, () => updateLeadStatus(lead.id, "qualificado"));
    const confirmed = await runWithSquadiaCompany(COMPANY_A, () => runIdempotentOperation({
      idempotencyKey: "bridge-op-1",
      action: "test.create",
      provider: "meta",
      resourceType: "campaign",
      requestSummary: { name: "A" },
      execute: async () => ({ result: { id: "ext-1" }, response: { id: "ext-1" } }),
    }));
    await expect(runWithSquadiaCompany(COMPANY_A, () => runIdempotentOperation({
      idempotencyKey: "bridge-op-unknown",
      action: "test.update",
      provider: "meta",
      resourceType: "campaign",
      requestSummary: { name: "B" },
      execute: async () => { throw new Error("fetch failed: timeout"); },
    }))).rejects.toThrow(/timeout/);
    const unknown = runWithSquadiaCompany(COMPANY_A, () => listAgencyOperations({ state: "unknown" }))[0]!;
    runWithSquadiaCompany(COMPANY_A, () => markAgencyOperationReconciled(unknown.id, { state: "confirmed", response: { ok: true } }));

    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    expect(fs.existsSync(path.join(companyDir, "agency-projects.json"))).toBe(true);
    expect(fs.existsSync(path.join(companyDir, "squadia-leads.json"))).toBe(true);

    const provider = new SqliteDatabaseProvider(path.join(companyDir, AGENCY_REPOSITORY_DB_FILE));
    try {
      const repo = new AgencyRepository(provider);
      const mirroredProject = repo.getProject<Record<string, unknown>>(COMPANY_A, project.id);
      expect(mirroredProject?.name).toBe("Pizzaria Atualizada");
      expect(mirroredProject?.data).toMatchObject({ id: project.id, name: "Pizzaria Atualizada" });
      const mirroredApproval = repo.getApproval(COMPANY_A, approval.id);
      expect(mirroredApproval?.status).toBe("approved");
      expect((mirroredApproval?.data as Record<string, unknown>).title).toBe("Aprovar plano");
      expect(repo.listLeads(COMPANY_A).map((row) => row.id)).toContain(lead.id);
      expect(repo.listLeads(COMPANY_A).find((row) => row.id === lead.id)?.status).toBe("qualificado");
      expect(repo.listMemory(COMPANY_A).some((row) => row.id === memory.id)).toBe(true);
      const operationRecords = repo.listOperationRecords(COMPANY_A);
      const mirroredConfirmed = operationRecords.find((entry) => entry.operation.id === confirmed.operation.id);
      expect(mirroredConfirmed?.operation.state).toBe("completed");
      expect((mirroredConfirmed?.data as Record<string, unknown>).action).toBe("test.create");
      const mirroredReconciled = operationRecords.find((entry) => entry.operation.id === unknown.id);
      expect(mirroredReconciled?.operation.state).toBe("completed");
      expect((mirroredReconciled?.data as Record<string, unknown>).state).toBe("reconciled");
    } finally {
      await provider.close();
    }

    const diagnostics = agencyRepositoryDiagnostics(COMPANY_A, companyDir);
    expect(diagnostics.mode).toBe("dual");
    expect(diagnostics.counts).toMatchObject({ leads: 1, projects: 1, approvals: 1, memory: 1, operations: 2 });
  });

  it("imports existing legacy JSON files without modifying them and is checksum-idempotent", () => {
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    fs.mkdirSync(companyDir, { recursive: true });
    const legacyProject = { id: "prj_legacy", companyId: COMPANY_A, name: "Legado", status: "active", updatedAt: "2027-01-01T10:00:00.000Z", createdAt: "2027-01-01T09:00:00.000Z" };
    const legacyLead = { id: "lead_legacy", name: "Cliente Legado", phone: "", email: "legado@example.com", source: "manual", message: "", status: "novo", createdAt: "2027-01-01T09:00:00.000Z", updatedAt: "2027-01-01T09:00:00.000Z" };
    const legacyApproval = { id: "apr_legacy", type: "strategy", title: "Antiga", status: "approved", resourceType: "project", resourceId: "prj_legacy", createdAt: "2027-01-01T09:00:00.000Z", updatedAt: "2027-01-01T09:10:00.000Z" };
    const legacyMemory = { id: "mem_legacy", kind: "offer", title: "Memória legada", content: "Conteúdo", status: "active", updatedAt: "2027-01-01T09:20:00.000Z" };
    const legacyOperation = { id: "op_legacy", idempotencyKey: "legacy-key", requestHash: "hash", action: "legacy", provider: "meta", resourceType: "campaign", state: "unknown", requestSummary: { keep: true }, response: null, error: "timeout", attempts: 1, createdAt: "2027-01-01T09:30:00.000Z", updatedAt: "2027-01-01T09:30:00.000Z", confirmedAt: null, reconciledAt: null };
    const projectRaw = JSON.stringify([legacyProject], null, 2);
    fs.writeFileSync(path.join(companyDir, "agency-projects.json"), projectRaw);
    fs.writeFileSync(path.join(companyDir, "squadia-leads.json"), JSON.stringify([legacyLead], null, 2));
    fs.writeFileSync(path.join(companyDir, "agency-approvals.json"), JSON.stringify([legacyApproval], null, 2));
    fs.writeFileSync(path.join(companyDir, "agency-memory.json"), JSON.stringify([legacyMemory], null, 2));
    fs.writeFileSync(path.join(companyDir, "agency-operations.json"), JSON.stringify([legacyOperation], null, 2));

    const projects = runWithSquadiaCompany(COMPANY_A, () => listAgencyProjectsRaw());
    expect(projects.map((row) => row.id)).toEqual(["prj_legacy"]);
    const leads = runWithSquadiaCompany(COMPANY_A, () => loadLeads());
    expect(leads.map((row) => row.id)).toEqual(["lead_legacy"]);
    const approvals = runWithSquadiaCompany(COMPANY_A, () => listAgencyApprovals());
    expect(approvals.map((row) => row.id)).toEqual(["apr_legacy"]);
    const memory = runWithSquadiaCompany(COMPANY_A, () => listAgencyMemory());
    expect(memory.map((row) => row.id)).toEqual(["mem_legacy"]);
    const operations = runWithSquadiaCompany(COMPANY_A, () => listAgencyOperations());
    expect(operations.map((row) => row.id)).toEqual(["op_legacy"]);
    // Legacy files stay byte-identical (never deleted or rewritten by migration).
    expect(fs.readFileSync(path.join(companyDir, "agency-projects.json"), "utf8")).toBe(projectRaw);

    const dbPath = path.join(companyDir, AGENCY_REPOSITORY_DB_FILE);
    const provider = new SqliteDatabaseProvider(dbPath);
    try {
      const repo = new AgencyRepository(provider);
      expect(repo.getProject(COMPANY_A, "prj_legacy")?.name).toBe("Legado");
      expect(repo.listLeads(COMPANY_A)).toHaveLength(1);
      expect(repo.listApprovals(COMPANY_A)).toHaveLength(1);
      expect(repo.listMemory(COMPANY_A)).toHaveLength(1);
      const op = repo.listOperationRecords(COMPANY_A)[0]!;
      expect(op.operation.state).toBe("unknown");
      expect((op.data as Record<string, unknown>).requestSummary).toEqual({ keep: true });
    } finally {
      void provider.close();
    }

    // A later legacy JSON change is re-imported on the next handle open.
    closeAgencyRepositoryHandles();
    const secondProject = { ...legacyProject, id: "prj_legacy_2", name: "Legado 2" };
    fs.writeFileSync(path.join(companyDir, "agency-projects.json"), JSON.stringify([legacyProject, secondProject], null, 2));
    const refreshed = runWithSquadiaCompany(COMPANY_A, () => listAgencyProjectsRaw());
    expect(refreshed.map((row) => row.id).sort()).toEqual(["prj_legacy", "prj_legacy_2"]);
  });

  it("dual-reads from the repository when JSON files are missing or truncated", async () => {
    const project = runWithSquadiaCompany(COMPANY_A, () => createAgencyProject({
      name: "Projeto Persistido", objective: "sales", offer: "Oferta", audience: "Público",
      investmentCents: 50000, days: 10,
    }));
    const approval = runWithSquadiaCompany(COMPANY_A, () => createAgencyApproval({
      type: "strategy", title: "Aprovar", resourceType: "project", resourceId: project.id, conditions: {},
    }));
    runWithSquadiaCompany(COMPANY_A, () => decideAgencyApproval(approval.id, "reject", "owner", "não"));
    const memory = runWithSquadiaCompany(COMPANY_A, () => createAgencyMemoryEntry({ kind: "note", title: "Nota", content: "Conteúdo da nota" }));
    const lead = runWithSquadiaCompany(COMPANY_A, () => createLead({ name: "Bruno" }));
    await runWithSquadiaCompany(COMPANY_A, () => runIdempotentOperation({
      idempotencyKey: "dual-op", action: "test.run", provider: "meta", resourceType: "campaign",
      requestSummary: { x: 1 }, execute: async () => ({ result: { ok: true }, response: { ok: true } }),
    }));
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);

    expect(fs.existsSync(path.join(companyDir, "agency-projects.json"))).toBe(true);
    // Simulate loss of the JSON store: reads fall back to the SQLite repository.
    for (const file of ["agency-projects.json", "agency-approvals.json", "agency-memory.json", "agency-operations.json", "squadia-leads.json"]) {
      fs.rmSync(path.join(companyDir, file));
    }
    const projects = runWithSquadiaCompany(COMPANY_A, () => listAgencyProjectsRaw());
    expect(projects.map((row) => row.id)).toContain(project.id);
    const approvals = runWithSquadiaCompany(COMPANY_A, () => listAgencyApprovals());
    expect(approvals.find((row) => row.id === approval.id)).toMatchObject({ status: "rejected", title: "Aprovar" });
    const memoryList = runWithSquadiaCompany(COMPANY_A, () => listAgencyMemory());
    expect(memoryList.find((row) => row.id === memory.id)).toMatchObject({ kind: "note", title: "Nota" });
    const leads = runWithSquadiaCompany(COMPANY_A, () => loadLeads());
    expect(leads.map((row) => row.id)).toContain(lead.id);
    const operations = runWithSquadiaCompany(COMPANY_A, () => listAgencyOperations());
    expect(operations.find((row) => row.idempotencyKey === "dual-op")).toMatchObject({ action: "test.run", state: "confirmed" });

    // Deleting memory through the API also removes it from the repository mirror.
    runWithSquadiaCompany(COMPANY_A, () => deleteAgencyMemoryEntry(memory.id));
    const provider = new SqliteDatabaseProvider(path.join(companyDir, AGENCY_REPOSITORY_DB_FILE));
    try {
      expect(new AgencyRepository(provider).listMemory(COMPANY_A)).toHaveLength(0);
    } finally {
      await provider.close();
    }
  });

  it("supports disabling the repository mirror and reports mode diagnostics", () => {
    expect(resolveAgencyRepositoryMode({})).toBe("dual");
    expect(resolveAgencyRepositoryMode({ SQUADIA_AGENCY_REPOSITORY: "off" })).toBe("off");
    expect(resolveAgencyRepositoryMode({ SQUADIA_AGENCY_REPOSITORY: "SQLITE" })).toBe("sqlite");
    vi.stubEnv("SQUADIA_AGENCY_REPOSITORY", "off");
    const project = runWithSquadiaCompany(COMPANY_A, () => createAgencyProject({
      name: "Sem espelho", objective: "sales", offer: "Oferta", audience: "Público",
      investmentCents: 50000, days: 10,
    }));
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    expect(fs.existsSync(path.join(companyDir, AGENCY_REPOSITORY_DB_FILE))).toBe(false);
    expect(runWithSquadiaCompany(COMPANY_A, () => listAgencyProjectsRaw()).map((row) => row.id)).toContain(project.id);
    const diagnostics = agencyRepositoryDiagnostics(COMPANY_A, companyDir);
    expect(diagnostics).toMatchObject({ mode: "off", databasePath: null, counts: null });
    // Direct mirror calls are also a no-op in off mode.
    mirrorAgencyCollection("agency-projects.json", COMPANY_A, companyDir, []);
    expect(fs.existsSync(path.join(companyDir, AGENCY_REPOSITORY_DB_FILE))).toBe(false);
    // readAgencyCollection still works through JSON when the mirror is off.
    expect(runWithSquadiaCompany(COMPANY_A, () => readAgencyCollection("agency-projects.json"))).toHaveLength(1);
  });

  it("mirrors deliverables and experiments in the generic record repository with dual-read fallback", () => {
    const deliverable = { id: "del_1", title: "Copy aprovada", status: "draft", updatedAt: "2027-01-01T13:00:00.000Z", body: "x" };
    const experiment = { id: "exp_1", name: "Teste A/B", status: "running", updatedAt: "2027-01-01T13:05:00.000Z" };
    runWithSquadiaCompany(COMPANY_A, () => {
      mutateAgencyCollection("agency-deliverables.json", () => ({ rows: [deliverable], result: deliverable }));
      mutateAgencyCollection("agency-experiments.json", () => ({ rows: [experiment], result: experiment }));
    });
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    const dbPath = path.join(companyDir, AGENCY_REPOSITORY_DB_FILE);
    const provider = new SqliteDatabaseProvider(dbPath);
    try {
      const records = new SqliteRecordRepository(provider);
      expect(records.get("deliverables", COMPANY_A, "del_1")).toMatchObject({ title: "Copy aprovada" });
      expect(records.get("experiments", COMPANY_A, "exp_1")).toMatchObject({ name: "Teste A/B" });
    } finally {
      void provider.close();
    }
    // Repository fallback when the JSON files disappear.
    fs.rmSync(path.join(companyDir, "agency-deliverables.json"));
    fs.rmSync(path.join(companyDir, "agency-experiments.json"));
    expect(runWithSquadiaCompany(COMPANY_A, () => readAgencyCollection<{ id: string }>("agency-deliverables.json")).map((row) => row.id))
      .toEqual(["del_1"]);
    expect(runWithSquadiaCompany(COMPANY_A, () => readAgencyCollection<{ id: string }>("agency-experiments.json")).map((row) => row.id))
      .toEqual(["exp_1"]);
    expect(runWithSquadiaCompany(COMPANY_A, () => readAgencyCollection<{ status: string }>("agency-deliverables.json"))[0]?.status).toBe("draft");
    // Deletions propagate to the record repository mirror.
    runWithSquadiaCompany(COMPANY_A, () => {
      mutateAgencyCollection("agency-deliverables.json", () => ({ rows: [], result: null }));
    });
    const diagnostics = agencyRepositoryDiagnostics(COMPANY_A, companyDir);
    expect(diagnostics.counts).toMatchObject({ deliverables: 0, experiments: 1 });
  });
});
