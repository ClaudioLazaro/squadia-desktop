/**
 * Per-company logical export/import for the SquadIA agency domain (SQLite).
 * Exports carry canonical SHA-256 checksums; imports validate schema/checksum,
 * are transactional, refuse to merge into a company that already has agency
 * rows, and leave all other companies untouched.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabaseProvider } from "./index.ts";
import { AgencyRepository } from "./agency-repository.ts";
import { AGENCY_MIGRATIONS, validateTenantCompanyId } from "../../core/src/index.ts";

export const AGENCY_EXPORT_SCHEMA = "squadia.agency.company-export.v1";

export const AGENCY_EXPORT_COLUMNS = {
  agency_leads: ["company_id", "id", "name", "status", "data", "created_at", "updated_at"],
  agency_projects: ["company_id", "id", "client_id", "name", "status", "data", "created_at", "updated_at"],
  agency_approvals: ["company_id", "id", "subject_type", "subject_id", "status", "requested_by", "decided_by", "decision_note", "data", "created_at", "decided_at"],
  agency_operations: ["company_id", "id", "idempotency_key", "request_hash", "state", "response", "error", "attempts", "created_at", "updated_at", "finished_at", "data"],
  agency_memory: ["company_id", "id", "scope", "key", "value", "created_at", "updated_at"],
} as const;

export type AgencyExportTable = keyof typeof AGENCY_EXPORT_COLUMNS;
export type AgencyExportTables = Record<AgencyExportTable, Array<Record<string, unknown>>>;

export interface AgencyCompanyExport {
  schema: typeof AGENCY_EXPORT_SCHEMA;
  version: 1;
  companyId: string;
  exportedAt: number;
  tables: AgencyExportTables;
  counts: Record<AgencyExportTable, number>;
  checksum: string;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function checksumAgencyTables(tables: AgencyExportTables): string {
  return createHash("sha256").update(canonicalJson(tables)).digest("hex");
}

function normalizeTables(raw: AgencyExportTables): AgencyExportTables {
  const tables = {} as AgencyExportTables;
  for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
    tables[table] = [...(raw[table] ?? [])]
      .map((row) => {
        const normalized: Record<string, unknown> = {};
        for (const column of AGENCY_EXPORT_COLUMNS[table]) normalized[column] = row[column] ?? null;
        return normalized;
      })
      .sort((left, right) => {
        const leftKey = `${String(left.company_id)}\u0000${String(left.id)}`;
        const rightKey = `${String(right.company_id)}\u0000${String(right.id)}`;
        return leftKey.localeCompare(rightKey);
      });
  }
  return tables;
}

export function exportAgencyCompanyData(provider: SqliteDatabaseProvider, companyId: string, now = Date.now()): AgencyCompanyExport {
  const company = validateTenantCompanyId(companyId);
  new AgencyRepository(provider);
  const tables = {} as AgencyExportTables;
  const counts = {} as Record<AgencyExportTable, number>;
  for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
    const columns = AGENCY_EXPORT_COLUMNS[table];
    const rows = provider.querySync<Record<string, unknown>>(
      `SELECT ${columns.join(", ")} FROM ${table} WHERE company_id = ? ORDER BY id ASC`,
      [company],
    ).rows;
    tables[table] = rows.map((row) => {
      const normalized: Record<string, unknown> = {};
      for (const column of columns) normalized[column] = row[column] ?? null;
      return normalized;
    });
    counts[table] = tables[table].length;
  }
  return { schema: AGENCY_EXPORT_SCHEMA, version: 1, companyId: company, exportedAt: now, tables, counts, checksum: checksumAgencyTables(tables) };
}

export function writeAgencyCompanyExport(provider: SqliteDatabaseProvider, companyId: string, destinationPath: string, now = Date.now()): { path: string; export: AgencyCompanyExport; bytes: number } {
  const destination = path.resolve(destinationPath);
  if (fs.existsSync(destination)) throw new Error("export_destination_exists");
  const exported = exportAgencyCompanyData(provider, companyId, now);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = `${destination}.tmp-${process.pid}-${now}`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(exported, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, destination);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return { path: destination, export: exported, bytes: fs.statSync(destination).size };
}

export async function importAgencyCompanyExport(provider: SqliteDatabaseProvider, source: string | AgencyCompanyExport): Promise<{ companyId: string; counts: Record<AgencyExportTable, number>; checksum: string }> {
  const parsed: unknown = typeof source === "string" ? JSON.parse(fs.readFileSync(source, "utf8")) : source;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("agency_export_invalid");
  const payload = parsed as Partial<AgencyCompanyExport>;
  if (payload.schema !== AGENCY_EXPORT_SCHEMA || payload.version !== 1 || !payload.tables || !payload.companyId) {
    throw new Error("agency_export_schema_invalid");
  }
  const company = validateTenantCompanyId(payload.companyId);
  for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
    if (!Array.isArray(payload.tables[table])) throw new Error(`agency_export_table_missing:${table}`);
    for (const row of payload.tables[table]!) {
      if (String((row as Record<string, unknown>).company_id) !== company) throw new Error("agency_export_company_mismatch");
    }
  }
  const tables = normalizeTables(payload.tables as AgencyExportTables);
  const checksum = checksumAgencyTables(tables);
  if (typeof payload.checksum !== "string" || payload.checksum !== checksum) throw new Error("agency_export_checksum_mismatch");
  new AgencyRepository(provider);
  return await provider.transaction((uow) => {
    for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
      const existing = uow.query<Record<string, unknown>>(`SELECT COUNT(*) AS total FROM ${table} WHERE company_id = ?`, [company]).rows[0];
      if (Number(existing?.total ?? 0) > 0) throw new Error(`target_not_empty:${table}`);
    }
    for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
      const columns = AGENCY_EXPORT_COLUMNS[table];
      const placeholders = columns.map(() => "?").join(", ");
      for (const row of tables[table]) {
        uow.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`, columns.map((column) => row[column] as never));
      }
    }
    const verified = {} as AgencyExportTables;
    for (const table of Object.keys(AGENCY_EXPORT_COLUMNS) as AgencyExportTable[]) {
      const columns = AGENCY_EXPORT_COLUMNS[table];
      const rows = uow.query<Record<string, unknown>>(`SELECT ${columns.join(", ")} FROM ${table} WHERE company_id = ? ORDER BY id ASC`, [company]).rows;
      verified[table] = rows.map((row) => {
        const normalized: Record<string, unknown> = {};
        for (const column of columns) normalized[column] = row[column] ?? null;
        return normalized;
      });
    }
    const verifiedChecksum = checksumAgencyTables(verified);
    if (verifiedChecksum !== checksum) throw new Error("agency_export_verification_failed");
    return { companyId: company, counts: payload.counts ?? {}, checksum: verifiedChecksum } as { companyId: string; counts: Record<AgencyExportTable, number>; checksum: string };
  });
}
