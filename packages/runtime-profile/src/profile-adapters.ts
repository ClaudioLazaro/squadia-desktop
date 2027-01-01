/**
 * Profile-aware adapter selection: desktop/self-hosted use local filesystem +
 * environment secrets; cloud requires S3-compatible storage and AWS Secrets
 * Manager. Configuration errors fail fast without echoing secrets.
 */
import { EnvSecretProvider, LocalFileStorageProvider, type SecretProviderLike, type StorageProviderLike } from "./adapters.ts";
import { S3StorageProvider, type FetchLike, type S3StorageConfig } from "./cloud-storage.ts";
import { AwsSecretsManagerProvider, type AwsSecretsManagerConfig } from "./cloud-secrets.ts";
import type { RuntimeProfileName } from "./index.ts";

export interface ProfileAdaptersConfig {
  profile: RuntimeProfileName;
  storageRoot?: string;
  s3?: S3StorageConfig;
  awsSecrets?: AwsSecretsManagerConfig;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
}

export interface ProfileAdapters {
  profile: RuntimeProfileName;
  storage: StorageProviderLike;
  secrets: SecretProviderLike;
}

export function createProfileAdapters(config: ProfileAdaptersConfig): ProfileAdapters {
  if (config.profile === "cloud") {
    if (!config.s3) throw new Error("cloud_s3_config_required");
    if (!config.awsSecrets) throw new Error("cloud_secrets_config_required");
    return {
      profile: config.profile,
      storage: new S3StorageProvider(config.s3, config.fetch ? { fetch: config.fetch } : {}),
      secrets: new AwsSecretsManagerProvider(config.awsSecrets, config.fetch ? { fetch: config.fetch } : {}),
    };
  }
  if (!config.storageRoot || !config.storageRoot.trim()) throw new Error("storage_root_required");
  return {
    profile: config.profile,
    storage: new LocalFileStorageProvider(config.storageRoot),
    secrets: new EnvSecretProvider(config.env),
  };
}
