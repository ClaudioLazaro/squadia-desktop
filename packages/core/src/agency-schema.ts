/**
 * Shared agency domain schema (SQL compatible with both SQLite and
 * PostgreSQL adapters). Every table is tenant-scoped by company_id and
 * external-effect idempotency keys are persisted without count/TTL eviction.
 */
export interface AgencyMigration {
  id: string;
  name: string;
  sql: string;
}

export const AGENCY_MIGRATIONS: readonly AgencyMigration[] = Object.freeze([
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
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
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
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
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
        created_at BIGINT NOT NULL,
        decided_at BIGINT,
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
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        finished_at BIGINT,
        PRIMARY KEY (company_id, id),
        UNIQUE (company_id, idempotency_key)
      );
      CREATE TABLE agency_memory (
        company_id TEXT NOT NULL,
        id TEXT NOT NULL,
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (company_id, id),
        UNIQUE (company_id, scope, key)
      );
    `,
  },
  {
    id: "002_agency_operation_data",
    name: "agency_operation_payload",
    sql: `
      ALTER TABLE agency_operations ADD COLUMN data TEXT;
    `,
  },
]);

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

export interface AgencyRepositoryLike {
  saveLead(companyId: string, input: { id?: string; name: string; status?: string; data?: unknown }, now?: number): Promise<{ id: string; companyId: string; status: string }>;
  listLeads(companyId: string, limit?: number): Promise<Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }>>;
  saveProject(companyId: string, input: { id?: string; clientId?: string | null; name: string; status?: string; data?: unknown }, now?: number): Promise<{ id: string; companyId: string; status: string }>;
  getProject<T = unknown>(companyId: string, projectId: string): Promise<{ id: string; name: string; status: string; data: T } | null>;
  listProjects(companyId: string, limit?: number): Promise<Array<{ id: string; name: string; status: string; data: unknown; updatedAt: number }>>;
  recordApproval(companyId: string, input: { id?: string; subjectType: string; subjectId: string; requestedBy?: string | null; data?: unknown }, now?: number): Promise<AgencyApproval>;
  getApproval(companyId: string, approvalId: string): Promise<AgencyApproval | null>;
  decideApproval(companyId: string, approvalId: string, decision: "approved" | "rejected", decidedBy: string, note?: string, now?: number): Promise<AgencyApproval>;
  listApprovals(companyId: string, status?: "pending" | "approved" | "rejected"): Promise<AgencyApproval[]>;
  getOperationByKey(companyId: string, idempotencyKey: string): Promise<AgencyOperation | null>;
  beginOperation(companyId: string, input: { idempotencyKey: string; requestHash: string; id?: string; now?: number }): Promise<{ operation: AgencyOperation; replayed: boolean }>;
  completeOperation(companyId: string, operationId: string, input: { state: "completed" | "failed" | "unknown"; response?: unknown; error?: string; now?: number }): Promise<AgencyOperation>;
  saveMemory(companyId: string, input: { scope: string; key: string; value: unknown; id?: string }, now?: number): Promise<{ id: string; scope: string; key: string; value: unknown }>;
  getMemory(companyId: string, scope: string, key: string): Promise<{ id: string; value: unknown; updatedAt: number } | null>;
  deleteMemory(companyId: string, scope: string, key: string): Promise<boolean>;
}
