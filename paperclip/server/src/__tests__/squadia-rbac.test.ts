import { describe, expect, it, vi } from "vitest";
import { runWithSquadiaCompany } from "../routes/squadia/storage.js";
import {
  requiredSquadiaPermission,
  resolveSquadiaActorAuthority,
  squadiaRbacMiddleware,
} from "../routes/squadia/rbac.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function mockResponse() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    setHeader: vi.fn(),
    status: vi.fn((code: number) => { res.statusCode = code; return res; }),
    json: vi.fn((payload: unknown) => { res.body = payload; return res; }),
  };
  return res;
}

function boardActor(overrides: Record<string, unknown> = {}) {
  return {
    type: "board",
    source: "session",
    userId: "user-1",
    companyIds: [COMPANY_A],
    memberships: [{ companyId: COMPANY_A, status: "active", membershipRole: "operator" }],
    ...overrides,
  };
}

describe("SquadIA RBAC middleware", () => {
  it("maps routes to shared permissions, including admin and external effects", () => {
    expect(requiredSquadiaPermission({ method: "GET", path: "/state" } as any)).toBe("company.read");
    expect(requiredSquadiaPermission({ method: "POST", path: "/agency/projects" } as any)).toBe("company.write");
    expect(requiredSquadiaPermission({ method: "POST", path: "/agency/approvals/apr_1/decide" } as any)).toBe("approvals.decide");
    expect(requiredSquadiaPermission({ method: "POST", path: "/agency/deliverables/d_1/approve" } as any)).toBe("approvals.decide");
    expect(requiredSquadiaPermission({ method: "POST", path: "/agency/operations/op_1/reconcile" } as any)).toBe("operations.execute");
    expect(requiredSquadiaPermission({ method: "POST", path: "/creative/components/install" } as any)).toBe("components.install");
    expect(requiredSquadiaPermission({ method: "POST", path: "/meta/campaigns/1/budget" } as any)).toBe("operations.execute");
    expect(requiredSquadiaPermission({ method: "POST", path: "/webhooks/lead" } as any)).toBeNull();
    expect(requiredSquadiaPermission({ method: "GET", path: "/creative/hyperframes/projects/p1/view/c1/index.html" } as any)).toBeNull();
    expect(requiredSquadiaPermission({ method: "GET", path: "/creative/three/runtime/runtime.js" } as any)).toBeNull();
  });

  it("resolves desktop implicitly to owner and memberships to shared roles", () => {
    expect(resolveSquadiaActorAuthority({} as any, null, {})).toEqual({ role: "owner", source: "desktop_implicit" });
    expect(resolveSquadiaActorAuthority({ actor: { type: "none" } } as any, COMPANY_A, {})).toEqual({ role: "owner", source: "desktop_implicit" });
    expect(resolveSquadiaActorAuthority(
      { actor: { type: "board", source: "local_implicit", isInstanceAdmin: true } } as any,
      COMPANY_A,
      { SQUADIA_RUNTIME_PROFILE: "cloud" },
    )).toBeNull();
    expect(resolveSquadiaActorAuthority({ actor: boardActor() } as any, COMPANY_A, { SQUADIA_RUNTIME_PROFILE: "cloud" }))
      .toEqual({ role: "operator", source: "membership" });
    expect(resolveSquadiaActorAuthority(
      { actor: boardActor({ memberships: [{ companyId: COMPANY_A, status: "active", membershipRole: "viewer" }] }) } as any,
      COMPANY_A,
      { SQUADIA_RUNTIME_PROFILE: "self-hosted" },
    )).toEqual({ role: "viewer", source: "membership" });
    expect(resolveSquadiaActorAuthority({ actor: boardActor() } as any, COMPANY_B, { SQUADIA_RUNTIME_PROFILE: "cloud" })).toBeNull();
    expect(resolveSquadiaActorAuthority(
      { actor: { type: "agent", companyId: COMPANY_B } } as any,
      COMPANY_A,
      { SQUADIA_RUNTIME_PROFILE: "cloud" },
    )).toBeNull();
  });

  it("preserves desktop access while enforcing viewer/operator boundaries on cloud", () => {
    const cloudDenied = squadiaRbacMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "cloud" } });
    const desktop = squadiaRbacMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "desktop" } });

    const desktopWrite = mockResponse();
    const desktopNext = vi.fn();
    desktop({ method: "POST", path: "/agency/projects" } as any, desktopWrite, desktopNext);
    expect(desktopNext).toHaveBeenCalledTimes(1);
    expect(desktopWrite.status).not.toHaveBeenCalled();

    const viewer = boardActor({ memberships: [{ companyId: COMPANY_A, status: "active", membershipRole: "viewer" }] });
    const readRes = mockResponse();
    const readNext = vi.fn();
    runWithSquadiaCompany(COMPANY_A, () => {
      cloudDenied({ method: "GET", path: "/state", actor: viewer } as any, readRes, readNext);
    });
    expect(readNext).toHaveBeenCalledTimes(1);

    const writeRes = mockResponse();
    const writeNext = vi.fn();
    runWithSquadiaCompany(COMPANY_A, () => {
      cloudDenied({ method: "POST", path: "/agency/projects", actor: viewer } as any, writeRes, writeNext);
    });
    expect(writeNext).not.toHaveBeenCalled();
    expect(writeRes.statusCode).toBe(403);
    expect(writeRes.body).toMatchObject({ code: "rbac_permission_denied", permission: "company.write", role: "viewer" });

    for (const [method, path, permission] of [
      ["POST", "/agency/approvals/apr_1/decide", "approvals.decide"],
      ["POST", "/creative/components/install", "components.install"],
      ["POST", "/agency/operations/op_1/reconcile", "operations.execute"],
    ]) {
      const res = mockResponse();
      const next = vi.fn();
      runWithSquadiaCompany(COMPANY_A, () => {
        cloudDenied({ method, path, actor: boardActor() } as any, res, next);
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(requiredSquadiaPermission({ method, path } as any)).toBe(permission);
    }

    const viewerDecide = mockResponse();
    const viewerDecideNext = vi.fn();
    runWithSquadiaCompany(COMPANY_A, () => {
      cloudDenied({ method: "POST", path: "/agency/approvals/apr_1/decide", actor: viewer } as any, viewerDecide, viewerDecideNext);
    });
    expect(viewerDecideNext).not.toHaveBeenCalled();
    expect(viewerDecide.body.permission).toBe("approvals.decide");

    const none = mockResponse();
    const noneNext = vi.fn();
    runWithSquadiaCompany(COMPANY_A, () => {
      cloudDenied({ method: "GET", path: "/state" } as any, none, noneNext);
    });
    expect(noneNext).not.toHaveBeenCalled();
    expect(none.body.code).toBe("rbac_role_missing");
  });

  it("skips public and self-authenticated paths without an actor", () => {
    const cloud = squadiaRbacMiddleware({ env: { SQUADIA_RUNTIME_PROFILE: "cloud" } });
    for (const [method, path] of [["POST", "/webhooks/lead"], ["GET", "/creative/landing/projects/p1/view/c1/index.html"]]) {
      const res = mockResponse();
      const next = vi.fn();
      cloud({ method, path } as any, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    }
  });
});
