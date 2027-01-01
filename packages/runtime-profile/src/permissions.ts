/**
 * Role/permission policy for multi-tenant profiles. Pure and framework-free;
 * routes/adapters can enforce `assertPermission` alongside company binding.
 */
export type CompanyRole = "owner" | "admin" | "operator" | "viewer";

export const COMPANY_PERMISSIONS = [
  "company.read",
  "company.write",
  "components.install",
  "approvals.decide",
  "operations.execute",
  "settings.manage",
  "billing.manage",
  "members.manage",
] as const;

export type CompanyPermission = (typeof COMPANY_PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<CompanyRole, readonly CompanyPermission[]>> = Object.freeze({
  owner: [...COMPANY_PERMISSIONS],
  admin: ["company.read", "company.write", "components.install", "approvals.decide", "operations.execute", "settings.manage", "members.manage"],
  operator: ["company.read", "company.write", "components.install", "approvals.decide", "operations.execute"],
  viewer: ["company.read"],
});

export const COMPANY_ROLES: readonly CompanyRole[] = Object.freeze(["owner", "admin", "operator", "viewer"]);

export function isCompanyRole(value: unknown): value is CompanyRole {
  return typeof value === "string" && (COMPANY_ROLES as readonly string[]).includes(value);
}

export function permissionsForRole(role: CompanyRole): readonly CompanyPermission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: CompanyRole, permission: CompanyPermission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function assertPermission(role: CompanyRole, permission: CompanyPermission): void {
  if (!isCompanyRole(role)) throw new Error("rbac_role_invalid");
  if (!(COMPANY_PERMISSIONS as readonly string[]).includes(permission)) throw new Error("rbac_permission_invalid");
  if (!hasPermission(role, permission)) throw new Error("rbac_permission_denied");
}
