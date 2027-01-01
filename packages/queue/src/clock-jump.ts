/**
 * Detects wall-clock jumps relative to a monotonic clock, such as laptop
 * suspend/resume or clock adjustments. Workers use this on heartbeat ticks to
 * report suspension and renew/validate leases promptly instead of trusting
 * elapsed wall time.
 */
export interface SuspendDetectorOptions {
  thresholdMs?: number;
  wallNow?: () => number;
  monoNow?: () => number;
}

export interface ClockJumpResult {
  suspended: boolean;
  jumpMs: number;
  wallDeltaMs: number;
  monoDeltaMs: number;
}

export class SuspendDetector {
  #thresholdMs: number;
  #wallNow: () => number;
  #monoNow: () => number;
  #lastWall: number;
  #lastMono: number;

  constructor(options: SuspendDetectorOptions = {}) {
    this.#thresholdMs = Math.max(1, options.thresholdMs ?? 5_000);
    this.#wallNow = options.wallNow ?? (() => Date.now());
    this.#monoNow = options.monoNow ?? (() => performance.now());
    this.#lastWall = this.#wallNow();
    this.#lastMono = this.#monoNow();
  }

  check(): ClockJumpResult {
    const wall = this.#wallNow();
    const mono = this.#monoNow();
    const wallDeltaMs = wall - this.#lastWall;
    const monoDeltaMs = mono - this.#lastMono;
    this.#lastWall = wall;
    this.#lastMono = mono;
    const jumpMs = Math.max(0, wallDeltaMs - monoDeltaMs);
    return { suspended: jumpMs >= this.#thresholdMs, jumpMs, wallDeltaMs, monoDeltaMs };
  }

  reset(): void {
    this.#lastWall = this.#wallNow();
    this.#lastMono = this.#monoNow();
  }
}
