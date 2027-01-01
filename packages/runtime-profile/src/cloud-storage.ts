/**
 * S3-compatible object storage adapter for cloud/self-hosted profiles.
 * Uses AWS Signature V4 with an injectable fetch so tests can target a local
 * S3-compatible server without any hosted dependency.
 */
import { createHash } from "node:crypto";
import type { StorageProviderLike } from "./adapters.ts";
import { signAwsV4Request } from "./aws-sigv4.ts";

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class S3StorageProvider implements StorageProviderLike {
  readonly bucket: string;
  readonly endpoint: URL;
  readonly #config: S3StorageConfig;
  readonly #fetch: FetchLike;

  constructor(config: S3StorageConfig, options: { fetch?: FetchLike } = {}) {
    if (!config.endpoint?.trim()) throw new Error("s3_endpoint_required");
    if (!config.bucket?.trim()) throw new Error("s3_bucket_required");
    if (!config.region?.trim()) throw new Error("s3_region_required");
    if (!config.accessKeyId?.trim()) throw new Error("s3_access_key_required");
    if (!config.secretAccessKey?.trim()) throw new Error("s3_secret_key_required");
    let endpoint: URL;
    try {
      endpoint = new URL(config.endpoint);
    } catch {
      throw new Error("s3_endpoint_invalid");
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") throw new Error("s3_endpoint_invalid");
    this.#config = { ...config };
    this.endpoint = endpoint;
    this.bucket = config.bucket.trim();
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  #objectUrl(key: string): URL {
    if (!key || !key.trim()) throw new Error("storage_key_required");
    const normalized = key.replaceAll("\\", "/");
    if (normalized.startsWith("/") || normalized.split("/").some((part) => part === ".." || part === "" || part === ".")) {
      throw new Error("storage_key_unsafe");
    }
    const encodedKey = normalized.split("/").map((part) => encodeURIComponent(part)).join("/");
    const url = new URL(this.endpoint.toString());
    const basePath = url.pathname.replace(/\/+$/, "");
    url.pathname = `${basePath}/${encodeURIComponent(this.bucket)}/${encodedKey}`;
    return url;
  }

  async #request(method: string, key: string, body?: Uint8Array, contentType?: string): Promise<Response> {
    const url = this.#objectUrl(key);
    const headers: Record<string, string> = {};
    if (contentType) headers["content-type"] = contentType;
    const signed = signAwsV4Request({
      method,
      url,
      headers,
      ...(body ? { body } : {}),
      credentials: {
        accessKeyId: this.#config.accessKeyId,
        secretAccessKey: this.#config.secretAccessKey,
        ...(this.#config.sessionToken ? { sessionToken: this.#config.sessionToken } : {}),
        region: this.#config.region,
        service: "s3",
      },
    });
    const finalHeaders: Record<string, string> = { ...signed };
    // fetch forbids overriding the Host header on some runtimes.
    delete finalHeaders.host;
    return this.#fetch(url, {
      method,
      headers: finalHeaders,
      ...(body ? { body: body as unknown as BodyInit } : {}),
    });
  }

  async put(key: string, data: Uint8Array | Buffer, contentType = "application/octet-stream"): Promise<{ key: string; bytes: number; sha256: string }> {
    const bytes = Buffer.from(data);
    const response = await this.#request("PUT", key, bytes, contentType);
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* ignore */ }
      throw new Error(`s3_request_failed:${response.status}`);
    }
    try { await response.body?.cancel(); } catch { /* ignore */ }
    return { key, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  async get(key: string): Promise<Uint8Array | null> {
    const response = await this.#request("GET", key);
    if (response.status === 404) {
      try { await response.body?.cancel(); } catch { /* ignore */ }
      return null;
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* ignore */ }
      throw new Error(`s3_request_failed:${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async delete(key: string): Promise<boolean> {
    const response = await this.#request("DELETE", key);
    try { await response.body?.cancel(); } catch { /* ignore */ }
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`s3_request_failed:${response.status}`);
    return true;
  }
}
