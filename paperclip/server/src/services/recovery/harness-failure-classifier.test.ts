import { describe, expect, it } from "vitest";
import {
  classifyHarnessFailure,
  HARNESS_CIRCUIT_BREAKER_THRESHOLD,
  HARNESS_CIRCUIT_BREAKER_WINDOW_MS,
} from "./harness-failure-classifier.js";

describe("harness failure classifier", () => {
  it("classifies deterministic ACPX output overflow and session incompatibility", () => {
    const overflow = classifyHarnessFailure({
      errorCode: "native_provider_terminal_failed",
      error: "ACPX sidecar exited at event.poll: exitCode=Some(1) signal=None stderrCategories=sidecar_output_buffer_limit_exceeded,sidecar_shutdown_requested",
    });
    expect(overflow).toMatchObject({
      category: "harness_output_overflow",
      deterministic: true,
      retryable: false,
    });
    const incompatible = classifyHarnessFailure({
      errorCode: "native_session_recovery_failed",
      error: "native_session_recovery_failed: provider resumed with a different tagged session identity",
    });
    expect(incompatible).toMatchObject({
      category: "provider_session_incompatible",
      deterministic: true,
      retryable: false,
    });
  });

  it("keeps transient transport and generic terminal failures retryable", () => {
    expect(classifyHarnessFailure({
      errorCode: "provider_transport_failed",
      error: "transport_timeout while polling runner",
    })).toMatchObject({
      category: "provider_transport_transient",
      deterministic: false,
      retryable: true,
    });
    expect(classifyHarnessFailure({
      errorCode: "native_provider_terminal_failed",
      error: "provider ended the turn unexpectedly",
    })).toMatchObject({
      category: "provider_terminal_failed",
      deterministic: false,
      retryable: true,
    });
  });

  it("ignores failures that are not provider/harness terminal failures", () => {
    expect(classifyHarnessFailure({
      errorCode: "workspace_storage_pending",
      error: "workspace storage is pending",
    })).toBeNull();
    expect(classifyHarnessFailure({ errorCode: null, error: null })).toBeNull();
    expect(HARNESS_CIRCUIT_BREAKER_THRESHOLD).toBeGreaterThan(1);
    expect(HARNESS_CIRCUIT_BREAKER_WINDOW_MS).toBeGreaterThan(0);
  });
});
