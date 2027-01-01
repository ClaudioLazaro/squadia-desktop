import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EnvSecretProvider, LocalFileStorageProvider, createLocalProfileAdapters } from "../src/adapters.ts";

test("local file storage confines keys, writes atomically and deletes missing keys safely", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-storage-"));
  try {
    const storage = new LocalFileStorageProvider(path.join(dir, "root"));
    const put = await storage.put("company/c1/file.bin", Buffer.from("hello"), "application/octet-stream");
    assert.deepEqual(put, { key: "company/c1/file.bin", bytes: 5, sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" });
    assert.deepEqual(Buffer.from((await storage.get("company/c1/file.bin"))!), Buffer.from("hello"));
    assert.equal(await storage.get("company/c1/missing.bin"), null);
    await assert.rejects(() => storage.put("../escape.bin", Buffer.from("x")), /storage_key_unsafe/);
    await assert.rejects(() => storage.put("/abs.bin", Buffer.from("x")), /storage_key_unsafe/);
    await assert.rejects(() => storage.put("", Buffer.from("x")), /storage_key_required/);
    await assert.rejects(() => storage.get("a/../b"), /storage_key_unsafe/);
    assert.equal(await storage.delete("company/c1/file.bin"), true);
    assert.equal(await storage.delete("company/c1/file.bin"), false);
    assert.equal(await storage.get("company/c1/file.bin"), null);
    assert.equal(fs.readdirSync(path.join(dir, "root", "company", "c1")).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("env secret provider reports presence without exposing values in errors", async () => {
  const secrets = new EnvSecretProvider({ OPENAI_API_KEY: "secret-value", EMPTY: "" });
  assert.equal(await secrets.has("OPENAI_API_KEY"), true);
  assert.equal(await secrets.get("OPENAI_API_KEY"), "secret-value");
  assert.equal(await secrets.has("MISSING_VALUE"), false);
  assert.equal(await secrets.get("MISSING_VALUE"), null);
  assert.equal(await secrets.get("lowercase"), null);
  assert.equal(await secrets.get("EMPTY"), null);
  assert.equal(JSON.stringify(secrets).includes("secret-value"), false);
});

test("createLocalProfileAdapters wires storage and secrets for a profile root", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-adapters-"));
  try {
    const adapters = createLocalProfileAdapters({ storageRoot: dir, env: { SQUADIA_TEST_SECRET: "present" } });
    const stored = await adapters.storage.put("notes/a.txt", Buffer.from("ok"));
    assert.equal(stored.bytes, 2);
    assert.equal(await adapters.secrets.has("SQUADIA_TEST_SECRET"), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
