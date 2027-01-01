import { describe, expect, it, vi } from "vitest";
import { ResourceManager, type ResourceSnapshot } from "@squadia/resource-manager";
import { AgentResourceBudget } from "../services/agent-resource-budget.js";

const snapshot: ResourceSnapshot = {
  capturedAt: "2027-01-01T00:00:00.000Z",
  platform: "linux",
  arch: "x64",
  cpu: { cores: 8, model: "test", loadAverage1m: 0.1 },
  memory: { totalBytes: 32 * 1024 ** 3, freeBytes: 16 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 },
  disk: { path: "/", freeBytes: 100 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
};

function makeBudget(telemetry = { increment: vi.fn(), gauge: vi.fn() }) {
  const manager = new ResourceManager({ snapshot, env: { SQUADIA_AGENT_CONCURRENCY: "1" } });
  return { budget: new AgentResourceBudget({ manager, telemetry }), telemetry, manager };
}

describe("AgentResourceBudget", () => {
  it("bounds concurrent agent leases and records telemetry", () => {
    const { budget, telemetry } = makeBudget();
    const lease = budget.tryAcquire("company-a");
    expect(lease).not.toBeNull();
    expect(budget.tryAcquire("company-b")).toBeNull();
    expect(telemetry.increment).toHaveBeenCalledWith("agent.resources.acquired");
    expect(telemetry.increment).toHaveBeenCalledWith("agent.resources.rejected");
    expect(budget.diagnostics().active.agent).toBe(1);
    lease!.release();
    lease!.release();
    expect(budget.diagnostics().active.agent).toBe(0);
    expect(telemetry.increment).toHaveBeenCalledWith("agent.resources.released");
    expect(telemetry.gauge).toHaveBeenCalledWith("agent.resources.active", 1);
    expect(telemetry.gauge).toHaveBeenCalledWith("agent.resources.limit", 1);
  });

  it("waits FIFO for a slot and re-checks the abort signal", async () => {
    const { budget, telemetry } = makeBudget();
    const first = await budget.acquire({ companyId: "company-a", waitMs: 1000 });
    expect(first).not.toBeNull();
    let settled = false;
    const waiting = budget.acquire({ companyId: "company-b", waitMs: 1000 }).then((lease) => {
      settled = true;
      return lease;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    expect(budget.diagnostics().queued.agent).toBe(1);
    first!.release();
    const second = await waiting;
    expect(second).not.toBeNull();
    expect(budget.diagnostics().active.agent).toBe(1);
    second!.release();

    const held = budget.tryAcquire("company-a")!;
    const controller = new AbortController();
    const aborted = budget.acquire({ companyId: "company-c", signal: controller.signal, waitMs: 5000 });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(budget.diagnostics().queued.agent).toBe(0);
    held.release();
    expect(telemetry.increment).toHaveBeenCalledWith("agent.resources.acquired");
  });

  it("returns null without waiting when waitMs is zero", async () => {
    const { budget } = makeBudget();
    const held = budget.tryAcquire("company-a")!;
    const lease = await budget.acquire({ companyId: "company-b", waitMs: 0 });
    expect(lease).toBeNull();
    held.release();
  });
});
