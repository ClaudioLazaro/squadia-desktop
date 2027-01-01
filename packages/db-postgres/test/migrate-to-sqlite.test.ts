import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import { AgencyRepository } from "../../db-sqlite/src/agency-repository.ts";
import { PostgresDatabaseProvider } from "../src/index.ts";
import { PostgresAgencyRepository } from "../src/agency-repository.ts";
import { migrateAgencyToSqlite, readAgencyFromSqlite } from "../src/migrate-to-sqlite.ts";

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

test("migrates agency data PG -> SQLite with dry-run, checksum validation, rollback and non-destructive guard", async (t) => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
    return t.skip("embedded-postgres fixture unavailable on this runner");
  }
  const entry = findEmbeddedPostgresEntry();
  if (!entry) return t.skip("embedded-postgres package unavailable");
  const { default: EmbeddedPostgres } = await import(entry);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-pg-sqlite-"));
  const port = await freePort();
  const cluster = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), user: "postgres", password: "postgres", port, persistent: false });
  let client: any = null;
  let pgProvider: PostgresDatabaseProvider | null = null;
  let sqlite: SqliteDatabaseProvider | null = null;
  let rollbackDb: SqliteDatabaseProvider | null = null;
  try {
    await cluster.initialise();
    await cluster.start();
    await cluster.createDatabase("squadia_migrate");
    client = cluster.getPgClient("squadia_migrate", "127.0.0.1");
    await client.connect();
    pgProvider = new PostgresDatabaseProvider({ query: (text: string, params?: unknown[]) => client!.query(text, params) });
    const pgRepo = await PostgresAgencyRepository.open(pgProvider);
    await pgRepo.saveLead("c1", { id: "l1", name: "Ana", data: { source: "site" } }, 100);
    await pgRepo.saveProject("c1", { id: "p1", name: "Campanha", status: "active", data: { budget: 250 } }, 100);
    await pgRepo.saveProject("c2", { id: "p2", name: "Outra", data: { budget: 10 } }, 100);
    const approval = await pgRepo.recordApproval("c1", { id: "a1", subjectType: "campaign", subjectId: "p1", requestedBy: "agent" }, 100);
    await pgRepo.decideApproval("c1", approval.id, "approved", "owner", "ok", 200);
    const op = await pgRepo.beginOperation("c1", { idempotencyKey: "k1", requestHash: "h1", id: "op1", now: 100 });
    await pgRepo.completeOperation("c1", op.operation.id, { state: "completed", response: { externalId: "x1" }, now: 200 });
    await pgRepo.saveMemory("c1", { scope: "brand", key: "tone", value: { voice: "direct" } }, 100);

    const dryRun = await migrateAgencyToSqlite({ pg: pgProvider, provider: null, apply: false });
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.source.counts.agency_projects, 2);
    assert.equal(dryRun.source.counts.agency_operations, 1);
    assert.equal(dryRun.migratedRows, 6);

    sqlite = new SqliteDatabaseProvider(path.join(dir, "target.db"));
    const applied = await migrateAgencyToSqlite({ pg: pgProvider, provider: sqlite, apply: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.target!.checksum, applied.source.checksum);
    assert.deepEqual(applied.target!.counts, applied.source.counts);
    const sqliteRepo = new AgencyRepository(sqlite);
    assert.equal(sqliteRepo.getProject("c1", "p1")?.name, "Campanha");
    assert.equal(sqliteRepo.getApproval("c1", "a1")?.status, "approved");
    assert.equal(sqliteRepo.getOperationByKey("c1", "k1")?.state, "completed");

    // Re-applying with the same source checksum is an idempotent no-op (resume).
    const resumed = await migrateAgencyToSqlite({ pg: pgProvider!, provider: sqlite!, apply: true });
    assert.equal(resumed.target!.checksum, resumed.source.checksum);
    assert.equal(readAgencyFromSqlite(sqlite).counts.agency_projects, 2);

    // Transactional rollback: a failing trigger aborts the migration and no partial rows remain.
    rollbackDb = new SqliteDatabaseProvider(path.join(dir, "rollback.db"));
    new AgencyRepository(rollbackDb); // create schema
    rollbackDb.execSync("CREATE TRIGGER fail_ops BEFORE INSERT ON agency_operations BEGIN SELECT RAISE(ABORT, 'forced_failure'); END;");
    await assert.rejects(() => migrateAgencyToSqlite({ pg: pgProvider!, provider: rollbackDb!, apply: true }), /forced_failure/);
    const afterFailure = readAgencyFromSqlite(rollbackDb);
    assert.equal(Object.values(afterFailure.counts).reduce((sum, count) => sum + count, 0), 0);
    rollbackDb.execSync("DROP TRIGGER fail_ops;");
    const retried = await migrateAgencyToSqlite({ pg: pgProvider, provider: rollbackDb, apply: true });
    assert.equal(retried.target!.checksum, retried.source.checksum);
  } finally {
    await rollbackDb?.close().catch(() => undefined);
    await sqlite?.close().catch(() => undefined);
    await pgProvider?.close().catch(() => undefined);
    await client?.end?.().catch(() => undefined);
    await cluster.stop().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
