import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import requestLib from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { squadiaRoutes } from "../routes/squadia.js";
import {
  reconcileOperationWithProvider,
  type OperationReconcilerDeps,
} from "../routes/squadia/operation-reconcilers.js";
import { runIdempotentOperation, listAgencyOperations } from "../routes/squadia/operations.js";
import type { IntegrationsConfig } from "../routes/squadia/types.js";

const metaConfig = {
  meta: { accessToken: "token-1", adAccountId: "act_123", tokenExpiresAt: 0 },
} as unknown as IntegrationsConfig;

function operation(overrides: Record<string, unknown> = {}) {
  return {
    id: "op_1",
    companyId: null,
    idempotencyKey: "key-1",
    action: "meta.campaign.create",
    provider: "meta",
    resourceType: "meta_campaign",
    resourceId: null,
    state: "unknown",
    requestHash: "hash",
    requestSummary: { name: "Campanha X" },
    response: null,
    error: "timeout",
    attempts: 1,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    confirmedAt: null,
    reconciledAt: null,
    ...overrides,
  } as any;
}

function depsWithMetaFetch(metaFetch: OperationReconcilerDeps["metaFetchJson"]): Partial<OperationReconcilerDeps> {
  return {
    loadIntegrations: () => metaConfig,
    requireMeta: () => ({ token: "token-1", accountId: "act_123" }),
    metaFetchJson: metaFetch,
  };
}

describe("provider operation reconcilers", () => {
  it("confirms a Meta campaign creation by exact unique name and returns its id", async () => {
    const calls: string[] = [];
    const metaFetch = vi.fn(async (url: string) => {
      calls.push(url);
      return { data: [{ id: "cmp-9", name: "Campanha X", status: "PAUSED", daily_budget: "5000" }] };
    });
    const outcome = await reconcileOperationWithProvider(operation(), depsWithMetaFetch(metaFetch as never));
    expect(outcome).toMatchObject({
      state: "confirmed",
      resourceId: "cmp-9",
      response: { reconciledFrom: "meta", campaignId: "cmp-9", status: "PAUSED", dailyBudget: 5000 },
    });
    expect(calls[0]).toContain("/act_123/campaigns");
    expect(calls[0]).toContain("limit=200");
  });

  it("marks Meta creation failed when the campaign is absent and leaves ambiguous matches unknown", async () => {
    const missing = await reconcileOperationWithProvider(
      operation(),
      depsWithMetaFetch(vi.fn(async () => ({ data: [] })) as never),
    );
    expect(missing).toMatchObject({ state: "failed" });
    expect(missing?.error).toMatch(/não encontrada/);

    const ambiguous = await reconcileOperationWithProvider(
      operation(),
      depsWithMetaFetch(vi.fn(async () => ({
        data: [
          { id: "cmp-1", name: "Campanha X" },
          { id: "cmp-2", name: "Campanha X" },
        ],
      })) as never),
    );
    expect(ambiguous).toBeNull();
  });

  it("reconciles Meta campaign status/budget updates against the provider state", async () => {
    const matching = vi.fn(async () => ({ id: "4401", status: "ACTIVE", daily_budget: "5000" }));
    const confirmed = await reconcileOperationWithProvider(
      operation({
        action: "meta.campaign.budget",
        resourceId: "4401",
        requestSummary: { expectedBudgetCents: 5000, expectedStatus: "ACTIVE" },
      }),
      depsWithMetaFetch(matching as never),
    );
    expect(confirmed).toMatchObject({ state: "confirmed", resourceId: "4401" });
    expect(matching).toHaveBeenCalledWith(
      expect.stringContaining("/4401?fields=id,name,status,daily_budget,lifetime_budget"),
      {},
      metaConfig,
    );

    const statusMismatch = await reconcileOperationWithProvider(
      operation({ action: "meta.campaign.activate", resourceId: "4401", requestSummary: { expectedStatus: "ACTIVE" } }),
      depsWithMetaFetch(vi.fn(async () => ({ status: "PAUSED" })) as never),
    );
    expect(statusMismatch).toMatchObject({ state: "failed" });
    expect(statusMismatch?.error).toMatch(/Estado na Meta/);

    const budgetMismatch = await reconcileOperationWithProvider(
      operation({ action: "meta.campaign.budget", resourceId: "4401", requestSummary: { expectedBudgetCents: 7000 } }),
      depsWithMetaFetch(vi.fn(async () => ({ status: "PAUSED", daily_budget: "5000" })) as never),
    );
    expect(budgetMismatch).toMatchObject({ state: "failed" });
  });

  it("returns null for unsupported providers or missing resource identification", async () => {
    const metaFetch = vi.fn();
    expect(await reconcileOperationWithProvider(
      operation({ provider: "whatsapp", resourceType: "whatsapp_message", action: "whatsapp.send" }),
      depsWithMetaFetch(metaFetch as never),
    )).toBeNull();
    expect(await reconcileOperationWithProvider(
      operation({ action: "meta.campaign.status", resourceId: null }),
      depsWithMetaFetch(metaFetch as never),
    )).toBeNull();
    expect(metaFetch).not.toHaveBeenCalled();
  });
});

describe("operation reconcile route with provider resolver", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reconcile-route-"));
    vi.stubEnv("SQUADIA_DATA_DIR", tmpDir);
    vi.stubEnv("SQUADIA_CONTEXT_DIR", path.join(tmpDir, "context"));
    vi.stubEnv("SQUADIA_DISABLE_SCHEDULER", "1");
    vi.stubEnv("SQUADIA_DISABLE_PLUGIN_SYNC", "1");
    delete process.env.SQUADIA_SESSION_TOKEN;
    fs.writeFileSync(path.join(tmpDir, "squadia-integrations.json"), JSON.stringify({ meta: { accessToken: "token-1", adAccountId: "act_123" } }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("queries Meta before resolving an unknown operation and persists the provider answer", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toContain("graph.facebook.com");
      expect(String(url)).toContain("/4401");
      return new Response(JSON.stringify({ id: "4401", status: "PAUSED", daily_budget: "5000" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(runIdempotentOperation({
      idempotencyKey: "meta-reconcile-1",
      action: "meta.campaign.pause",
      provider: "meta",
      resourceType: "meta_campaign",
      resourceId: "4401",
      requestSummary: { expectedStatus: "PAUSED" },
      execute: async () => { throw new Error("fetch failed: timeout"); },
    })).rejects.toThrow(/timeout/);
    const unknown = listAgencyOperations({ state: "unknown" })[0]!;

    const app = express();
    app.use(express.json());
    app.use("/api/squadia", squadiaRoutes());
    const res = await requestLib(app)
      .post(`/api/squadia/agency/operations/${unknown.id}/reconcile`)
      .send({})
      .expect(200);
    expect(res.body.operation.state).toBe("reconciled");
    expect(res.body.operation.resourceId).toBe("4401");
    expect(res.body.operation.response).toMatchObject({ reconciledFrom: "meta", status: "PAUSED", dailyBudget: 5000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps unsupported providers in 409 requiring explicit reconciliation", async () => {
    await runIdempotentOperation({
      idempotencyKey: "whatsapp-reconcile-1",
      action: "whatsapp.send",
      provider: "whatsapp",
      resourceType: "whatsapp_message",
      requestSummary: { to: "5511999999999" },
      execute: async () => { throw new Error("fetch failed: timeout"); },
    }).catch(() => undefined);
    const unknown = listAgencyOperations({ state: "unknown" })[0]!;
    const app = express();
    app.use(express.json());
    app.use("/api/squadia", squadiaRoutes());
    const res = await requestLib(app)
      .post(`/api/squadia/agency/operations/${unknown.id}/reconcile`)
      .send({})
      .expect(409);
    expect(res.body.error).toMatch(/Reconciliação automática indisponível/);
  });
});
