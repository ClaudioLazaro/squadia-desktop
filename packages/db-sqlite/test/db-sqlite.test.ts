import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider, SqliteEventJournal, SqliteLeaseTable, SqliteRecordRepository } from "../src/index.ts";

function tempDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "squadia-sqlite-")), "state.db");
}

test("migrations are transactional, idempotent and roll back failed batches", async () => {
  const provider = new SqliteDatabaseProvider(tempDb());
  try {
    const migrations = [
      { id: "001", name: "init", sql: "CREATE TABLE demo (id TEXT PRIMARY KEY, value INTEGER NOT NULL);" },
      { id: "002", name: "broken", sql: "CREATE TABLE other (id TEXT); INSERT INTO missing VALUES (1);" },
    ];
    const first = provider.migrate([migrations[0]!]);
    assert.deepEqual(first.applied, ["001"]);
    assert.deepEqual(provider.migrate([migrations[0]!]).skipped, ["001"]);
    assert.throws(() => provider.migrate([migrations[1]!]), /no such table: missing/);
    assert.equal(provider.querySync("SELECT id FROM _squadia_migrations ORDER BY id").rows.length, 1);
  } finally {
    await provider.close();
  }
});

test("record repository isolates tenants and rolls back failed transactions", async () => {
  const provider = new SqliteDatabaseProvider(tempDb());
  const repo = new SqliteRecordRepository(provider);
  try {
    repo.upsert("leads", "c1", "l1", { name: "Ana" }, 100);
    repo.upsert("leads", "c2", "l1", { name: "Other" }, 100);
    assert.deepEqual(repo.get("leads", "c1", "l1"), { name: "Ana" });
    assert.equal(repo.get("leads", "c3", "l1"), null);
    assert.deepEqual(repo.get("leads", "c2", "l1"), { name: "Other" });
    repo.upsert("leads", "c1", "l1", { name: "Ana 2" }, 200);
    assert.deepEqual(repo.get("leads", "c2", "l1"), { name: "Other" });
    assert.equal(repo.delete("leads", "c3", "l1"), false);
    assert.equal(repo.count("leads", "c1"), 1);
    assert.equal(repo.list("leads", "c1").length, 1);

    await assert.rejects(() => provider.transaction((uow) => {
      uow.run("INSERT INTO squadia_records (collection, id, company_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", ["projects", "p1", "c1", "{}", 1, 1]);
      throw new Error("boom");
    }), /boom/);
    assert.equal(repo.count("projects", "c1"), 0);

    await provider.transaction((uow) => {
      uow.run("INSERT INTO squadia_records (collection, id, company_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", ["projects", "p1", "c1", JSON.stringify({ ok: true }), 1, 1]);
    });
    assert.deepEqual(repo.get("projects", "c1", "p1"), { ok: true });
  } finally {
    await provider.close();
  }
});

test("event journal and fencing leases replace LISTEN/NOTIFY and advisory locks", async () => {
  const provider = new SqliteDatabaseProvider(tempDb());
  try {
    const journal = new SqliteEventJournal(provider);
    const first = journal.append({ id: "e1", type: "run.completed", companyId: "c1", payload: { ok: true } });
    journal.append({ id: "e2", type: "run.completed", companyId: "c2", payload: {} });
    const read = journal.readAfter(0, 10, "c1");
    assert.equal(read.length, 1);
    assert.equal(read[0]!.seq, first);
    assert.equal(journal.readAfter(first, 10).length, 1);

    const leases = new SqliteLeaseTable(provider);
    const acquired = leases.acquire("run:1", "worker-a", 100, 1000);
    assert.equal(acquired.acquired, true);
    if (!acquired.acquired) throw new Error("unexpected");
    const denied = leases.acquire("run:1", "worker-b", 100, 1050);
    assert.equal(denied.acquired, false);
    assert.equal(leases.renew("run:1", "worker-a", acquired.fencingToken, 100, 1050), true);
    assert.equal(leases.renew("run:1", "worker-b", acquired.fencingToken, 100, 1050), false);
    const takeover = leases.acquire("run:1", "worker-b", 100, 1200);
    assert.equal(takeover.acquired, true);
    if (!takeover.acquired) throw new Error("unexpected");
    assert.ok(takeover.fencingToken > acquired.fencingToken);
    assert.equal(leases.isCurrent("run:1", "worker-a", acquired.fencingToken), false);
    assert.equal(leases.isCurrent("run:1", "worker-b", takeover.fencingToken), true);
    assert.equal(leases.release("run:1", "worker-a", acquired.fencingToken), false);
  } finally {
    await provider.close();
  }
});

test("legacy JSON import is idempotent, quarantines corrupt input and never deletes originals", async () => {
  const { importLegacyJsonFile } = await import("../src/legacy-import.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-legacy-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "state.db"));
  try {
    const repo = new SqliteRecordRepository(provider);
    const valid = path.join(dir, "leads.json");
    fs.writeFileSync(valid, JSON.stringify([{ id: "l1", name: "Ana" }, { id: "l2", name: "Bia" }]));
    const first = importLegacyJsonFile({ provider, collection: "leads", companyId: "c1", filePath: valid, quarantineDir: path.join(dir, "q"), now: 100 });
    assert.equal(first.status, "imported");
    assert.equal(first.imported, 2);
    assert.equal(repo.count("leads", "c1"), 2);
    const second = importLegacyJsonFile({ provider, collection: "leads", companyId: "c1", filePath: valid, quarantineDir: path.join(dir, "q"), now: 200 });
    assert.equal(second.status, "skipped");
    assert.equal(repo.count("leads", "c1"), 2);

    const corrupt = path.join(dir, "broken.json");
    fs.writeFileSync(corrupt, "{not-json");
    const bad = importLegacyJsonFile({ provider, collection: "leads", companyId: "c1", filePath: corrupt, quarantineDir: path.join(dir, "q"), now: 300 });
    assert.equal(bad.status, "quarantined");
    assert.match(bad.error ?? "", /invalid_json/);
    assert.equal(fs.existsSync(corrupt), true);
    assert.equal(fs.existsSync(bad.quarantinePath!), true);
    assert.equal(repo.count("leads", "c1"), 2);

    const unsafe = path.join(dir, "unsafe.json");
    fs.writeFileSync(unsafe, JSON.stringify({ "../escape": { x: 1 } }));
    const unsafeResult = importLegacyJsonFile({ provider, collection: "leads", companyId: "c1", filePath: unsafe, quarantineDir: path.join(dir, "q"), now: 400 });
    assert.equal(unsafeResult.status, "quarantined");
    assert.match(unsafeResult.error ?? "", /unsafe_record_id/);
    assert.equal(repo.count("leads", "c1"), 2);
  } finally {
    await provider.close();
  }
});
