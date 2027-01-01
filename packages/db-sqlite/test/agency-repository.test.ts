import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteDatabaseProvider } from "../src/index.ts";
import { AgencyRepository } from "../src/agency-repository.ts";

function tempDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "squadia-agency-")), "agency.db");
}

test("projects, leads and memory are isolated per company and persist across reopen", async () => {
  const file = tempDb();
  let provider = new SqliteDatabaseProvider(file);
  try {
    let repo = new AgencyRepository(provider);
    await assert.rejects(() => repo.saveProject("", { name: "x" }), /tenant_company_required/);
    const p1 = await repo.saveProject("c1", { id: "p1", name: "Campanha", status: "active", data: { budget: 100 } }, 100);
    await repo.saveProject("c2", { id: "p1", name: "Outra", status: "draft" }, 100);
    await repo.saveLead("c1", { id: "l1", name: "Ana" }, 100);
    await repo.saveMemory("c1", { scope: "brand", key: "tone", value: { voice: "friendly" } }, 100);
    assert.equal(p1.status, "active");
    assert.deepEqual(repo.getProject("c1", "p1"), { id: "p1", name: "Campanha", status: "active", data: { budget: 100 } });
    assert.deepEqual(repo.getProject("c2", "p1"), { id: "p1", name: "Outra", status: "draft", data: {} });
    assert.equal(repo.getProject("c3", "p1"), null);
    assert.equal(repo.listLeads("c1").length, 1);
    assert.equal(repo.listLeads("c2").length, 0);
    assert.deepEqual(repo.getMemory("c1", "brand", "tone")?.value, { voice: "friendly" });
    assert.equal(repo.getMemory("c2", "brand", "tone"), null);
    assert.equal(repo.deleteMemory("c2", "brand", "tone"), false);
    await repo.saveMemory("c1", { scope: "brand", key: "tone", value: "direct" }, 200);
    assert.equal(repo.getMemory("c1", "brand", "tone")?.value, "direct");
    await provider.close();
    provider = new SqliteDatabaseProvider(file);
    repo = new AgencyRepository(provider);
    assert.equal(repo.getProject("c1", "p1")?.name, "Campanha");
    assert.equal(repo.listProjects("c1").length, 1);
  } finally {
    await provider.close();
  }
});

test("approvals enforce a one-way pending -> approved/rejected transition with tenant isolation", async () => {
  const provider = new SqliteDatabaseProvider(tempDb());
  const repo = new AgencyRepository(provider);
  try {
    const a = await repo.recordApproval("c1", { subjectType: "external_campaign", subjectId: "job1", requestedBy: "agent", data: { channel: "meta" } }, 100);
    assert.equal(a.status, "pending");
    assert.equal(repo.getApproval("c2", a.id), null);
    assert.deepEqual(repo.listApprovals("c1", "pending").map((item) => item.id), [a.id]);
    await assert.rejects(() => repo.decideApproval("c2", a.id, "approved", "user"), /approval_not_found/);
    const decided = await repo.decideApproval("c1", a.id, "approved", "owner", "ok", 200);
    assert.equal(decided.status, "approved");
    assert.equal(decided.decidedBy, "owner");
    assert.equal(decided.decisionNote, "ok");
    assert.equal(decided.decidedAt, 200);
    await assert.rejects(() => repo.decideApproval("c1", a.id, "rejected", "owner2"), /approval_already_decided/);
    assert.equal(repo.listApprovals("c1", "pending").length, 0);
    assert.equal(repo.listApprovals("c1", "approved").length, 1);
  } finally {
    await provider.close();
  }
});

test("external-effect operations persist idempotency keys without count eviction", async () => {
  const file = tempDb();
  let provider = new SqliteDatabaseProvider(file);
  try {
    let repo = new AgencyRepository(provider);
    const first = await repo.beginOperation("c1", { idempotencyKey: "k1", requestHash: "hash-a", id: "op1", now: 100 });
    assert.equal(first.replayed, false);
    assert.equal(first.operation.state, "pending");
    await assert.rejects(() => repo.beginOperation("c1", { idempotencyKey: "k1", requestHash: "hash-b" }), /idempotency_conflict/);
    const completed = await repo.completeOperation("c1", "op1", { state: "completed", response: { id: "ext-1" }, now: 200 });
    assert.equal(completed.state, "completed");
    assert.deepEqual(completed.response, { id: "ext-1" });
    await assert.rejects(() => repo.completeOperation("c1", "op1", { state: "failed" }), /operation_already_finished/);

    const replay = await repo.beginOperation("c1", { idempotencyKey: "k1", requestHash: "hash-a", now: 300 });
    assert.equal(replay.replayed, true);
    assert.equal(replay.operation.id, "op1");
    assert.deepEqual(replay.operation.response, { id: "ext-1" });

    const unknown = await repo.beginOperation("c1", { idempotencyKey: "k2", requestHash: "hash-c", id: "op2", now: 300 });
    const parked = await repo.completeOperation("c1", unknown.operation.id, { state: "unknown", error: "timeout", now: 400 });
    assert.equal(parked.state, "unknown");
    assert.equal(parked.finishedAt, null);

    // Other tenant can use the same idempotency key independently.
    assert.equal((await repo.beginOperation("c2", { idempotencyKey: "k1", requestHash: "hash-z", now: 500 })).replayed, false);

    await provider.close();
    provider = new SqliteDatabaseProvider(file);
    repo = new AgencyRepository(provider);
    assert.equal(repo.getOperationByKey("c1", "k1")?.state, "completed");
    assert.equal(repo.getOperationByKey("c1", "k2")?.state, "unknown");
    assert.equal(repo.getOperationByKey("c2", "k1")?.requestHash, "hash-z");
  } finally {
    await provider.close();
  }
});
