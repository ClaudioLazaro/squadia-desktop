#!/usr/bin/env node
/**
 * Stages the self-contained Paperclip runtime + Node.js binary that the release
 * build embeds as Tauri resources (see `scripts/build-release.mjs`).
 *
 * Output layout:
 *   src-tauri/resources/paperclip-runtime.tar.gz   mirror of the Paperclip workspace
 *     node_modules/                                pnpm layout (symlinks + .pnpm store)
 *     server/                                      dist, ui-dist, node_modules
 *     packages/                                    workspace packages (sources for tsx)
 *   src-tauri/resources/node[.exe]                 Node.js binary copied from the build host
 *
 * A workspace mirror (instead of `pnpm deploy`) is used because Paperclip
 * workspace packages export `./src/*.ts` and the compiled server resolves some
 * vendored modules through `../../../../packages/...` relative paths.
 *
 * The mirror is archived as a single .tar.gz because Tauri resource copying
 * skips symlinks (which the pnpm layout depends on) and AppImage's linuxdeploy
 * tries to scan/deploy every ELF file inside resources. The Rust shell extracts
 * the archive on first boot into `<app_data_dir>/runtime/paperclip`.
 *
 * Usage:
 *   node scripts/prepare-sidecar.mjs [--skip-build] [--keep-heavy-agents] [--keep-unpacked]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRuntimePackagingMode } from "./packaging/runtime-packaging.mjs";
import { writeRuntimeManifest } from "./packaging/runtime-manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PAPERCLIP_DIR = path.join(ROOT, "paperclip");
const RESOURCES_DIR = path.join(ROOT, "src-tauri", "resources");
const TARGET_DIR = path.join(RESOURCES_DIR, "paperclip");
const ARCHIVE_NAME = "paperclip-runtime.tar.gz";

const LARGE_BINARY_BYTES = 20 * 1024 * 1024;

function run(command, args, options = {}) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  // pnpm/npx/npm are .cmd shims on Windows; spawnSync needs the shell to resolve them.
  const needsShell = process.platform === "win32" && /^(pnpm|npx|npm)(\.cmd)?$/i.test(command);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    ...options,
    ...(needsShell ? { shell: true } : {}),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

/**
 * Frees ~2 GB by removing agent runtimes SquadIA never launches (the bundle
 * uses the `claude_local` adapter only). JavaScript wrappers stay in place so
 * static imports from the vendored runner keep resolving.
 */
const DEV_ONLY_PACKAGE_RE = /^(?:@types\+|@typescript\+|@esbuild\+|@rolldown\+|@rollup\+|@vitest\+|@playwright\+|@storybook\+|@tailwindcss\+|@vitejs\+|typescript@|esbuild@|rolldown@|rollup@|vite@|vitest@|tsx@|eslint|prettier|playwright|storybook|tailwindcss@|postcss@|sass@|less@|webpack@)/;

/** Build/type-only packages never imported by the bundled runtime. */
export function shouldPruneDevPackageName(name) {
  return DEV_ONLY_PACKAGE_RE.test(name);
}

export function shouldPrunePackageName(name, platform, arch) {
  // Platform-specific binary packages for other agents.
  if (/^opencode-(linux|darwin|win32)-/.test(name)) return true;
  if (/^@github\+copilot-(linux|darwin|win32)-/.test(name)) return true;
  if (shouldPruneDevPackageName(name)) return true;

  const claudeBinary = /^@anthropic-ai\+claude-agent-sdk-(linux|darwin|win32)-([a-z0-9_]+?)(-musl)?@/.exec(name);
  if (claudeBinary) {
    const [, pkgPlatform, pkgArch, musl] = claudeBinary;
    if (pkgPlatform !== platform) return true;
    if (platform === "linux" && musl) return true;
    if (pkgArch !== arch) return true;
    return false;
  }
  // Generic native binary packages (canvas/sharp/lightningcss/rolldown/etc.):
  // prune binaries for another OS/arch and musl builds on glibc desktops.
  const nativeBinary = /-(linux|darwin|win32)(musl)?-(x64|arm64|ia32|arm)(-musl)?@/.exec(name);
  if (nativeBinary) {
    const [, pkgPlatform, muslBefore, pkgArch, muslAfter] = nativeBinary;
    if (pkgPlatform !== platform) return true;
    if (pkgArch !== arch) return true;
    if (pkgPlatform === "linux" && (muslBefore || muslAfter)) return true;
  }
  return false;
}

/** True when a large file inside a kept package is a bundled agent executable. */
export function shouldPruneLargeFile(relativePath) {
  const normalized = relativePath.split(path.sep).join("/");
  return /(^|\/)(vendor|bin)\//.test(normalized);
}

function directorySize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
    } else if (stat.isFile()) {
      total += stat.size;
    }
  }
  return total;
}

function removeLargeFiles(dir, minBytes, matchRelative) {
  let freed = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
    } else if (stat.isFile() && stat.size >= minBytes) {
      const rel = path.relative(dir, current);
      if (matchRelative(rel)) {
        freed += stat.size;
        fs.rmSync(current, { force: true });
      }
    }
  }
  return freed;
}

/** Removes symlinks whose target was pruned, so bundlers never see dangling paths. */
export function removeDanglingSymlinks(dir) {
  let removed = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      if (!fs.existsSync(current)) {
        fs.unlinkSync(current);
        removed += 1;
      }
      continue;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
    }
  }
  return removed;
}

export function pruneMirror(stageDir, { platform = process.platform, arch = process.arch } = {}) {
  const pnpmDir = path.join(stageDir, "node_modules", ".pnpm");
  if (!fs.existsSync(pnpmDir)) return { removed: [], bytesFreed: 0, danglingLinks: 0 };
  const removed = [];
  let bytesFreed = 0;
  for (const entry of fs.readdirSync(pnpmDir)) {
    const full = path.join(pnpmDir, entry);
    if (shouldPrunePackageName(entry, platform, arch)) {
      bytesFreed += directorySize(full);
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(entry);
      continue;
    }
    // Bundled executables (codex / opencode / acpx) inside JS wrapper packages.
    bytesFreed += removeLargeFiles(full, LARGE_BINARY_BYTES, shouldPruneLargeFile);
  }
  const danglingLinks = removeDanglingSymlinks(stageDir);
  return { removed, bytesFreed, danglingLinks };
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function copyNodeBinary() {
  const source = process.env.SQUADIA_NODE_BIN || process.execPath;
  const destName = process.platform === "win32" ? "node.exe" : "node";
  const dest = path.join(RESOURCES_DIR, destName);
  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  fs.copyFileSync(source, dest);
  if (process.platform !== "win32") fs.chmodSync(dest, 0o755);
  console.log(`Node.js runtime: ${source} → ${dest}`);
}

/**
 * Mirrors a tree with hardlinks for files and recreated symlinks/junctions, so
 * staging stays fast and tar sees one copy of each inode. fs.cpSync dereferences
 * pnpm junctions on Windows, duplicating node_modules into a multi-GB archive.
 */
/**
 * Removes development-only trees/source maps from a staged mirror when the
 * pre-bundled server entry (dist-runtime) is used. Runtime entrypoints,
 * migrations, UI dist and native assets are preserved.
 */
export function pruneBundleMirror(stageDir) {
  const removed = [];
  let bytesFreed = 0;
  const removePath = (target) => {
    if (!fs.existsSync(target)) return;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(target);
      removed.push(path.relative(stageDir, target));
    } else if (stat.isDirectory()) {
      const size = directorySize(target);
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(path.relative(stageDir, target));
      bytesFreed += size;
    } else if (stat.isFile()) {
      bytesFreed += stat.size;
      fs.rmSync(target, { force: true });
      removed.push(path.relative(stageDir, target));
    }
  };
  const directorySize = (dir) => {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) total += directorySize(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
    return total;
  };
  const walkArtifacts = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walkArtifacts(full);
      else if (
        entry.isFile()
        && (entry.name.endsWith(".map")
          || entry.name.endsWith(".d.ts")
          || entry.name.endsWith(".d.mts")
          || entry.name.endsWith(".d.cts")
          || entry.name.endsWith(".tsbuildinfo")
          || entry.name === ".env"
          || entry.name.startsWith(".env.")
          || entry.name === ".npmrc")
      ) {
        removePath(full);
      }
    }
  };
  removePath(path.join(stageDir, "server", "src"));
  removePath(path.join(stageDir, "server", "scripts"));
  removePath(path.join(stageDir, "server", "provider-assets"));
  removePath(path.join(stageDir, "node_modules", ".cache"));
  // Runtime boot never uses the tsx loader: bundle entry is plain ESM and the
  // dist fallback runs on plain Node. Drop tsx and its store entries entirely.
  removePath(path.join(stageDir, "server", "node_modules", "tsx"));
  removePath(path.join(stageDir, "node_modules", "tsx"));
  removePath(path.join(stageDir, "node_modules", ".pnpm", "node_modules", "tsx"));
  const pnpmDir = path.join(stageDir, "node_modules", ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (/^tsx@/.test(entry) || shouldPruneDevPackageName(entry) || shouldPrunePackageName(entry, process.platform, process.arch)) {
        removePath(path.join(pnpmDir, entry));
      }
    }
  }
  // Source maps and type declarations are never loaded at runtime and make
  // the installer needlessly large (mermaid, googleapis, plugin UIs, etc.).
  walkArtifacts(stageDir);
  const danglingLinks = removeDanglingSymlinks(stageDir);
  return { removed, bytesFreed, danglingLinks };
}

export function hardlinkOrCopyTree(source, dest, { filter } = {}) {
  const copyDir = (srcDir, dstDir) => {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir)) {
      const src = path.join(srcDir, entry);
      if (filter && !filter(src)) continue;
      const dst = path.join(dstDir, entry);
      let linkTarget = null;
      try {
        linkTarget = fs.readlinkSync(src);
      } catch {
        // Not a symlink/junction.
      }
      if (linkTarget !== null) {
        try {
          if (process.platform === "win32") {
            let isDirectory = false;
            try { isDirectory = fs.statSync(src).isDirectory(); } catch { /* dangling link */ }
            let target = linkTarget.replace(/^\\\\\?\\/, "");
            if (isDirectory && !path.isAbsolute(target)) target = path.resolve(path.dirname(src), target);
            fs.symlinkSync(target, dst, isDirectory ? "junction" : "file");
          } else {
            fs.symlinkSync(linkTarget, dst);
          }
        } catch {
          let stat;
          try { stat = fs.statSync(src); } catch { continue; }
          if (stat.isDirectory()) copyDir(src, dst);
          else fs.copyFileSync(src, dst);
        }
        continue;
      }
      const stat = fs.lstatSync(src);
      if (stat.isDirectory()) copyDir(src, dst);
      else if (stat.isFile()) {
        try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
      }
    }
  };
  copyDir(source, dest);
}

/**
 * Stages the repository-root shared @squadia/* packages inside the runtime
 * mirror and re-points the pnpm workspace symlinks copied from paperclip/ so
 * they resolve to the staged copy inside the extracted archive.
 */
export function stageSharedSquadiaPackages(stageDir, rootDir = ROOT) {
  const source = path.join(rootDir, "packages");
  if (!fs.existsSync(source)) return { staged: 0, rewired: 0 };
  const dest = path.join(stageDir, "packages", "squadia");
  fs.rmSync(dest, { recursive: true, force: true });
  hardlinkOrCopyTree(source, dest);
  const packageNames = new Set(
    fs.readdirSync(dest, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  );
  let rewired = 0;
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (path.basename(dir) === "@squadia" && packageNames.has(entry.name)) {
          const target = path.relative(dir, path.join(dest, entry.name)).split(path.sep).join("/");
          let current = null;
          try { current = fs.readlinkSync(full); } catch { /* unreadable link */ }
          if (current !== target) {
            fs.unlinkSync(full);
            fs.symlinkSync(target, full, process.platform === "win32" ? "junction" : "dir");
            rewired += 1;
          }
        }
        continue;
      }
      if (entry.isDirectory()) visit(full);
    }
  };
  visit(stageDir);
  return { staged: packageNames.size, rewired };
}

function stageWorkspaceMirror() {
  fs.mkdirSync(TARGET_DIR, { recursive: true });

  hardlinkOrCopyTree(path.join(PAPERCLIP_DIR, "node_modules"), path.join(TARGET_DIR, "node_modules"));
  for (const file of ["package.json", "pnpm-workspace.yaml"]) {
    fs.copyFileSync(path.join(PAPERCLIP_DIR, file), path.join(TARGET_DIR, file));
  }

  hardlinkOrCopyTree(path.join(PAPERCLIP_DIR, "server"), path.join(TARGET_DIR, "server"));
  // Copilot CLI assets (327 MB) are only used by the copilot adapter.
  fs.rmSync(path.join(TARGET_DIR, "server", "provider-assets"), { recursive: true, force: true });

  // Repo-root assets resolved at runtime (bundled skills catalog used by the
  // company import and access routes).
  for (const dir of ["skills", "skills-releases"]) {
    const source = path.join(PAPERCLIP_DIR, dir);
    if (fs.existsSync(source)) {
      hardlinkOrCopyTree(source, path.join(TARGET_DIR, dir));
    }
  }

  const packagesDir = path.join(PAPERCLIP_DIR, "packages");
  hardlinkOrCopyTree(packagesDir, path.join(TARGET_DIR, "packages"), {
    filter: (src) => {
      if (!src.startsWith(packagesDir)) return true;
      const rel = path.relative(packagesDir, src).split(path.sep).join("/");
      if (rel.startsWith("paperclip-runner/runner")) return false;
      if (rel.startsWith("paperclip-runner/provider-assets")) return false;
      return true;
    },
  });
  stageSharedSquadiaPackages(TARGET_DIR, ROOT);
}

export function packRuntimeInvocation(stageDir, archivePath) {
  // Relative arguments avoid GNU tar treating a Windows drive letter
  // (D:\...) as a remote host:path destination.
  const cwd = path.dirname(archivePath);
  const archiveName = path.basename(archivePath);
  const stageRelative = (path.relative(cwd, stageDir) || ".").split(path.sep).join("/");
  return { cwd, args: ["-czf", archiveName, "-C", stageRelative, "."] };
}

export function packRuntime(stageDir, archivePath) {
  fs.rmSync(archivePath, { force: true });
  const { cwd, args } = packRuntimeInvocation(stageDir, archivePath);
  const result = spawnSync("tar", args, { stdio: "inherit", cwd });
  if (result.error) {
    throw new Error(
      `Falha ao executar tar para criar o runtime (${result.error.message}). O comando tar precisa estar disponível no sistema.`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      "Falha ao criar o arquivo do runtime com `tar -czf` (o comando tar precisa estar disponível).",
    );
  }
}

/**
 * Builds the workspace packages the server and plugins import from `dist`
 * before compiling them. A fresh CI checkout has no `packages/plugins/sdk/dist`
 * or `packages/shared/dist`, so building `@paperclipai/server` alone fails on
 * `@paperclipai/plugin-sdk` types; the SDK script compiles shared + plugin-sdk
 * in dependency order and reuses certified output when nothing changed.
 */
export function paperclipBuildSteps(paperclipDir, { skipBuild = false } = {}) {
  const steps = [{
    command: "pnpm",
    args: ["--dir", paperclipDir, "--filter", "@paperclipai/plugin-sdk", "ensure-build-deps"],
    options: { cwd: paperclipDir },
  }];
  if (!skipBuild) {
    steps.push(
      {
        command: "pnpm",
        args: ["--dir", paperclipDir, "--filter", "@paperclipai/server", "run", "prepare:ui-dist"],
        options: {},
      },
      {
        command: "pnpm",
        args: ["--dir", paperclipDir, "--filter", "@paperclipai/server", "run", "build"],
        options: { cwd: paperclipDir },
      },
    );
  }
  return steps;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const skipBuild = args.has("--skip-build");
  const keepHeavyAgents = args.has("--keep-heavy-agents");
  const keepUnpacked = args.has("--keep-unpacked");
  const packagingMode = resolveRuntimePackagingMode(process.env);

  for (const step of paperclipBuildSteps(PAPERCLIP_DIR, { skipBuild })) {
    run(step.command, step.args, step.options);
  }
  if (skipBuild && !fs.existsSync(path.join(PAPERCLIP_DIR, "server", "dist", "index.js"))) {
    throw new Error("paperclip/server/dist/index.js not found; run without --skip-build first.");
  }

  // SquadIA plugins ship compiled (dist/ is gitignored), so always build them
  // before mirroring packages/ into the runtime archive.
  run("pnpm", [
    "--dir",
    PAPERCLIP_DIR,
    "--filter",
    "@paperclipai/plugin-squadia-stack",
    "--filter",
    "@paperclipai/plugin-squadia-creative-engine",
    "build",
  ]);

  if (packagingMode === "bundle") {
    run("pnpm", ["--dir", PAPERCLIP_DIR, "--filter", "@paperclipai/server", "run", "build:runtime"]);
  }

  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  fs.rmSync(TARGET_DIR, { recursive: true, force: true });
  stageWorkspaceMirror();
  console.log(`Runtime packaging mode: ${packagingMode}.`);

  if (!keepHeavyAgents) {
    const { removed, bytesFreed, danglingLinks } = pruneMirror(TARGET_DIR);
    console.log(
      `Pruned ${removed.length} binary package(s), large bundled agent executables and ${danglingLinks} dangling symlink(s), freeing ${formatMb(bytesFreed)}.`,
    );
  }

  if (packagingMode === "bundle") {
    const { removed, bytesFreed } = pruneBundleMirror(TARGET_DIR);
    console.log(`Bundle mirror pruned ${removed.length} dev path(s), freeing ${formatMb(bytesFreed)}.`);
  }

  copyNodeBinary();

  if (process.env.SQUADIA_RUNTIME_MANIFEST === "1") {
    const { manifest } = writeRuntimeManifest(TARGET_DIR, {
      platform: process.platform,
      arch: process.arch,
      runtimeVersion: process.env.SQUADIA_APP_VERSION ?? null,
      nodeVersion: process.version,
      packagingMode,
    }, { shouldExclude: (rel) => rel === "runtime-manifest.json" || /(^|\/)node_modules\/(typescript|vitest|eslint|prettier|playwright|storybook)(\/|$)/.test(rel) });
    console.log(`Runtime manifest: ${manifest.fileCount} files, ${formatMb(manifest.totalBytes)} (opt-in SQUADIA_RUNTIME_MANIFEST=1).`);
  }

  const archivePath = path.join(RESOURCES_DIR, ARCHIVE_NAME);
  console.log("\nCompactando runtime (tar.gz)...");
  packRuntime(TARGET_DIR, archivePath);

  if (!keepUnpacked) {
    fs.rmSync(TARGET_DIR, { recursive: true, force: true });
  }

  console.log(`Runtime archive: ${archivePath} (${formatMb(fs.statSync(archivePath).size)}).`);
  console.log(`Node.js runtime copied to ${RESOURCES_DIR}.`);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`\n[prepare-sidecar] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
