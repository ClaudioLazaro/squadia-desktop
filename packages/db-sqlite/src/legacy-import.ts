/**
 * Safe, idempotent importer for legacy SquadIA JSON collections.
 * Rules: original files are never deleted or modified; invalid JSON or shapes
 * are quarantined with a diagnostic copy; imports are checksummed so a source
 * change re-imports and an unchanged source is skipped; a failed import rolls
 * back completely.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabaseProvider } from "./index.ts";
import { SqliteRecordRepository } from "./index.ts";

export interface LegacyImportResult {
  status: "imported" | "skipped" | "quarantined";
  sourcePath: string;
  checksum: string | null;
  imported: number;
  skippedExisting: number;
  quarantinePath?: string;
  error?: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
  return sorted;
}

export function extractLegacyRecords(parsed: unknown): Array<{ id: string; data: unknown }> {
  if (Array.isArray(parsed)) {
    return parsed.map((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`legacy_record_not_object:${index}`);
      const id = (entry as Record<string, unknown>).id;
      if (typeof id !== "string" || !id.trim()) throw new Error(`legacy_record_missing_id:${index}`);
      return { id, data: entry };
    });
  }
  if (parsed && typeof parsed === "object") {
    const object = parsed as Record<string, unknown>;
    if (Array.isArray(object.records)) return extractLegacyRecords(object.records);
    const entries: Array<{ id: string; data: unknown }> = [];
    for (const [id, data] of Object.entries(object)) {
      if (!id.trim()) throw new Error("legacy_record_empty_id");
      entries.push({ id, data });
    }
    return entries;
  }
  throw new Error("legacy_file_root_must_be_array_or_object");
}

export function importLegacyJsonFile(options: {
  provider: SqliteDatabaseProvider;
  collection: string;
  companyId: string;
  filePath: string;
  quarantineDir: string;
  now?: number;
}): LegacyImportResult {
  const { provider, collection, companyId, filePath, quarantineDir } = options;
  const now = options.now ?? Date.now();
  provider.runSync(`CREATE TABLE IF NOT EXISTS squadia_legacy_imports (
    source_path TEXT NOT NULL,
    collection TEXT NOT NULL,
    company_id TEXT NOT NULL,
    checksum TEXT NOT NULL,
    record_count INTEGER NOT NULL,
    imported_at INTEGER NOT NULL,
    PRIMARY KEY (source_path, collection, company_id)
  );`);
  const repo = new SqliteRecordRepository(provider);
  const quarantine = (reason: string, checksum: string | null): LegacyImportResult => {
    fs.mkdirSync(quarantineDir, { recursive: true });
    const target = path.join(quarantineDir, `${path.basename(filePath)}.${checksum?.slice(0, 12) ?? "unreadable"}.${now}.quarantine`);
    try {
      fs.copyFileSync(filePath, target);
    } catch {
      // Original remains untouched even if quarantine copy fails.
    }
    return { status: "quarantined", sourcePath: filePath, checksum, imported: 0, skippedExisting: 0, quarantinePath: target, error: reason };
  };

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    return quarantine(`unreadable_source:${(error as Error).message}`, null);
  }
  const checksum = sha256(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return quarantine(`invalid_json:${(error as Error).message}`, checksum);
  }
  let records: Array<{ id: string; data: unknown }>;
  try {
    records = extractLegacyRecords(parsed);
  } catch (error) {
    return quarantine(`invalid_shape:${(error as Error).message}`, checksum);
  }
  for (const record of records) {
    if (!record.id || record.id.includes("/") || record.id.includes("\\") || record.id === "." || record.id === "..") {
      return quarantine(`unsafe_record_id:${record.id}`, checksum);
    }
  }
  const previous = provider.querySync<Record<string, any>>(
    "SELECT checksum FROM squadia_legacy_imports WHERE source_path = ? AND collection = ? AND company_id = ?",
    [filePath, collection, companyId],
  ).rows[0];
  if (previous && String(previous.checksum) === checksum) {
    return { status: "skipped", sourcePath: filePath, checksum, imported: 0, skippedExisting: 0 };
  }
  let imported = 0;
  let skippedExisting = 0;
  try {
    provider.runSync("BEGIN IMMEDIATE;");
    for (const record of records) {
      const existing = repo.get(collection, companyId, record.id);
      if (existing !== null && sha256(JSON.stringify(canonicalize(existing))) === sha256(JSON.stringify(canonicalize(record.data)))) {
        skippedExisting += 1;
        continue;
      }
      repo.upsert(collection, companyId, record.id, record.data, now);
      imported += 1;
    }
    provider.runSync(
      `INSERT INTO squadia_legacy_imports (source_path, collection, company_id, checksum, record_count, imported_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_path, collection, company_id) DO UPDATE SET checksum = excluded.checksum, record_count = excluded.record_count, imported_at = excluded.imported_at`,
      [filePath, collection, companyId, checksum, records.length, now],
    );
    provider.runSync("COMMIT;");
  } catch (error) {
    try {
      provider.runSync("ROLLBACK;");
    } catch {
      // ignore rollback failure
    }
    return quarantine(`import_failed:${(error as Error).message}`, checksum);
  }
  return { status: "imported", sourcePath: filePath, checksum, imported, skippedExisting };
}
