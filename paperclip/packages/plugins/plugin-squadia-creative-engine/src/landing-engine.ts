/**
 * Landing Page Intelligence & Website Builder (fb28) — extracted from
 * engine.ts as a lazily loaded subsystem. The class only talks to the engine
 * through LandingEngineHost so the central engine module does not evaluate
 * landing rendering/auditing/publishing modules at startup.
 */
import sharp from "sharp";
import { copyFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  defaultStudioTemplate,
  editStudioLayers,
  normalizeStudioDocument,
  renderStudioFrame,
  renderStudioVideo,
  studioDocumentSummary,
  studioFromOtio,
  studioToOtio,
  type StudioAssetResolver,
  type StudioDocument,
  type StudioLayerAction,
  type StudioProjectKind,
  type StudioSourceRef,
} from "./studio.js";
import { zipSync } from "fflate";
import { getBrandKit, setBrandKit } from "./brand.js";
import {
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_WAIT_MS,
  MAX_WAIT_MS,
  PLUGIN_VERSION,
  TERMINAL_JOB_STATUSES,
  TOOLS,
  type JobStatus,
} from "./constants.js";
import { CreativeError, errorMessageOf, serializeError } from "./errors.js";
import { artifactSummary, asArray, asBool, asNumber, asRecord, asString, assetSummaryLite, extensionFor, parseBrandRecord, textValue, truncateText } from "./engine-utils.js";
import { JobQueue, type JobExecutionContext } from "./job-queue.js";
import { ensureLayout, layoutFor, newId, nowIso, resolveDataDir, safeSegment, sanitizeFilename, sha256Hex, slugFromFilename, type DataLayout } from "./paths.js";
import {
  applyHyperframesEdits,
  assertHyperframesSecurity,
  buildHyperframesProject,
  exportHyperframesProjectBundle,
  HYPERFRAMES_CURATED_REGISTRY,
  HYPERFRAMES_SCHEMA,
  HYPERFRAMES_TIMELINE_SCHEMA,
  HYPERFRAMES_VERSION,
  hyperframesRuntimeEnv,
  hyperframesTimelineToOtio,
  materializeHyperframesProject,
  normalizeHyperframesDocument,
  normalizeHyperframesTimeline,
  parseHyperframesProgressLine,
  parseHyperframesInstruction,
  parseJsonOutput,
  sanitizeRegistryItemHtml,
  scanHyperframesSecurity,
  type HyperframesAssetRef,
  type HyperframesDocument,
  type HyperframesEditOperation,
  type HyperframesRuntime,
  type HyperframesSceneSpec,
  type HyperframesTimeline,
} from "./hyperframes.js";
import {
  applyThreeEdits,
  assertThreeSecurity,
  buildThreeCompositionHtml,
  buildThreeEffectsPreset,
  buildThreeLightingPreset,
  buildThreeScene,
  exportThreeEditableBundle,
  exportThreeSceneJson,
  hashThreeScene,
  normalizeThreeScene,
  parseThreeInstruction,
  parseThreeModelMetadata,
  resolveThreePalette,
  scanThreeSecurity,
  summarizeThreeScene,
  THREE_EFFECT_PRESETS,
  THREE_GSAP_ASSET,
  THREE_INTEROP_LIMITATIONS,
  THREE_LIGHTING_PRESETS,
  THREE_RUNTIME_ASSET,
  THREE_RUNTIME_FILE,
  THREE_RUNTIME_VERSION,
  THREE_SCENE_SCHEMA,
  THREE_SECURITY_LIMITS,
  THREE_TEMPLATES,
  THREE_VALIDATION_SCHEMA,
  injectThreePreviewAssets,
  type ThreeAssetRef,
  type ThreeAssetsDataMap,
  type ThreeBuildInput,
  type ThreeSceneDocument,
} from "./three.js";
import { bundledFontDir } from "./fonts.js";
import { normalizeHexColor, renderSvgToPng } from "./svg.js";
import {
  LANDING_SCHEMA,
  LANDING_PROJECT_SCHEMA,
  LANDING_AB_SCHEMA,
  LANDING_REFERENCE_SCHEMA,
  LANDING_ARCHETYPES,
  createLandingDocument,
  normalizeLandingDocument,
  summarizeLandingDocument,
  applyLandingEdits,
  parseLandingInstruction,
  evaluateAbTest,
  buildLandingReferenceAnalysis,
  buildLandingAssetPlans,
  landingExportJson,
  scanLandingSecurity,
  assertLandingSecurity,
  landingRec as lrec,
  landingArr as larr,
  landingStr as lstr,
  landingFirstStr as lfirst,
  landingNum as lnum,
  landingStringList as llist,
  landingSlug,
  hashLandingDocument,
  LANDING_SECURITY_LIMITS,
  type LandingDocument,
  type LandingSection,
  type LandingForm,
  type LandingAssetRef,
  type LandingAbTest,
} from "./landing.js";
import {
  renderLandingSite, missingLandingDestinations,
  renderLandingCss,
  renderLandingJs,
  landingUsedFontFiles,
  landingUsesThreeRuntime,
  buildLandingReactProjectFiles,
  buildLandingAstroProjectFiles,
  buildLandingSourceReadme,
  buildLandingNotice,
  safeJsonForScript as landingSafeJsonForScript,
  landingUiStrings,
  type LandingRenderOptions,
} from "./landing-render.js";
import {
  auditLandingStatic,
  buildBrowserAuditChecks,
  buildVisualAuditChecks,
  buildFormFunctionalChecks,
  buildAuditReport,
  optimizeLandingDocument,
  analyzeLandingScreenshot,
  LANDING_BROWSER_AUDIT_SCRIPT,
  LANDING_FORM_TEST_SCRIPT,
  type LandingAuditCheck,
  type LandingBrowserMetrics,
  type LandingScreenshotMetrics,
} from "./landing-quality.js";
import {
  publishToExternalAdapter,
  normalizeAdapterName,
  type LandingPublishFile,
  type LandingPublishAdapter,
} from "./landing-publish.js";
import { pickSourceInput, resolveSource, type SourceRefInput } from "./source-resolver.js";
import { ArtifactService } from "./artifact-service.js";
import { AssetLibraryService } from "./asset-library.js";
import { CreativeMemoryService } from "./creative-memory.js";
import { ComponentManager } from "./components.js";

import type {
  ArtDirectionRow,
  ArtifactRow,
  BrandKit,
  CreativeAssetRow,
  CreativeDb,
  HostBridge,
  JsonObject,
  JobRow,
  MediaOperation,
  ProductionRunRow,
  RuntimeConfig,
  StudioProjectRow,
  TemplateRow,
  VideoAnalysisRow,
} from "./types.js";
import type { CreativeEngine } from "./engine.js";

export type LandingEngineHost = Pick<
  CreativeEngine,
  | "host"
  | "db"
  | "layout"
  | "artifacts"
  | "assets"
  | "memory"
  | "components"
  | "logger"
  | "buildVisionContext"
  | "ensureThreeRuntimeFiles"
  | "enqueueAndWait"
  | "jobParams"
  | "loadConfig"
  | "loadRuntimePuppeteer"
  | "loadStudioProject"
  | "persistStudioProjectRow"
  | "requireHyperframesRuntime"
  | "resolveIssueId"
  | "resolveSourceFor"
  | "studioProjectPayload"
>;

interface RunCtxLike {
  companyId: string;
  agentId?: string;
  runId?: string;
  projectId?: string;
}

export class LandingEngineService {
  constructor(private readonly engine: LandingEngineHost) {}

  // Landing Page Intelligence & Website Builder (fb28)
  // -------------------------------------------------------------------------

  private landingEditorUrl(projectId: string): string {
    return `/studio?project=${encodeURIComponent(projectId)}&tab=landing`;
  }

  private landingPreviewUrl(projectId: string, companyId: string): string {
    return `/api/squadia/creative/landing/projects/${projectId}/view/${companyId}/index.html`;
  }

  private landingPreviewFiles(doc: LandingDocument): { html: string; css: string; js: string } {
    const rendered = renderLandingSite(doc, { preview: true, assetsDataMode: "placeholder" });
    return { html: rendered.html, css: rendered.css, js: rendered.js };
  }

  private async loadLandingProject(companyId: string, params: Record<string, unknown>): Promise<{ row: StudioProjectRow; doc: LandingDocument; studioDoc: StudioDocument; metaLanding: Record<string, unknown> }> {
    const row = await this.engine.loadStudioProject(companyId, params);
    const studioDoc = normalizeStudioDocument(row.document);
    const metaLanding = lrec(lrec(studioDoc.metadata).landing);
    const rawDoc = metaLanding.document;
    if (!rawDoc || typeof rawDoc !== "object" || lrec(rawDoc).schema !== LANDING_SCHEMA) {
      throw new CreativeError("landing_project_required", `O projeto ${row.id} não é uma landing page (metadata.landing.document ausente/inválido).`);
    }
    const clientFilter = lstr(params.clientId);
    const campaignFilter = lstr(params.campaignId);
    if (row.clientId && clientFilter && row.clientId !== clientFilter) throw new CreativeError("landing_cross_client_forbidden", "Projeto de landing page pertence a outro cliente.");
    if (row.campaignId && campaignFilter && row.campaignId !== campaignFilter) throw new CreativeError("landing_cross_campaign_forbidden", "Projeto de landing page pertence a outra campanha.");
    const doc = normalizeLandingDocument(rawDoc, { name: row.name, createdAt: row.createdAt });
    return { row, doc, studioDoc, metaLanding };
  }

  private studioDocWithLanding(input: { doc: LandingDocument; existing?: StudioDocument | null; files: { html: string; css: string; js: string }; extraMeta?: Record<string, unknown> }): StudioDocument {
    const existing = input.existing ? normalizeStudioDocument(input.existing) : null;
    const prevLanding = existing ? lrec(lrec(existing.metadata).landing) : {};
    const metadata: JsonObject = {
      ...(existing?.metadata ?? {}),
      landing: {
        ...prevLanding,
        schema: LANDING_PROJECT_SCHEMA,
        landingSchema: LANDING_SCHEMA,
        document: input.doc as unknown as JsonObject,
        files: { "index.html": input.files.html, "styles.css": input.files.css, "app.js": input.files.js },
        previewMode: "csp-strict-assets-injected",
        ...(input.extraMeta ?? {}),
      } as JsonObject,
      landingSchema: LANDING_SCHEMA,
      engine: "landing",
      sourceOfTruth: "squadia.landing.v1 (metadata.landing.document) + HTML/CSS/JS estático derivado",
    };
    const defaults = {
      name: input.doc.name,
      kind: "landing" as const,
      width: 1440,
      height: 900,
      fps: 30,
      durationMs: 1000,
      background: input.doc.theme.palette.background,
    };
    return normalizeStudioDocument({
      ...(existing ?? {}),
      name: input.doc.name,
      kind: "landing",
      width: 1440,
      height: 900,
      fps: 30,
      durationMs: 1000,
      background: input.doc.theme.palette.background,
      layers: existing?.layers ?? [],
      tracks: existing?.tracks ?? [],
      audio: existing?.audio ?? [],
      markers: existing?.markers ?? [],
      metadata,
    }, defaults);
  }

  private async persistLandingProject(input: {
    companyId: string;
    existing: StudioProjectRow | null;
    doc: LandingDocument;
    clientId?: string | null;
    campaignId?: string | null;
    createdBy?: string | null;
    note?: string | null;
    status?: string;
    extraMeta?: Record<string, unknown>;
  }): Promise<{ row: StudioProjectRow; doc: LandingDocument; files: { html: string; css: string; js: string } }> {
    let doc = normalizeLandingDocument(input.doc, input.doc);
    assertLandingSecurity(doc);
    doc.updatedAt = nowIso();
    doc.sourceHash = hashLandingDocument(doc);
    const files = this.landingPreviewFiles(doc);
    const studioDoc = this.studioDocWithLanding({
      doc,
      existing: input.existing ? normalizeStudioDocument(input.existing.document) : null,
      files,
      extraMeta: { ...(input.extraMeta ?? {}), sourceHash: doc.sourceHash },
    });
    const row = await this.engine.persistStudioProjectRow({
      companyId: input.companyId,
      existing: input.existing,
      document: studioDoc,
      name: doc.name,
      kind: "landing",
      ...(input.existing ? {} : { clientId: input.clientId ?? null, campaignId: input.campaignId ?? null }),
      ...(input.status ? { status: input.status } : {}),
      createdBy: input.createdBy ?? null,
      note: input.note ?? null,
    });
    return { row, doc, files };
  }

  private async updateLandingProjectMeta(row: StudioProjectRow, patch: Record<string, unknown>, options: { thumbnailArtifactId?: string | null } = {}): Promise<void> {
    const studioDoc = normalizeStudioDocument(row.document);
    const landing = lrec(lrec(studioDoc.metadata).landing);
    const nextLanding = { ...landing, ...patch };
    const nextDoc = normalizeStudioDocument({
      ...studioDoc,
      metadata: { ...studioDoc.metadata, landing: nextLanding as JsonObject },
    }, {
      name: studioDoc.name, kind: "landing", width: studioDoc.width, height: studioDoc.height, fps: studioDoc.fps, durationMs: studioDoc.durationMs, background: studioDoc.background,
    });
    const dbPatch: Partial<StudioProjectRow> = { document: nextDoc as unknown as JsonObject, updatedAt: nowIso() };
    if (options.thumbnailArtifactId !== undefined) dbPatch.thumbnailArtifactId = options.thumbnailArtifactId;
    await this.engine.db.updateStudioProject(row.id, dbPatch);
  }

  private landingBrandLike(doc: LandingDocument): BrandKit {
    const p = doc.theme.palette;
    return {
      id: `landing:${doc.brandName}`,
      companyId: "",
      name: doc.brandName,
      language: doc.language,
      palette: { primary: p.primary, secondary: p.accent, accent: p.accent, background: p.background, surface: p.surface, text: p.ink, muted: p.muted, gradient: [p.primary, p.accent] },
      fonts: { heading: doc.theme.fonts.heading, body: doc.theme.fonts.body },
      logos: [],
      guidelines: doc.artDirection.mood,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  private buildLandingScene(doc: LandingDocument): ThreeSceneDocument {
    const p = doc.theme.palette;
    const hero = doc.sections.find((s) => s.type === "hero");
    const finishes = larr(lrec(lrec(lrec(hero?.props).stage).finishes)).map(lrec);
    const firstFinish = finishes[0] ?? {};
    const scene = buildThreeScene({
      name: `${doc.brandName} — 3D interativo`,
      prompt: "produto interativo em estúdio com luz ambiente",
      brief: { product: doc.strategy.product || doc.brandName, productName: doc.brandName },
      brand: this.landingBrandLike(doc),
      template: "product",
      width: 1080,
      height: 1080,
      fps: 30,
      durationSeconds: 8,
      seed: 2027,
      palette: { primary: p.surfaceAlt, secondary: p.muted, accent: p.accent, background: p.background, surface: p.surface, text: p.ink, muted: p.muted },
    });
    scene.overlay = [];
    scene.width = 1080;
    scene.height = 1080;
    scene.camera = { fov: 32, position: [5.4, 2.8, 7.4], target: [0, 1.5, 0], near: 0.05, far: 200 };
    const finishColor = normalizeHexColor(firstFinish.color);
    const bodyMaterial = scene.materials.productbody ?? scene.materials.productBody;
    if (bodyMaterial) {
      const updated = {
        ...bodyMaterial,
        color: finishColor ?? bodyMaterial.color,
        metalness: lnum(firstFinish.metalness) ?? bodyMaterial.metalness ?? 0.3,
        roughness: lnum(firstFinish.roughness) ?? bodyMaterial.roughness ?? 0.45,
      };
      scene.materials.productbody = updated;
      if (scene.materials.productBody && scene.materials.productBody !== updated) delete scene.materials.productBody;
    }
    const normalized = normalizeThreeScene(scene);
    assertThreeSecurity(normalized);
    return normalized;
  }

  private async generateLandingAssetPlansForDoc(companyId: string, doc: LandingDocument, scope: { clientId?: string | null; campaignId?: string | null; createdBy?: string | null }): Promise<{ doc: LandingDocument; generated: number; warnings: string[] }> {
    const plans = buildLandingAssetPlans({
      archetype: doc.archetype,
      brandName: doc.brandName,
      product: doc.strategy.product,
      headline: doc.strategy.valueProposition,
      palette: doc.theme.palette,
      fonts: doc.theme.fonts,
      content: {},
      material: "alumínio",
    });
    let nextDoc = doc;
    let generated = 0;
    const warnings: string[] = [];
    const assets = doc.assets.map((a) => ({ ...a }));
    for (const plan of plans) {
      const idx = assets.findIndex((a) => a.path === plan.path && a.generated === true);
      if (idx < 0) continue;
      const existing = assets[idx]!;
      if (existing.assetId) continue;
      let png: Buffer;
      try {
        png = renderSvgToPng(plan.svg, { width: plan.width, height: plan.height });
        png = await sharp(png).png({ compressionLevel: 9 }).toBuffer();
      } catch (err) {
        throw new CreativeError("landing_asset_generation_failed", `Falha ao gerar ativo original ${plan.path}: ${errorMessageOf(err)}`);
      }
      const saved = await this.engine.assets.save({
        companyId,
        clientId: scope.clientId ?? null,
        campaignId: scope.campaignId ?? null,
        kind: plan.role === "logo" ? "logo" : plan.role === "background" ? "graphic" : "image",
        name: `${doc.brandName} — ${plan.role === "logo" ? "logotipo" : plan.role === "hero" ? "imagem principal" : "imagem editorial"} (${doc.archetype})`,
        description: `Ativo visual original gerado pelo Landing Page Engine para ${doc.name} (${plan.role}).`,
        tags: ["landing-page", "generated", plan.role, doc.archetype, "original-work"],
        bytes: png,
        filename: plan.filename,
        contentType: "image/png",
        provenance: { source: "original-generation", tool: TOOLS.landingPageCreate, engine: "landing", archetype: doc.archetype, landingRole: plan.role },
        license: { type: "original-work", holder: doc.brandName, commercialUse: true, attributionRequired: false },
        metadata: { landingRole: plan.role, archetype: doc.archetype, width: plan.width, height: plan.height, original: true },
        status: "approved",
        approved: true,
        createdBy: scope.createdBy ?? null,
      });
      assets[idx] = {
        ...existing,
        assetId: saved.id,
        filename: saved.filename,
        contentType: saved.contentType,
        sha256: saved.sha256,
        width: plan.width,
        height: plan.height,
      };
      generated += 1;
    }
    nextDoc = normalizeLandingDocument({ ...doc, assets }, doc);
    return { doc: nextDoc, generated, warnings };
  }

  private replaceLandingImagePath(doc: LandingDocument, oldPath: string, newPath: string): LandingDocument {
    const replaceDeep = (value: unknown, depth = 0): unknown => {
      if (typeof value === "string") return value === oldPath ? newPath : value;
      if (depth > 8 || value === null || value === undefined) return value;
      if (Array.isArray(value)) return value.map((v) => replaceDeep(v, depth + 1));
      if (typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = replaceDeep(v, depth + 1);
        return out;
      }
      return value;
    };
    return normalizeLandingDocument({
      ...doc,
      sections: doc.sections.map((s) => ({ ...s, props: replaceDeep(s.props) as JsonObject })),
    }, doc);
  }

  private async applyLandingExplicitAssets(
    companyId: string,
    doc: LandingDocument,
    params: Record<string, unknown>,
    scope: { clientId?: string | null; campaignId?: string | null; createdBy?: string | null },
    brand: BrandKit | null,
  ): Promise<{ doc: LandingDocument; warnings: string[] }> {
    let next = doc;
    const warnings: string[] = [];
    const explicit: Array<{ assetId: string; role: string; alt?: string }> = [];
    const brief = lrec(params.brief);
    for (const entry of [...larr(params.assets), ...larr(brief.assets)]) {
      const r = lrec(entry);
      const id = lfirst(r.assetId, r.id);
      if (id) explicit.push({ assetId: id, role: lfirst(r.role, "media"), alt: lstr(r.alt) || undefined });
    }
    const logoId = lfirst(params.logoAssetId, brief.logoAssetId);
    if (logoId) explicit.unshift({ assetId: logoId, role: "logo" });
    const heroId = lfirst(params.heroAssetId, brief.heroImageAssetId);
    if (heroId) explicit.unshift({ assetId: heroId, role: "hero" });
    // Real company brand kit logo is reused when the page did not bring its own brand logo.
    if (!explicit.some((e) => e.role === "logo") && brand && !brand.id.startsWith("default:")) {
      const logo = brand.logos.find((l) => l.role === "primary") ?? brand.logos[0];
      if (logo) {
        try {
          const bytes = await readFile(logo.filePath);
          const saved = await this.engine.assets.save({
            companyId, clientId: scope.clientId ?? null, campaignId: scope.campaignId ?? null,
            kind: "logo", name: `Logo da marca — ${brand.name}`, description: "Logo do brand kit incluído automaticamente na landing page.",
            tags: ["landing-page", "brand-logo", "auto"], bytes, filename: logo.filename, contentType: logo.contentType,
            provenance: { source: "brand-kit", brandId: brand.id, logoRole: logo.role, tool: TOOLS.landingPageCreate },
            license: { type: "original-work", holder: brand.name, commercialUse: true },
            metadata: { brandId: brand.id, logoRole: logo.role, autoResolved: true },
            status: "approved", approved: true, createdBy: scope.createdBy ?? null,
          });
          explicit.unshift({ assetId: saved.id, role: "logo", alt: `Logotipo de ${brand.name}` });
          warnings.push("Logo do brand kit salvo na biblioteca como ativo aprovado e aplicado à página.");
        } catch (err) {
          warnings.push(`Não foi possível incluir o logo do brand kit automaticamente: ${errorMessageOf(err)}`);
        }
      }
    }
    const replacedPaths = new Set<string>();
    let index = 0;
    for (const entry of explicit) {
      index += 1;
      const asset = await this.engine.db.getAsset(entry.assetId).catch(() => null);
      if (!asset || asset.companyId !== companyId) throw new CreativeError("landing_asset_not_found", `Ativo ${entry.assetId} não encontrado na biblioteca da empresa.`);
      if (asset.status === "archived") throw new CreativeError("landing_asset_archived", `Ativo ${entry.assetId} está arquivado e não pode ser usado.`);
      if (asset.clientId && asset.clientId !== (scope.clientId ?? null)) throw new CreativeError("landing_cross_client_forbidden", `Ativo ${entry.assetId} pertence a outro cliente.`);
      if (asset.campaignId && asset.campaignId !== (scope.campaignId ?? null)) throw new CreativeError("landing_cross_campaign_forbidden", `Ativo ${entry.assetId} pertence a outra campanha.`);
      if (!/^image\//i.test(asset.contentType || "")) throw new CreativeError("landing_asset_unsupported_type", `Ativo ${entry.assetId} não é uma imagem (${asset.contentType || "tipo desconhecido"}).`);
      const ext = path.extname(asset.filename || "") || (asset.contentType === "image/svg+xml" ? ".svg" : asset.contentType === "image/webp" ? ".webp" : asset.contentType === "image/jpeg" ? ".jpg" : ".png");
      const role = entry.role === "product" ? "hero" : entry.role;
      const target = next.assets.find((a) => a.role === role && !replacedPaths.has(a.path))
        ?? (role === "hero" || role === "media" || role === "background" ? next.assets.find((a) => a.role === "media" && !replacedPaths.has(a.path)) : undefined);
      const newPath = target
        ? target.path.replace(/\.[a-z0-9]+$/i, ext)
        : role === "logo" ? `assets/brand/logo-provided${ext}` : `assets/media/provided-${role}-${index}${ext}`;
      const finalPath = next.assets.some((a) => a.path === newPath && a !== target) ? `assets/media/provided-${role}-${index}-${asset.id.slice(0, 6)}${ext}` : newPath;
      const newRef: LandingAssetRef = {
        path: finalPath,
        assetId: asset.id,
        filename: asset.filename,
        contentType: asset.contentType,
        role: target?.role ?? role,
        alt: entry.alt || target?.alt || `Imagem de ${next.brandName}`,
        ...(asset.width ? { width: asset.width } : {}),
        ...(asset.height ? { height: asset.height } : {}),
        sha256: asset.sha256,
      };
      if (target) {
        replacedPaths.add(finalPath);
        const oldPath = target.path;
        const oldRole = target.role;
        next = normalizeLandingDocument({
          ...next,
          assets: next.assets.map((a) => (a.path === oldPath && a.role === oldRole ? newRef : a)),
        }, next);
        if (oldPath !== finalPath) next = this.replaceLandingImagePath(next, oldPath, finalPath);
      } else {
        next = normalizeLandingDocument({ ...next, assets: [...next.assets, newRef] }, next);
        warnings.push(`Ativo ${asset.id} adicionado à biblioteca da página como ${finalPath}, mas nenhuma seção o referenciava.`);
      }
    }
    return { doc: next, warnings };
  }

  private async buildLandingSiteFiles(companyId: string, docInput: LandingDocument, options: {
    preview?: boolean;
    scope?: { clientId?: string | null; campaignId?: string | null };
    leadEndpoint?: string;
    eventsEndpoint?: string;
    publicSiteId?: string;
    includeSource?: boolean;
    includeReadme?: boolean;
    includeNotice?: boolean;
    version?: number;
  } = {}): Promise<{
    doc: LandingDocument;
    files: LandingPublishFile[];
    html: string;
    css: string;
    js: string;
    assetsData: Record<string, { base64: string; contentType: string }>;
    warnings: string[];
    fontFiles: string[];
    hasThree: boolean;
  }> {
    const doc = normalizeLandingDocument(docInput, docInput);
    assertLandingSecurity(doc);
    const warnings: string[] = [];
    const assetsData: Record<string, { base64: string; contentType: string }> = {};
    const files: LandingPublishFile[] = [];
    let totalBytes = 0;
    for (const ref of doc.assets) {
      if (!ref.assetId) throw new CreativeError("landing_asset_unresolved", `Ativo ${ref.path} sem assetId na biblioteca; gere ou vincule o ativo antes de renderizar/exportar.`);
      const asset = await this.engine.db.getAsset(ref.assetId).catch(() => null);
      if (!asset || asset.companyId !== companyId) throw new CreativeError("landing_asset_not_found", `Ativo ${ref.assetId} (${ref.path}) não encontrado na biblioteca da empresa.`);
      if (asset.status === "archived") throw new CreativeError("landing_asset_archived", `Ativo ${ref.assetId} está arquivado e não pode ser usado.`);
      if (asset.clientId && asset.clientId !== (options.scope?.clientId ?? null)) throw new CreativeError("landing_cross_client_forbidden", `Ativo ${ref.assetId} pertence a outro cliente.`);
      if (asset.campaignId && asset.campaignId !== (options.scope?.campaignId ?? null)) throw new CreativeError("landing_cross_campaign_forbidden", `Ativo ${ref.assetId} pertence a outra campanha.`);
      const bytes = await readFile(asset.filePath).catch(() => null);
      if (!bytes) throw new CreativeError("landing_asset_file_missing", `Arquivo do ativo ${ref.path} (${asset.id}) não encontrado no disco.`);
      if (bytes.length > 64 * 1024 * 1024) throw new CreativeError("landing_asset_too_large", `Ativo ${ref.path} excede 64 MB.`);
      totalBytes += bytes.length;
      if (totalBytes > 128 * 1024 * 1024) throw new CreativeError("landing_assets_too_large", "Ativos da página excedem 128 MB no total.");
      const contentType = asset.contentType || ref.contentType || "application/octet-stream";
      assetsData[ref.path] = { base64: bytes.toString("base64"), contentType };
      files.push({ path: ref.path, bytes: new Uint8Array(bytes), contentType });
    }
    const fontsDir = bundledFontDir();
    const usedFontFiles = landingUsedFontFiles(doc);
    for (const file of usedFontFiles) {
      const bytes = await readFile(path.join(fontsDir, file)).catch(() => null);
      if (!bytes) { warnings.push(`Fonte ${file} não encontrada no pacote; fallback do sistema será usado.`); continue; }
      files.push({ path: `assets/fonts/${file}`, bytes: new Uint8Array(bytes), contentType: "font/ttf" });
    }
    let hasThree = false;
    if (landingUsesThreeRuntime(doc)) {
      const { runtimePath } = await this.engine.ensureThreeRuntimeFiles();
      const runtimeBytes = await readFile(runtimePath);
      files.push({ path: `assets/vendor/three/${THREE_RUNTIME_FILE}`, bytes: new Uint8Array(runtimeBytes), contentType: "application/javascript; charset=utf-8" });
      hasThree = true;
    }
    const rendered = renderLandingSite(doc, {
      preview: options.preview === true,
      assetsDataMode: "external",
      ...(options.leadEndpoint ? { leadEndpoint: options.leadEndpoint } : {}),
      ...(options.eventsEndpoint ? { eventsEndpoint: options.eventsEndpoint } : {}),
      ...(options.publicSiteId ? { publicSiteId: options.publicSiteId } : {}),
    });
    const assetsDataScript = `window.__SQUADIA_LANDING_ASSETS__ = ${landingSafeJsonForScript(assetsData)};\n`;
    files.unshift(
      { path: "index.html", bytes: new TextEncoder().encode(rendered.html), contentType: "text/html; charset=utf-8" },
      { path: "styles.css", bytes: new TextEncoder().encode(rendered.css), contentType: "text/css; charset=utf-8" },
      { path: "app.js", bytes: new TextEncoder().encode(rendered.js), contentType: "application/javascript; charset=utf-8" },
      { path: "assets-data.js", bytes: new TextEncoder().encode(assetsDataScript), contentType: "application/javascript; charset=utf-8" },
    );
    if (options.includeSource) {
      files.push({ path: "landing.json", bytes: new TextEncoder().encode(JSON.stringify(landingExportJson(doc), null, 2)), contentType: "application/json; charset=utf-8" });
    }
    if (options.includeReadme) {
      files.push({ path: "README.md", bytes: new TextEncoder().encode(buildLandingSourceReadme(doc, { version: options.version ?? 1, formats: ["html", "css", "js"] })), contentType: "text/markdown; charset=utf-8" });
    }
    if (options.includeNotice) {
      files.push({ path: "NOTICE.txt", bytes: new TextEncoder().encode(buildLandingNotice(doc)), contentType: "text/plain; charset=utf-8" });
    }
    return { doc, files, html: rendered.html, css: rendered.css, js: rendered.js, assetsData, warnings, fontFiles: usedFontFiles, hasThree };
  }

  private async materializeLandingSite(companyId: string, doc: LandingDocument, targetDir: string, options: {
    preview?: boolean;
    scope?: { clientId?: string | null; campaignId?: string | null };
    leadEndpoint?: string;
    eventsEndpoint?: string;
    publicSiteId?: string;
    includeSource?: boolean;
    includeReadme?: boolean;
    includeNotice?: boolean;
    version?: number;
  } = {}): Promise<Awaited<ReturnType<LandingEngineService["buildLandingSiteFiles"]>> & { dir: string }> {
    const built = await this.buildLandingSiteFiles(companyId, doc, options);
    await mkdir(targetDir, { recursive: true });
    const root = path.resolve(targetDir);
    for (const file of built.files) {
      const target = path.resolve(root, file.path);
      if (!target.startsWith(root + path.sep)) throw new CreativeError("landing_invalid_path", `Caminho inválido no pacote: ${file.path}`);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.bytes);
    }
    return { ...built, dir: targetDir };
  }

  private async withLandingBrowser<T>(runtime: HyperframesRuntime, fn: (browser: Record<string, any>) => Promise<T>): Promise<T> {
    const puppeteer = await this.engine.loadRuntimePuppeteer(runtime);
    const browser = await puppeteer.launch({
      executablePath: runtime.chromePath,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--allow-file-access-from-files", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
    });
    try {
      return await fn(browser as unknown as Record<string, any>);
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  private async runLandingBrowserSession(input: {
    runtime: HyperframesRuntime;
    siteDir: string;
    workDir: string;
    doc: LandingDocument;
    viewports: Array<{ name: string; width: number; height: number }>;
    collectMetrics: boolean;
    formTest: boolean;
    pdfPath?: string | null;
    prefix: string;
  }): Promise<{
    pages: Array<{ viewportName: string; screenshotPath: string; buffer: Buffer; metrics?: LandingBrowserMetrics; consoleErrors: number; failedRequests: number }>;
    formTest: Record<string, unknown> | null;
    pdfPath: string | null;
  }> {
    // ?variant=a keeps audit/render deterministic on the canonical page even when A/B tests exist.
    const fileUrl = `${pathToFileURL(path.join(input.siteDir, "index.html")).href}?variant=a`;
    return this.withLandingBrowser(input.runtime, async (browser) => {
      const pages: Array<{ viewportName: string; screenshotPath: string; buffer: Buffer; metrics?: LandingBrowserMetrics; consoleErrors: number; failedRequests: number }> = [];
      for (const vp of input.viewports) {
        const page = await browser.newPage();
        let consoleErrors = 0;
        let failedRequests = 0;
        try {
          await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
          page.on("console", (msg: Record<string, any>) => { try { if (msg.type() === "error") consoleErrors += 1; } catch { /* ignore */ } });
          page.on("pageerror", () => { consoleErrors += 1; });
          page.on("requestfailed", (req: Record<string, any>) => {
            try {
              const url = String(req.url() || "");
              if (!/^https?:/i.test(url)) failedRequests += 1;
            } catch { /* ignore */ }
          });
          if (typeof page.setRequestInterception === "function") {
            await page.setRequestInterception(true).catch(() => undefined);
            page.on("request", (req: Record<string, any>) => {
              try {
                if (/^https?:/i.test(String(req.url() || ""))) req.abort().catch(() => undefined);
                else req.continue().catch(() => undefined);
              } catch { /* ignore */ }
            });
          }
          await page.goto(fileUrl, { waitUntil: "load", timeout: 45_000 });
          await page.evaluate("document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){ return true; }) : true").catch(() => undefined);
          // Scroll through the page so lazy images and scroll-reveal sections are loaded before metrics/screenshot.
          await page.evaluate(`(async () => {
            try { document.documentElement.style.scrollBehavior = "auto"; } catch (e) {}
            await new Promise((resolve) => {
              let y = 0;
              const step = Math.max(320, Math.floor((window.innerHeight || 900) * 0.8));
              const total = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
              const timer = window.setInterval(() => {
                y += step;
                window.scrollTo(0, y);
                if (y >= total + step) { window.clearInterval(timer); resolve(true); }
              }, 35);
            });
            await Promise.all(Array.from(document.images).filter((img) => !img.complete).map((img) => new Promise((resolve) => {
              img.addEventListener("load", resolve, { once: true });
              img.addEventListener("error", resolve, { once: true });
              setTimeout(resolve, 2500);
            })));
            window.scrollTo(0, 0);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            await new Promise((resolve) => setTimeout(resolve, 160));
            return true;
          })()`).catch(() => undefined);
          if (input.doc.archetype === "three-d" && input.doc.scene3d) {
            await page.waitForFunction("Boolean(window.__SQUADIA_LANDING_CONTROLLER__) || Boolean(window.__SQUADIA_LANDING_PREVIEW__)", { timeout: 25_000, polling: 200 }).catch(() => undefined);
          }
          await new Promise((resolve) => setTimeout(resolve, input.doc.archetype === "three-d" ? 900 : 350));
          const screenshotPath = path.join(input.workDir, `${input.prefix}-${vp.name}.png`);
          const shot = await page.screenshot({ path: screenshotPath, fullPage: true, type: "png" });
          const buffer = Buffer.isBuffer(shot) ? shot : Buffer.from(shot as Uint8Array);
          let metrics: LandingBrowserMetrics | undefined;
          if (input.collectMetrics) {
            const raw = await page.evaluate(LANDING_BROWSER_AUDIT_SCRIPT) as Record<string, unknown>;
            metrics = {
              ...(raw as unknown as LandingBrowserMetrics),
              viewport: { name: vp.name, width: vp.width, height: vp.height },
              consoleErrors,
              failedRequests,
            };
          }
          pages.push({ viewportName: vp.name, screenshotPath, buffer, ...(metrics ? { metrics } : {}), consoleErrors, failedRequests });
        } finally {
          await page.close().catch(() => undefined);
        }
      }
      let formTest: Record<string, unknown> | null = null;
      if (input.formTest) {
        const page = await browser.newPage();
        try {
          await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
          await page.goto(fileUrl, { waitUntil: "load", timeout: 45_000 });
          await new Promise((resolve) => setTimeout(resolve, 250));
          formTest = await page.evaluate(LANDING_FORM_TEST_SCRIPT) as Record<string, unknown>;
        } catch (err) {
          formTest = { ok: false, error: errorMessageOf(err) };
        } finally {
          await page.close().catch(() => undefined);
        }
      }
      let pdfPath: string | null = null;
      if (input.pdfPath) {
        const page = await browser.newPage();
        try {
          await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
          await page.goto(fileUrl, { waitUntil: "load", timeout: 45_000 });
          await new Promise((resolve) => setTimeout(resolve, 300));
          await page.pdf({ path: input.pdfPath, format: "A4", printBackground: true, margin: { top: "12mm", bottom: "12mm", left: "10mm", right: "10mm" } });
          pdfPath = input.pdfPath;
        } catch (err) {
          this.engine.logger.warn(`PDF da landing page falhou (seguindo sem PDF): ${errorMessageOf(err)}`);
        } finally {
          await page.close().catch(() => undefined);
        }
      }
      return { pages, formTest, pdfPath };
    });
  }

  private async buildLandingContactSheet(entries: Array<{ viewportName: string; screenshotPath: string; buffer: Buffer }>, outPath: string): Promise<Buffer | null> {
    try {
      const specs: Array<{ name: string; w: number; h: number; buffer: Buffer }> = [];
      for (const entry of entries) {
        const targetWidth = entry.viewportName === "desktop" ? 760 : entry.viewportName === "tablet" ? 420 : 220;
        const resized = await sharp(entry.buffer).resize({ width: targetWidth, withoutEnlargement: false }).png().toBuffer();
        const meta = await sharp(resized).metadata();
        const w = meta.width ?? targetWidth;
        const h = Math.min(2600, meta.height ?? 900);
        const cropped = (meta.height ?? 0) > h
          ? await sharp(resized).extract({ left: 0, top: 0, width: w, height: h }).png().toBuffer()
          : resized;
        specs.push({ name: entry.viewportName, w, h, buffer: cropped });
      }
      if (specs.length === 0) return null;
      const pad = 24;
      const width = specs.reduce((sum, s) => sum + s.w + pad, pad);
      const height = Math.max(...specs.map((s) => s.h)) + pad * 2;
      const composites: Array<{ input: Buffer; left: number; top: number }> = [];
      let left = pad;
      for (const spec of specs) {
        composites.push({ input: spec.buffer, left, top: pad });
        left += spec.w + pad;
      }
      const sheet = await sharp({ create: { width, height, channels: 3, background: "#e9e6df" } })
        .composite(composites)
        .png({ compressionLevel: 9 })
        .toBuffer();
      await writeFile(outPath, sheet);
      return sheet;
    } catch (err) {
      this.engine.logger.warn(`Folha de contato da landing page falhou: ${errorMessageOf(err)}`);
      return null;
    }
  }

  private async runLandingAuditInternal(input: {
    companyId: string;
    row: StudioProjectRow;
    doc: LandingDocument;
    params: Record<string, unknown>;
    workDir: string;
    job: JobRow;
    issueId: string | null;
    registerArtifacts: boolean;
    toolName: string;
    signal?: AbortSignal;
    reportProgress?: (p: number, l: string) => Promise<void>;
  }): Promise<{
    report: JsonObject;
    checks: LandingAuditCheck[];
    metrics: LandingBrowserMetrics[];
    screenshots: LandingScreenshotMetrics[];
    formTest: Record<string, unknown> | null;
    visual: Record<string, unknown>;
    artifacts: JsonObject[];
    reportArtifact: JsonObject | null;
    desktopArtifactId: string | null;
  }> {
    const { companyId, row, job, params, workDir } = input;
    const reportProg = async (p: number, l: string) => { if (input.reportProgress) await input.reportProgress(p, l).catch(() => undefined); };
    let doc = normalizeLandingDocument(input.doc, input.doc);
    await reportProg(6, "Auditoria estática (SEO, acessibilidade, segurança, anti-slop, copy)");
    const staticRendered = renderLandingSite(doc, { preview: false, assetsDataMode: "placeholder" });
    const staticAudit = auditLandingStatic(doc, { html: staticRendered.html, css: staticRendered.css, js: staticRendered.js });
    const checks: LandingAuditCheck[] = [...staticAudit.checks];
    const metrics: LandingBrowserMetrics[] = [];
    const screenshots: LandingScreenshotMetrics[] = [];
    const artifacts: JsonObject[] = [];
    let formTest: Record<string, unknown> | null = null;
    let visual: Record<string, unknown> = { deterministic: null, multimodal: null };
    const limitations: string[] = [...staticAudit.limitations];
    await reportProg(16, "Materializando página isolada para auditoria em navegador headless");
    const siteDir = path.join(workDir, `landing-audit-site-${newId().slice(0, 6)}`);
    const built = await this.materializeLandingSite(companyId, doc, siteDir, { preview: true, scope: { clientId: row.clientId, campaignId: row.campaignId } });
    const runtime = await this.engine.components.resolveHyperframes().catch(() => null);
    let visionInfo: { available: boolean; summary?: Record<string, unknown>; reason?: string; providerId?: string | null; text?: string } | null = null;
    if (!runtime) {
      checks.push({ id: "browser.audit_unavailable", category: "performance", status: "warn", severity: "minor", message: "Componente HyperFrames/Chromium ausente: auditoria de navegador não executada; apenas verificações estáticas." });
      limitations.push("Navegador headless indisponível porque o componente HyperFrames não está instalado.");
    } else {
      await reportProg(28, "Renderizando em Chromium headless (desktop, tablet, mobile)");
      const session = await this.runLandingBrowserSession({
        runtime, siteDir, workDir, doc, prefix: "landing-audit", collectMetrics: true, formTest: true,
        viewports: [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1112 }, { name: "mobile", width: 390, height: 844 }],
      });
      for (const entry of session.pages) {
        if (entry.metrics) {
          metrics.push(entry.metrics);
          checks.push(...buildBrowserAuditChecks(entry.metrics));
        }
        const shotMetrics = await analyzeLandingScreenshot(entry.buffer, doc, entry.viewportName, entry.screenshotPath);
        screenshots.push(shotMetrics);
      }
      formTest = session.formTest;
      checks.push(...buildFormFunctionalChecks(formTest));
      // Optional multimodal review (real provider through Provider Gateway).
      const wantsVision = params.visualReview !== false && params.authorizeSpend === true && screenshots.length > 0;
      if (wantsVision) {
        const config = await this.engine.loadConfig(companyId);
        const vision = await this.engine.buildVisionContext(config, companyId, job.id, workDir, input.signal, true, lstr(params.visionProvider) || null);
        if (vision.available && vision.call) {
          const desktopEntry = session.pages.find((p) => p.viewportName === "desktop") ?? session.pages[0];
          if (desktopEntry) {
            try {
              await reportProg(66, "Revisão multimodal da landing page (Provider Gateway)");
              const result = await vision.call({
                systemPrompt: "Você é um diretor de criação e CRO sênior. Avalie a landing page com rigor, sem inventar dados. Responda apenas com JSON válido.",
                prompt: `Avalie a landing page "${doc.name}" (${doc.archetype}) a partir do screenshot desktop. Retorne JSON válido com: {"overall": 0-100, "aesthetic": 0-100, "brandFidelity": 0-100, "hierarchy": 0-100, "legibility": 0-100, "originality": 0-100, "antiSlop": 0-100, "conversionClarity": 0-100, "issues": ["..."], "strengths": ["..."]}. Critérios: identidade visual própria, hierarquia, legibilidade, ausência de clichês/aparência genérica de IA, clareza de CTA e coerência com o segmento.`,
                imageBuffer: desktopEntry.buffer,
                contentType: "image/png",
              });
              const summary = lrec(result.parsed ?? {});
              visionInfo = { available: true, providerId: vision.providerId ?? null, summary, text: result.text.slice(0, 1200) };
              visual = { deterministic: screenshots, multimodal: visionInfo };
            } catch (err) {
              visionInfo = { available: false, reason: `Revisão multimodal falhou: ${errorMessageOf(err)}` };
              visual = { deterministic: screenshots, multimodal: visionInfo };
            }
          }
        } else {
          visionInfo = { available: false, reason: vision.reason ?? "Provedor multimodal indisponível." };
          visual = { deterministic: screenshots, multimodal: visionInfo };
        }
      } else {
        visionInfo = { available: false, reason: params.authorizeSpend === true ? "Revisão multimodal desabilitada." : "Revisão multimodal não autorizada (authorizeSpend=true e provedor de visão configurado são necessários)." };
        visual = { deterministic: screenshots, multimodal: visionInfo };
      }
      checks.push(...buildVisualAuditChecks(screenshots, visionInfo));
      if (input.registerArtifacts) {
        await reportProg(82, "Registrando screenshots da auditoria no Artifact Manager");
        for (const entry of session.pages) {
          try {
            const registered = await this.engine.artifacts.registerFile({
              sourcePath: entry.screenshotPath,
              filename: sanitizeFilename(`${slugFromFilename(row.name)}-audit-${entry.viewportName}.png`, "landing-audit", ".png"),
              contentType: "image/png",
              context: { companyId, issueId: input.issueId, jobId: job.id, runId: job.runId ?? null, agentId: job.agentId ?? null },
              metadata: { tool: input.toolName, engine: "landing", projectId: row.id, projectVersion: row.version, viewport: entry.viewportName, kind: "landing-audit-screenshot", sourceHash: doc.sourceHash ?? null },
            });
            artifacts.push(artifactSummary(registered));
          } catch (err) {
            this.engine.logger.warn(`Falha ao registrar screenshot de auditoria: ${errorMessageOf(err)}`);
          }
        }
      }
    }
    visual = { ...visual, deterministic: screenshots.length > 0 ? screenshots : null, multimodal: visionInfo };
    await reportProg(90, "Consolidando relatório de qualidade");
    const report = buildAuditReport({
      projectId: row.id,
      version: row.version,
      doc,
      checks,
      threshold: lnum(params.threshold) ?? 85,
      visual,
      browser: runtime ? { viewports: metrics.map((m) => ({ viewport: m.viewport, horizontalOverflow: m.horizontalOverflow, documentWidth: m.documentWidth, domNodes: m.domNodes, totalTransferBytes: m.totalTransferBytes, contrastTested: m.contrast.tested, contrastFailures: m.contrast.failures.length, smallTapTargets: m.smallTapTargets.length, consoleErrors: m.consoleErrors, failedRequests: m.failedRequests, domContentLoadedMs: m.domContentLoadedMs, loadMs: m.loadMs, title: m.title, descriptionLength: m.description.length, h1Count: m.h1Count, forms: m.forms, renderedTextLength: m.renderedTextLength })) } : null,
      screenshots: screenshots.map((s) => ({ viewport: s.viewport, width: s.width, height: s.height, mean: s.mean, stddev: s.stddev, nonBlank: s.nonBlank, dominantColors: s.dominantColors, brandColorCoverage: s.brandColorCoverage })),
      formTest,
      artifacts: { screenshots: artifacts },
      limitedTools: !runtime ? ["Chromium/HyperFrames ausente"] : undefined,
    }) as JsonObject;
    let reportArtifact: JsonObject | null = null;
    if (input.registerArtifacts) {
      try {
        const reportPath = path.join(workDir, `landing-audit-report-${row.id.slice(0, 8)}-v${row.version}.json`);
        await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
        const registered = await this.engine.artifacts.registerFile({
          sourcePath: reportPath,
          filename: sanitizeFilename(`${slugFromFilename(row.name)}-audit-v${row.version}.json`, "landing-audit", ".json"),
          contentType: "application/json",
          context: { companyId, issueId: input.issueId, jobId: job.id, runId: job.runId ?? null, agentId: job.agentId ?? null },
          metadata: { tool: input.toolName, engine: "landing", projectId: row.id, projectVersion: row.version, kind: "landing-audit-report", passed: lrec(report).passed === true, overall: lrec(lrec(report).scores).overall ?? null, sourceHash: doc.sourceHash ?? null },
        });
        reportArtifact = artifactSummary(registered);
        report.artifacts = { screenshots: artifacts, report: reportArtifact };
        report.reportArtifactId = reportArtifact.artifactId ?? reportArtifact.id ?? null;
      } catch (err) {
        this.engine.logger.warn(`Falha ao registrar relatório de auditoria: ${errorMessageOf(err)}`);
      }
      const desktopArtifact = artifacts.find((a) => lrec(a.metadata).viewport === "desktop");
      const desktopArtifactId = lfirst(lrec(desktopArtifact).artifactId, lrec(desktopArtifact).id) || null;
      await this.updateLandingProjectMeta(row, {
        lastAudit: {
          checkedAt: lstr(lrec(report).checkedAt),
          passed: lrec(report).passed === true,
          threshold: lnum(lrec(report).threshold) ?? 85,
          scores: lrec(report).scores as JsonObject,
          criticalFailures: larr(lrec(report).criticalFailures).slice(0, 8),
          reportArtifactId: report.reportArtifactId ?? null,
        } as JsonObject,
      }, desktopArtifactId ? { thumbnailArtifactId: desktopArtifactId } : {}).catch((err) => this.engine.logger.warn(`Falha ao atualizar metadados de auditoria: ${errorMessageOf(err)}`));
      if (desktopArtifactId) {
        return { report, checks, metrics, screenshots, formTest, visual, artifacts, reportArtifact, desktopArtifactId };
      }
      return { report, checks, metrics, screenshots, formTest, visual, artifacts, reportArtifact, desktopArtifactId: null };
    }
    return { report, checks, metrics, screenshots, formTest, visual, artifacts, reportArtifact, desktopArtifactId: null };
  }

  // --- Landing Page execution methods ---

  private async executeLandingCreate(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void> }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const brand = await getBrandKit(this.engine.db, companyId).catch(() => null);
    const clientId = lstr(params.clientId) || null;
    const campaignId = lstr(params.campaignId) || null;
    const brief = lrec(params.brief);
    const archetypeParam = lfirst(params.archetype, params.template);
    const prompt = lfirst(params.prompt, brief.objective, brief.prompt);
    if (!prompt && !lstr(params.name) && Object.keys(brief).length === 0) {
      throw new CreativeError("landing_brief_required", "Descreva o objetivo da página (prompt) ou envie o briefing estruturado (brief).");
    }
    await report(6, "Analisando briefing, marca, público e referências");
    let referenceGuidance: Record<string, unknown> | null = null;
    let referenceAnalysisId: string | null = lstr(params.referenceAnalysisId) || null;
    if (referenceAnalysisId) {
      const mem = await this.engine.memory.get(companyId, referenceAnalysisId).catch(() => null);
      if (mem && this.engine.memory.isVisible(mem, { companyId, clientId, campaignId })) {
        const analysis = lrec(lrec(mem.content).analysis ?? mem.content);
        referenceGuidance = {
          analysisId: referenceAnalysisId,
          summary: lfirst(analysis.name, mem.name),
          learnFrom: larr(analysis.learnFrom),
          recommendedArtDirection: lrec(analysis.recommendedArtDirection),
        };
      } else {
        referenceAnalysisId = null;
      }
    }
    await report(18, "Definindo estratégia, arquitetura de informação e direção de arte");
    let doc = createLandingDocument({
      companyId, brand, archetype: archetypeParam, template: archetypeParam, prompt, name: lstr(params.name),
      brief: { ...brief, ...(lstr(params.objective) ? { objective: lstr(params.objective) } : {}) },
      palette: lrec(params.palette), fonts: lrec(params.fonts), logoAssetId: lstr(params.logoAssetId) || undefined,
      assets: larr(params.assets).map(lrec), referenceAssetIds: larr(params.referenceAssetIds).map(String),
      referenceAnalysisId, referenceGuidance, clientId, campaignId,
    });
    doc = normalizeLandingDocument(doc, doc);
    const scope = { clientId, campaignId, createdBy: runCtx.agentId ?? null };
    await report(34, "Resolvendo ativos fornecidos e gerando ativos visuais originais");
    const explicit = await this.applyLandingExplicitAssets(companyId, doc, params, scope, brand);
    doc = explicit.doc;
    const generatedAssets = await this.generateLandingAssetPlansForDoc(companyId, doc, scope);
    doc = generatedAssets.doc;
    if (doc.archetype === "three-d") {
      await report(50, "Construindo cena Three.js local para o palco 3D interativo");
      const scene = this.buildLandingScene(doc);
      doc = normalizeLandingDocument({ ...doc, scene3d: scene as unknown as JsonObject }, doc);
    }
    await report(68, "Renderizando template HTML/CSS/JS e validando segurança");
    assertLandingSecurity(doc);
    const security = scanLandingSecurity(doc);
    const persisted = await this.persistLandingProject({
      companyId, existing: null, doc, clientId, campaignId, createdBy: runCtx.agentId ?? null,
      note: "landing:create", extraMeta: { lastAction: "create", archetype: doc.archetype, ...(referenceAnalysisId ? { referenceAnalysisId } : {}) },
    });
    doc = persisted.doc;
    const summary = summarizeLandingDocument(doc);
    let memoryId: string | null = null;
    if (params.saveMemory !== false) {
      try {
        const mem = await this.engine.memory.save({
          companyId, clientId, campaignId, kind: "campaign",
          name: `Landing: ${doc.name}`.slice(0, 160),
          description: (doc.strategy.valueProposition || doc.strategy.objective).slice(0, 400),
          tags: ["landing-page", doc.archetype, doc.artDirection.id, "strategy", "art-direction"],
          scope: clientId ? "client" : campaignId ? "campaign" : "company",
          content: {
            schema: LANDING_SCHEMA,
            archetype: doc.archetype,
            brandName: doc.brandName,
            artDirection: doc.artDirection,
            theme: { palette: doc.theme.palette, fonts: doc.theme.fonts, dark: doc.theme.dark },
            strategy: { objective: doc.strategy.objective, audience: doc.strategy.audience, valueProposition: doc.strategy.valueProposition, objections: doc.strategy.objections, conversion: doc.strategy.conversion },
            sections: doc.sections.map((s) => ({ id: s.id, type: s.type, variant: s.variant, purpose: s.purpose })),
            sourceHash: doc.sourceHash,
          } as unknown as JsonObject,
          assetId: doc.assets.find((a) => a.role === "logo")?.assetId ?? null,
          referenceAssetIds: doc.assets.map((a) => a.assetId).filter((id): id is string => Boolean(id)).slice(0, 6),
          approved: true,
          createdBy: runCtx.agentId ?? null,
        });
        memoryId = mem.id;
      } catch (err) {
        this.engine.logger.warn(`Creative Memory da landing não foi salva: ${errorMessageOf(err)}`);
      }
    }
    await report(96, "Landing page versionada no Creative Studio");
    return {
      projectId: persisted.row.id,
      studioProjectId: persisted.row.id,
      name: doc.name,
      version: persisted.row.version,
      engine: "landing",
      schema: LANDING_SCHEMA,
      archetype: doc.archetype,
      brandName: doc.brandName,
      artDirection: doc.artDirection as unknown as JsonObject,
      theme: doc.theme as unknown as JsonObject,
      strategy: doc.strategy as unknown as JsonObject,
      summary,
      sections: doc.sections.map((s) => ({ id: s.id, type: s.type, variant: s.variant, label: s.label, purpose: s.purpose })) as unknown as JsonObject[],
      forms: doc.forms.map((f) => ({ id: f.id, name: f.name, mode: f.mode, steps: f.steps.length })) as unknown as JsonObject[],
      seo: doc.seo as unknown as JsonObject,
      assets: doc.assets as unknown as JsonObject[],
      assetsGenerated: generatedAssets.generated,
      memoryId,
      previewUrl: this.landingPreviewUrl(persisted.row.id, companyId),
      editorUrl: this.landingEditorUrl(persisted.row.id),
      sourceHash: doc.sourceHash,
      security: security as unknown as JsonObject,
      warnings: [...explicit.warnings, ...generatedAssets.warnings],
      nextSteps: [
        "Abra o preview responsivo no Studio (desktop/tablet/mobile) ou chame creative_landing_page_preview.",
        "Audite com creative_landing_page_audit, otimize com creative_landing_page_optimize e edite incrementalmente com creative_landing_page_edit.",
        "Exporte com creative_landing_page_export (ZIP estático/HTML/React/Astro/JSON) e publique com creative_landing_page_publish (local ou provedor autorizado).",
      ],
      limitations: [
        "O código gerado é HTML5/CSS/JS estático sem frameworks de terceiros; React/Astro são exportações de projeto-fonte que exigem npm install/build.",
        "Provas sociais, métricas de clientes, certificações e depoimentos nunca são inventados; só entram quando fornecidos e verificados no briefing.",
        "Publicação externa exige autorização explícita e credenciais via cofre de segredos; o adaptador local funciona sem credenciais.",
      ],
    };
  }

  private async executeLandingEdit(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void> }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc } = await this.loadLandingProject(companyId, params);
    let ops = larr(params.operations).map((entry) => ({ ...lrec(entry) })).filter((entry) => lstr(entry.type));
    const rollbackRaw = lnum(params.rollbackVersion) ?? lnum(ops.find((o) => lstr(o.type) === "rollback_version")?.version);
    if (rollbackRaw !== undefined) {
      await report(20, `Restaurando versão ${Math.round(rollbackRaw)} da landing page`);
      const versions = await this.engine.db.listStudioVersions(row.id, companyId, 200);
      const target = versions.find((v) => v.version === Math.round(rollbackRaw));
      if (!target) throw new CreativeError("landing_version_not_found", `Versão ${rollbackRaw} não encontrada para o projeto ${row.id}.`);
      const targetStudio = normalizeStudioDocument(target.document);
      const targetLanding = lrec(lrec(targetStudio.metadata).landing);
      if (lrec(targetLanding.document).schema !== LANDING_SCHEMA) throw new CreativeError("landing_version_invalid", `A versão ${target.version} não contém um documento squadia.landing.v1 válido.`);
      const restoredDoc = normalizeLandingDocument(targetLanding.document, { name: row.name, createdAt: row.createdAt });
      const persisted = await this.persistLandingProject({
        companyId, existing: row, doc: restoredDoc, note: `landing:rollback:v${target.version}`,
        extraMeta: { lastAction: "rollback", restoredFrom: target.version },
      });
      const summary = summarizeLandingDocument(persisted.doc);
      await report(96, "Versão restaurada");
      return {
        projectId: row.id, studioProjectId: row.id, version: persisted.row.version, restoredFrom: target.version,
        engine: "landing", schema: LANDING_SCHEMA, sourceHash: persisted.doc.sourceHash, docHash: hashLandingDocument(persisted.doc),
        previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id), summary,
        warnings: ["Rollback cria uma nova versão com o conteúdo da versão escolhida; o histórico anterior permanece intacto."],
      };
    }
    await report(16, "Planejando edição incremental");
    const instruction = lstr(params.instruction);
    if (instruction) {
      const parsed = parseLandingInstruction(instruction, doc);
      if (parsed.length > 0) ops = [...ops, ...parsed];
      else if (ops.length === 0) {
        throw new CreativeError("landing_edit_unrecognized", "Instrução não reconhecida. Use operations estruturadas (update_section, set_cta, set_theme, set_seo, set_integrations, set_form, reorder_sections, move_section, add_section, remove_section) ou instruções como 'troque o título para \"...\"', 'cor primária #0B6B55', 'remova a seção FAQ', 'mova a seção planos para cima'.");
      }
    }
    if (ops.length === 0) throw new CreativeError("landing_edit_noop", "Informe operations ou instruction para editar a landing page.");
    const applied = applyLandingEdits(doc, ops);
    const nextDoc = applied.doc;
    if (hashLandingDocument(nextDoc) === hashLandingDocument(doc)) {
      return { projectId: row.id, studioProjectId: row.id, version: row.version, engine: "landing", schema: LANDING_SCHEMA, changed: [], preserved: applied.preserved, warnings: [...applied.warnings, "Nenhuma alteração efetiva no documento; versão mantida."], sourceHash: doc.sourceHash, previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id), summary: summarizeLandingDocument(doc) };
    }
    await report(58, "Persistindo nova versão da landing page");
    const persisted = await this.persistLandingProject({
      companyId, existing: row, doc: nextDoc, note: lstr(params.note) || `landing:edit:${ops.map((o) => lstr(o.type)).join(",").slice(0, 80)}`,
      extraMeta: { lastAction: "edit", lastChanged: applied.changed.slice(0, 20) },
    });
    const summary = summarizeLandingDocument(persisted.doc);
    await report(96, "Edição incremental versionada");
    return {
      projectId: row.id, studioProjectId: row.id, version: persisted.row.version, engine: "landing", schema: LANDING_SCHEMA,
      sourceHash: persisted.doc.sourceHash, changed: applied.changed as unknown as JsonObject[], preserved: applied.preserved as unknown as JsonObject,
      operationCount: ops.length, warnings: applied.warnings, summary,
      previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id),
      limitations: ["A edição é incremental: seções/campos não citados permanecem intactos; versões anteriores podem ser restauradas com rollbackVersion."],
    };
  }

  private async executeLandingPreview(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc } = await this.loadLandingProject(companyId, params);
    const runtime = await this.engine.components.resolveHyperframes().catch(() => null);
    const workDir = jobCtx?.workDir ?? path.join(this.engine.layout.tmp, `landing-preview-${newId().slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    await report(12, "Materializando preview isolado (CSP estrita, sem rede)");
    const files = this.landingPreviewFiles(doc);
    await this.updateLandingProjectMeta(row, { files, sourceHash: doc.sourceHash, lastPreviewAt: nowIso() }).catch(() => undefined);
    const siteDir = path.join(workDir, `landing-preview-site-${newId().slice(0, 6)}`);
    await this.materializeLandingSite(companyId, doc, siteDir, { preview: true, scope: { clientId: row.clientId, campaignId: row.campaignId } });
    let screenshotArtifact: JsonObject | null = null;
    let screenshotPath: string | null = null;
    let warnings: string[] = [];
    if (runtime) {
      await report(40, "Capturando screenshot real do preview em Chromium headless");
      const viewportParam = lstr(params.viewport);
      const viewports = viewportParam === "mobile" ? [{ name: "mobile", width: 390, height: 844 }] : viewportParam === "tablet" ? [{ name: "tablet", width: 834, height: 1112 }] : [{ name: "desktop", width: 1440, height: 900 }];
      const session = await this.runLandingBrowserSession({ runtime, siteDir, workDir, doc, viewports, collectMetrics: false, formTest: false, prefix: "landing-preview" });
      const shot = session.pages[0];
      if (shot) {
        screenshotPath = shot.screenshotPath;
        try {
          const registered = await this.engine.artifacts.registerFile({
            sourcePath: shot.screenshotPath,
            filename: sanitizeFilename(`${slugFromFilename(row.name)}-preview.png`, "landing-preview", ".png"),
            contentType: "image/png",
            context: { companyId, issueId: jobCtx?.job.issueId ?? null, jobId: jobCtx?.job.id ?? null, runId: jobCtx?.job.runId ?? null, agentId: jobCtx?.job.agentId ?? null },
            metadata: { tool: TOOLS.landingPagePreview, engine: "landing", projectId: row.id, projectVersion: row.version, kind: "landing-preview", sourceHash: doc.sourceHash ?? null },
          });
          screenshotArtifact = artifactSummary(registered);
        } catch (err) {
          warnings.push(`Screenshot do preview não registrado: ${errorMessageOf(err)}`);
        }
      }
    } else {
      warnings.push("Componente HyperFrames/Chromium ausente: preview URL disponível, screenshot real não capturado.");
    }
    const summary = summarizeLandingDocument(doc);
    await report(96, "Preview da landing page pronto");
    return {
      projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
      sourceHash: doc.sourceHash, previewUrl: this.landingPreviewUrl(row.id, companyId),
      editorUrl: this.landingEditorUrl(row.id), previewMode: "iframe CSP estrita (connect-src none / form-action none / sem APIs Tauri), assets injetados server-side",
      viewports: [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1112 }, { name: "mobile", width: 390, height: 844 }],
      screenshot: screenshotArtifact, screenshotPath, warnings, summary,
      browserAvailable: Boolean(runtime),
      limitations: [
        "No preview, formulários e CTAs de envio operam em modo de prévia (validam e mostram sucesso sem enviar dados/rede) e o runtime não faz requisições externas.",
        "O preview usa o mesmo HTML/CSS/JS e o mesmo documento da versão atual; render/export/publish derivam do mesmo sourceHash.",
      ],
    };
  }

  private async executeLandingRender(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc, metaLanding } = await this.loadLandingProject(companyId, params);
    const runtime = await this.engine.requireHyperframesRuntime();
    const workDir = jobCtx?.workDir ?? path.join(this.engine.layout.tmp, `landing-render-${newId().slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    await report(8, "Materializando site estático para render real");
    const siteDir = path.join(workDir, `landing-render-site-${newId().slice(0, 6)}`);
    const built = await this.materializeLandingSite(companyId, doc, siteDir, { preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId } });
    const wanted = larr(params.viewports).map(String).filter((v) => ["desktop", "tablet", "mobile"].includes(v));
    const allViewports = [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1112 }, { name: "mobile", width: 390, height: 844 }];
    const viewports = wanted.length > 0 ? allViewports.filter((v) => wanted.includes(v.name)) : allViewports;
    const formats = larr(params.formats).map(String).filter(Boolean);
    const wantsPdf = formats.includes("pdf") || params.pdf === true;
    const pdfPath = wantsPdf ? path.join(workDir, `${slugFromFilename(row.name)}-landing-v${row.version}.pdf`) : null;
    await report(20, "Renderizando screenshots em Chromium headless (desktop/tablet/mobile)");
    const session = await this.runLandingBrowserSession({ runtime, siteDir, workDir, doc, viewports, collectMetrics: false, formTest: false, pdfPath, prefix: `landing-render-v${row.version}` });
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    const artifacts: JsonObject[] = [];
    const screenshots: JsonObject[] = [];
    const ctx = { companyId, issueId, jobId: jobCtx?.job.id ?? null, runId: jobCtx?.job.runId ?? null, agentId: jobCtx?.job.agentId ?? null };
    await report(62, "Registrando screenshots e folha de contato no Artifact Manager");
    for (const entry of session.pages) {
      let artifact: JsonObject | null = null;
      try {
        const registered = await this.engine.artifacts.registerFile({
          sourcePath: entry.screenshotPath,
          filename: sanitizeFilename(`${slugFromFilename(row.name)}-v${row.version}-${entry.viewportName}.png`, "landing", ".png"),
          contentType: "image/png",
          context: ctx,
          metadata: { tool: TOOLS.landingPageRender, engine: "landing", projectId: row.id, projectVersion: row.version, viewport: entry.viewportName, kind: "landing-render-screenshot", sourceHash: doc.sourceHash ?? null },
        });
        artifact = artifactSummary(registered);
        artifacts.push(artifact);
      } catch (err) {
        this.engine.logger.warn(`Falha ao registrar screenshot ${entry.viewportName}: ${errorMessageOf(err)}`);
      }
      screenshots.push({ viewport: entry.viewportName, filename: `${slugFromFilename(row.name)}-v${row.version}-${entry.viewportName}.png`, path: entry.screenshotPath, artifact });
    }
    const sheetPath = path.join(workDir, `${slugFromFilename(row.name)}-v${row.version}-contact-sheet.png`);
    const sheetBuffer = await this.buildLandingContactSheet(session.pages, sheetPath);
    let contactSheetArtifact: JsonObject | null = null;
    if (sheetBuffer) {
      try {
        const registered = await this.engine.artifacts.registerFile({
          sourcePath: sheetPath,
          filename: sanitizeFilename(`${slugFromFilename(row.name)}-v${row.version}-contact-sheet.png`, "landing", ".png"),
          contentType: "image/png",
          context: ctx,
          metadata: { tool: TOOLS.landingPageRender, engine: "landing", projectId: row.id, projectVersion: row.version, kind: "landing-contact-sheet", viewports: viewports.map((v) => v.name), sourceHash: doc.sourceHash ?? null },
        });
        contactSheetArtifact = artifactSummary(registered);
        artifacts.push(contactSheetArtifact);
      } catch (err) {
        this.engine.logger.warn(`Falha ao registrar folha de contato: ${errorMessageOf(err)}`);
      }
    }
    let pdfArtifact: JsonObject | null = null;
    if (session.pdfPath) {
      try {
        const registered = await this.engine.artifacts.registerFile({
          sourcePath: session.pdfPath,
          filename: sanitizeFilename(`${slugFromFilename(row.name)}-v${row.version}-landing.pdf`, "landing", ".pdf"),
          contentType: "application/pdf",
          context: ctx,
          metadata: { tool: TOOLS.landingPageRender, engine: "landing", projectId: row.id, projectVersion: row.version, kind: "landing-pdf", sourceHash: doc.sourceHash ?? null },
        });
        pdfArtifact = artifactSummary(registered);
        artifacts.push(pdfArtifact);
      } catch (err) {
        this.engine.logger.warn(`Falha ao registrar PDF: ${errorMessageOf(err)}`);
      }
    }
    let libraryAsset: JsonObject | null = null;
    const desktop = session.pages.find((p) => p.viewportName === "desktop") ?? session.pages[0];
    if (desktop && params.saveToLibrary !== false) {
      try {
        const saved = await this.engine.assets.save({
          companyId, clientId: row.clientId, campaignId: row.campaignId,
          kind: "image",
          name: `${doc.name} — render desktop v${row.version}`,
          description: `Screenshot real full-page da landing page (${doc.archetype}) renderizada em Chromium headless.`,
          tags: ["landing-page", "render", "screenshot", doc.archetype],
          bytes: desktop.buffer,
          filename: sanitizeFilename(`${slugFromFilename(row.name)}-v${row.version}-desktop.png`, "landing-render", ".png"),
          contentType: "image/png",
          provenance: { source: "landing-render", tool: TOOLS.landingPageRender, engine: "landing", projectId: row.id, projectVersion: row.version, sourceHash: doc.sourceHash },
          license: { type: "original-work", holder: doc.brandName, commercialUse: true },
          metadata: { viewport: "desktop", width: 1440, height: 900, projectId: row.id, version: row.version, format: "png" },
          status: "approved", approved: true, createdBy: jobCtx?.job.agentId ?? null,
        });
        libraryAsset = { assetId: saved.id, filename: saved.filename, contentType: saved.contentType, byteSize: saved.byteSize, sha256: saved.sha256 };
      } catch (err) {
        this.engine.logger.warn(`Falha ao salvar screenshot na biblioteca: ${errorMessageOf(err)}`);
      }
    }
    const publication = lrec(metaLanding.publication);
    const localPub = lrec(publication.local);
    const consistency = {
      sourceHash: doc.sourceHash,
      previewTemplateMatchesDocument: hashLandingDocument(normalizeLandingDocument(lrec(metaLanding.document), doc)) === hashLandingDocument(doc),
      localPublishedSourceHash: lstr(localPub.sourceHash) || null,
      publishedMatchesDocument: lstr(localPub.sourceHash) ? lstr(localPub.sourceHash) === doc.sourceHash : null,
      renderedFromSameSource: true,
    };
    const desktopArtifactId = lfirst(lrec(screenshots.find((s) => lstr(s.viewport) === "desktop")?.artifact).artifactId, lrec(screenshots.find((s) => lstr(s.viewport) === "desktop")?.artifact).id) || null;
    await this.updateLandingProjectMeta(row, {
      lastRender: { renderedAt: nowIso(), viewports: viewports.map((v) => v.name), artifacts: artifacts.map((a) => a.artifactId ?? a.id), contactSheetArtifactId: contactSheetArtifact?.artifactId ?? null, pdfArtifactId: pdfArtifact?.artifactId ?? null, sourceHash: doc.sourceHash } as JsonObject,
    }, desktopArtifactId ? { thumbnailArtifactId: desktopArtifactId } : {}).catch(() => undefined);
    await report(98, "Render da landing page concluído");
    return {
      projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
      sourceHash: doc.sourceHash, renderedAt: nowIso(), browser: "chromium-headless (puppeteer-core local, offline, viewport real)",
      viewports: viewports.map((v) => ({ name: v.name, width: v.width, height: v.height })),
      screenshots, artifacts, contactSheet: contactSheetArtifact, pdf: pdfArtifact, libraryAsset,
      previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id),
      consistency,
      warnings: built.warnings,
      limitations: [
        "Screenshots são full-page em Chromium headless com GPU por software (SwiftShader) quando não há GPU; cores podem variar levemente entre ambientes.",
        "PDF é uma paginação A4 opcional do mesmo HTML; o site publicado independente é o HTML/CSS/JS.",
      ],
    };
  }

  private async executeLandingAudit(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const { row, doc } = await this.loadLandingProject(companyId, params);
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    const result = await this.runLandingAuditInternal({
      companyId, row, doc, params, workDir: jobCtx.workDir, job: jobCtx.job, issueId,
      registerArtifacts: params.registerArtifacts !== false, toolName: TOOLS.landingPageAudit,
      signal: jobCtx.signal, reportProgress: (p, l) => jobCtx.report(p, l),
    });
    const report = result.report;
    report.projectId = row.id;
    report.version = row.version;
    report.previewUrl = this.landingPreviewUrl(row.id, companyId);
    report.editorUrl = this.landingEditorUrl(row.id);
    report.sourceHash = doc.sourceHash ?? null;
    await jobCtx.report(98, "Auditoria de qualidade concluída");
    return report;
  }

  private async executeLandingOptimize(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const { row, doc } = await this.loadLandingProject(companyId, params);
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    const cycles = Math.max(1, Math.min(5, Math.round(lnum(params.cycles) ?? 2)));
    const threshold = Math.max(0, Math.min(100, lnum(params.threshold) ?? 85));
    let currentDoc = doc;
    const beforeSummary = summarizeLandingDocument(doc);
    const cycleHistory: JsonObject[] = [];
    const appliedAll: string[] = [];
    const warnings: string[] = [];
    let lastAudit: Awaited<ReturnType<LandingEngineService["runLandingAuditInternal"]>> | null = null;
    let changed = false;
    const workDir = jobCtx.workDir;
    await mkdir(workDir, { recursive: true });
    for (let cycle = 1; cycle <= cycles; cycle += 1) {
      await jobCtx.report(Math.min(85, 8 + cycle * 14), `Ciclo ${cycle}/${cycles}: auditando a landing page`);
      const audit = await this.runLandingAuditInternal({
        companyId, row, doc: currentDoc, params: { ...params, threshold }, workDir, job: jobCtx.job, issueId,
        registerArtifacts: false, toolName: TOOLS.landingPageOptimize, signal: jobCtx.signal,
        reportProgress: (p, l) => jobCtx.report(Math.min(88, 8 + cycle * 14 + Math.round(p * 0.15)), l),
      });
      lastAudit = audit;
      const scores = lrec(lrec(audit.report).scores);
      const passed = lrec(audit.report).passed === true;
      cycleHistory.push({ cycle, passed, overall: scores.overall ?? null, criticalFailures: larr(lrec(audit.report).criticalFailures).slice(0, 6), changesApplied: [] });
      if (passed) break;
      const optimized = optimizeLandingDocument(currentDoc, {
        ...(cycle === 1 && lstr(params.instruction) ? { instruction: lstr(params.instruction) } : {}),
        ...(cycle === 1 && larr(params.operations).length > 0 ? { operations: larr(params.operations).map(lrec) } : {}),
        checks: audit.checks,
      });
      warnings.push(...optimized.warnings);
      if (hashLandingDocument(optimized.doc) === hashLandingDocument(currentDoc)) {
        warnings.push(`Ciclo ${cycle}: nenhuma correção automática adicional aplicável.`);
        break;
      }
      currentDoc = optimized.doc;
      appliedAll.push(...optimized.applied);
      cycleHistory[cycleHistory.length - 1] = { ...cycleHistory[cycleHistory.length - 1]!, changesApplied: optimized.applied as unknown as JsonObject[] };
      changed = true;
    }
    let rowAfter = row;
    let versionAfter = row.version;
    if (changed) {
      await jobCtx.report(88, "Persistindo versão otimizada da landing page");
      const persisted = await this.persistLandingProject({
        companyId, existing: row, doc: currentDoc, note: "landing:optimize",
        extraMeta: { lastAction: "optimize", applied: Array.from(new Set(appliedAll)).slice(0, 30) },
      });
      rowAfter = persisted.row;
      currentDoc = persisted.doc;
      versionAfter = persisted.row.version;
      await jobCtx.report(92, "Reavaliando versão otimizada");
      lastAudit = await this.runLandingAuditInternal({
        companyId, row: rowAfter, doc: currentDoc, params: { ...params, threshold }, workDir, job: jobCtx.job, issueId,
        registerArtifacts: params.registerArtifacts !== false, toolName: TOOLS.landingPageOptimize, signal: jobCtx.signal,
        reportProgress: (p, l) => jobCtx.report(Math.min(98, 92 + Math.round(p * 0.06)), l),
      });
    }
    const finalReport = lastAudit?.report ?? {};
    const afterSummary = summarizeLandingDocument(currentDoc);
    await jobCtx.report(98, "Otimização concluída");
    return {
      projectId: row.id, studioProjectId: row.id, engine: "landing", schema: LANDING_SCHEMA,
      changed, version: versionAfter, previousVersion: row.version, cycles, threshold,
      before: { version: row.version, summary: beforeSummary } as unknown as JsonObject,
      after: { version: versionAfter, passed: lrec(finalReport).passed === true, scores: lrec(lrec(finalReport).scores), summary: afterSummary } as unknown as JsonObject,
      finalReport,
      cycleHistory,
      applied: Array.from(new Set(appliedAll)),
      warnings: Array.from(new Set(warnings)),
      sourceHash: currentDoc.sourceHash,
      previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id),
      limitations: [
        "Correções automáticas atuam em SEO, contraste de tokens, CTAs genéricos, rótulos/consentimento, textos alternativos, clichês/placeholders e CTA fixo; decisões criativas estruturais devem ser feitas por creative_landing_page_edit.",
        "Otimização nunca inventa provas sociais, métricas, certificações ou resultados para melhorar score.",
      ],
    };
  }

  private extractLandingBodyHtml(html: string): string {
    const match = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
    let body = match ? match[1]! : html;
    body = body
      .replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>/gi, "")
      .replace(/<script type="application\/json" id="lp-doc-meta">[\s\S]*?<\/script>/gi, "")
      .replace(/<script>window\.__SQUADIA_LANDING_PREVIEW__ = true;<\/script>/gi, "");
    return body.trim();
  }

  private async executeLandingExport(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc } = await this.loadLandingProject(companyId, params);
    const formatRaw = lstr(params.format).toLowerCase() || "zip";
    const format = ["zip", "html", "react", "astro", "json"].includes(formatRaw) ? formatRaw : "zip";
    const workDir = jobCtx?.workDir ?? path.join(this.engine.layout.tmp, `landing-export-${newId().slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    const baseSlug = slugFromFilename(row.name || doc.name);
    await report(10, "Preparando arquivos da landing page para exportação");
    let outPath = "";
    let filename = "";
    let contentType = "application/octet-stream";
    let filesCount = 0;
    let warnings: string[] = [];
    let sourceHash = doc.sourceHash ?? hashLandingDocument(doc);
    if (format === "json") {
      filename = sanitizeFilename(lstr(params.filename) || `${baseSlug}-landing-v${row.version}.json`, "landing", ".json");
      outPath = path.join(workDir, filename);
      await writeFile(outPath, JSON.stringify(landingExportJson(doc), null, 2), "utf8");
      contentType = "application/json";
      filesCount = 1;
    } else if (format === "html") {
      await report(24, "Gerando HTML único autocontido (CSS/JS/fontes/ativos/runtime 3D inline)");
      const built = await this.buildLandingSiteFiles(companyId, doc, { preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId } });
      warnings = built.warnings;
      const fontMap = new Map<string, { bytes: Buffer; contentType: string }>();
      const assetsDir = bundledFontDir();
      for (const file of landingUsedFontFiles(doc)) {
        const bytes = await readFile(path.join(assetsDir, file)).catch(() => null);
        if (bytes) fontMap.set(`assets/fonts/${file}`, { bytes, contentType: "font/ttf" });
      }
      const assetMap = new Map<string, { bytes: Buffer; contentType: string }>();
      for (const file of built.files) {
        if (file.path.startsWith("assets/") && !file.path.startsWith("assets/fonts/")) {
          assetMap.set(file.path, { bytes: Buffer.from(file.bytes), contentType: file.contentType || "application/octet-stream" });
        }
      }
      let runtimeCode = "";
      if (landingUsesThreeRuntime(doc)) {
        const { runtimePath } = await this.engine.ensureThreeRuntimeFiles();
        runtimeCode = await readFile(runtimePath, "utf8");
      }
      const assetsDataJson = landingSafeJsonForScript(built.assetsData);
      const rendered = renderLandingSite(doc, {
        preview: false,
        inlineCss: true,
        inlineJs: true,
        inlineThreeRuntime: landingUsesThreeRuntime(doc),
        threeRuntimeCode: runtimeCode,
        assetsDataMode: "actual",
        assetsDataJson,
        assetHref: (assetPath: string) => {
          const entry = fontMap.get(assetPath) ?? assetMap.get(assetPath);
          if (!entry) return assetPath;
          return `data:${entry.contentType};base64,${entry.bytes.toString("base64")}`;
        },
      });
      filename = sanitizeFilename(lstr(params.filename) || `${baseSlug}-landing-v${row.version}.html`, "landing", ".html");
      outPath = path.join(workDir, filename);
      await writeFile(outPath, rendered.html, "utf8");
      contentType = "text/html; charset=utf-8";
      filesCount = 1;
    } else if (format === "react" || format === "astro") {
      await report(24, `Gerando projeto-fonte ${format === "react" ? "React/Vite" : "Astro"} com site estático`);
      const built = await this.buildLandingSiteFiles(companyId, doc, { preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId }, includeNotice: true });
      warnings = built.warnings;
      sourceHash = doc.sourceHash ?? sourceHash;
      const bodyHtml = this.extractLandingBodyHtml(built.html);
      const rendered = { html: built.html, css: built.css, js: built.js };
      const project = format === "react"
        ? buildLandingReactProjectFiles({ doc, rendered, bodyHtml, needsThree: built.hasThree })
        : buildLandingAstroProjectFiles({ doc, rendered, bodyHtml, needsThree: built.hasThree });
      const assetsDataScript = `window.__SQUADIA_LANDING_ASSETS__ = ${landingSafeJsonForScript(built.assetsData)};\n`;
      project["public/assets-data.js"] = assetsDataScript;
      project["public/landing.json"] = JSON.stringify(landingExportJson(doc), null, 2);
      project["public/styles.css"] = built.css;
      project["public/app.js"] = built.js;
      for (const file of built.files) {
        if (file.path.startsWith("assets/")) {
          project[`public/${file.path}`] = Buffer.from(file.bytes).toString("base64");
        }
      }
      const binaryPaths = new Set(Object.keys(project).filter((p) => p.startsWith("public/assets/")));
      const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
      for (const [p, content] of Object.entries(project)) {
        const data = binaryPaths.has(p) ? new Uint8Array(Buffer.from(content, "base64")) : new TextEncoder().encode(content);
        entries[p] = [data, { level: binaryPaths.has(p) && /\.(png|jpe?g|webp|ttf|otf|woff2?)$/i.test(p) ? 0 : 6 }];
      }
      const zip = zipSync(entries);
      filename = sanitizeFilename(lstr(params.filename) || `${baseSlug}-landing-v${row.version}-${format}.zip`, "landing", ".zip");
      outPath = path.join(workDir, filename);
      await writeFile(outPath, zip);
      contentType = "application/zip";
      filesCount = Object.keys(entries).length;
    } else {
      await report(24, "Materializando site estático autocontido (HTML/CSS/JS/ativos/fontes/landing.json)");
      const siteDir = path.join(workDir, `landing-export-site-${newId().slice(0, 6)}`);
      const built = await this.materializeLandingSite(companyId, doc, siteDir, {
        preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId }, includeSource: true, includeReadme: true, includeNotice: true, version: row.version,
      });
      warnings = built.warnings;
      const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
      for (const file of built.files) {
        const binary = /\.(png|jpe?g|webp|gif|ttf|otf|woff2?|zip|wasm)$/i.test(file.path);
        entries[file.path] = [file.bytes, { level: binary ? 0 : 6 }];
      }
      const zip = zipSync(entries);
      filename = sanitizeFilename(lstr(params.filename) || `${baseSlug}-landing-v${row.version}.zip`, "landing", ".zip");
      outPath = path.join(workDir, filename);
      await writeFile(outPath, zip);
      contentType = "application/zip";
      filesCount = Object.keys(entries).length;
    }
    await report(74, "Registrando artefato de exportação");
    const bytes = await stat(outPath).then((s) => s.size).catch(() => 0);
    let artifact: JsonObject | null = null;
    if (params.registerArtifact !== false) {
      const registered = await this.engine.artifacts.registerFile({
        sourcePath: outPath,
        filename,
        contentType,
        context: { companyId, issueId, jobId: jobCtx?.job.id ?? null, runId: jobCtx?.job.runId ?? null, agentId: jobCtx?.job.agentId ?? null },
        metadata: { tool: TOOLS.landingPageExport, engine: "landing", projectId: row.id, projectVersion: row.version, schema: LANDING_SCHEMA, format, sourceHash, files: filesCount, atomicSource: "index.html/styles.css/app.js/landing.json + assets", thirdParty: landingUsesThreeRuntime(doc) ? ["Three.js 0.188.0 (MIT)"] : [], fonts: ["OFL 1.1"] },
      });
      artifact = artifactSummary(registered);
    }
    let assetRef: JsonObject | null = null;
    if (params.saveToLibrary !== false) {
      try {
        const saved = await this.engine.assets.save({
          companyId, clientId: row.clientId, campaignId: row.campaignId,
          kind: format === "json" ? "document" : "editable-project",
          name: `${doc.name} — landing v${row.version} (${format})`,
          description: `Exportação ${format} da landing page ${doc.name} (${doc.archetype}), com código-fonte editável e assets locais.`,
          tags: ["landing-page", "export", format, doc.archetype],
          bytes: await readFile(outPath),
          filename,
          contentType,
          provenance: { source: "landing-export", tool: TOOLS.landingPageExport, engine: "landing", projectId: row.id, projectVersion: row.version, format, sourceHash },
          license: { type: "original-work", holder: doc.brandName, commercialUse: true, attributionRequired: false },
          metadata: { format, projectId: row.id, version: row.version, files: filesCount, sourceHash },
          status: "approved", approved: true, createdBy: jobCtx?.job.agentId ?? null,
        });
        assetRef = { assetId: saved.id, filename: saved.filename, contentType: saved.contentType, byteSize: saved.byteSize, sha256: saved.sha256 };
      } catch (err) {
        warnings.push(`Exportação não salva na biblioteca: ${errorMessageOf(err)}`);
      }
    }
    await report(96, "Exportação da landing page concluída");
    return {
      projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
      format, filename, contentType, byteSize: bytes, files: filesCount, sourceHash, artifact, asset: assetRef,
      previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id),
      formatsAvailable: ["zip", "html", "react", "astro", "json"],
      warnings,
      limitations: [
        "O ZIP estático e o HTML único são autocontidos e independentes do SquadIA; funcionam offline (exceto envio de formulário para endpoint externo configurado).",
        "Projetos React/Astro são projetos-fonte que exigem npm install/build no ambiente do desenvolvedor; o site estático é a saída principal.",
        format === "html" ? "No HTML único, fontes e imagens são embutidas em data URIs, o que aumenta o tamanho do arquivo." : "Ativos e fontes são arquivos locais no pacote, sem CDN.",
      ],
    };
  }

  private async resolveLandingSecret(companyId: string, configPath: string, params: Record<string, unknown>, name: string): Promise<string | undefined> {
    const creds = lrec(params.credentials);
    const ref = lfirst(params[`${name}Ref`], creds[`${name}Ref`]);
    if (ref) {
      try {
        const value = await this.engine.host.resolveSecret(ref, { companyId, configPath });
        return value || undefined;
      } catch (err) {
        throw new CreativeError("landing_publish_secret_unavailable", `Não foi possível resolver o segredo ${name} (${configPath}): ${errorMessageOf(err)}`);
      }
    }
    const direct = lfirst(params[name], creds[name], lrec(params.config)[name]);
    return direct || undefined;
  }

  private async executeLandingPublish(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc, metaLanding } = await this.loadLandingProject(companyId, params);
    const adapter = normalizeAdapterName(params.adapter ?? "local");
    const authorize = params.authorize === true;
    const slug = `${landingSlug(doc.brandName || doc.name, "landing")}-${sha256Hex(`${companyId}:${row.id}`).slice(0, 8)}`;
    const workDir = jobCtx?.workDir ?? path.join(this.engine.layout.tmp, `landing-publish-${newId().slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    if (adapter === "local") {
      await report(15, "Gerando site estático para publicação local");
      const siteDir = path.join(this.engine.layout.root, "landing-published", safeSegment(companyId, "company"), slug);
      await rm(siteDir, { recursive: true, force: true }).catch(() => undefined);
      const leadEndpoint = `/api/squadia/creative/landing/sites/${slug}/leads`;
      const eventsEndpoint = `/api/squadia/creative/landing/sites/${slug}/events`;
      const built = await this.materializeLandingSite(companyId, doc, siteDir, {
        preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId },
        leadEndpoint, eventsEndpoint, publicSiteId: slug, includeSource: false, includeReadme: false, includeNotice: false, version: row.version,
      });
      const forms = doc.forms.map(({ id, webhookUrl, assignSdr }) => ({
        id, webhookUrl, assignSdr: assignSdr !== false,
      }));
      const assignSdr = forms.some((form) => form.assignSdr);
      const siteMeta = {
        schema: "squadia.landing.site.v1",
        slug,
        companyId,
        projectId: row.id,
        projectVersion: row.version,
        name: doc.name,
        brandName: doc.brandName,
        archetype: doc.archetype,
        sourceHash: doc.sourceHash,
        publishedAt: nowIso(),
        leadEndpoint,
        eventsEndpoint,
        assignSdr, forms,
        integrations: {
          ...(doc.integrations.crmWebhookUrl ? { crmWebhookUrl: doc.integrations.crmWebhookUrl } : {}),
          ...(doc.integrations.cdpWebhookUrl ? { cdpWebhookUrl: doc.integrations.cdpWebhookUrl } : {}),
          ...(doc.integrations.webhookUrl ? { webhookUrl: doc.integrations.webhookUrl } : {}),
          ...(doc.integrations.analyticsWebhookUrl ? { analyticsWebhookUrl: doc.integrations.analyticsWebhookUrl } : {}),
        },
        files: built.files.map((f) => f.path),
      };
      await writeFile(path.join(siteDir, "site.json"), JSON.stringify(siteMeta, null, 2), "utf8");
      const bytes = built.files.reduce((sum, f) => sum + f.bytes.length, 0);
      const siteUrl = `/api/squadia/creative/landing/sites/${slug}/`;
      const publishedAt = nowIso();
      await this.updateLandingProjectMeta(row, {
        publication: {
          ...lrec(metaLanding.publication),
          local: { slug, siteUrl, indexUrl: `${siteUrl}index.html`, leadEndpoint, eventsEndpoint, publishedAt, projectVersion: row.version, sourceHash: doc.sourceHash },
          latest: { adapter: "local", url: siteUrl, publishedAt, projectVersion: row.version, sourceHash: doc.sourceHash },
        } as JsonObject,
      }).catch((err) => this.engine.logger.warn(`Falha ao atualizar publicação local: ${errorMessageOf(err)}`));
      await report(96, "Site publicado localmente");
      return {
        projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
        adapter: "local", published: true, status: "published", url: siteUrl, indexUrl: `${siteUrl}index.html`,
        publicSiteId: slug, leadEndpoint, eventsEndpoint, filesUploaded: built.files.length, bytesUploaded: bytes,
        publishedAt, sourceHash: doc.sourceHash, sdrDistribution: assignSdr, artifact: null,
        notes: [
          "Site estático servido pelo servidor local do SquadIA em rota pública com CSP restritiva e sem exigir sessão.",
          "Formulários enviam leads para o endpoint local com consentimento, honeypot, rate limit, UTMs, webhook/CRM/CDP e distribuição ao SDR.",
          "Para publicar em domínio público externo, use um adaptador externo com authorize=true e credenciais no cofre de segredos.",
        ],
        warnings: built.warnings,
      };
    }
    // External adapters require explicit authorization and use secrets from the host vault/refs.
    await report(10, `Preparando publicação em ${adapter}`);
    const missingDestinations = missingLandingDestinations(doc);
    const staticBuilt = await this.buildLandingSiteFiles(companyId, doc, { preview: false, scope: { clientId: row.clientId, campaignId: row.campaignId }, includeNotice: true });
    const publishFiles: LandingPublishFile[] = staticBuilt.files.filter((f) => f.path !== "landing.json" && f.path !== "README.md" && f.path !== "NOTICE.txt");
    if (!authorize) {
      return {
        projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
        adapter, published: false, authorizationRequired: true, status: "authorization_required",
        message: `Publicação externa em ${adapter} exige autorização explícita do usuário. Revise o plano e chame novamente com authorize=true.`,
        plan: {
          missingDestinations,
          adapter, siteName: lfirst(params.siteName, slug), files: publishFiles.map((f) => ({ path: f.path, bytes: f.bytes.length })) as unknown as JsonObject[],
          totalFiles: publishFiles.length, totalBytes: publishFiles.reduce((sum, f) => sum + f.bytes.length, 0),
          credentialsPolicy: "Use tokenRef/accessKeyIdRef/secretAccessKeyRef (cofre de segredos do Paperclip) ou configure as credenciais com segurança; credenciais nunca são gravadas em logs ou resultados.",
          sourceHash: doc.sourceHash,
        },
      };
    }
    if (missingDestinations.length) {
      throw new CreativeError("landing_destination_required",
        "Configure um endpoint HTTPS ou WhatsApp para cada formulário antes de publicar: " + missingDestinations.join(", "),
        { missingDestinations });
    }
    await report(28, "Resolvendo credenciais protegidas e enviando arquivos");
    const configPath = `landing.publish.${adapter}`;
    const siteName = lfirst(params.siteName, slug);
    const token = await this.resolveLandingSecret(companyId, configPath, params, "token");
    const accessKeyId = await this.resolveLandingSecret(companyId, configPath, params, "accessKeyId");
    const secretAccessKey = await this.resolveLandingSecret(companyId, configPath, params, "secretAccessKey");
    const sessionToken = await this.resolveLandingSecret(companyId, configPath, params, "sessionToken");
    const webhookSecret = await this.resolveLandingSecret(companyId, configPath, params, "webhookSecret");
    const config = {
      authorization: true,
      apiBaseUrl: lstr(params.apiBaseUrl) || undefined,
      token, siteName, branch: lstr(params.branch) || undefined, teamId: lstr(params.teamId) || undefined,
      projectName: lfirst(params.projectName, siteName), accountId: lstr(params.accountId) || undefined, siteId: lstr(params.siteId) || undefined,
      endpoint: lfirst(params.endpoint, params.deployHookUrl) || undefined, bucket: lstr(params.bucket) || undefined, region: lstr(params.region) || undefined,
      prefix: lstr(params.prefix) || undefined, accessKeyId, secretAccessKey, sessionToken,
      publicBaseUrl: lstr(params.publicBaseUrl) || undefined, webhookSecret, commitMessage: lstr(params.commitMessage) || undefined,
    };
    const result = await publishToExternalAdapter({ adapter: adapter as Exclude<LandingPublishAdapter, "local">, files: publishFiles, config });
    const publishedAt = nowIso();
    let artifact: JsonObject | null = null;
    try {
      const reportPath = path.join(workDir, `landing-publish-${adapter}-v${row.version}.json`);
      const sanitizedResult = { adapter: result.adapter, url: result.url, deploymentId: result.deploymentId ?? null, filesUploaded: result.filesUploaded, bytesUploaded: result.bytesUploaded, publishedAt, projectId: row.id, projectVersion: row.version, sourceHash: doc.sourceHash, details: result.details, warnings: result.warnings };
      await writeFile(reportPath, JSON.stringify(sanitizedResult, null, 2), "utf8");
      const registered = await this.engine.artifacts.registerFile({
        sourcePath: reportPath,
        filename: sanitizeFilename(`${slugFromFilename(row.name)}-publish-${adapter}-v${row.version}.json`, "landing-publish", ".json"),
        contentType: "application/json",
        context: { companyId, issueId, jobId: jobCtx?.job.id ?? null, runId: jobCtx?.job.runId ?? null, agentId: jobCtx?.job.agentId ?? null },
        metadata: { tool: TOOLS.landingPagePublish, engine: "landing", projectId: row.id, projectVersion: row.version, adapter, kind: "landing-publish-report", sourceHash: doc.sourceHash },
      });
      artifact = artifactSummary(registered);
    } catch (err) {
      this.engine.logger.warn(`Relatório de publicação não registrado: ${errorMessageOf(err)}`);
    }
    await this.updateLandingProjectMeta(row, {
      publication: {
        ...lrec(metaLanding.publication),
        external: { adapter, url: result.url, deploymentId: result.deploymentId ?? null, publishedAt, projectVersion: row.version, sourceHash: doc.sourceHash },
        latest: { adapter, url: result.url, publishedAt, projectVersion: row.version, sourceHash: doc.sourceHash },
      } as JsonObject,
    }).catch(() => undefined);
    await report(96, `Publicado em ${adapter}`);
    return {
      projectId: row.id, studioProjectId: row.id, projectVersion: row.version, engine: "landing", schema: LANDING_SCHEMA,
      adapter, published: true, status: "published", url: result.url, deploymentId: result.deploymentId ?? null,
      filesUploaded: result.filesUploaded, bytesUploaded: result.bytesUploaded, publishedAt, sourceHash: doc.sourceHash,
      artifact, warnings: [...staticBuilt.warnings, ...result.warnings],
      details: result.details as unknown as JsonObject,
      limitations: [
        "Adaptadores externos usam as APIs oficiais dos provedores e exigem credenciais válidas configuradas no cofre de segredos; nenhum provedor é obrigatório.",
        "Credenciais nunca são incluídas na resposta, nos logs ou nos artefatos; apenas o resultado sanitizado do deployment é retornado.",
      ],
    };
  }

  private async executeLandingAbTest(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void> }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const { row, doc } = await this.loadLandingProject(companyId, params);
    const action = lstr(params.action).toLowerCase() || (Array.isArray(params.results) ? "evaluate" : "create");
    if (action === "list") {
      return {
        projectId: row.id, version: row.version, engine: "landing", schema: LANDING_AB_SCHEMA,
        tests: doc.abTests as unknown as JsonObject[],
        previewUrls: doc.abTests.map((t) => ({ testId: t.id, variants: t.variants.map((v) => ({ id: v.id, name: v.name, previewUrl: `${this.landingPreviewUrl(row.id, companyId)}?variant=${encodeURIComponent(v.id)}` })) })) as unknown as JsonObject[],
      };
    }
    if (action === "evaluate") {
      const testId = lstr(params.testId) || doc.abTests[0]?.id;
      const test = doc.abTests.find((t) => t.id === testId);
      if (!test) throw new CreativeError("landing_ab_test_not_found", "Nenhum teste A/B encontrado. Crie um com action=create antes de avaliar.");
      const resultsInput = (larr(params.results).length > 0 ? larr(params.results) : larr(test.results as unknown)).map((entry) => lrec(entry));
      const results = resultsInput.map((r) => ({ variant: lfirst(r.variant, "a"), visitors: Math.max(0, Math.round(lnum(r.visitors) ?? 0)), conversions: Math.max(0, Math.round(lnum(r.conversions) ?? 0)) })).filter((r) => r.visitors > 0);
      if (results.length === 0) {
        return { projectId: row.id, version: row.version, engine: "landing", schema: LANDING_AB_SCHEMA, testId: test.id, evaluated: false, message: "Sem resultados observados. Forneça results [{variant, visitors, conversions}] reais; nenhum vencedor é declarado sem dados.", evaluation: null };
      }
      const evaluation = evaluateAbTest(results);
      const nextTests: LandingAbTest[] = doc.abTests.map((t) => (t.id === test.id ? { ...t, results, evaluation, status: lrec(evaluation).significant === true ? "completed" : t.status, updatedAt: nowIso() } : t));
      const persisted = await this.persistLandingProject({ companyId, existing: row, doc: normalizeLandingDocument({ ...doc, abTests: nextTests }, doc), note: `landing:ab-test:evaluate:${test.id}`, extraMeta: { lastAction: "ab-test-evaluate", testId: test.id } });
      await report(96, "Avaliação estatística concluída");
      return {
        projectId: row.id, studioProjectId: row.id, version: persisted.row.version, engine: "landing", schema: LANDING_AB_SCHEMA,
        testId: test.id, name: test.name, evaluated: true, results, evaluation,
        tests: persisted.doc.abTests as unknown as JsonObject[],
        previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id),
        sourceHash: persisted.doc.sourceHash,
        method: "Teste z de duas proporções (aproximação normal) sobre a taxa de conversão; mínimo de 30 visitantes por variante e ≥5 conversões para significância prática.",
        limitations: ["A avaliação usa apenas resultados reais fornecidos (analytics/eventos do site publicado); não inventa dados nem declara vencedor sem significância."],
      };
    }
    await report(20, "Montando variante B e configurando atribuição");
    const testId = lfirst(params.testId, `hero-test`);
    const baseId = landingSlug(testId, "test").slice(0, 40);
    let name = lfirst(params.name, "Teste A/B do hero");
    let hypothesis = lfirst(params.hypothesis, "Uma variação de headline/CTA aumenta a conversão principal sem prejudicar a clareza.");
    const metric = lfirst(params.metric, "lead_submit");
    let changes: Array<{ op: Record<string, unknown> }> = [];
    const variantInput = lrec(params.variant);
    const variantOps: Array<Record<string, unknown>> = [];
    if (Object.keys(variantInput).length > 0) {
      const hero = doc.sections.find((s) => s.type === "hero") ?? doc.sections[0];
      const props: Record<string, unknown> = {};
      for (const key of ["headline", "subheadline", "eyebrow"]) {
        if (typeof variantInput[key] === "string") props[key] = variantInput[key];
      }
      if (Object.keys(props).length > 0 && hero) variantOps.push({ type: "update_section", sectionId: hero.id, patch: { props } });
      const cta = lfirst(variantInput.primaryCta, variantInput.cta);
      if (cta) variantOps.push({ type: "set_cta", text: cta });
      if (Object.keys(lrec(variantInput.palette)).length > 0) variantOps.push({ type: "set_theme", palette: lrec(variantInput.palette) });
    }
    for (const entry of larr(params.changes)) {
      const r = lrec(entry);
      variantOps.push(r.op && typeof r.op === "object" ? lrec(r.op) : r);
    }
    if (lstr(params.instruction)) variantOps.push(...parseLandingInstruction(lstr(params.instruction), doc));
    changes = variantOps.filter((op) => Object.keys(op).length > 0).map((op) => ({ op }));
    if (changes.length === 0) {
      throw new CreativeError("landing_ab_variant_required", "Informe alterações para a variante B (variant {headline, subheadline, primaryCta, palette}, changes[] ou instruction).");
    }
    const existingTest = doc.abTests.find((t) => t.id === baseId);
    if (existingTest) {
      name = existingTest.name;
      hypothesis = existingTest.hypothesis;
    }
    const previousA = existingTest?.variants.find((v) => v.id === "a") ?? { id: "a", name: "Controle", weight: 50, changes: [] as Array<{ op: Record<string, unknown> }> };
    const test: LandingAbTest = {
      id: baseId,
      name: name.slice(0, 120),
      hypothesis: hypothesis.slice(0, 400),
      metric: metric.slice(0, 60),
      status: "running",
      variants: [
        { id: "a", name: previousA.name || "Controle", weight: 50, changes: previousA.changes ?? [] },
        { id: "b", name: lfirst(variantInput.name, "Variação B").slice(0, 80), weight: 50, changes },
      ],
      createdAt: existingTest?.createdAt ?? nowIso(),
      updatedAt: nowIso(),
    };
    const nextTests = existingTest ? doc.abTests.map((t) => (t.id === test.id ? test : t)) : [...doc.abTests, test];
    const persisted = await this.persistLandingProject({
      companyId, existing: row, doc: normalizeLandingDocument({ ...doc, abTests: nextTests }, doc), note: `landing:ab-test:create:${test.id}`,
      extraMeta: { lastAction: "ab-test-create", testId: test.id },
    });
    await report(96, "Teste A/B configurado e versionado");
    return {
      projectId: row.id, studioProjectId: row.id, version: persisted.row.version, engine: "landing", schema: LANDING_AB_SCHEMA,
      test: test as unknown as JsonObject, tests: persisted.doc.abTests as unknown as JsonObject[],
      previewUrls: test.variants.map((v) => ({ id: v.id, name: v.name, previewUrl: `${this.landingPreviewUrl(row.id, companyId)}?variant=${encodeURIComponent(v.id)}` })) as unknown as JsonObject[],
      previewUrl: this.landingPreviewUrl(row.id, companyId), editorUrl: this.landingEditorUrl(row.id), sourceHash: persisted.doc.sourceHash,
      routing: { assignment: "hash determinístico de visitorId + testId persistido em localStorage; suporta ?variant=b para QA", persistence: "localStorage squadia_landing_ab_<testId>", tracking: "variant e ab_test enviados em leads e eventos (sem PII)" },
      resultsRequired: [{ variant: "a", visitors: 0, conversions: 0 }, { variant: "b", visitors: 0, conversions: 0 }],
      limitations: ["Nenhum resultado ou vencedor é inventado; colete dados reais do site publicado e avalie com action=evaluate e results."],
    };
  }

  private async executeLandingAnalyzeReference(params: Record<string, unknown>, runCtx: RunCtxLike, jobCtx?: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal }): Promise<JsonObject> {
    const companyId = runCtx.companyId;
    const report = async (p: number, l: string) => { if (jobCtx) await jobCtx.report(p, l).catch(() => undefined); };
    const workDir = jobCtx?.workDir ?? path.join(this.engine.layout.tmp, `landing-reference-${newId().slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    const clientId = lstr(params.clientId) || null;
    const campaignId = lstr(params.campaignId) || null;
    await report(12, "Coletando referência (imagem, HTML estático ou traços declarados)");
    let assetId: string | null = null;
    let imageBytes: Buffer | null = null;
    let imageContentType = "";
    let filename = "";
    if (lstr(params.assetId)) {
      const asset = await this.engine.db.getAsset(lstr(params.assetId)).catch(() => null);
      if (!asset || asset.companyId !== companyId) throw new CreativeError("landing_reference_asset_not_found", `Ativo ${lstr(params.assetId)} não encontrado na biblioteca da empresa.`);
      if (asset.status === "archived") throw new CreativeError("landing_reference_asset_archived", "Ativo de referência está arquivado.");
      if (asset.clientId && asset.clientId !== clientId) throw new CreativeError("landing_cross_client_forbidden", "Ativo de referência pertence a outro cliente.");
      if (asset.campaignId && asset.campaignId !== campaignId) throw new CreativeError("landing_cross_campaign_forbidden", "Ativo de referência pertence a outra campanha.");
      assetId = asset.id;
      imageBytes = await readFile(asset.filePath).catch(() => null);
      imageContentType = asset.contentType;
      filename = asset.filename;
    } else {
      const source = pickSourceInput(params.source);
      if (source) {
        const resolved = await this.engine.resolveSourceFor(companyId, workDir)(source);
        imageBytes = resolved.bytes ?? await readFile(resolved.filePath);
        imageContentType = resolved.contentType || "application/octet-stream";
        filename = resolved.filename || "reference";
      }
    }
    let imageStats: { width: number; height: number; palette: string[]; brightness: number; saturation: number; contrast: number } | null = null;
    if (imageBytes && /^image\//i.test(imageContentType)) {
      try {
        const meta = await sharp(imageBytes).metadata();
        const { data, info } = await sharp(imageBytes).removeAlpha().resize(48, 48, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
        const pixels = info.width * info.height;
        const channels = info.channels;
        let lumSum = 0; let lumSq = 0; let satSum = 0;
        const buckets = new Map<string, number>();
        for (let i = 0; i < pixels; i += 1) {
          const r = data[i * channels] ?? 0, g = data[i * channels + 1] ?? 0, b = data[i * channels + 2] ?? 0;
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          lumSum += lum; lumSq += lum * lum;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          satSum += mx === 0 ? 0 : (mx - mn) / mx;
          const key = `${Math.round(r / 32) * 32},${Math.round(g / 32) * 32},${Math.round(b / 32) * 32}`;
          buckets.set(key, (buckets.get(key) ?? 0) + 1);
        }
        const mean = lumSum / pixels;
        const std = Math.sqrt(Math.max(0, lumSq / pixels - mean * mean));
        imageStats = {
          width: meta.width ?? 0, height: meta.height ?? 0,
          palette: [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([key]) => {
            const [r, g, b] = key.split(",").map(Number);
            return `#${[r ?? 0, g ?? 0, b ?? 0].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
          }),
          brightness: Math.round(mean * 100) / 100,
          saturation: Math.round((satSum / pixels) * 1000) / 10,
          contrast: Math.round(std * 100) / 100,
        };
      } catch (err) {
        this.engine.logger.warn(`Análise de pixels da referência falhou: ${errorMessageOf(err)}`);
      }
    }
    const html = lstr(params.html);
    const traits: Record<string, unknown> = { ...lrec(params.traits) };
    if (html) {
      const headings = Array.from(html.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)).map((m) => m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 12);
      const sections = Array.from(html.matchAll(/<(section|header|footer|main|nav|article)\b/gi)).map((m) => m[1]!.toLowerCase());
      const colors = Array.from(new Set((html.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((c) => c.toUpperCase()))).slice(0, 12);
      traits.htmlAnalysis = {
        headingCount: headings.length, headings: headings.slice(0, 8),
        headingsByTag: { h1: (html.match(/<h1\b/gi) ?? []).length, h2: (html.match(/<h2\b/gi) ?? []).length, h3: (html.match(/<h3\b/gi) ?? []).length },
        landmarks: Array.from(new Set(sections)), images: (html.match(/<img\b/gi) ?? []).length, forms: (html.match(/<form\b/gi) ?? []).length,
        buttons: (html.match(/<button\b/gi) ?? []).length, links: (html.match(/<a\b/gi) ?? []).length,
        colors, usesAnimation: /animation|@keyframes|transition|gsap|scroll-trigger|intersectionobserver/i.test(html),
        externalScripts: (html.match(/<script[^>]+src=["']https?:/gi) ?? []).length,
        note: "HTML analisado estaticamente; nenhum script foi executado e nenhuma URL foi baixada.",
      };
      if (!traits.sections && Array.from(new Set(sections)).length > 0) traits.sections = Array.from(new Set(sections));
      if (!traits.palette && colors.length > 0) traits.palette = colors.slice(0, 8);
    }
    const description = lstr(params.description);
    let visionSummary: Record<string, unknown> | null = null;
    let visionReason: string | null = null;
    if (imageBytes && imageContentType.startsWith("image/") && params.visualReview !== false && params.authorizeSpend === true) {
      const config = await this.engine.loadConfig(companyId);
      const vision = await this.engine.buildVisionContext(config, companyId, jobCtx?.job.id ?? null, workDir, jobCtx?.signal, true, lstr(params.visionProvider) || null);
      if (vision.available && vision.call) {
        try {
          await report(48, "Analisando referência com visão multimodal");
          const result = await vision.call({
            systemPrompt: "Você analisa referências visuais de web design para extrair princípios (não copiar). Responda apenas com JSON válido.",
            prompt: `Analise esta referência visual de landing page (${lstr(params.platform) || "referência"}). Retorne JSON: {"mood": "...", "layoutPatterns": ["..."], "typography": "...", "sections": ["..."], "motion": ["..."], "palette": ["#..."], "strengths": ["..."], "risksToAvoid": ["..."]}. Descreva princípios abstratos; não reproduza conteúdo proprietário.`,
            imageBuffer: imageBytes,
            contentType: imageContentType,
          });
          visionSummary = lrec(result.parsed ?? {});
        } catch (err) {
          visionReason = `Revisão multimodal falhou: ${errorMessageOf(err)}`;
        }
      } else {
        visionReason = vision.reason ?? "Provedor de visão indisponível.";
      }
    } else if (params.visualReview !== false) {
      visionReason = params.authorizeSpend === true ? "Nenhuma imagem fornecida para análise multimodal." : "Revisão multimodal não autorizada (authorizeSpend=true necessário).";
    }
    await report(68, "Consolidando princípios e política de originalidade");
    const analysis = buildLandingReferenceAnalysis({
      name: lfirst(params.name, filename, "Referência visual"),
      platform: lstr(params.platform) || "custom",
      sourceUrl: lstr(params.sourceUrl) || undefined,
      description: description || undefined,
      traits,
      imageStats,
      visionSummary,
    });
    let memoryId: string | null = null;
    try {
      const saved = await this.engine.memory.save({
        companyId, clientId, campaignId, kind: "style-reference",
        name: `Referência: ${analysis.name}`.slice(0, 160),
        description: analysis.learnFrom.join(" ").slice(0, 500),
        tags: ["landing-page", "reference", analysis.platform, "originality"],
        scope: clientId ? "client" : campaignId ? "campaign" : "company",
        assetId,
        content: { analysis, schema: LANDING_REFERENCE_SCHEMA, imageStats, htmlAnalysis: lrec(traits.htmlAnalysis) } as unknown as JsonObject,
        approved: true,
        createdBy: runCtx.agentId ?? null,
      });
      memoryId = saved.id;
    } catch (err) {
      this.engine.logger.warn(`Memória da referência não salva: ${errorMessageOf(err)}`);
    }
    await report(96, "Análise de referência concluída");
    return {
      analysisId: memoryId,
      memoryId,
      engine: "landing",
      schema: LANDING_REFERENCE_SCHEMA,
      analysis: analysis as unknown as JsonObject,
      imageStats: (imageStats ?? null) as unknown as JsonObject,
      htmlAnalysis: lrec(traits.htmlAnalysis) as JsonObject,
      usedVision: Boolean(visionSummary),
      visionSummary: (visionSummary ?? null) as unknown as JsonObject,
      source: { assetId, filename: filename || null, dimensions: imageStats ? { width: imageStats.width, height: imageStats.height } : null },
      limitations: [
        visionReason ?? (visionSummary ? "Análise multimodal executada via Provider Gateway." : "Análise determinística por pixels/estrutura; visão multimodal opcional."),
        "Nenhuma URL externa é baixada automaticamente; sourceUrl é apenas metadado de atribuição.",
        "A referência orienta princípios de composição/ritmo/contraste; nunca copie layout, texto, imagens ou identidade de terceiros.",
      ],
    };
  }

  // --- Landing Page job executors + tool entrypoints ---

  private landingRunCtx(job: JobRow): RunCtxLike {
    return {
      companyId: job.companyId,
      ...(job.agentId ? { agentId: job.agentId } : {}),
      ...(job.runId ? { runId: job.runId } : {}),
      ...(job.projectId ? { projectId: job.projectId } : {}),
    };
  }

  private async landingJobSetup(job: JobRow, ctx: JobExecutionContext, label: string): Promise<{ params: Record<string, unknown>; workDir: string; jobCtx: { job: JobRow; workDir: string; report: (p: number, l: string) => Promise<void>; signal?: AbortSignal } }> {
    const params = this.engine.jobParams(job);
    const workDir = job.workDir || path.join(this.engine.layout.tmp, `landing-${job.id}`);
    await mkdir(workDir, { recursive: true });
    await ctx.report(4, label);
    return { params, workDir, jobCtx: { job, workDir, report: ctx.report.bind(ctx), signal: ctx.signal } };
  }

  public async execLandingCreate(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Criando landing page");
    return this.executeLandingCreate(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingEdit(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Editando landing page");
    return this.executeLandingEdit(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingPreview(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Gerando preview da landing page");
    return this.executeLandingPreview(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingRender(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Renderizando landing page");
    return this.executeLandingRender(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingAudit(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Auditando landing page");
    return this.executeLandingAudit(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingOptimize(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Otimizando landing page");
    return this.executeLandingOptimize(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingExport(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Exportando landing page");
    return this.executeLandingExport(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingPublish(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Publicando landing page");
    return this.executeLandingPublish(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingAbTest(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Configurando teste A/B");
    return this.executeLandingAbTest(params, this.landingRunCtx(job), jobCtx);
  }
  public async execLandingAnalyzeReference(job: JobRow, ctx: JobExecutionContext): Promise<JsonObject> {
    const { params, jobCtx } = await this.landingJobSetup(job, ctx, "Analisando referência visual");
    return this.executeLandingAnalyzeReference(params, this.landingRunCtx(job), jobCtx);
  }

  async landingPageCreateTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.create", TOOLS.landingPageCreate, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }
  async landingPageEditTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.edit", TOOLS.landingPageEdit, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }
  async landingPagePreviewTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.preview", TOOLS.landingPagePreview, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }
  async landingPageRenderTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.render", TOOLS.landingPageRender, params, runCtx, { issueId, timeoutMs: 20 * 60_000 });
  }
  async landingPageAuditTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.audit", TOOLS.landingPageAudit, params, runCtx, { issueId, timeoutMs: 20 * 60_000 });
  }
  async landingPageOptimizeTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.optimize", TOOLS.landingPageOptimize, params, runCtx, { issueId, timeoutMs: 30 * 60_000 });
  }
  async landingPageExportTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.export", TOOLS.landingPageExport, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }
  async landingPagePublishTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.publish", TOOLS.landingPagePublish, params, runCtx, { issueId, timeoutMs: 15 * 60_000 });
  }
  async landingPageAbTestTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.ab-test", TOOLS.landingPageAbTest, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }
  async landingPageAnalyzeReferenceTool(params: Record<string, unknown>, runCtx: RunCtxLike): Promise<JsonObject> {
    const issueId = await this.engine.resolveIssueId(params.issueId, runCtx);
    return this.engine.enqueueAndWait("landing.analyze-reference", TOOLS.landingPageAnalyzeReference, params, runCtx, { issueId, timeoutMs: 10 * 60_000 });
  }

  async getLandingProjectPayload(companyId: string, params: Record<string, unknown>): Promise<JsonObject> {
    const { row, doc, metaLanding } = await this.loadLandingProject(companyId, params);
    const versions = await this.engine.db.listStudioVersions(row.id, companyId, lnum(params.versionLimit) ?? 30);
    return {
      project: this.engine.studioProjectPayload(row, true),
      document: doc as unknown as JsonObject,
      landing: lrec(lrec(normalizeStudioDocument(row.document).metadata).landing) as JsonObject,
      files: lrec(metaLanding.files) as JsonObject,
      publication: lrec(metaLanding.publication) as JsonObject,
      lastAudit: lrec(metaLanding.lastAudit) as JsonObject,
      lastRender: lrec(metaLanding.lastRender) as JsonObject,
      previewUrl: this.landingPreviewUrl(row.id, companyId),
      editorUrl: this.landingEditorUrl(row.id),
      sourceHash: doc.sourceHash ?? null,
      versions: versions.map((v) => ({
        id: v.id, version: v.version, sha256: v.sha256, summary: v.summary, createdAt: v.createdAt,
        ...(params.includeVersionDocuments === true ? { document: lrec(lrec(normalizeStudioDocument(v.document).metadata).landing).document ?? null } : {}),
      })) as unknown as JsonObject[],
    };
  }

}
