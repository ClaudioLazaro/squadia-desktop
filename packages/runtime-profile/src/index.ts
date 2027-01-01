/**
 * Runtime profile selection and cloud safety boundaries.
 * Profiles only choose adapters/policies; domain logic is shared.
 */
export type RuntimeProfileName = "desktop" | "self-hosted" | "cloud";
export type ProfileAuthMode = "local_trusted" | "session" | "oauth" | "sso";
export type ProfileDatabase = "sqlite" | "postgresql";
export type ProfileStorage = "filesystem" | "s3" | "local";
export type ProfileSecrets = "keyring" | "env" | "secret_manager";

export interface RuntimeProfileConfig {
  profile: RuntimeProfileName;
  authMode: ProfileAuthMode;
  database: ProfileDatabase;
  storage: ProfileStorage;
  secrets: ProfileSecrets;
  workers: "local" | "distributed";
  tenantIsolation: "single_company" | "multi_tenant";
  shared: {
    domain: true;
    agents: true;
    skills: true;
    workflows: true;
    creativeEngine: true;
    contracts: true;
    ui: true;
    designSystem: true;
  };
  limits: { maxConcurrentJobsPerCompany: number; rateLimitPerMinute: number | null; quotasEnabled: boolean };
}

const VALID_PROFILES: readonly RuntimeProfileName[] = ["desktop", "self-hosted", "cloud"];

export function resolveRuntimeProfile(env: Record<string, string | undefined> = process.env): RuntimeProfileName {
  const raw = (env.SQUADIA_RUNTIME_PROFILE ?? "desktop").trim().toLowerCase();
  if (!VALID_PROFILES.includes(raw as RuntimeProfileName)) {
    throw new Error(`Invalid SQUADIA_RUNTIME_PROFILE "${raw}". Expected desktop, self-hosted or cloud.`);
  }
  return raw as RuntimeProfileName;
}

export function describeRuntimeProfile(profile: RuntimeProfileName): RuntimeProfileConfig {
  const shared = { domain: true, agents: true, skills: true, workflows: true, creativeEngine: true, contracts: true, ui: true, designSystem: true } as const;
  if (profile === "desktop") {
    return {
      profile,
      authMode: "local_trusted",
      database: "sqlite",
      storage: "filesystem",
      secrets: "keyring",
      workers: "local",
      tenantIsolation: "multi_tenant",
      shared,
      limits: { maxConcurrentJobsPerCompany: 2, rateLimitPerMinute: null, quotasEnabled: false },
    };
  }
  if (profile === "self-hosted") {
    return {
      profile,
      authMode: "session",
      database: "postgresql",
      storage: "filesystem",
      secrets: "env",
      workers: "local",
      tenantIsolation: "multi_tenant",
      shared,
      limits: { maxConcurrentJobsPerCompany: 4, rateLimitPerMinute: null, quotasEnabled: true },
    };
  }
  return {
    profile,
    authMode: "session",
    database: "postgresql",
    storage: "s3",
    secrets: "secret_manager",
    workers: "distributed",
    tenantIsolation: "multi_tenant",
    shared,
    limits: { maxConcurrentJobsPerCompany: 8, rateLimitPerMinute: 600, quotasEnabled: true },
  };
}

export interface ProfileValidationIssue {
  code: string;
  message: string;
}

export function validateRuntimeProfile(config: RuntimeProfileConfig): ProfileValidationIssue[] {
  const issues: ProfileValidationIssue[] = [];
  if (config.authMode === "local_trusted" && config.profile === "cloud") {
    issues.push({ code: "local_trusted_forbidden_in_cloud", message: "local_trusted authentication is never allowed in the cloud profile." });
  }
  if (config.profile === "cloud") {
    if (config.workers !== "distributed") issues.push({ code: "cloud_requires_distributed_workers", message: "Cloud profile requires distributed workers." });
    if (config.storage === "filesystem") issues.push({ code: "cloud_requires_object_storage", message: "Cloud profile cannot depend on local filesystem storage." });
    if (config.secrets === "keyring") issues.push({ code: "cloud_requires_secret_manager", message: "Cloud profile cannot use the desktop keyring." });
    if (config.tenantIsolation !== "multi_tenant") issues.push({ code: "cloud_requires_multi_tenant", message: "Cloud profile requires multi-tenant isolation." });
    if (config.limits.rateLimitPerMinute === null || config.limits.rateLimitPerMinute <= 0) {
      issues.push({ code: "cloud_requires_rate_limit", message: "Cloud profile requires an explicit rate limit." });
    }
  }
  if (config.profile === "desktop" && config.workers === "distributed") {
    issues.push({ code: "desktop_local_workers_only", message: "Desktop profile does not introduce distributed infrastructure." });
  }
  if (config.profile === "self-hosted" && config.authMode === "local_trusted") {
    issues.push({ code: "local_trusted_forbidden_in_self_hosted", message: "local_trusted authentication is not allowed in the self-hosted profile." });
  }
  if (config.profile === "self-hosted" && config.secrets === "keyring") {
    issues.push({ code: "self_hosted_no_keyring", message: "Self-hosted profile should use env or a secret manager." });
  }
  return issues;
}

export interface TenantAccessContext {
  companyId: string | null;
  userId?: string | null;
  authMode: ProfileAuthMode;
  profile: RuntimeProfileName;
}

/**
 * Validates private company operations. Cloud/self-hosted requests must carry
 * an authenticated user and explicit company binding; desktop local_trusted
 * still requires a companyId for tenant-scoped rows.
 */
export function assertTenantAccess(context: TenantAccessContext, targetCompanyId: string | null | undefined): void {
  if (!targetCompanyId) throw new Error("tenant_company_required");
  if (context.companyId && context.companyId !== targetCompanyId) throw new Error("tenant_company_mismatch");
  if (!context.companyId) throw new Error("tenant_context_missing_company");
  if (context.profile === "cloud") {
    if (context.authMode === "local_trusted") throw new Error("local_trusted_forbidden_in_cloud");
    if (!context.userId) throw new Error("cloud_requires_authenticated_user");
  }
  if (context.profile === "self-hosted" && context.authMode === "local_trusted") {
    throw new Error("local_trusted_forbidden_in_self_hosted");
  }
}

export * from "./adapters.ts";

export * from "./rate-limit.ts";

export * from "./auth.ts";

export * from "./permissions.ts";

export * from "./aws-sigv4.ts";
export * from "./cloud-storage.ts";
export * from "./cloud-secrets.ts";
export * from "./session-auth.ts";
export * from "./profile-adapters.ts";
