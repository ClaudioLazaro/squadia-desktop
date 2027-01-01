import { describe, expect, it, vi } from "vitest";
import { squadiaRuntimeQuotaMiddleware } from "../routes/squadia/runtime-quota.js";

function mockResponse() {
  const headers: Record<string, string> = {};
  const res: any = {
    statusCode: 200,
    body: undefined,
    setHeader: vi.fn((name: string, value: string) => { headers[name] = value; }),
    status: vi.fn((code: number) => { res.statusCode = code; return res; }),
    json: vi.fn((payload: unknown) => { res.body = payload; return res; }),
  };
  return { res, headers };
}

function makeReq(companyId?: string): any {
  return {
    get: (name: string) => name.toLowerCase() === "x-squadia-company-id" && companyId ? companyId : undefined,
    query: companyId ? { companyId } : {},
    body: {},
  };
}

describe("SquadIA runtime quota middleware", () => {
  it("is a no-op on desktop profile", () => {
    const middleware = squadiaRuntimeQuotaMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "desktop" } });
    const { res } = mockResponse();
    const next = vi.fn();
    for (let index = 0; index < 5; index += 1) middleware(makeReq("c1"), res, next);
    expect(next).toHaveBeenCalledTimes(5);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("enforces per-company quotas on cloud/self-hosted and returns 429 with Retry-After", () => {
    let now = 0;
    const middleware = squadiaRuntimeQuotaMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "cloud", SQUADIA_RATE_LIMIT_PER_MINUTE: "2" }, now: () => now });
    const next = vi.fn();
    for (let index = 0; index < 2; index += 1) {
      const { res, headers } = mockResponse();
      middleware(makeReq("c1"), res, next);
      expect(res.status).not.toHaveBeenCalled();
      expect(headers["X-RateLimit-Limit"]).toBe("2");
    }
    const denied = mockResponse();
    middleware(makeReq("c1"), denied.res, next);
    expect(denied.res.statusCode).toBe(429);
    expect(denied.res.body.code).toBe("rate_limit_exceeded");
    expect(Number(denied.headers["Retry-After"])).toBeGreaterThanOrEqual(1);

    const otherCompany = mockResponse();
    middleware(makeReq("c2"), otherCompany.res, next);
    expect(otherCompany.res.status).not.toHaveBeenCalled();

    now = 60_000;
    const refilled = mockResponse();
    middleware(makeReq("c1"), refilled.res, next);
    expect(refilled.res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(4);
  });

  it("records allowed/rejected counters in shared local telemetry", () => {
    const increment = vi.fn();
    const middleware = squadiaRuntimeQuotaMiddleware({
      env: { SQUADIA_RUNTIME_PROFILE: "cloud", SQUADIA_RATE_LIMIT_PER_MINUTE: "1" },
      now: () => 0,
      telemetry: { increment },
    });
    middleware(makeReq("c1"), mockResponse().res, vi.fn());
    middleware(makeReq("c1"), mockResponse().res, vi.fn());
    expect(increment).toHaveBeenCalledWith("squadia.quota.allowed");
    expect(increment).toHaveBeenCalledWith("squadia.quota.rejected");
  });

  it("uses self-hosted default and global bucket when companyId is omitted", () => {
    const middleware = squadiaRuntimeQuotaMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "self-hosted" }, now: () => 0 });
    const { res, headers } = mockResponse();
    middleware(makeReq(), res, vi.fn());
    expect(headers["X-RateLimit-Limit"]).toBe("240");
  });
});
