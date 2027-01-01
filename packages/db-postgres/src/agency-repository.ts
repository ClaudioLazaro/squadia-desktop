/**
 * PostgreSQL implementation of the SquadIA agency domain repository using the
 * same schema and pure invariants from @squadia/core as the SQLite adapter.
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
  type AgencyRepositoryLike,
  type ApprovalStatus,
  type OperationState,
} from "../../core/src/index.ts";
import type { PostgresDatabaseProvider } from "./index.ts";

type Row = Record<string, any>;

function parseJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? JSON.parse(value) : value;
}

function mapApproval(row: Row): AgencyApproval {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    subjectType: String(row.subject_type),
    subjectId: String(row.subject_id),
    status: row.status,
    requestedBy: row.requested_by ?? null,
    decidedBy: row.decided_by ?? null,
    decisionNote: row.decision_note ?? null,
    data: parseJson(row.data),
    createdAt: Number(row.created_at),
    decidedAt: row.decided_at === null || row.decided_at === undefined ? null : Number(row.decided_at),
  };
}

function mapOperation(row: Row | undefined): AgencyOperation | null {
  if (!row) return null;
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    idempotencyKey: String(row.idempotency_key),
    requestHash: String(row.request_hash),
    state: row.state,
    response: parseJson(row.response),
    error: row.error ?? null,
    attempts: Number(row.attempts),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
  };
}

export class PostgresAgencyRepository implements AgencyRepositoryLike {
  #provider: PostgresDatabaseProvider;

  private constructor(provider: PostgresDatabaseProvider) {
    this.#provider = provider;
  }

  static async open(provider: PostgresDatabaseProvider): Promise<PostgresAgencyRepository> {
    await provider.migrate(AGENCY_MIGRATIONS);
    return new PostgresAgencyRepository(provider);
  }

  async saveLead(companyId: string, input: { id?: string; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    const company = validateTenantCompanyId(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "new";
    await this.#provider.transaction(async (uow) => {
      await uow.insert(
        `INSERT INTO agency_leads (company_id, id, name, status, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (company_id, id) DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [company, id, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
    });
    return { id, companyId: company, status };
  }

  async listLeads(companyId: string, limit = 100): Promise<Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }>> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = await this.#provider.query<Row>("SELECT id, name, status, data, updated_at FROM agency_leads WHERE company_id = $1 ORDER BY updated_at DESC, id ASC LIMIT $2", [validateTenantCompanyId(companyId), safe]);
    return result.rows.map((row) => ({ id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at) }));
  }

  async saveProject(companyId: string, input: { id?: string; clientId?: string | null; name: string; status?: string; data?: unknown }, now = Date.now()): Promise<{ id: string; companyId: string; status: string }> {
    const company = validateTenantCompanyId(companyId);
    const id = input.id ?? randomUUID();
    const status = input.status ?? "draft";
    await this.#provider.transaction(async (uow) => {
      await uow.insert(
        `INSERT INTO agency_projects (company_id, id, client_id, name, status, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (company_id, id) DO UPDATE SET client_id = EXCLUDED.client_id, name = EXCLUDED.name, status = EXCLUDED.status, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [company, id, input.clientId ?? null, input.name, status, JSON.stringify(input.data ?? {}), now, now],
      );
    });
    return { id, companyId: company, status };
  }

  async getProject<T = unknown>(companyId: string, projectId: string): Promise<{ id: string; name: string; status: string; data: T } | null> {
    const result = await this.#provider.query<Row>("SELECT id, name, status, data FROM agency_projects WHERE company_id = $1 AND id = $2", [validateTenantCompanyId(companyId), projectId]);
    const row = result.rows[0];
    return row ? { id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data) as T } : null;
  }

  async listProjects(companyId: string, limit = 100): Promise<Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }>> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = await this.#provider.query<Row>("SELECT id, name, status, data, updated_at FROM agency_projects WHERE company_id = $1 ORDER BY updated_at DESC, id ASC LIMIT $2", [validateTenantCompanyId(companyId), safe]);
    return result.rows.map((row) => ({ id: String(row.id), name: String(row.name), status: String(row.status), data: parseJson(row.data), updatedAt: Number(row.updated_at) }));
  }

  async recordApproval(companyId: string, input: { id?: string; subjectType: string; subjectId: string; requestedBy?: string | null; data?: unknown }, now = Date.now()): Promise<AgencyApproval> {
    const company = validateTenantCompanyId(companyId);
    const id = input.id ?? randomUUID();
    const approval: AgencyApproval = {
      id, companyId: company, subjectType: input.subjectType, subjectId: input.subjectId,
      status: "pending", requestedBy: input.requestedBy ?? null, decidedBy: null, decisionNote: null,
      data: input.data ?? {}, createdAt: now, decidedAt: null,
    };
    await this.#provider.transaction(async (uow) => {
      await uow.insert(
        "INSERT INTO agency_approvals (company_id, id, subject_type, subject_id, status, requested_by, data, created_at) VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)",
        [company, id, approval.subjectType, approval.subjectId, approval.requestedBy, JSON.stringify(approval.data), now],
      );
    });
    return approval;
  }

  async getApproval(companyId: string, approvalId: string): Promise<AgencyApproval | null> {
    const result = await this.#provider.query<Row>(
      "SELECT id, company_id, subject_type, subject_id, status, requested_by, decided_by, decision_note, data, created_at, decided_at FROM agency_approvals WHERE company_id = $1 AND id = $2",
      [validateTenantCompanyId(companyId), approvalId],
    );
    const row = result.rows[0];
    return row ? mapApproval(row) : null;
  }

  async decideApproval(companyId: string, approvalId: string, decision: "approved" | "rejected", decidedBy: string, note?: string, now = Date.now()): Promise<AgencyApproval> {
    const company = validateTenantCompanyId(companyId);
    await this.#provider.transaction(async (uow) => {
      const found = await uow.query<Row>("SELECT status FROM agency_approvals WHERE company_id = $1 AND id = $2 FOR UPDATE", [company, approvalId]);
      const row = found.rows[0];
      if (!row) throw new Error("approval_not_found");
      assertApprovalTransition(row.status as ApprovalStatus, decision);
      const updated = await uow.query(
        "UPDATE agency_approvals SET status = $1, decided_by = $2, decision_note = $3, decided_at = $4 WHERE company_id = $5 AND id = $6 AND status = 'pending'",
        [decision, decidedBy, note ?? null, now, company, approvalId],
      );
      if ((updated.rowCount ?? 0) !== 1) throw new Error("approval_already_decided");
    });
    return (await this.getApproval(company, approvalId))!;
  }

  async listApprovals(companyId: string, status?: "pending" | "approved" | "rejected"): Promise<AgencyApproval[]> {
    const company = validateTenantCompanyId(companyId);
    const result = status
      ? await this.#provider.query<Row>("SELECT * FROM agency_approvals WHERE company_id = $1 AND status = $2 ORDER BY created_at ASC, id ASC", [company, status])
      : await this.#provider.query<Row>("SELECT * FROM agency_approvals WHERE company_id = $1 ORDER BY created_at ASC, id ASC", [company]);
    return result.rows.map(mapApproval);
  }

  async getOperationByKey(companyId: string, idempotencyKey: string): Promise<AgencyOperation | null> {
    const result = await this.#provider.query<Row>("SELECT * FROM agency_operations WHERE company_id = $1 AND idempotency_key = $2", [validateTenantCompanyId(companyId), idempotencyKey]);
    return mapOperation(result.rows[0]);
  }

  async beginOperation(companyId: string, input: { idempotencyKey: string; requestHash: string; id?: string; now?: number }): Promise<{ operation: AgencyOperation; replayed: boolean }> {
    const company = validateTenantCompanyId(companyId);
    const key = input.idempotencyKey.trim();
    if (!key) throw new Error("idempotency_key_required");
    const now = input.now ?? Date.now();
    return this.#provider.transaction(async (uow) => {
      const existing = await uow.query<Row>("SELECT * FROM agency_operations WHERE company_id = $1 AND idempotency_key = $2", [company, key]);
      const row = existing.rows[0];
      if (row) {
        assertIdempotencyRequestMatch(String(row.request_hash), input.requestHash);
        const operation = mapOperation(row)!;
        return { operation, replayed: isReplayableOperation(operation.state) };
      }
      const id = input.id ?? randomUUID();
      await uow.insert(
        "INSERT INTO agency_operations (company_id, id, idempotency_key, request_hash, state, attempts, created_at, updated_at) VALUES ($1, $2, $3, $4, 'pending', 1, $5, $6)",
        [company, id, key, input.requestHash, now, now],
      );
      const inserted = await uow.query<Row>("SELECT * FROM agency_operations WHERE company_id = $1 AND id = $2", [company, id]);
      return { operation: mapOperation(inserted.rows[0])!, replayed: false };
    });
  }

  async completeOperation(companyId: string, operationId: string, input: { state: "completed" | "failed" | "unknown"; response?: unknown; error?: string; now?: number }): Promise<AgencyOperation> {
    const company = validateTenantCompanyId(companyId);
    const now = input.now ?? Date.now();
    return this.#provider.transaction(async (uow) => {
      const found = await uow.query<Row>("SELECT state FROM agency_operations WHERE company_id = $1 AND id = $2 FOR UPDATE", [company, operationId]);
      const row = found.rows[0];
      if (!row) throw new Error("operation_not_found");
      assertOperationCanComplete(row.state as OperationState);
      const updated = await uow.query<Row>(
        "UPDATE agency_operations SET state = $1, response = $2, error = $3, updated_at = $4, finished_at = $5 WHERE company_id = $6 AND id = $7 AND state = 'pending' RETURNING *",
        [input.state, input.response === undefined ? null : JSON.stringify(input.response), input.error ?? null, now, input.state === "unknown" ? null : now, company, operationId],
      );
      if (!updated.rows[0]) throw new Error("operation_already_finished");
      return mapOperation(updated.rows[0])!;
    });
  }

  async saveMemory(companyId: string, input: { scope: string; key: string; value: unknown; id?: string }, now = Date.now()): Promise<{ id: string; scope: string; key: string; value: unknown }> {
    const company = validateTenantCompanyId(companyId);
    const id = await this.#provider.transaction(async (uow) => {
      const existing = await uow.query<Row>("SELECT id FROM agency_memory WHERE company_id = $1 AND scope = $2 AND key = $3", [company, input.scope, input.key]);
      const resolvedId = existing.rows[0] ? String(existing.rows[0].id) : input.id ?? randomUUID();
      await uow.insert(
        `INSERT INTO agency_memory (company_id, id, scope, key, value, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (company_id, scope, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [company, resolvedId, input.scope, input.key, JSON.stringify(input.value ?? null), now, now],
      );
      return resolvedId;
    });
    return { id, scope: input.scope, key: input.key, value: input.value ?? null };
  }

  async getMemory(companyId: string, scope: string, key: string): Promise<{ id: string; value: unknown; updatedAt: number } | null> {
    const result = await this.#provider.query<Row>("SELECT id, value, updated_at FROM agency_memory WHERE company_id = $1 AND scope = $2 AND key = $3", [validateTenantCompanyId(companyId), scope, key]);
    const row = result.rows[0];
    return row ? { id: String(row.id), value: parseJson(row.value), updatedAt: Number(row.updated_at) } : null;
  }

  async deleteMemory(companyId: string, scope: string, key: string): Promise<boolean> {
    const result = await this.#provider.query("DELETE FROM agency_memory WHERE company_id = $1 AND scope = $2 AND key = $3", [validateTenantCompanyId(companyId), scope, key]);
    return result.rowCount === 1;
  }
}
