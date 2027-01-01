/**
 * AWS Secrets Manager adapter for cloud profiles. Talks to the JSON API with
 * SigV4; missing secrets return null and error messages never include values
 * or credentials.
 */
import type { SecretProviderLike } from "./adapters.ts";
import { signAwsV4Request } from "./aws-sigv4.ts";
import type { FetchLike } from "./cloud-storage.ts";

export interface AwsSecretsManagerConfig {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  endpoint?: string;
  prefix?: string;
}

export class AwsSecretsManagerProvider implements SecretProviderLike {
  readonly #config: AwsSecretsManagerConfig;
  readonly #fetch: FetchLike;
  readonly #endpoint: URL;

  constructor(config: AwsSecretsManagerConfig, options: { fetch?: FetchLike } = {}) {
    if (!config.region?.trim()) throw new Error("secrets_region_required");
    if (!config.accessKeyId?.trim()) throw new Error("secrets_access_key_required");
    if (!config.secretAccessKey?.trim()) throw new Error("secrets_secret_key_required");
    const endpoint = config.endpoint?.trim() || `https://secretsmanager.${config.region}.amazonaws.com`;
    try {
      this.#endpoint = new URL(endpoint);
    } catch {
      throw new Error("secrets_endpoint_invalid");
    }
    if (this.#endpoint.protocol !== "http:" && this.#endpoint.protocol !== "https:") throw new Error("secrets_endpoint_invalid");
    this.#config = { ...config };
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async get(name: string): Promise<string | null> {
    if (!name || !name.trim()) return null;
    const secretId = this.#config.prefix ? `${this.#config.prefix}${name}` : name;
    const body = JSON.stringify({ SecretId: secretId });
    const headers = signAwsV4Request({
      method: "POST",
      url: this.#endpoint,
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": "secretsmanager.GetSecretValue",
      },
      body,
      credentials: {
        accessKeyId: this.#config.accessKeyId,
        secretAccessKey: this.#config.secretAccessKey,
        ...(this.#config.sessionToken ? { sessionToken: this.#config.sessionToken } : {}),
        region: this.#config.region,
        service: "secretsmanager",
      },
    });
    const finalHeaders: Record<string, string> = { ...headers };
    delete finalHeaders.host;
    const response = await this.#fetch(this.#endpoint, { method: "POST", headers: finalHeaders, body });
    if (response.status === 400) {
      let errorType = "";
      try {
        const payload = (await response.json()) as Record<string, unknown>;
        errorType = String(payload.__type ?? payload.code ?? "");
      } catch {
        // ignore malformed error body
      }
      if (/ResourceNotFoundException/i.test(errorType)) return null;
      throw new Error(`secrets_request_failed:${response.status}`);
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* ignore */ }
      throw new Error(`secrets_request_failed:${response.status}`);
    }
    const payload = (await response.json()) as { SecretString?: unknown; SecretBinary?: unknown };
    if (typeof payload.SecretString === "string") return payload.SecretString;
    if (typeof payload.SecretBinary === "string") {
      try {
        return Buffer.from(payload.SecretBinary, "base64").toString("utf8");
      } catch {
        throw new Error("secrets_binary_invalid");
      }
    }
    return null;
  }

  async has(name: string): Promise<boolean> {
    return (await this.get(name)) !== null;
  }
}
