import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agents,
  companies,
  createDb,
  heartbeatRunEvents,
  heartbeatRuns,
  issueRecoveryActions,
  issueRelations,
  issues,
  issueThreadInteractions,
  type Db,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "../../__tests__/helpers/embedded-postgres.js";
import { executeExecutionDiagnostics } from "./execution-diagnostics.js";

const support = await getEmbeddedPostgresTestSupport();
const suite = support.supported ? describe : describe.skip;

suite("execution diagnostics tool", () => {
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: Db;

  beforeAll(async () => {
    temporary = await startEmbeddedPostgresTestDatabase("paperclip-execution-diagnostics-");
    db = createDb(temporary.connectionString);
  }, 60_000);

  afterAll(async () => {
    await db?.$client.end();
    await temporary?.cleanup();
  });

  it("returns one safe company-wide diagnostics payload with recovery state and next action", async () => {
    const companyId = randomUUID();
    const agentId = randomUUID();
    const dependencyId = randomUUID();
    const blockedId = randomUUID();
    const waitingId = randomUUID();
    const openId = randomUUID();
    const blockedRunId = randomUUID();
    const activeRunId = randomUUID();
    const now = new Date();
    await db.insert(companies).values({
      id: companyId, name: "Diagnostics fixture", issuePrefix: "DIA",
    });
    await db.insert(agents).values({
      id: agentId, companyId, name: "CEO", role: "ceo", status: "idle",
      adapterType: "paperclip_runner", adapterConfig: {}, permissions: {},
    });
    await db.insert(issues).values([
      { id: dependencyId, companyId, title: "Prerequisite work", status: "blocked", assigneeAgentId: agentId },
      { id: blockedId, companyId, title: "SQU-1 blocked task", status: "blocked", assigneeAgentId: agentId,
        blockedTransitionAt: now },
      { id: waitingId, companyId, title: "SQU-3 waiting task", status: "blocked", assigneeAgentId: agentId,
        blockedTransitionAt: now },
      { id: openId, companyId, title: "SQU-2 running task", status: "in_progress", assigneeAgentId: agentId },
    ]);
    await db.insert(issueRelations).values({
      companyId, issueId: dependencyId, relatedIssueId: waitingId, type: "blocks",
    });
    await db.insert(heartbeatRuns).values([
      {
        id: blockedRunId, companyId, agentId, invocationSource: "automation", issueId: blockedId,
        nativeIssueId: blockedId, runtimeMode: "native", status: "failed",
        errorCode: "native_provider_terminal_failed",
        error: "ACPX sidecar exited at event.poll: exitCode=Some(1) stderrCategories=sidecar_output_buffer_limit_exceeded,sidecar_shutdown_requested stderrTail=\"SYNTHETIC_SECRET_SHOULD_NOT_LEAK\"",
        startedAt: new Date(now.getTime() - 20 * 60_000),
        finishedAt: new Date(now.getTime() - 10 * 60_000),
        createdAt: new Date(now.getTime() - 21 * 60_000),
        driverKind: "acpx_runtime",
        contextSnapshot: { issueId: blockedId },
      },
      {
        id: activeRunId, companyId, agentId, invocationSource: "automation", issueId: openId,
        nativeIssueId: openId, runtimeMode: "native", status: "running",
        startedAt: new Date(now.getTime() - 60_000),
        createdAt: new Date(now.getTime() - 90_000),
        driverKind: "acpx_runtime",
        contextSnapshot: { issueId: openId },
      },
    ]);
    await db.insert(issueRecoveryActions).values({
      companyId, sourceIssueId: blockedId, kind: "stranded_assigned_issue", status: "active",
      cause: "harness_circuit_breaker_open", fingerprint: `harness-circuit:${blockedRunId}`,
      nextAction: "Automatic recovery stopped: fix the harness failure and retry manually.",
      attemptCount: 1, ownerType: "system",
      evidence: { runId: blockedRunId, freshContinuationCheck: { reason: "harness_circuit_breaker_open" } },
    });
    await db.insert(issueThreadInteractions).values({
      companyId, issueId: waitingId, kind: "question", status: "pending", payload: { prompt: "PRIVATE_PROMPT_SHOULD_NOT_LEAK" },
    });
    await db.insert(heartbeatRunEvents).values([
      {
        companyId, runId: blockedRunId, agentId, seq: 1, eventType: "item.delta",
        payload: { prpEvent: { payload: { kind: "reasoning", text: "MODEL_REASONING_SHOULD_NOT_LEAK" } } },
        createdAt: new Date(now.getTime() - 15 * 60_000),
      },
      {
        companyId, runId: blockedRunId, agentId, seq: 2, eventType: "tool.execution.completed",
        payload: { prpEvent: { payload: { name: "Read", operation: "read", status: "completed" } } },
        createdAt: new Date(now.getTime() - 12 * 60_000),
      },
    ]);

    const result = await executeExecutionDiagnostics({
      db, companyId, agentId, issueId: blockedId, runId: activeRunId,
      privacyActor: { type: "board", companyId, isInstanceAdmin: true },
      args: { limit: 25 },
    });
    expect(result).toMatchObject({
      schema: "paperclip.execution_diagnostics.v1",
      companyId,
      summary: {
        openTasks: 4,
        blockedTasks: 3,
        activeExecutions: 1,
        recentErrors: 1,
        deterministicRecentErrors: 1,
      },
    });
    const tasks = result.tasks as Array<Record<string, any>>;
    const blocked = tasks.find((task) => task.id === blockedId)!;
    expect(blocked).toMatchObject({
      identifier: null,
      title: "SQU-1 blocked task",
      status: "blocked",
      blocked: true,
      lastError: {
        runId: blockedRunId,
        errorCode: "native_provider_terminal_failed",
        failureCategory: "harness_output_overflow",
        deterministic: true,
        stderrCategories: ["sidecar_output_buffer_limit_exceeded", "sidecar_shutdown_requested"],
      },
      lastProgress: {
        eventType: "tool.execution.completed",
        tool: "Read",
        operation: "read",
        status: "completed",
      },
      blocking: {
        cause: "harness_circuit_breaker_open",
        recoverable: false,
        recoveryMode: "manual_retry_required",
      },
    });
    expect(blocked.blocking.nextAction).toContain("retry manually");
    expect(blocked.blocking.awaitedResources).toEqual([
      expect.objectContaining({ kind: "operator_action", reason: "harness_circuit_breaker_open" }),
    ]);
    expect(blocked.recovery.actions[0]).toMatchObject({
      cause: "harness_circuit_breaker_open",
      attemptCount: 1,
      status: "active",
    });
    const waiting = tasks.find((task) => task.id === waitingId)!;
    expect(waiting.blocking).toMatchObject({ recoverable: false, recoveryMode: "blocked_dependency" });
    expect(waiting.blocking.awaitedResources).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "dependency", issueId: dependencyId }),
      expect.objectContaining({ kind: "human_answer" }),
    ]));
    const activeExecution = (result.activeExecutions as Array<Record<string, any>>)[0]!;
    expect(activeExecution).toMatchObject({ runId: activeRunId, issueId: openId, status: "running", agentName: "CEO" });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SYNTHETIC_SECRET_SHOULD_NOT_LEAK");
    expect(serialized).not.toContain("MODEL_REASONING_SHOULD_NOT_LEAK");
    expect(serialized).not.toContain("PRIVATE_PROMPT_SHOULD_NOT_LEAK");
  }, 60_000);
});
