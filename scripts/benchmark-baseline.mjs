#!/usr/bin/env node
/**
 * Read-only baseline collector for the SquadIA Desktop architecture work.
 * It never writes to the database, never kills or restarts the app, and never
 * prints secrets. Measurements unavailable in the current environment are
 * recorded as null with an explicit note instead of being invented.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_DATA = process.env.SQUADIA_BASELINE_DATA_DIR
  ?? (process.platform === "linux"
    ? path.join(os.homedir(), ".local", "share", "com.squadia.desktop")
    : null);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 15_000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error?.message ?? null };
}

export function parseDuKiB(output) {
  const first = output.trim().split(/\s+/)[0] ?? "";
  if (!/^\d+(?:\.\d+)?$/.test(first)) return null;
  const parsed = Number(first);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed * 1024 : null;
}

export function directorySizeBytes(target) {
  if (!target || !fs.existsSync(target)) return null;
  const result = run("du", ["-sk", target]);
  if (result.status === 0) return parseDuKiB(result.stdout);
  return null;
}

export function fileSizeBytes(target) {
  try {
    return fs.statSync(target).size;
  } catch {
    return null;
  }
}

export function parseProcessSnapshot(output) {
  return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(line);
    if (!match) return [];
    const [, pid, ppid, rssKiB, cpu, command] = match;
    return [{
      pid: Number(pid),
      ppid: Number(ppid),
      rssBytes: Number(rssKiB) * 1024,
      cpuPercent: Number(cpu),
      command: command.slice(0, 240),
    }];
  });
}

export function snapshotProcesses() {
  if (process.platform === "win32") return { available: false, processes: [], note: "ps not available on Windows; use Task Manager/PowerShell." };
  const result = run("ps", ["-eo", "pid=,ppid=,rss=,pcpu=,args="]);
  const processes = result.status === 0 ? parseProcessSnapshot(result.stdout) : [];
  const matching = processes.filter((entry) =>
    /squadia-desktop|WebKitWebProcess|paperclip.*dist\/index|plugin-squadia|paperclip-runnerd|chrome-headless|postgres.*(com\.squadia\.desktop|54329)/i.test(entry.command));
  const appClosed = matching.length === 0;
  return {
    available: result.status === 0,
    appClosed,
    note: appClosed
      ? "No SquadIA/Postgres processes detected during capture (app closed)."
      : "Snapshot includes the currently open app; not an idle/resting measurement.",
    totalProcesses: processes.length,
    matchedProcessCount: matching.length,
    matchedRssBytes: matching.reduce((sum, entry) => sum + entry.rssBytes, 0),
    matchedCpuPercent: matching.reduce((sum, entry) => sum + entry.cpuPercent, 0),
    processes: matching,
  };
}

export function collectDatabaseMetrics() {
  const psql = process.env.SQUADIA_BASELINE_PSQL || "psql";
  const args = ["-h", process.env.SQUADIA_BASELINE_DB_HOST || "127.0.0.1", "-p", process.env.SQUADIA_BASELINE_DB_PORT || "54329", "-U", "paperclip", "-d", "paperclip", "-At", "-F", "\t", "-c", `
    select 'runs', count(*)::text from heartbeat_runs
    union all select 'run_events', count(*)::text from heartbeat_run_events
    union all select 'run_events_bytes', coalesce(pg_total_relation_size('heartbeat_run_events'),0)::text
    union all select 'runs_bytes', coalesce(pg_total_relation_size('heartbeat_runs'),0)::text
    union all select 'issues', count(*)::text from issues
    union all select 'run_log_bytes', coalesce(sum(log_bytes),0)::text from heartbeat_runs
  `];
  const result = run(psql, args, {
    env: { ...process.env, PGPASSWORD: process.env.SQUADIA_BASELINE_DB_PASSWORD || "paperclip" },
    timeoutMs: 10_000,
  });
  if (result.status !== 0) {
    return { available: false, note: "read-only psql query unavailable", error: result.error ? result.error : "psql_exit_nonzero" };
  }
  const values = {};
  for (const line of result.stdout.trim().split(/\r?\n/)) {
    const [key, value] = line.split("\t");
    if (key) values[key] = Number(value);
  }
  return { available: true, readOnly: true, values };
}

export function collectBaseline(options = {}) {
  const appData = options.appData ?? APP_DATA;
  const paths = {
    repoTrackedSizeNotMeasuredInScript: null,
    paperclipWorkspace: directorySizeBytes(path.join(ROOT, "paperclip")),
    paperclipNodeModules: directorySizeBytes(path.join(ROOT, "paperclip", "node_modules")),
    runtimeArchive: fileSizeBytes(path.join(ROOT, "src-tauri", "resources", "paperclip-runtime.tar.gz")),
    stagedNode: fileSizeBytes(path.join(ROOT, "src-tauri", "resources", process.platform === "win32" ? "node.exe" : "node")),
    debugAppBinary: fileSizeBytes(path.join(ROOT, "src-tauri", "target", "debug", process.platform === "win32" ? "squadia-desktop.exe" : "squadia-desktop")),
    releaseBundleDirs: ["appimage", "deb", "dmg", "msi", "nsis"].reduce((acc, dir) => {
      const size = directorySizeBytes(path.join(ROOT, "src-tauri", "target", "release", "bundle", dir));
      if (size !== null) acc[dir] = size;
      return acc;
    }, {}),
    appData: appData ? directorySizeBytes(appData) : null,
    appDataChildren: appData && fs.existsSync(appData)
      ? Object.fromEntries(fs.readdirSync(appData).map((entry) => [entry, directorySizeBytes(path.join(appData, entry))]).filter(([, size]) => size !== null))
      : {},
  };
  const dependencies = {
    serverDependencyCount: null,
    serverDevDependencyCount: null,
    pnpmStoreBytes: directorySizeBytes(path.join(ROOT, "paperclip", "node_modules", ".pnpm")),
    providerAssetsBytes: directorySizeBytes(path.join(ROOT, "paperclip", "server", "provider-assets")),
  };
  try {
    const serverPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "paperclip", "server", "package.json"), "utf8"));
    dependencies.serverDependencyCount = Object.keys(serverPkg.dependencies ?? {}).length;
    dependencies.serverDevDependencyCount = Object.keys(serverPkg.devDependencies ?? {}).length;
  } catch { /* report null */ }
  const unavailable = [];
  if (paths.runtimeArchive === null) unavailable.push("runtimeArchive (not produced on this machine yet; reference value in docs/RELEASE.md is ~574 MB)");
  unavailable.push("cold/warm startup timings (requires a controlled isolated app launch; see docs/evidence for isolated runtime measurements)");
  const appClosed = snapshotProcesses().appClosed;
  if (!appClosed) unavailable.push("idle RSS/CPU after 30s without UI (app currently open; snapshot is live)");
  unavailable.push("Windows/macOS/ARM64 installer sizes and startup (not available on this Linux x64 host)");
  unavailable.push("GPU/VRAM load, disk-full, suspend/resume stress (not executed)");
  return {
    schema: "squadia.performance-baseline.v1",
    capturedAt: new Date().toISOString(),
    host: {
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      cpuCount: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      totalMemoryBytes: os.totalmem(),
      freeMemoryBytes: os.freemem(),
      node: process.version,
    },
    paths,
    dependencies,
    processes: snapshotProcesses(),
    database: collectDatabaseMetrics(),
    unavailable,
  };
}

function parseArgs(argv) {
  let output = null;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--output") {
      output = argv[index + 1];
      index += 1;
    } else if (argv[index] === "--help") {
      console.log("Usage: node scripts/benchmark-baseline.mjs [--output <path.json>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${argv[index]}`);
    }
  }
  return { output };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const { output } = parseArgs(process.argv.slice(2));
  const baseline = collectBaseline();
  const serialized = `${JSON.stringify(baseline, null, 2)}\n`;
  if (output) {
    const target = path.resolve(process.cwd(), output);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, serialized);
    console.log(`Baseline written to ${path.relative(ROOT, target)}`);
  } else {
    process.stdout.write(serialized);
  }
}
