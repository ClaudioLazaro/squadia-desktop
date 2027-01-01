import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OFFLINE_PACKAGE_SCHEMA, packOfflinePlan } from "./packaging/offline-pack.mjs";

const payload = Buffer.from("offline-component-payload-v1");
const digest = createHash("sha256").update(payload).digest("hex");

test("packs offline plan entries, verifies checksums and emits URL mapping manifest", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/ok.bin") {
      res.setHeader("content-length", String(payload.length));
      res.end(payload);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-offline-pack-"));
  try {
    const plan = {
      schema: "squadia.component-offline-plan.v1",
      platform: "linux-x64",
      components: [{
        componentId: "demo-tool",
        entries: [
          { url: `${base}/ok.bin`, sha256: digest, size: payload.length, name: "model.bin" },
          { url: `${base}/ok.bin`, sha256: digest, size: payload.length, name: "duplicate.bin" },
        ],
      }],
    };
    const result = await packOfflinePlan(plan, { outputDir: path.join(dir, "pkg") });
    assert.equal(result.files.length, 1);
    assert.equal(result.totalBytes, payload.length);
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8"));
    assert.equal(manifest.schema, OFFLINE_PACKAGE_SCHEMA);
    assert.equal(manifest.urls[`${base}/ok.bin`], "files/demo-tool/model.bin");
    assert.deepEqual(fs.readFileSync(path.join(dir, "pkg", "files/demo-tool/model.bin")), payload);
    assert.equal(manifest.files[0].sha256, digest);

    const badHashPlan = {
      schema: "squadia.component-offline-plan.v1",
      platform: "linux-x64",
      components: [{ componentId: "bad", entries: [{ url: `${base}/ok.bin`, sha256: "0".repeat(64), size: payload.length, name: "bad.bin" }] }],
    };
    await assert.rejects(() => packOfflinePlan(badHashPlan, { outputDir: path.join(dir, "bad-pkg") }), /offline_pack_checksum_mismatch/);
    assert.equal(fs.existsSync(path.join(dir, "bad-pkg", "files/bad/bad.bin")), false);
    assert.equal(fs.existsSync(path.join(dir, "bad-pkg", "files/bad/bad.bin.part")), false);
    await assert.rejects(() => packOfflinePlan({ schema: "wrong" }, { outputDir: dir }), /offline_plan_invalid/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
