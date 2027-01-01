import { describe, expect, it } from "vitest";
import {
  heartbeatRunToJobRecord,
  summarizeRunContractStates,
  wakeupToJobRecord,
} from "../services/squadia/run-contract.js";

describe("heartbeat/native run and wakeup contract projection", () => {
  it("maps legacy heartbeat and native runs into the unified JobRecord vocabulary", () => {
    const createdAt = new Date("2027-01-01T10:00:00.000Z");
    const finishedAt = new Date("2027-01-01T10:05:00.000Z");
    const legacy = heartbeatRunToJobRecord({
      id: "run-1",
      companyId: "company-a",
      agentId: "agent-1",
      issueId: "issue-1",
      status: "succeeded",
      runtimeMode: "legacy",
      createdAt,
      updatedAt: finishedAt,
      finishedAt,
      attempts: 2,
      maxAttempts: 3,
      errorCode: null,
    });
    expect(legacy).toMatchObject({
      id: "run-1",
      queue: "heartbeat-runs",
      kind: "agent.run",
      state: "succeeded",
      companyId: "company-a",
      attempts: 2,
      maxAttempts: 3,
      payload: { agentId: "agent-1", issueId: "issue-1", runtimeMode: "legacy" },
      finishedAt: finishedAt.getTime(),
    });
    const native = heartbeatRunToJobRecord({
      id: "run-2",
      companyId: "company-a",
      agentId: "agent-1",
      status: "running",
      runtimeMode: "native",
      createdAt: "2027-01-01T11:00:00.000Z",
      updatedAt: "2027-01-01T11:01:00.000Z",
    });
    expect(native).toMatchObject({ queue: "native-runs", state: "running", finishedAt: null });
    const timedOut = heartbeatRunToJobRecord({
      id: "run-3", companyId: "company-a", agentId: "agent-1", status: "timed_out", errorCode: "job_timeout",
    });
    expect(timedOut.state).toBe("timed_out");
    expect(timedOut.lastError).toBe("job_timeout");
    const cancelled = heartbeatRunToJobRecord({
      id: "run-4", companyId: "company-a", agentId: "agent-1", status: "cancelled", cancelRequested: true,
    });
    expect(cancelled.state).toBe("canceled");
    expect(cancelled.cancelRequested).toBe(true);
  });

  it("maps wakeup requests and aggregates unified run states", () => {
    const queued = wakeupToJobRecord({
      id: "wake-1", companyId: "company-a", agentId: "agent-1", status: "queued",
      reason: "manual", createdAt: "2027-01-01T12:00:00.000Z", updatedAt: "2027-01-01T12:00:00.000Z",
    });
    expect(queued).toMatchObject({
      queue: "agent-wakeups",
      kind: "agent.wakeup",
      state: "queued",
      payload: { agentId: "agent-1", reason: "manual", runId: null },
    });
    const claimed = wakeupToJobRecord({
      id: "wake-2", companyId: "company-a", agentId: "agent-1", status: "claimed", runId: "run-1",
    });
    expect(claimed.state).toBe("running");
    const cancelled = wakeupToJobRecord({
      id: "wake-3", companyId: "company-a", agentId: "agent-1", status: "cancelled",
    });
    expect(cancelled.state).toBe("canceled");
    expect(cancelled.cancelRequested).toBe(true);
    const states = summarizeRunContractStates([
      { id: "r1", companyId: "c", agentId: "a", status: "succeeded" },
      { id: "r2", companyId: "c", agentId: "a", status: "failed" },
      { id: "r3", companyId: "c", agentId: "a", status: "failed" },
      { id: "r4", companyId: "c", agentId: "a", status: "running" },
      { id: "r5", companyId: "c", agentId: "a", status: "cancelled" },
    ]);
    expect(states).toEqual({ succeeded: 1, failed: 2, running: 1, canceled: 1 });
  });
});
