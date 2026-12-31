#!/usr/bin/env node
/**
 * Versioned manifest + allowlist helpers for the packaged Paperclip runtime.
 * Phase 2 foundation: opt-in until the esbuild runtime replaces the workspace
 * mirror on all platforms.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const RUNTIME_MANIFEST_SCHEMA = "squadia.runtime-manifest.v1";

export const RUNTIME_ALLOWLIST = Object.freeze({
  required: [
    "server/",
    "packages/plugins/plugin-squadia-stack/",
    "packages/plugins/plugin-squadia-creative-engine/",
    "skills/",
    "skills-releases/",
    "package.json",
    "pnpm-workspace.yaml",
    "packages/paperclip-runner/dist/bin/",
  ],
  optionalNative: [
    "sharp",
    "@napi-rs/canvas",
    "@resvg/resvg-js",
    "embedded-postgres",
  ],
  excludedDevPatterns: [
    /(^|\/)node_modules\/(typescript|vitest|eslint|prettier|playwright|storybook)(\/|$)/,
    /(^|\/)\.git(\/|$)/,
    /(^|\/)(\.cache|\.vitest|coverage|test-results|__snapshots__)(\/|$)/,
    /(^|\/)server\/provider-assets(\/|$)/,
    /(^|\/)packages\/paperclip-runner\/runner(\/|$)/,
    /(^|\/)packages\/paperclip-runner\/provider-assets(\/|$)/,
  ],
});

export function shouldExcludeRuntimePath(relativePath, env = process.env) {
  const normalized = relativePath.split(path.sep).join("/");
  const keepHeavy = env.SQUADIA_RUNTIME_KEEP_HEAVY_AGENTS === "1";
  if (!keepHeavy) {
    if (/^node_modules\/\.pnpm\/(opencode-(linux|darwin|win32)-|@github\+copilot-(linux|darwin|win32)-)/.test(normalized)) return true;
  }
  return RUNTIME_ALLOWLIST.excludedDevPatterns.some((pattern) => pattern.test(normalized));
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

export function buildRuntimeManifest(rootDir, metadata = {}, options = {}) {
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Runtime root not found: ${rootDir}`);
  const excludeManifest = "runtime-manifest.json";
  const files = [];
  let totalBytes = 0;
  const walk = (dir, prefix = "") => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (rel === excludeManifest) continue;
      if (options.shouldExclude?.(rel)) continue;
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink()) {
        const target = fs.readlinkSync(abs);
        files.push({ path: rel, type: "symlink", target });
        continue;
      }
      if (stat.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!stat.isFile()) continue;
      files.push({ path: rel, type: "file", size: stat.size, sha256: sha256File(abs) });
      totalBytes += stat.size;
    }
  };
  walk(root);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    schema: RUNTIME_MANIFEST_SCHEMA,
    version: 1,
    createdAt: new Date().toISOString(),
    platform: metadata.platform ?? process.platform,
    arch: metadata.arch ?? process.arch,
    runtimeVersion: metadata.runtimeVersion ?? null,
    nodeVersion: metadata.nodeVersion ?? process.version,
    totalBytes,
    fileCount: files.length,
    files,
  };
}

export function writeRuntimeManifest(rootDir, metadata = {}, options = {}) {
  const manifest = buildRuntimeManifest(rootDir, metadata, options);
  const target = path.join(rootDir, "runtime-manifest.json");
  fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, path: target };
}

export function verifyRuntimeManifest(rootDir, manifest) {
  if (!manifest || manifest.schema !== RUNTIME_MANIFEST_SCHEMA || !Array.isArray(manifest.files)) {
    return { ok: false, errors: ["invalid_manifest_schema"], checked: 0 };
  }
  const errors = [];
  const root = path.resolve(rootDir);
  for (const entry of manifest.files) {
    const normalized = String(entry.path ?? "").replaceAll("\\", "/");
    if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) {
      errors.push(`unsafe_path:${normalized}`);
      continue;
    }
    const abs = path.join(root, normalized);
    if (entry.type === "symlink") {
      try {
        if (fs.readlinkSync(abs) !== entry.target) errors.push(`symlink_mismatch:${normalized}`);
      } catch {
        errors.push(`missing:${normalized}`);
      }
      continue;
    }
    try {
      const stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.size !== entry.size || sha256File(abs) !== entry.sha256) errors.push(`mismatch:${normalized}`);
    } catch {
      errors.push(`missing:${normalized}`);
    }
  }
  return { ok: errors.length === 0, errors: errors.slice(0, 50), checked: manifest.files.length };
}
