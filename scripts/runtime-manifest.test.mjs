import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  RUNTIME_MANIFEST_SCHEMA,
  buildRuntimeManifest,
  shouldExcludeRuntimePath,
  verifyRuntimeManifest,
  writeRuntimeManifest,
} from "./packaging/runtime-manifest.mjs";

test("builds, writes and verifies a deterministic runtime manifest", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-manifest-"));
  try {
    fs.mkdirSync(path.join(root, "server"), { recursive: true });
    fs.writeFileSync(path.join(root, "server", "index.js"), "export const ok = true;\n");
    fs.symlinkSync("server/index.js", path.join(root, "entry-link.js"));
    const manifest = buildRuntimeManifest(root, { platform: "linux", arch: "x64", runtimeVersion: "test" });
    assert.equal(manifest.schema, RUNTIME_MANIFEST_SCHEMA);
    assert.deepEqual(manifest.files.map((entry) => entry.path), ["entry-link.js", "server/index.js"]);
    assert.equal(manifest.files.find((entry) => entry.path === "server/index.js").size, 24);
    assert.equal(verifyRuntimeManifest(root, manifest).ok, true);

    const { path: manifestPath } = writeRuntimeManifest(root, { runtimeVersion: "test" });
    assert.equal(JSON.parse(fs.readFileSync(manifestPath, "utf8")).fileCount, 2);
    fs.writeFileSync(path.join(root, "server", "index.js"), "tampered");
    const failed = verifyRuntimeManifest(root, manifest);
    assert.equal(failed.ok, false);
    assert.match(failed.errors.join(","), /mismatch:server\/index\.js/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects unsafe manifest paths and classifies dev/agent exclusions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-manifest-unsafe-"));
  try {
    const result = verifyRuntimeManifest(root, { schema: RUNTIME_MANIFEST_SCHEMA, files: [{ path: "../escape", type: "file" }] });
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /unsafe_path/);
    assert.equal(shouldExcludeRuntimePath("server/provider-assets/x"), true);
    assert.equal(shouldExcludeRuntimePath("node_modules/.pnpm/opencode-linux-x64@1.0.0/node_modules/opencode-linux-x64/bin/x"), true);
    assert.equal(shouldExcludeRuntimePath("server/dist/index.js"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
