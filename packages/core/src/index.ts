/**
 * @squadia/core — pure domain rules without Tauri/Express/Postgres/Paperclip
 * dependencies. Adapters (SQLite/PostgreSQL/server) call these invariants so
 * approval and external-effect semantics stay identical across profiles.
 */

export type ApprovalStatus = "pending" | "approved" | "rejected";
export type OperationState = "pending" | "completed" | "failed" | "unknown";

export const APPROVAL_DECISIONS: readonly ApprovalStatus[] = Object.freeze(["approved", "rejected"]);
export const TERMINAL_OPERATION_STATES: readonly OperationState[] = Object.freeze(["completed", "failed"]);

export function validateTenantCompanyId(companyId: string | null | undefined): string {
  if (typeof companyId !== "string" || companyId.trim().length === 0) throw new Error("tenant_company_required");
  return companyId;
}

/** Approvals are one-way: only pending can become approved or rejected. */
export function assertApprovalTransition(current: ApprovalStatus, next: ApprovalStatus): void {
  if (current !== "pending") throw new Error("approval_already_decided");
  if (!APPROVAL_DECISIONS.includes(next)) throw new Error("approval_transition_invalid");
}

export function assertOperationCanComplete(state: OperationState): void {
  if (state !== "pending") throw new Error("operation_already_finished");
}

/**
 * Completed/failed external effects are final. `unknown` is not terminal: it
 * must be reconciled explicitly and never retried automatically by the domain.
 */
export function isTerminalOperationState(state: OperationState): boolean {
  return TERMINAL_OPERATION_STATES.includes(state);
}

export function isReplayableOperation(state: OperationState): boolean {
  return state !== "pending";
}

export function assertIdempotencyRequestMatch(existingHash: string, incomingHash: string): void {
  if (existingHash !== incomingHash) throw new Error("idempotency_conflict");
}

export * from "./agency-schema.ts";
