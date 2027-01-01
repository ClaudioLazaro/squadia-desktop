/**
 * Minimal AWS Signature Version 4 signer (node:crypto only) used by the cloud
 * profile storage and secret-manager adapters. Produces deterministic signed
 * headers for S3 / AWS JSON APIs without pulling the AWS SDK.
 */
import { createHash, createHmac } from "node:crypto";

export interface AwsSigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region: string;
  service: string;
}

export interface SignAwsV4RequestInput {
  method: string;
  url: string | URL;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  credentials: AwsSigV4Credentials;
  now?: Date;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function awsAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalUri(url: URL): string {
  const path = url.pathname || "/";
  return path
    .split("/")
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join("/") || "/";
}

function canonicalQuery(url: URL): string {
  const entries = [...url.searchParams.entries()]
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(value)] as const)
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey ? (leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0) : leftKey < rightKey ? -1 : 1);
  return entries.map(([key, value]) => `${key}=${value}`).join("&");
}

export function signAwsV4Request(input: SignAwsV4RequestInput): Record<string, string> {
  const url = typeof input.url === "string" ? new URL(input.url) : input.url;
  const method = input.method.toUpperCase();
  const { amzDate, dateStamp } = awsAmzDate(input.now ?? new Date());
  const payloadHash = sha256Hex(input.body ?? "");
  const lowerHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    lowerHeaders[key.toLowerCase()] = String(value).trim();
  }
  lowerHeaders.host = url.host;
  lowerHeaders["x-amz-date"] = amzDate;
  lowerHeaders["x-amz-content-sha256"] = payloadHash;
  if (input.credentials.sessionToken) lowerHeaders["x-amz-security-token"] = input.credentials.sessionToken;
  const sortedNames = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${lowerHeaders[name]}\n`).join("");
  const signedHeaders = sortedNames.join(";");
  const canonicalRequest = [
    method,
    canonicalUri(url),
    canonicalQuery(url),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${input.credentials.region}/${input.credentials.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmacSha256(
    hmacSha256(
      hmacSha256(
        hmacSha256(`AWS4${input.credentials.secretAccessKey}`, dateStamp),
        input.credentials.region,
      ),
      input.credentials.service,
    ),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const output: Record<string, string> = { ...(input.headers ?? {}) };
  output.host = url.host;
  output["x-amz-date"] = amzDate;
  output["x-amz-content-sha256"] = payloadHash;
  if (input.credentials.sessionToken) output["x-amz-security-token"] = input.credentials.sessionToken;
  output.Authorization = authorization;
  return output;
}
