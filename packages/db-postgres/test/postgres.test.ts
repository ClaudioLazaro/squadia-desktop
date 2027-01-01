import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { defineDatabaseProviderContractTests } from "../../contracts/test/database-contract.ts";
import { PostgresDatabaseProvider, PostgresEventJournal, PostgresLeaseTable } from "../src/index.ts";

function findEmbeddedPostgresEntry(): string | null {
  const base = path.resolve(import.meta.dirname, "../../../paperclip/node_modules/.pnpm");
  if (!fs.existsSync(base)) return null;
  const entry = fs.readdirSync(base).find((name) => name.startsWith("embedded-postgres@"));
  if (!entry) return null;
  const candidate = path.join(base, entry, "node_modules", "embedded-postgres", "dist", "index.js");
  return fs.existsSync(candidate) ? candidate : null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function unavailableAdapter(): never {
  const unused = async () => { throw new Error("fixture unavailable"); };
  return {
    provider: { query: unused, transaction: unused, migrate: unused },
    journal: { ensureSchema: unused, append: unused, readAfter: unused },
    leases: { ensureSchema: unused, acquire: unused, renew: unused, release: unused, isCurrent: unused },
    placeholders: { param: () => "?" },
  } as never;
}

defineDatabaseProviderContractTests("PostgreSQL adapter", async () => {
  if (process.platform === "win32") {
    return { adapter: unavailableAdapter(), cleanup: async () => undefined, skip: "embedded-postgres contract test skipped on win32 harness" };
  }
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    return { adapter: unavailableAdapter(), cleanup: async () => undefined, skip: "embedded-postgres refuses to run as root" };
  }
  const entry = findEmbeddedPostgresEntry();
  if (!entry) {
    return { adapter: unavailableAdapter(), cleanup: async () => undefined, skip: "embedded-postgres package unavailable" };
  }
  const { default: EmbeddedPostgres } = await import(entry);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-contract-pg-"));
  const port = await freePort();
  const cluster = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), user: "postgres", password: "postgres", port, persistent: false });
  await cluster.initialise();
  await cluster.start();
  await cluster.createDatabase("squadia_contract");
  const client = cluster.getPgClient("squadia_contract", "127.0.0.1");
  await client.connect();
  const executor = { query: (text: string, params?: unknown[]) => client.query(text, params) };
  const provider = new PostgresDatabaseProvider(executor);
  const journal = new PostgresEventJournal(provider);
  const leases = new PostgresLeaseTable(provider);
  const adapter = {
    provider: {
      query: <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => provider.query<T>(sql, params),
      migrate: (migrations: readonly { id: string; name: string; sql: string }[]) => provider.migrate(migrations),
      transaction: <T>(work: (uow: { query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number }>; insert(sql: string, params?: unknown[]): Promise<void> }) => Promise<T>) =>
        provider.transaction((uow) => work({
          query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
            const result = await uow.query<R>(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
          },
          insert: (sql: string, params: unknown[] = []) => uow.insert(sql, params),
        })),
    },
    journal: {
      ensureSchema: () => journal.ensureSchema(),
      append: (event: { id: string; type: string; companyId?: string | null; payload: unknown; createdAt?: number }) => journal.append(event),
      readAfter: (cursor: number, limit?: number, companyId?: string | null) => journal.readAfter(cursor, limit, companyId),
    },
    leases: {
      ensureSchema: () => leases.ensureSchema(),
      acquire: (name: string, owner: string, ttlMs: number, now?: number) => leases.acquire(name, owner, ttlMs, now),
      renew: (name: string, owner: string, token: number, ttlMs: number, now?: number) => leases.renew(name, owner, token, ttlMs, now),
      release: (name: string, owner: string, token: number) => leases.release(name, owner, token),
      isCurrent: (name: string, owner: string, token: number) => leases.isCurrent(name, owner, token),
    },
    placeholders: { param: (index: number) => `$${index}` },
  };
  return {
    adapter: adapter as never,
    cleanup: async () => {
      await provider.close().catch(() => undefined);
      await client.end().catch(() => undefined);
      await cluster.stop().catch(() => undefined);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
});
