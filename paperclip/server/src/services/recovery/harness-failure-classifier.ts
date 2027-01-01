import { and, desc, eq, gte, inArray, isNull, ne } from "drizzle-orm";
import { heartbeatRuns, type Db } from "@paperclipai/db";

/**
 * Classification of provider/harness failures for recovery decisions.
 *
 * Deterministic harness failures (for example the ACPX sidecar aborting the
 * provider after its bounded output queue overflows) cannot be fixed by a
 * fresh session. They trip a provider/harness circuit breaker across tasks so
 * automatic recovery does not burn one full reasoning turn per task until the
 * per-task identical-failure cap is reached.
 */
export type HarnessFailureCategory =
  | "harness_output_overflow"
  | "provider_session_incompatible"
  | "provider_transport_transient"
  | "provider_terminal_failed";

export type HarnessFailureClassification = {
  readonly category: HarnessFailureCategory;
  readonly deterministic: boolean;
  readonly retryable: boolean;
  readonly summary: string;
};

export const HARNESS_CIRCUIT_BREAKER_REASON = "harness_circuit_breaker_open" as const;
export const HARNESS_CIRCUIT_BREAKER_WINDOW_MS = 2 * 60 * 60_000;
/**
 * Two failures of the same deterministic harness category inside the window
 * (the current run plus one prior run) open the breaker.
 */
export const HARNESS_CIRCUIT_BREAKER_THRESHOLD = 2;

const OVERFLOW_MARKERS = [
  "sidecar_output_buffer_limit_exceeded",
  "output_buffer_limit_exceeded",
  "output_frame_too_large",
  "acpx sidecar output buffer limit exceeded",
] as const;

const SESSION_INCOMPATIBLE_MARKERS = [
  "native_provider_state_incompatible",
  "provider resumed with a different tagged session identity",
] as const;

const TRANSIENT_TRANSPORT_MARKERS = [
  "provider_transport_failed",
  "runner_ingress_unavailable",
  "transport_timeout",
  "transport_closed",
] as const;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function classifyHarnessFailure(input: {
  errorCode?: string | null;
  error?: string | null;
}): HarnessFailureClassification | null {
  const errorCode =
    typeof input.errorCode === "string" ? input.errorCode.trim() : "";
  const error = typeof input.error === "string" ? input.error : "";
  const haystack = `${errorCode}\n${error}`.toLowerCase();
  if (!haystack.trim()) return null;
  if (OVERFLOW_MARKERS.some((marker) => haystack.includes(marker))) {
    return {
      category: "harness_output_overflow",
      deterministic: true,
      retryable: false,
      summary: "ACPX sidecar output overflow terminated the provider turn",
    };
  }
  if (SESSION_INCOMPATIBLE_MARKERS.some((marker) => haystack.includes(marker))) {
    return {
      category: "provider_session_incompatible",
      deterministic: true,
      retryable: false,
      summary: "Provider session identity is incompatible with resumed state",
    };
  }
  if (
    errorCode !== "native_provider_terminal_failed" &&
    TRANSIENT_TRANSPORT_MARKERS.some((marker) => haystack.includes(marker))
  ) {
    return {
      category: "provider_transport_transient",
      deterministic: false,
      retryable: true,
      summary: "Transient provider transport interruption",
    };
  }
  if (haystack.includes("native_provider_terminal_failed")) {
    return {
      category: "provider_terminal_failed",
      deterministic: false,
      retryable: true,
      summary: "Provider ended the turn with a terminal failure",
    };
  }
  return null;
}

export type HarnessCircuitBreakerState = {
  readonly open: boolean;
  readonly priorFailures: number;
  readonly category: HarnessFailureCategory | null;
  readonly classification: HarnessFailureClassification | null;
};

/**
 * Counts recent failures of the same deterministic harness category for the
 * same company and driver kind. Runs with a different driver kind (for example
 * ACPX tasks versus a Codex app-server agent) do not share a breaker.
 */
export async function harnessCircuitBreaker(
  db: Db,
  input: {
    companyId: string;
    run: {
      id: string;
      errorCode?: string | null;
      error?: string | null;
      driverKind?: string | null;
    };
    now?: Date;
    classification?: HarnessFailureClassification | null;
  },
): Promise<HarnessCircuitBreakerState> {
  const classification =
    input.classification ?? classifyHarnessFailure(input.run);
  if (!classification?.deterministic) {
    return {
      open: false,
      priorFailures: 0,
      category: classification?.category ?? null,
      classification,
    };
  }
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - HARNESS_CIRCUIT_BREAKER_WINDOW_MS);
  const driverKind =
    typeof input.run.driverKind === "string" && input.run.driverKind.trim()
      ? input.run.driverKind.trim()
      : null;
  const rows = await db
    .select({
      id: heartbeatRuns.id,
      errorCode: heartbeatRuns.errorCode,
      error: heartbeatRuns.error,
      driverKind: heartbeatRuns.driverKind,
    })
    .from(heartbeatRuns)
    .where(
      and(
        eq(heartbeatRuns.companyId, input.companyId),
        ne(heartbeatRuns.id, input.run.id),
        inArray(heartbeatRuns.status, ["failed", "timed_out", "interrupted"]),
        gte(heartbeatRuns.finishedAt, since),
        driverKind
          ? eq(heartbeatRuns.driverKind, driverKind)
          : isNull(heartbeatRuns.driverKind),
      ),
    )
    .orderBy(desc(heartbeatRuns.finishedAt))
    .limit(64);
  const priorFailures = rows.filter(
    (row) => classifyHarnessFailure(row)?.category === classification.category,
  ).length;
  return {
    open:
      priorFailures + 1 >= HARNESS_CIRCUIT_BREAKER_THRESHOLD,
    priorFailures,
    category: classification.category,
    classification,
  };
}

/** Exposed for diagnostics consumers that summarize a run failure safely. */
export function runFailureRecord(value: unknown): Record<string, unknown> {
  return record(value);
}
