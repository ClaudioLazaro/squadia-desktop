/**
 * Per-company request quota for self-hosted/cloud runtime profiles. Desktop
 * (default) is a no-op to preserve local-first behavior. Limits are configured
 * via SQUADIA_RATE_LIMIT_PER_MINUTE (fallback: cloud 600, self-hosted 240).
 */
import type { NextFunction, Request, Response } from "express";
import { resolveSquadiaRuntimeProfile } from "../../services/squadia/runtime-profile.js";

interface Bucket {
  tokens: number;
  updatedAt: number;
  lastSeenAt: number;
}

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

export function squadiaRuntimeQuotaMiddleware(options: { env?: Record<string, string | undefined>; now?: () => number } = {}) {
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
  const capacity = limitPerMinute;
  const buckets = new Map<string, Bucket>();
  const maxTracked = 10_000;

  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const timestamp = now();
      const companyId = requestedCompanyId(req);
      let bucket = buckets.get(companyId);
      if (!bucket) {
        if (buckets.size >= maxTracked) {
          const oldest = [...buckets.entries()].sort((left, right) => left[1].lastSeenAt - right[1].lastSeenAt)[0];
          if (oldest) buckets.delete(oldest[0]);
        }
        bucket = { tokens: capacity, updatedAt: timestamp, lastSeenAt: timestamp };
        buckets.set(companyId, bucket);
      }
      const elapsed = Math.max(0, timestamp - bucket.updatedAt);
      bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * (limitPerMinute / 60_000));
      bucket.updatedAt = timestamp;
      bucket.lastSeenAt = timestamp;
      if (bucket.tokens < 1) {
        const retryAfterMs = Math.max(1, Math.ceil((1 - bucket.tokens) / (limitPerMinute / 60_000)));
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        res.status(429).json({ error: "Limite de requisições da empresa excedido. Tente novamente em instantes.", code: "rate_limit_exceeded", retryAfterMs });
        return;
      }
      bucket.tokens -= 1;
      res.setHeader("X-RateLimit-Limit", String(capacity));
      res.setHeader("X-RateLimit-Remaining", String(Math.floor(bucket.tokens)));
      next();
    } catch (error) {
      next(error);
    }
  };
}
