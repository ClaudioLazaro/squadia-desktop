/**
 * Provider-specific resolvers for external operations parked in `unknown`.
 * Each resolver queries the real provider before the operator route may mark
 * an operation confirmed/failed. Resolvers return null when the provider
 * cannot decide safely (unsupported provider/action, ambiguous matches) so the
 * operation stays `unknown` until an explicit manual reconciliation.
 */
import type { AgencyOperation } from "./operations.js";
import { normalizeAdAccountId, requireMeta } from "./providers.js";
import { loadIntegrations } from "./storage.js";
import { META_GRAPH_BASE, type IntegrationsConfig } from "./types.js";

export interface OperationReconcileOutcome {
  state: "confirmed" | "failed";
  response?: unknown;
  error?: string;
  resourceId?: string | null;
}

export interface OperationReconcilerDeps {
  loadIntegrations: () => IntegrationsConfig;
  requireMeta: (cfg: IntegrationsConfig) => { token: string; accountId: string };
  metaFetchJson: <T = Record<string, unknown>>(
    url: string,
    init?: RequestInit,
    cfg?: IntegrationsConfig,
  ) => Promise<T>;
}

export interface OperationProviderResolver {
  readonly provider: string;
  readonly resourceTypes?: readonly string[];
  reconcile(
    operation: AgencyOperation,
    deps: OperationReconcilerDeps,
  ): Promise<OperationReconcileOutcome | null>;
}

function asNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

async function reconcileMetaCampaign(
  operation: AgencyOperation,
  deps: OperationReconcilerDeps,
): Promise<OperationReconcileOutcome | null> {
  const cfg = deps.loadIntegrations();
  const summary = operation.requestSummary ?? {};
  const expectedStatus = typeof summary.expectedStatus === "string" ? summary.expectedStatus : null;
  const expectedBudgetCents = typeof summary.expectedBudgetCents === "number" ? summary.expectedBudgetCents : null;

  if (operation.action === "meta.campaign.create" || !operation.resourceId) {
    if (operation.action !== "meta.campaign.create") return null;
    const { accountId } = deps.requireMeta(cfg);
    const name = typeof summary.name === "string" ? summary.name.trim() : "";
    if (!name) return null;
    const listing = await deps.metaFetchJson<{ data?: Array<Record<string, unknown>> }>(
      `${META_GRAPH_BASE}/${encodeURIComponent(normalizeAdAccountId(accountId))}/campaigns` +
        "?fields=id,name,status,daily_budget,lifetime_budget&limit=200",
      {},
      cfg,
    );
    const matches = (listing.data ?? []).filter((campaign) => String(campaign.name ?? "") === name);
    if (matches.length === 0) {
      return {
        state: "failed",
        error: "Campanha não encontrada na Meta durante a reconciliação; o efeito externo não foi confirmado.",
      };
    }
    if (matches.length > 1) {
      // More than one campaign carries the requested name: never guess an id.
      return null;
    }
    const campaign = matches[0]!;
    const campaignId = String(campaign.id ?? "");
    return {
      state: "confirmed",
      resourceId: campaignId || operation.resourceId,
      response: {
        reconciledFrom: "meta",
        campaignId,
        name: campaign.name ?? name,
        status: campaign.status ?? null,
        dailyBudget: asNumber(campaign.daily_budget ?? campaign.lifetime_budget),
      },
    };
  }

  requireMeta(cfg);
  const campaign = await deps.metaFetchJson<Record<string, unknown>>(
    `${META_GRAPH_BASE}/${encodeURIComponent(operation.resourceId)}?fields=id,name,status,daily_budget,lifetime_budget`,
    {},
    cfg,
  );
  const observedBudget = asNumber(campaign.daily_budget ?? campaign.lifetime_budget);
  const statusMatches = !expectedStatus || String(campaign.status) === expectedStatus;
  const budgetMatches = expectedBudgetCents === null || observedBudget === expectedBudgetCents;
  if (statusMatches && budgetMatches) {
    return {
      state: "confirmed",
      resourceId: operation.resourceId,
      response: { reconciledFrom: "meta", status: campaign.status, dailyBudget: observedBudget },
    };
  }
  return {
    state: "failed",
    error: "Estado na Meta diferente do solicitado durante a reconciliação.",
  };
}

export const OPERATION_PROVIDER_RESOLVERS: readonly OperationProviderResolver[] = Object.freeze([
  {
    provider: "meta",
    resourceTypes: ["meta_campaign"],
    reconcile: reconcileMetaCampaign,
  },
]);

export function defaultOperationReconcilerDeps(): OperationReconcilerDeps {
  return {
    loadIntegrations,
    requireMeta,
    metaFetchJson: (url, init, cfg) => import("./providers.js").then((mod) => mod.metaFetchJson(url, init, cfg)),
  };
}

/**
 * Finds the provider resolver for an operation and asks it to query the real
 * provider. Returns null when no resolver covers the operation or when the
 * provider answer is ambiguous.
 */
export async function reconcileOperationWithProvider(
  operation: AgencyOperation,
  overrides: Partial<OperationReconcilerDeps> = {},
  resolvers: readonly OperationProviderResolver[] = OPERATION_PROVIDER_RESOLVERS,
): Promise<OperationReconcileOutcome | null> {
  const resolver = resolvers.find(
    (entry) =>
      entry.provider === operation.provider
      && (!entry.resourceTypes || entry.resourceTypes.includes(operation.resourceType)),
  );
  if (!resolver) return null;
  const deps: OperationReconcilerDeps = {
    ...defaultOperationReconcilerDeps(),
    ...overrides,
  };
  return resolver.reconcile(operation, deps);
}
