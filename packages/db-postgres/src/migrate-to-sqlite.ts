/**
 * PostgreSQL -> SQLite migration for the SquadIA agency domain. Read-only on
 * the source, transactional and non-destructive on the destination (refuses a
 * destination that already has agency rows; rollback on any error), with
 * per-table counts and canonical SHA-256 checksums.
 */
import { createHash } from "node:crypto";
import type { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { AgencyRepository } from "../../db-sqlite/src/agency-repository.ts";
import { AGENCY_MIGRATIONS } from "../../core/src/index.ts";
import type { PgQueryable } from "./index.ts";

export const AGENCY_TABLES = ["agency_leads", "agency_projects", "agency_approvals", "agency_operations", "agency_memory"] as const;
export type AgencyTable = (typeof AGENCY_TABLES)[number];

const NUMERIC_COLUMNS: Record<AgencyTable, readonly string[]> = {
  agency_leads: ["created_at", "updated_at"],
  agency_projects: ["created_at", "updated_at"],
  agency_approvals: ["created_at", "decided_at"],
  agency_operations: ["attempts", "created_at", "updated_at", "finished_at"],
  agency_memory: ["created_at", "updated_at"],
};

const COLUMNS: Record<AgencyTable, readonly string[]> = {
  agency_leads: ["company_id", "id", "name", "status", "data", "created_at", "updated_at"],
  agency_projects: ["company_id", "id", "client_id", "name", "status", "data", "created_at", "updated_at"],
  agency_approvals: ["company_id", "id", "subject_type", "subject_id", "status", "requested_by", "decided_by", "decision_note", "data", "created_at", "decided_at"],
  agency_operations: ["company_id", "id", "idempotency_key", "request_hash", "state", "response", "error", "attempts", "created_at", "updated_at", "finished_at", "data"],
  agency_memory: ["company_id", "id", "scope", "key", "value", "created_at", "updated_at"],
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function checksumRows(rows: Array<Record<string, unknown>>): string {
  return createHash("sha256").update(canonicalJson(rows)).digest("hex");
}

function normalizeRow(table: AgencyTable, row: Record<string, unknown>): Record<string, unknown> {
  const numeric = new Set(NUMERIC_COLUMNS[table]);
  const output: Record<string, unknown> = {};
  for (const column of COLUMNS[table]) {
    const value = row[column];
    if (value === null || value === undefined) output[column] = null;
    else if (numeric.has(column)) output[column] = Number(value);
    else output[column] = typeof value === "object" ? JSON.stringify(value) : value;
  }
  return output;
}

export interface AgencyMigrationSnapshot {
  counts: Record<AgencyTable, number>;
  checksums: Record<AgencyTable, string>;
  checksum: string;
  rows: Record<AgencyTable, Array<Record<string, unknown>>>;
}

export async function readAgencyFromPostgres(pg: PgQueryable): Promise<AgencyMigrationSnapshot> {
  const rows = {} as Record<AgencyTable, Array<Record<string, unknown>>>;
  const counts = {} as Record<AgencyTable, number>;
  const checksums = {} as Record<AgencyTable, string>;
  const digest = createHash("sha256");
  for (const table of AGENCY_TABLES) {
    const result = await pg.query(`SELECT ${COLUMNS[table].join(", ")} FROM ${table} ORDER BY company_id ASC, id ASC`);
    const normalized = result.rows.map((row) => normalizeRow(table, row as Record<string, unknown>));
    rows[table] = normalized;
    counts[table] = normalized.length;
    checksums[table] = checksumRows(normalized);
    digest.update(table).update(":").update(String(normalized.length)).update(":").update(checksums[table]).update("\n");
  }
  return { counts, checksums, checksum: digest.digest("hex"), rows };
}

export function readAgencyFromSqlite(provider: SqliteDatabaseProvider): AgencyMigrationSnapshot {
  const rows = {} as Record<AgencyTable, Array<Record<string, unknown>>>;
  const counts = {} as Record<AgencyTable, number>;
  const checksums = {} as Record<AgencyTable, string>;
  const digest = createHash("sha256");
  for (const table of AGENCY_TABLES) {
    const result = provider.querySync<Record<string, unknown>>(`SELECT ${COLUMNS[table].join(", ")} FROM ${table} ORDER BY company_id ASC, id ASC`);
    const normalized = result.rows.map((row) => normalizeRow(table, row));
    rows[table] = normalized;
    counts[table] = normalized.length;
    checksums[table] = checksumRows(normalized);
    digest.update(table).update(":").update(String(normalized.length)).update(":").update(checksums[table]).update("\n");
  }
  return { counts, checksums, checksum: digest.digest("hex"), rows };
}

export interface AgencyMigrationReport {
  dryRun: boolean;
  source: { counts: Record<AgencyTable, number>; checksums: Record<AgencyTable, string>; checksum: string };
  target?: { counts: Record<AgencyTable, number>; checksums: Record<AgencyTable, string>; checksum: string };
  migratedRows: number;
}

const MIGRATION_LEDGER_TABLE = "squadia_agency_migrations";
const MIGRATION_ID = "pg_to_sqlite_v1";

function checksumOfRows(rows: Record<AgencyTable, Array<Record<string, unknown>>>): {
  counts: Record<AgencyTable, number>;
  checksums: Record<AgencyTable, string>;
  checksum: string;
} {
  const counts = {} as Record<AgencyTable, number>;
  const checksums = {} as Record<AgencyTable, string>;
  const digest = createHash("sha256");
  for (const table of AGENCY_TABLES) {
    counts[table] = rows[table].length;
    checksums[table] = checksumRows(rows[table]);
    digest.update(table).update(":").update(String(rows[table].length)).update(":").update(checksums[table]).update("\n");
  }
  return { counts, checksums, checksum: digest.digest("hex") };
}

export async function migrateAgencyToSqlite(options: {
  pg: PgQueryable;
  provider: SqliteDatabaseProvider | null;
  apply?: boolean;
}): Promise<AgencyMigrationReport> {
  const apply = options.apply === true;
  const source = await readAgencyFromPostgres(options.pg);
  const migratedRows = Object.values(source.counts).reduce((sum, count) => sum + count, 0);
  if (!apply) {
    return {
      dryRun: true,
      source: { counts: source.counts, checksums: source.checksums, checksum: source.checksum },
      migratedRows,
    };
  }
  if (!options.provider) throw new Error("sqlite_provider_required_for_apply");
  const provider = options.provider;
  new AgencyRepository(provider); // ensures versioned schema/migrations exist
  provider.runSync(`CREATE TABLE IF NOT EXISTS ${MIGRATION_LEDGER_TABLE} (
    migration_id TEXT PRIMARY KEY,
    source_checksum TEXT NOT NULL,
    target_checksum TEXT NOT NULL,
    migrated_rows INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  );`);

  // Idempotent resume: an already-completed migration with the same source is a no-op.
  const previous = provider.querySync<Record<string, unknown>>(
    `SELECT source_checksum, target_checksum FROM ${MIGRATION_LEDGER_TABLE} WHERE migration_id = ?`,
    [MIGRATION_ID],
  ).rows[0];
  if (previous) {
    if (String(previous.source_checksum) !== source.checksum) {
      throw new Error(`migration_already_applied_with_different_source:${String(previous.source_checksum)}`);
    }
    const current = readAgencyFromSqlite(provider);
    if (current.checksum !== String(previous.target_checksum)) {
      throw new Error(`migration_target_diverged:${current.checksum}`);
    }
    return {
      dryRun: false,
      source: { counts: source.counts, checksums: source.checksums, checksum: source.checksum },
      target: { counts: current.counts, checksums: current.checksums, checksum: current.checksum },
      migratedRows,
    };
  }

  // Non-destructive guard: refuse when the destination already has agency rows.
  for (const table of AGENCY_TABLES) {
    const existing = provider.querySync<{ total: number | string }>(`SELECT COUNT(*) AS total FROM ${table}`).rows[0];
    if (Number(existing?.total ?? 0) > 0) throw new Error(`target_not_empty:${table}`);
  }

  await provider.transaction((uow) => {
    for (const table of AGENCY_TABLES) {
      const columns = COLUMNS[table];
      const placeholders = columns.map(() => "?").join(", ");
      const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`;
      for (const row of source.rows[table]) {
        uow.run(sql, columns.map((column) => row[column] as never));
      }
    }
    // Verify counts + canonical SHA-256 BEFORE COMMIT: any mismatch rolls back
    // the entire migration (no partially applied state).
    const verifiedRows = {} as Record<AgencyTable, Array<Record<string, unknown>>>;
    for (const table of AGENCY_TABLES) {
      const columns = COLUMNS[table];
      const result = uow.query<Record<string, unknown>>(
        `SELECT ${columns.join(", ")} FROM ${table} ORDER BY company_id ASC, id ASC`,
      );
      verifiedRows[table] = result.rows.map((row) => normalizeRow(table, row));
    }
    const verified = checksumOfRows(verifiedRows);
    if (verified.checksum !== source.checksum) {
      throw new Error(`migration_checksum_mismatch:source=${source.checksum}:target=${verified.checksum}`);
    }
    uow.run(
      `INSERT INTO ${MIGRATION_LEDGER_TABLE} (migration_id, source_checksum, target_checksum, migrated_rows, applied_at) VALUES (?, ?, ?, ?, ?)`,
      [MIGRATION_ID, source.checksum, verified.checksum, migratedRows, Date.now()],
    );
  });

  const target = readAgencyFromSqlite(provider);
  if (target.checksum !== source.checksum) {
    throw new Error(`migration_checksum_mismatch:source=${source.checksum}:target=${target.checksum}`);
  }
  return {
    dryRun: false,
    source: { counts: source.counts, checksums: source.checksums, checksum: source.checksum },
    target: { counts: target.counts, checksums: target.checksums, checksum: target.checksum },
    migratedRows,
  };
}
