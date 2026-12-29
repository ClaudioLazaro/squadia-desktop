import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { buildReleaseConfig } from "./build-release.mjs";

function withEnv(overrides, fn) {
  const previous = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("buildReleaseConfig uses per-OS default bundle targets and node resource", () => {
  const config = withEnv(
    { SQUADIA_BUNDLE_TARGETS: undefined, SQUADIA_UPDATER_PUBKEY: undefined, SQUADIA_UPDATER_ENDPOINT: undefined },
    () => buildReleaseConfig(),
  );
  const expectedTargets =
    process.platform === "darwin" ? ["dmg"] : process.platform === "win32" ? ["msi", "nsis"] : ["appimage", "deb"];
  const nodeName = process.platform === "win32" ? "resources/node.exe" : "resources/node";
  assert.deepEqual(config.bundle.targets, expectedTargets);
  assert.deepEqual(config.bundle.resources, [
    "../squadia-bundle",
    "resources/paperclip-runtime.tar.gz",
    nodeName,
  ]);
  assert.equal(config.bundle.createUpdaterArtifacts, undefined);
  assert.equal(config.plugins, undefined);
});

test("buildReleaseConfig honors explicit bundle targets and updater env", () => {
  const config = withEnv(
    {
      SQUADIA_BUNDLE_TARGETS: " nsis , msi ",
      SQUADIA_UPDATER_PUBKEY: "pubkey",
      SQUADIA_UPDATER_ENDPOINT: "https://example.com/latest.json",
    },
    () => buildReleaseConfig(),
  );
  assert.deepEqual(config.bundle.targets, ["nsis", "msi"]);
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.deepEqual(config.plugins, {
    updater: { pubkey: "pubkey", endpoints: ["https://example.com/latest.json"] },
  });
});
