import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { packRuntimeInvocation, paperclipBuildSteps, removeDanglingSymlinks, shouldPruneLargeFile, shouldPrunePackageName } from "./prepare-sidecar.mjs";

test("packs the runtime with relative tar paths safe for Windows drive letters", () => {
  const root = path.join(os.tmpdir(), "squadia-pack");
  const invocation = packRuntimeInvocation(path.join(root, "paperclip"), path.join(root, "paperclip-runtime.tar.gz"));
  assert.equal(invocation.cwd, root);
  assert.deepEqual(invocation.args, ["-czf", "paperclip-runtime.tar.gz", "-C", "paperclip", "."]);
});

test("compiles workspace plugin SDK deps before building Paperclip server and plugins", () => {
  const steps = paperclipBuildSteps("/repo/paperclip");
  assert.equal(steps[0].command, "pnpm");
  assert.deepEqual(steps[0].args, ["--dir", "/repo/paperclip", "--filter", "@paperclipai/plugin-sdk", "ensure-build-deps"]);
  assert.equal(steps[0].options.cwd, "/repo/paperclip");
  const uiDist = steps.findIndex((step) => step.args.at(-1) === "prepare:ui-dist");
  const serverBuild = steps.findIndex((step) => step.args.at(-1) === "build");
  assert.ok(uiDist > 0 && serverBuild > uiDist);
  const skipped = paperclipBuildSteps("/repo/paperclip", { skipBuild: true });
  assert.equal(skipped.length, 1);
  assert.ok(skipped[0].args.includes("ensure-build-deps"));
});

test("prunes platform binary packages for agents SquadIA does not use", () => {
  for (const name of [
    "opencode-linux-x64@1.18.34",
    "opencode-linux-x64-baseline-musl@1.18.34",
    "opencode-darwin-arm64@1.18.34",
    "@github+copilot-linux-x64@1.0.88",
    "@github+copilot-win32-x64@1.0.88",
  ]) {
    assert.equal(shouldPrunePackageName(name, "linux", "x64"), true, name);
  }
});

test("keeps JavaScript wrapper packages (static imports from the runner)", () => {
  for (const name of [
    "opencode-ai@1.18.34",
    "@openai+codex@0.177.4-linux-x64",
    "acpx@0.22.0_patch_hash=abc",
    "@agentclientprotocol+codex-acp@1.6.2_patch_hash=abc",
    "express@5.1.0",
  ]) {
    assert.equal(shouldPrunePackageName(name, "linux", "x64"), false, name);
  }
});

test("keeps only the claude agent SDK binary matching build platform/arch", () => {
  assert.equal(shouldPrunePackageName("@anthropic-ai+claude-agent-sdk-linux-x64@0.3.354", "linux", "x64"), false);
  assert.equal(shouldPrunePackageName("@anthropic-ai+claude-agent-sdk-linux-x64-musl@0.3.354", "linux", "x64"), true);
  assert.equal(shouldPrunePackageName("@anthropic-ai+claude-agent-sdk-darwin-arm64@0.3.354", "linux", "x64"), true);
  assert.equal(shouldPrunePackageName("@anthropic-ai+claude-agent-sdk-linux-arm64@0.3.354", "linux", "x64"), true);
  assert.equal(shouldPrunePackageName("@anthropic-ai+claude-agent-sdk-darwin-arm64@0.3.354", "darwin", "arm64"), false);
});

test("prunes large bundled executables inside vendor/bin directories only", () => {
  assert.equal(shouldPruneLargeFile("node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/bin/codex"), true);
  assert.equal(shouldPruneLargeFile("node_modules/opencode-ai/bin/opencode.exe"), true);
  assert.equal(shouldPruneLargeFile("node_modules/opencode-ai/dist/index.js"), false);
  assert.equal(shouldPruneLargeFile("node_modules/@anthropic-ai/claude-agent-sdk/cli.js"), false);
});

test("removes dangling symlinks left behind by pruned packages", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-sidecar-test-"));
  fs.mkdirSync(path.join(dir, "real"), { recursive: true });
  fs.writeFileSync(path.join(dir, "real", "file.js"), "ok");
  fs.symlinkSync("real", path.join(dir, "good-link"));
  fs.symlinkSync("missing-package", path.join(dir, "broken-link"));
  fs.mkdirSync(path.join(dir, "nested"), { recursive: true });
  fs.symlinkSync("../missing-too", path.join(dir, "nested", "broken-link"));

  const removed = removeDanglingSymlinks(dir);
  assert.equal(removed, 2);
  assert.equal(fs.existsSync(path.join(dir, "good-link")), true);
  assert.equal(fs.existsSync(path.join(dir, "broken-link")), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
