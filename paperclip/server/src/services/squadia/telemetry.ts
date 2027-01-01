/**
 * Process-local SquadIA telemetry backed by the shared @squadia/observability
 * primitives. No network exporters: counters, latency histograms and redacted
 * structured logs stay in-process and surface through /api/squadia/diagnostics.
 */
import { LocalTelemetry, type MetricSnapshot } from "@squadia/observability";

export const squadiaTelemetry = new LocalTelemetry({ maxSamples: 2048, maxLogs: 500 });

export interface SquadiaTelemetrySnapshot extends MetricSnapshot {
  recentLogs: ReturnType<LocalTelemetry["recentLogs"]>;
}

export function squadiaTelemetrySnapshot(): SquadiaTelemetrySnapshot {
  return {
    ...squadiaTelemetry.snapshot(),
    recentLogs: squadiaTelemetry.recentLogs(50),
  };
}
