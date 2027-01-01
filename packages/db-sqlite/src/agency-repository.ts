/**
 * Transactional SquadIA agency domain repository for the opt-in SQLite adapter.
 * Tables are versioned, tenant-scoped by company_id, keep external-effect
 * idempotency persistent (never evicted by count/TTL) and enforce approval
 * decisions as a one-way state transition.
 *
 * The async methods preserve the shared AgencyRepositoryLike contract used by
 * the PostgreSQL adapter. The *Sync variants let the synchronous JSON routes of
 * the server dual-write/dual-read the same repository without an async rewrite.
 */
import { randomUUID } from "node:crypto";
import {
  AGENCY_MIGRATIONS,
  assertApprovalTransition,
  assertIdempotencyRequestMatch,
  assertOperationCanComplete,
  isReplayableOperation,
  validateTenantCompanyId,
  type AgencyApproval,
  type AgencyOperation,
  type ApprovalStatus,
  type OperationState,
} from "../../core/src/index.ts";
import type { SqliteDatabaseProvider, SqliteMigration } from "./index.ts";

type Row = Record<string, any>;

function requireCompany(companyId: string): string {
  return validateTenantCompanyId(companyId);
}

function parseJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  return JSON.parse(String(value));
}

export class AgencyRepository {
  #provider: SqliteDatabaseProvider;

  constructor(provider: SqliteDatabaseProvider) {
    this.#provider = provider;
    provider.migrate(AGENCY_MIGRATIONS);
  }

  saveLeadSync(companyId: string, input: { id?: string; name: string; status?: string; data?: unknown }, now = Date.now()): { id: string; companyId: string; status: string } {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "new";
    return this.#provider.transactionSync(() => {
      this.#provider.runSync(
        `INSERT INTO agency_leads (company_id, id, name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET name = excluded.name, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
        [company, id, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
      return { id, companyId: company, status };
    });
  }

  async saveLead(companyId: string, input: { id?: string; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    return this.saveLeadSync(companyId, input, now);
  }

  deleteLeadSync(companyId: string, id: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_leads WHERE company_id = ? AND id = ?", [requireCompany(companyId), id]).changes === 1;
  }

  listLeads(companyId: string, limit = 100): Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    return this.#provider.querySync<Row>("SELECT id, name, status, data, updated_at FROM agency_leads WHERE company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [requireCompany(companyId), safe]).rows.map((row) => ({
      id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at),
    }));
  }

  /** Complete tenant collection (no arbitrary count cap) for canonical reads/export/migration. */
  listLeadsAll(companyId: string): Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }> {
    return this.#provider.querySync<Row>("SELECT id, name, status, data, updated_at FROM agency_leads WHERE company_id = ? ORDER BY updated_at DESC, id ASC", [requireCompany(companyId)]).rows.map((row) => ({
      id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at),
    }));
  }

  saveProjectSync(companyId: string, input: { id?: string; clientId?: string | null; name: string; status?: string; data?: unknown }, now = Date.now()): { id: string; companyId: string; status: string } {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "draft";
    return this.#provider.transactionSync(() => {
      this.#provider.runSync(
        `INSERT INTO agency_projects (company_id, id, client_id, name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET client_id = excluded.client_id, name = excluded.name, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
        [company, id, input.clientId ?? null, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
      return { id, companyId: company, status };
    });
  }

  async saveProject(companyId: string, input: { id?: string; clientId?: string | null; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    return this.saveProjectSync(companyId, input, now);
  }

  deleteProjectSync(companyId: string, projectId: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_projects WHERE company_id = ? AND id = ?", [requireCompany(companyId), projectId]).changes === 1;
  }

  getProject<T = unknown>(companyId: string, projectId: string): { id: string; name: string; status: string; data: T } | null {
    const row = this.#provider.querySync<Row>("SELECT id, name, status, data FROM agency_projects WHERE company_id = ? AND id = ?", [requireCompany(companyId), projectId]).rows[0];
    return row ? { id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data) as T } : null;
  }

  listProjects(companyId: string, limit = 100): Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    return this.#provider.querySync<Row>("SELECT id, name, status, data, updated_at FROM agency_projects WHERE company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [requireCompany(companyId), safe]).rows.map((row) => ({
      id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at),
    }));
  }

  listProjectsAll(companyId: string): Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }> {
    return this.#provider.querySync<Row>("SELECT id, name, status, data, updated_at FROM agency_projects WHERE company_id = ? ORDER BY updated_at DESC, id ASC", [requireCompany(companyId)]).rows.map((row) => ({
      id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at),
    }));
  }

  recordApprovalSync(companyId: string, input: { id?: string; subjectType: string; subjectId: string; requestedBy?: string | null; data?: unknown }, now = Date.now()): AgencyApproval {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const approval: AgencyApproval = {
      id, companyId: company, subjectType: input.subjectType, subjectId: input.subjectId,
      status: "pending", requestedBy: input.requestedBy ?? null, decidedBy: null, decisionNote: null,
      data: input.data ?? {}, createdAt: now, decidedAt: null,
    };
    this.#provider.transactionSync(() => {
      this.#provider.runSync(
        "INSERT INTO agency_approvals (company_id, id, subject_type, subject_id, status, requested_by, data, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
        [company, id, approval.subjectType, approval.subjectId, approval.requestedBy, JSON.stringify(approval.data), now],
      );
    });
    return approval;
  }

  async recordApproval(companyId: string, input: { id?: string; subjectType: string; subjectId: string; requestedBy?: string | null; data?: unknown }, now = Date.now()): Promise<AgencyApproval> {
    return this.recordApprovalSync(companyId, input, now);
  }

  /** Writes a complete approval mirror row (full payload kept in `data`). */
  upsertApprovalSync(companyId: string, approval: AgencyApproval): void {
    const company = requireCompany(companyId);
    this.#provider.transactionSync(() => {
      this.#provider.runSync(
        `INSERT INTO agency_approvals (company_id, id, subject_type, subject_id, status, requested_by, decided_by, decision_note, data, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET subject_type = excluded.subject_type, subject_id = excluded.subject_id,
           status = excluded.status, requested_by = excluded.requested_by, decided_by = excluded.decided_by,
           decision_note = excluded.decision_note, data = excluded.data, created_at = excluded.created_at, decided_at = excluded.decided_at`,
        [
          company, approval.id, approval.subjectType, approval.subjectId, approval.status, approval.requestedBy ?? null,
          approval.decidedBy ?? null, approval.decisionNote ?? null, JSON.stringify(approval.data ?? {}), approval.createdAt, approval.decidedAt ?? null,
        ],
      );
    });
  }

  deleteApprovalSync(companyId: string, approvalId: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_approvals WHERE company_id = ? AND id = ?", [requireCompany(companyId), approvalId]).changes === 1;
  }

  getApproval(companyId: string, approvalId: string): AgencyApproval | null {
    const row = this.#provider.querySync<Row>(
      "SELECT id, company_id, subject_type, subject_id, status, requested_by, decided_by, decision_note, data, created_at, decided_at FROM agency_approvals WHERE company_id = ? AND id = ?",
      [requireCompany(companyId), approvalId],
    ).rows[0];
    if (!row) return null;
    return {
      id: String(row.id), companyId: String(row.company_id), subjectType: String(row.subject_type), subjectId: String(row.subject_id),
      status: row.status, requestedBy: row.requested_by ?? null, decidedBy: row.decided_by ?? null, decisionNote: row.decision_note ?? null,
      data: parseJson(row.data), createdAt: Number(row.created_at), decidedAt: row.decided_at === null ? null : Number(row.decided_at),
    };
  }

  decideApprovalSync(companyId: string, approvalId: string, decision: "approved" | "rejected", decidedBy: string, note?: string, now = Date.now()): AgencyApproval {
    const company = requireCompany(companyId);
    this.#provider.transactionSync(() => {
      const row = this.#provider.querySync<Row>("SELECT status FROM agency_approvals WHERE company_id = ? AND id = ?", [company, approvalId]).rows[0];
      if (!row) throw new Error("approval_not_found");
      assertApprovalTransition(row.status as ApprovalStatus, decision);
      const updated = this.#provider.runSync(
        "UPDATE agency_approvals SET status = ?, decided_by = ?, decision_note = ?, decided_at = ? WHERE company_id = ? AND id = ? AND status = 'pending'",
        [decision, decidedBy, note ?? null, now, company, approvalId],
      );
      if (updated.changes !== 1) throw new Error("approval_already_decided");
    });
    return this.getApproval(company, approvalId)!;
  }

  async decideApproval(companyId: string, approvalId: string, decision: "approved" | "rejected", decidedBy: string, note?: string, now = Date.now()): Promise<AgencyApproval> {
    return this.decideApprovalSync(companyId, approvalId, decision, decidedBy, note, now);
  }

  listApprovals(companyId: string, status?: "pending" | "approved" | "rejected"): AgencyApproval[] {
    const company = requireCompany(companyId);
    const rows = status
      ? this.#provider.querySync<Row>("SELECT id FROM agency_approvals WHERE company_id = ? AND status = ? ORDER BY created_at ASC, id ASC", [company, status]).rows
      : this.#provider.querySync<Row>("SELECT id FROM agency_approvals WHERE company_id = ? ORDER BY created_at ASC, id ASC", [company]).rows;
    return rows.map((row) => this.getApproval(company, String(row.id))!).filter(Boolean);
  }

  getOperationByKey(companyId: string, idempotencyKey: string): AgencyOperation | null {
    const row = this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND idempotency_key = ?", [requireCompany(companyId), idempotencyKey]).rows[0];
    return this.#mapOperation(row);
  }

  listOperationRecords(companyId: string, limit = 1000): Array<{ operation: AgencyOperation; data: unknown }> {
    const safe = Math.max(1, Math.min(2000, Math.trunc(limit)));
    return this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [requireCompany(companyId), safe]).rows.map((row) => ({
      operation: this.#mapOperation(row)!,
      data: parseJson(row.data),
    }));
  }

  listOperationRecordsAll(companyId: string): Array<{ operation: AgencyOperation; data: unknown }> {
    return this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? ORDER BY updated_at DESC, id ASC", [requireCompany(companyId)]).rows.map((row) => ({
      operation: this.#mapOperation(row)!,
      data: parseJson(row.data),
    }));
  }

  upsertOperationSync(companyId: string, operation: AgencyOperation, data?: unknown): void {
    const company = requireCompany(companyId);
    this.#provider.transactionSync(() => {
      this.#provider.runSync(
        `INSERT INTO agency_operations (company_id, id, idempotency_key, request_hash, state, response, error, attempts, created_at, updated_at, finished_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET idempotency_key = excluded.idempotency_key, request_hash = excluded.request_hash,
           state = excluded.state, response = excluded.response, error = excluded.error, attempts = excluded.attempts,
           created_at = excluded.created_at, updated_at = excluded.updated_at, finished_at = excluded.finished_at, data = excluded.data`,
        [
          company, operation.id, operation.idempotencyKey, operation.requestHash, operation.state,
          operation.response === undefined ? null : JSON.stringify(operation.response), operation.error ?? null,
          operation.attempts, operation.createdAt, operation.updatedAt, operation.finishedAt ?? null,
          data === undefined ? null : JSON.stringify(data),
        ],
      );
    });
  }

  deleteOperationSync(companyId: string, operationId: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_operations WHERE company_id = ? AND id = ?", [requireCompany(companyId), operationId]).changes === 1;
  }

  /**
   * Starts an external-effect operation under an idempotency key. Replays the
   * persisted row when the request hash matches; rejects hash reuse conflicts.
   * Rows are never evicted by count/TTL.
   */
  beginOperationSync(companyId: string, input: { idempotencyKey: string; requestHash: string; id?: string; now?: number }): { operation: AgencyOperation; replayed: boolean } {
    const company = requireCompany(companyId);
    const key = input.idempotencyKey.trim();
    if (!key) throw new Error("idempotency_key_required");
    const now = input.now ?? Date.now();
    return this.#provider.transactionSync(() => {
      const existing = this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND idempotency_key = ?", [company, key]).rows[0];
      if (existing) {
        assertIdempotencyRequestMatch(String(existing.request_hash), input.requestHash);
        const operation = this.#mapOperation(existing)!;
        return { operation, replayed: isReplayableOperation(operation.state) };
      }
      const id = input.id ?? randomUUID();
      this.#provider.runSync(
        "INSERT INTO agency_operations (company_id, id, idempotency_key, request_hash, state, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 1, ?, ?)",
        [company, id, key, input.requestHash, now, now],
      );
      return { operation: this.#mapOperation(this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND id = ?", [company, id]).rows[0])!, replayed: false };
    });
  }

  async beginOperation(companyId: string, input: { idempotencyKey: string; requestHash: string; id?: string; now?: number }): Promise<{ operation: AgencyOperation; replayed: boolean }> {
    return this.beginOperationSync(companyId, input);
  }

  completeOperationSync(companyId: string, operationId: string, input: { state: "completed" | "failed" | "unknown"; response?: unknown; error?: string; now?: number }): AgencyOperation {
    const company = requireCompany(companyId);
    const now = input.now ?? Date.now();
    return this.#provider.transactionSync(() => {
      const row = this.#provider.querySync<Row>("SELECT state FROM agency_operations WHERE company_id = ? AND id = ?", [company, operationId]).rows[0];
      if (!row) throw new Error("operation_not_found");
      assertOperationCanComplete(row.state as OperationState);
      this.#provider.runSync(
        "UPDATE agency_operations SET state = ?, response = ?, error = ?, updated_at = ?, finished_at = ? WHERE company_id = ? AND id = ? AND state = 'pending'",
        [input.state, input.response === undefined ? null : JSON.stringify(input.response), input.error ?? null, now, input.state === "unknown" ? null : now, company, operationId],
      );
      return this.#mapOperation(this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND id = ?", [company, operationId]).rows[0])!;
    });
  }

  async completeOperation(companyId: string, operationId: string, input: { state: "completed" | "failed" | "unknown"; response?: unknown; error?: string; now?: number }): Promise<AgencyOperation> {
    return this.completeOperationSync(companyId, operationId, input);
  }

  saveMemorySync(companyId: string, input: { scope: string; key: string; value: unknown; id?: string }, now = Date.now()): { id: string; scope: string; key: string; value: unknown } {
    const company = requireCompany(companyId);
    return this.#provider.transactionSync(() => {
      const existing = this.#provider.querySync<Row>("SELECT id FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [company, input.scope, input.key]).rows[0];
      const id = existing ? String(existing.id) : input.id ?? randomUUID();
      this.#provider.runSync(
        `INSERT INTO agency_memory (company_id, id, scope, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, scope, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [company, id, input.scope, input.key, JSON.stringify(input.value ?? null), now, now],
      );
      return { id, scope: input.scope, key: input.key, value: input.value ?? null };
    });
  }

  async saveMemory(companyId: string, input: { scope: string; key: string; value: unknown; id?: string }, now = Date.now()): Promise<{ id: string; scope: string; key: string; value: unknown }> {
    return this.saveMemorySync(companyId, input, now);
  }

  getMemory(companyId: string, scope: string, key: string): { id: string; value: unknown; updatedAt: number } | null {
    const row = this.#provider.querySync<Row>("SELECT id, value, updated_at FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [requireCompany(companyId), scope, key]).rows[0];
    return row ? { id: String(row.id), value: parseJson(row.value), updatedAt: Number(row.updated_at) } : null;
  }

  listMemory(companyId: string, limit = 1000): Array<{ id: string; scope: string; key: string; value: unknown; updatedAt: number }> {
    const safe = Math.max(1, Math.min(2000, Math.trunc(limit)));
    return this.#provider.querySync<Row>("SELECT id, scope, key, value, updated_at FROM agency_memory WHERE company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [requireCompany(companyId), safe]).rows.map((row) => ({
      id: String(row.id), scope: String(row.scope), key: String(row.key), value: parseJson(row.value), updatedAt: Number(row.updated_at),
    }));
  }

  listMemoryAll(companyId: string): Array<{ id: string; scope: string; key: string; value: unknown; updatedAt: number }> {
    return this.#provider.querySync<Row>("SELECT id, scope, key, value, updated_at FROM agency_memory WHERE company_id = ? ORDER BY updated_at DESC, id ASC", [requireCompany(companyId)]).rows.map((row) => ({
      id: String(row.id), scope: String(row.scope), key: String(row.key), value: parseJson(row.value), updatedAt: Number(row.updated_at),
    }));
  }

  deleteMemory(companyId: string, scope: string, key: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [requireCompany(companyId), scope, key]).changes === 1;
  }

  deleteMemoryByIdSync(companyId: string, id: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_memory WHERE company_id = ? AND id = ?", [requireCompany(companyId), id]).changes === 1;
  }

  #mapOperation(row: Row | undefined): AgencyOperation | null {
    if (!row) return null;
    return {
      id: String(row.id), companyId: String(row.company_id), idempotencyKey: String(row.idempotency_key), requestHash: String(row.request_hash),
      state: row.state, response: parseJson(row.response), error: row.error ?? null, attempts: Number(row.attempts),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    };
  }
}

export type { SqliteMigration };
