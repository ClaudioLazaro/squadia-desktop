#!/usr/bin/env node
/**
 * CLI: migrate the SquadIA agency domain from PostgreSQL to SQLite.
 * Dry-run by default (prints counts/checksums, writes nothing). Use --apply
 * with a SQLite path to a new/empty database. Never modifies the source.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteDatabaseProvider } from "../packages/db-sqlite/src/index.ts";
import { migrateAgencyToSqlite } from "../packages/db-postgres/src/migrate-to-sqlite.ts";

function findPgEntry() {
  const candidates = [
    path.resolve("paperclip/server/node_modules/pg/lib/index.js"),
    ...fs.readdirSync("paperclip/node_modules/.pnpm").filter((name) => name.startsWith("pg@")).map((name) => path.resolve("paperclip/node_modules/.pnpm", name, "node_modules/pg/lib/index.js")),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const sqliteIndex = args.indexOf("--sqlite");
  const sqlitePath = sqliteIndex >= 0 ? args[sqliteIndex + 1] : null;
  if (apply && !sqlitePath) throw new Error("--apply requires --sqlite <path>");
  const connectionString = process.env.SQUADIA_PG_URL;
  if (!connectionString) throw new Error("Defina SQUADIA_PG_URL (não é impressa) para conectar ao PostgreSQL de origem.");
  const pgEntry = findPgEntry();
  if (!pgEntry) throw new Error("Pacote pg não encontrado em paperclip/node_modules.");
  const pgModule = await import(pathToFileURL(pgEntry).href);
  const pg = pgModule.default ?? pgModule;
  const pool = new pg.Pool({ connectionString });
  let provider = null;
  try {
    if (sqlitePath) provider = new SqliteDatabaseProvider(path.resolve(sqlitePath));
    const report = await migrateAgencyToSqlite({ pg: pool, provider, apply });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (provider) await provider.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(`[migrate-agency-pg-to-sqlite] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
