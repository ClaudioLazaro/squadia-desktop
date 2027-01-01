import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createProfileAdapters } from "../src/profile-adapters.ts";
import { EnvSecretProvider, LocalFileStorageProvider } from "../src/adapters.ts";
import { S3StorageProvider } from "../src/cloud-storage.ts";
import { AwsSecretsManagerProvider } from "../src/cloud-secrets.ts";

test("desktop and self-hosted profiles use local storage and env secrets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-profile-adapters-"));
  try {
    for (const profile of ["desktop", "self-hosted"] as const) {
      const adapters = createProfileAdapters({
        profile,
        storageRoot: dir,
        env: { SQUADIA_PROFILE_SECRET: "present" },
      });
      assert.equal(adapters.profile, profile);
      assert.ok(adapters.storage instanceof LocalFileStorageProvider);
      assert.ok(adapters.secrets instanceof EnvSecretProvider);
      assert.equal(await adapters.secrets.get("SQUADIA_PROFILE_SECRET"), "present");
      await adapters.storage.put(`${profile}/a.txt`, Buffer.from("ok"));
      assert.deepEqual(Buffer.from((await adapters.storage.get(`${profile}/a.txt`))!), Buffer.from("ok"));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cloud profile requires S3 storage and AWS Secrets Manager configuration", () => {
  assert.throws(() => createProfileAdapters({ profile: "cloud" }), /cloud_s3_config_required/);
  assert.throws(() => createProfileAdapters({
    profile: "cloud",
    s3: { endpoint: "https://s3.us-east-1.amazonaws.com", bucket: "b", region: "us-east-1", accessKeyId: "AKID", secretAccessKey: "secret" },
  }), /cloud_secrets_config_required/);
  assert.throws(() => createProfileAdapters({ profile: "desktop" }), /storage_root_required/);
  const adapters = createProfileAdapters({
    profile: "cloud",
    s3: { endpoint: "https://s3.us-east-1.amazonaws.com", bucket: "squadia", region: "us-east-1", accessKeyId: "AKID", secretAccessKey: "secret" },
    awsSecrets: { region: "us-east-1", accessKeyId: "AKID", secretAccessKey: "secret" },
  });
  assert.ok(adapters.storage instanceof S3StorageProvider);
  assert.ok(adapters.secrets instanceof AwsSecretsManagerProvider);
  assert.equal(JSON.stringify(adapters).includes("AKID"), false);
  assert.equal(JSON.stringify(adapters).includes("secretAccessKey"), false);
});
