import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hardlinkOrCopyTree, packRuntimeInvocation, paperclipBuildSteps, pruneBundleMirror, removeDanglingSymlinks, shouldPruneDevPackageName, shouldPruneLargeFile, shouldPrunePackageName, stageSharedSquadiaPackages } from "./prepare-sidecar.mjs";

test("mirrors trees with hardlinks, preserved symlinks, and filters", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-copy-tree-test-"));
  const source = path.join(dir, "source");
  fs.mkdirSync(path.join(source, "sub"), { recursive: true });
  fs.mkdirSync(path.join(source, "skip"), { recursive: true });
  fs.writeFileSync(path.join(source, "file.txt"), "hello");
  fs.writeFileSync(path.join(source, "sub", "nested.txt"), "nested");
  fs.writeFileSync(path.join(source, "skip", "ignored.txt"), "ignored");
  fs.symlinkSync("file.txt", path.join(source, "link.txt"));
  const dest = path.join(dir, "dest");
  hardlinkOrCopyTree(source, dest, { filter: (src) => !src.endsWith(`${path.sep}skip`) });
  assert.equal(fs.readFileSync(path.join(dest, "file.txt"), "utf8"), "hello");
  assert.equal(fs.readFileSync(path.join(dest, "sub", "nested.txt"), "utf8"), "nested");
  assert.equal(fs.lstatSync(path.join(dest, "link.txt")).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(path.join(dest, "link.txt")), "file.txt");
  assert.equal(fs.existsSync(path.join(dest, "skip")), false);
  assert.equal(fs.statSync(path.join(dest, "file.txt")).nlink, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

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

test("prunes native binaries for other platforms/musl and dev-only build packages", () => {
  for (const name of [
    "@napi-rs+canvas-linux-x64-musl@0.1.80",
    "@img+sharp-libvips-linuxmusl-x64@1.3.5",
    "lightningcss-linux-x64-musl@1.32.0",
    "@rolldown+binding-linux-x64-musl@1.5.1",
    "typescript@5.9.0",
    "@typescript+typescript-linux-x64@7.0.2",
    "@types+node@24.0.0",
    "esbuild@0.28.2",
    "@esbuild+linux-x64@0.28.2",
    "vitest@3.0.0",
    "vite@7.0.0",
    "playwright-core@1.50.0",
    "storybook@8.0.0",
  ]) {
    assert.equal(shouldPrunePackageName(name, "linux", "x64"), true, name);
  }
  assert.equal(shouldPruneDevPackageName("@typescript+typescript-linux-x64@7.0.2"), true);
  // Runtime native packages for the matching platform stay available.
  assert.equal(shouldPrunePackageName("@napi-rs+canvas-linux-x64-gnu@0.1.80", "linux", "x64"), false);
  assert.equal(shouldPrunePackageName("@img+sharp-libvips-linux-x64@1.3.5", "linux", "x64"), false);
  assert.equal(shouldPrunePackageName("@esbuild+linux-x64@0.28.2", "linux", "x64"), true);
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


test("pruneBundleMirror removes dev sources/maps but keeps runtime entrypoints", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-prune-bundle-"));
  try {
    fs.mkdirSync(path.join(dir, "server", "dist-runtime"), { recursive: true });
    fs.mkdirSync(path.join(dir, "server", "dist"), { recursive: true });
    fs.mkdirSync(path.join(dir, "server", "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "server", "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "server", "dist-runtime", "index.mjs"), "// entry");
    fs.writeFileSync(path.join(dir, "server", "dist-runtime", "index.mjs.map"), "map");
    fs.writeFileSync(path.join(dir, "server", "dist", "index.js"), "// dist");
    fs.writeFileSync(path.join(dir, "server", "dist", "index.js.map"), "map");
    fs.writeFileSync(path.join(dir, "server", "src", "index.ts"), "// source");
    fs.writeFileSync(path.join(dir, "server", "scripts", "build.mjs"), "// script");
    fs.mkdirSync(path.join(dir, "node_modules", ".pnpm", "tsx@4.23.15", "node_modules", "tsx"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "tsx@4.23.15", "node_modules", "tsx", "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "server", "node_modules"), { recursive: true });
    fs.symlinkSync("../../../node_modules/.pnpm/tsx@4.23.15/node_modules/tsx", path.join(dir, "server", "node_modules", "tsx"));
    // Source maps + type declarations anywhere in the mirror and dev-only store entries.
    fs.mkdirSync(path.join(dir, "node_modules", ".pnpm", "typescript@5.9.0", "node_modules", "typescript", "lib"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "typescript@5.9.0", "node_modules", "typescript", "lib", "tsc.js"), "// tsc");
    fs.mkdirSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "mermaid.min.js"), "// runtime");
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "mermaid.min.js.map"), "map");
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "index.d.ts"), "types");
    fs.mkdirSync(path.join(dir, "packages", "plugin", "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "packages", "plugin", "dist", "worker.js"), "// worker");
    fs.writeFileSync(path.join(dir, "packages", "plugin", "dist", "worker.js.map"), "map");
    fs.mkdirSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", ".env"), "TOKEN=placeholder");
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", ".npmrc"), "//registry/:_authToken=placeholder");
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", "index.js"), "// runtime");
    fs.mkdirSync(path.join(dir, "node_modules", ".pnpm", "tsx@4.23.15", "node_modules", "tsx"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "package.json"), "{}");
    const result = pruneBundleMirror(dir);
    assert.equal(fs.readFileSync(path.join(dir, "server", "dist-runtime", "index.mjs"), "utf8"), "// entry");
    assert.equal(fs.readFileSync(path.join(dir, "server", "dist", "index.js"), "utf8"), "// dist");
    assert.equal(fs.existsSync(path.join(dir, "server", "dist-runtime", "index.mjs.map")), false);
    assert.equal(fs.existsSync(path.join(dir, "server", "dist", "index.js.map")), false);
    assert.equal(fs.existsSync(path.join(dir, "server", "src")), false);
    assert.equal(fs.existsSync(path.join(dir, "server", "scripts")), false);
    assert.equal(fs.existsSync(path.join(dir, "server", "node_modules", "tsx")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "tsx@4.23.15")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "typescript@5.9.0")), false);
    assert.equal(fs.readFileSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "mermaid.min.js"), "utf8"), "// runtime");
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "mermaid.min.js.map")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "mermaid@12.1.0", "node_modules", "mermaid", "dist", "index.d.ts")), false);
    assert.equal(fs.readFileSync(path.join(dir, "packages", "plugin", "dist", "worker.js"), "utf8"), "// worker");
    assert.equal(fs.existsSync(path.join(dir, "packages", "plugin", "dist", "worker.js.map")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", ".env")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", ".npmrc")), false);
    assert.equal(fs.existsSync(path.join(dir, "node_modules", ".pnpm", "thirdparty@1.0.0", "node_modules", "thirdparty", "index.js")), true);
    assert.ok(result.removed.length >= 5);
    assert.ok(result.bytesFreed > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stages repository-root shared packages and rewires runtime mirror symlinks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-shared-stage-"));
  try {
    const repoRoot = path.join(root, "repo");
    const stage = path.join(root, "stage");
    fs.mkdirSync(path.join(repoRoot, "packages", "core", "src"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "packages", "core", "package.json"), JSON.stringify({ name: "@squadia/core", main: "./src/index.ts" }));
    fs.writeFileSync(path.join(repoRoot, "packages", "core", "src", "index.ts"), "export const ok = true;\n");
    fs.mkdirSync(path.join(stage, "server", "node_modules", "@squadia"), { recursive: true });
    fs.mkdirSync(path.join(stage, "node_modules", ".pnpm", "node_modules", "@squadia"), { recursive: true });
    fs.symlinkSync("../../../../packages/core", path.join(stage, "server", "node_modules", "@squadia", "core"));
    fs.symlinkSync("../../../../../packages/core", path.join(stage, "node_modules", ".pnpm", "node_modules", "@squadia", "core"));

    const result = stageSharedSquadiaPackages(stage, repoRoot);
    assert.equal(result.staged, 1);
    assert.equal(result.rewired, 2);
    const stagedFile = path.join(stage, "packages", "squadia", "core", "src", "index.ts");
    assert.equal(fs.readFileSync(stagedFile, "utf8"), "export const ok = true;\n");
    const serverLink = path.join(stage, "server", "node_modules", "@squadia", "core");
    assert.equal(fs.realpathSync(serverLink), fs.realpathSync(path.join(stage, "packages", "squadia", "core")));
    const storeLink = path.join(stage, "node_modules", ".pnpm", "node_modules", "@squadia", "core");
    assert.equal(fs.realpathSync(storeLink), fs.realpathSync(path.join(stage, "packages", "squadia", "core")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
