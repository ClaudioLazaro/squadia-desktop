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
  "squadia-instagram-schedules.json",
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
  "squadia-instagram-schedules.json": "schedules",
};

const handles = new Map<string, RepositoryHandle>();
/** Legacy JSON files that exist but are not a valid JSON array (never overwritten silently). */
const corruptedLegacyFiles = new Map<string, string>();

type JsonRecord = Record<string, unknown>;

function corruptionKey(handle: RepositoryHandle, fileName: string): string {
  return `${handle.filePath}\u0000${fileName}`;
}

export function legacyAgencyJsonCorruption(filePath: string, fileName: string): string | null {
  return corruptedLegacyFiles.get(`${filePath}\u0000${fileName}`) ?? null;
}

export class AgencyStorageCorruptionError extends Error {
  readonly code = "agency_storage_corrupt";
  readonly fileName: string;
  readonly filePath: string;
  constructor(filePath: string, fileName: string, detail: string) {
    super(`Arquivo de dados corrompido (${fileName}): ${detail}. O arquivo original foi preservado e não será sobrescrito.`);
    this.name = "AgencyStorageCorruptionError";
    this.filePath = filePath;
    this.fileName = fileName;
  }
}

/**
 * Validates a legacy/export JSON file without mutating it. Throws on corrupt
 * JSON so callers never treat corruption as an empty collection or overwrite it.
 */
export function assertLegacyAgencyJsonReadable(filePath: string, fileName: string): { exists: boolean; rows: unknown[]; raw: string | null } {
  if (!fs.existsSync(filePath)) return { exists: false, rows: [], raw: null };
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new AgencyStorageCorruptionError(filePath, fileName, `falha de leitura: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new AgencyStorageCorruptionError(filePath, fileName, `JSON inválido: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new AgencyStorageCorruptionError(filePath, fileName, "conteúdo não é uma lista JSON");
  }
  return { exists: true, rows: parsed, raw };
}

/** Atomically writes and verifies a JSON export snapshot of the canonical SQLite state. */
export function writeAgencyJsonSnapshot(
  companyId: string,
  dataDir: string,
  fileName: string,
  rows: unknown[],
  now = Date.now(),
): { path: string; checksum: string; bytes: number } {
  const filePath = path.join(dataDir, fileName);
  // Never overwrite a corrupted legacy file silently: fail closed first.
  assertLegacyAgencyJsonReadable(filePath, fileName);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(rows, null, 2);
  const checksum = sha256(serialized);
  const temp = `${filePath}.tmp-${process.pid}-${now}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(temp, serialized, { mode: 0o600 });
    const readBack = fs.readFileSync(temp, "utf8");
    if (readBack !== serialized || sha256(readBack) !== checksum) {
      throw new Error("export_checksum_mismatch");
    }
    fs.renameSync(temp, filePath);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
    markAgencyJsonExport(companyId, dataDir, fileName, checksum, {
      error: error instanceof Error ? error.message : String(error),
      now,
    });
    throw error;
  }
  markAgencyJsonExport(companyId, dataDir, fileName, checksum, { now });
  return { path: filePath, checksum, bytes: Buffer.byteLength(serialized) };
}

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

function ensureAgencyMetaTables(handle: RepositoryHandle): void {
  handle.provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_agency_json_imports (
    company_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    imported_at INTEGER NOT NULL,
    PRIMARY KEY (company_id, file_name)
  );`);
  handle.provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_agency_tombstones (
    company_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    record_id TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (company_id, file_name, record_id)
  );`);
  handle.provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_agency_json_exports (
    company_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    exported_at INTEGER NOT NULL,
    last_error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (company_id, file_name)
  );`);
}

function syncLegacyJsonFiles(companyId: string, dataDir: string, handle: RepositoryHandle): void {
  ensureAgencyMetaTables(handle);
  for (const fileName of AGENCY_REPOSITORY_FILES) {
    const filePath = path.join(dataDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      corruptedLegacyFiles.set(corruptionKey(handle, fileName), `read_failed: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const checksum = sha256(raw);
    const previous = handle.provider.querySync<{ checksum: string }>(
      "SELECT checksum FROM squadia_agency_json_imports WHERE company_id = ? AND file_name = ?",
      [companyId, fileName],
    ).rows[0];
    if (previous?.checksum === checksum) {
      corruptedLegacyFiles.delete(corruptionKey(handle, fileName));
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      // Keep corrupted legacy files untouched; canonical reads use SQLite and
      // fail closed only when SQLite has no recoverable data.
      corruptedLegacyFiles.set(corruptionKey(handle, fileName), `json_parse_failed: ${error instanceof Error ? error.message : String(error)}`);
      squadiaTelemetry.increment("squadia.repository.corrupted_json");
      squadiaTelemetry.log("error", "squadia.repository.corrupted_json", { companyId, fileName });
      continue;
    }
    if (!Array.isArray(parsed)) {
      corruptedLegacyFiles.set(corruptionKey(handle, fileName), "json_not_array");
      squadiaTelemetry.increment("squadia.repository.corrupted_json");
      squadiaTelemetry.log("error", "squadia.repository.corrupted_json", { companyId, fileName });
      continue;
    }
    corruptedLegacyFiles.delete(corruptionKey(handle, fileName));
    const rows = parsed.map(asRecord).filter((row): row is JsonRecord => row !== null);
    applyRows(handle, fileName, companyId, rows, { deleteMissing: false, source: "legacy_import" });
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
  options: { deleteMissing: boolean; source?: "canonical" | "legacy_import" },
): void {
  const { repo } = handle;
  const now = Date.now();
  const source = options.source ?? "canonical";
  handle.provider.transactionSync(() => {
    const tombstoned = new Set<string>();
    if (source === "legacy_import") {
      for (const row of handle.provider.querySync<{ record_id: string }>(
        "SELECT record_id FROM squadia_agency_tombstones WHERE company_id = ? AND file_name = ?",
        [companyId, fileName],
      ).rows) tombstoned.add(String(row.record_id));
    }
    const clearTombstone = (id: string) => {
      if (source !== "canonical") return;
      handle.provider.runSync(
        "DELETE FROM squadia_agency_tombstones WHERE company_id = ? AND file_name = ? AND record_id = ?",
        [companyId, fileName, id],
      );
    };
    const markTombstone = (id: string) => {
      if (source !== "canonical") return;
      handle.provider.runSync(
        `INSERT INTO squadia_agency_tombstones (company_id, file_name, record_id, deleted_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(company_id, file_name, record_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
        [companyId, fileName, id, now],
      );
    };
    const shouldSkip = (id: string): boolean => source === "legacy_import" && tombstoned.has(id);

    if (fileName === "squadia-leads.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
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
        for (const existing of repo.listLeadsAll(companyId)) {
          if (!ids.has(existing.id)) {
            repo.deleteLeadSync(companyId, existing.id);
            markTombstone(existing.id);
          }
        }
      }
      return;
    }
    if (fileName === "agency-projects.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
        repo.saveProjectSync(companyId, {
          id,
          name: typeof row.name === "string" && row.name.trim() ? row.name : id,
          status: typeof row.status === "string" ? row.status : "draft",
          data: row,
        }, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listProjectsAll(companyId)) {
          if (!ids.has(existing.id)) {
            repo.deleteProjectSync(companyId, existing.id);
            markTombstone(existing.id);
          }
        }
      }
      return;
    }
    if (fileName === "agency-approvals.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
        repo.upsertApprovalSync(companyId, toCoreApproval(companyId, row, id, parseTime(row.createdAt) ?? now));
      }
      if (options.deleteMissing) {
        for (const existing of repo.listApprovals(companyId)) {
          if (!ids.has(existing.id)) {
            repo.deleteApprovalSync(companyId, existing.id);
            markTombstone(existing.id);
          }
        }
      }
      return;
    }
    if (fileName === "agency-memory.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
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
        for (const existing of repo.listMemoryAll(companyId)) {
          if (!ids.has(existing.id)) {
            repo.deleteMemoryByIdSync(companyId, existing.id);
            markTombstone(existing.id);
          }
        }
      }
      return;
    }
    if (fileName === "agency-operations.json") {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
        repo.upsertOperationSync(companyId, toCoreOperation(companyId, row, id, now), row);
      }
      if (options.deleteMissing) {
        for (const existing of repo.listOperationRecordsAll(companyId)) {
          if (!ids.has(existing.operation.id)) {
            repo.deleteOperationSync(companyId, existing.operation.id);
            markTombstone(existing.operation.id);
          }
        }
      }
      return;
    }
    const collection = RECORD_COLLECTIONS[fileName];
    if (collection) {
      const ids = new Set<string>();
      for (const row of rows) {
        const id = rowId(row);
        if (!id || shouldSkip(id)) continue;
        ids.add(id);
        clearTombstone(id);
        handle.records.upsert(collection, companyId, id, row, parseTime(row.updatedAt) ?? parseTime(row.createdAt) ?? now);
      }
      if (options.deleteMissing) {
        for (const existing of handle.records.listAll(collection, companyId)) {
          if (!ids.has(existing.id)) {
            handle.records.delete(collection, companyId, existing.id);
            markTombstone(existing.id);
          }
        }
      }
    }
  });
}

function rowsFromRepository(handle: RepositoryHandle, fileName: string, companyId: string): JsonRecord[] {
  const { repo } = handle;
  if (fileName === "squadia-leads.json") {
    return repo.listLeadsAll(companyId).map((entry) => {
      const data = asRecord(entry.data);
      return data && typeof data.id === "string"
        ? data
        : { id: entry.id, name: entry.name, status: entry.status };
    });
  }
  if (fileName === "agency-projects.json") {
    return repo.listProjectsAll(companyId).map((entry) => {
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
    return repo.listMemoryAll(companyId).map((entry) => {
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
    return repo.listOperationRecordsAll(companyId).map(({ operation, data }) => {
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
    return handle.records.listAll(collection, companyId).map((entry) => {
      const data = asRecord(entry.data);
      return data && typeof data.id === "string" ? data : { id: entry.id };
    });
  }
  return [];
}

export function isMirroredAgencyFile(fileName: string): fileName is AgencyRepositoryFile {
  return (AGENCY_REPOSITORY_FILES as readonly string[]).includes(fileName);
}

function isMirroredFile(fileName: string): fileName is AgencyRepositoryFile {
  return isMirroredAgencyFile(fileName);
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

/**
 * Canonical SQLite read for an agency collection (all rows, no count cap).
 * Legacy JSON files are imported once per checksum; corrupted JSON never
 * becomes an empty collection (callers check corruption state and fail closed
 * when SQLite also has no data).
 */
export function readCanonicalAgencyCollection<T>(
  fileName: string,
  companyId: string,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): T[] {
  if (!isMirroredFile(fileName)) throw new Error(`agency_collection_unknown:${fileName}`);
  if (resolveAgencyRepositoryMode(env) === "off") throw new Error("agency_repository_mode_off");
  const handle = repositoryFor(companyId, dataDir);
  return rowsFromRepository(handle, fileName, companyId) as T[];
}

/**
 * Runs a complete read-modify-write against SQLite inside one BEGIN IMMEDIATE
 * transaction (serialized across processes by SQLite), replacing the
 * collection snapshot and recording tombstones for deleted ids.
 */
export function mutateCanonicalAgencyCollection<T, R>(
  fileName: string,
  companyId: string,
  dataDir: string,
  mutate: (rows: T[]) => { rows: T[]; result: R },
  env: Record<string, string | undefined> = process.env,
): { result: R; rows: T[] } {
  if (!isMirroredFile(fileName)) throw new Error(`agency_collection_unknown:${fileName}`);
  if (resolveAgencyRepositoryMode(env) === "off") throw new Error("agency_repository_mode_off");
  const handle = repositoryFor(companyId, dataDir);
  return handle.provider.transactionSync(() => {
    const current = rowsFromRepository(handle, fileName, companyId) as T[];
    const outcome = mutate(current);
    if (!outcome || !Array.isArray(outcome.rows)) throw new Error("agency_mutation_invalid");
    const rows = outcome.rows.map(asRecord).filter((row): row is JsonRecord => row !== null);
    applyRows(handle, fileName, companyId, rows, { deleteMissing: true, source: "canonical" });
    squadiaTelemetry.increment("squadia.repository.mirrored");
    return { result: outcome.result, rows: outcome.rows };
  });
}

export function replaceCanonicalAgencyCollection<T>(
  fileName: string,
  companyId: string,
  dataDir: string,
  rows: T[],
  env: Record<string, string | undefined> = process.env,
): T[] {
  return mutateCanonicalAgencyCollection<T, null>(fileName, companyId, dataDir, () => ({
    rows: Array.isArray(rows) ? rows : [],
    result: null,
  }), env).rows;
}

/** Records the verified checksum of an exported JSON snapshot and advances the import ledger. */
export function markAgencyJsonExport(
  companyId: string,
  dataDir: string,
  fileName: string,
  checksum: string,
  options: { error?: string; now?: number } = {},
): void {
  if (!isMirroredFile(fileName)) return;
  const handle = repositoryFor(companyId, dataDir);
  ensureAgencyMetaTables(handle);
  const now = options.now ?? Date.now();
  if (options.error) {
    handle.provider.runSync(
      `INSERT INTO squadia_agency_json_exports (company_id, file_name, checksum, exported_at, last_error, attempts)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(company_id, file_name) DO UPDATE SET checksum = excluded.checksum, exported_at = excluded.exported_at,
         last_error = excluded.last_error, attempts = squadia_agency_json_exports.attempts + 1`,
      [companyId, fileName, checksum, now, options.error.slice(0, 1000)],
    );
    return;
  }
  handle.provider.transactionSync(() => {
    handle.provider.runSync(
      `INSERT INTO squadia_agency_json_exports (company_id, file_name, checksum, exported_at, last_error, attempts)
       VALUES (?, ?, ?, ?, NULL, 1)
       ON CONFLICT(company_id, file_name) DO UPDATE SET checksum = excluded.checksum, exported_at = excluded.exported_at,
         last_error = NULL, attempts = squadia_agency_json_exports.attempts + 1`,
      [companyId, fileName, checksum, now],
    );
    // The exported snapshot is the current canonical view; prevent it from
    // being re-imported as "new legacy data" and resurrecting deleted rows.
    handle.provider.runSync(
      `INSERT INTO squadia_agency_json_imports (company_id, file_name, checksum, imported_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(company_id, file_name) DO UPDATE SET checksum = excluded.checksum, imported_at = excluded.imported_at`,
      [companyId, fileName, checksum, now],
    );
  });
}

export function readAgencyJsonExportState(
  companyId: string,
  dataDir: string,
  fileName: string,
): { checksum: string; exportedAt: number; lastError: string | null; attempts: number } | null {
  if (!isMirroredFile(fileName)) return null;
  try {
    const handle = repositoryFor(companyId, dataDir);
    ensureAgencyMetaTables(handle);
    const row = handle.provider.querySync<Record<string, any>>(
      "SELECT checksum, exported_at, last_error, attempts FROM squadia_agency_json_exports WHERE company_id = ? AND file_name = ?",
      [companyId, fileName],
    ).rows[0];
    if (!row) return null;
    return {
      checksum: String(row.checksum),
      exportedAt: Number(row.exported_at),
      lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
      attempts: Number(row.attempts ?? 0),
    };
  } catch {
    return null;
  }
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
  corruptedFiles?: string[];
  exports?: Record<string, { checksum: string | null; lastError: string | null; attempts: number }>;
  error?: string;
} {
  const mode = resolveAgencyRepositoryMode(env);
  const fileName = path.join(dataDir, AGENCY_REPOSITORY_DB_FILE);
  if (mode === "off" || !companyId) {
    return { mode, companyScoped: Boolean(companyId), databasePath: null, openHandles: handles.size, counts: null };
  }
  try {
    const handle = repositoryFor(companyId, dataDir);
    const corruptedFiles: string[] = [];
    const exports: Record<string, { checksum: string | null; lastError: string | null; attempts: number }> = {};
    for (const fileName of AGENCY_REPOSITORY_FILES) {
      const corruption = corruptedLegacyFiles.get(corruptionKey(handle, fileName));
      if (corruption) corruptedFiles.push(`${fileName}: ${corruption}`);
      const state = handle.provider.querySync<Record<string, any>>(
        "SELECT checksum, last_error, attempts FROM squadia_agency_json_exports WHERE company_id = ? AND file_name = ?",
        [companyId, fileName],
      ).rows[0];
      if (state) {
        exports[fileName] = {
          checksum: String(state.checksum),
          lastError: state.last_error === null || state.last_error === undefined ? null : String(state.last_error),
          attempts: Number(state.attempts ?? 0),
        };
      }
    }
    return {
      mode,
      companyScoped: true,
      databasePath: handle.filePath,
      openHandles: handles.size,
      counts: {
        leads: handle.repo.listLeadsAll(companyId).length,
        projects: handle.repo.listProjectsAll(companyId).length,
        approvals: handle.repo.listApprovals(companyId).length,
        memory: handle.repo.listMemoryAll(companyId).length,
        operations: handle.repo.listOperationRecordsAll(companyId).length,
        deliverables: handle.records.count("deliverables", companyId),
        experiments: handle.records.count("experiments", companyId),
      },
      corruptedFiles,
      exports,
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
  corruptedLegacyFiles.clear();
}
