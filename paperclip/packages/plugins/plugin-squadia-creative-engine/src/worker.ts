import { definePlugin, runWorker, type ToolResult, type ToolRunContext } from "@paperclipai/plugin-sdk";
import { TOOLS } from "./constants.js";
import { CreativeEngine } from "./engine.js";
import { serializeError } from "./errors.js";
import manifest from "./manifest.js";
import { createPaperclipEngineAdapter } from "./paperclip-adapter.js";
import type { HostBridge, JsonObject } from "./types.js";

export function createHostBridge(ctx: Parameters<typeof createPaperclipEngineAdapter>[0]): HostBridge {
  return createPaperclipEngineAdapter(ctx);
}

export async function dispatchTool(
  engine: CreativeEngine,
  name: string,
  params: JsonObject,
  runCtx: { companyId: string; agentId?: string; runId?: string; projectId?: string },
): Promise<JsonObject> {
  switch (name) {
    case TOOLS.systemInfo:
      return engine.systemInfo(runCtx.companyId);
    case TOOLS.componentsStatus:
      return engine.componentsStatus();
    case TOOLS.componentsInstall:
      return engine.componentsInstall(params, runCtx);
    case TOOLS.brandGet:
      return engine.brandGet(runCtx.companyId);
    case TOOLS.brandSet:
      return engine.brandSet(runCtx.companyId, params);
    case TOOLS.templateList:
      return engine.templatesList(runCtx.companyId);
    case TOOLS.templateSave:
      return engine.templatesSave(runCtx.companyId, params);
    case TOOLS.generateImage:
      return engine.generateImage(params, runCtx);
    case TOOLS.editImage:
      return engine.editImageTool(params, runCtx);
    case TOOLS.generateCarousel:
      return engine.generateCarousel(params, runCtx);
    case TOOLS.composeVideo:
      return engine.composeVideoTool(params, runCtx);
    case TOOLS.generateMotionGraphics:
      return engine.motionGraphics(params, runCtx);
    case TOOLS.generateVoiceover:
      return engine.voiceover(params, runCtx);
    case TOOLS.transcribeAudio:
      return engine.transcribe(params, runCtx);
    case TOOLS.generateSubtitles:
      return engine.generateSubtitlesTool(params, runCtx);
    case TOOLS.mixAudio:
      return engine.mixAudioTool(params, runCtx);
    case TOOLS.createDocument:
      return engine.createDocumentTool(params, runCtx);
    case TOOLS.createPresentation:
      return engine.createPresentationTool(params, runCtx);
    case TOOLS.render:
      return engine.renderTool(params, runCtx);
    case TOOLS.convertFile:
      return engine.convertFileTool(params, runCtx);
    case TOOLS.validateArtifact:
      return engine.validateArtifactTool(params, runCtx);
    case TOOLS.registerArtifact:
      return engine.registerArtifactTool(params, runCtx);
    case TOOLS.requestApproval:
      return engine.requestApprovalTool(params, runCtx);
    case TOOLS.listArtifacts:
      return engine.listArtifacts(runCtx.companyId, params, runCtx);
    case TOOLS.jobStatus: {
      const jobId = typeof params.jobId === "string" ? params.jobId : "";
      return engine.jobStatus(jobId, runCtx.companyId, params.includeEvents === true);
    }
    case TOOLS.jobWait: {
      const jobId = typeof params.jobId === "string" ? params.jobId : "";
      const timeoutMs = typeof params.timeoutMs === "number" ? params.timeoutMs : undefined;
      return engine.jobWait(jobId, runCtx.companyId, timeoutMs);
    }
    case TOOLS.jobCancel: {
      const jobId = typeof params.jobId === "string" ? params.jobId : "";
      return engine.jobCancel(jobId, runCtx.companyId);
    }
    case TOOLS.jobsList:
      return engine.jobsList(runCtx.companyId, params);
    case TOOLS.artDirection:
      return engine.artDirectionTool(params, runCtx);
    case TOOLS.artDirectionGet:
      return engine.artDirectionGetTool(params, runCtx);
    case TOOLS.sceneSave:
      return engine.sceneSaveTool(params, runCtx);
    case TOOLS.sceneGet:
      return engine.sceneGetTool(params, runCtx);
    case TOOLS.sceneList:
      return engine.sceneListTool(params, runCtx);
    case TOOLS.sceneAdapt:
      return engine.sceneAdaptTool(params, runCtx);
    case TOOLS.sceneRender:
      return engine.sceneRenderTool(params, runCtx);
    case TOOLS.generateAsset:
      return engine.generateAssetTool(params, runCtx);
    case TOOLS.editAsset:
      return engine.editAssetTool(params, runCtx);
    case TOOLS.visualReview:
      return engine.visualReviewTool(params, runCtx);
    case TOOLS.videoStoryboard:
      return engine.videoStoryboardTool(params, runCtx);
    case TOOLS.renderVideoTimeline:
      return engine.renderVideoTimelineTool(params, runCtx);
    // Creative Studio & Advanced Media Engine (fb28)
    case TOOLS.studioProjectCreate:
      return engine.studioProjectCreate(params, runCtx);
    case TOOLS.studioProjectGet:
      return engine.studioProjectGet(runCtx.companyId, params);
    case TOOLS.studioProjectList:
      return engine.studioProjectList(runCtx.companyId, params);
    case TOOLS.studioProjectSave:
      return engine.studioProjectSave(params, runCtx);
    case TOOLS.studioProjectDelete:
      return engine.studioProjectDelete(params, runCtx);
    case TOOLS.studioLayerEdit:
      return engine.studioLayerEdit(params, runCtx);
    case TOOLS.studioRender:
      return engine.studioRender(params, runCtx);
    case TOOLS.studioOtioExport:
      return engine.studioOtioExport(params, runCtx);
    case TOOLS.studioOtioImport:
      return engine.studioOtioImport(params, runCtx);
    case TOOLS.studioVersion:
      return engine.studioVersionTool(params, runCtx);
    case TOOLS.assetLibrarySave:
      return engine.assetLibrarySave(params, runCtx);
    case TOOLS.assetLibraryList:
      return engine.assetLibraryList(runCtx.companyId, params);
    case TOOLS.assetLibraryGet:
      return engine.assetLibraryGet(runCtx.companyId, params);
    case TOOLS.assetLibraryUpdate:
      return engine.assetLibraryUpdate(params, runCtx);
    case TOOLS.providerCapabilities:
      return engine.providerCapabilities(runCtx.companyId);
    case TOOLS.mediaGenerate:
      return engine.mediaGenerate(params, runCtx);
    case TOOLS.designBridge:
      return engine.designBridge(params, runCtx);
    case TOOLS.blenderRender:
      return engine.blenderRender(params, runCtx);
    case TOOLS.blenderExport:
      return engine.blenderExport(params, runCtx);
    case TOOLS.productionRun:
      return engine.productionRun(params, runCtx);
    case TOOLS.productionGet:
      return engine.productionGet(runCtx.companyId, params);
    case TOOLS.productionList:
      return engine.productionList(runCtx.companyId, params);
    case TOOLS.recommendEngine:
      return engine.recommendEngine(runCtx.companyId, params);
    case TOOLS.orchestrate:
      return engine.orchestrateTool(params, runCtx);
    case TOOLS.memorySave:
      return engine.memorySaveTool(params, runCtx);
    case TOOLS.memoryList:
      return engine.memoryListTool(runCtx.companyId, params);
    case TOOLS.memoryGet:
      return engine.memoryGetTool(runCtx.companyId, params);
    case TOOLS.memoryUpdate:
      return engine.memoryUpdateTool(params, runCtx);
    case TOOLS.incrementalEdit:
      return engine.incrementalEditTool(params, runCtx);
    case TOOLS.providerUsage:
      return engine.providerUsageTool(runCtx.companyId, params);
    case TOOLS.videoAnalyze:
      return engine.videoAnalyzeTool(params, runCtx);
    case TOOLS.videoDecompose:
      return engine.videoDecomposeTool(params, runCtx);
    case TOOLS.storyboardExtract:
      return engine.storyboardExtractTool(params, runCtx);
    case TOOLS.cameraAnalyze:
      return engine.cameraAnalyzeTool(params, runCtx);
    case TOOLS.audioSeparate:
      return engine.audioSeparateTool(params, runCtx);
    case TOOLS.videoReferenceImport:
      return engine.videoReferenceImportTool(params, runCtx);
    case TOOLS.videoPlan:
      return engine.videoPlanTool(params, runCtx);
    case TOOLS.videoCompare:
      return engine.videoCompareTool(params, runCtx);
    case TOOLS.hyperframesCreate:
      return engine.hyperframesCreateTool(params, runCtx);
    case TOOLS.hyperframesEdit:
      return engine.hyperframesEditTool(params, runCtx);
    case TOOLS.hyperframesPreview:
      return engine.hyperframesPreviewTool(params, runCtx);
    case TOOLS.hyperframesRender:
      return engine.hyperframesRenderTool(params, runCtx);
    case TOOLS.hyperframesValidate:
      return engine.hyperframesValidateTool(params, runCtx);
    case TOOLS.hyperframesSnapshot:
      return engine.hyperframesSnapshotTool(params, runCtx);
    case TOOLS.hyperframesTimeline:
      return engine.hyperframesTimelineTool(params, runCtx);
    case TOOLS.hyperframesCatalogSearch:
      return engine.hyperframesCatalogSearchTool(params, runCtx);
    case TOOLS.hyperframesExport:
      return engine.hyperframesExportTool(params, runCtx);
    case TOOLS.threeSceneCreate:
      return engine.threeSceneCreateTool(params, runCtx);
    case TOOLS.threeSceneEdit:
      return engine.threeSceneEditTool(params, runCtx);
    case TOOLS.threeModelImport:
      return engine.threeModelImportTool(params, runCtx);
    case TOOLS.threeMaterialApply:
      return engine.threeMaterialApplyTool(params, runCtx);
    case TOOLS.threeEnvironmentSetup:
      return engine.threeEnvironmentSetupTool(params, runCtx);
    case TOOLS.threeLightingSetup:
      return engine.threeLightingSetupTool(params, runCtx);
    case TOOLS.threeCameraAnimate:
      return engine.threeCameraAnimateTool(params, runCtx);
    case TOOLS.threeEffectsApply:
      return engine.threeEffectsApplyTool(params, runCtx);
    case TOOLS.threeScenePreview:
      return engine.threeScenePreviewTool(params, runCtx);
    case TOOLS.threeSceneRender:
      return engine.threeSceneRenderTool(params, runCtx);
    case TOOLS.threeSceneExport:
      return engine.threeSceneExportTool(params, runCtx);
    case TOOLS.threeSceneValidate:
      return engine.threeSceneValidateTool(params, runCtx);
    case TOOLS.landingPageCreate:
      return engine.landingPageCreateTool(params, runCtx);
    case TOOLS.landingPageEdit:
      return engine.landingPageEditTool(params, runCtx);
    case TOOLS.landingPagePreview:
      return engine.landingPagePreviewTool(params, runCtx);
    case TOOLS.landingPageRender:
      return engine.landingPageRenderTool(params, runCtx);
    case TOOLS.landingPageAudit:
      return engine.landingPageAuditTool(params, runCtx);
    case TOOLS.landingPageOptimize:
      return engine.landingPageOptimizeTool(params, runCtx);
    case TOOLS.landingPageExport:
      return engine.landingPageExportTool(params, runCtx);
    case TOOLS.landingPagePublish:
      return engine.landingPagePublishTool(params, runCtx);
    case TOOLS.landingPageAbTest:
      return engine.landingPageAbTestTool(params, runCtx);
    case TOOLS.landingPageAnalyzeReference:
      return engine.landingPageAnalyzeReferenceTool(params, runCtx);
    default:
      return { error: `Ferramenta desconhecida: ${name}` };
  }
}

export function toToolResult(data: JsonObject): ToolResult {
  return {
    content: JSON.stringify(data),
    data,
  };
}

export function toErrorToolResult(err: unknown): ToolResult {
  const info = serializeError(err);
  return {
    error: info.message,
    data: {
      error: info.message,
      code: info.code,
      details: info.details,
    },
  };
}

const plugin = definePlugin({
  async setup(ctx) {
    const host = createHostBridge(ctx);
    const engine = await CreativeEngine.create({ host });

    const declarations = new Map(
      (manifest.tools ?? []).map((tool) => [tool.name, tool]),
    );
    for (const [name, declaration] of declarations) {
      ctx.tools.register(
        name,
        {
          displayName: declaration.displayName,
          description: declaration.description,
          parametersSchema: declaration.parametersSchema,
        },
        async (rawParams, runCtx: ToolRunContext): Promise<ToolResult> => {
          const params = (rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
            ? rawParams
            : {}) as JsonObject;
          try {
            const data = await dispatchTool(engine, name, params, {
              companyId: runCtx.companyId,
              agentId: runCtx.agentId,
              runId: runCtx.runId,
              projectId: runCtx.projectId || undefined,
            });
            return toToolResult(data);
          } catch (err) {
            ctx.logger.warn(`Creative Engine tool ${name} falhou: ${err instanceof Error ? err.message : String(err)}`);
            return toErrorToolResult(err);
          }
        },
      );
    }
    ctx.logger.info(
      `SquadIA Creative Engine ativo (${declarations.size} ferramentas, ${engine.layout.root})`,
    );
    // Publish existing Studio artifacts (created before delivery-to-Artifacts
    // existed) without blocking worker startup or tool calls.
    setTimeout(() => {
      void engine.artifacts.backfillAllCompaniesArtifacts()
        .then((summary) => {
          if (summary.published > 0 || summary.failed > 0) {
            ctx.logger.info(
              `Creative Engine: ${summary.published} artefatos do Estúdio publicados em Artefatos (${summary.failed} falhas, ${summary.skipped} ignorados)`,
            );
          }
        })
        .catch((err) => {
          ctx.logger.warn(`Creative Engine: backfill de artefatos do Estúdio falhou: ${err instanceof Error ? err.message : String(err)}`);
        });
    }, 2000);
  },

  async onHealth() {
    return { status: "ok", message: "SquadIA Creative Engine worker is running" };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
