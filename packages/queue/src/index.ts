/**
 * Durable job queue backed by the SQLite adapter. Supports atomic claims,
 * lease heartbeats with fencing tokens, bounded retries with exponential
 * backoff + jitter, dead-lettering, dependencies, cooperative cancellation,
 * crash/suspend recovery, per-company concurrency caps and transactional
 * outbox records committed together with job completion.
 */
import { randomUUID } from "node:crypto";
import { SqliteDatabaseProvider, type SqlParam } from "../../db-sqlite/src/index.ts";
import { normalizeLegacyJobState, type JobLease, type JobRecord, type JobQueue, type UnifiedJobState } from "../../contracts/src/index.ts";

export interface SqliteJobQueueOptions {
  provider: SqliteDatabaseProvider;
  now?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  defaultLeaseMs?: number;
  maxOutboxPending?: number;
}

export class OutboxBackpressureError extends Error {
  readonly code = "outbox_backpressure";
  readonly pending: number;
  readonly requested: number;
  readonly limit: number;
  constructor(pending: number, requested: number, limit: number) {
    super(`outbox_backpressure: ${pending} pendentes + ${requested} novos excedem o limite ${limit}; publique/limpe o outbox antes de concluir novos jobs.`);
    this.name = "OutboxBackpressureError";
    this.pending = pending;
    this.requested = requested;
    this.limit = limit;
  }
}

export interface EnqueueOptions {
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
}

export interface ClaimOptions {
  queues?: string[];
  leaseMs?: number;
  now?: number;
  maxConcurrent?: number;
}

export interface OutboxRecord {
  id: string;
  topic: string;
  payload: unknown;
  createdAt: number;
  publishedAt: number | null;
}

const TERMINAL_STATES: readonly UnifiedJobState[] = ["succeeded", "failed", "canceled", "timed_out", "dead_letter"];

export function computeBackoffMs(attempt: number, seed: string, baseMs = 1000, maxMs = 60_000): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  const jitter = 0.8 + ((hash % 200) / 1000);
  return Math.min(maxMs, Math.max(1, Math.floor(exponential * jitter)));
}

function parseRow(row: Record<string, any> | undefined): JobRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    queue: String(row.queue),
    kind: String(row.kind),
    payload: JSON.parse(String(row.payload)),
    state: normalizeLegacyJobState(row.state),
    priority: Number(row.priority),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runAfter: Number(row.run_after),
    companyId: row.company_id ?? null,
    idempotencyKey: row.idempotency_key ?? null,
    leaseOwner: row.lease_owner ?? null,
    leaseExpiresAt: row.lease_expires_at === null || row.lease_expires_at === undefined ? null : Number(row.lease_expires_at),
    fencingToken: Number(row.fencing_token),
    lastError: row.last_error ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
    cancelRequested: Number(row.cancel_requested ?? 0) === 1,
  };
}

export class SqliteJobQueue implements JobQueue {
  #provider: SqliteDatabaseProvider;
  #now: () => number;
  #baseBackoffMs: number;
  #maxBackoffMs: number;
  #defaultLeaseMs: number;
  #maxOutboxPending: number;

  private constructor(provider: SqliteDatabaseProvider, options: SqliteJobQueueOptions) {
    this.#provider = provider;
    this.#now = options.now ?? (() => Date.now());
    this.#baseBackoffMs = options.baseBackoffMs ?? 1000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.#defaultLeaseMs = options.defaultLeaseMs ?? 30_000;
    this.#maxOutboxPending = Math.max(1, Math.trunc(options.maxOutboxPending ?? 10_000));
    this.#migrate();
  }

  static async open(filePath: string, options: { now?: () => number; baseBackoffMs?: number; maxBackoffMs?: number; defaultLeaseMs?: number; maxOutboxPending?: number } = {}): Promise<SqliteJobQueue> {
    const provider = new SqliteDatabaseProvider(filePath);
    return new SqliteJobQueue(provider, { provider, ...options });
  }

  static fromProvider(provider: SqliteDatabaseProvider, options: Partial<SqliteJobQueueOptions> = {}): SqliteJobQueue {
    return new SqliteJobQueue(provider, { provider, ...options });
  }

  #migrate(): void {
    this.#provider.execSync(`
      CREATE TABLE IF NOT EXISTS squadia_jobs (
        id TEXT PRIMARY KEY,
        queue TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        state TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        run_after INTEGER NOT NULL,
        company_id TEXT,
        idempotency_key TEXT,
        lease_owner TEXT,
        lease_expires_at INTEGER,
        fencing_token INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        result TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS squadia_jobs_idempotency_key ON squadia_jobs (idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS squadia_jobs_claim_idx ON squadia_jobs (state, queue, priority DESC, run_after, created_at);
      CREATE INDEX IF NOT EXISTS squadia_jobs_running_idx ON squadia_jobs (state, queue, company_id, lease_expires_at);
      CREATE TABLE IF NOT EXISTS squadia_job_dependencies (
        job_id TEXT NOT NULL REFERENCES squadia_jobs(id) ON DELETE CASCADE,
        depends_on_job_id TEXT NOT NULL,
        PRIMARY KEY (job_id, depends_on_job_id)
      );
      CREATE TABLE IF NOT EXISTS squadia_job_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS squadia_outbox (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        published_at INTEGER
      );
    `);
  }

  #event(jobId: string, type: string, data: unknown, now: number): void {
    this.#provider.runSync("INSERT INTO squadia_job_events (job_id, type, data, created_at) VALUES (?, ?, ?, ?)", [jobId, type, JSON.stringify(data ?? null), now]);
  }

  #promoteReadyDependents(now: number): void {
    this.#provider.runSync(
      `UPDATE squadia_jobs
         SET state = CASE WHEN run_after <= ? THEN 'queued' ELSE 'scheduled' END,
             updated_at = ?
       WHERE state = 'waiting_dependency'
         AND cancel_requested = 0
         AND NOT EXISTS (
           SELECT 1 FROM squadia_job_dependencies d
           JOIN squadia_jobs p ON p.id = d.depends_on_job_id
           WHERE d.job_id = squadia_jobs.id AND p.state <> 'succeeded'
         )`,
      [now, now],
    );
  }

  async enqueue(input: EnqueueOptions): Promise<JobRecord> {
    if (!input.queue || !input.kind) throw new Error("queue_and_kind_required");
    const key = input.idempotencyKey?.trim() || null;
    if (input.idempotencyKey !== undefined && input.idempotencyKey !== null && key === null) throw new Error("idempotency_key_empty");
    return this.#provider.transaction((uow) => {
      const now = input.now ?? this.#now();
      if (key) {
        const existing = uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE idempotency_key = ?", [key]).rows[0];
        if (existing) return parseRow(existing)!;
      }
      const id = input.id ?? randomUUID();
      const dependsOn = [...new Set((input.dependsOn ?? []).filter((dependency) => dependency && dependency !== id))];
      let ready = true;
      for (const dependency of dependsOn) {
        const parent = uow.query<Record<string, any>>("SELECT state FROM squadia_jobs WHERE id = ?", [dependency]).rows[0];
        if (!parent || normalizeLegacyJobState(parent.state) !== "succeeded") ready = false;
      }
      const runAfter = input.runAfter ?? now;
      const state: UnifiedJobState = dependsOn.length > 0 && !ready ? "waiting_dependency" : runAfter > now ? "scheduled" : "queued";
      try {
        uow.run(
          `INSERT INTO squadia_jobs (id, queue, kind, payload, state, priority, attempts, max_attempts, run_after, company_id, idempotency_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
          [id, input.queue, input.kind, JSON.stringify(input.payload ?? null), state, Math.trunc(input.priority ?? 0), Math.max(1, Math.trunc(input.maxAttempts ?? 3)), runAfter, input.companyId ?? null, key, now, now],
        );
      } catch (error) {
        if (key && String((error as Error).message).includes("UNIQUE constraint failed")) {
          const existing = uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE idempotency_key = ?", [key]).rows[0];
          if (existing) return parseRow(existing)!;
        }
        throw error;
      }
      for (const dependency of dependsOn) uow.run("INSERT INTO squadia_job_dependencies (job_id, depends_on_job_id) VALUES (?, ?)", [id, dependency]);
      this.#eventWithUow(uow, id, "enqueued", { state, dependsOn }, now);
      return parseRow(uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [id]).rows[0])!;
    });
  }

  #eventWithUow(uow: { run(sql: string, params?: SqlParam[]): { changes: number } }, jobId: string, type: string, data: unknown, now: number): void {
    uow.run("INSERT INTO squadia_job_events (job_id, type, data, created_at) VALUES (?, ?, ?, ?)", [jobId, type, JSON.stringify(data ?? null), now]);
  }

  async claim(workerId: string, options: ClaimOptions = {}): Promise<JobRecord | null> {
    if (!workerId) throw new Error("worker_id_required");
    return this.#provider.transaction((uow) => {
      const now = options.now ?? this.#now();
      const leaseMs = Math.max(1, options.leaseMs ?? this.#defaultLeaseMs);
      const queues = options.queues?.length ? options.queues : null;
      const params: SqlParam[] = [now];
      let queueClause = "";
      if (queues) {
        queueClause = ` AND j.queue IN (${queues.map(() => "?").join(", ")})`;
        params.push(...queues);
      }
      let capClause = "";
      if (options.maxConcurrent !== undefined && options.maxConcurrent > 0) {
        capClause = ` AND (SELECT COUNT(*) FROM squadia_jobs r WHERE r.state = 'running' AND r.queue = j.queue AND r.company_id IS j.company_id AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at > ?) < ?`;
        params.push(now, Math.trunc(options.maxConcurrent));
      }
      const candidate = uow.query<Record<string, any>>(
        `SELECT j.* FROM squadia_jobs j
          WHERE j.state IN ('queued', 'scheduled', 'retrying')
            AND j.run_after <= ?
            AND j.cancel_requested = 0
            ${queueClause}
            ${capClause}
            AND NOT EXISTS (
              SELECT 1 FROM squadia_job_dependencies d
              JOIN squadia_jobs p ON p.id = d.depends_on_job_id
              WHERE d.job_id = j.id AND p.state <> 'succeeded'
            )
          ORDER BY j.priority DESC, j.run_after ASC, j.created_at ASC, j.id ASC
          LIMIT 1`,
        params,
      ).rows[0];
      if (!candidate) return null;
      const updated = uow.run(
        `UPDATE squadia_jobs
            SET state = 'running', attempts = attempts + 1, lease_owner = ?, lease_expires_at = ?,
                fencing_token = fencing_token + 1, updated_at = ?, finished_at = NULL
          WHERE id = ? AND state = ? AND fencing_token = ?`,
        [workerId, now + leaseMs, now, candidate.id, candidate.state, candidate.fencing_token],
      );
      if (updated.changes !== 1) return null;
      this.#eventWithUow(uow, String(candidate.id), "claimed", { workerId, leaseExpiresAt: now + leaseMs, fencingToken: Number(candidate.fencing_token) + 1, attempt: Number(candidate.attempts) + 1 }, now);
      return parseRow(uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [candidate.id]).rows[0])!;
    });
  }

  /**
   * Claims one specific due job by id (used when a flow enqueues a durable
   * effect and attempts it immediately without racing earlier queue work).
   */
  async claimById(jobId: string, workerId: string, options: { leaseMs?: number; now?: number } = {}): Promise<JobRecord | null> {
    if (!jobId) throw new Error("job_id_required");
    if (!workerId) throw new Error("worker_id_required");
    return this.#provider.transaction((uow) => {
      const now = options.now ?? this.#now();
      const leaseMs = Math.max(1, options.leaseMs ?? this.#defaultLeaseMs);
      const candidate = uow.query<Record<string, any>>(
        `SELECT * FROM squadia_jobs
          WHERE id = ? AND state IN ('queued', 'scheduled', 'retrying')
            AND run_after <= ? AND cancel_requested = 0
          LIMIT 1`,
        [jobId, now],
      ).rows[0];
      if (!candidate) return null;
      const updated = uow.run(
        `UPDATE squadia_jobs
            SET state = 'running', attempts = attempts + 1, lease_owner = ?, lease_expires_at = ?,
                fencing_token = fencing_token + 1, updated_at = ?, finished_at = NULL
          WHERE id = ? AND state = ? AND fencing_token = ?`,
        [workerId, now + leaseMs, now, candidate.id, candidate.state, candidate.fencing_token],
      );
      if (updated.changes !== 1) return null;
      this.#eventWithUow(uow, String(candidate.id), "claimed", { workerId, leaseExpiresAt: now + leaseMs, fencingToken: Number(candidate.fencing_token) + 1, attempt: Number(candidate.attempts) + 1 }, now);
      return parseRow(uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [candidate.id]).rows[0])!;
    });
  }

  #assertLease(uow: { query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): { rows: T[] }; run(sql: string, params?: SqlParam[]): { changes: number } }, lease: JobLease): Record<string, any> | null {
    const row = uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [lease.jobId]).rows[0];
    if (!row) return null;
    if (String(row.state) !== "running") return null;
    if (String(row.lease_owner ?? "") !== lease.workerId) return null;
    if (Number(row.fencing_token) !== lease.fencingToken) return null;
    return row;
  }

  async heartbeat(lease: JobLease, leaseMs = this.#defaultLeaseMs, options: { now?: number } = {}): Promise<boolean> {
    const now = options.now ?? this.#now();
    const result = await this.#provider.transaction((uow) => {
      if (!this.#assertLease(uow, lease)) return false;
      return uow.run(
        "UPDATE squadia_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND state = 'running' AND lease_owner = ? AND fencing_token = ?",
        [now + Math.max(1, leaseMs), now, lease.jobId, lease.workerId, lease.fencingToken],
      ).changes === 1;
    });
    return result;
  }

  async complete(lease: JobLease, result: { outbox?: Array<{ topic: string; payload: unknown }>; result?: unknown; now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction((uow) => {
      const row = this.#assertLease(uow, lease);
      if (!row) return false;
      const now = result.now ?? this.#now();
      const pendingOutbox = result.outbox && result.outbox.length > 0
        ? Number(uow.query<Record<string, any>>("SELECT COUNT(*) AS total FROM squadia_outbox WHERE published_at IS NULL").rows[0]?.total ?? 0)
        : 0;
      if (result.outbox && pendingOutbox + result.outbox.length > this.#maxOutboxPending) {
        throw new OutboxBackpressureError(pendingOutbox, result.outbox.length, this.#maxOutboxPending);
      }
      const updated = uow.run(
        "UPDATE squadia_jobs SET state = 'succeeded', finished_at = ?, updated_at = ?, result = ?, lease_expires_at = NULL, last_error = NULL WHERE id = ? AND state = 'running' AND lease_owner = ? AND fencing_token = ? AND cancel_requested = 0",
        [now, now, result.result === undefined ? null : JSON.stringify(result.result), lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.changes !== 1) return false;
      for (const entry of result.outbox ?? []) {
        if (!entry.topic) throw new Error("outbox_topic_required");
        uow.run("INSERT INTO squadia_outbox (id, topic, payload, created_at) VALUES (?, ?, ?, ?)", [randomUUID(), entry.topic, JSON.stringify(entry.payload ?? null), now]);
      }
      this.#eventWithUow(uow, lease.jobId, "succeeded", { workerId: lease.workerId, outboxCount: result.outbox?.length ?? 0 }, now);
      this.#promoteReadyDependents(now);
      return true;
    });
  }

  async fail(lease: JobLease, error: string, options: { retryable?: boolean; timedOut?: boolean; now?: number } = {}): Promise<{ state: UnifiedJobState; attempts: number }> {
    return this.#provider.transaction((uow) => {
      const row = this.#assertLease(uow, lease);
      if (!row) throw new Error("stale_lease");
      const now = options.now ?? this.#now();
      const attempts = Number(row.attempts);
      const maxAttempts = Number(row.max_attempts);
      const retryable = options.retryable !== false;
      let nextState: UnifiedJobState;
      let runAfter = Number(row.run_after);
      let finishedAt: number | null = null;
      if (options.timedOut === true) {
        nextState = "timed_out";
        finishedAt = now;
        runAfter = now;
      } else if (retryable && attempts < maxAttempts) {
        nextState = "retrying";
        runAfter = now + computeBackoffMs(attempts, String(row.id), this.#baseBackoffMs, this.#maxBackoffMs);
      } else if (retryable) {
        nextState = "dead_letter";
        finishedAt = now;
      } else {
        nextState = "failed";
        finishedAt = now;
      }
      const updated = uow.run(
        "UPDATE squadia_jobs SET state = ?, run_after = ?, last_error = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?, finished_at = ? WHERE id = ? AND state = 'running' AND lease_owner = ? AND fencing_token = ?",
        [nextState, runAfter, String(error).slice(0, 4000), now, finishedAt, lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.changes !== 1) throw new Error("stale_lease");
      this.#eventWithUow(uow, lease.jobId, nextState, { error: String(error).slice(0, 500), attempts, retryable, timedOut: options.timedOut === true }, now);
      return { state: nextState, attempts };
    });
  }

  async cancel(jobId: string, reason?: string, options: { now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction((uow) => {
      const row = uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [jobId]).rows[0];
      if (!row) return false;
      const state = normalizeLegacyJobState(row.state);
      if (TERMINAL_STATES.includes(state)) return false;
      const now = options.now ?? this.#now();
      if (state === "running") {
        uow.run("UPDATE squadia_jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?", [now, jobId]);
        this.#eventWithUow(uow, jobId, "cancel_requested", { reason: reason ?? null }, now);
        return true;
      }
      const updated = uow.run(
        "UPDATE squadia_jobs SET state = 'canceled', cancel_requested = 1, finished_at = ?, updated_at = ?, last_error = COALESCE(?, last_error), lease_owner = NULL, lease_expires_at = NULL WHERE id = ? AND state = ?",
        [now, now, reason ? `canceled: ${reason}` : null, jobId, row.state],
      );
      if (updated.changes !== 1) return false;
      this.#eventWithUow(uow, jobId, "canceled", { reason: reason ?? null }, now);
      return true;
    });
  }

  /**
   * Parks a running job whose external side effect has an uncertain outcome.
   * It is never retried automatically; an operator/conciler must call
   * `resolveUnknown` after checking the provider.
   */
  async markUnknown(lease: JobLease, reason?: string, options: { now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction((uow) => {
      const row = this.#assertLease(uow, lease);
      if (!row) return false;
      const now = options.now ?? this.#now();
      const updated = uow.run(
        "UPDATE squadia_jobs SET state = 'unknown', last_error = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?, finished_at = NULL WHERE id = ? AND state = 'running' AND lease_owner = ? AND fencing_token = ?",
        [String(reason ?? "outcome_unknown").slice(0, 4000), now, lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.changes !== 1) return false;
      this.#eventWithUow(uow, lease.jobId, "unknown", { reason: String(reason ?? "outcome_unknown").slice(0, 500), workerId: lease.workerId }, now);
      return true;
    });
  }

  /** Resolves a parked `unknown` job after reconciliation with the provider. */
  async resolveUnknown(
    jobId: string,
    resolution: "succeeded" | "failed" | "retry",
    options: { now?: number; result?: unknown } = {},
  ): Promise<JobRecord | null> {
    return this.#provider.transaction((uow) => {
      const row = uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [jobId]).rows[0];
      if (!row || String(row.state) !== "unknown") return null;
      const now = options.now ?? this.#now();
      if (resolution === "succeeded") {
        uow.run(
          "UPDATE squadia_jobs SET state = 'succeeded', finished_at = ?, updated_at = ?, result = ?, last_error = NULL WHERE id = ? AND state = 'unknown'",
          [now, now, options.result === undefined ? null : JSON.stringify(options.result), jobId],
        );
        this.#eventWithUow(uow, jobId, "reconciled_succeeded", {}, now);
        this.#promoteReadyDependents(now);
      } else if (resolution === "failed") {
        uow.run(
          "UPDATE squadia_jobs SET state = 'failed', finished_at = ?, updated_at = ? WHERE id = ? AND state = 'unknown'",
          [now, now, jobId],
        );
        this.#eventWithUow(uow, jobId, "reconciled_failed", {}, now);
      } else {
        const runAfter = now + computeBackoffMs(Math.max(1, Number(row.attempts)), String(row.id), this.#baseBackoffMs, this.#maxBackoffMs);
        uow.run(
          "UPDATE squadia_jobs SET state = 'retrying', run_after = ?, updated_at = ?, finished_at = NULL WHERE id = ? AND state = 'unknown'",
          [runAfter, now, jobId],
        );
        this.#eventWithUow(uow, jobId, "reconciled_retry", { runAfter }, now);
      }
      return parseRow(uow.query<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [jobId]).rows[0]);
    });
  }

  async listUnknown(limit = 100): Promise<JobRecord[]> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    return this.#provider
      .querySync<Record<string, any>>("SELECT * FROM squadia_jobs WHERE state = 'unknown' ORDER BY updated_at ASC, id ASC LIMIT ?", [safeLimit])
      .rows.map((row) => parseRow(row)!);
  }

  /** Transitions a running job to canceled after cooperative cancellation. */
  async markCanceled(lease: JobLease, reason?: string, options: { now?: number; force?: boolean } = {}): Promise<boolean> {
    return this.#provider.transaction((uow) => {
      const row = this.#assertLease(uow, lease);
      if (!row) return false;
      if (!options.force && Number(row.cancel_requested ?? 0) !== 1) return false;
      const now = options.now ?? this.#now();
      const updated = uow.run(
        "UPDATE squadia_jobs SET state = 'canceled', finished_at = ?, updated_at = ?, last_error = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ? AND state = 'running' AND lease_owner = ? AND fencing_token = ?",
        [now, now, reason ? `canceled: ${reason}` : "canceled", lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.changes !== 1) return false;
      this.#eventWithUow(uow, lease.jobId, "canceled", { reason: reason ?? null, workerId: lease.workerId }, now);
      return true;
    });
  }

  /**
   * Abandoned/expired running leases are parked as `unknown` rather than
   * retried: the owner may still be alive or an external effect may already
   * have happened. Only explicit reconciliation (resolveUnknown) may retry.
   */
  async recoverExpired(options: { workerId?: string; now?: number } = {}): Promise<number> {
    return this.#provider.transaction((uow) => {
      const now = options.now ?? this.#now();
      const expired = uow.query<Record<string, any>>(
        "SELECT * FROM squadia_jobs WHERE state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)",
        [now],
      ).rows;
      let recovered = 0;
      for (const row of expired) {
        const updated = uow.run(
          "UPDATE squadia_jobs SET state = 'unknown', lease_owner = NULL, lease_expires_at = NULL, last_error = ?, updated_at = ?, finished_at = NULL WHERE id = ? AND state = 'running' AND fencing_token = ?",
          ["lease_expired", now, row.id, row.fencing_token],
        );
        if (updated.changes !== 1) continue;
        recovered += 1;
        this.#eventWithUow(uow, String(row.id), "unknown", { reason: "lease_expired", workerId: options.workerId ?? null }, now);
      }
      return recovered;
    });
  }

  async get(jobId: string): Promise<JobRecord | null> {
    const row = this.#provider.querySync<Record<string, any>>("SELECT * FROM squadia_jobs WHERE id = ?", [jobId]).rows[0];
    return parseRow(row);
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    const row = this.#provider.querySync<Record<string, any>>("SELECT cancel_requested FROM squadia_jobs WHERE id = ?", [jobId]).rows[0];
    return Number(row?.cancel_requested ?? 0) === 1;
  }

  async events(jobId: string): Promise<Array<{ type: string; data: unknown; createdAt: number }>> {
    return this.#provider.querySync<Record<string, any>>("SELECT type, data, created_at FROM squadia_job_events WHERE job_id = ? ORDER BY id ASC", [jobId]).rows.map((row) => ({
      type: String(row.type),
      data: JSON.parse(String(row.data)),
      createdAt: Number(row.created_at),
    }));
  }

  async listOutbox(limit = 100): Promise<OutboxRecord[]> {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    return this.#provider.querySync<Record<string, any>>("SELECT * FROM squadia_outbox WHERE published_at IS NULL ORDER BY created_at ASC, rowid ASC LIMIT ?", [safeLimit]).rows.map((row) => ({
      id: String(row.id),
      topic: String(row.topic),
      payload: JSON.parse(String(row.payload)),
      createdAt: Number(row.created_at),
      publishedAt: row.published_at === null || row.published_at === undefined ? null : Number(row.published_at),
    }));
  }

  async markOutboxPublished(id: string, now = this.#now()): Promise<boolean> {
    return this.#provider.runSync("UPDATE squadia_outbox SET published_at = ? WHERE id = ? AND published_at IS NULL", [now, id]).changes === 1;
  }

  async metrics(): Promise<{ byState: Record<string, number>; outboxPending: number; runningExpired: number }> {
    const rows = this.#provider.querySync<Record<string, any>>("SELECT state, COUNT(*) AS total FROM squadia_jobs GROUP BY state").rows;
    const byState: Record<string, number> = {};
    for (const row of rows) byState[String(row.state)] = Number(row.total);
    const outboxPending = Number(this.#provider.querySync<Record<string, any>>("SELECT COUNT(*) AS total FROM squadia_outbox WHERE published_at IS NULL").rows[0]?.total ?? 0);
    const runningExpired = Number(this.#provider.querySync<Record<string, any>>("SELECT COUNT(*) AS total FROM squadia_jobs WHERE state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)", [this.#now()]).rows[0]?.total ?? 0);
    return { byState, outboxPending, runningExpired };
  }
}

export { SqliteEventBus, PostgresEventBus, OutboxDispatcher, SqliteOutboxDispatcher, type OutboxSource } from "./events.ts";
export {
  JobWorker,
  UncertainJobOutcomeError,
  summarizeWorkerOutcomes,
  type JobExecutionContext,
  type JobHandlerResult,
  type JobWorkerOptions,
  type JobProcessOutcome,
  type WorkerQueue,
} from "./worker.ts";
export {
  UnknownJobReconciler,
  type UnknownJobResolution,
  type UnknownJobResolver,
  type UnknownJobQueueLike,
  type UnknownReconciliationReport,
} from "./reconciler.ts";
