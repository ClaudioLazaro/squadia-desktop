/**
 * Transactional SquadIA agency domain repository for the opt-in SQLite adapter.
 * Tables are versioned, tenant-scoped by company_id, keep external-effect
 * idempotency persistent (never evicted by count/TTL) and enforce approval
 * decisions as a one-way state transition.
 */
import { randomUUID } from "node:crypto";
import {
  assertApprovalTransition,
  assertIdempotencyRequestMatch,
  assertOperationCanComplete,
  isReplayableOperation,
  validateTenantCompanyId,
  type ApprovalStatus,
  type OperationState,
} from "../../core/src/index.ts";
import type { SqliteDatabaseProvider, SqliteMigration } from "./index.ts";

export const AGENCY_MIGRATIONS: readonly SqliteMigration[] = Object.freeze([
  {
    id: "001_agency_core",
    name: "agency_core_tables",
    sql: `
      CREATE TABLE agency_leads (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (company_id, id)
      );
      CREATE INDEX agency_leads_company_status ON agency_leads (company_id, status, updated_at);
      CREATE TABLE agency_projects (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        client_id TEXT,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (company_id, id)
      );
      CREATE INDEX agency_projects_company_updated ON agency_projects (company_id, updated_at);
      CREATE TABLE agency_approvals (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        requested_by TEXT,
        decided_by TEXT,
        decision_note TEXT,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        decided_at INTEGER,
        PRIMARY KEY (company_id, id)
      );
      CREATE INDEX agency_approvals_company_status ON agency_approvals (company_id, status, created_at);
      CREATE TABLE agency_operations (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'completed', 'failed', 'unknown')),
        response TEXT,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        finished_at INTEGER,
        PRIMARY KEY (company_id, id),
        UNIQUE (company_id, idempotency_key)
      );
      CREATE TABLE agency_memory (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (company_id, id),
        UNIQUE (company_id, scope, key)
      );
    `,
  },
]);

type Row = Record<string, any>;

function requireCompany(companyId: string): string {
  return validateTenantCompanyId(companyId);
}

function parseJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  return JSON.parse(String(value));
}

export interface AgencyApproval {
  id: string;
  companyId: string;
  subjectType: string;
  subjectId: string;
  status: "pending" | "approved" | "rejected";
  requestedBy: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  data: unknown;
  createdAt: number;
  decidedAt: number | null;
}

export interface AgencyOperation {
  id: string;
  companyId: string;
  idempotencyKey: string;
  requestHash: string;
  state: "pending" | "completed" | "failed" | "unknown";
  response: unknown;
  error: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export class AgencyRepository {
  #provider: SqliteDatabaseProvider;

  constructor(provider: SqliteDatabaseProvider) {
    this.#provider = provider;
    provider.migrate(AGENCY_MIGRATIONS);
  }

  async saveLead(companyId: string, input: { id?: string; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "new";
    return await this.#provider.transaction((uow) => {
      uow.run(
        `INSERT INTO agency_leads (company_id, id, name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET name = excluded.name, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
        [company, id, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
      return { id, companyId: company, status };
    }) as unknown as { id: string; companyId: string; status: string };
  }

  listLeads(companyId: string, limit = 100): Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    return this.#provider.querySync<Row>("SELECT id, name, status, data, updated_at FROM agency_leads WHERE company_id = ? ORDER BY updated_at DESC, id ASC LIMIT ?", [requireCompany(companyId), safe]).rows.map((row) => ({
      id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at),
    }));
  }

  async saveProject(companyId: string, input: { id?: string; clientId?: string | null; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "draft";
    return await this.#provider.transaction((uow) => {
      uow.run(
        `INSERT INTO agency_projects (company_id, id, client_id, name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, id) DO UPDATE SET client_id = excluded.client_id, name = excluded.name, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
        [company, id, input.clientId ?? null, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
      return { id, companyId: company, status };
    }) as unknown as { id: string; companyId: string; status: string };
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

  async recordApproval(companyId: string, input: { id?: string; subjectType: string; subjectId: string; requestedBy?: string | null; data?: unknown }, now = Date.now()): Promise<AgencyApproval> {
    const company = requireCompany(companyId);
    const id = input.id ?? randomUUID();
    const approval: AgencyApproval = {
      id, companyId: company, subjectType: input.subjectType, subjectId: input.subjectId,
      status: "pending", requestedBy: input.requestedBy ?? null, decidedBy: null, decisionNote: null,
      data: input.data ?? {}, createdAt: now, decidedAt: null,
    };
    await this.#provider.transaction((uow) => {
      uow.run(
        "INSERT INTO agency_approvals (company_id, id, subject_type, subject_id, status, requested_by, data, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
        [company, id, approval.subjectType, approval.subjectId, approval.requestedBy, JSON.stringify(approval.data), now],
      );
    });
    return approval;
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

  async decideApproval(companyId: string, approvalId: string, decision: "approved" | "rejected", decidedBy: string, note?: string, now = Date.now()): Promise<AgencyApproval> {
    const company = requireCompany(companyId);
    await this.#provider.transaction((uow) => {
      const row = uow.query<Row>("SELECT status FROM agency_approvals WHERE company_id = ? AND id = ?", [company, approvalId]).rows[0];
      if (!row) throw new Error("approval_not_found");
      assertApprovalTransition(row.status as ApprovalStatus, decision);
      const updated = uow.run(
        "UPDATE agency_approvals SET status = ?, decided_by = ?, decision_note = ?, decided_at = ? WHERE company_id = ? AND id = ? AND status = 'pending'",
        [decision, decidedBy, note ?? null, now, company, approvalId],
      );
      if (updated.changes !== 1) throw new Error("approval_already_decided");
    });
    return this.getApproval(company, approvalId)!;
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

  /**
   * Starts an external-effect operation under an idempotency key. Replays the
   * persisted row when the request hash matches; rejects hash reuse conflicts.
   * Rows are never evicted by count/TTL.
   */
  async beginOperation(companyId: string, input: { idempotencyKey: string; requestHash: string; id?: string; now?: number }): Promise<{ operation: AgencyOperation; replayed: boolean }> {
    const company = requireCompany(companyId);
    const key = input.idempotencyKey.trim();
    if (!key) throw new Error("idempotency_key_required");
    const now = input.now ?? Date.now();
    return await this.#provider.transaction((uow) => {
      const existing = uow.query<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND idempotency_key = ?", [company, key]).rows[0];
      if (existing) {
        assertIdempotencyRequestMatch(String(existing.request_hash), input.requestHash);
        const operation = this.#mapOperation(existing)!;
        return { operation, replayed: isReplayableOperation(operation.state) };
      }
      const id = input.id ?? randomUUID();
      uow.run(
        "INSERT INTO agency_operations (company_id, id, idempotency_key, request_hash, state, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 1, ?, ?)",
        [company, id, key, input.requestHash, now, now],
      );
      return { operation: this.#mapOperation(uow.query<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND id = ?", [company, id]).rows[0])!, replayed: false };
    }) as unknown as { operation: AgencyOperation; replayed: boolean };
  }

  async completeOperation(companyId: string, operationId: string, input: { state: "completed" | "failed" | "unknown"; response?: unknown; error?: string; now?: number }): Promise<AgencyOperation> {
    const company = requireCompany(companyId);
    const now = input.now ?? Date.now();
    await this.#provider.transaction((uow) => {
      const row = uow.query<Row>("SELECT state FROM agency_operations WHERE company_id = ? AND id = ?", [company, operationId]).rows[0];
      if (!row) throw new Error("operation_not_found");
      assertOperationCanComplete(row.state as OperationState);
      uow.run(
        "UPDATE agency_operations SET state = ?, response = ?, error = ?, updated_at = ?, finished_at = ? WHERE company_id = ? AND id = ? AND state = 'pending'",
        [input.state, input.response === undefined ? null : JSON.stringify(input.response), input.error ?? null, now, input.state === "unknown" ? null : now, company, operationId],
      );
    });
    const operation = this.#mapOperation(this.#provider.querySync<Row>("SELECT * FROM agency_operations WHERE company_id = ? AND id = ?", [company, operationId]).rows[0])!;
    return operation;
  }

  async saveMemory(companyId: string, input: { scope: string; key: string; value: unknown; id?: string }, now = Date.now()): Promise<{ id: string; scope: string; key: string; value: unknown }> {
    const company = requireCompany(companyId);
    return await this.#provider.transaction((uow) => {
      const existing = uow.query<Row>("SELECT id FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [company, input.scope, input.key]).rows[0];
      const id = existing ? String(existing.id) : input.id ?? randomUUID();
      uow.run(
        `INSERT INTO agency_memory (company_id, id, scope, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, scope, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [company, id, input.scope, input.key, JSON.stringify(input.value ?? null), now, now],
      );
      return { id, scope: input.scope, key: input.key, value: input.value ?? null };
    }) as unknown as { id: string; scope: string; key: string; value: unknown };
  }

  getMemory(companyId: string, scope: string, key: string): { id: string; value: unknown; updatedAt: number } | null {
    const row = this.#provider.querySync<Row>("SELECT id, value, updated_at FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [requireCompany(companyId), scope, key]).rows[0];
    return row ? { id: String(row.id), value: parseJson(row.value), updatedAt: Number(row.updated_at) } : null;
  }

  deleteMemory(companyId: string, scope: string, key: string): boolean {
    return this.#provider.runSync("DELETE FROM agency_memory WHERE company_id = ? AND scope = ? AND key = ?", [requireCompany(companyId), scope, key]).changes === 1;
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
