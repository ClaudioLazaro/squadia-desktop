import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { test } from "node:test";
import { S3StorageProvider } from "../src/cloud-storage.ts";
import { AwsSecretsManagerProvider } from "../src/cloud-secrets.ts";
import { signAwsV4Request } from "../src/aws-sigv4.ts";

async function withServer(handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void, run: (url: string) => Promise<void>) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => handler(req, Buffer.concat(chunks), res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("S3 storage adapter signs SigV4 requests and round-trips objects against a local S3 server", async () => {
  const objects = new Map<string, { body: Buffer; contentType: string | undefined; authorization: string }>();
  let failNext = false;
  const requests: http.IncomingMessage[] = [];
  await withServer((req, body, res) => {
    requests.push(req);
    const key = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    const auth = String(req.headers.authorization ?? "");
    assert.match(auth, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=.*host.*x-amz-content-sha256.*x-amz-date.*, Signature=[0-9a-f]{64}$/);
    assert.match(String(req.headers["x-amz-date"] ?? ""), /^\d{8}T\d{6}Z$/);
    assert.equal(String(req.headers["x-amz-content-sha256"]), createHash("sha256").update(body).digest("hex"));
    if (failNext) {
      failNext = false;
      res.statusCode = 500;
      res.end("backend error");
      return;
    }
    if (req.method === "PUT") {
      objects.set(key, { body, contentType: req.headers["content-type"], authorization: auth });
      res.statusCode = 200;
      res.end();
    } else if (req.method === "GET") {
      const stored = objects.get(key);
      if (!stored) { res.statusCode = 404; res.end(); return; }
      res.statusCode = 200;
      res.setHeader("content-type", stored.contentType ?? "application/octet-stream");
      res.end(stored.body);
    } else if (req.method === "DELETE") {
      res.statusCode = objects.delete(key) ? 204 : 404;
      res.end();
    } else {
      res.statusCode = 405;
      res.end();
    }
  }, async (url) => {
    const storage = new S3StorageProvider({
      endpoint: url,
      bucket: "squadia-cloud",
      region: "us-east-1",
      accessKeyId: "AKIDTEST",
      secretAccessKey: "super-secret-key",
      sessionToken: "session-token",
    });
    const put = await storage.put("company-a/reports/q1.txt", Buffer.from("hello cloud"), "text/plain");
    assert.deepEqual(put, {
      key: "company-a/reports/q1.txt",
      bytes: 11,
      sha256: createHash("sha256").update("hello cloud").digest("hex"),
    });
    const stored = objects.get("/squadia-cloud/company-a/reports/q1.txt");
    assert.equal(stored?.body.toString("utf8"), "hello cloud");
    assert.equal(stored?.contentType, "text/plain");
    assert.equal(requests[0]?.headers["x-amz-security-token"], "session-token");
    assert.deepEqual(Buffer.from((await storage.get("company-a/reports/q1.txt"))!), Buffer.from("hello cloud"));
    assert.equal(await storage.get("company-a/missing.txt"), null);
    assert.equal(await storage.delete("company-a/reports/q1.txt"), true);
    assert.equal(await storage.delete("company-a/reports/q1.txt"), false);
    await assert.rejects(() => storage.put("../escape", Buffer.from("x")), /storage_key_unsafe/);
    await assert.rejects(() => storage.put("", Buffer.from("x")), /storage_key_required/);
    assert.equal(requests.length, 5);
    failNext = true;
    await assert.rejects(() => storage.put("company-b/x.bin", Buffer.from("x")), (error: Error) => {
      assert.equal(error.message, "s3_request_failed:500");
      assert.equal(error.message.includes("super-secret-key"), false);
      return true;
    });
  });
});

test("AWS Secrets Manager adapter calls GetSecretValue with SigV4 and handles missing/binary secrets safely", async () => {
  let mode: "string" | "binary" | "missing" | "error" = "string";
  const seen: Array<{ target: string | undefined; authorization: string | undefined; body: Record<string, unknown> }> = [];
  await withServer((req, body, res) => {
    const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    seen.push({
      target: Array.isArray(req.headers["x-amz-target"]) ? req.headers["x-amz-target"][0] : req.headers["x-amz-target"],
      authorization: req.headers.authorization,
      body: parsed,
    });
    assert.match(String(req.headers.authorization ?? ""), /^AWS4-HMAC-SHA256 Credential=AKIDSECRET\/\d{8}\/sa-east-1\/secretsmanager\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-target, Signature=[0-9a-f]{64}$/);
    assert.equal(req.headers["x-amz-target"], "secretsmanager.GetSecretValue");
    assert.equal(req.headers["content-type"], "application/x-amz-json-1.1");
    res.setHeader("content-type", "application/x-amz-json-1.1");
    if (mode === "string") {
      res.statusCode = 200;
      res.end(JSON.stringify({ SecretString: "resolved-secret-value" }));
    } else if (mode === "binary") {
      res.statusCode = 200;
      res.end(JSON.stringify({ SecretBinary: Buffer.from("binary-secret").toString("base64") }));
    } else if (mode === "missing") {
      res.statusCode = 400;
      res.end(JSON.stringify({ __type: "ResourceNotFoundException", message: "not found" }));
    } else {
      res.statusCode = 500;
      res.end("internal error");
    }
  }, async (url) => {
    const secrets = new AwsSecretsManagerProvider({
      region: "sa-east-1",
      accessKeyId: "AKIDSECRET",
      secretAccessKey: "aws-secret-key",
      endpoint: url,
      prefix: "squadia/",
    });
    assert.equal(await secrets.get("OPENAI_API_KEY"), "resolved-secret-value");
    assert.equal(seen[0]?.body.SecretId, "squadia/OPENAI_API_KEY");
    assert.equal(await secrets.has("OPENAI_API_KEY"), true);
    mode = "binary";
    assert.equal(await secrets.get("BINARY"), "binary-secret");
    mode = "missing";
    assert.equal(await secrets.get("MISSING"), null);
    assert.equal(await secrets.has("MISSING"), false);
    mode = "error";
    await assert.rejects(() => secrets.get("BROKEN"), (error: Error) => {
      assert.equal(error.message, "secrets_request_failed:500");
      assert.equal(error.message.includes("aws-secret-key"), false);
      return true;
    });
    assert.equal(await secrets.get(""), null);
  });
});

test("SigV4 signer is deterministic and covers query ordering and session tokens", () => {
  const now = new Date("2027-01-01T12:00:00.000Z");
  const first = signAwsV4Request({
    method: "get",
    url: "https://example.amazonaws.com/path/to%20object?b=2&a=1",
    headers: { "X-Custom": "value" },
    credentials: { accessKeyId: "AKID", secretAccessKey: "SECRET", region: "us-east-1", service: "s3" },
    now,
  });
  const second = signAwsV4Request({
    method: "GET",
    url: "https://example.amazonaws.com/path/to%20object?b=2&a=1",
    headers: { "x-custom": "value" },
    credentials: { accessKeyId: "AKID", secretAccessKey: "SECRET", region: "us-east-1", service: "s3" },
    now,
  });
  assert.equal(first.Authorization, second.Authorization);
  assert.equal(first["x-amz-date"], "20270101T120000Z");
  assert.match(first.Authorization!, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-custom/);
  assert.equal(first["x-amz-security-token"], undefined);
  const withToken = signAwsV4Request({
    method: "GET",
    url: "https://example.amazonaws.com/",
    credentials: { accessKeyId: "AKID", secretAccessKey: "SECRET", sessionToken: "TOKEN", region: "us-east-1", service: "s3" },
    now,
  });
  assert.equal(withToken["x-amz-security-token"], "TOKEN");
  assert.ok(withToken.Authorization!.includes("x-amz-security-token"));
});
