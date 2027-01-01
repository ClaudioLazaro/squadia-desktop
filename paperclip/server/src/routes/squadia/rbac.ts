/**
 * Role/permission enforcement for private SquadIA endpoints. Role vocabulary
 * and the permission matrix come from the shared @squadia/runtime-profile
 * package; this middleware maps the server actor (desktop local implicit,
 * company membership, agent key) onto a company role and checks the
 * permission required by the request. Desktop local usage keeps full access.
 */
import type { NextFunction, Request, Response } from "express";
import {
  assertPermission,
  isCompanyRole,
  type CompanyPermission,
  type CompanyRole,
} from "@squadia/runtime-profile";
import type { TenantContext } from "@squadia/contracts";
import { normalizeHumanRole } from "../../services/company-member-roles.js";
import { resolveSquadiaRuntimeProfile } from "../../services/squadia/runtime-profile.js";
import { currentSquadiaCompanyId } from "./storage.js";

export type SquadiaActorAuthoritySource =
  | "desktop_implicit"
  | "local_implicit"
  | "instance_admin"
  | "membership"
  | "session"
  | "agent";

export interface SquadiaActorAuthority {
  role: CompanyRole;
  source: SquadiaActorAuthoritySource;
}

const PUBLIC_PATHS = new Set([
  "/webhooks/lead",
  "/oauth/google/callback",
  "/oauth/meta/callback",
]);

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

/** Self-authenticated preview/asset routes carry capability tokens, not a board session. */
function isSelfAuthenticatedPreviewPath(path: string): boolean {
  if (/\/(?:hyperframes|three|landing)\/projects\/[^/]+\/view\//.test(path)) return true;
  if (path.startsWith("/creative/three/runtime/")) return true;
  return false;
}

export function requiredSquadiaPermission(
  req: Pick<Request, "method" | "path">,
): CompanyPermission | null {
  const path = req.path || "/";
  if (PUBLIC_PATHS.has(path) || isSelfAuthenticatedPreviewPath(path)) return null;
  const method = String(req.method ?? "GET").toUpperCase();
  if (path === "/creative/components/install" && !isSafeMethod(method)) return "components.install";
  if (/^\/agency\/approvals\/[^/]+\/(?:decide|invalidate)$/.test(path)) return "approvals.decide";
  if (/^\/agency\/deliverables\/[^/]+\/(?:approve|request-changes)$/.test(path)) return "approvals.decide";
  if (/^\/agency\/operations\/[^/]+\/reconcile$/.test(path)) return "operations.execute";
  if (path.startsWith("/meta/") && !isSafeMethod(method)) return "operations.execute";
  if (isSafeMethod(method)) return "company.read";
  return "company.write";
}

export function resolveSquadiaActorAuthority(
  req: Pick<Request, "actor">,
  companyId: string | null,
  env: Record<string, string | undefined> = process.env,
  sessionTenant?: TenantContext | null,
): SquadiaActorAuthority | null {
  const profile = resolveSquadiaRuntimeProfile(env);
  const actor = req.actor;
  if (!actor || actor.type === "none") {
    if (profile === "desktop") return { role: "owner", source: "desktop_implicit" };
    if (sessionTenant && sessionTenant.companyId === companyId) {
      return {
        role: isCompanyRole(sessionTenant.role) ? sessionTenant.role : "operator",
        source: "session",
      };
    }
    return null;
  }
  if (actor.type === "board") {
    if (actor.source === "local_implicit") {
      return profile === "desktop" ? { role: "owner", source: "local_implicit" } : null;
    }
    const allowedCompanies = Array.isArray(actor.companyIds) ? actor.companyIds : [];
    if (actor.isInstanceAdmin && companyId && allowedCompanies.includes(companyId)) {
      return { role: "owner", source: "instance_admin" };
    }
    if (!companyId) return null;
    if (Array.isArray(actor.memberships)) {
      const membership = actor.memberships.find(
        (item) => item.companyId === companyId && item.status === "active",
      );
      if (!membership) return null;
      return { role: normalizeHumanRole(membership.membershipRole, "viewer"), source: "membership" };
    }
    // Board API keys and legacy actor shapes carry company scope without
    // membership rows; grant the non-administrative operator role.
    if (allowedCompanies.includes(companyId)) {
      return { role: "operator", source: "membership" };
    }
    return null;
  }
  if (actor.type === "agent") {
    if (companyId && actor.companyId && actor.companyId !== companyId) return null;
    return { role: "operator", source: "agent" };
  }
  return null;
}

export function squadiaRbacMiddleware(
  options: { env?: Record<string, string | undefined> } = {},
) {
  const env = options.env ?? process.env;
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const permission = requiredSquadiaPermission(req);
      if (!permission) {
        next();
        return;
      }
      const companyId = currentSquadiaCompanyId();
      const sessionTenant = (req as Request & { squadiaSessionTenant?: TenantContext }).squadiaSessionTenant ?? null;
      const authority = resolveSquadiaActorAuthority(req, companyId, env, sessionTenant);
      if (!authority) {
        res.status(403).json({
          error: "Papel não reconhecido para esta operação.",
          code: "rbac_role_missing",
          permission,
        });
        return;
      }
      try {
        assertPermission(authority.role, permission);
      } catch (error) {
        const code = error instanceof Error ? error.message : "rbac_permission_denied";
        res.status(403).json({
          error: "Permissão insuficiente para esta operação.",
          code,
          permission,
          role: authority.role,
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
