import { describe, expect, it } from "vitest";
import { ResourceManager } from "../../../../../packages/resource-manager/src/index.js";
import { RenderManager } from "../src/render-manager.js";

const tightSnapshot = {
  capturedAt: new Date(0).toISOString(),
  platform: process.platform,
  arch: process.arch,
  cpu: { cores: 2, model: "test", loadAverage1m: 0 },
  memory: { totalBytes: 4 * 1024 ** 3, freeBytes: 1024 ** 3, availableBytes: 1024 ** 3 },
  disk: null,
};

describe("RenderManager", () => {
  it("routes job kinds to resource budgets and tracks active leases for diagnostics", async () => {
    const resources = new ResourceManager({ env: { SQUADIA_CREATIVE_CONCURRENCY: "1", SQUADIA_AGENT_CONCURRENCY: "1" }, snapshot: tightSnapshot });
    const manager = new RenderManager(resources);
    const lease = manager.tryAcquire({ id: "job-video", kind: "video.render", companyId: "c1" }, 100);
    expect(lease?.kind).toBe("render");
    expect(manager.diagnostics()).toMatchObject({
      activeLeases: 1,
      activeByKind: { render: 1 },
      trackedJobs: [{ jobId: "job-video", kind: "render", companyId: "c1", acquiredAt: 100 }],
    });
    const blocked = await manager.acquire({ id: "job-video-2", kind: "video.render", companyId: "c1" }, { timeoutMs: 0 });
    expect(blocked).toBeNull();
    const download = manager.tryAcquire({ id: "job-dl", kind: "components.install", companyId: "c1" });
    expect(download?.kind).toBe("download");
    lease!.release();
    lease!.release();
    expect(manager.diagnostics().activeLeases).toBe(1);
    download!.release();
    expect(manager.diagnostics().activeLeases).toBe(0);
    resources.dispose();
  });

  it("supports abortable acquisition and releases tracking even when the caller throws", async () => {
    const resources = new ResourceManager({ env: { SQUADIA_AGENT_CONCURRENCY: "1" }, snapshot: tightSnapshot });
    const manager = new RenderManager(resources);
    const held = manager.tryAcquire({ id: "hold", kind: "image.generate", companyId: "c1" });
    expect(held?.kind).toBe("creative");
    const controller = new AbortController();
    const waiting = manager.acquire({ id: "wait", kind: "image.generate", companyId: "c1" }, { timeoutMs: 5000, signal: controller.signal });
    controller.abort();
    await expect(waiting).rejects.toThrow();
    held!.release();
    const acquired = await manager.acquire({ id: "next", kind: "image.generate", companyId: "c1" }, { timeoutMs: 100 });
    expect(acquired?.kind).toBe("creative");
    acquired!.release();
    expect(manager.diagnostics().activeLeases).toBe(0);
    resources.dispose();
  });
});
