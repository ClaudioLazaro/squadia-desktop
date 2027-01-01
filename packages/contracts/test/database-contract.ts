/**
 * Shared adapter contract tests. Both SQLite and PostgreSQL implementations run
 * the same behavioral assertions (migrations, rollback, journal cursor, fencing).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

export interface DatabaseContractAdapter {
  provider: {
    query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
    migrate?(migrations: readonly { id: string; name: string; sql: string }[]): Promise<{ applied: string[]; skipped: string[] }>;
    transaction<T>(work: (uow: { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>; insert(sql: string, params?: unknown[]): Promise<void> }) => Promise<T>): Promise<T>;
  };
  journal: {
    ensureSchema(): Promise<void>;
    append(event: { id: string; type: string; companyId?: string | null; payload: unknown; createdAt?: number }): Promise<number>;
    readAfter(cursor: number, limit?: number, companyId?: string | null): Promise<Array<{ seq: number; id: string; type: string; companyId: string | null; payload: unknown; createdAt: number }>>;
  };
  leases: {
    ensureSchema(): Promise<void>;
    acquire(name: string, owner: string, ttlMs: number, now?: number): Promise<{ acquired: true; fencingToken: number; expiresAt: number } | { acquired: false; owner: string; expiresAt: number }>;
    renew(name: string, owner: string, fencingToken: number, ttlMs: number, now?: number): Promise<boolean>;
    release(name: string, owner: string, fencingToken: number): Promise<boolean>;
    isCurrent(name: string, owner: string, fencingToken: number): Promise<boolean>;
  };
  placeholders: { param(index: number): string };
}

export function defineDatabaseProviderContractTests(label: string, createAdapter: () => Promise<{ adapter: DatabaseContractAdapter; cleanup: () => Promise<void>; skip?: string }>): void {
  test(`${label}: migrations are transactional and idempotent`, async (t) => {
    const setup = await createAdapter();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const { query, migrate } = setup.adapter.provider;
      await assert.rejects(() => query("SELECT * FROM contract_missing_table"), /no such table|does not exist/i);
      assert.ok(migrate, "adapter must expose migrate");
      const migrations = [
        { id: "contract_001", name: "create", sql: "CREATE TABLE contract_migrated (id TEXT PRIMARY KEY)" },
        { id: "contract_002", name: "broken", sql: "INSERT INTO contract_missing_table VALUES (1)" },
      ];
      const first = await migrate!([migrations[0]!]);
      assert.deepEqual(first.applied, ["contract_001"]);
      assert.deepEqual((await migrate!([migrations[0]!])).skipped, ["contract_001"]);
      await assert.rejects(() => migrate!([migrations[1]!]), /no such table|does not exist/i);
      const rows = await query<Record<string, any>>("SELECT id FROM _squadia_migrations ORDER BY id");
      assert.deepEqual(rows.rows.map((row) => String(row.id)), ["contract_001"]);
    } finally {
      await setup.cleanup();
    }
  });

  test(`${label}: transaction commits and rolls back atomically`, async (t) => {
    const setup = await createAdapter();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const { provider, placeholders } = setup.adapter;
      await provider.query("CREATE TABLE contract_tx (id TEXT PRIMARY KEY, value INTEGER NOT NULL)").catch(() => undefined);
      await provider.query("DELETE FROM contract_tx");
      await provider.transaction(async (uow) => {
        await uow.insert(`INSERT INTO contract_tx (id, value) VALUES (${placeholders.param(1)}, ${placeholders.param(2)})`, ["a", 1]);
      });
      const committed = await provider.query<Record<string, any>>("SELECT id, value FROM contract_tx ORDER BY id");
      assert.deepEqual(committed.rows.map((row) => [row.id, Number(row.value)]), [["a", 1]]);
      await assert.rejects(() => provider.transaction(async (uow) => {
        await uow.insert(`INSERT INTO contract_tx (id, value) VALUES (${placeholders.param(1)}, ${placeholders.param(2)})`, ["b", 2]);
        throw new Error("boom");
      }), /boom/);
      const after = await provider.query<Record<string, any>>("SELECT id FROM contract_tx ORDER BY id");
      assert.deepEqual(after.rows.map((row) => String(row.id)), ["a"]);
    } finally {
      await setup.cleanup();
    }
  });

  test(`${label}: event journal preserves cursor order and company isolation`, async (t) => {
    const setup = await createAdapter();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const { journal } = setup.adapter;
      await journal.ensureSchema();
      const first = await journal.append({ id: `e1-${Date.now()}`, type: "run.completed", companyId: "c1", payload: { ok: true }, createdAt: 1000 });
      await journal.append({ id: `e2-${Date.now()}`, type: "run.completed", companyId: "c2", payload: { ok: false }, createdAt: 1001 });
      const c1 = await journal.readAfter(0, 100, "c1");
      assert.ok(c1.some((entry) => entry.seq === first && entry.companyId === "c1" && (entry.payload as { ok: boolean }).ok === true));
      assert.ok(c1.every((entry) => entry.companyId === "c1"));
      const next = await journal.readAfter(first, 100);
      assert.ok(next.every((entry) => entry.seq > first));
    } finally {
      await setup.cleanup();
    }
  });

  test(`${label}: fencing leases reject stale owners and rotate tokens on takeover`, async (t) => {
    const setup = await createAdapter();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const { leases } = setup.adapter;
      await leases.ensureSchema();
      const name = `lease-${Date.now()}`;
      const acquired = await leases.acquire(name, "worker-a", 100, 1000);
      assert.equal(acquired.acquired, true);
      if (!acquired.acquired) throw new Error("unexpected");
      const denied = await leases.acquire(name, "worker-b", 100, 1050);
      assert.equal(denied.acquired, false);
      assert.equal(await leases.renew(name, "worker-a", acquired.fencingToken, 100, 1050), true);
      assert.equal(await leases.renew(name, "worker-b", acquired.fencingToken, 100, 1050), false);
      const takeover = await leases.acquire(name, "worker-b", 100, 1200);
      assert.equal(takeover.acquired, true);
      if (!takeover.acquired) throw new Error("unexpected");
      assert.ok(takeover.fencingToken > acquired.fencingToken);
      assert.equal(await leases.isCurrent(name, "worker-a", acquired.fencingToken), false);
      assert.equal(await leases.isCurrent(name, "worker-b", takeover.fencingToken), true);
      assert.equal(await leases.release(name, "worker-a", acquired.fencingToken), false);
    } finally {
      await setup.cleanup();
    }
  });
}
