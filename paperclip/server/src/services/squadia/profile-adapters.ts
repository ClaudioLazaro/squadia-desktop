/**
 * Server-side selection of shared runtime-profile adapters. Desktop and
 * self-hosted use local storage + environment secrets; cloud requires
 * S3-compatible storage and AWS Secrets Manager. Cloud/self-hosted session
 * authentication uses the shared signed-session provider when configured.
 */
import {
  LocalSessionAuthenticationProvider,
  SignedSessionAuthenticationProvider,
  createProfileAdapters,
  resolveRuntimeProfile,
  type FetchLike,
  type ProfileAdapters,
  type RuntimeProfileName,
} from "@squadia/runtime-profile";
import type { AuthenticationProvider } from "@squadia/contracts";

export interface ServerProfileAdapterEnv {
  [key: string]: string | undefined;
}

function envValue(env: ServerProfileAdapterEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function cloudConfig(env: ServerProfileAdapterEnv) {
  const region = envValue(env, "SQUADIA_S3_REGION") ?? envValue(env, "AWS_REGION");
  const accessKeyId = envValue(env, "AWS_ACCESS_KEY_ID");
  const secretAccessKey = envValue(env, "AWS_SECRET_ACCESS_KEY");
  const endpoint = envValue(env, "SQUADIA_S3_ENDPOINT");
  const bucket = envValue(env, "SQUADIA_S3_BUCKET");
  if (!endpoint || !bucket || !region || !accessKeyId || !secretAccessKey) return null;
  const sessionToken = envValue(env, "AWS_SESSION_TOKEN");
  return {
    s3: { endpoint, bucket, region, accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
    awsSecrets: {
      region,
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      ...(envValue(env, "SQUADIA_AWS_SECRETS_ENDPOINT") ? { endpoint: envValue(env, "SQUADIA_AWS_SECRETS_ENDPOINT")! } : {}),
      ...(envValue(env, "SQUADIA_AWS_SECRETS_PREFIX") ? { prefix: envValue(env, "SQUADIA_AWS_SECRETS_PREFIX")! } : {}),
    },
  };
}

export function createServerProfileAdapters(
  env: ServerProfileAdapterEnv = process.env,
  options: { storageRoot: string; fetch?: FetchLike },
): { profile: RuntimeProfileName; adapters: ProfileAdapters } {
  const profile = resolveRuntimeProfile(env);
  if (profile === "cloud") {
    const cloud = cloudConfig(env);
    if (!cloud) throw new Error("cloud_storage_and_secrets_config_required");
    const adapters = createProfileAdapters({
      profile,
      s3: cloud.s3,
      awsSecrets: cloud.awsSecrets,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    return { profile, adapters };
  }
  const adapters = createProfileAdapters({ profile, storageRoot: options.storageRoot, env });
  return { profile, adapters };
}

export function describeServerProfileAdapters(
  env: ServerProfileAdapterEnv = process.env,
  storageRoot: string,
): {
  profile: RuntimeProfileName;
  storage: "local" | "s3" | "unconfigured";
  secrets: "env" | "aws_secrets_manager" | "unconfigured";
  sessionAuth: "local_session" | "signed_session" | "unconfigured";
  cloudConfigPresent: boolean;
} {
  const profile = resolveRuntimeProfile(env);
  const cloud = profile === "cloud" && cloudConfig(env) !== null;
  const signedSecret = Boolean(envValue(env, "SQUADIA_SESSION_JWT_SECRET"));
  const localToken = Boolean(envValue(env, "SQUADIA_SESSION_TOKEN"));
  return {
    profile,
    storage: profile === "cloud" ? (cloud ? "s3" : "unconfigured") : storageRoot.trim() ? "local" : "unconfigured",
    secrets: profile === "cloud" ? (cloud ? "aws_secrets_manager" : "unconfigured") : "env",
    sessionAuth: profile === "desktop" ? (localToken ? "local_session" : "unconfigured") : signedSecret ? "signed_session" : "unconfigured",
    cloudConfigPresent: cloud,
  };
}

export function createServerAuthenticationProvider(
  env: ServerProfileAdapterEnv = process.env,
  options: { resolveCompanyId?: () => Promise<string | null> | string | null; now?: () => number; fetch?: FetchLike } = {},
): AuthenticationProvider | null {
  const profile = resolveRuntimeProfile(env);
  if (profile === "desktop") {
    return new LocalSessionAuthenticationProvider({
      sessionToken: envValue(env, "SQUADIA_SESSION_TOKEN") ?? null,
      resolveCompanyId: options.resolveCompanyId ?? (() => null),
      profile,
    });
  }
  const secret = envValue(env, "SQUADIA_SESSION_JWT_SECRET");
  if (!secret) return null;
  const issuer = envValue(env, "SQUADIA_SESSION_JWT_ISSUER");
  const audience = envValue(env, "SQUADIA_SESSION_JWT_AUDIENCE");
  return new SignedSessionAuthenticationProvider({
    secret,
    profile,
    ...(issuer ? { issuer } : {}),
    ...(audience ? { audience } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}
