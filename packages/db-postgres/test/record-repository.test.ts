import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PostgresDatabaseProvider, PostgresRecordRepository } from "../src/index.ts";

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

test("PostgreSQL record repository isolates tenants and mirrors SQLite semantics", async (t) => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
    return t.skip("embedded-postgres fixture unavailable on this runner");
  }
  const entry = findEmbeddedPostgresEntry();
  if (!entry) return t.skip("embedded-postgres package unavailable");
  const { default: EmbeddedPostgres } = await import(entry);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-records-pg-"));
  const port = await freePort();
  const cluster = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), user: "postgres", password: "postgres", port, persistent: false });
  await cluster.initialise();
  await cluster.start();
  await cluster.createDatabase("squadia_records");
  const client = cluster.getPgClient("squadia_records", "127.0.0.1");
  await client.connect();
  const provider = new PostgresDatabaseProvider({ query: (text: string, params?: unknown[]) => client.query(text, params) });
  try {
    const repo = await PostgresRecordRepository.open(provider);
    await repo.upsert("deliverables", "c1", "d1", { title: "Copy", status: "draft" }, 100);
    await repo.upsert("deliverables", "c2", "d1", { title: "Other" }, 100);
    await repo.upsert("experiments", "c1", "e1", { name: "Teste", status: "running" }, 100);
    assert.deepEqual(await repo.get("deliverables", "c1", "d1"), { title: "Copy", status: "draft" });
    assert.equal(await repo.get("deliverables", "c3", "d1"), null);
    assert.deepEqual((await repo.get("deliverables", "c2", "d1") as { title: string }).title, "Other");
    await repo.upsert("deliverables", "c1", "d1", { title: "Copy v2", status: "approved" }, 200);
    assert.deepEqual(await repo.get("deliverables", "c1", "d1"), { title: "Copy v2", status: "approved" });
    assert.equal(await repo.count("deliverables", "c1"), 1);
    assert.equal(await repo.count("deliverables", "c2"), 1);
    assert.equal(await repo.count("experiments", "c1"), 1);
    assert.deepEqual((await repo.list<{ title: string }>("deliverables", "c1")).map((row) => row.data.title), ["Copy v2"]);
    assert.equal(await repo.delete("deliverables", "c3", "d1"), false);
    assert.equal(await repo.delete("deliverables", "c1", "d1"), true);
    assert.equal(await repo.count("deliverables", "c1"), 0);
    await assert.rejects(() => repo.upsert("deliverables", "", "d1", {}), /collection_company_id_required/);
  } finally {
    await provider.close().catch(() => undefined);
    await client.end().catch(() => undefined);
    await cluster.stop().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
