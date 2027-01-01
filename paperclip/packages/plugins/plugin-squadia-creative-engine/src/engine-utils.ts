import type { ArtifactRow, CreativeAssetRow, JsonObject, RuntimeConfig } from "./types.js";
import type { ArtifactWithDelivery } from "./artifact-service.js";

export function textValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function truncateText(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…` : clean;
}

export function assetSummaryLite(asset: CreativeAssetRow): JsonObject {
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    filename: asset.filename,
    contentType: asset.contentType,
    byteSize: asset.byteSize,
    sha256: asset.sha256,
    durationMs: asset.durationMs,
    width: asset.width,
    height: asset.height,
    status: asset.status,
    approved: asset.approved,
    clientId: asset.clientId,
    campaignId: asset.campaignId,
    license: asset.license,
  };
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}
export function asNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(num) ? num : undefined;
}
export function asBool(value: unknown): boolean {
  return value === true;
}
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function extensionFor(format: string): string {
  if (format === "jpeg") return "jpg";
  return format;
}

export function artifactSummary(artifact: ArtifactWithDelivery | ArtifactRow): JsonObject {
  const delivery = "delivery" in artifact ? artifact.delivery : null;
  return {
    id: artifact.id,
    artifactId: artifact.id,
    filename: artifact.filename,
    version: artifact.version,
    contentType: artifact.contentType,
    byteSize: artifact.byteSize,
    sha256: artifact.sha256,
    attachmentId: artifact.attachmentId,
    workProductId: artifact.workProductId,
    reviewState: artifact.reviewState,
    issueId: artifact.issueId,
    ...(delivery ? { attached: delivery.attached, attachmentStatus: delivery.attachmentStatus, attachmentError: delivery.attachmentError } : {}),
    metadata: artifact.metadata,
  };
}

export function parseBrandRecord(raw: Record<string, unknown>): Partial<RuntimeConfig> {
  const config: Partial<RuntimeConfig> = {};
  if (typeof raw.dataDir === "string") config.dataDir = raw.dataDir;
  if (asNumber(raw.concurrency) !== undefined) config.concurrency = asNumber(raw.concurrency);
  if (typeof raw.externalProvidersEnabled === "boolean") config.externalProvidersEnabled = raw.externalProvidersEnabled;
  if (typeof raw.allowPaidProviders === "boolean") config.allowPaidProviders = raw.allowPaidProviders;
  if (asNumber(raw.maxExternalCallsPerJob) !== undefined) config.maxExternalCallsPerJob = asNumber(raw.maxExternalCallsPerJob);
  if (asNumber(raw.maxCostCentsPerJob) !== undefined) config.maxCostCentsPerJob = asNumber(raw.maxCostCentsPerJob);
  if (raw.openaiBaseUrl !== undefined) config.openaiBaseUrl = String(raw.openaiBaseUrl);
  if (raw.openaiApiKey !== undefined) config.openaiApiKey = raw.openaiApiKey as RuntimeConfig["openaiApiKey"];
  if (raw.openaiImageModel !== undefined) config.openaiImageModel = String(raw.openaiImageModel);
  if (raw.openaiTextModel !== undefined) config.openaiTextModel = String(raw.openaiTextModel);
  if (raw.openaiTtsModel !== undefined) config.openaiTtsModel = String(raw.openaiTtsModel);
  if (raw.openaiTtsVoice !== undefined) config.openaiTtsVoice = String(raw.openaiTtsVoice);
  if (raw.openaiSttModel !== undefined) config.openaiSttModel = String(raw.openaiSttModel);
  if (raw.openaiVisionModel !== undefined) config.openaiVisionModel = String(raw.openaiVisionModel);
  if (raw.comfyuiUrl !== undefined) config.comfyuiUrl = String(raw.comfyuiUrl);
  if (raw.comfyuiApiKey !== undefined) config.comfyuiApiKey = raw.comfyuiApiKey as RuntimeConfig["comfyuiApiKey"];
  if (raw.comfyuiWorkflow && typeof raw.comfyuiWorkflow === "object") config.comfyuiWorkflow = raw.comfyuiWorkflow as JsonObject;
  if (raw.comfyuiCheckpoint !== undefined) config.comfyuiCheckpoint = String(raw.comfyuiCheckpoint);
  if (Array.isArray(raw.providers)) {
    const kinds = ["image", "video", "tts", "stt", "vision", "text", "design", "multimodal"];
    const types = ["openai", "comfyui", "gemini", "google", "fal", "replicate", "runway", "canva", "penpot"];
    config.providers = raw.providers
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object" && !Array.isArray(entry)))
      .map((entry) => ({
        id: String(entry.id ?? ""),
        kind: String(entry.kind ?? "") as RuntimeConfig["providers"] extends Array<infer P> ? (P extends { kind: infer K } ? K : never) : never,
        type: types.includes(String(entry.type)) ? String(entry.type) as never : undefined,
        baseUrl: typeof entry.baseUrl === "string" ? entry.baseUrl : undefined,
        secretRef: entry.secretRef as RuntimeConfig["openaiApiKey"],
        secretRefSecondary: entry.secretRefSecondary as RuntimeConfig["openaiApiKey"],
        model: typeof entry.model === "string" ? entry.model : undefined,
        models: entry.models && typeof entry.models === "object" && !Array.isArray(entry.models)
          ? Object.fromEntries(Object.entries(entry.models as Record<string, unknown>).filter(([, value]) => typeof value === "string").map(([key, value]) => [key, String(value)]))
          : undefined,
        fallbackProviderIds: Array.isArray(entry.fallbackProviderIds)
          ? entry.fallbackProviderIds.map((value) => String(value)).filter(Boolean)
          : undefined,
        voice: typeof entry.voice === "string" ? entry.voice : undefined,
        workflow: entry.workflow && typeof entry.workflow === "object" ? entry.workflow as JsonObject : undefined,
        checkpoint: typeof entry.checkpoint === "string" ? entry.checkpoint : undefined,
        enabled: entry.enabled !== false,
        costPerCallCents: asNumber(entry.costPerCallCents),
        timeoutMs: asNumber(entry.timeoutMs),
        capabilities: Array.isArray(entry.capabilities) ? entry.capabilities.filter((v): v is string => typeof v === "string") as never : undefined,
        formats: Array.isArray(entry.formats) ? entry.formats.filter((v): v is string => typeof v === "string") : undefined,
        limits: entry.limits && typeof entry.limits === "object" && !Array.isArray(entry.limits) ? entry.limits as JsonObject : undefined,
        pricingNote: typeof entry.pricingNote === "string" ? entry.pricingNote : undefined,
        extra: entry.extra && typeof entry.extra === "object" && !Array.isArray(entry.extra) ? entry.extra as JsonObject : undefined,
      }))
      .filter((entry) => entry.id && kinds.includes(entry.kind)) as RuntimeConfig["providers"];
  }
  return config;
}
