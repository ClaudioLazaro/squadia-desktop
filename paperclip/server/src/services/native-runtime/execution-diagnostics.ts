import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import {
  agents,
  approvals,
  heartbeatRunEvents,
  heartbeatRuns,
  issueApprovals,
  issueRecoveryActions,
  issueRelations,
  issues,
  issueThreadInteractions,
  type Db,
} from "@paperclipai/db";
import {
  issueReadSqlCondition,
  type AuthorizationActor,
} from "../authorization.js";
import { classifyHarnessFailure } from "../recovery/harness-failure-classifier.js";

const OPEN_EXCLUDED_STATUSES = ["done", "cancelled"] as const;
const ACTIVE_RUN_STATUSES = ["queued", "running", "scheduled_retry"] as const;
const FAILED_RUN_STATUSES = ["failed", "timed_out", "interrupted"] as const;
const MEANINGFUL_PROGRESS_EVENTS = [
  "tool.execution.started",
  "tool.execution.progressed",
  "tool.execution.completed",
  "item.started",
  "item.completed",
  "item.failed",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "turn.cancelled",
  "turn.interrupted",
  "run.result.proposed",
  "run.result.accepted",
  "session.started",
  "session.failed",
  "error",
  "lifecycle",
] as const;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function boundedText(value: unknown, max = 400): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  if (!normalized) return null;
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`;
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

function stderrCategories(error: unknown): string[] {
  if (typeof error !== "string") return [];
  const match = /stderrCategories=([^\s]+)/i.exec(error);
  if (!match?.[1]) return [];
  return [...new Set(match[1].split(",").map((value) => value.trim())
    .filter((value) => /^[a-z0-9_:-]{1,80}$/i.test(value)))]
    .slice(0, 12);
}

function safeFailure(run: {
  id: string;
  status: string;
  errorCode: string | null;
  error: string | null;
  finishedAt: Date | null;
  driverKind: string | null;
} | null) {
  if (!run) return null;
  const classification = classifyHarnessFailure(run);
  return {
    runId: run.id,
    status: run.status,
    errorCode: run.errorCode ?? null,
    failureCategory: classification?.category ?? null,
    failureSummary: classification?.summary ?? null,
    deterministic: classification?.deterministic ?? null,
    retryable: classification?.retryable ?? null,
    stderrCategories: stderrCategories(run.error),
    finishedAt: iso(run.finishedAt),
  };
}

function progressSummary(eventType: string, rawPayload: unknown) {
  const payload = record(record(rawPayload).prpEvent).payload
    ? record(record(record(rawPayload).prpEvent).payload)
    : record(rawPayload);
  if (eventType.startsWith("tool.execution.")) {
    return {
      eventType,
      tool: boundedText(payload.name, 160),
      operation: boundedText(payload.operation, 80),
      status: boundedText(payload.status, 80),
    };
  }
  if (eventType.startsWith("item.")) {
    return {
      eventType,
      kind: boundedText(payload.kind, 80),
      channel: boundedText(payload.channel, 80),
    };
  }
  if (eventType.startsWith("turn.")) {
    return { eventType, status: boundedText(payload.status, 80) };
  }
  if (eventType === "run.result.proposed" || eventType === "run.result.accepted") {
    return { eventType, status: boundedText(payload.action ?? payload.status, 80) };
  }
  if (eventType === "error") {
    return { eventType, code: boundedText(payload.code ?? payload.category, 120) };
  }
  return { eventType };
}

function recoverySummary(action: {
  id: string;
  kind: string;
  status: string;
  cause: string;
  nextAction: string;
  attemptCount: number;
  maxAttempts: number | null;
  ownerType: string;
  createdAt: Date;
  resolvedAt: Date | null;
  evidence: unknown;
} | null) {
  if (!action) return null;
  const evidence = record(action.evidence);
  const freshCheck = record(evidence.freshContinuationCheck ?? evidence.freshContinuation);
  const automaticRecovery = record(evidence.automaticRecovery);
  return {
    actionId: action.id,
    kind: action.kind,
    status: action.status,
    cause: boundedText(action.cause, 160),
    nextAction: boundedText(action.nextAction, 500),
    attemptCount: action.attemptCount,
    maxAttempts: action.maxAttempts,
    ownerType: action.ownerType,
    createdAt: iso(action.createdAt),
    resolvedAt: iso(action.resolvedAt),
    automaticRecoveryReplay: boundedText(automaticRecovery.replay, 80),
    freshContinuationCheck: boundedText(freshCheck.reason, 160),
  };
}

function automaticRecoveryStopped(action: ReturnType<typeof recoverySummary>): boolean {
  if (!action || (action.status !== "active" && action.status !== "escalated")) return false;
  return action.cause === "fresh_continuation_limit_reached"
    || action.cause === "harness_circuit_breaker_open"
    || action.freshContinuationCheck === "fresh_continuation_limit_reached"
    || action.freshContinuationCheck === "harness_circuit_breaker_open";
}

/**
 * One read-only operation for authorized agents: the current state of open and
 * blocked company tasks, active executions, safe last-error classifications,
 * dependencies, last functional progress, recovery attempts, awaited
 * resources, recoverability and the single recommended next action.
 *
 * Only structured metadata is returned. It never includes model reasoning,
 * message text, tool outputs, artifact content, credentials, or raw stderr.
 */
export async function executeExecutionDiagnostics(input: {
  db: Db;
  companyId: string;
  agentId: string;
  issueId: string;
  runId: string;
  privacyActor: AuthorizationActor;
  args: { issueId?: string; limit?: number };
}): Promise<Record<string, unknown>> {
  const { db, companyId } = input;
  const limit = Math.min(50, Math.max(1, input.args.limit ?? 25));
  const readable = await issueReadSqlCondition(db, input.privacyActor);
  const issueFilter = input.args.issueId ? eq(issues.id, input.args.issueId) : undefined;
  const openWhere = and(
    eq(issues.companyId, companyId),
    isNull(issues.hiddenAt),
    notInArray(issues.status, [...OPEN_EXCLUDED_STATUSES]),
    readable,
    ...(issueFilter ? [issueFilter] : []),
  );

  const [tasks, countRows, activeRows, recentFailureRows] = await Promise.all([
    db
      .select({
        id: issues.id,
        identifier: issues.identifier,
        title: issues.title,
        status: issues.status,
        priority: issues.priority,
        assigneeAgentId: issues.assigneeAgentId,
        parentId: issues.parentId,
        updatedAt: issues.updatedAt,
        createdAt: issues.createdAt,
      })
      .from(issues)
      .where(openWhere)
      .orderBy(
        sql`case when ${issues.status} = 'blocked' then 0 else 1 end`,
        desc(issues.updatedAt),
        desc(issues.id),
      )
      .limit(limit),
    db
      .select({
        total: sql<number>`count(*)::int`,
        blocked: sql<number>`count(*) filter (where ${issues.status} = 'blocked')::int`,
      })
      .from(issues)
      .where(openWhere),
    db
      .select({
        runId: heartbeatRuns.id,
        status: heartbeatRuns.status,
        runtimeMode: heartbeatRuns.runtimeMode,
        driverKind: heartbeatRuns.driverKind,
        startedAt: heartbeatRuns.startedAt,
        createdAt: heartbeatRuns.createdAt,
        lastOutputAt: heartbeatRuns.lastOutputAt,
        lastUsefulActionAt: heartbeatRuns.lastUsefulActionAt,
        scheduledRetryAt: heartbeatRuns.scheduledRetryAt,
        scheduledRetryReason: heartbeatRuns.scheduledRetryReason,
        issueId: issues.id,
        identifier: issues.identifier,
        title: issues.title,
        issueStatus: issues.status,
        agentId: heartbeatRuns.agentId,
        agentName: agents.name,
      })
      .from(heartbeatRuns)
      .innerJoin(
        issues,
        and(
          eq(issues.companyId, companyId),
          or(eq(issues.id, heartbeatRuns.issueId), eq(issues.id, heartbeatRuns.nativeIssueId)),
          readable,
        ),
      )
      .leftJoin(agents, eq(agents.id, heartbeatRuns.agentId))
      .where(
        and(
          eq(heartbeatRuns.companyId, companyId),
          inArray(heartbeatRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(heartbeatRuns.startedAt), desc(heartbeatRuns.createdAt))
      .limit(50),
    db
      .select({
        runId: heartbeatRuns.id,
        status: heartbeatRuns.status,
        errorCode: heartbeatRuns.errorCode,
        error: heartbeatRuns.error,
        finishedAt: heartbeatRuns.finishedAt,
        driverKind: heartbeatRuns.driverKind,
        issueId: issues.id,
        identifier: issues.identifier,
        title: issues.title,
      })
      .from(heartbeatRuns)
      .innerJoin(
        issues,
        and(
          eq(issues.companyId, companyId),
          or(eq(issues.id, heartbeatRuns.issueId), eq(issues.id, heartbeatRuns.nativeIssueId)),
          readable,
        ),
      )
      .where(
        and(
          eq(heartbeatRuns.companyId, companyId),
          inArray(heartbeatRuns.status, [...FAILED_RUN_STATUSES]),
          gte(heartbeatRuns.finishedAt, new Date(Date.now() - 7 * 24 * 60 * 60_000)),
        ),
      )
      .orderBy(desc(heartbeatRuns.finishedAt))
      .limit(20),
  ]);

  const taskIds = tasks.map((task) => task.id);
  const [taskRuns, recoveryRows, dependencyRows, questionRows, approvalRows] =
    taskIds.length === 0
      ? [[], [], [], [], []]
      : await Promise.all([
          db
            .select({
              runId: heartbeatRuns.id,
              status: heartbeatRuns.status,
              errorCode: heartbeatRuns.errorCode,
              error: heartbeatRuns.error,
              runtimeMode: heartbeatRuns.runtimeMode,
              driverKind: heartbeatRuns.driverKind,
              startedAt: heartbeatRuns.startedAt,
              finishedAt: heartbeatRuns.finishedAt,
              createdAt: heartbeatRuns.createdAt,
              lastOutputAt: heartbeatRuns.lastOutputAt,
              lastUsefulActionAt: heartbeatRuns.lastUsefulActionAt,
              scheduledRetryAt: heartbeatRuns.scheduledRetryAt,
              scheduledRetryReason: heartbeatRuns.scheduledRetryReason,
              issueId: heartbeatRuns.issueId,
              nativeIssueId: heartbeatRuns.nativeIssueId,
              contextSnapshot: heartbeatRuns.contextSnapshot,
            })
            .from(heartbeatRuns)
            .where(
              and(
                eq(heartbeatRuns.companyId, companyId),
                or(
                  inArray(heartbeatRuns.issueId, taskIds),
                  inArray(heartbeatRuns.nativeIssueId, taskIds),
                ),
              ),
            )
            .orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id))
            .limit(Math.min(500, limit * 10)),
          db
            .select({
              id: issueRecoveryActions.id,
              sourceIssueId: issueRecoveryActions.sourceIssueId,
              kind: issueRecoveryActions.kind,
              status: issueRecoveryActions.status,
              cause: issueRecoveryActions.cause,
              nextAction: issueRecoveryActions.nextAction,
              attemptCount: issueRecoveryActions.attemptCount,
              maxAttempts: issueRecoveryActions.maxAttempts,
              ownerType: issueRecoveryActions.ownerType,
              createdAt: issueRecoveryActions.createdAt,
              resolvedAt: issueRecoveryActions.resolvedAt,
              updatedAt: issueRecoveryActions.updatedAt,
              evidence: issueRecoveryActions.evidence,
            })
            .from(issueRecoveryActions)
            .where(
              and(
                eq(issueRecoveryActions.companyId, companyId),
                inArray(issueRecoveryActions.sourceIssueId, taskIds),
              ),
            )
            .orderBy(desc(issueRecoveryActions.updatedAt))
            .limit(Math.min(400, limit * 8)),
          db
            .select({
              blockedIssueId: issueRelations.relatedIssueId,
              blockerId: issues.id,
              identifier: issues.identifier,
              title: issues.title,
              status: issues.status,
            })
            .from(issueRelations)
            .innerJoin(issues, eq(issues.id, issueRelations.issueId))
            .where(
              and(
                eq(issueRelations.companyId, companyId),
                eq(issueRelations.type, "blocks"),
                inArray(issueRelations.relatedIssueId, taskIds),
              ),
            )
            .limit(200),
          db
            .select({
              id: issueThreadInteractions.id,
              issueId: issueThreadInteractions.issueId,
              status: issueThreadInteractions.status,
              createdAt: issueThreadInteractions.createdAt,
            })
            .from(issueThreadInteractions)
            .where(
              and(
                eq(issueThreadInteractions.companyId, companyId),
                inArray(issueThreadInteractions.issueId, taskIds),
                eq(issueThreadInteractions.status, "pending"),
              ),
            )
            .limit(100),
          db
            .select({
              issueId: issueApprovals.issueId,
              approvalId: approvals.id,
              status: approvals.status,
              type: approvals.type,
            })
            .from(issueApprovals)
            .innerJoin(
              approvals,
              and(
                eq(approvals.id, issueApprovals.approvalId),
                eq(approvals.companyId, companyId),
              ),
            )
            .where(
              and(
                eq(issueApprovals.companyId, companyId),
                inArray(issueApprovals.issueId, taskIds),
                inArray(approvals.status, ["pending", "revision_requested"]),
              ),
            )
            .limit(100),
        ]);

  const agentIds = [...new Set(tasks.map((task) => task.assigneeAgentId).filter((id): id is string => Boolean(id)))];
  const assigneeRows = agentIds.length === 0
    ? []
    : await db
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(and(eq(agents.companyId, companyId), inArray(agents.id, agentIds)));
  const assigneeNames = new Map(assigneeRows.map((row) => [row.id, row.name]));

  const runsByTask = new Map<string, typeof taskRuns>();
  for (const run of taskRuns) {
    const ids = new Set<string>();
    if (run.issueId) ids.add(run.issueId);
    if (run.nativeIssueId) ids.add(run.nativeIssueId);
    const contextIssue = record(run.contextSnapshot).issueId;
    if (typeof contextIssue === "string") ids.add(contextIssue);
    for (const id of ids) {
      if (!taskIds.includes(id)) continue;
      const existing = runsByTask.get(id) ?? [];
      existing.push(run);
      runsByTask.set(id, existing);
    }
  }

  const latestRunIds = new Set<string>();
  for (const task of tasks) {
    const runs = runsByTask.get(task.id) ?? [];
    if (runs[0]) latestRunIds.add(runs[0].runId);
    const active = runs.find((run) => (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status));
    if (active) latestRunIds.add(active.runId);
  }
  const progressEvents = latestRunIds.size === 0
    ? []
    : await db
        .select({
          runId: heartbeatRunEvents.runId,
          eventType: heartbeatRunEvents.eventType,
          payload: heartbeatRunEvents.payload,
          createdAt: heartbeatRunEvents.createdAt,
        })
        .from(heartbeatRunEvents)
        .where(
          and(
            eq(heartbeatRunEvents.companyId, companyId),
            inArray(heartbeatRunEvents.runId, [...latestRunIds]),
            inArray(heartbeatRunEvents.eventType, [...MEANINGFUL_PROGRESS_EVENTS]),
          ),
        )
        .orderBy(desc(heartbeatRunEvents.createdAt), desc(heartbeatRunEvents.id))
        .limit(Math.min(400, latestRunIds.size * 12));
  const progressByRun = new Map<string, (typeof progressEvents)[number]>();
  for (const event of progressEvents) {
    if (!progressByRun.has(event.runId)) progressByRun.set(event.runId, event);
  }

  const recoveryByTask = new Map<string, typeof recoveryRows>();
  for (const action of recoveryRows) {
    const existing = recoveryByTask.get(action.sourceIssueId) ?? [];
    if (existing.length < 5) existing.push(action);
    recoveryByTask.set(action.sourceIssueId, existing);
  }
  const dependenciesByTask = new Map<string, typeof dependencyRows>();
  for (const dependency of dependencyRows) {
    const existing = dependenciesByTask.get(dependency.blockedIssueId) ?? [];
    existing.push(dependency);
    dependenciesByTask.set(dependency.blockedIssueId, existing);
  }
  const questionsByTask = new Map<string, typeof questionRows>();
  for (const question of questionRows) {
    const existing = questionsByTask.get(question.issueId) ?? [];
    existing.push(question);
    questionsByTask.set(question.issueId, existing);
  }
  const approvalsByTask = new Map<string, typeof approvalRows>();
  for (const approval of approvalRows) {
    const existing = approvalsByTask.get(approval.issueId) ?? [];
    existing.push(approval);
    approvalsByTask.set(approval.issueId, existing);
  }

  const diagnostics = tasks.map((task) => {
    const runs = runsByTask.get(task.id) ?? [];
    const latestRun = runs[0] ?? null;
    const activeRun = runs.find((run) => (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) ?? null;
    const latestErrorRun = runs.find((run) => (FAILED_RUN_STATUSES as readonly string[]).includes(run.status)) ?? null;
    const latestAction = recoveryByTask.get(task.id)?.[0] ?? null;
    const activeAction = recoveryByTask.get(task.id)?.find((action) => action.status === "active" || action.status === "escalated") ?? null;
    const latestRecovery = recoverySummary(activeAction ?? latestAction);
    const dependencies = (dependenciesByTask.get(task.id) ?? []).map((dependency) => ({
      issueId: dependency.blockerId,
      identifier: dependency.identifier,
      title: boundedText(dependency.title, 200),
      status: dependency.status,
      resolved: (OPEN_EXCLUDED_STATUSES as readonly string[]).includes(dependency.status) || dependency.status === "done",
    }));
    const unresolvedDependencies = dependencies.filter((dependency) => !dependency.resolved
      && !["done", "cancelled"].includes(dependency.status));
    const questions = questionsByTask.get(task.id) ?? [];
    const approvalsPending = approvalsByTask.get(task.id) ?? [];
    const awaitedResources: Array<Record<string, unknown>> = [
      ...unresolvedDependencies.map((dependency) => ({
        kind: "dependency",
        issueId: dependency.issueId,
        identifier: dependency.identifier,
        title: dependency.title,
        status: dependency.status,
      })),
      ...questions.map((question) => ({
        kind: "human_answer",
        interactionId: question.id,
        createdAt: iso(question.createdAt),
      })),
      ...approvalsPending.map((approval) => ({
        kind: "approval",
        approvalId: approval.approvalId,
        type: approval.type,
        status: approval.status,
      })),
    ];
    if (activeRun?.scheduledRetryAt && activeRun.scheduledRetryAt.getTime() > Date.now()) {
      awaitedResources.push({
        kind: "scheduled_retry",
        at: iso(activeRun.scheduledRetryAt),
        reason: boundedText(activeRun.scheduledRetryReason, 120),
      });
    }
    const stopped = automaticRecoveryStopped(latestRecovery);
    if (stopped) {
      awaitedResources.push({
        kind: "operator_action",
        reason: latestRecovery?.cause ?? latestRecovery?.freshContinuationCheck ?? "automatic_recovery_stopped",
      });
    }
    const lastError = latestErrorRun
      ? safeFailure({
          id: latestErrorRun.runId,
          status: latestErrorRun.status,
          errorCode: latestErrorRun.errorCode,
          error: latestErrorRun.error,
          finishedAt: latestErrorRun.finishedAt,
          driverKind: latestErrorRun.driverKind,
        })
      : null;
    const blocking = task.status !== "blocked"
      ? null
      : {
          reason: boundedText(activeAction?.nextAction, 500)
            ?? (unresolvedDependencies.length > 0 ? "Waiting for blocking task(s) to complete." : null)
            ?? (questions.length > 0 ? "Waiting for a human answer." : null)
            ?? (approvalsPending.length > 0 ? "Waiting for an approval." : null)
            ?? lastError?.failureSummary
            ?? "Task is blocked.",
          cause: boundedText(activeAction?.cause, 160) ?? latestRecovery?.freshContinuationCheck ?? null,
          ownerType: activeAction?.ownerType ?? null,
          recoveryActionId: latestRecovery?.actionId ?? null,
          recoveryAttempts: runs.filter((run) => (FAILED_RUN_STATUSES as readonly string[]).includes(run.status)).length,
          lastRecovery: latestRecovery,
          awaitedResources,
          dependencies,
          recoverable: false,
          recoveryMode: "manual_retry_required",
          nextAction: "Review the recorded failure and retry when ready.",
        };
    if (blocking) {
      if (unresolvedDependencies.length > 0) {
        blocking.recoverable = false;
        blocking.recoveryMode = "blocked_dependency";
        blocking.nextAction = `Wait for blocking task(s) to complete: ${unresolvedDependencies.map((dependency) => dependency.identifier ?? dependency.issueId).join(", ")}.`;
      } else if (questions.length > 0 || approvalsPending.length > 0) {
        blocking.recoverable = true;
        blocking.recoveryMode = "awaiting_human_input";
        blocking.nextAction = questions.length > 0
          ? "Wait for the pending human answer; the task resumes when it is provided."
          : "Wait for the pending approval decision.";
      } else if (stopped) {
        blocking.recoverable = false;
        blocking.recoveryMode = "manual_retry_required";
        blocking.nextAction = lastError?.failureSummary
          ? `Fix the harness/provider failure (${lastError.failureSummary}) and retry manually; automatic recovery is stopped.`
          : "Review the recorded failure and retry manually; automatic recovery is stopped.";
      } else if (activeAction) {
        blocking.recoverable = true;
        blocking.recoveryMode = "automatic_recovery_pending";
        blocking.nextAction = boundedText(activeAction.nextAction, 500) ?? "Automatic recovery is pending.";
      } else if (lastError?.deterministic) {
        blocking.recoverable = false;
        blocking.recoveryMode = "manual_retry_required";
        blocking.nextAction = `Fix the harness/provider failure (${lastError.failureSummary}) before retrying.`;
      } else if (latestErrorRun) {
        blocking.recoverable = true;
        blocking.recoveryMode = "manual_retry_available";
        blocking.nextAction = "Retry the task to start a fresh execution.";
      } else {
        blocking.recoverable = true;
        blocking.recoveryMode = "manual_retry_available";
        blocking.nextAction = "Inspect the task state and retry when ready.";
      }
    }
    const progressEvent = latestRun ? progressByRun.get(latestRun.runId) ?? null : null;
    const lastProgress = progressEvent
      ? { at: iso(progressEvent.createdAt), ...progressSummary(progressEvent.eventType, progressEvent.payload) }
      : null;
    return {
      id: task.id,
      identifier: task.identifier,
      title: boundedText(task.title, 200),
      status: task.status,
      priority: task.priority,
      assigneeAgentId: task.assigneeAgentId,
      assigneeName: task.assigneeAgentId ? assigneeNames.get(task.assigneeAgentId) ?? null : null,
      isActiveTask: task.id === input.issueId,
      updatedAt: iso(task.updatedAt),
      activeRun: activeRun
        ? {
            runId: activeRun.runId,
            status: activeRun.status,
            startedAt: iso(activeRun.startedAt),
            driverKind: activeRun.driverKind,
            lastOutputAt: iso(activeRun.lastOutputAt),
            lastUsefulActionAt: iso(activeRun.lastUsefulActionAt),
          }
        : null,
      lastRun: latestRun
        ? {
            runId: latestRun.runId,
            status: latestRun.status,
            driverKind: latestRun.driverKind,
            startedAt: iso(latestRun.startedAt),
            finishedAt: iso(latestRun.finishedAt),
            scheduledRetryAt: iso(latestRun.scheduledRetryAt),
            scheduledRetryReason: boundedText(latestRun.scheduledRetryReason, 120),
          }
        : null,
      lastProgress: lastProgress ?? (latestRun?.lastUsefulActionAt
        ? { at: iso(latestRun.lastUsefulActionAt), eventType: "run.last_useful_action" }
        : latestRun?.lastOutputAt
          ? { at: iso(latestRun.lastOutputAt), eventType: "run.last_output" }
          : null),
      lastError,
      recovery: {
        consecutiveFailures: (() => {
          let count = 0;
          for (const run of runs) {
            if (run.status === "succeeded") break;
            if ((FAILED_RUN_STATUSES as readonly string[]).includes(run.status)) count += 1;
          }
          return count;
        })(),
        actions: (recoveryByTask.get(task.id) ?? []).map((action) => recoverySummary(action)),
      },
      blocked: task.status === "blocked",
      blocking,
    };
  });

  return {
    schema: "paperclip.execution_diagnostics.v1",
    generatedAt: new Date().toISOString(),
    companyId,
    activeTaskId: input.issueId,
    activeRunId: input.runId,
    summary: {
      openTasks: Number(countRows[0]?.total ?? tasks.length),
      blockedTasks: Number(countRows[0]?.blocked ?? tasks.filter((task) => task.status === "blocked").length),
      activeExecutions: activeRows.length,
      recentErrors: recentFailureRows.length,
      deterministicRecentErrors: recentFailureRows
        .filter((run) => classifyHarnessFailure(run)?.deterministic === true).length,
      automaticRecoveryStopped: diagnostics.filter((entry) =>
        entry.blocking && (entry.blocking.recoveryMode === "manual_retry_required")
        && automaticRecoveryStopped(entry.blocking.lastRecovery)).length,
      awaitingHumanInput: diagnostics.filter((entry) =>
        entry.blocking?.recoveryMode === "awaiting_human_input").length,
    },
    tasks: diagnostics,
    activeExecutions: activeRows.map((run) => ({
      runId: run.runId,
      issueId: run.issueId,
      identifier: run.identifier,
      title: boundedText(run.title, 200),
      status: run.status,
      agentId: run.agentId,
      agentName: run.agentName,
      runtimeMode: run.runtimeMode,
      driverKind: run.driverKind,
      startedAt: iso(run.startedAt),
      lastOutputAt: iso(run.lastOutputAt),
      lastUsefulActionAt: iso(run.lastUsefulActionAt),
      scheduledRetryAt: iso(run.scheduledRetryAt),
      scheduledRetryReason: boundedText(run.scheduledRetryReason, 120),
    })),
    recentErrors: recentFailureRows.map((run) => ({
      issueId: run.issueId,
      identifier: run.identifier,
      title: boundedText(run.title, 200),
      ...safeFailure({
        id: run.runId,
        status: run.status,
        errorCode: run.errorCode,
        error: run.error,
        finishedAt: run.finishedAt,
        driverKind: run.driverKind,
      }),
    })),
  };
}
