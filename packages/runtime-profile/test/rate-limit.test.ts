import assert from "node:assert/strict";
import { test } from "node:test";
import { CompanyRateLimiter } from "../src/rate-limit.ts";

test("token bucket limits per company independently and refills over time", () => {
  let now = 0;
  const limiter = new CompanyRateLimiter({ limitPerMinute: 60, burst: 2, now: () => now });
  assert.equal(limiter.check("c1", 1, 0).allowed, true); // 1 left
  const second = limiter.check("c1", 1, 0);
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 0);
  const denied = limiter.check("c1", 1, 0);
  assert.equal(denied.allowed, false);
  assert.equal(denied.limit, 2);
  assert.ok(denied.retryAfterMs > 0 && denied.retryAfterMs <= 1000);
  assert.equal(limiter.check("c2", 1, 0).allowed, true);
  now = 1000; // 60/min => 1 token/sec
  assert.equal(limiter.check("c1", 1, now).allowed, true);
  assert.equal(limiter.check("c1", 1, now).allowed, false);
  now = 10_000;
  assert.equal(limiter.check("c1", 2, now).allowed, true);
  assert.throws(() => limiter.check("", 1, now), /tenant_company_required/);
  assert.throws(() => limiter.check("c1", 0, now), /rate_limit_cost_invalid/);
  assert.throws(() => new CompanyRateLimiter({ limitPerMinute: 0 }), /limit_per_minute_required/);
});

test("tracked company buckets are bounded", () => {
  const limiter = new CompanyRateLimiter({ limitPerMinute: 60, burst: 1, maxTrackedCompanies: 2, now: () => 1000 });
  limiter.check("c1", 1, 1000);
  limiter.check("c2", 1, 1000);
  limiter.check("c3", 1, 1000);
  assert.equal(limiter.trackedCompanies(), 2);
  limiter.reset("c3");
  assert.equal(limiter.trackedCompanies(), 1);
});
