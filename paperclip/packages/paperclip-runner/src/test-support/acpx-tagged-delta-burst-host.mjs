// Synthetic provider boundary matching the real ACPX text_delta shape:
// acpx 0.22 emits agent_thought_chunk / agent_message_chunk tags on chunks.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const TAGGED_BURST_CHUNK_COUNT = 13_558;
export const TAGGED_BURST_TOTAL_CHARS = 49_251;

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
      acpxRecordId: "tagged-delta-burst-record",
      backendSessionId: "tagged-delta-burst-backend",
      agentSessionId: "tagged-delta-burst-agent",
      providerLifetimeFenceCandidates: [49262, 49263, 49264],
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
          const perChunk = Math.floor(
            TAGGED_BURST_TOTAL_CHARS / TAGGED_BURST_CHUNK_COUNT,
          );
          let remaining = TAGGED_BURST_TOTAL_CHARS;
          for (
            let index = 0;
            index < TAGGED_BURST_CHUNK_COUNT && !host.closed;
            index += 1
          ) {
            const length =
              index === TAGGED_BURST_CHUNK_COUNT - 1
                ? remaining
                : Math.max(1, perChunk);
            remaining -= length;
            yield {
              type: "text_delta",
              stream: "thought",
              tag: "agent_thought_chunk",
              text: String.fromCharCode(97 + (index % 26)).repeat(length),
              messageId: "tagged-burst-message",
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
    const exited = once(this.provider, "exit");
    this.provider.kill("SIGTERM");
    const [code, signal] = await exited;
    writeFileSync(
      join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT, "provider-cleanup.json"),
      JSON.stringify({
        reason,
        closeCount: this.closeCount,
        pid: this.provider.pid,
        code,
        signal,
      }),
    );
  }
}
