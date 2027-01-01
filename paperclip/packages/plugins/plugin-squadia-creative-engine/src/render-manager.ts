/**
 * RenderManager centralizes render/creative resource leases for jobs executed
 * by the Creative Engine, delegating per-kind budgets to ResourceManager and
 * tracking which jobs currently hold leases for diagnostics.
 */
import { ResourceManager, type ResourceKind, type ResourceLease } from "../../../../../packages/resource-manager/src/index.js";
import { creativeResourceKindForJob } from "./resource-kind.js";

export interface RenderJobLike {
  id?: string;
  kind: string;
  companyId?: string | null;
}

export interface RenderManagerDiagnostics {
  activeLeases: number;
  activeByKind: Record<string, number>;
  trackedJobs: Array<{ jobId: string | null; kind: ResourceKind; companyId: string | null; acquiredAt: number }>;
}

export class RenderManager {
  readonly resources: ResourceManager;
  #tracked = new Map<symbol, { jobId: string | null; kind: ResourceKind; companyId: string | null; acquiredAt: number }>();

  constructor(resources: ResourceManager) {
    this.resources = resources;
  }

  /** Attempts to acquire the render/resource lease for a job without waiting. */
  tryAcquire(job: RenderJobLike, now = Date.now()): ResourceLease | null {
    const kind = creativeResourceKindForJob(job.kind);
    const lease = this.resources.tryAcquire(kind, job.companyId ?? null);
    if (!lease) return null;
    return this.#track(job, lease, now);
  }

  /** Waits (bounded/abortable) for a lease for a job. */
  async acquire(job: RenderJobLike, options: { timeoutMs?: number; signal?: AbortSignal; now?: number } = {}): Promise<ResourceLease | null> {
    const kind = creativeResourceKindForJob(job.kind);
    const lease = await this.resources.acquire(kind, {
      companyId: job.companyId ?? null,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    if (!lease) return null;
    return this.#track(job, lease, options.now ?? Date.now());
  }

  #track(job: RenderJobLike, lease: ResourceLease, now: number): ResourceLease {
    const token = Symbol("render-lease");
    this.#tracked.set(token, {
      jobId: job.id ?? null,
      kind: lease.kind,
      companyId: job.companyId ?? null,
      acquiredAt: now,
    });
    let released = false;
    return {
      kind: lease.kind,
      companyId: lease.companyId,
      release: () => {
        if (released) return;
        released = true;
        this.#tracked.delete(token);
        lease.release();
      },
    };
  }

  diagnostics(): RenderManagerDiagnostics {
    const activeByKind: Record<string, number> = {};
    for (const entry of this.#tracked.values()) activeByKind[entry.kind] = (activeByKind[entry.kind] ?? 0) + 1;
    return {
      activeLeases: this.#tracked.size,
      activeByKind,
      trackedJobs: [...this.#tracked.values()],
    };
  }
}
