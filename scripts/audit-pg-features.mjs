#!/usr/bin/env node
/**
 * Read-only PostgreSQL feature audit. Classifies PostgreSQL-specific SQL usage
 * across the server, database package and creative plugin to guide the SQLite
 * adapter work. Never writes to the database or source tree.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PG_FEATURE_PATTERNS = Object.freeze({
  jsonb: /\bjsonb\b|::jsonb|jsonb_/gi,
  uuid: /::uuid\b|gen_random_uuid\b|uuid_generate_v\d/gi,
  for_update: /\bFOR\s+(?:UPDATE|NO KEY UPDATE|SHARE|KEY SHARE)\b/gi,
  skip_locked: /\bSKIP\s+LOCKED\b/gi,
  advisory_lock: /pg_(?:try_)?advisory_(?:xact_)?lock|pg_advisory_unlock/gi,
  listen_notify: /pg_notify\(|\bLISTEN\s+[a-zA-Z_"]|\bNOTIFY\s+[a-zA-Z_"]/gi,
  xact_id: /pg_current_xact_id|pg_xact_status|txid_current|pg_current_snapshot|pg_export_snapshot/gi,
  on_conflict: /\bON\s+CONFLICT\b/gi,
  returning: /\bRETURNING\b/gi,
  serial: /\b(?:BIG)?SERIAL\b/gi,
  arrays: /\b(?:text|uuid|jsonb|integer|bigint)\[\]/gi,
  interval: /::interval\b|\bINTERVAL\s+'/gi,
  ilike: /\bILIKE\b/gi,
  regex: /~\*|\bSIMILAR\s+TO\b/gi,
  create_schema: /\bCREATE\s+SCHEMA\b/gi,
  pg_dump_copy: /\bpg_dump\b|\bCOPY\s+\(|\bCOPY\s+[a-zA-Z_]+\s+FROM\b/gi,
  dollar_quote: /\$\$|\$[a-zA-Z_]+\$/g,
});

const DEFAULT_ROOTS = ["paperclip/server/src", "paperclip/packages/db/src", "paperclip/packages/plugins/plugin-squadia-creative-engine/src"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".sql"]);

export function classifyLine(line) {
  const categories = [];
  for (const [category, pattern] of Object.entries(PG_FEATURE_PATTERNS)) {
    pattern.lastIndex = 0;
    if (pattern.test(line)) categories.push(category);
  }
  return categories;
}

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name)) || entry.name.endsWith(".test.ts")) files.push(full);
  }
  return files;
}

export function auditPostgresFeatures(rootDir, roots = DEFAULT_ROOTS) {
  const byCategory = Object.fromEntries(Object.keys(PG_FEATURE_PATTERNS).map((key) => [key, 0]));
  const fileHits = new Map();
  const rootTotals = {};
  let filesScanned = 0;
  let totalHits = 0;
  const scope = { productionFiles: 0, testFiles: 0, productionHits: 0, testHits: 0 };
  for (const relativeRoot of roots) {
    const absoluteRoot = path.join(rootDir, relativeRoot);
    const files = walk(absoluteRoot);
    rootTotals[relativeRoot] = { files: 0, hits: 0 };
    for (const file of files) {
      filesScanned += 1;
      rootTotals[relativeRoot].files += 1;
      const isTest = /(?:__tests__|\.test\.|\.spec\.)/.test(file);
      if (isTest) scope.testFiles += 1; else scope.productionFiles += 1;
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      let hits = 0;
      for (let index = 0; index < lines.length; index += 1) {
        const categories = classifyLine(lines[index]);
        if (categories.length === 0) continue;
        for (const category of categories) {
          byCategory[category] += 1;
          hits += 1;
          totalHits += 1;
        }
      }
      if (hits > 0) {
        const relativeFile = path.relative(rootDir, file).split(path.sep).join("/");
        fileHits.set(relativeFile, hits);
        rootTotals[relativeRoot].hits += hits;
        if (isTest) scope.testHits += hits; else scope.productionHits += hits;
      }
    }
  }
  const topFiles = [...fileHits.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40).map(([file, hits]) => ({ file, hits }));
  return { filesScanned, totalHits, scope, byCategory, byRoot: rootTotals, topFiles };
}

export function renderAuditSummary(result) {
  const rows = Object.entries(result.byCategory).sort((a, b) => b[1] - a[1]).map(([category, count]) => `| ${category} | ${count} |`).join("\n");
  const roots = Object.entries(result.byRoot).map(([root, stats]) => `| ${root} | ${stats.files} | ${stats.hits} |`).join("\n");
  const files = result.topFiles.slice(0, 15).map((entry) => `| ${entry.file} | ${entry.hits} |`).join("\n");
  return `# PostgreSQL feature audit\n\nFiles scanned: ${result.filesScanned} · total classified hits: ${result.totalHits}\n\n| Category | Hits |\n| --- | --- |\n${rows}\n\n| Root | Files | Hits |\n| --- | --- | --- |\n${roots}\n\nTop files:\n\n| File | Hits |\n| --- | --- |\n${files}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let rootArg = ".";
  let outputArg = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") {
      outputArg = args[index + 1] ?? null;
      index += 1;
    } else if (!args[index].startsWith("--")) {
      rootArg = args[index];
    }
  }
  const rootDir = path.resolve(rootArg);
  const result = auditPostgresFeatures(rootDir);
  if (outputArg) {
    const output = path.resolve(outputArg);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify({ generatedAt: "2026-12-31", scope: DEFAULT_ROOTS, ...result }, null, 2)}\n`);
    console.log(`Wrote ${output}`);
  } else {
    console.log(renderAuditSummary(result));
  }
}
