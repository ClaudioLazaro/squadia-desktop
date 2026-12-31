import os from "node:os";
import { statfsSync } from "node:fs";

export type ResourceKind = "agent" | "creative" | "render" | "audio" | "download";
export type ResourceProfileName = "conservative" | "balanced" | "performance";

export interface ResourceSnapshot {
  capturedAt: string;
  platform: string;
  arch: string;
  cpu: { cores: number; model: string; loadAverage1m: number | null };
  memory: { totalBytes: number; freeBytes: number; availableBytes: number };
  disk: { path: string | null; freeBytes: number | null; totalBytes: number | null } | null;
}

export interface ResourceLimits {
  profile: ResourceProfileName;
  agent: number;
  creative: number;
  render: number;
  audio: number;
  download: number;
}

export interface ResourceLease {
  readonly kind: ResourceKind;
  readonly companyId: string | null;
  release(): void;
}

export interface ResourceManagerOptions {
  env?: NodeJS.ProcessEnv;
  snapshot?: ResourceSnapshot;
  profile?: ResourceProfileName;
  diskPath?: string;
}

const KINDS: readonly ResourceKind[] = ["agent", "creative", "render", "audio", "download"];

function finitePositive(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function readDisk(path: string | null): ResourceSnapshot["disk"] {
  if (!path) return null;
  try {
    const stat = statfsSync(path);
    return { path, freeBytes: stat.bavail * stat.bsize, totalBytes: stat.blocks * stat.bsize };
  } catch {
    return null;
  }
}

export function captureResourceSnapshot(options: { diskPath?: string } = {}): ResourceSnapshot {
  const cpus = os.cpus();
  const load = os.loadavg?.()[0];
  const diskPath = options.diskPath ?? (process.platform === "win32" ? null : "/");
  return {
    capturedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    cpu: {
      cores: Math.max(1, cpus.length),
      model: cpus[0]?.model ?? "unknown",
      loadAverage1m: Number.isFinite(load) ? Number(load) : null,
    },
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
      availableBytes: os.freemem(),
    },
    disk: readDisk(diskPath),
  };
}

export function resolveResourceProfile(env: NodeJS.ProcessEnv = process.env): ResourceProfileName {
  const value = String(env.SQUADIA_RESOURCE_PROFILE ?? "").trim().toLowerCase();
  if (value === "conservative" || value === "balanced" || value === "performance") return value;
  return "balanced";
}

/** Conservative budgets leave headroom for the Tauri/WebKit shell and PostgreSQL. */
export function computeResourceLimits(
  snapshot: ResourceSnapshot,
  env: NodeJS.ProcessEnv = process.env,
): ResourceLimits {
  const profile = resolveResourceProfile(env);
  const cores = Math.max(1, snapshot.cpu.cores);
  const totalGiB = snapshot.memory.totalBytes / 1024 ** 3;
  const freeGiB = snapshot.memory.availableBytes / 1024 ** 3;
  const scale = profile === "conservative" ? 0.5 : profile === "performance" ? 1.5 : 1;
  const memoryTight = freeGiB < 1.5 || totalGiB < 8;
  const atLeastOne = (value: number) => Math.max(1, Math.floor(value));
  const defaults: ResourceLimits = {
    profile,
    agent: memoryTight ? 1 : atLeastOne(Math.min(4, (cores * 0.25) * scale)),
    creative: memoryTight ? 1 : atLeastOne(Math.min(3, (cores * 0.35) * scale)),
    render: memoryTight ? 1 : atLeastOne(Math.min(2, (cores * 0.2) * scale)),
    audio: memoryTight ? 1 : atLeastOne(Math.min(2, (cores * 0.25) * scale)),
    download: atLeastOne(Math.min(2, (cores * 0.2) * scale + 0.5)),
  };
  if (memoryTight) {
    defaults.creative = 1;
    defaults.agent = 1;
  }
  const creativeOverride = finitePositive(env.SQUADIA_CREATIVE_CONCURRENCY);
  if (creativeOverride) defaults.creative = Math.max(1, Math.min(8, Math.floor(creativeOverride)));
  const agentOverride = finitePositive(env.SQUADIA_AGENT_CONCURRENCY);
  if (agentOverride) defaults.agent = Math.max(1, Math.min(8, Math.floor(agentOverride)));
  return defaults;
}

export interface ResourceManagerDiagnostics {
  profile: ResourceProfileName;
  limits: ResourceLimits;
  active: Record<ResourceKind, number>;
  queued: Record<ResourceKind, number>;
  acquired: number;
  released: number;
  rejected: number;
  snapshot: ResourceSnapshot;
}

/**
 * Small in-process resource manager. It never overcommits past the computed
 * per-kind limits and degrades to rejection (caller retries later) instead of
 * queuing unbounded work in memory.
 */
export class ResourceManager {
  readonly snapshot: ResourceSnapshot;
  readonly limits: ResourceLimits;
  private readonly active = new Map<ResourceKind, number>();
  private readonly queued = new Map<ResourceKind, number>();
  private readonly waiters = new Map<ResourceKind, Array<{
    resolve: (lease: ResourceLease | null) => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
  }>>();
  private acquired = 0;
  private released = 0;
  private rejected = 0;
  private disposed = false;

  constructor(options: ResourceManagerOptions = {}) {
    this.snapshot = options.snapshot ?? captureResourceSnapshot({ diskPath: options.diskPath });
    this.limits = options.profile
      ? { ...computeResourceLimits(this.snapshot, options.env ?? process.env), profile: options.profile }
      : computeResourceLimits(this.snapshot, options.env ?? process.env);
    for (const kind of KINDS) {
      this.active.set(kind, 0);
      this.queued.set(kind, 0);
    }
  }

  /** Update memory/load observation without changing the computed limits. */
  refresh(): ResourceSnapshot {
    const fresh = captureResourceSnapshot();
    (this.snapshot.memory as ResourceSnapshot["memory"]).freeBytes = fresh.memory.freeBytes;
    (this.snapshot.memory as ResourceSnapshot["memory"]).availableBytes = fresh.memory.availableBytes;
    (this.snapshot.cpu as ResourceSnapshot["cpu"]).loadAverage1m = fresh.cpu.loadAverage1m;
    return fresh;
  }

  tryAcquire(kind: ResourceKind, companyId?: string | null): ResourceLease | null {
    if (this.disposed) return null;
    const current = this.active.get(kind) ?? 0;
    if (current >= this.limits[kind]) {
      this.rejected += 1;
      return null;
    }
    return this.grant(kind, companyId ?? null);
  }

  /** Wait (bounded) for a slot. Rejects with AbortError when the signal aborts. */
  async acquire(
    kind: ResourceKind,
    options: { companyId?: string | null; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<ResourceLease | null> {
    if (options.signal?.aborted) throw abortError();
    const immediate = this.tryAcquire(kind, options.companyId ?? null);
    if (immediate) return immediate;
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (timeoutMs <= 0) return null;
    if (this.disposed) return null;
    return new Promise<ResourceLease | null>((resolve, reject) => {
      const queue = this.waiters.get(kind) ?? [];
      const companyId = options.companyId ?? null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiter = {
        resolve,
        reject,
        cleanup: () => {
          if (timer) clearTimeout(timer);
          options.signal?.removeEventListener("abort", onAbort);
        },
      };
      const onAbort = () => {
        this.removeWaiter(kind, waiter);
        waiter.cleanup();
        reject(abortError());
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        this.removeWaiter(kind, waiter);
        waiter.cleanup();
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
      queue.push(waiter);
      this.waiters.set(kind, queue);
      this.queued.set(kind, queue.length);
      void companyId;
    });
  }

  private grant(kind: ResourceKind, companyId: string | null): ResourceLease {
    this.active.set(kind, (this.active.get(kind) ?? 0) + 1);
    this.acquired += 1;
    let released = false;
    return {
      kind,
      companyId,
      release: () => {
        if (released) return;
        released = true;
        this.released += 1;
        this.active.set(kind, Math.max(0, (this.active.get(kind) ?? 1) - 1));
        this.drain(kind);
      },
    };
  }

  private drain(kind: ResourceKind): void {
    const queue = this.waiters.get(kind);
    if (!queue || queue.length === 0) return;
    while ((this.active.get(kind) ?? 0) < this.limits[kind] && queue.length > 0) {
      const waiter = queue.shift()!;
      this.queued.set(kind, queue.length);
      waiter.cleanup();
      waiter.resolve(this.grant(kind, null));
    }
  }

  private removeWaiter(kind: ResourceKind, waiter: { resolve: unknown }): void {
    const queue = this.waiters.get(kind);
    if (!queue) return;
    const index = queue.findIndex((entry) => entry === waiter);
    if (index >= 0) queue.splice(index, 1);
    this.queued.set(kind, queue.length);
  }

  diagnostics(): ResourceManagerDiagnostics {
    const active = {} as Record<ResourceKind, number>;
    const queued = {} as Record<ResourceKind, number>;
    for (const kind of KINDS) {
      active[kind] = this.active.get(kind) ?? 0;
      queued[kind] = this.queued.get(kind) ?? 0;
    }
    return {
      profile: this.limits.profile,
      limits: { ...this.limits },
      active,
      queued,
      acquired: this.acquired,
      released: this.released,
      rejected: this.rejected,
      snapshot: this.snapshot,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const [kind, queue] of this.waiters) {
      for (const waiter of queue.splice(0)) {
        waiter.cleanup();
        waiter.resolve(null);
      }
      this.queued.set(kind, 0);
    }
  }
}

function abortError(): Error {
  const error = new Error("Resource acquisition aborted");
  error.name = "AbortError";
  return error;
}
