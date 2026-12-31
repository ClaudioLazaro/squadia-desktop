#!/usr/bin/env node
/**
 * Micro-benchmark for the built-in node:sqlite adapter (WAL + synchronous=NORMAL)
 * and the durable queue adapter. Used as evidence for the SQLite adapter choice;
 * not a substitute for full Desktop workload benchmarks.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteDatabaseProvider } from "../packages/db-sqlite/src/index.ts";
import { SqliteJobQueue } from "../packages/queue/src/index.ts";

export async function runSqliteBenchmark(options = {}) {
  const rows = options.rows ?? 2000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-bench-"));
  const dbPath = path.join(dir, "bench.db");
  const provider = new SqliteDatabaseProvider(dbPath);
  try {
    provider.runSync("CREATE TABLE bench (id INTEGER PRIMARY KEY, value TEXT NOT NULL, n INTEGER NOT NULL);");
    const insertStart = performance.now();
    await provider.transaction((uow) => {
      for (let index = 0; index < rows; index += 1) uow.run("INSERT INTO bench (value, n) VALUES (?, ?)", [`v-${index}`, index]);
    });
    const insertMs = performance.now() - insertStart;
    const readStart = performance.now();
    const count = provider.querySync("SELECT COUNT(*) AS total FROM bench").rows[0].total;
    const readMs = performance.now() - readStart;

    let now = 1_000_000;
    const queue = SqliteJobQueue.fromProvider(provider, { now: () => now });
    const enqueueStart = performance.now();
    for (let index = 0; index < rows; index += 1) {
      await queue.enqueue({ queue: "bench", kind: "job", payload: { index }, now });
    }
    const enqueueMs = performance.now() - enqueueStart;
    const processStart = performance.now();
    let processed = 0;
    while (true) {
      const job = await queue.claim("bench-worker", { now, leaseMs: 60_000 });
      if (!job) break;
      await queue.complete({ jobId: job.id, workerId: "bench-worker", fencingToken: job.fencingToken, expiresAt: job.leaseExpiresAt }, { now });
      processed += 1;
    }
    const processMs = performance.now() - processStart;
    return {
      generatedAt: "2026-12-31",
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      sqlite: { journalMode: "WAL", synchronous: "NORMAL", driver: "node:sqlite" },
      rows,
      insertMs: Number(insertMs.toFixed(2)),
      insertOpsPerSecond: Math.round(rows / (insertMs / 1000)),
      count: Number(count),
      countReadMs: Number(readMs.toFixed(3)),
      queue: {
        enqueueMs: Number(enqueueMs.toFixed(2)),
        enqueueOpsPerSecond: Math.round(rows / (enqueueMs / 1000)),
        processMs: Number(processMs.toFixed(2)),
        processed,
        processedOpsPerSecond: Math.round(processed / (processMs / 1000)),
      },
    };
  } finally {
    await provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const result = await runSqliteBenchmark();
  if (jsonIndex >= 0 && args[jsonIndex + 1]) {
    const output = path.resolve(args[jsonIndex + 1]);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`Wrote ${output}`);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}
