/**
 * @squadia/contracts — framework-free use-case boundaries.
 * Contracts are intentionally structural: adapters stay replaceable
 * (PostgreSQL/SQLite, Tauri/self-hosted/cloud, local/remote providers).
 */

export type RuntimeProfileName = "desktop" | "self-hosted" | "cloud";
export type AuthMode = "local_trusted" | "session" | "oauth" | "sso";

export type UnifiedJobState =
  | "queued"
  | "scheduled"
  | "running"
  | "waiting_dependency"
  | "waiting_approval"
  | "retrying"
  | "paused"
  | "succeeded"
  | "failed"
  | "canceled"
  | "timed_out"
  | "dead_letter"
  | "unknown";

/** Maps legacy/domain states onto the unified execution vocabulary. */
export function normalizeLegacyJobState(input: string | null | undefined): UnifiedJobState {
  const value = String(input ?? "").trim().toLowerCase();
  if (!value) return "unknown";
  if (["queued", "pending", "ready", "backlog"].includes(value)) return "queued";
  if (["scheduled", "delayed", "run_after"].includes(value)) return "scheduled";
  if (["running", "in_progress", "active", "claimed", "working"].includes(value)) return "running";
  if (["waiting_dependency", "blocked", "waiting_dependencies", "dependency"].includes(value)) return "waiting_dependency";
  if (["waiting_approval", "pending_approval", "awaiting_approval"].includes(value)) return "waiting_approval";
  if (["retrying", "retry", "backoff"].includes(value)) return "retrying";
  if (["paused", "suspended", "on_hold"].includes(value)) return "paused";
  if (["succeeded", "succeed", "done", "completed", "complete", "success", "finished"].includes(value)) return "succeeded";
  if (["failed", "error", "failure"].includes(value)) return "failed";
  if (["canceled", "cancelled", "cancel"].includes(value)) return "canceled";
  if (["timed_out", "timeout", "expired"].includes(value)) return "timed_out";
  if (["dead_letter", "dead", "exhausted"].includes(value)) return "dead_letter";
  return "unknown";
}

export interface TenantContext {
  companyId: string;
  userId?: string | null;
  requestId?: string | null;
  profile: RuntimeProfileName;
  /** Optional company role carried by signed session tokens for RBAC. */
  role?: "owner" | "admin" | "operator" | "viewer";
}

export type Result<T, E = Error> = { ok: true; value: T } | { ok: false; error: E };

export interface AgentRuntime {
  readonly id: string;
  start(input: { runId: string; agentId: string; companyId: string; prompt: string; signal?: AbortSignal }): Promise<void>;
  cancel(runId: string, reason?: string): Promise<void>;
  status(runId: string): Promise<{ state: UnifiedJobState; detail?: string }>;
}

export interface AgentExecutor {
  execute(request: { runId: string; agentId: string; companyId: string; input: unknown; signal?: AbortSignal }): Promise<unknown>;
}

export interface WorkflowEngine {
  startWorkflow(input: { companyId: string; definitionId: string; input: unknown }): Promise<{ instanceId: string }>;
  cancelWorkflow(instanceId: string): Promise<void>;
}

export interface JobLease {
  jobId: string;
  workerId: string;
  fencingToken: number;
  expiresAt: number;
}

export interface JobRecord {
  id: string;
  queue: string;
  kind: string;
  payload: unknown;
  state: UnifiedJobState;
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAfter: number;
  companyId: string | null;
  idempotencyKey: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  fencingToken: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  cancelRequested?: boolean;
}

export interface JobQueue {
  enqueue(input: {
    queue: string;
    kind: string;
    payload: unknown;
    id?: string;
    priority?: number;
    runAfter?: number;
    maxAttempts?: number;
    companyId?: string | null;
    idempotencyKey?: string | null;
    dependsOn?: string[];
    now?: number;
  }): Promise<JobRecord>;
  claim(workerId: string, options?: { queues?: string[]; leaseMs?: number; now?: number }): Promise<JobRecord | null>;
  heartbeat(lease: JobLease, leaseMs?: number): Promise<boolean>;
  complete(lease: JobLease, result?: { outbox?: Array<{ topic: string; payload: unknown }> }): Promise<boolean>;
  fail(lease: JobLease, error: string, options?: { retryable?: boolean; now?: number }): Promise<{ state: UnifiedJobState; attempts: number }>;
  cancel(jobId: string, reason?: string): Promise<boolean>;
  recoverExpired(options?: { workerId?: string; now?: number }): Promise<number>;
  get(jobId: string): Promise<JobRecord | null>;
}

export interface JobExecutor {
  execute(job: JobRecord, signal: AbortSignal): Promise<unknown>;
}

export interface Scheduler {
  schedule(input: { jobId: string; runAt: number }): Promise<void>;
  tick(now?: number): Promise<number>;
}

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DatabaseProvider {
  readonly dialect: "postgresql" | "sqlite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  transaction<T>(work: (uow: UnitOfWork) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface UnitOfWork {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  insert(sql: string, params?: unknown[]): Promise<void>;
}

export interface StorageProvider {
  put(key: string, data: Uint8Array | Buffer, contentType?: string): Promise<{ key: string; bytes: number }>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<boolean>;
}

export interface SecretProvider {
  get(name: string): Promise<string | null>;
  has(name: string): Promise<boolean>;
}

export interface AIProvider {
  readonly id: string;
  complete(input: { model: string; messages: Array<{ role: string; content: string }>; signal?: AbortSignal }): Promise<{ text: string; usage?: { inputTokens?: number; outputTokens?: number } }>;
}

export interface MediaProvider {
  readonly id: string;
  readonly capabilities: readonly string[];
  render(input: { kind: string; input: unknown; outputPath?: string; signal?: AbortSignal }): Promise<{ artifactPath: string }>;
}

export interface ComponentStatusLike {
  id: string;
  installed?: boolean;
  platformSupported?: boolean;
  approxBytes?: number;
  requiresAuthorization?: boolean;
}

export interface ComponentManager {
  status(): Promise<ComponentStatusLike[]>;
  install(componentId: string, options?: { authorized?: boolean; signal?: AbortSignal }): Promise<{ installed: boolean }>;
  uninstall(componentId: string): Promise<{ removed: boolean }>;
}

export interface AuthenticationProvider {
  authenticate(request: { token?: string; profile: RuntimeProfileName }): Promise<TenantContext | null>;
}

export interface EventEnvelope<T = unknown> {
  id: string;
  type: string;
  companyId: string | null;
  timestamp: number;
  payload: T;
}

export interface EventBus {
  publish<T>(event: EventEnvelope<T>): Promise<void>;
  subscribe<T>(type: string, handler: (event: EventEnvelope<T>) => Promise<void> | void): () => void;
}

export * from "./engine-host.ts";
