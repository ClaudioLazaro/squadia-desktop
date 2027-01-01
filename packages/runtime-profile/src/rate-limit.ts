/**
 * Per-company token-bucket rate limiter used by cloud/self-hosted quota
 * policies. Pure in-process, deterministic clock injection for tests, bounded
 * bucket map with idle eviction to avoid unbounded memory across tenants.
 */
export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  limit: number;
  retryAfterMs: number;
}

export interface CompanyRateLimiterOptions {
  limitPerMinute: number;
  burst?: number;
  now?: () => number;
  maxTrackedCompanies?: number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
  lastSeenAt: number;
}

export class CompanyRateLimiter {
  readonly limitPerMinute: number;
  readonly capacity: number;
  #now: () => number;
  #maxTracked: number;
  #buckets = new Map<string, Bucket>();

  constructor(options: CompanyRateLimiterOptions) {
    if (!Number.isFinite(options.limitPerMinute) || options.limitPerMinute <= 0) throw new Error("limit_per_minute_required");
    this.limitPerMinute = options.limitPerMinute;
    this.capacity = Math.max(1, Math.floor(options.burst ?? options.limitPerMinute));
    this.#now = options.now ?? (() => Date.now());
    this.#maxTracked = Math.max(1, Math.floor(options.maxTrackedCompanies ?? 10_000));
  }

  #refill(bucket: Bucket, now: number): void {
    const elapsed = Math.max(0, now - bucket.updatedAt);
    const tokensPerMs = this.limitPerMinute / 60_000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * tokensPerMs);
    bucket.updatedAt = now;
    bucket.lastSeenAt = now;
  }

  check(companyId: string, cost = 1, now = this.#now()): RateLimitDecision {
    if (!companyId || !companyId.trim()) throw new Error("tenant_company_required");
    if (!Number.isFinite(cost) || cost <= 0) throw new Error("rate_limit_cost_invalid");
    let bucket = this.#buckets.get(companyId);
    if (!bucket) {
      if (this.#buckets.size >= this.#maxTracked) this.#evictIdle(now);
      bucket = { tokens: this.capacity, updatedAt: now, lastSeenAt: now };
      this.#buckets.set(companyId, bucket);
    }
    this.#refill(bucket, now);
    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return { allowed: true, remaining: Math.floor(bucket.tokens), limit: this.capacity, retryAfterMs: 0 };
    }
    const tokensPerMs = this.limitPerMinute / 60_000;
    const missing = cost - bucket.tokens;
    return {
      allowed: false,
      remaining: Math.floor(bucket.tokens),
      limit: this.capacity,
      retryAfterMs: Math.max(1, Math.ceil(missing / tokensPerMs)),
    };
  }

  reset(companyId: string): void {
    this.#buckets.delete(companyId);
  }

  trackedCompanies(): number {
    return this.#buckets.size;
  }

  #evictIdle(now: number): void {
    // Prefer buckets idle for at least 10 minutes, otherwise drop the oldest.
    const idleCutoff = now - 10 * 60_000;
    let oldestKey: string | null = null;
    let oldestSeen = Number.POSITIVE_INFINITY;
    for (const [key, bucket] of this.#buckets) {
      if (bucket.lastSeenAt <= idleCutoff) {
        this.#buckets.delete(key);
        return;
      }
      if (bucket.lastSeenAt < oldestSeen) {
        oldestSeen = bucket.lastSeenAt;
        oldestKey = key;
      }
    }
    if (oldestKey) this.#buckets.delete(oldestKey);
  }
}
