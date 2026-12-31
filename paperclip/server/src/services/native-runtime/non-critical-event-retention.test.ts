import { describe, expect, it, vi } from "vitest";
import {
  NON_CRITICAL_RETENTION_EVENT_TYPES,
  isNonCriticalRetentionEventType,
  pruneNonCriticalRunEvents,
  resolveEventRetentionPolicy,
  retentionCutoff,
} from "./non-critical-event-retention.js";

describe("non-critical event retention", () => {
  it("is disabled by default and dry-run unless explicitly configured", () => {
    expect(resolveEventRetentionPolicy({})).toMatchObject({ enabled: false, retentionDays: 0, dryRun: true });
    expect(resolveEventRetentionPolicy({ SQUADIA_RUN_EVENT_RETENTION_DAYS: "30" })).toMatchObject({
      enabled: true, retentionDays: 30, dryRun: true,
    });
    expect(resolveEventRetentionPolicy({ SQUADIA_RUN_EVENT_RETENTION_DAYS: "30", SQUADIA_RUN_EVENT_RETENTION_DRY_RUN: "0" })).toMatchObject({
      enabled: true, dryRun: false,
    });
    expect(resolveEventRetentionPolicy({ SQUADIA_RUN_EVENT_RETENTION_DAYS: "-5" }).enabled).toBe(false);
  });

  it("selects only streaming progress event types", () => {
    for (const type of NON_CRITICAL_RETENTION_EVENT_TYPES) expect(isNonCriticalRetentionEventType(type)).toBe(true);
    for (const type of ["turn.completed", "run.terminal", "semantic_tool.input", "usage.reported", "approval.requested", "item.completed"]) {
      expect(isNonCriticalRetentionEventType(type)).toBe(false);
    }
  });

  it("does no database work while disabled or in dry-run, and computes the cutoff", async () => {
    const execute = vi.fn();
    const disabled = await pruneNonCriticalRunEvents({ execute } as never, { env: {} });
    expect(disabled.enabled).toBe(false);
    expect(execute).not.toHaveBeenCalled();

    const now = new Date("2026-12-31T12:00:00.000Z");
    expect(retentionCutoff(now, 10)?.toISOString()).toBe("2026-12-21T12:00:00.000Z");
    expect(retentionCutoff(now, 0)).toBeNull();
  });

  it("counts eligible rows in dry-run and deletes only when dry-run is explicitly disabled", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);
    const result = await pruneNonCriticalRunEvents({ execute } as never, {
      now: new Date("2026-12-31T12:00:00.000Z"),
      env: { SQUADIA_RUN_EVENT_RETENTION_DAYS: "7", SQUADIA_RUN_EVENT_RETENTION_DRY_RUN: "0" },
    });
    expect(result).toMatchObject({ enabled: true, dryRun: false, eligibleRows: 2, deletedRows: 2, batches: 1 });
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
