/**
 * Framework-free host port consumed by the Creative Engine domain. Hosts
 * (Paperclip plugin context, tests, future server adapters) implement this
 * boundary so domain modules never import host SDK internals.
 */
export type EngineHostSecretRef =
  | string
  | { type: "secret_ref"; secretId: string; version?: number | "latest" };

export interface EngineHostLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug?(message: string, meta?: Record<string, unknown>): void;
}

export interface EngineHostUploadedAttachment {
  attachmentId: string;
  artifactWorkProductId: string | null;
  contentType: string;
  byteSize: number;
  sha256: string;
  originalFilename: string | null;
}

export interface EngineHostPort {
  companyConfig(companyId: string): Promise<Record<string, unknown>>;
  resolveSecret(
    ref: EngineHostSecretRef,
    options: { companyId: string; configPath: string },
  ): Promise<string>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<{ rowCount: number }>;
  uploadAttachment(input: {
    companyId: string;
    issueId: string;
    originalFilename: string;
    contentType: string;
    filePath?: string;
    contentBase64?: string;
    createdByAgentId?: string | null;
    createdByRunId?: string | null;
  }): Promise<EngineHostUploadedAttachment>;
  /** Returns the issue that stores company-wide Creative Studio artifacts (created on demand). */
  ensureCompanyArtifactsIssue?(companyId: string): Promise<string>;
  getAttachmentContent(
    attachmentId: string,
    companyId: string,
    options?: { maxBytes?: number | null },
  ): Promise<{
    attachmentId: string;
    contentType: string;
    byteSize: number;
    sha256: string;
    originalFilename: string | null;
    contentBase64: string;
  } | null>;
  requestConfirmation?(
    issueId: string,
    interaction: {
      title?: string | null;
      summary?: string | null;
      payload: {
        version: 1;
        prompt: string;
        acceptLabel?: string | null;
        rejectLabel?: string | null;
        detailsMarkdown?: string | null;
        allowDeclineReason?: boolean;
      };
      continuationPolicy?: "none" | "wake_assignee";
    },
    companyId: string,
    options?: { authorAgentId?: string },
  ): Promise<{ id: string }>;
  logActivity?(entry: {
    companyId: string;
    message: string;
    entityType?: string;
    entityId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  fetch?(url: string, init?: RequestInit): Promise<Response>;
  resolveIssueForRun(runId: string, companyId: string): Promise<string | null>;
  logger: EngineHostLogger;
}
