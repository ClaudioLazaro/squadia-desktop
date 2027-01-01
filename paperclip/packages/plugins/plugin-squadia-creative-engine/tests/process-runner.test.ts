import { describe, expect, it } from "vitest";
import { activeProcessCount, reapActiveProcesses, spawnProcess } from "../src/process-runner.js";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !isAlive(pid);
}

describe("process runner tree cleanup", () => {
  it("kills child and descendant processes on abort (no orphan)", async () => {
    if (process.platform === "win32") return;
    const controller = new AbortController();
    let childPid = 0;
    let resolvePid!: () => void;
    const pidReady = new Promise<void>((resolve) => { resolvePid = resolve; });
    const handle = spawnProcess("sh", ["-c", "sleep 30 & echo $!; wait"], {
      signal: controller.signal,
      timeoutMs: 5000,
      onStdout: (chunk) => {
        const match = /(\d+)/.exec(chunk);
        if (match && !childPid) {
          childPid = Number(match[1]);
          resolvePid();
        }
      },
    });
    await pidReady;
    expect(childPid).toBeGreaterThan(0);
    expect(isAlive(childPid)).toBe(true);
    controller.abort();
    const result = await handle.result;
    expect(result.aborted).toBe(true);
    expect(await waitDead(childPid)).toBe(true);
  });

  it("enforces timeout by killing the process tree", async () => {
    const handle = spawnProcess("sh", ["-c", "sleep 30"], { timeoutMs: 80 });
    const result = await handle.result;
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(5000);
  });

  it("tracks active processes and reaps them on demand", async () => {
    const handle = spawnProcess("sh", ["-c", "sleep 30"], { timeoutMs: 5000 });
    expect(activeProcessCount()).toBeGreaterThanOrEqual(1);
    const reaped = reapActiveProcesses();
    expect(reaped).toBeGreaterThanOrEqual(1);
    const result = await handle.result;
    expect(result.exitCode !== 0 || result.signal !== null).toBe(true);
    expect(activeProcessCount()).toBe(0);
  });
});
