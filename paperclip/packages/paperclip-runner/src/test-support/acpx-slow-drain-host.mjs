// Synthetic provider boundary for slow stdout consumers. It emits >4 MiB of
// real-shaped tagged reasoning text, so the sidecar must pause the provider
// and drain the output queue instead of aborting at the hard output limit.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const SLOW_DRAIN_CHUNK_COUNT = 1_536;
export const SLOW_DRAIN_CHUNK_BYTES = 4_096;
export const SLOW_DRAIN_TOTAL_BYTES =
  SLOW_DRAIN_CHUNK_COUNT * SLOW_DRAIN_CHUNK_BYTES;

export class AcpxRuntimeHost {
  static async open(options) {
    const host = new AcpxRuntimeHost(options);
    await once(host.provider, "message");
    writeFileSync(
      join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT, "provider-pid"),
      String(host.provider.pid),
    );
    return host;
  }

  constructor(options) {
    this.options = options;
    this.closed = false;
    this.closeCount = 0;
    this.result = new Promise((resolve) => {
      this.settle = resolve;
    });
    this.provider = spawn(
      process.execPath,
      [
        "-e",
        `
      process.on("SIGTERM", () => process.exit(0));
      process.on("disconnect", () => process.exit(0));
      process.send("ready");
      setInterval(() => {}, 1000);
    `,
      ],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { PATH: process.env.PATH },
      },
    );
  }

  binding() {
    return {
      normalizedSessionId: this.options.normalizedSessionId,
      commandDigest: `sha256:${"a".repeat(64)}`,
      profileDigest: `sha256:${"b".repeat(64)}`,
      workspaceDigest: `sha256:${"c".repeat(64)}`,
      requestedModel: this.options.model,
      effectiveModel: this.options.model,
      permissionMode: this.options.permissionMode,
    };
  }

  identity() {
    const { commandDigest: _command, ...binding } = this.binding();
    return {
      schema: "paperclip.runner.acpx-identity.v2",
      ...binding,
      acpxRecordId: "slow-drain-record",
      backendSessionId: "slow-drain-backend",
      agentSessionId: "slow-drain-agent",
      providerLifetimeFenceCandidates: [49272, 49273, 49274],
    };
  }

  async status() {
    return {};
  }

  goalCapability() {
    return null;
  }

  steeringCapability() {
    return null;
  }

  startTurn({ requestId }) {
    const host = this;
    return {
      requestId,
      promptStarted: Promise.resolve(),
      result: this.result,
      events: (async function* () {
        try {
          for (
            let index = 0;
            index < SLOW_DRAIN_CHUNK_COUNT && !host.closed;
            index += 1
          ) {
            yield {
              type: "text_delta",
              stream: "thought",
              tag: "agent_thought_chunk",
              text: String.fromCharCode(97 + (index % 26)).repeat(
                SLOW_DRAIN_CHUNK_BYTES,
              ),
              messageId: "slow-drain-message",
            };
          }
        } finally {
          if (!host.closed) {
            host.closed = true;
            host.settle({ status: "completed", stopReason: "end_turn" });
          }
        }
      })(),
    };
  }

  async close({ reason }) {
    this.closeCount += 1;
    this.closed = true;
    const bufferedBytes = process.stdout.writableLength;
    const exited = once(this.provider, "exit");
    this.provider.kill("SIGTERM");
    const [code, signal] = await exited;
    this.settle({ status: "cancelled" });
    writeFileSync(
      join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT, "provider-cleanup.json"),
      JSON.stringify({
        reason,
        bufferedBytes,
        closeCount: this.closeCount,
        pid: this.provider.pid,
        code,
        signal,
      }),
    );
  }
}
