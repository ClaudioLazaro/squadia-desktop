import type { ResourceKind } from "../../../../../packages/resource-manager/src/index.js";

/** Maps Creative Engine job kinds to shared ResourceManager budgets. */
export function creativeResourceKindForJob(kind: string): ResourceKind {
  if (/^(?:components?\.(?:install|download|update)|download|package\.install)/i.test(kind) || /component.*(?:download|install)/i.test(kind)) return "download";
  if (/^(?:video|render|motion|three|3d|hyperframes|landing.*(?:render|audit|screenshot)|studio.*render)/i.test(kind)) return "render";
  if (/audio|voice|transcri|whisper|tts|subtitle/i.test(kind)) return "audio";
  return "creative";
}
