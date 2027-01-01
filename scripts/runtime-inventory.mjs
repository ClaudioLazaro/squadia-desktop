#!/usr/bin/env node
/**
 * Read-only inventory of the staged Paperclip runtime archive. Lists the
 * largest files/directories and categories (source maps, type declarations,
 * musl/foreign-platform binaries, dev tooling) to guide installer slimming.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = { archive: "src-tauri/resources/paperclip-runtime.tar.gz", json: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--archive") args.archive = argv[++i];
    else if (argv[i] === "--json") args.json = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const archivePath = path.resolve(args.archive);
  if (!fs.existsSync(archivePath)) throw new Error(`archive not found: ${archivePath}`);
  const listing = spawnSync("tar", ["-tvzf", archivePath], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  if (listing.status !== 0) {
    throw new Error(`tar listing failed: ${listing.stderr || listing.status}`);
  }
  let entries = 0;
  let extractedBytes = 0;
  const topFiles = [];
  const dirBytes = new Map();
  const categories = {
    sourceMapsBytes: 0,
    typeDeclarationsBytes: 0,
    muslBytes: 0,
    devToolingBytes: 0,
    claudeAgentBinaryBytes: 0,
    embeddedPostgresBytes: 0,
  };
  for (const line of listing.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.*)$/.exec(line);
    if (!match) continue;
    const size = Number(match[1]);
    let name = match[2];
    if (line.startsWith("l") || line.startsWith("d") || line.startsWith("h")) {
      continue;
    }
    name = name.replace(/^\.\//, "");
    entries += 1;
    extractedBytes += size;
    topFiles.push({ path: name, bytes: size });
    const segments = name.split("/");
    for (let depth = 1; depth <= Math.min(segments.length, 3); depth += 1) {
      const prefix = segments.slice(0, depth).join("/");
      dirBytes.set(prefix, (dirBytes.get(prefix) ?? 0) + size);
    }
    if (name.endsWith(".map")) categories.sourceMapsBytes += size;
    if (/\.d\.[cm]?ts$/.test(name) || name.endsWith(".tsbuildinfo")) categories.typeDeclarationsBytes += size;
    if (/-musl|linuxmusl/.test(name)) categories.muslBytes += size;
    if (/node_modules\/\.pnpm\/(?:typescript|@typescript\+|@types\+|esbuild|@esbuild\+|rolldown|@rolldown\+|lightningcss|vite@|vitest@|@vitest\+|playwright|@playwright\+|storybook|@storybook\+|eslint|prettier)/.test(name)) {
      categories.devToolingBytes += size;
    }
    if (/claude-agent-sdk-linux-x64\/(?:.*\/)?claude$/.test(name)) categories.claudeAgentBinaryBytes += size;
    if (/@embedded-postgres/.test(name)) categories.embeddedPostgresBytes += size;
  }
  topFiles.sort((a, b) => b.bytes - a.bytes);
  const topDirs = [...dirBytes.entries()]
    .map(([dir, bytes]) => ({ dir, bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  const report = {
    schema: "squadia.runtime-inventory.v1",
    capturedAt: new Date().toISOString(),
    archive: path.relative(process.cwd(), archivePath),
    archiveBytes: fs.statSync(archivePath).size,
    entries,
    extractedBytes,
    categories,
    topDirs: topDirs.filter((entry) => entry.dir.split("/").length <= 2).slice(0, 20),
    topFiles: topFiles.slice(0, 40),
  };
  if (args.json) {
    fs.mkdirSync(path.dirname(path.resolve(args.json)), { recursive: true });
    fs.writeFileSync(path.resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify({
    archiveBytes: report.archiveBytes,
    entries: report.entries,
    extractedBytes: report.extractedBytes,
    categories: report.categories,
    topFiles: report.topFiles.slice(0, 12),
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
