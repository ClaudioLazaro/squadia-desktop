import { describe, expect, it } from "vitest";
import { creativeJobToContract, creativeStatusForContractState } from "../src/job-contract.js";
import type { JobRow } from "../src/types.js";

const baseJob: JobRow = {
  id: "job-1",
  companyId: "c1",
  issueId: null,
  projectId: null,
  runId: "run-1",
  agentId: "agent-1",
  toolName: "creative_demo",
  kind: "video.render",
  status: "running",
  progress: 20,
  progressLabel: "Renderizando",
  params: { width: 1280 },
  result: null,
  error: null,
  errorCode: null,
  attempts: 1,
  maxAttempts: 3,
  timeoutMs: 10_000,
  cancelRequested: false,
  workDir: "/tmp/work",
  createdAt: "2026-12-31T00:00:00.000Z",
  startedAt: "2026-12-31T00:00:01.000Z",
  finishedAt: null,
  updatedAt: "2026-12-31T00:00:02.000Z",
};

describe("creative job contract adapter", () => {
  it("projects legacy rows into unified JobRecord fields and states", () => {
    const running = creativeJobToContract(baseJob);
    expect(running).toMatchObject({
      id: "job-1",
      queue: "creative",
      kind: "video.render",
      state: "running",
      companyId: "c1",
      payload: { width: 1280 },
      attempts: 1,
      maxAttempts: 3,
      lastError: null,
      cancelRequested: false,
    });
    expect(running.createdAt).toBe(Date.parse(baseJob.createdAt));
    expect(running.updatedAt).toBe(Date.parse(baseJob.updatedAt));
    expect(running.finishedAt).toBeNull();

    expect(creativeJobToContract({ ...baseJob, status: "canceled", finishedAt: "2026-12-31T00:00:05.000Z" })).toMatchObject({ state: "canceled", finishedAt: Date.parse("2026-12-31T00:00:05.000Z") });
    expect(creativeJobToContract({ ...baseJob, status: "timed_out", error: "timeout" })).toMatchObject({ state: "timed_out", lastError: "timeout" });
  });

  it("maps unified states back to legacy statuses conservatively", () => {
    expect(creativeStatusForContractState("succeeded")).toBe("succeeded");
    expect(creativeStatusForContractState("dead_letter")).toBe("failed");
    expect(creativeStatusForContractState("running")).toBe("running");
    expect(creativeStatusForContractState("waiting_dependency")).toBe("queued");
    expect(creativeStatusForContractState("retrying")).toBe("queued");
    expect(creativeStatusForContractState("unknown")).toBe("unknown");
  });
});
