import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  agentWakeupRequests,
  agents,
  approvals,
  authUsers,
  companies,
  companyMemberships,
  createDb,
  heartbeatRuns,
  issueApprovals,
  issueComments,
  issueRelations,
  issues,
  type Db,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { heartbeatService } from "../services/heartbeat.js";

const mockAdapterExecute = vi.hoisted(() =>
  vi.fn(async (_ctx: any): Promise<any> => ({
    exitCode: 0,
    signal: null,
    timedOut: false,
    errorMessage: null,
    summary: "Synthetic deterministic run.",
    provider: "synthetic",
    model: "deterministic-v1",
  })),
);

vi.mock("../adapters/index.ts", async () => {
  const actual = await vi.importActual<typeof import("../adapters/index.ts")>("../adapters/index.ts");
  return {
    ...actual,
    getServerAdapter: vi.fn(() => ({
      type: "process",
      supportsLocalAgentJwt: false,
      execute: mockAdapterExecute,
    })),
  };
});

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForCondition(fn: () => Promise<boolean>, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(50);
  }
  return fn();
}

async function ensureIssueRelationsTable(db: Db) {
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS "issue_relations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "company_id" uuid NOT NULL,
      "issue_id" uuid NOT NULL,
      "related_issue_id" uuid NOT NULL,
      "type" text NOT NULL,
      "created_by_agent_id" uuid,
      "created_by_user_id" text,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
  `));
}

describeEmbeddedPostgres("SquadIA synthetic multi-agent execution homologation", () => {
  let db: Db;
  let heartbeat: ReturnType<typeof heartbeatService>;
  let stopDb: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const started = await startEmbeddedPostgresTestDatabase("squadia-agent-execution-e2e-");
    stopDb = started.cleanup;
    db = createDb(started.connectionString);
    heartbeat = heartbeatService(db);
    await ensureIssueRelationsTable(db);
  }, 60_000);

  afterEach(async () => {
    await heartbeat?.drainActiveRunExecutions().catch(() => undefined);
    vi.restoreAllMocks();
    mockAdapterExecute.mockReset();
  });

  afterAll(async () => {
    await heartbeat?.drainActiveRunExecutions().catch(() => undefined);
    await db?.$client.end({ timeout: 1 }).catch(() => undefined);
    await stopDb?.();
  });

  it("runs 10 agents simultaneously through delegation, dependencies, artifacts, approval and final delivery", async () => {
    const ownerId = `owner-${randomUUID()}`;
    await db.insert(authUsers).values({
      id: ownerId,
      name: "Homologation Owner",
      email: `${ownerId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const companyId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "SquadIA Agent E2E",
      issuePrefix: `E2E${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
      defaultResponsibleUserId: ownerId,
    });
    await db.insert(companyMemberships).values({
      companyId,
      principalType: "user",
      principalId: ownerId,
      status: "active",
      membershipRole: "owner",
    });

    const agentIds: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const id = randomUUID();
      agentIds.push(id);
      await db.insert(agents).values({
        id,
        companyId,
        name: `Agente Sintético ${index}`,
        role: "engineer",
        status: "active",
        adapterType: "codex_local",
        adapterConfig: {},
        runtimeConfig: { heartbeat: { wakeOnDemand: true, maxConcurrentRuns: 1 } },
        permissions: {},
      });
    }

    const rootIssueId = randomUUID();
    await db.insert(issues).values({
      id: rootIssueId,
      companyId,
      title: "Solicitação: campanha completa da pizzaria",
      description: "Planejar, delegar 10 frentes de trabalho e consolidar o entregável final.",
      status: "todo",
      priority: "high",
      assigneeAgentId: agentIds[0]!,
      responsibleUserId: ownerId,
    });

    let finalIssueId: string | null = null;
    const leafAgents = new Map<string, string>();
    let leavesStarted = 0;
    let resolveBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => { resolveBarrier = resolve; });
    const startedRunIds = new Set<string>();
    const finishedLeafRunIds = new Set<string>();

    mockAdapterExecute.mockImplementation(async (ctx: any) => {
      const issueId = String(ctx.context?.issueId ?? "");
      const agentId = String(ctx.agent?.id ?? "");
      if (issueId === rootIssueId) {
        // Planning/delegation phase performed by the coordinator agent. The
        // runtime may re-enter a task, so delegation must be idempotent.
        const existingChildren = await db.select().from(issues).where(eq(issues.parentId, rootIssueId));
        if (existingChildren.length === 11) {
          const existingFinal = existingChildren.find((row) => row.title === "Consolidação e entrega final");
          finalIssueId = existingFinal?.id ?? finalIssueId;
          if (leafAgents.size === 0) {
            for (const child of existingChildren) {
              if (child.id !== finalIssueId && child.assigneeAgentId) leafAgents.set(child.id, child.assigneeAgentId);
            }
          }
          return {
            exitCode: 0,
            signal: null,
            timedOut: false,
            summary: "Plano já existente; delegação idempotente preservada.",
            provider: "synthetic",
            model: "deterministic-v1",
            resultJson: { plan: { delegated: 10, finalIssueId, idempotent: true } },
          };
        }
        const createdLeaves: Array<{ id: string; agentId: string; index: number }> = [];
        for (let index = 0; index < 10; index += 1) {
          const id = randomUUID();
          const assignedAgent = agentIds[index]!;
          createdLeaves.push({ id, agentId: assignedAgent, index });
          await db.insert(issues).values({
            id,
            companyId,
            parentId: rootIssueId,
            title: `Frente ${index + 1}: entrega do especialista`,
            description: `Executar a frente ${index + 1} com critérios objetivos e publicar artefato.`,
            status: "todo",
            priority: "high",
            assigneeAgentId: assignedAgent,
            createdByAgentId: agentId,
            responsibleUserId: ownerId,
          });
        }
        finalIssueId = randomUUID();
        await db.insert(issues).values({
          id: finalIssueId,
          companyId,
          parentId: rootIssueId,
          title: "Consolidação e entrega final",
          description: "Aguardar todas as frentes e consolidar o entregável final.",
          status: "todo",
          priority: "critical",
          assigneeAgentId: agentIds[0]!,
          createdByAgentId: agentId,
          responsibleUserId: ownerId,
        });
        for (const leaf of createdLeaves) {
          leafAgents.set(leaf.id, leaf.agentId);
          await db.insert(issueRelations).values({
            companyId,
            issueId: leaf.id,
            relatedIssueId: finalIssueId,
            type: "blocks",
            createdByAgentId: agentId,
          });
        }
        await db.insert(issueComments).values({
          companyId,
          issueId: rootIssueId,
          authorAgentId: agentId,
          authorType: "agent",
          createdByRunId: ctx.runId,
          body: JSON.stringify({ kind: "plan", delegated: createdLeaves.length, finalIssueId, deterministic: true }),
        });
        await ctx.onLog?.("info", "Synthetic planner delegated 10 workstreams", { delegated: 10 });
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          summary: "Plano criado e 10 frentes delegadas.",
          provider: "synthetic",
          model: "deterministic-v1",
          resultJson: { plan: { delegated: 10, finalIssueId } },
        };
      }
      if (leafAgents.has(issueId)) {
        startedRunIds.add(String(ctx.runId));
        leavesStarted += 1;
        if (leavesStarted === 10) resolveBarrier();
        // All 10 leaf executions must be in-flight concurrently before any finishes.
        await Promise.race([barrier, sleep(8000)]);
        const sha256 = `${"a".repeat(60)}${String(leafAgents.get(issueId)).slice(0, 4)}`;
        await db.insert(issueComments).values({
          companyId,
          issueId,
          authorAgentId: agentId,
          authorType: "agent",
          createdByRunId: ctx.runId,
          body: JSON.stringify({ kind: "artifact", issueId, sha256, producedBy: agentId }),
        });
        finishedLeafRunIds.add(String(ctx.runId));
        await ctx.onLog?.("info", "Synthetic artifact produced", { issueId, sha256 });
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          summary: `Frente concluída por ${ctx.agent?.name ?? agentId}.`,
          provider: "synthetic",
          model: "deterministic-v1",
          resultJson: { artifact: { issueId, sha256 } },
        };
      }
      if (finalIssueId && issueId === finalIssueId) {
        const leafRows = await db.select({ id: issues.id, status: issues.status }).from(issues)
          .where(eq(issues.parentId, rootIssueId));
        const leafStatuses = leafRows.filter((row) => row.id !== finalIssueId);
        if (leafStatuses.length !== 10 || leafStatuses.some((row) => row.status !== "done")) {
          throw new Error("final_ran_before_dependencies_completed");
        }
        for (const leaf of leafStatuses) {
          const [comment] = await db.select({ id: issueComments.id }).from(issueComments)
            .where(and(eq(issueComments.issueId, leaf.id), eq(issueComments.authorType, "agent")));
          if (!comment) throw new Error(`missing_artifact_comment:${leaf.id}`);
        }
        const [approval] = await db.insert(approvals).values({
          companyId,
          type: "deliverable",
          requestedByAgentId: agentId,
          status: "pending",
          payload: { issueId: finalIssueId, kind: "final-deliverable", counts: { leaves: 10 } },
        }).returning();
        await db.insert(issueApprovals).values({
          companyId,
          issueId: finalIssueId,
          approvalId: approval.id,
          linkedByAgentId: agentId,
        });
        await db.insert(issueComments).values({
          companyId,
          issueId: finalIssueId,
          authorAgentId: agentId,
          authorType: "agent",
          createdByRunId: ctx.runId,
          body: JSON.stringify({ kind: "final-artifact", issueId: finalIssueId, validatedLeaves: 10, approvalId: approval.id }),
        });
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          summary: "Entregável final consolidado e submetido para aprovação.",
          provider: "synthetic",
          model: "deterministic-v1",
          resultJson: { finalArtifact: { issueId: finalIssueId, validatedLeaves: 10 } },
        };
      }
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        summary: "No-op synthetic execution.",
        provider: "synthetic",
        model: "deterministic-v1",
      };
    });

    const wake = (agentId: string, issueId: string, reason: string, extra: Record<string, unknown> = {}) =>
      heartbeat.wakeup(agentId, {
        source: "assignment",
        triggerDetail: "system",
        reason,
        payload: { issueId },
        contextSnapshot: { issueId, wakeReason: reason },
        ...extra,
      });

    // 1) Planning + delegation cycle.
    const plannerRun = await wake(agentIds[0]!, rootIssueId, "issue_assigned");
    expect(plannerRun).not.toBeNull();
    await heartbeat.drainActiveRunExecutions();
    const [plannerRow] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, plannerRun!.id));
    expect(plannerRow?.status).toBe("succeeded");
    const delegated = await db.select().from(issues).where(eq(issues.parentId, rootIssueId));
    expect(delegated).toHaveLength(11);
    expect(finalIssueId).toBeTruthy();
    const leafRows = delegated.filter((row) => row.id !== finalIssueId);
    expect(leafRows.map((row) => row.assigneeAgentId).sort()).toEqual([...agentIds].sort());
    const relations = await db.select().from(issueRelations).where(eq(issueRelations.relatedIssueId, finalIssueId!));
    expect(relations).toHaveLength(10);
    expect(relations.every((row) => row.type === "blocks")).toBe(true);

    // 2) Parent/final task must not start while dependencies are unresolved (explainable block).
    const blockedFinal = await wake(agentIds[0]!, finalIssueId!, "issue_assigned");
    expect(blockedFinal).toBeNull();
    const skipped = await waitForCondition(async () => {
      const rows = await db.select({ status: agentWakeupRequests.status, reason: agentWakeupRequests.reason })
        .from(agentWakeupRequests)
        .where(and(
          eq(agentWakeupRequests.agentId, agentIds[0]!),
          sql`${agentWakeupRequests.payload} ->> 'issueId' = ${finalIssueId}`,
        ));
      return rows.some((row) => row.status === "skipped" && row.reason === "issue_dependencies_blocked");
    }, 5_000);
    expect(skipped).toBe(true);

    // 3) Dispatch all 10 delegated tasks — all 10 agents execute simultaneously.
    const leafRunIds: string[] = [];
    for (const leaf of leafRows) {
      const result = await wake(leaf.assigneeAgentId!, leaf.id, "issue_assigned");
      expect(result, `wake failed for agent ${leaf.assigneeAgentId}`).not.toBeNull();
      leafRunIds.push(result!.id);
    }
    const allLeafRunsSucceeded = await waitForCondition(async () => {
      const rows = await db.select({ id: heartbeatRuns.id, status: heartbeatRuns.status }).from(heartbeatRuns)
        .where(sql`${heartbeatRuns.id} IN (${sql.join(leafRunIds.map((id) => sql`${id}`), sql`, `)})`);
      return rows.length === 10 && rows.every((row) => row.status === "succeeded");
    }, 20_000);
    expect(allLeafRunsSucceeded).toBe(true);
    expect(leavesStarted).toBe(10);
    expect(startedRunIds.size).toBe(10);
    expect(finishedLeafRunIds.size).toBe(10);
    // Every leaf produced a persisted artifact comment bound to its own run/agent.
    const leafComments = await db.select().from(issueComments)
      .where(sql`${issueComments.createdByRunId} IN (${sql.join(leafRunIds.map((id) => sql`${id}`), sql`, `)})`);
    expect(leafComments).toHaveLength(10);
    expect(new Set(leafComments.map((row) => row.createdByRunId)).size).toBe(10);

    // 4) Mark leaves done and promote the final task; finalization validates all artifacts.
    for (const leaf of leafRows) {
      await db.update(issues).set({ status: "done", updatedAt: new Date() }).where(eq(issues.id, leaf.id));
    }
    const finalWake = await wake(agentIds[0]!, finalIssueId!, "issue_blockers_resolved");
    expect(finalWake).not.toBeNull();
    await heartbeat.drainActiveRunExecutions();
    const [finalRun] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, finalWake!.id));
    expect(finalRun?.status).toBe("succeeded");
    const finalComments = await db.select().from(issueComments).where(eq(issueComments.issueId, finalIssueId!));
    expect(finalComments.some((row) => row.body.includes("final-artifact"))).toBe(true);
    const [approval] = await db.select().from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.type, "deliverable")));
    expect(approval?.status).toBe("pending");
    expect(approval?.payload).toMatchObject({ issueId: finalIssueId, kind: "final-deliverable", counts: { leaves: 10 } });
    // Board approval decision completes the finalization gate.
    await db.update(approvals).set({
      status: "approved",
      decisionNote: "Entregável validado pelo proprietário.",
      decidedByUserId: ownerId,
      decidedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(approvals.id, approval!.id));
    const [decided] = await db.select().from(approvals).where(eq(approvals.id, approval!.id));
    expect(decided?.status).toBe("approved");

    // 5) No eternal/active runs or orphan tasks remain.
    const runs = await db.select({ status: heartbeatRuns.status }).from(heartbeatRuns).where(eq(heartbeatRuns.companyId, companyId));
    expect(runs.length).toBeGreaterThanOrEqual(12);
    expect(runs.every((row) => !["queued", "running"].includes(row.status))).toBe(true);
  }, 90_000);

  it("propagates failures and honors cancellation without leaving eternal runs", async () => {
    const ownerId = `owner-${randomUUID()}`;
    await db.insert(authUsers).values({
      id: ownerId,
      name: "Failure Owner",
      email: `${ownerId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const companyId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "SquadIA Agent Failure E2E",
      issuePrefix: `EFA${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
      defaultResponsibleUserId: ownerId,
    });
    await db.insert(companyMemberships).values({
      companyId, principalType: "user", principalId: ownerId, status: "active", membershipRole: "owner",
    });
    const failAgent = randomUUID();
    const cancelAgent = randomUUID();
    for (const [id, name] of [[failAgent, "Falha Sintética"], [cancelAgent, "Cancelamento Sintético"]] as const) {
      await db.insert(agents).values({
        id, companyId, name, role: "engineer", status: "active",
        adapterType: "codex_local", adapterConfig: {},
        runtimeConfig: { heartbeat: { wakeOnDemand: true, maxConcurrentRuns: 1 } },
        permissions: {},
      });
    }
    const failIssue = randomUUID();
    const dependentIssue = randomUUID();
    const cancelIssue = randomUUID();
    await db.insert(issues).values([
      { id: failIssue, companyId, title: "Tarefa que falha", status: "todo", priority: "high", assigneeAgentId: failAgent, responsibleUserId: ownerId },
      { id: dependentIssue, companyId, title: "Dependente da falha", status: "todo", priority: "medium", assigneeAgentId: failAgent, responsibleUserId: ownerId },
      { id: cancelIssue, companyId, title: "Tarefa cancelável", status: "todo", priority: "medium", assigneeAgentId: cancelAgent, responsibleUserId: ownerId },
    ]);
    await db.insert(issueRelations).values({ companyId, issueId: failIssue, relatedIssueId: dependentIssue, type: "blocks" });

    let cancelStarted!: () => void;
    const cancelStartedPromise = new Promise<void>((resolve) => { cancelStarted = resolve; });
    let cancelAborted = false;
    mockAdapterExecute.mockImplementation(async (ctx: any) => {
      const issueId = String(ctx.context?.issueId ?? "");
      if (issueId === failIssue) {
        return {
          exitCode: 1,
          signal: null,
          timedOut: false,
          errorMessage: "synthetic provider permanent failure",
          summary: "Falha sintética determinística.",
          provider: "synthetic",
          model: "deterministic-v1",
        };
      }
      if (issueId === cancelIssue) {
        cancelStarted();
        await new Promise<void>((resolve) => {
          if (ctx.signal?.aborted) { cancelAborted = true; resolve(); return; }
          const timer = setTimeout(resolve, 8000);
          ctx.signal?.addEventListener("abort", () => {
            cancelAborted = true;
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        if (ctx.signal?.aborted) {
          return { exitCode: 1, signal: "SIGTERM", timedOut: false, errorMessage: "aborted by cancel", summary: "Cancelado.", provider: "synthetic", model: "deterministic-v1" };
        }
        return { exitCode: 0, signal: null, timedOut: false, summary: "Should not finish normally.", provider: "synthetic", model: "deterministic-v1" };
      }
      return { exitCode: 0, signal: null, timedOut: false, summary: "Noop.", provider: "synthetic", model: "deterministic-v1" };
    });

    const failWake = await heartbeat.wakeup(failAgent, {
      source: "assignment", triggerDetail: "system", reason: "issue_assigned",
      payload: { issueId: failIssue }, contextSnapshot: { issueId: failIssue, wakeReason: "issue_assigned" },
    });
    expect(failWake).not.toBeNull();
    const failSettled = await waitForCondition(async () => {
      const [run] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, failWake!.id));
      return Boolean(run && !["queued", "running"].includes(run.status));
    }, 15_000);
    expect(failSettled).toBe(true);
    const [failRun] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, failWake!.id));
    expect(["failed", "scheduled_retry"]).toContain(failRun?.status);
    expect(failRun?.error ?? failRun?.summary ?? failRun?.resultJson).toBeTruthy();
    // Cancellation settles a currently running synthetic adapter.
    const cancelWake = await heartbeat.wakeup(cancelAgent, {
      source: "assignment", triggerDetail: "system", reason: "issue_assigned",
      payload: { issueId: cancelIssue }, contextSnapshot: { issueId: cancelIssue, wakeReason: "issue_assigned" },
    });
    expect(cancelWake).not.toBeNull();
    await Promise.race([cancelStartedPromise, sleep(10_000)]);
    const cancelSettled = await heartbeat.cancelRun(cancelWake!.id, "Homologation cancellation");
    void cancelSettled;
    await heartbeat.drainActiveRunExecutions();
    const [cancelRun] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, cancelWake!.id));
    expect(["cancelled", "canceled", "failed"]).toContain(cancelRun?.status);
    expect(cancelAborted).toBe(true);

    // Dependent task remains blocked while its blocker failed/not done.
    const blockedWake = await heartbeat.wakeup(failAgent, {
      source: "assignment", triggerDetail: "system", reason: "issue_assigned",
      payload: { issueId: dependentIssue }, contextSnapshot: { issueId: dependentIssue, wakeReason: "issue_assigned" },
    });
    expect(blockedWake).toBeNull();
    const active = await db.select({ status: heartbeatRuns.status }).from(heartbeatRuns).where(eq(heartbeatRuns.companyId, companyId));
    expect(active.every((row) => !["queued", "running"].includes(row.status))).toBe(true);
  }, 60_000);
});
