/**
 * PostgreSQL durable job queue (FOR UPDATE SKIP LOCKED claims, fencing leases,
 * retries/backoff, DLQ, dependencies, unknown reconciliation, transactional
 * outbox with backpressure). Mirrors SqliteJobQueue semantics for self-hosted
 * and cloud profiles.
 */
import { randomUUID } from "node:crypto";
import { PostgresDatabaseProvider } from "../../db-postgres/src/index.ts";
import { normalizeLegacyJobState, type JobLease, type JobRecord, type JobQueue, type UnifiedJobState } from "../../contracts/src/index.ts";
import { OutboxBackpressureError, computeBackoffMs } from "./index.ts";

export interface PostgresJobQueueOptions {
  now?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  defaultLeaseMs?: number;
  maxOutboxPending?: number;
}

export interface PgEnqueueOptions {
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

interface Row {
  [key: string]: unknown;
}

const TERMINAL_STATES: readonly UnifiedJobState[] = ["succeeded", "failed", "canceled", "timed_out", "dead_letter"];

const MIGRATIONS = [
  {
    id: "001_jobs_core",
    name: "jobs_core_tables",
    sql: `
      CREATE TABLE IF NOT EXISTS squadia_jobs (
        id TEXT PRIMARY KEY,
        queue TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        state TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        run_after BIGINT NOT NULL,
        company_id TEXT,
        idempotency_key TEXT,
        lease_owner TEXT,
        lease_expires_at BIGINT,
        fencing_token BIGINT NOT NULL DEFAULT 0,
        last_error TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        result TEXT,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        finished_at BIGINT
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
        id BIGSERIAL PRIMARY KEY,
        job_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS squadia_outbox (
        seq BIGSERIAL NOT NULL UNIQUE,
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        published_at BIGINT
      );
    `,
  },
];

function parseRow(row: Row | undefined): JobRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    queue: String(row.queue),
    kind: String(row.kind),
    payload: JSON.parse(String(row.payload)),
    state: normalizeLegacyJobState(String(row.state)),
    priority: Number(row.priority),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runAfter: Number(row.run_after),
    companyId: row.company_id === null || row.company_id === undefined ? null : String(row.company_id),
    idempotencyKey: row.idempotency_key === null || row.idempotency_key === undefined ? null : String(row.idempotency_key),
    leaseOwner: row.lease_owner === null || row.lease_owner === undefined ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at === null || row.lease_expires_at === undefined ? null : Number(row.lease_expires_at),
    fencingToken: Number(row.fencing_token),
    lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
    cancelRequested: Number(row.cancel_requested ?? 0) === 1,
  };
}

type Uow = { query<T = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>; insert(sql: string, params?: unknown[]): Promise<void> };

export class PostgresJobQueue implements JobQueue {
  #provider: PostgresDatabaseProvider;
  #now: () => number;
  #baseBackoffMs: number;
  #maxBackoffMs: number;
  #defaultLeaseMs: number;
  #maxOutboxPending: number;

  private constructor(provider: PostgresDatabaseProvider, options: PostgresJobQueueOptions) {
    this.#provider = provider;
    this.#now = options.now ?? (() => Date.now());
    this.#baseBackoffMs = options.baseBackoffMs ?? 1000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.#defaultLeaseMs = options.defaultLeaseMs ?? 30_000;
    this.#maxOutboxPending = Math.max(1, Math.trunc(options.maxOutboxPending ?? 10_000));
  }

  static async open(provider: PostgresDatabaseProvider, options: PostgresJobQueueOptions = {}): Promise<PostgresJobQueue> {
    await provider.migrate(MIGRATIONS);
    return new PostgresJobQueue(provider, options);
  }

  async #event(uow: Uow, jobId: string, type: string, data: unknown, now: number): Promise<void> {
    await uow.insert("INSERT INTO squadia_job_events (job_id, type, data, created_at) VALUES ($1, $2, $3, $4)", [jobId, type, JSON.stringify(data ?? null), now]);
  }

  async #promoteDependents(uow: Uow, now: number): Promise<void> {
    await uow.insert(
      `UPDATE squadia_jobs
          SET state = CASE WHEN run_after <= $1 THEN 'queued' ELSE 'scheduled' END, updated_at = $2
        WHERE state = 'waiting_dependency' AND cancel_requested = 0
          AND NOT EXISTS (
            SELECT 1 FROM squadia_job_dependencies d JOIN squadia_jobs p ON p.id = d.depends_on_job_id
            WHERE d.job_id = squadia_jobs.id AND p.state <> 'succeeded'
          )`,
      [now, now],
    );
  }

  async enqueue(input: PgEnqueueOptions): Promise<JobRecord> {
    if (!input.queue || !input.kind) throw new Error("queue_and_kind_required");
    const key = input.idempotencyKey?.trim() || null;
    if (input.idempotencyKey !== undefined && input.idempotencyKey !== null && key === null) throw new Error("idempotency_key_empty");
    return this.#provider.transaction(async (uow) => {
      const now = input.now ?? this.#now();
      if (key) {
        const existing = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE idempotency_key = $1", [key]);
        if (existing.rows[0]) return parseRow(existing.rows[0])!;
      }
      const id = input.id ?? randomUUID();
      const dependsOn = [...new Set((input.dependsOn ?? []).filter((dep) => dep && dep !== id))];
      let ready = true;
      for (const dependency of dependsOn) {
        const parent = await uow.query<Row>("SELECT state FROM squadia_jobs WHERE id = $1", [dependency]);
        if (!parent.rows[0] || normalizeLegacyJobState(String(parent.rows[0].state)) !== "succeeded") ready = false;
      }
      const runAfter = input.runAfter ?? now;
      const state: UnifiedJobState = dependsOn.length > 0 && !ready ? "waiting_dependency" : runAfter > now ? "scheduled" : "queued";
      try {
        await uow.insert(
          `INSERT INTO squadia_jobs (id, queue, kind, payload, state, priority, attempts, max_attempts, run_after, company_id, idempotency_key, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10, $11, $12)`,
          [id, input.queue, input.kind, JSON.stringify(input.payload ?? null), state, Math.trunc(input.priority ?? 0), Math.max(1, Math.trunc(input.maxAttempts ?? 3)), runAfter, input.companyId ?? null, key, now, now],
        );
      } catch (error) {
        if (key && String((error as Error).message).includes("duplicate key")) {
          const existing = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE idempotency_key = $1", [key]);
          if (existing.rows[0]) return parseRow(existing.rows[0])!;
        }
        throw error;
      }
      for (const dependency of dependsOn) await uow.insert("INSERT INTO squadia_job_dependencies (job_id, depends_on_job_id) VALUES ($1, $2)", [id, dependency]);
      await this.#event(uow, id, "enqueued", { state, dependsOn }, now);
      const inserted = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1", [id]);
      return parseRow(inserted.rows[0])!;
    });
  }

  async claim(workerId: string, options: { queues?: string[]; leaseMs?: number; now?: number; maxConcurrent?: number } = {}): Promise<JobRecord | null> {
    if (!workerId) throw new Error("worker_id_required");
    return this.#provider.transaction(async (uow) => {
      const now = options.now ?? this.#now();
      const leaseMs = Math.max(1, options.leaseMs ?? this.#defaultLeaseMs);
      const params: unknown[] = [now];
      let queueClause = "";
      if (options.queues?.length) {
        const placeholders = options.queues.map((queue) => {
          params.push(queue);
          return `$${params.length}`;
        });
        queueClause = ` AND j.queue IN (${placeholders.join(", ")})`;
      }
      let capClause = "";
      if (options.maxConcurrent !== undefined && options.maxConcurrent > 0) {
        params.push(now);
        const nowParam = `$${params.length}`;
        params.push(Math.trunc(options.maxConcurrent));
        const capParam = `$${params.length}`;
        capClause = ` AND (SELECT COUNT(*) FROM squadia_jobs r WHERE r.state = 'running' AND r.queue = j.queue AND r.company_id IS NOT DISTINCT FROM j.company_id AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at > ${nowParam}) < ${capParam}`;
      }
      const candidate = await uow.query<Row>(
        `SELECT j.* FROM squadia_jobs j
          WHERE j.state IN ('queued', 'scheduled', 'retrying')
            AND j.run_after <= $1
            AND j.cancel_requested = 0
            ${queueClause}
            ${capClause}
            AND NOT EXISTS (
              SELECT 1 FROM squadia_job_dependencies d JOIN squadia_jobs p ON p.id = d.depends_on_job_id
              WHERE d.job_id = j.id AND p.state <> 'succeeded'
            )
          ORDER BY j.priority DESC, j.run_after ASC, j.created_at ASC, j.id ASC
          FOR UPDATE OF j SKIP LOCKED
          LIMIT 1`,
        params,
      );
      const row = candidate.rows[0];
      if (!row) return null;
      const updated = await uow.query<Row>(
        `UPDATE squadia_jobs
            SET state = 'running', attempts = attempts + 1, lease_owner = $1, lease_expires_at = $2,
                fencing_token = fencing_token + 1, updated_at = $3, finished_at = NULL
          WHERE id = $4 AND state = $5 AND fencing_token = $6
          RETURNING *`,
        [workerId, now + leaseMs, now, row.id, row.state, row.fencing_token],
      );
      const claimed = updated.rows[0];
      if (!claimed) return null;
      await this.#event(uow, String(row.id), "claimed", { workerId, leaseExpiresAt: now + leaseMs, fencingToken: Number(claimed.fencing_token), attempt: Number(claimed.attempts) }, now);
      return parseRow(claimed)!;
    });
  }

  async #findLeased(uow: Uow, lease: JobLease): Promise<Row | null> {
    const result = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1 FOR UPDATE", [lease.jobId]);
    const row = result.rows[0];
    if (!row || String(row.state) !== "running") return null;
    if (String(row.lease_owner ?? "") !== lease.workerId) return null;
    if (Number(row.fencing_token) !== lease.fencingToken) return null;
    return row;
  }

  async heartbeat(lease: JobLease, leaseMs = this.#defaultLeaseMs, options: { now?: number } = {}): Promise<boolean> {
    const now = options.now ?? this.#now();
    return this.#provider.transaction(async (uow) => {
      if (!(await this.#findLeased(uow, lease))) return false;
      const updated = await uow.query("UPDATE squadia_jobs SET lease_expires_at = $1, updated_at = $2 WHERE id = $3 AND state = 'running' AND lease_owner = $4 AND fencing_token = $5", [now + Math.max(1, leaseMs), now, lease.jobId, lease.workerId, lease.fencingToken]);
      return updated.rowCount === 1;
    });
  }

  async complete(lease: JobLease, result: { outbox?: Array<{ topic: string; payload: unknown }>; result?: unknown; now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction(async (uow) => {
      if (!(await this.#findLeased(uow, lease))) return false;
      const now = result.now ?? this.#now();
      if (result.outbox && result.outbox.length > 0) {
        const count = await uow.query<Row>("SELECT COUNT(*)::int AS total FROM squadia_outbox WHERE published_at IS NULL");
        const pending = Number(count.rows[0]?.total ?? 0);
        if (pending + result.outbox.length > this.#maxOutboxPending) throw new OutboxBackpressureError(pending, result.outbox.length, this.#maxOutboxPending);
      }
      const updated = await uow.query(
        "UPDATE squadia_jobs SET state = 'succeeded', finished_at = $1, updated_at = $2, result = $3, lease_expires_at = NULL, last_error = NULL WHERE id = $4 AND state = 'running' AND lease_owner = $5 AND fencing_token = $6 AND cancel_requested = 0",
        [now, now, result.result === undefined ? null : JSON.stringify(result.result), lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.rowCount !== 1) return false;
      for (const entry of result.outbox ?? []) {
        if (!entry.topic) throw new Error("outbox_topic_required");
        await uow.insert("INSERT INTO squadia_outbox (id, topic, payload, created_at) VALUES ($1, $2, $3, $4)", [randomUUID(), entry.topic, JSON.stringify(entry.payload ?? null), now]);
      }
      await this.#event(uow, lease.jobId, "succeeded", { workerId: lease.workerId, outboxCount: result.outbox?.length ?? 0 }, now);
      await this.#promoteDependents(uow, now);
      return true;
    });
  }

  async fail(lease: JobLease, error: string, options: { retryable?: boolean; timedOut?: boolean; now?: number } = {}): Promise<{ state: UnifiedJobState; attempts: number }> {
    return this.#provider.transaction(async (uow) => {
      const row = await this.#findLeased(uow, lease);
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
      const updated = await uow.query(
        "UPDATE squadia_jobs SET state = $1, run_after = $2, last_error = $3, lease_owner = NULL, lease_expires_at = NULL, updated_at = $4, finished_at = $5 WHERE id = $6 AND state = 'running' AND lease_owner = $7 AND fencing_token = $8",
        [nextState, runAfter, String(error).slice(0, 4000), now, finishedAt, lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.rowCount !== 1) throw new Error("stale_lease");
      await this.#event(uow, lease.jobId, nextState, { error: String(error).slice(0, 500), attempts, retryable, timedOut: options.timedOut === true }, now);
      return { state: nextState, attempts };
    });
  }

  async cancel(jobId: string, reason?: string, options: { now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction(async (uow) => {
      const result = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1 FOR UPDATE", [jobId]);
      const row = result.rows[0];
      if (!row) return false;
      const state = normalizeLegacyJobState(String(row.state));
      if (TERMINAL_STATES.includes(state)) return false;
      const now = options.now ?? this.#now();
      if (state === "running") {
        await uow.query("UPDATE squadia_jobs SET cancel_requested = 1, updated_at = $1 WHERE id = $2", [now, jobId]);
        await this.#event(uow, jobId, "cancel_requested", { reason: reason ?? null }, now);
        return true;
      }
      const updated = await uow.query(
        "UPDATE squadia_jobs SET state = 'canceled', cancel_requested = 1, finished_at = $1, updated_at = $2, last_error = COALESCE($3, last_error), lease_owner = NULL, lease_expires_at = NULL WHERE id = $4 AND state = $5",
        [now, now, reason ? `canceled: ${reason}` : null, jobId, row.state],
      );
      if (updated.rowCount !== 1) return false;
      await this.#event(uow, jobId, "canceled", { reason: reason ?? null }, now);
      return true;
    });
  }

  async markCanceled(lease: JobLease, reason?: string, options: { now?: number; force?: boolean } = {}): Promise<boolean> {
    return this.#provider.transaction(async (uow) => {
      const row = await this.#findLeased(uow, lease);
      if (!row) return false;
      if (!options.force && Number(row.cancel_requested ?? 0) !== 1) return false;
      const now = options.now ?? this.#now();
      const updated = await uow.query(
        "UPDATE squadia_jobs SET state = 'canceled', finished_at = $1, updated_at = $2, last_error = $3, lease_owner = NULL, lease_expires_at = NULL WHERE id = $4 AND state = 'running' AND lease_owner = $5 AND fencing_token = $6",
        [now, now, reason ? `canceled: ${reason}` : "canceled", lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.rowCount !== 1) return false;
      await this.#event(uow, lease.jobId, "canceled", { reason: reason ?? null, workerId: lease.workerId }, now);
      return true;
    });
  }

  async markUnknown(lease: JobLease, reason?: string, options: { now?: number } = {}): Promise<boolean> {
    return this.#provider.transaction(async (uow) => {
      if (!(await this.#findLeased(uow, lease))) return false;
      const now = options.now ?? this.#now();
      const updated = await uow.query(
        "UPDATE squadia_jobs SET state = 'unknown', last_error = $1, lease_owner = NULL, lease_expires_at = NULL, updated_at = $2, finished_at = NULL WHERE id = $3 AND state = 'running' AND lease_owner = $4 AND fencing_token = $5",
        [String(reason ?? "outcome_unknown").slice(0, 4000), now, lease.jobId, lease.workerId, lease.fencingToken],
      );
      if (updated.rowCount !== 1) return false;
      await this.#event(uow, lease.jobId, "unknown", { reason: String(reason ?? "outcome_unknown").slice(0, 500), workerId: lease.workerId }, now);
      return true;
    });
  }

  async resolveUnknown(jobId: string, resolution: "succeeded" | "failed" | "retry", options: { now?: number; result?: unknown } = {}): Promise<JobRecord | null> {
    return this.#provider.transaction(async (uow) => {
      const found = await uow.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1 FOR UPDATE", [jobId]);
      const row = found.rows[0];
      if (!row || String(row.state) !== "unknown") return null;
      const now = options.now ?? this.#now();
      if (resolution === "succeeded") {
        await uow.query("UPDATE squadia_jobs SET state = 'succeeded', finished_at = $1, updated_at = $2, result = $3, last_error = NULL WHERE id = $4 AND state = 'unknown'", [now, now, options.result === undefined ? null : JSON.stringify(options.result), jobId]);
        await this.#event(uow, jobId, "reconciled_succeeded", {}, now);
        await this.#promoteDependents(uow, now);
      } else if (resolution === "failed") {
        await uow.query("UPDATE squadia_jobs SET state = 'failed', finished_at = $1, updated_at = $2 WHERE id = $3 AND state = 'unknown'", [now, now, jobId]);
        await this.#event(uow, jobId, "reconciled_failed", {}, now);
      } else {
        const runAfter = now + computeBackoffMs(Math.max(1, Number(row.attempts)), String(row.id), this.#baseBackoffMs, this.#maxBackoffMs);
        await uow.query("UPDATE squadia_jobs SET state = 'retrying', run_after = $1, updated_at = $2, finished_at = NULL WHERE id = $3 AND state = 'unknown'", [runAfter, now, jobId]);
        await this.#event(uow, jobId, "reconciled_retry", { runAfter }, now);
      }
      return parseRow((await uow.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1", [jobId])).rows[0]);
    });
  }

  /**
   * Expired leases are parked as `unknown` (never auto-retried): the owner may
   * still be alive and an external side effect may already have happened.
   */
  async recoverExpired(options: { workerId?: string; now?: number } = {}): Promise<number> {
    return this.#provider.transaction(async (uow) => {
      const now = options.now ?? this.#now();
      const expired = await uow.query<Row>(
        "SELECT * FROM squadia_jobs WHERE state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= $1) FOR UPDATE SKIP LOCKED",
        [now],
      );
      let recovered = 0;
      for (const row of expired.rows) {
        const updated = await uow.query(
          "UPDATE squadia_jobs SET state = 'unknown', lease_owner = NULL, lease_expires_at = NULL, last_error = $1, updated_at = $2, finished_at = NULL WHERE id = $3 AND state = 'running' AND fencing_token = $4",
          ["lease_expired", now, row.id, row.fencing_token],
        );
        if (updated.rowCount !== 1) continue;
        recovered += 1;
        await this.#event(uow, String(row.id), "unknown", { reason: "lease_expired", workerId: options.workerId ?? null }, now);
      }
      return recovered;
    });
  }

  async get(jobId: string): Promise<JobRecord | null> {
    const result = await this.#provider.query<Row>("SELECT * FROM squadia_jobs WHERE id = $1", [jobId]);
    return parseRow(result.rows[0]);
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    const result = await this.#provider.query<Row>("SELECT cancel_requested FROM squadia_jobs WHERE id = $1", [jobId]);
    return Number(result.rows[0]?.cancel_requested ?? 0) === 1;
  }

  async listUnknown(limit = 100): Promise<JobRecord[]> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = await this.#provider.query<Row>("SELECT * FROM squadia_jobs WHERE state = 'unknown' ORDER BY updated_at ASC, id ASC LIMIT $1", [safe]);
    return result.rows.map((row) => parseRow(row)!);
  }

  async events(jobId: string): Promise<Array<{ type: string; data: unknown; createdAt: number }>> {
    const result = await this.#provider.query<Row>("SELECT type, data, created_at FROM squadia_job_events WHERE job_id = $1 ORDER BY id ASC", [jobId]);
    return result.rows.map((row) => ({ type: String(row.type), data: JSON.parse(String(row.data)), createdAt: Number(row.created_at) }));
  }

  async listOutbox(limit = 100): Promise<Array<{ id: string; topic: string; payload: unknown; createdAt: number; publishedAt: number | null }>> {
    const safe = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const result = await this.#provider.query<Row>("SELECT * FROM squadia_outbox WHERE published_at IS NULL ORDER BY created_at ASC, seq ASC LIMIT $1", [safe]);
    return result.rows.map((row) => ({
      id: String(row.id), topic: String(row.topic), payload: JSON.parse(String(row.payload)), createdAt: Number(row.created_at),
      publishedAt: row.published_at === null || row.published_at === undefined ? null : Number(row.published_at),
    }));
  }

  async markOutboxPublished(id: string, now = this.#now()): Promise<boolean> {
    const result = await this.#provider.query("UPDATE squadia_outbox SET published_at = $1 WHERE id = $2 AND published_at IS NULL", [now, id]);
    return result.rowCount === 1;
  }

  async metrics(): Promise<{ byState: Record<string, number>; outboxPending: number; runningExpired: number }> {
    const rows = await this.#provider.query<Row>("SELECT state, COUNT(*)::int AS total FROM squadia_jobs GROUP BY state");
    const byState: Record<string, number> = {};
    for (const row of rows.rows) byState[String(row.state)] = Number(row.total);
    const pending = await this.#provider.query<Row>("SELECT COUNT(*)::int AS total FROM squadia_outbox WHERE published_at IS NULL");
    const expired = await this.#provider.query<Row>("SELECT COUNT(*)::int AS total FROM squadia_jobs WHERE state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= $1)", [this.#now()]);
    return { byState, outboxPending: Number(pending.rows[0]?.total ?? 0), runningExpired: Number(expired.rows[0]?.total ?? 0) };
  }
}
