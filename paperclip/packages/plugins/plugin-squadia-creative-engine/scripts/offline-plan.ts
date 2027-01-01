/**
 * CLI: prints the offline download plan for Creative Engine components.
 * Read-only: does not download or write component files.
 * Usage: tsx scripts/offline-plan.ts --all
 *        tsx scripts/offline-plan.ts --component ffmpeg --component hyperframes
 *        tsx scripts/offline-plan.ts --platform linux-x64 --all
 */
import os from "node:os";
import path from "node:path";
import { COMPONENT_CATALOG, ComponentManager, resolvePlatformKey, type PlatformKey } from "../src/components.js";
import { layoutFor } from "../src/paths.js";

const PLATFORMS: readonly PlatformKey[] = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"];

const args = process.argv.slice(2);
let platform: PlatformKey | null = resolvePlatformKey();
const components: string[] = [];
let all = false;
let pretty = true;
for (let index = 0; index < args.length; index += 1) {
  const token = args[index]!;
  if (token === "--all") all = true;
  else if (token === "--compact") pretty = false;
  else if (token === "--component") {
    const value = args[++index];
    if (!value) throw new Error("--component requer um id.");
    components.push(value);
  } else if (token === "--platform") {
    const value = args[++index] as PlatformKey | undefined;
    if (!value || !PLATFORMS.includes(value)) throw new Error(`Plataforma inválida. Use: ${PLATFORMS.join(", ")}`);
    platform = value;
  } else {
    throw new Error(`Argumento desconhecido: ${token}`);
  }
}
if (!all && components.length === 0) {
  throw new Error("Informe --all ou --component <id>. Ex.: --component ffmpeg --platform linux-x64");
}
const manager = new ComponentManager({
  layout: layoutFor(path.join(os.tmpdir(), "squadia-offline-plan")),
  platform,
  autoInstallEssential: false,
  catalog: COMPONENT_CATALOG,
});
const ids = all ? COMPONENT_CATALOG.map((entry) => entry.id) : components;
const plans = [];
const errors = [];
for (const id of ids) {
  try {
    plans.push(manager.offlinePlan(id));
  } catch (error) {
    errors.push({ componentId: id, error: error instanceof Error ? error.message : String(error) });
  }
}
const output = { schema: "squadia.component-offline-plan.v1", platform, generatedAt: new Date().toISOString(), components: plans, errors };
process.stdout.write(`${pretty ? JSON.stringify(output, null, 2) : JSON.stringify(output)}\n`);
if (errors.length > 0 && plans.length === 0) process.exitCode = 1;
