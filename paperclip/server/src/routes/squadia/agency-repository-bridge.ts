/**
 * Dual-read / dual-write bridge between the legacy company-scoped JSON
 * collections and the transactional SQLite AgencyRepository shared package.
 *
 * - Legacy JSON stays the primary store and is never deleted or rewritten by
 *   migration (data legado preservado).
 * - Every mutation mirrors the resulting rows into agency_leads/projects/
 *   approvals/operations/memory through AgencyRepository (canonical columns
 *   plus the full JSON payload so reconstruction is lossless).
 * - Reads merge JSON first and fall back to repository rows for ids missing
 *   from JSON, so a truncated/missing JSON file still recovers from SQLite.
 * - Existing JSON files are imported once per checksum into the repository
 *   (squadia_agency_json_imports ledger) when the repository is first opened.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AgencyRepository, SqliteDatabaseProvider, SqliteRecordRepository } from "@squadia/db-sqlite";
import type { AgencyApproval as CoreAgencyApproval, AgencyOperation as CoreAgencyOperation } from "@squadia/core";
import { squadiaTelemetry } from "../../services/squadia/telemetry.js";

export type AgencyRepositoryMode = "dual" | "sqlite" | "off";

export const AGENCY_REPOSITORY_FILES = [
  "squadia-leads.json",
  "agency-projects.json",
  "agency-approvals.json",
  "agency-memory.json",
  "agency-operations.json",
  "agency-deliverables.json",
  "agency-experiments.json",
] as const;

export type AgencyRepositoryFile = (typeof AGENCY_REPOSITORY_FILES)[number];

export const AGENCY_REPOSITORY_DB_FILE = "agency-repository.sqlite";

interface RepositoryHandle {
  provider: SqliteDatabaseProvider;
  repo: AgencyRepository;
  records: SqliteRecordRepository;
  filePath: string;
}

const RECORD_COLLECTIONS: Record<string, string> = {
  "agency-deliverables.json": "deliverables",
  "agency-experiments.json": "experiments",
};

const handles = new Map<string, RepositoryHandle>();

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function parseTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function rowId(row: JsonRecord): string | null {
  return typeof row.id === "string" && row.id.trim() ? row.id : null;
}

export function resolveAgencyRepositoryMode(
  env: Record<string, string | undefined> = process.env,
): AgencyRepositoryMode {
  const raw = String(env.SQUADIA_AGENCY_REPOSITORY ?? "dual").trim().toLowerCase();
  if (raw === "off" || raw === "0" || raw === "false" || raw === "disabled") return "off";
  if (raw === "sqlite" || raw === "repo" || raw === "repository") return "sqlite";
  return "dual";
}

function mapApprovalStatus(status: unknown): CoreAgencyApproval["status"] {
  if (status === "approved") return "approved";
  if (status === "pending") return "pending";
  return "rejected";
}

function toCoreApproval(companyId: string, row: JsonRecord, id: string, now: number): CoreAgencyApproval {
  const decisions = Array.isArray(row.decisions) ? row.decisions.map(asRecord).filter(Boolean) as JsonRecord[] : [];
  const lastDecision = decisions.length > 0 ? decisions[decisions.length - 1] : null;
  return {
    id,
    companyId,
    subjectType: typeof row.type === "string" ? row.type : "approval",
    subjectId: typeof row.resourceId === "string" ? row.resourceId : id,
    status: mapApprovalStatus(row.status),
    requestedBy: typeof row.ownerAgentKey === "string" ? row.ownerAgentKey : typeof row.requestedBy === "string" ? row.requestedBy : null,
    decidedBy: typeof row.decidedBy === "string" ? row.decidedBy : lastDecision && typeof lastDecision.actor === "string" ? lastDecision.actor : null,
    decisionNote: typeof row.decisionNote === "string" ? row.decisionNote : lastDecision && typeof lastDecision.note === "string" ? lastDecision.note : null,
    data: row,
    createdAt: parseTime(row.createdAt) ?? now,
    decidedAt: parseTime(row.decidedAt) ?? (lastDecision ? parseTime(lastDecision.at) : null),
  };
}

function mapOperationState(state: unknown): CoreAgencyOperation["state"] {
  if (state === "confirmed" || state === "reconciled" || state === "completed") return "completed";
  if (state === "failed") return "failed";
  if (state === "unknown") return "unknown";
  if (state === "requested" || state === "pending") return "pending";
  return "failed";
}

function toCoreOperation(companyId: string, row: JsonRecord, id: string, now: number): CoreAgencyOperation {
  const state = mapOperationState(row.state);
  const createdAt = parseTime(row.createdAt) ?? now;
  const updatedAt = parseTime(row.updatedAt) ?? createdAt;
  const finishedAt = state === "pending" || state === "unknown"
    ? null
    : parseTime(row.confirmedAt) ?? parseTime(row.reconciledAt) ?? updatedAt;
  return {
    id,
    companyId,
    idempotencyKey: typeof row.idempotencyKey === "string" && row.idempotencyKey.trim() ? row.idempotencyKey : id,
    requestHash: typeof row.requestHash === "string" ? row.requestHash : "",
    state,
    response: row.response ?? null,
    error: typeof row.error === "string" ? row.error : null,
    attempts: typeof row.attempts === "number" && Number.isFinite(row.attempts) ? row.attempts : 1,
    createdAt,
    updatedAt,
    finishedAt,
  };
}

function repositoryFor(companyId: string, dataDir: string): RepositoryHandle {
  const filePath = path.join(dataDir, AGENCY_REPOSITORY_DB_FILE);
  const cached = handles.get(filePath);
  if (cached) return cached;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const provider = new SqliteDatabaseProvider(filePath);
  const repo = new AgencyRepository(provider);
  const records = new SqliteRecordRepository(provider);
  const handle: RepositoryHandle = { provider, repo, records, filePath };
  handles.set(filePath, handle);
  try {
    syncLegacyJsonFiles(companyId, dataDir, handle);
  } catch (error) {
    squadiaTelemetry.log("warn", "squadia.repository.legacy_import_failed", {
      companyId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return handle;
}

function syncLegacyJsonFiles(companyId: string, dataDir: string, handle: RepositoryHandle): void {
  handle.provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_agency_json_imports (
    company_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    imported_at INTEGER NOT NULL,
    PRIMARY KEY (company_id, file_name)
  );`);
  for (const fileName of AGENCY_REPOSITORY_FILES) {
    const filePath = path.join(dataDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const checksum = sha256(raw);
    const previous = handle.provider.querySync<{ checksum: string }>(
      "SELECT checksum FROM squadia_agency_json_imports WHERE company_id = ? AND file_name = ?",
      [companyId, fileName],
    ).rows[0];
    if (previous?.checksum === checksum) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Keep corrupted legacy files untouched; reads stay JSON-first and fail as before.
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const rows = parsed.map(asRecord).filter((row): row is JsonRecord => row !== null);
    applyRows(handle, fileName, companyId, rows, { deleteMissing: false });
    handle.provider.runSync(
      `INSERT INTO squadia_agency_json_imports (company_id, file_name, checksum, imported_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(company_id, file_name) DO UPDATE SET checksum = excluded.checksum, imported_at = excluded.imported_at`,
      [companyId, fileName, checksum, Date.now()],
    );
    squadiaTelemetry.increment("squadia.repository.legacy_imported");
  }
}

function applyRows(
  handle: RepositoryHandle,
  fileName: string,
  companyId: string,
  rows: JsonRecord[],
  options: { deleteMissing: boolean },
): void {
  const { repo } = handle;
  const now = Date.now();
  handle.provider.transactionSync(() => {
    if (fileName === "squadia-leads.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        const name = typeof row.name === "string" && row.name.trim()
          ? row.name
          : String(row.email ?? row.phone ?? "Lead");
        repo.saveLeadSync(companyId, {
          id,
          name,
          status: typeof row.status === "string" ? row.status : "novo",
          data: row,
        }, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listLeads(companyId, 1000)) {
          if (!ids.has(existing.id)) repo.deleteLeadSync(companyId, existing.id);
        }
      }
      return;
    }
    if (fileName === "agency-projects.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        repo.saveProjectSync(companyId, {
          id,
          name: typeof row.name === "string" && row.name.trim() ? row.name : id,
          status: typeof row.status === "string" ? row.status : "draft",
          data: row,
        }, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listProjects(companyId, 1000)) {
          if (!ids.has(existing.id)) repo.deleteProjectSync(companyId, existing.id);
        }
      }
      return;
    }
    if (fileName === "agency-approvals.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        repo.upsertApprovalSync(companyId, toCoreApproval(companyId, row, id, parseTime(row.createdAt) ?? now));
      }
      if (options.deleteMissing) {
        for (const existing of repo.listApprovals(companyId)) {
          if (!ids.has(existing.id)) repo.deleteApprovalSync(companyId, existing.id);
        }
      }
      return;
    }
    if (fileName === "agency-memory.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        // Scope/key can change when a memory entry is edited; key on id and
        // replace the previous row so the unique index never keeps a stale copy.
        repo.deleteMemoryByIdSync(companyId, id);
        repo.saveMemorySync(companyId, {
          id,
          scope: typeof row.kind === "string" && row.kind.trim() ? row.kind : "note",
          key: id,
          value: row,
        }, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listMemory(companyId, 1000)) {
          if (!ids.has(existing.id)) repo.deleteMemoryByIdSync(companyId, existing.id);
        }
      }
      return;
    }
    if (fileName === "agency-operations.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        repo.upsertOperationSync(companyId, toCoreOperation(companyId, row, id, now), row);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listOperationRecords(companyId, 2000)) {
          if (!ids.has(existing.operation.id)) repo.deleteOperationSync(companyId, existing.operation.id);
        }
      }
      return;
    }
    const collection = RECORD_COLLECTIONS[fileName];
    if (collection) {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id) continue;
        ids.add(id);
        handle.records.upsert(collection, companyId, id, row, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of handle.records.list(collection, companyId, 1000)) {
          if (!ids.has(existing.id)) handle.records.delete(collection, companyId, existing.id);
        }
      }
    }
  });
}

function rowsFromRepository(handle: RepositoryHandle, fileName: string, companyId: string): JsonRecord[] {
  const { repo } = handle;
  if (fileName === "squadia-leads.json") {
    return repo.listLeads(companyId, 1000).map((entry) => {
      const data = asRecord(entry.data);
      return data && typeof data.id === "string"
        ? data
        : { id: entry.id, name: entry.name, status: entry.status };
    });
  }
  if (fileName === "agency-projects.json") {
    return repo.listProjects(companyId, 1000).map((entry) => {
      const data = asRecord(entry.data);
      return data && typeof data.id === "string"
        ? data
        : { id: entry.id, name: entry.name, status: entry.status };
    });
  }
  if (fileName === "agency-approvals.json") {
    return repo.listApprovals(companyId).map((approval) => {
      const data = asRecord(approval.data);
      if (data && typeof data.id === "string") return data;
      return {
        id: approval.id,
        companyId: approval.companyId,
        type: approval.subjectType,
        resourceType: approval.subjectType,
        resourceId: approval.subjectId,
        status: approval.status,
        createdAt: new Date(approval.createdAt).toISOString(),
        updatedAt: new Date(approval.decidedAt ?? approval.createdAt).toISOString(),
      };
    });
  }
  if (fileName === "agency-memory.json") {
    return repo.listMemory(companyId, 1000).map((entry) => {
      const data = asRecord(entry.value);
      return data && typeof data.id === "string"
        ? data
        : {
            id: entry.id,
            kind: entry.scope,
            title: entry.key,
            content: "",
            status: "active",
            updatedAt: new Date(entry.updatedAt).toISOString(),
          };
    });
  }
  if (fileName === "agency-operations.json") {
    return repo.listOperationRecords(companyId, 2000).map(({ operation, data }) => {
      const full = asRecord(data);
      if (full && typeof full.id === "string") return full;
      const localState = operation.state === "pending"
        ? "requested"
        : operation.state === "completed"
          ? "confirmed"
          : operation.state;
      return {
        id: operation.id,
        companyId: operation.companyId,
        idempotencyKey: operation.idempotencyKey,
        action: "",
        provider: "",
        resourceType: "",
        resourceId: null,
        state: localState,
        requestHash: operation.requestHash,
        requestSummary: {},
        response: operation.response,
        error: operation.error,
        attempts: operation.attempts,
        createdAt: new Date(operation.createdAt).toISOString(),
        updatedAt: new Date(operation.updatedAt).toISOString(),
        confirmedAt: operation.state === "completed" ? new Date(operation.finishedAt ?? operation.updatedAt).toISOString() : null,
        reconciledAt: null,
      };
    });
  }
  const collection = RECORD_COLLECTIONS[fileName];
  if (collection) {
    return handle.records.list(collection, companyId, 1000).map((entry) => {
      const data = asRecord(entry.data);
      return data && typeof data.id === "string" ? data : { id: entry.id };
    });
  }
  return [];
}

function isMirroredFile(fileName: string): fileName is AgencyRepositoryFile {
  return (AGENCY_REPOSITORY_FILES as readonly string[]).includes(fileName);
}

function mergeById<T>(
  jsonRows: T[],
  repoRows: T[],
  prefer: "json" | "repo",
): T[] {
  const keyOf = (row: T): string | null => {
    const record = asRecord(row);
    return record ? rowId(record) : null;
  };
  const map = new Map<string, T>();
  const anonymous: T[] = [];
  const primary = prefer === "repo" ? repoRows : jsonRows;
  const secondary = prefer === "repo" ? jsonRows : repoRows;
  for (const row of primary) {
    const id = keyOf(row);
    if (id) map.set(id, row);
    else anonymous.push(row);
  }
  for (const row of secondary) {
    const id = keyOf(row);
    if (!id) {
      anonymous.push(row);
      continue;
    }
    if (!map.has(id)) map.set(id, row);
  }
  return [...map.values(), ...anonymous];
}

/**
 * Reads mirrored rows for a legacy JSON collection. Returns [] when the
 * repository is disabled, unavailable or the file is not mirrored.
 */
export function readRepositoryAgencyCollection<T>(
  fileName: string,
  companyId: string | null,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): T[] {
  if (!companyId || !isMirroredFile(fileName)) return [];
  const mode = resolveAgencyRepositoryMode(env);
  if (mode === "off") return [];
  try {
    const handle = repositoryFor(companyId, dataDir);
    return rowsFromRepository(handle, fileName, companyId) as T[];
  } catch (error) {
    squadiaTelemetry.increment("squadia.repository.read_failed");
    squadiaTelemetry.log("warn", "squadia.repository.read_failed", {
      companyId,
      fileName,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** Mirrors the complete collection snapshot (upsert all, delete removed ids). */
export function mirrorAgencyCollection(
  fileName: string,
  companyId: string | null,
  dataDir: string,
  rows: unknown[],
  env: Record<string, string | undefined> = process.env,
): void {
  if (!companyId || !isMirroredFile(fileName)) return;
  if (resolveAgencyRepositoryMode(env) === "off") return;
  try {
    const handle = repositoryFor(companyId, dataDir);
    applyRows(
      handle,
      fileName,
      companyId,
      rows.map(asRecord).filter((row): row is JsonRecord => row !== null),
      { deleteMissing: true },
    );
    squadiaTelemetry.increment("squadia.repository.mirrored");
  } catch (error) {
    squadiaTelemetry.increment("squadia.repository.write_failed");
    squadiaTelemetry.log("warn", "squadia.repository.write_failed", {
      companyId,
      fileName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function mergeAgencyCollection<T>(
  jsonRows: T[],
  fileName: string,
  companyId: string | null,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): T[] {
  if (!companyId || !isMirroredFile(fileName)) return jsonRows;
  const mode = resolveAgencyRepositoryMode(env);
  if (mode === "off") return jsonRows;
  const repoRows = readRepositoryAgencyCollection<T>(fileName, companyId, dataDir, env);
  if (repoRows.length === 0) return jsonRows;
  return mergeById(jsonRows, repoRows, mode === "sqlite" ? "repo" : "json");
}

export function agencyRepositoryDiagnostics(
  companyId: string | null,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): {
  mode: AgencyRepositoryMode;
  companyScoped: boolean;
  databasePath: string | null;
  openHandles: number;
  counts: Record<string, number> | null;
  error?: string;
} {
  const mode = resolveAgencyRepositoryMode(env);
  const fileName = path.join(dataDir, AGENCY_REPOSITORY_DB_FILE);
  if (mode === "off" || !companyId) {
    return { mode, companyScoped: Boolean(companyId), databasePath: null, openHandles: handles.size, counts: null };
  }
  try {
    const handle = repositoryFor(companyId, dataDir);
    return {
      mode,
      companyScoped: true,
      databasePath: handle.filePath,
      openHandles: handles.size,
      counts: {
        leads: handle.repo.listLeads(companyId, 1000).length,
        projects: handle.repo.listProjects(companyId, 1000).length,
        approvals: handle.repo.listApprovals(companyId).length,
        memory: handle.repo.listMemory(companyId, 1000).length,
        operations: handle.repo.listOperationRecords(companyId, 2000).length,
        deliverables: handle.records.count("deliverables", companyId),
        experiments: handle.records.count("experiments", companyId),
      },
    };
  } catch (error) {
    return {
      mode,
      companyScoped: true,
      databasePath: fileName,
      openHandles: handles.size,
      counts: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Closes cached SQLite handles (tests and graceful shutdown). */
export function closeAgencyRepositoryHandles(): void {
  for (const handle of handles.values()) {
    try {
      void handle.provider.close();
    } catch {
      // Best-effort cleanup; process exit closes remaining descriptors.
    }
  }
  handles.clear();
}
