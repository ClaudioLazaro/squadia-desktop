/**
 * Durable outbox for landing-page webhook deliveries. Every external delivery
 * is recorded as a shared @squadia/queue job, retried with backoff by the
 * scheduler and, once delivered, publishes a transactional outbox event to the
 * local EventBus journal (landing.webhook.delivered) consumed by the audit log.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  JobWorker,
  OutboxDispatcher,
  SqliteEventBus,
  SqliteJobQueue,
} from "@squadia/queue";
import type { JobRecord } from "@squadia/contracts";
import { SqliteDatabaseProvider } from "@squadia/db-sqlite";
import { companySquadiaDataDir, resolveSquadiaBaseDataDir, appendAudit, runWithSquadiaCompany } from "./storage.js";
import { squadiaTelemetry } from "../../services/squadia/telemetry.js";

export const LANDING_WEBHOOK_QUEUE = "landing.webhooks";
export const LANDING_WEBHOOK_KIND = "landing.webhook";
export const LANDING_WEBHOOK_DELIVERED_TOPIC = "landing.webhook.delivered";
const WEBHOOK_DB_FILE = "landing-webhooks.sqlite";

function isBlockedForwardHost(hostnameRaw: string): boolean {
  const host = hostnameRaw.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "metadata.google.internal" || host === "metadata" || host === "instance-data") return true;
  if (host === "169.254.169.254" || host === "100.100.100.200" || host === "fd00:ec2::254") return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^fe80:/.test(host)) return true;
  return false;
}

export function validateForwardUrl(value: string): { url: string | null; reason?: string } {
  const raw = value.trim();
  if (!raw) return { url: null, reason: "empty" };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { url: null, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { url: null, reason: "protocol_not_allowed" };
  if (isBlockedForwardHost(parsed.hostname)) return { url: null, reason: "host_blocked" };
  if (parsed.username || parsed.password) return { url: null, reason: "credentials_in_url" };
  return { url: parsed.toString() };
}

const PERMANENT_FORWARD_ERRORS = new Set(["empty", "invalid_url", "protocol_not_allowed", "host_blocked", "credentials_in_url"]);

export async function forwardJson(
  url: string,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number | null; error?: string }> {
  const checked = validateForwardUrl(url);
  if (!checked.url) return { ok: false, status: null, error: checked.reason ?? "invalid_url" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(checked.url, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "SquadIA-Landing/1.0",
        "X-Squadia-Event": headers["X-Squadia-Event"] || "landing.event",
        ...headers,
      },
      body: JSON.stringify(payload),
    });
    // Body intentionally not read or logged (could contain sensitive data).
    try { await response.body?.cancel(); } catch { /* ignore */ }
    return { ok: response.status >= 200 && response.status < 300, status: response.status };
  } catch (err) {
    const aborted = (err as { name?: string })?.name === "AbortError";
    return { ok: false, status: null, error: aborted ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timer);
  }
}

export interface LandingWebhookJobPayload {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
  leadId: string;
  target: string;
}

interface OutboxHandle {
  companyId: string;
  provider: SqliteDatabaseProvider;
  queue: SqliteJobQueue;
  bus: SqliteEventBus;
  dispatcher: OutboxDispatcher;
  filePath: string;
}

const handles = new Map<string, OutboxHandle>();

function outboxFilePath(companyId: string): string | null {
  try {
    const dir = companySquadiaDataDir(companyId, resolveSquadiaBaseDataDir());
    return path.join(dir, WEBHOOK_DB_FILE);
  } catch {
    return null;
  }
}

function outboxFor(companyId: string): OutboxHandle | null {
  const filePath = outboxFilePath(companyId);
  if (!filePath) return null;
  const cached = handles.get(filePath);
  if (cached) return cached;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const provider = new SqliteDatabaseProvider(filePath);
  const queue = SqliteJobQueue.fromProvider(provider);
  const bus = new SqliteEventBus({ provider, pollIntervalMs: 1000 });
  const dispatcher = new OutboxDispatcher({ queue, bus });
  const handle: OutboxHandle = { companyId, provider, queue, bus, dispatcher, filePath };
  bus.subscribe(LANDING_WEBHOOK_DELIVERED_TOPIC, (event) => {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    squadiaTelemetry.increment("landing.webhook.events_delivered");
    runWithSquadiaCompany(companyId, () => {
      appendAudit(LANDING_WEBHOOK_DELIVERED_TOPIC, {
        leadId: payload.leadId ?? null,
        target: payload.target ?? null,
        status: payload.status ?? null,
      });
    });
  });
  handles.set(filePath, handle);
  return handle;
}

function jobError(result: { ok: boolean; status: number | null; error?: string }): Error & { retryable?: boolean } {
  const permanent = result.error ? PERMANENT_FORWARD_ERRORS.has(result.error) : false;
  const status = result.status;
  const retryable = !permanent && !(typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429);
  const message = result.error ?? `webhook_http_${status ?? "error"}`;
  return Object.assign(new Error(message), { retryable });
}

async function runWebhookJob(handle: OutboxHandle, job: JobRecord): Promise<{
  result: { ok: boolean; status: number | null; error?: string };
  outbox?: Array<{ topic: string; payload: unknown }>;
}> {
  const payload = (job.payload ?? {}) as Partial<LandingWebhookJobPayload>;
  const result = await forwardJson(payload.url ?? "", payload.body ?? {}, payload.headers ?? {});
  if (!result.ok) throw jobError(result);
  return {
    result,
    outbox: [{
      topic: LANDING_WEBHOOK_DELIVERED_TOPIC,
      payload: {
        companyId: handle.companyId,
        leadId: payload.leadId ?? null,
        target: payload.target ?? null,
        url: payload.url ?? null,
        status: result.status,
        jobId: job.id,
      },
    }],
  };
}

async function dispatchDeliveredEvents(handle: OutboxHandle, now?: number): Promise<number> {
  const dispatched = await handle.dispatcher.dispatchOnce(now);
  await handle.bus.pollOnce();
  return dispatched.published;
}

export interface LandingWebhookDeliveryResult {
  ok: boolean;
  status: number | null;
  error?: string;
  jobId?: string;
}

/**
 * Enqueues the webhook delivery durably and attempts it immediately. A failed
 * attempt stays in the durable queue for scheduler retries; a successful one
 * commits its outbox event transactionally with job completion.
 */
export async function deliverLandingWebhook(input: {
  companyId: string;
  leadId: string;
  target: string;
  url: string;
  payload: Record<string, unknown>;
  headers?: Record<string, string>;
  now?: number;
}): Promise<LandingWebhookDeliveryResult> {
  const handle = outboxFor(input.companyId);
  if (!handle) {
    return forwardJson(input.url, input.payload, input.headers ?? {});
  }
  const now = input.now ?? Date.now();
  const key = `landing-webhook:${input.leadId}:${input.target}:${createHash("sha256").update(input.url).digest("hex").slice(0, 16)}`;
  const payload: LandingWebhookJobPayload = {
    url: input.url,
    body: input.payload,
    headers: input.headers ?? {},
    leadId: input.leadId,
    target: input.target,
  };
  const job = await handle.queue.enqueue({
    queue: LANDING_WEBHOOK_QUEUE,
    kind: LANDING_WEBHOOK_KIND,
    payload,
    companyId: input.companyId,
    idempotencyKey: key,
    maxAttempts: 4,
    now,
  });
  const jobWithResult = job as JobRecord & { result?: unknown };
  if (job.state === "succeeded") {
    const prior = (jobWithResult.result ?? null) as { ok?: boolean; status?: number | null } | null;
    return { ok: prior?.ok !== false, status: prior?.status ?? null, jobId: job.id };
  }
  const workerId = `landing-webhook-immediate-${process.pid}`;
  const claimed = job.state === "running" ? null : await handle.queue.claimById(job.id, workerId, { now });
  if (!claimed) {
    if (job.state === "running") {
      return { ok: true, status: null, jobId: job.id };
    }
    return forwardJson(input.url, input.payload, input.headers ?? {});
  }
  const lease = {
    jobId: claimed.id,
    workerId,
    fencingToken: claimed.fencingToken,
    expiresAt: claimed.leaseExpiresAt ?? now + 30_000,
  };
  try {
    const outcome = await runWebhookJob(handle, claimed);
    await handle.queue.complete(lease, { result: outcome.result, outbox: outcome.outbox, now });
    await dispatchDeliveredEvents(handle, now);
    return { ...outcome.result, jobId: claimed.id };
  } catch (error) {
    const retryable = (error as { retryable?: boolean }).retryable !== false;
    const message = error instanceof Error ? error.message : String(error);
    await handle.queue.fail(lease, message, { retryable, now });
    const status = /^webhook_http_(\d+)$/.exec(message);
    return {
      ok: false,
      status: status ? Number(status[1]) : null,
      error: status ? undefined : message,
      jobId: claimed.id,
    };
  }
}

/** Processes due retry jobs and publishes pending outbox events. */
export async function drainLandingWebhookOutbox(
  companyId: string,
  options: { maxJobs?: number; now?: number } = {},
): Promise<{ processed: number; published: number; outcomes: string[] }> {
  const handle = outboxFor(companyId);
  if (!handle) return { processed: 0, published: 0, outcomes: [] };
  const nowValue = options.now ?? Date.now();
  const worker = new JobWorker({
    queue: handle.queue,
    workerId: `landing-webhook-worker-${process.pid}`,
    queues: [LANDING_WEBHOOK_QUEUE],
    now: () => nowValue,
    telemetry: squadiaTelemetry,
    handler: (job: JobRecord) => runWebhookJob(handle, job),
  });
  const outcomes: string[] = [];
  let processed = 0;
  const maxJobs = options.maxJobs ?? 10;
  for (let index = 0; index < maxJobs; index += 1) {
    const outcome = await worker.processOne();
    outcomes.push(outcome);
    if (outcome === "idle") break;
    if (outcome === "processed") processed += 1;
  }
  const published = await dispatchDeliveredEvents(handle, nowValue);
  return { processed, published, outcomes };
}

export function landingWebhookOutboxDiagnostics(companyId: string | null) {
  if (!companyId) return null;
  const handle = outboxFor(companyId);
  if (!handle) return null;
  return {
    filePath: handle.filePath,
    bus: handle.bus.diagnostics(),
  };
}

export function closeLandingWebhookOutboxHandles(): void {
  for (const handle of handles.values()) {
    try {
      handle.bus.stop();
      void handle.provider.close();
    } catch {
      // Best-effort cleanup; process exit closes remaining descriptors.
    }
  }
  handles.clear();
}
