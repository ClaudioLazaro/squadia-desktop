/**
 * Runtime packaging mode selector. `bundle` is the default: the pre-bundled
 * server entry (dist-runtime/index.mjs) boots without tsx and ships pruned of
 * dev sources. `mirror` remains available as an explicit fallback that keeps
 * the full workspace mirror (server dist + node_modules) for diagnostics.
 */
export const RUNTIME_PACKAGING_MODES = Object.freeze(["mirror", "bundle"]);

export function resolveRuntimePackagingMode(env = process.env) {
  const raw = String(env.SQUADIA_RUNTIME_PACKAGING ?? "bundle").trim().toLowerCase();
  if (!RUNTIME_PACKAGING_MODES.includes(raw)) {
    throw new Error(`Invalid SQUADIA_RUNTIME_PACKAGING "${raw}". Expected mirror or bundle.`);
  }
  return raw;
}
