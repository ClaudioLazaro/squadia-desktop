/**
 * SQLite adapter using Node's built-in `node:sqlite` (no native addon to ship).
 * PostgreSQL remains the default during transition; this adapter is opt-in.
 */
import { DatabaseSync } from "node:sqlite";

export type SqlParam = string | number | bigint | null | Uint8Array;

export interface SqliteQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface SqliteUnitOfWork {
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): SqliteQueryResult<T>;
  run(sql: string, params?: SqlParam[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface SqliteMigration {
  id: string;
  name: string;
  sql: string;
}

export class SqliteDatabaseProvider {
  readonly dialect = "sqlite" as const;
  readonly filePath: string;
  #db: DatabaseSync;
  #closed = false;
  #txChain: Promise<unknown> = Promise.resolve();
  #inTransaction = false;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.#db = new DatabaseSync(filePath);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA synchronous = NORMAL;");
  }

  get raw(): DatabaseSync {
    this.#assertOpen();
    return this.#db;
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error("sqlite_provider_closed");
  }

  #exec<T>(sql: string, params: SqlParam[], mode: "all" | "run" | "get"): T {
    this.#assertOpen();
    const statement = this.#db.prepare(sql);
    if (mode === "run") {
      const result = statement.run(...params);
      return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid } as T;
    }
    if (mode === "get") return (statement.get(...params) ?? null) as T;
    return statement.all(...params) as T;
  }

  querySync<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): SqliteQueryResult<T> {
    const rows = this.#exec<T[]>(sql, params, "all");
    return { rows, rowCount: rows.length };
  }

  runSync(sql: string, params: SqlParam[] = []): { changes: number; lastInsertRowid: number | bigint } {
    return this.#exec(sql, params, "run");
  }

  execSync(sql: string): void {
    this.#assertOpen();
    this.#db.exec(sql);
  }

  query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<SqliteQueryResult<T>> {
    return Promise.resolve().then(() => this.querySync<T>(sql, params as SqlParam[]));
  }

  /**
   * Synchronous transaction for callers that cannot await (server JSON routes).
   * Joins the ambient transaction when one is already open on this connection.
   */
  transactionSync<T>(work: () => T): T {
    this.#assertOpen();
    if (this.#inTransaction) return work();
    this.#inTransaction = true;
    this.#db.exec("BEGIN IMMEDIATE;");
    try {
      const result = work();
      this.#db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK;");
      } catch {
        // Preserve the original failure; rollback can fail if SQLite already aborted.
      }
      throw error;
    } finally {
      this.#inTransaction = false;
    }
  }

  /**
   * Serializes write transactions on this connection using BEGIN IMMEDIATE so
   * concurrent workers contend on SQLite's busy timeout instead of corrupting.
   */
  transaction<T>(work: (uow: SqliteUnitOfWork) => T | Promise<T>): Promise<T> {
    const run = (): Promise<T> => {
      this.#assertOpen();
      if (this.#inTransaction) return Promise.reject(new Error("sqlite_nested_transaction_unsupported"));
      this.#inTransaction = true;
      const rollback = () => {
        try {
          this.#db.exec("ROLLBACK;");
        } catch {
          // Preserve the original failure; rollback can fail if SQLite already aborted.
        }
        this.#inTransaction = false;
      };
      try {
        this.#db.exec("BEGIN IMMEDIATE;");
        const uow: SqliteUnitOfWork = {
          query: <R = Record<string, unknown>>(sql: string, params: SqlParam[] = []) => this.querySync<R>(sql, params),
          run: (sql: string, params: SqlParam[] = []) => this.runSync(sql, params),
        };
        const result = work(uow);
        if (result && typeof (result as Promise<T>).then === "function") {
          return Promise.resolve(result).then(
            (value) => {
              try {
                this.#db.exec("COMMIT;");
                return value;
              } finally {
                this.#inTransaction = false;
              }
            },
            (error) => {
              rollback();
              throw error;
            },
          );
        }
        // Synchronous transactions commit in the same tick. This matters when
        // two connections in the same process contend for SQLite's write lock:
        // yielding between BEGIN IMMEDIATE and COMMIT would make the busy
        // timeout block the JS thread that must release the lock.
        try {
          this.#db.exec("COMMIT;");
          return Promise.resolve(result);
        } catch (error) {
          rollback();
          return Promise.reject(error);
        } finally {
          if (!this.#inTransaction) {
            // already cleared by rollback
          } else {
            this.#inTransaction = false;
          }
        }
      } catch (error) {
        if (this.#inTransaction) rollback();
        return Promise.reject(error);
      }
    };
    const next = this.#txChain.then(run, run);
    this.#txChain = next.then(() => undefined, () => undefined);
    return next;
  }

  migrate(migrations: readonly SqliteMigration[]): { applied: string[]; skipped: string[] } {
    this.#assertOpen();
    this.#db.exec(`CREATE TABLE IF NOT EXISTS _squadia_migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );`);
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const migration of [...migrations].sort((a, b) => a.id.localeCompare(b.id))) {
      const exists = this.#db.prepare("SELECT 1 AS present FROM _squadia_migrations WHERE id = ?").get(migration.id) as { present?: number } | undefined;
      if (exists?.present === 1) {
        skipped.push(migration.id);
        continue;
      }
      this.#db.exec("BEGIN IMMEDIATE;");
      try {
        this.#db.exec(migration.sql);
        this.#db.prepare("INSERT INTO _squadia_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(migration.id, migration.name, Date.now());
        this.#db.exec("COMMIT;");
        applied.push(migration.id);
      } catch (error) {
        try {
          this.#db.exec("ROLLBACK;");
        } catch {
          // ignore
        }
        throw error;
      }
    }
    return { applied, skipped };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    await this.#txChain.catch(() => undefined);
    this.#closed = true;
    this.#db.close();
  }
}

/** Cursor-based event journal replacing LISTEN/NOTIFY on SQLite. */
export class SqliteEventJournal {
  #provider: SqliteDatabaseProvider;
  constructor(provider: SqliteDatabaseProvider) {
    this.#provider = provider;
    provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_event_journal (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      company_id TEXT,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );`);
    provider.runSync("CREATE INDEX IF NOT EXISTS squadia_event_journal_company_seq ON squadia_event_journal (company_id, seq);");
  }

  append(event: { id: string; type: string; companyId?: string | null; payload: unknown; createdAt?: number }): number {
    const result = this.#provider.runSync(
      "INSERT INTO squadia_event_journal (event_id, type, company_id, payload, created_at) VALUES (?, ?, ?, ?, ?)",
      [event.id, event.type, event.companyId ?? null, JSON.stringify(event.payload ?? null), event.createdAt ?? Date.now()],
    );
    return Number(result.lastInsertRowid);
  }

  readAfter(cursor: number, limit = 100, companyId?: string | null): Array<{ seq: number; id: string; type: string; companyId: string | null; payload: unknown; createdAt: number }> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const rows = companyId
      ? this.#provider.querySync<Record<string, any>>("SELECT * FROM squadia_event_journal WHERE seq > ? AND company_id = ? ORDER BY seq ASC LIMIT ?", [cursor, companyId, safeLimit]).rows
      : this.#provider.querySync<Record<string, any>>("SELECT * FROM squadia_event_journal WHERE seq > ? ORDER BY seq ASC LIMIT ?", [cursor, safeLimit]).rows;
    return rows.map((row) => ({ seq: Number(row.seq), id: String(row.event_id), type: String(row.type), companyId: row.company_id ?? null, payload: JSON.parse(String(row.payload)), createdAt: Number(row.created_at) }));
  }
}

/** Fencing lease table replacing PostgreSQL advisory locks / SELECT FOR UPDATE for simple locks. */
export class SqliteLeaseTable {
  #provider: SqliteDatabaseProvider;
  constructor(provider: SqliteDatabaseProvider) {
    this.#provider = provider;
    provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_locks (
      name TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      fencing_token INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );`);
  }

  acquire(name: string, owner: string, ttlMs: number, now = Date.now()): { acquired: true; fencingToken: number; expiresAt: number } | { acquired: false; owner: string; expiresAt: number } {
    return this.#acquireSync(name, owner, ttlMs, now);
  }

  #acquireSync(name: string, owner: string, ttlMs: number, now: number) {
    this.#provider.runSync("BEGIN IMMEDIATE;");
    try {
      const row = this.#provider.querySync<Record<string, any>>("SELECT * FROM squadia_locks WHERE name = ?", [name]).rows[0];
      if (row && String(row.owner) !== owner && Number(row.expires_at) > now) {
        this.#provider.runSync("COMMIT;");
        return { acquired: false as const, owner: String(row.owner), expiresAt: Number(row.expires_at) };
      }
      const nextToken = (row ? Number(row.fencing_token) : 0) + 1;
      const expiresAt = now + Math.max(1, ttlMs);
      this.#provider.runSync(
        "INSERT INTO squadia_locks (name, owner, fencing_token, expires_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, fencing_token = excluded.fencing_token, expires_at = excluded.expires_at, updated_at = excluded.updated_at",
        [name, owner, nextToken, expiresAt, now],
      );
      this.#provider.runSync("COMMIT;");
      return { acquired: true as const, fencingToken: nextToken, expiresAt };
    } catch (error) {
      try {
        this.#provider.runSync("ROLLBACK;");
      } catch {
        // ignore
      }
      throw error;
    }
  }

  renew(name: string, owner: string, fencingToken: number, ttlMs: number, now = Date.now()): boolean {
    const result = this.#provider.runSync(
      "UPDATE squadia_locks SET expires_at = ?, updated_at = ? WHERE name = ? AND owner = ? AND fencing_token = ?",
      [now + Math.max(1, ttlMs), now, name, owner, fencingToken],
    );
    return result.changes === 1;
  }

  release(name: string, owner: string, fencingToken: number): boolean {
    const result = this.#provider.runSync("DELETE FROM squadia_locks WHERE name = ? AND owner = ? AND fencing_token = ?", [name, owner, fencingToken]);
    return result.changes === 1;
  }

  /** Fencing check used before committing work guarded by a lease. */
  isCurrent(name: string, owner: string, fencingToken: number): boolean {
    const row = this.#provider.querySync<Record<string, any>>("SELECT owner, fencing_token FROM squadia_locks WHERE name = ?", [name]).rows[0];
    return Boolean(row && String(row.owner) === owner && Number(row.fencing_token) === fencingToken);
  }
}

/** Generic tenant-scoped document repository (JSON1 column) with company isolation. */
export class SqliteRecordRepository {
  #provider: SqliteDatabaseProvider;
  constructor(provider: SqliteDatabaseProvider) {
    this.#provider = provider;
    provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (collection, company_id, id)
    );`);
    provider.runSync("CREATE INDEX IF NOT EXISTS squadia_records_company_collection ON squadia_records (company_id, collection, updated_at);");
  }

  upsert(collection: string, companyId: string, id: string, data: unknown, now = Date.now()): { id: string; createdAt: number; updatedAt: number } {
    if (!collection || !companyId || !id) throw new Error("collection_company_id_required");
    const existing = this.#provider.querySync<Record<string, any>>("SELECT created_at FROM squadia_records WHERE collection = ? AND company_id = ? AND id = ?", [collection, companyId, id]).rows[0];
    const createdAt = existing ? Number(existing.created_at) : now;
    this.#provider.runSync(
      "INSERT INTO squadia_records (collection, id, company_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(collection, company_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
      [collection, id, companyId, JSON.stringify(data ?? null), createdAt, now],
    );
    return { id, createdAt, updatedAt: now };
  }

  get<T = unknown>(collection: string, companyId: string, id: string): T | null {
    const row = this.#provider.querySync<Record<string, any>>("SELECT data FROM squadia_records WHERE collection = ? AND company_id = ? AND id = ?", [collection, companyId, id]).rows[0];
    return row ? (JSON.parse(String(row.data)) as T) : null;
  }

  list<T = unknown>(collection: string, companyId: string, limit = 100): Array<{ id: string; data: T; updatedAt: number }> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const rows = this.#provider.querySync<Record<string, any>>("SELECT id, data, updated_at FROM squadia_records WHERE collection = ? AND company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [collection, companyId, safeLimit]).rows;
    return rows.map((row) => ({ id: String(row.id), data: JSON.parse(String(row.data)) as T, updatedAt: Number(row.updated_at) }));
  }

  listAll<T = unknown>(collection: string, companyId: string): Array<{ id: string; data: T; updatedAt: number }> {
    const rows = this.#provider.querySync<Record<string, any>>("SELECT id, data, updated_at FROM squadia_records WHERE collection = ? AND company_id = ? ORDER BY updated_at DESC, id ASC", [collection, companyId]).rows;
    return rows.map((row) => ({ id: String(row.id), data: JSON.parse(String(row.data)) as T, updatedAt: Number(row.updated_at) }));
  }

  delete(collection: string, companyId: string, id: string): boolean {
    return this.#provider.runSync("DELETE FROM squadia_records WHERE collection = ? AND company_id = ? AND id = ?", [collection, companyId, id]).changes === 1;
  }

  count(collection: string, companyId: string): number {
    const row = this.#provider.querySync<Record<string, any>>("SELECT COUNT(*) AS total FROM squadia_records WHERE collection = ? AND company_id = ?", [collection, companyId]).rows[0];
    return Number(row?.total ?? 0);
  }
}

export { AgencyRepository } from "./agency-repository.ts";
export { importLegacyJsonFile, extractLegacyRecords, type LegacyImportResult } from "./legacy-import.ts";
export { exportAgencyCompanyData, importAgencyCompanyExport, writeAgencyCompanyExport, checksumAgencyTables, AGENCY_EXPORT_SCHEMA, AGENCY_EXPORT_COLUMNS, type AgencyCompanyExport, type AgencyExportTable } from "./agency-export.ts";
