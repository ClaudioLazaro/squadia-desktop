/**
 * Server startup guard for SQUADIA_RUNTIME_PROFILE. Mirrors the shared
 * @squadia/runtime-profile invariants at the deployment boundary; cloud and
 * self-hosted profiles must never expose local_trusted authentication, and the
 * cloud profile requires an external PostgreSQL connection.
 */
export type SquadiaRuntimeProfile = "desktop" | "self-hosted" | "cloud";

export function resolveSquadiaRuntimeProfile(env: Record<string, string | undefined> = process.env): SquadiaRuntimeProfile {
  const raw = (env.SQUADIA_RUNTIME_PROFILE ?? "desktop").trim().toLowerCase();
  if (raw !== "desktop" && raw !== "self-hosted" && raw !== "cloud") {
    throw new Error(`Invalid SQUADIA_RUNTIME_PROFILE "${raw}". Expected desktop, self-hosted or cloud.`);
  }
  return raw;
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
  if (profile === "cloud") {
    if (config.deploymentMode === "local_trusted") {
      throw new Error("local_trusted mode is forbidden when SQUADIA_RUNTIME_PROFILE=cloud; use authenticated mode.");
    }
    if (config.databaseMode === "embedded-postgres") {
      throw new Error("SQUADIA_RUNTIME_PROFILE=cloud requires an external PostgreSQL database, not embedded-postgres.");
    }
  }
  if (profile === "self-hosted" && config.deploymentMode === "local_trusted") {
    throw new Error("local_trusted mode is not allowed when SQUADIA_RUNTIME_PROFILE=self-hosted; use authenticated mode.");
  }
  return profile;
}
