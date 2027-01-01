#!/usr/bin/env node
/**
 * CLI: downloads all files from a component offline plan and writes an
 * offline package (files + offline-package.json) usable with offlineUrls.
 * Usage: node scripts/component-offline-pack.mjs --out <dir> --component ffmpeg [--platform linux-x64]
 *        node scripts/component-offline-pack.mjs --out <dir> --all
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { packOfflinePlan } from "./packaging/offline-pack.mjs";

const args = process.argv.slice(2);
let outputDir = null;
const planArgs = [];
for (let index = 0; index < args.length; index += 1) {
  const token = args[index];
  if (token === "--out") {
    outputDir = args[++index] ?? null;
  } else {
    planArgs.push(token);
  }
}
if (!outputDir) {
  console.error("[component-offline-pack] Informe --out <dir>.");
  process.exit(1);
}
if (planArgs.length === 0) {
  console.error("[component-offline-pack] Informe --all ou --component <id>.");
  process.exit(1);
}
const planScript = path.resolve("scripts/component-offline-plan.mjs");
const planResult = spawnSync(process.execPath, [planScript, ...planArgs], { encoding: "utf8" });
if (planResult.status !== 0) {
  console.error(planResult.stderr || "[component-offline-pack] Falha ao gerar plano offline.");
  process.exit(planResult.status ?? 1);
}
let plan;
try {
  plan = JSON.parse(planResult.stdout);
} catch (error) {
  console.error(`[component-offline-pack] Plano JSON inválido: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (Array.isArray(plan.errors) && plan.errors.length > 0) {
  console.error(`[component-offline-pack] Plano contém erros: ${JSON.stringify(plan.errors)}`);
  process.exit(1);
}
try {
  const result = await packOfflinePlan(plan, { outputDir });
  console.log(JSON.stringify({ action: "pack", outputDir: path.resolve(outputDir), manifestPath: result.manifestPath, fileCount: result.files.length, totalBytes: result.totalBytes }));
} catch (error) {
  console.error(`[component-offline-pack] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
