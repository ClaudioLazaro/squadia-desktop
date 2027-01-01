#!/usr/bin/env node
/**
 * Wrapper: runs the Creative Engine offline plan generator with Paperclip's
 * tsx loader and prints JSON to stdout. Read-only.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const tsx = path.resolve("paperclip/server/node_modules/tsx/dist/cli.mjs");
const entry = path.resolve("paperclip/packages/plugins/plugin-squadia-creative-engine/scripts/offline-plan.ts");
if (!fs.existsSync(tsx)) {
  console.error("[component-offline-plan] tsx não encontrado em paperclip/server/node_modules; instale as dependências do Paperclip.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [tsx, entry, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(result.status ?? 1);
