import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteJobQueue } from "@squadia/queue";
import { SqliteDatabaseProvider } from "@squadia/db-sqlite";
import {
  closeLandingWebhookOutboxHandles,
  deliverLandingWebhook,
  drainLandingWebhookOutbox,
  forwardJson,
  validateForwardUrl,
} from "../routes/squadia/landing-webhook-outbox.js";
import { companySquadiaDataDir } from "../routes/squadia/storage.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function jsonResponse(status: number) {
  return new Response(null, { status });
}

describe("landing webhook durable outbox", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "landing-outbox-"));
    vi.stubEnv("SQUADIA_DATA_DIR", tmpDir);
    vi.stubEnv("SQUADIA_CONTEXT_DIR", path.join(tmpDir, "context"));
    vi.stubEnv("SQUADIA_DISABLE_SCHEDULER", "1");
    vi.stubEnv("SQUADIA_DISABLE_PLUGIN_SYNC", "1");
    closeLandingWebhookOutboxHandles();
  });

  afterEach(() => {
    closeLandingWebhookOutboxHandles();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("records a successful delivery as a queue job and publishes the outbox event to the audit journal", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["X-Squadia-Event"]).toBe("landing.lead");
      return jsonResponse(204);
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await deliverLandingWebhook({
      companyId: COMPANY_A,
      leadId: "lead_1",
      target: "form",
      url: "https://hooks.example.com/lead",
      payload: { event: "landing.lead" },
      headers: { "X-Squadia-Event": "landing.lead" },
    });
    expect(result).toMatchObject({ ok: true, status: 204 });
    expect(result.jobId).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    const provider = new SqliteDatabaseProvider(path.join(companyDir, "landing-webhooks.sqlite"));
    try {
      const queue = SqliteJobQueue.fromProvider(provider);
      const job = await queue.get(result.jobId!);
      expect(job?.state).toBe("succeeded");
      expect(job?.idempotencyKey).toContain("landing-webhook:lead_1:form:");
      expect(await queue.listOutbox()).toHaveLength(0);
      const events = provider.querySync<{ type: string }>("SELECT type FROM squadia_event_journal ORDER BY seq ASC").rows;
      expect(events.map((event) => event.type)).toEqual(["landing.webhook.delivered"]);
    } finally {
      await provider.close();
    }
    const audit = fs.readFileSync(path.join(companyDir, "squadia-audit.log"), "utf8");
    expect(audit).toContain("landing.webhook.delivered");
    expect(audit).toContain("lead_1");
  });

  it("keeps retryable failures in the durable queue and delivers them on the next scheduler drain", async () => {
    let status = 503;
    const fetchMock = vi.fn(async () => jsonResponse(status));
    vi.stubGlobal("fetch", fetchMock);
    const first = await deliverLandingWebhook({
      companyId: COMPANY_A,
      leadId: "lead_retry",
      target: "crm",
      url: "https://hooks.example.com/crm",
      payload: { event: "landing.lead" },
    });
    expect(first).toMatchObject({ ok: false, status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    const file = path.join(companyDir, "landing-webhooks.sqlite");
    {
      const provider = new SqliteDatabaseProvider(file);
      try {
        const queue = SqliteJobQueue.fromProvider(provider);
        const job = await queue.get(first.jobId!);
        expect(job?.state).toBe("retrying");
        expect(job?.attempts).toBe(1);
        expect(await queue.listOutbox()).toHaveLength(0);
      } finally {
        await provider.close();
      }
    }

    status = 200;
    const drained = await drainLandingWebhookOutbox(COMPANY_A, { now: Date.now() + 120_000, maxJobs: 5 });
    expect(drained.processed).toBe(1);
    expect(drained.published).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    {
      const provider = new SqliteDatabaseProvider(file);
      try {
        const queue = SqliteJobQueue.fromProvider(provider);
        const job = await queue.get(first.jobId!);
        expect(job?.state).toBe("succeeded");
        expect(job?.attempts).toBe(2);
        const outbox = await queue.listOutbox();
        expect(outbox).toHaveLength(0);
        const events = provider.querySync<{ payload: string }>("SELECT payload FROM squadia_event_journal").rows;
        expect(events.some((event) => event.payload.includes("lead_retry"))).toBe(true);
      } finally {
        await provider.close();
      }
    }
  });

  it("fails non-retryable 4xx responses permanently and rejects unsafe webhook URLs", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(400));
    vi.stubGlobal("fetch", fetchMock);
    const badRequest = await deliverLandingWebhook({
      companyId: COMPANY_A,
      leadId: "lead_bad",
      target: "cdp",
      url: "https://hooks.example.com/cdp",
      payload: {},
    });
    expect(badRequest).toMatchObject({ ok: false, status: 400 });
    const companyDir = companySquadiaDataDir(COMPANY_A, tmpDir);
    {
      const provider = new SqliteDatabaseProvider(path.join(companyDir, "landing-webhooks.sqlite"));
      try {
        const job = await SqliteJobQueue.fromProvider(provider).get(badRequest.jobId!);
        expect(job?.state).toBe("failed");
      } finally {
        await provider.close();
      }
    }

    fetchMock.mockClear();
    const blocked = await deliverLandingWebhook({
      companyId: COMPANY_A,
      leadId: "lead_ssrf",
      target: "webhook",
      url: "http://169.254.169.254/latest/meta-data",
      payload: {},
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe("host_blocked");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(validateForwardUrl("http://user:pass@example.com")).toMatchObject({ url: null, reason: "credentials_in_url" });
    expect(await forwardJson("ftp://example.com", {})).toMatchObject({ ok: false, error: "protocol_not_allowed" });
  });
});
