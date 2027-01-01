/**
 * PaperclipEngineAdapter — explicit boundary between the Creative Engine
 * domain and Paperclip's plugin host. This is the only domain-side module
 * (besides the worker bootstrap and manifest declaration) allowed to import
 * @paperclipai/plugin-sdk. The engine and its services consume the
 * framework-free HostBridge/EngineHostPort contract instead.
 */
import type { PluginContext } from "@paperclipai/plugin-sdk";
import type { HostBridge, HostLogger, JsonObject, SecretRefLike } from "./types.js";

export const STUDIO_ARTIFACTS_ORIGIN_ID = "squadia-creative-studio-artifacts";
export const STUDIO_ARTIFACTS_ISSUE_TITLE = "Estúdio Criativo — Artefatos";

export interface PaperclipEngineAdapterOptions {
  /** Shared promise cache keyed by companyId; defaults to a per-adapter map. */
  artifactsIssueCache?: Map<string, Promise<string>>;
}

interface PluginLoggerLike {
  info?: (message: string, meta?: Record<string, unknown>) => void;
  warn?: (message: string, meta?: Record<string, unknown>) => void;
  error?: (message: string, meta?: Record<string, unknown>) => void;
  debug?: (message: string, meta?: Record<string, unknown>) => void;
}

export class PaperclipEngineAdapter implements HostBridge {
  readonly #ctx: PluginContext;
  readonly #artifactsIssueCache: Map<string, Promise<string>>;

  constructor(ctx: PluginContext, options: PaperclipEngineAdapterOptions = {}) {
    this.#ctx = ctx;
    this.#artifactsIssueCache = options.artifactsIssueCache ?? new Map();
  }

  async companyConfig(companyId: string): Promise<Record<string, unknown>> {
    const value = await this.#ctx.config.get(companyId);
    return (value ?? {}) as Record<string, unknown>;
  }

  async resolveSecret(
    ref: SecretRefLike,
    options: { companyId: string; configPath: string },
  ): Promise<string> {
    return this.#ctx.secrets.resolve(ref as never, options);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    return (await this.#ctx.db.query(sql, params)) as T[];
  }

  async execute(sql: string, params?: unknown[]): Promise<{ rowCount: number }> {
    return this.#ctx.db.execute(sql, params);
  }

  async uploadAttachment(input: Parameters<HostBridge["uploadAttachment"]>[0]) {
    return this.#ctx.issues.createAttachment({
      companyId: input.companyId,
      issueId: input.issueId,
      originalFilename: input.originalFilename,
      contentType: input.contentType,
      ...(input.filePath ? { filePath: input.filePath } : {}),
      ...(input.contentBase64 ? { contentBase64: input.contentBase64 } : {}),
      ...(input.createdByAgentId !== undefined ? { createdByAgentId: input.createdByAgentId } : {}),
      ...(input.createdByRunId !== undefined ? { createdByRunId: input.createdByRunId } : {}),
    });
  }

  async ensureCompanyArtifactsIssue(companyId: string): Promise<string> {
    const cached = this.#artifactsIssueCache.get(companyId);
    if (cached) return cached;
    const pending = (async () => {
      const existing = await this.#ctx.issues.list({
        companyId,
        originId: STUDIO_ARTIFACTS_ORIGIN_ID,
        includePluginOperations: true,
        limit: 10,
      });
      const found = existing.find((issue) => issue.originId === STUDIO_ARTIFACTS_ORIGIN_ID);
      if (found) return found.id;
      const created = await this.#ctx.issues.create({
        companyId,
        title: STUDIO_ARTIFACTS_ISSUE_TITLE,
        description:
          "Acervo automático das criações do Estúdio Criativo (/studio): imagens, vídeos, projetos editáveis, relatórios, snapshots e análises. Cada artefato produzido no Studio é anexado aqui para aparecer também na página Artefatos.",
        status: "backlog",
        priority: "low",
        originId: STUDIO_ARTIFACTS_ORIGIN_ID,
      });
      return created.id;
    })();
    this.#artifactsIssueCache.set(companyId, pending);
    pending.catch(() => this.#artifactsIssueCache.delete(companyId));
    return pending;
  }

  async getAttachmentContent(
    attachmentId: string,
    companyId: string,
    options?: { maxBytes?: number | null },
  ): Promise<Awaited<ReturnType<NonNullable<HostBridge["getAttachmentContent"]>>>> {
    return this.#ctx.issues.getAttachmentContent(attachmentId, companyId, options);
  }

  async requestConfirmation(
    issueId: string,
    interaction: Parameters<NonNullable<HostBridge["requestConfirmation"]>>[1],
    companyId: string,
    options?: { authorAgentId?: string },
  ): Promise<{ id: string }> {
    const result = await this.#ctx.issues.requestConfirmation(
      issueId,
      interaction as never,
      companyId,
      options,
    );
    return { id: String((result as { id?: string }).id ?? "") };
  }

  async logActivity(entry: Parameters<NonNullable<HostBridge["logActivity"]>>[0]): Promise<void> {
    await this.#ctx.activity.log(entry);
  }

  async resolveIssueForRun(runId: string, companyId: string): Promise<string | null> {
    const rows = await this.#ctx.db.query<{ issue_id: string | null }>(
      "select issue_id from public.heartbeat_runs where id = $1 and company_id = $2 limit 1",
      [runId, companyId],
    );
    const issueId = rows[0]?.issue_id ?? null;
    return issueId ? String(issueId) : null;
  }

  get logger(): HostLogger {
    const logger = this.#ctx.logger as unknown as PluginLoggerLike;
    return {
      info: (message, meta) => logger.info?.(message, meta),
      warn: (message, meta) => logger.warn?.(message, meta),
      error: (message, meta) => logger.error?.(message, meta),
      debug: (message, meta) => logger.debug?.(message, meta),
    };
  }

  // Exposed for diagnostics only; domain code must stay on HostBridge methods.
  describe(): JsonObject {
    return { adapter: "paperclip-engine-adapter", boundary: "plugin-context" };
  }
}

export function createPaperclipEngineAdapter(
  ctx: PluginContext,
  options?: PaperclipEngineAdapterOptions,
): PaperclipEngineAdapter {
  return new PaperclipEngineAdapter(ctx, options);
}
