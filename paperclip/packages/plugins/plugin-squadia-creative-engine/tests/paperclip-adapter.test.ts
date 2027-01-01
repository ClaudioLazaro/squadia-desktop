import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginContext } from "@paperclipai/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  PaperclipEngineAdapter,
  STUDIO_ARTIFACTS_ISSUE_TITLE,
  STUDIO_ARTIFACTS_ORIGIN_ID,
  createPaperclipEngineAdapter,
} from "../src/paperclip-adapter.js";

function makeContext(overrides: Record<string, unknown> = {}) {
  const ctx = {
    config: { get: vi.fn(async (): Promise<Record<string, unknown> | null> => ({ dataDir: "/tmp/x" })) },
    secrets: { resolve: vi.fn(async () => "secret-value") },
    db: {
      query: vi.fn(async (sql: string) =>
        sql.includes("heartbeat_runs") ? [{ issue_id: "issue-from-run" }] : [{ ok: true }]),
      execute: vi.fn(async () => ({ rowCount: 2 })),
    },
    issues: {
      createAttachment: vi.fn(async (input: Record<string, unknown>) => ({
        attachmentId: "att-1",
        artifactWorkProductId: null,
        contentType: String(input.contentType),
        byteSize: 3,
        sha256: "abc",
        originalFilename: String(input.originalFilename),
      })),
      list: vi.fn(async () => [] as Array<{ id: string; originId?: string }>),
      create: vi.fn(async () => ({ id: "issue-created" })),
      getAttachmentContent: vi.fn(async () => null),
      requestConfirmation: vi.fn(async () => ({ id: "interaction-1" })),
    },
    activity: { log: vi.fn(async () => undefined) },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    ...overrides,
  };
  return ctx;
}

describe("PaperclipEngineAdapter", () => {
  it("implements the engine host port by delegating to the plugin context", async () => {
    const ctx = makeContext();
    const adapter = createPaperclipEngineAdapter(ctx as unknown as PluginContext);
    expect(await adapter.companyConfig("company-a")).toEqual({ dataDir: "/tmp/x" });
    ctx.config.get.mockResolvedValueOnce(null);
    expect(await adapter.companyConfig("company-b")).toEqual({});

    expect(await adapter.resolveSecret({ type: "secret_ref", secretId: "s1" }, { companyId: "company-a", configPath: "providers.0.apiKey" }))
      .toBe("secret-value");
    expect(ctx.secrets.resolve).toHaveBeenCalledWith({ type: "secret_ref", secretId: "s1" }, { companyId: "company-a", configPath: "providers.0.apiKey" });

    expect(await adapter.query("select 1")).toEqual([{ ok: true }]);
    expect(await adapter.execute("update t set x = 1", [1])).toEqual({ rowCount: 2 });
    expect(await adapter.resolveIssueForRun("run-1", "company-a")).toBe("issue-from-run");
    expect(ctx.db.query).toHaveBeenCalledWith(expect.stringContaining("heartbeat_runs"), ["run-1", "company-a"]);

    const uploaded = await adapter.uploadAttachment({
      companyId: "company-a",
      issueId: "issue-1",
      originalFilename: "song.mp3",
      contentType: "audio/mpeg",
      contentBase64: "AAAA",
      createdByRunId: "run-1",
    });
    expect(uploaded.attachmentId).toBe("att-1");
    expect(ctx.issues.createAttachment).toHaveBeenCalledWith({
      companyId: "company-a",
      issueId: "issue-1",
      originalFilename: "song.mp3",
      contentType: "audio/mpeg",
      contentBase64: "AAAA",
      createdByRunId: "run-1",
    });

    expect(await adapter.getAttachmentContent("att-1", "company-a", { maxBytes: 10 })).toBeNull();
    expect(ctx.issues.getAttachmentContent).toHaveBeenCalledWith("att-1", "company-a", { maxBytes: 10 });
    expect(await adapter.requestConfirmation("issue-1", {
      payload: { version: 1, prompt: "Confirmar?" },
    }, "company-a", { authorAgentId: "agent-1" })).toEqual({ id: "interaction-1" });
    await adapter.logActivity({ companyId: "company-a", message: "Produziu artefato" });
    expect(ctx.activity.log).toHaveBeenCalledWith({ companyId: "company-a", message: "Produziu artefato" });
    adapter.logger.info("hello", { count: 1 });
    adapter.logger.debug?.("debug");
    expect(ctx.logger.info).toHaveBeenCalledWith("hello", { count: 1 });
    expect(ctx.logger.debug).toHaveBeenCalledWith("debug", undefined);
  });

  it("caches the company artifacts issue and retries after failures", async () => {
    const ctx = makeContext();
    const adapter = new PaperclipEngineAdapter(ctx as unknown as PluginContext);
    expect(await adapter.ensureCompanyArtifactsIssue("company-a")).toBe("issue-created");
    expect(await adapter.ensureCompanyArtifactsIssue("company-a")).toBe("issue-created");
    expect(ctx.issues.list).toHaveBeenCalledTimes(1);
    expect(ctx.issues.create).toHaveBeenCalledWith(expect.objectContaining({
      companyId: "company-a",
      originId: STUDIO_ARTIFACTS_ORIGIN_ID,
      title: STUDIO_ARTIFACTS_ISSUE_TITLE,
    }));

    ctx.issues.list.mockResolvedValueOnce([{ id: "existing-issue", originId: STUDIO_ARTIFACTS_ORIGIN_ID }]);
    expect(await adapter.ensureCompanyArtifactsIssue("company-b")).toBe("existing-issue");

    ctx.issues.list.mockRejectedValueOnce(new Error("db down"));
    await expect(adapter.ensureCompanyArtifactsIssue("company-c")).rejects.toThrow("db down");
    ctx.issues.list.mockResolvedValueOnce([{ id: "recovered-issue", originId: STUDIO_ARTIFACTS_ORIGIN_ID }]);
    expect(await adapter.ensureCompanyArtifactsIssue("company-c")).toBe("recovered-issue");
  });

  it("keeps the domain isolated from plugin SDK imports", () => {
    const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
    const sdkImporters = readdirSync(srcDir)
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(path.join(srcDir, file), "utf8").includes("@paperclipai/plugin-sdk"))
      .sort();
    expect(sdkImporters).toEqual(["manifest.ts", "paperclip-adapter.ts", "worker.ts"]);
    const typesSource = readFileSync(path.join(srcDir, "types.ts"), "utf8");
    expect(typesSource).toContain("interface HostBridge extends EngineHostPort");
    const engineSource = readFileSync(path.join(srcDir, "engine.ts"), "utf8");
    expect(engineSource).not.toContain("PluginContext");
  });
});
