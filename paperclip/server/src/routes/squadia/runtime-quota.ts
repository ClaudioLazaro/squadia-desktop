/**
 * Per-company request quota for self-hosted/cloud runtime profiles. Desktop
 * (default) is a no-op to preserve local-first behavior. Token-bucket
 * accounting reuses the shared @squadia/runtime-profile CompanyRateLimiter.
 */
import type { NextFunction, Request, Response } from "express";
import { CompanyRateLimiter } from "@squadia/runtime-profile";
import type { LocalTelemetry } from "@squadia/observability";
import { resolveSquadiaRuntimeProfile } from "../../services/squadia/runtime-profile.js";
import { squadiaTelemetry } from "../../services/squadia/telemetry.js";

function requestedCompanyId(req: Request): string {
  const candidates = [
    req.get("x-squadia-company-id"),
    typeof req.query.companyId === "string" ? req.query.companyId : null,
    req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>).companyId
      : null,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "default";
}

export function squadiaRuntimeQuotaMiddleware(
  options: {
    env?: Record<string, string | undefined>;
    now?: () => number;
    telemetry?: Pick<LocalTelemetry, "increment">;
  } = {},
) {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => Date.now());
  const profile = resolveSquadiaRuntimeProfile(env);
  if (profile === "desktop") {
    return (_req: Request, _res: Response, next: NextFunction): void => next();
  }
  const configured = Number(env.SQUADIA_RATE_LIMIT_PER_MINUTE);
  const limitPerMinute = Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : profile === "cloud" ? 600 : 240;
  const limiter = new CompanyRateLimiter({ limitPerMinute, now });
  const telemetry = options.telemetry ?? squadiaTelemetry;

  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const decision = limiter.check(requestedCompanyId(req));
      if (!decision.allowed) {
        telemetry.increment("squadia.quota.rejected");
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))));
        res.status(429).json({
          error: "Limite de requisições da empresa excedido. Tente novamente em instantes.",
          code: "rate_limit_exceeded",
          retryAfterMs: decision.retryAfterMs,
        });
        return;
      }
      telemetry.increment("squadia.quota.allowed");
      res.setHeader("X-RateLimit-Limit", String(decision.limit));
      res.setHeader("X-RateLimit-Remaining", String(decision.remaining));
      next();
    } catch (error) {
      next(error);
    }
  };
}
