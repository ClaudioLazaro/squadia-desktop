/**
 * Logical capability packs over the existing component catalog. Packs are a
 * presentation/planning layer: every download still uses ComponentManager's
 * SHA-256 catalog, explicit authorization and per-platform checks.
 */
export interface ComponentPackDefinition {
  id: string;
  title: string;
  description: string;
  optional: boolean;
  componentIds: readonly string[];
  capability: string;
}

export const COMPONENT_PACKS: readonly ComponentPackDefinition[] = Object.freeze([
  { id: "core", title: "Core Pack", description: "Aplicação, agentes, UI, banco e artefatos básicos.", optional: false, componentIds: [], capability: "agency_core" },
  { id: "ai-providers", title: "AI Providers Pack", description: "Provedores externos configurados pelo usuário; sem download embutido.", optional: true, componentIds: [], capability: "external_ai" },
  { id: "image", title: "Image Pack", description: "Renderização local de imagens (Skia/Sharp/Resvg) já incluída no core.", optional: false, componentIds: [], capability: "image_generation_and_editing" },
  { id: "video", title: "Video Pack", description: "Codificação/mux de vídeo com FFmpeg/FFprobe (LGPL).", optional: true, componentIds: ["ffmpeg"], capability: "video_production" },
  { id: "audio", title: "Audio Pack", description: "Voz, transcrição e modelos de áudio locais sob demanda.", optional: true, componentIds: ["piper", "whisper", "whisper-model-tiny", "whisper-model-base", "piper-voice-pt-br-faber-medium", "piper-voice-en-us-lessac-medium", "piper-voice-es-es-davefx-medium"], capability: "audio_production" },
  { id: "motion", title: "Motion Pack", description: "Composição HTML/CSS/JS/GSAP com HyperFrames/Chromium.", optional: true, componentIds: ["hyperframes"], capability: "motion_graphics" },
  { id: "3d", title: "3D Pack", description: "Render 3D headless com Blender 4.2 LTS.", optional: true, componentIds: ["blender"], capability: "blender_3d" },
  { id: "browser-automation", title: "Browser Automation Pack", description: "Automação/verificação em navegador via HyperFrames headless.", optional: true, componentIds: ["hyperframes"], capability: "browser_automation" },
  { id: "local-ai", title: "Local AI Pack", description: "Geração local opcional com ComfyUI.", optional: true, componentIds: ["comfyui"], capability: "local_diffusion" },
  { id: "video-analysis", title: "Video Analysis Pack", description: "Análise audiovisual local com ReaVideo/Python/ONNX.", optional: true, componentIds: ["reavideo"], capability: "video_analysis" },
  { id: "landing-page", title: "Landing Page Pack", description: "Landing pages, previews e auditoria; Chromium do sistema quando disponível.", optional: false, componentIds: [], capability: "landing_page_builder" },
]);

export interface ComponentPackStatus {
  id: string;
  title: string;
  description: string;
  optional: boolean;
  capability: string;
  componentIds: readonly string[];
  installed: boolean;
  missingComponentIds: string[];
  platformUnsupportedComponentIds: string[];
  approxBytes: number;
  requiresAuthorization: boolean;
}

export function packStatusFromComponents(
  statuses: ReadonlyArray<{
    id: string;
    installed?: boolean;
    platformSupported?: boolean;
    approxBytes?: number;
    requiresAuthorization?: boolean;
  }>,
): ComponentPackStatus[] {
  const byId = new Map(statuses.map((status) => [status.id, status]));
  return COMPONENT_PACKS.map((pack) => {
    const entries = pack.componentIds.map((id) => byId.get(id)).filter(Boolean) as typeof statuses;
    const missing = pack.componentIds.filter((id) => !byId.get(id)?.installed);
    const unsupported = entries.filter((entry) => entry.platformSupported === false).map((entry) => entry.id);
    return {
      id: pack.id,
      title: pack.title,
      description: pack.description,
      optional: pack.optional,
      capability: pack.capability,
      componentIds: pack.componentIds,
      installed: missing.length === 0,
      missingComponentIds: missing,
      platformUnsupportedComponentIds: unsupported,
      approxBytes: entries.reduce((sum, entry) => sum + (entry.installed ? 0 : Number(entry.approxBytes ?? 0)), 0),
      requiresAuthorization: entries.some((entry) => entry.requiresAuthorization !== false && entry.installed !== true),
    };
  });
}
