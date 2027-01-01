/**
 * PostgreSQL adapter behind the shared DatabaseProvider/UnitOfWork contract.
 * Accepts an injected pg-compatible executor (pool wrapper with connect, or a
 * single pg.Client) so it does not require a hard dependency at import time.
 */
export type PgParam = unknown;

export interface PgQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface PgQueryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

export interface PgConnectable extends PgQueryable {
  connect?: () => Promise<PgQueryable & { release?: () => void }>;
  end?: () => Promise<void>;
}

export interface PostgresUnitOfWork {
  query<T = Record<string, unknown>>(sql: string, params?: PgParam[]): Promise<PgQueryResult<T>>;
  insert(sql: string, params?: PgParam[]): Promise<void>;
}

export interface PostgresMigration {
  id: string;
  name: string;
  sql: string;
}

export class PostgresDatabaseProvider {
  readonly dialect = "postgresql" as const;
  #executor: PgConnectable;
  #txChain: Promise<unknown> = Promise.resolve();

  constructor(executor: PgConnectable) {
    this.#executor = executor;
  }

  async query<T = Record<string, unknown>>(sql: string, params: PgParam[] = []): Promise<PgQueryResult<T>> {
    const result = await this.#executor.query<T>(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }

  async transaction<T>(work: (uow: PostgresUnitOfWork) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const client = typeof this.#executor.connect === "function" ? await this.#executor.connect() : this.#executor;
      const uow: PostgresUnitOfWork = {
        query: async <R = Record<string, unknown>>(sql: string, params: PgParam[] = []) => {
          const result = await client.query<R>(sql, params);
          return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
        },
        insert: async (sql: string, params: PgParam[] = []) => {
          await client.query(sql, params);
        },
      };
      try {
        await client.query("BEGIN");
        const value = await work(uow);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        if (client !== this.#executor && typeof (client as { release?: () => void }).release === "function") {
          (client as { release: () => void }).release();
        }
      }
    };
    const next = this.#txChain.then(run, run);
    this.#txChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async migrate(migrations: readonly PostgresMigration[]): Promise<{ applied: string[]; skipped: string[] }> {
    await this.#executor.query(`CREATE TABLE IF NOT EXISTS _squadia_migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at BIGINT NOT NULL
    )`);
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const migration of [...migrations].sort((a, b) => a.id.localeCompare(b.id))) {
      const existing = await this.#executor.query<{ present: number }>("SELECT 1 AS present FROM _squadia_migrations WHERE id = $1", [migration.id]);
      if (existing.rows.length > 0) {
        skipped.push(migration.id);
        continue;
      }
      await this.transaction(async (uow) => {
        await uow.insert(migration.sql);
        await uow.insert("INSERT INTO _squadia_migrations (id, name, applied_at) VALUES ($1, $2, $3)", [migration.id, migration.name, Date.now()]);
      });
      applied.push(migration.id);
    }
    return { applied, skipped };
  }

  async close(): Promise<void> {
    await this.#txChain.catch(() => undefined);
    if (typeof this.#executor.end === "function") await this.#executor.end();
  }
}

/** Cursor journal replacing LISTEN/NOTIFY with a pollable durable table. */
export class PostgresEventJournal {
  #provider: PostgresDatabaseProvider;

  constructor(provider: PostgresDatabaseProvider) {
    this.#provider = provider;
  }

  async ensureSchema(): Promise<void> {
    await this.#provider.query(`CREATE TABLE IF NOT EXISTS squadia_event_journal (
      seq BIGSERIAL PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      company_id TEXT,
      payload JSONB NOT NULL,
      created_at BIGINT NOT NULL
    )`);
    await this.#provider.query("CREATE INDEX IF NOT EXISTS squadia_event_journal_company_seq ON squadia_event_journal (company_id, seq)");
  }

  async append(event: { id: string; type: string; companyId?: string | null; payload: unknown; createdAt?: number }): Promise<number> {
    const result = await this.#provider.query<{ seq: string | number }>(
      "INSERT INTO squadia_event_journal (event_id, type, company_id, payload, created_at) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING seq",
      [event.id, event.type, event.companyId ?? null, JSON.stringify(event.payload ?? null), event.createdAt ?? Date.now()],
    );
    return Number(result.rows[0]?.seq);
  }

  async readAfter(cursor: number, limit = 100, companyId?: string | null): Promise<Array<{ seq: number; id: string; type: string; companyId: string | null; payload: unknown; createdAt: number }>> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = companyId
      ? await this.#provider.query<Record<string, any>>("SELECT * FROM squadia_event_journal WHERE seq > $1 AND company_id = $2 ORDER BY seq ASC LIMIT $3", [cursor, companyId, safeLimit])
      : await this.#provider.query<Record<string, any>>("SELECT * FROM squadia_event_journal WHERE seq > $1 ORDER BY seq ASC LIMIT $2", [cursor, safeLimit]);
    return result.rows.map((row) => ({
      seq: Number(row.seq),
      id: String(row.event_id),
      type: String(row.type),
      companyId: row.company_id ?? null,
      payload: row.payload,
      createdAt: Number(row.created_at),
    }));
  }
}

/** Fencing lease table using SELECT ... FOR UPDATE inside a transaction. */
export class PostgresLeaseTable {
  #provider: PostgresDatabaseProvider;

  constructor(provider: PostgresDatabaseProvider) {
    this.#provider = provider;
  }

  async ensureSchema(): Promise<void> {
    await this.#provider.query(`CREATE TABLE IF NOT EXISTS squadia_locks (
      name TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      fencing_token BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`);
  }

  async acquire(name: string, owner: string, ttlMs: number, now = Date.now()): Promise<{ acquired: true; fencingToken: number; expiresAt: number } | { acquired: false; owner: string; expiresAt: number }> {
    return this.#provider.transaction(async (uow) => {
      const result = await uow.query<Record<string, any>>("SELECT * FROM squadia_locks WHERE name = $1 FOR UPDATE", [name]);
      const row = result.rows[0];
      if (row && String(row.owner) !== owner && Number(row.expires_at) > now) {
        return { acquired: false as const, owner: String(row.owner), expiresAt: Number(row.expires_at) };
      }
      const nextToken = (row ? Number(row.fencing_token) : 0) + 1;
      const expiresAt = now + Math.max(1, ttlMs);
      await uow.insert(
        "INSERT INTO squadia_locks (name, owner, fencing_token, expires_at, updated_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (name) DO UPDATE SET owner = EXCLUDED.owner, fencing_token = EXCLUDED.fencing_token, expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at",
        [name, owner, nextToken, expiresAt, now],
      );
      return { acquired: true as const, fencingToken: nextToken, expiresAt };
    });
  }

  async renew(name: string, owner: string, fencingToken: number, ttlMs: number, now = Date.now()): Promise<boolean> {
    const result = await this.#provider.query(
      "UPDATE squadia_locks SET expires_at = $1, updated_at = $2 WHERE name = $3 AND owner = $4 AND fencing_token = $5",
      [now + Math.max(1, ttlMs), now, name, owner, fencingToken],
    );
    return result.rowCount === 1;
  }

  async release(name: string, owner: string, fencingToken: number): Promise<boolean> {
    const result = await this.#provider.query("DELETE FROM squadia_locks WHERE name = $1 AND owner = $2 AND fencing_token = $3", [name, owner, fencingToken]);
    return result.rowCount === 1;
  }

  async isCurrent(name: string, owner: string, fencingToken: number): Promise<boolean> {
    const result = await this.#provider.query<Record<string, any>>("SELECT owner, fencing_token FROM squadia_locks WHERE name = $1", [name]);
    const row = result.rows[0];
    return Boolean(row && String(row.owner) === owner && Number(row.fencing_token) === fencingToken);
  }
}


/** Generic tenant-scoped document repository mirroring SqliteRecordRepository. */
export class PostgresRecordRepository {
  #provider: PostgresDatabaseProvider;

  constructor(provider: PostgresDatabaseProvider) {
    this.#provider = provider;
  }

  async ensureSchema(): Promise<void> {
    await this.#provider.query(`CREATE TABLE IF NOT EXISTS squadia_records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      data JSONB NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (collection, company_id, id)
    )`);
    await this.#provider.query("CREATE INDEX IF NOT EXISTS squadia_records_company_collection ON squadia_records (company_id, collection, updated_at)");
  }

  static async open(provider: PostgresDatabaseProvider): Promise<PostgresRecordRepository> {
    const repo = new PostgresRecordRepository(provider);
    await repo.ensureSchema();
    return repo;
  }

  async upsert(collection: string, companyId: string, id: string, data: unknown, now = Date.now()): Promise<{ id: string; createdAt: number; updatedAt: number }> {
    if (!collection || !companyId || !id) throw new Error("collection_company_id_required");
    const existing = await this.#provider.query<{ created_at: string | number }>(
      "SELECT created_at FROM squadia_records WHERE collection = $1 AND company_id = $2 AND id = $3",
      [collection, companyId, id],
    );
    const createdAt = existing.rows[0] ? Number(existing.rows[0].created_at) : now;
    await this.#provider.query(
      `INSERT INTO squadia_records (collection, id, company_id, data, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (collection, company_id, id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [collection, id, companyId, JSON.stringify(data ?? null), createdAt, now],
    );
    return { id, createdAt, updatedAt: now };
  }

  async get<T = unknown>(collection: string, companyId: string, id: string): Promise<T | null> {
    const result = await this.#provider.query<{ data: unknown }>(
      "SELECT data FROM squadia_records WHERE collection = $1 AND company_id = $2 AND id = $3",
      [collection, companyId, id],
    );
    const row = result.rows[0];
    if (!row) return null;
    return (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as T;
  }

  async list<T = unknown>(collection: string, companyId: string, limit = 100): Promise<Array<{ id: string; data: T; updatedAt: number }>> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = await this.#provider.query<{ id: string; data: unknown; updated_at: string | number }>(
      "SELECT id, data, updated_at FROM squadia_records WHERE collection = $1 AND company_id = $2 ORDER BY updated_at DESC, id ASC LIMIT $3",
      [collection, companyId, safeLimit],
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      data: (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as T,
      updatedAt: Number(row.updated_at),
    }));
  }

  async delete(collection: string, companyId: string, id: string): Promise<boolean> {
    const result = await this.#provider.query(
      "DELETE FROM squadia_records WHERE collection = $1 AND company_id = $2 AND id = $3",
      [collection, companyId, id],
    );
    return (result.rowCount ?? 0) === 1;
  }

  async count(collection: string, companyId: string): Promise<number> {
    const result = await this.#provider.query<{ total: string | number }>(
      "SELECT COUNT(*) AS total FROM squadia_records WHERE collection = $1 AND company_id = $2",
      [collection, companyId],
    );
    return Number(result.rows[0]?.total ?? 0);
  }
}
