/** Shared domain contract tests for agency repositories (SQLite + PostgreSQL). */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgencyRepositoryLike } from "../../core/src/index.ts";

export function defineAgencyRepositoryContractTests(
  label: string,
  createRepository: () => Promise<{ repository: AgencyRepositoryLike; cleanup: () => Promise<void>; skip?: string }>,
): void {
  test(`${label}: leads, projects and memory are tenant-isolated`, async (t) => {
    const setup = await createRepository();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const repo = setup.repository;
      await assert.rejects(() => repo.saveProject("", { name: "x" }), /tenant_company_required/);
      const project = await repo.saveProject("c1", { id: "p1", name: "Campanha", status: "active", data: { budget: 100 } }, 100);
      await repo.saveProject("c2", { id: "p1", name: "Outra", status: "draft" }, 100);
      await repo.saveLead("c1", { id: "l1", name: "Ana" }, 100);
      await repo.saveMemory("c1", { scope: "brand", key: "tone", value: { voice: "friendly" } }, 100);
      assert.equal(project.status, "active");
      assert.deepEqual(await repo.getProject("c1", "p1"), { id: "p1", name: "Campanha", status: "active", data: { budget: 100 } });
      assert.deepEqual(await repo.getProject("c2", "p1"), { id: "p1", name: "Outra", status: "draft", data: {} });
      assert.equal(await repo.getProject("c3", "p1"), null);
      assert.equal((await repo.listLeads("c1")).length, 1);
      assert.equal((await repo.listLeads("c2")).length, 0);
      assert.deepEqual((await repo.getMemory("c1", "brand", "tone"))?.value, { voice: "friendly" });
      assert.equal(await repo.getMemory("c2", "brand", "tone"), null);
      assert.equal(await repo.deleteMemory("c2", "brand", "tone"), false);
      await repo.saveMemory("c1", { scope: "brand", key: "tone", value: "direct" }, 200);
      assert.equal((await repo.getMemory("c1", "brand", "tone"))?.value, "direct");
      assert.equal((await repo.listProjects("c1")).length, 1);
    } finally {
      await setup.cleanup();
    }
  });

  test(`${label}: approvals enforce one-way pending -> approved/rejected with tenant isolation`, async (t) => {
    const setup = await createRepository();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const repo = setup.repository;
      const approval = await repo.recordApproval("c1", { subjectType: "external_campaign", subjectId: "job1", requestedBy: "agent", data: { channel: "meta" } }, 100);
      assert.equal(approval.status, "pending");
      assert.equal(await repo.getApproval("c2", approval.id), null);
      assert.deepEqual((await repo.listApprovals("c1", "pending")).map((item) => item.id), [approval.id]);
      await assert.rejects(() => repo.decideApproval("c2", approval.id, "approved", "user"), /approval_not_found/);
      const decided = await repo.decideApproval("c1", approval.id, "approved", "owner", "ok", 200);
      assert.equal(decided.status, "approved");
      assert.equal(decided.decidedBy, "owner");
      assert.equal(decided.decidedAt, 200);
      await assert.rejects(() => repo.decideApproval("c1", approval.id, "rejected", "owner2"), /approval_already_decided/);
      assert.equal((await repo.listApprovals("c1", "pending")).length, 0);
      assert.equal((await repo.listApprovals("c1", "approved")).length, 1);
    } finally {
      await setup.cleanup();
    }
  });

  test(`${label}: external operations persist idempotency keys without count eviction`, async (t) => {
    const setup = await createRepository();
    if (setup.skip) return t.skip(setup.skip);
    try {
      const repo = setup.repository;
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
      const parked = await repo.beginOperation("c1", { idempotencyKey: "k2", requestHash: "hash-c", id: "op2", now: 300 });
      const unknown = await repo.completeOperation("c1", parked.operation.id, { state: "unknown", error: "timeout", now: 400 });
      assert.equal(unknown.state, "unknown");
      assert.equal(unknown.finishedAt, null);
      assert.equal((await repo.beginOperation("c2", { idempotencyKey: "k1", requestHash: "hash-z", now: 500 })).replayed, false);
      assert.equal((await repo.getOperationByKey("c1", "k1"))?.state, "completed");
    } finally {
      await setup.cleanup();
    }
  });
}
