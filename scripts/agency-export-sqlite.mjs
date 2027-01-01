#!/usr/bin/env node
/**
 * Operational CLI for per-company agency SQLite export/import.
 * Usage:
 *   node scripts/agency-export-sqlite.mjs export --sqlite <db> --company <id> --out <json>
 *   node scripts/agency-export-sqlite.mjs import --sqlite <db> --in <json>
 * Never overwrites an existing export or a company with existing rows.
 */
import { SqliteDatabaseProvider } from "../packages/db-sqlite/src/index.ts";
import { importAgencyCompanyExport, writeAgencyCompanyExport } from "../packages/db-sqlite/src/agency-export.ts";

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) continue;
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Flag ${token} requer valor.`);
    flags[token.slice(2)] = value;
    index += 1;
  }
  return { mode, flags };
}

async function main() {
  const { mode, flags } = parseArgs(process.argv.slice(2));
  if (mode === "export") {
    if (!flags.sqlite || !flags.company || !flags.out) throw new Error("Uso: export --sqlite <db> --company <id> --out <json>");
    const provider = new SqliteDatabaseProvider(flags.sqlite);
    try {
      const written = writeAgencyCompanyExport(provider, flags.company, flags.out);
      console.log(JSON.stringify({ action: "export", path: written.path, companyId: written.export.companyId, counts: written.export.counts, checksum: written.export.checksum, bytes: written.bytes }));
    } finally {
      await provider.close();
    }
    return;
  }
  if (mode === "import") {
    if (!flags.sqlite || !flags.in) throw new Error("Uso: import --sqlite <db> --in <json>");
    const provider = new SqliteDatabaseProvider(flags.sqlite);
    try {
      const imported = await importAgencyCompanyExport(provider, flags.in);
      console.log(JSON.stringify({ action: "import", companyId: imported.companyId, checksum: imported.checksum }));
    } finally {
      await provider.close();
    }
    return;
  }
  throw new Error("Modo inválido. Use export ou import.");
}

main().catch((error) => {
  console.error(`[agency-export-sqlite] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
