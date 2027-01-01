import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineDatabaseProviderContractTests } from "../../contracts/test/database-contract.ts";
import { SqliteDatabaseProvider, SqliteEventJournal, SqliteLeaseTable } from "../src/index.ts";

defineDatabaseProviderContractTests("SQLite adapter", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-contract-sqlite-"));
  const file = path.join(dir, "contract.db");
  const provider = new SqliteDatabaseProvider(file);
  const journal = new SqliteEventJournal(provider);
  const leases = new SqliteLeaseTable(provider);
  const adapter = {
    provider: {
      query: <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => provider.query<T>(sql, params),
      migrate: async (migrations: readonly { id: string; name: string; sql: string }[]) => provider.migrate(migrations),
      transaction: <T>(work: (uow: { query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number }>; insert(sql: string, params?: unknown[]): Promise<void> }) => Promise<T>) =>
        provider.transaction(async (uow) => work({
          query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => uow.query<R>(sql, params as never),
          insert: async (sql: string, params: unknown[] = []) => { uow.run(sql, params as never); },
        })),
    },
    journal: {
      ensureSchema: async () => undefined,
      append: async (event: { id: string; type: string; companyId?: string | null; payload: unknown; createdAt?: number }) => journal.append(event),
      readAfter: async (cursor: number, limit?: number, companyId?: string | null) => journal.readAfter(cursor, limit, companyId),
    },
    leases: {
      ensureSchema: async () => undefined,
      acquire: async (name: string, owner: string, ttlMs: number, now?: number) => leases.acquire(name, owner, ttlMs, now),
      renew: async (name: string, owner: string, token: number, ttlMs: number, now?: number) => leases.renew(name, owner, token, ttlMs, now),
      release: async (name: string, owner: string, token: number) => leases.release(name, owner, token),
      isCurrent: async (name: string, owner: string, token: number) => leases.isCurrent(name, owner, token),
    },
    placeholders: { param: () => "?" },
  };
  return {
    adapter: adapter as never,
    cleanup: async () => {
      await provider.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
});
