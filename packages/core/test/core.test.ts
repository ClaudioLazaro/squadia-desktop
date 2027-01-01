import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertApprovalTransition,
  assertIdempotencyRequestMatch,
  assertOperationCanComplete,
  isReplayableOperation,
  isTerminalOperationState,
  validateTenantCompanyId,
} from "../src/index.ts";

test("tenant company ids are mandatory", () => {
  assert.equal(validateTenantCompanyId("c1"), "c1");
  assert.throws(() => validateTenantCompanyId(""), /tenant_company_required/);
  assert.throws(() => validateTenantCompanyId("   "), /tenant_company_required/);
  assert.throws(() => validateTenantCompanyId(null), /tenant_company_required/);
});

test("approval decisions are one-way from pending", () => {
  assert.doesNotThrow(() => assertApprovalTransition("pending", "approved"));
  assert.doesNotThrow(() => assertApprovalTransition("pending", "rejected"));
  assert.throws(() => assertApprovalTransition("approved", "rejected"), /approval_already_decided/);
  assert.throws(() => assertApprovalTransition("rejected", "approved"), /approval_already_decided/);
  assert.throws(() => assertApprovalTransition("pending", "pending" as never), /approval_transition_invalid/);
});

test("operation lifecycle distinguishes pending, unknown and terminal states", () => {
  assert.doesNotThrow(() => assertOperationCanComplete("pending"));
  assert.throws(() => assertOperationCanComplete("completed"), /operation_already_finished/);
  assert.equal(isTerminalOperationState("completed"), true);
  assert.equal(isTerminalOperationState("failed"), true);
  assert.equal(isTerminalOperationState("unknown"), false);
  assert.equal(isReplayableOperation("unknown"), true);
  assert.equal(isReplayableOperation("pending"), false);
  assert.doesNotThrow(() => assertIdempotencyRequestMatch("h1", "h1"));
  assert.throws(() => assertIdempotencyRequestMatch("h1", "h2"), /idempotency_conflict/);
});
