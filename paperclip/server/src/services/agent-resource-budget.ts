/**
 * Process-wide agent execution budget over the shared @squadia/resource-manager
 * package. Heartbeat runs acquire an "agent" lease before doing provider work
 * (and release it in their finally block), so concurrent agent executions stay
 * within the hardware-aware budget shared with the Creative Engine. Waiting is
 * bounded per attempt and re-checks the abort signal so cancellation and
 * shutdown never leave a run queued forever.
 */
import {
  ResourceManager,
  type ResourceLease,
  type ResourceManagerDiagnostics,
} from "@squadia/resource-manager";
import type { LocalTelemetry } from "@squadia/observability";
import { squadiaTelemetry } from "./squadia/telemetry.js";

type BudgetTelemetry = Pick<LocalTelemetry, "increment" | "gauge">;

export interface AgentResourceBudgetOptions {
  manager?: ResourceManager;
  telemetry?: BudgetTelemetry;
  /** Maximum wait per acquisition attempt before re-checking the abort signal. */
  waitMs?: number;
}

export interface AcquireAgentLeaseOptions {
  companyId?: string | null;
  signal?: AbortSignal;
  waitMs?: number;
}

function abortError(): Error {
  const error = new Error("Agent resource acquisition aborted");
  error.name = "AbortError";
  return error;
}

export class AgentResourceBudget {
  readonly manager: ResourceManager;
  readonly #telemetry: BudgetTelemetry;
  readonly #waitMs: number;

  constructor(options: AgentResourceBudgetOptions = {}) {
    this.manager = options.manager ?? new ResourceManager();
    this.#telemetry = options.telemetry ?? squadiaTelemetry;
    this.#waitMs = options.waitMs ?? 30_000;
    this.#refreshGauge();
  }

  #refreshGauge(): void {
    const diagnostics = this.manager.diagnostics();
    this.#telemetry.gauge("agent.resources.active", diagnostics.active.agent);
    this.#telemetry.gauge("agent.resources.limit", diagnostics.limits.agent);
  }

  #instrument(lease: ResourceLease): ResourceLease {
    let released = false;
    return {
      kind: lease.kind,
      companyId: lease.companyId,
      release: () => {
        if (released) return;
        released = true;
        lease.release();
        this.#telemetry.increment("agent.resources.released");
        this.#refreshGauge();
      },
    };
  }

  tryAcquire(companyId?: string | null): ResourceLease | null {
    const lease = this.manager.tryAcquire("agent", companyId ?? null);
    if (!lease) {
      this.#telemetry.increment("agent.resources.rejected");
      return null;
    }
    this.#telemetry.increment("agent.resources.acquired");
    this.#refreshGauge();
    return this.#instrument(lease);
  }

  /**
   * Waits (FIFO) until an agent slot is free or the signal aborts. The wait
   * re-checks the signal every `waitMs` milliseconds; `waitMs <= 0` rejects
   * immediately by returning null when no slot is available.
   */
  async acquire(options: AcquireAgentLeaseOptions = {}): Promise<ResourceLease | null> {
    const waitMs = options.waitMs ?? this.#waitMs;
    for (;;) {
      if (options.signal?.aborted) throw abortError();
      const lease = await this.manager.acquire("agent", {
        companyId: options.companyId ?? null,
        signal: options.signal,
        timeoutMs: waitMs,
      });
      if (lease) {
        this.#telemetry.increment("agent.resources.acquired");
        this.#refreshGauge();
        return this.#instrument(lease);
      }
      if (waitMs <= 0) {
        this.#telemetry.increment("agent.resources.rejected");
        return null;
      }
      this.#telemetry.increment("agent.resources.waited");
    }
  }

  diagnostics(): ResourceManagerDiagnostics {
    return this.manager.diagnostics();
  }
}

let defaultBudget: AgentResourceBudget | null = null;

export function getAgentResourceBudget(): AgentResourceBudget {
  if (!defaultBudget) defaultBudget = new AgentResourceBudget();
  return defaultBudget;
}

export function resetAgentResourceBudgetForTests(): void {
  defaultBudget?.manager.dispose();
  defaultBudget = null;
}
