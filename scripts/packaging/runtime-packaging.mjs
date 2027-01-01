/**
 * Runtime packaging mode selector. `mirror` remains the default and preserves
 * the existing workspace mirror; `bundle` opts into the pre-bundled server
 * entry (dist-runtime/index.mjs) while keeping the same extraction/rollback and
 * manifest guarantees.
 */
export const RUNTIME_PACKAGING_MODES = Object.freeze(["mirror", "bundle"]);

export function resolveRuntimePackagingMode(env = process.env) {
  const raw = String(env.SQUADIA_RUNTIME_PACKAGING ?? "mirror").trim().toLowerCase();
  if (!RUNTIME_PACKAGING_MODES.includes(raw)) {
    throw new Error(`Invalid SQUADIA_RUNTIME_PACKAGING "${raw}". Expected mirror or bundle.`);
  }
  return raw;
}
