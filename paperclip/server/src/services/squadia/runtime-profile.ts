/**
 * Server startup guard for SQUADIA_RUNTIME_PROFILE. The profile vocabulary and
 * security boundaries come from the shared @squadia/runtime-profile package;
 * this boundary only adds the deployment checks the server owns (deployment
 * mode and embedded PostgreSQL).
 */
import {
  describeRuntimeProfile,
  resolveRuntimeProfile,
  validateRuntimeProfile,
  type RuntimeProfileName,
} from "@squadia/runtime-profile";

export type SquadiaRuntimeProfile = RuntimeProfileName;

export function resolveSquadiaRuntimeProfile(env: Record<string, string | undefined> = process.env): SquadiaRuntimeProfile {
  return resolveRuntimeProfile(env);
}

export interface RuntimeProfileServerConfig {
  deploymentMode: string;
  host?: string;
  databaseMode?: string;
  deploymentExposure?: string;
}

export function assertSquadiaRuntimeProfile(
  config: RuntimeProfileServerConfig,
  env: Record<string, string | undefined> = process.env,
): SquadiaRuntimeProfile {
  const profile = resolveSquadiaRuntimeProfile(env);
  const base = describeRuntimeProfile(profile);
  const effective = {
    ...base,
    authMode: config.deploymentMode === "local_trusted" ? ("local_trusted" as const) : base.authMode,
  };
  const issues = validateRuntimeProfile(effective);
  if (issues.some((issue) => issue.code === "local_trusted_forbidden_in_cloud")) {
    throw new Error("local_trusted mode is forbidden when SQUADIA_RUNTIME_PROFILE=cloud; use authenticated mode.");
  }
  if (issues.some((issue) => issue.code === "local_trusted_forbidden_in_self_hosted")) {
    throw new Error("local_trusted mode is not allowed when SQUADIA_RUNTIME_PROFILE=self-hosted; use authenticated mode.");
  }
  if (profile === "cloud" && config.databaseMode === "embedded-postgres") {
    throw new Error("SQUADIA_RUNTIME_PROFILE=cloud requires an external PostgreSQL database, not embedded-postgres.");
  }
  return profile;
}
