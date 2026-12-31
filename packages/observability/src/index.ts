/**
 * Framework-free local observability primitives. No network exporters:
 * data stays in-process (or ring buffers) for diagnostics endpoints.
 */
export interface LogRecord {
  level: "debug" | "info" | "warn" | "error";
  message: string;
  timestamp: string;
  fields?: Record<string, unknown>;
}

const SECRET_KEY_RE = /(token|secret|password|authorization|cookie|api[_-]?key|master[_-]?key|private[_-]?key)/i;

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactValue(item, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SECRET_KEY_RE.test(key) ? "[redacted]" : redactValue(entry, depth + 1);
  }
  return output;
}

export interface MetricSnapshot {
  counters: Record<string, number>;
  gauges: Record<string, number>;
  histograms: Record<string, { count: number; min: number; max: number; mean: number; p50: number; p95: number; p99: number }>;
}

export class LocalTelemetry {
  #counters = new Map<string, number>();
  #gauges = new Map<string, number>();
  #samples = new Map<string, number[]>();
  #logs: LogRecord[] = [];
  #maxSamples: number;
  #maxLogs: number;

  constructor(options: { maxSamples?: number; maxLogs?: number } = {}) {
    this.#maxSamples = options.maxSamples ?? 2048;
    this.#maxLogs = options.maxLogs ?? 500;
  }

  increment(name: string, value = 1): void {
    this.#counters.set(name, (this.#counters.get(name) ?? 0) + value);
  }

  gauge(name: string, value: number): void {
    this.#gauges.set(name, value);
  }

  observe(name: string, value: number): void {
    if (!Number.isFinite(value)) return;
    const list = this.#samples.get(name) ?? [];
    list.push(value);
    if (list.length > this.#maxSamples) list.splice(0, list.length - this.#maxSamples);
    this.#samples.set(name, list);
  }

  log(level: LogRecord["level"], message: string, fields?: Record<string, unknown>): void {
    this.#logs.push({
      level,
      message: String(message).slice(0, 2000),
      timestamp: new Date().toISOString(),
      ...(fields ? { fields: redactValue(fields) as Record<string, unknown> } : {}),
    });
    if (this.#logs.length > this.#maxLogs) this.#logs.splice(0, this.#logs.length - this.#maxLogs);
  }

  async span<T>(name: string, work: () => Promise<T> | T): Promise<T> {
    const started = performance.now();
    try {
      return await work();
    } finally {
      this.observe(name, performance.now() - started);
    }
  }

  recentLogs(limit = 100): LogRecord[] {
    return this.#logs.slice(-Math.max(1, limit));
  }

  snapshot(): MetricSnapshot {
    const counters = Object.fromEntries(this.#counters);
    const gauges = Object.fromEntries(this.#gauges);
    const histograms: MetricSnapshot["histograms"] = {};
    for (const [name, raw] of this.#samples) {
      if (raw.length === 0) continue;
      const sorted = [...raw].sort((a, b) => a - b);
      const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
      const sum = sorted.reduce((acc, value) => acc + value, 0);
      histograms[name] = {
        count: sorted.length,
        min: sorted[0]!,
        max: sorted[sorted.length - 1]!,
        mean: sum / sorted.length,
        p50: pick(0.5),
        p95: pick(0.95),
        p99: pick(0.99),
      };
    }
    return { counters, gauges, histograms };
  }
}
