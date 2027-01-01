import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { validateTenantCompanyId } from "@squadia/core";
import {
  currentSquadiaCompanyId,
  resolveSquadiaDataDir,
  writeFileAtomic,
} from "./storage.js";
import {
  assertLegacyAgencyJsonReadable,
  AgencyStorageCorruptionError,
  isMirroredAgencyFile,
  markAgencyJsonExport,
  mirrorAgencyCollection,
  mutateCanonicalAgencyCollection,
  readCanonicalAgencyCollection,
  resolveAgencyRepositoryMode,
  writeAgencyJsonSnapshot,
} from "./agency-repository-bridge.js";
import { squadiaTelemetry } from "../../services/squadia/telemetry.js";

/**
 * Company-scoped agency collections. In the default/`sqlite` modes SQLite is
 * the single canonical, transactional source of truth (AgencyRepository +
 * generic record repository) and JSON files are verified export snapshots.
 * Legacy JSON is imported once per checksum; corrupted JSON is never treated as
 * an empty collection and is never overwritten. `SQUADIA_AGENCY_REPOSITORY=off`
 * keeps the explicit legacy JSON-only interoperability mode.
 */
export function agencyFilePath(filename: string): string {
  if (!/^[a-z0-9._-]+$/i.test(filename)) throw new Error("Invalid agency store filename");
  return path.join(resolveSquadiaDataDir(), filename);
}

function legacyRead<T>(filename: string): T[] {
  const file = agencyFilePath(filename);
  const inspected = assertLegacyAgencyJsonReadable(file, filename);
  return inspected.rows as T[];
}

function writeLegacyVerified<T>(filename: string, rows: T[]): void {
  const file = agencyFilePath(filename);
  // Fail closed instead of overwriting corrupted data.
  assertLegacyAgencyJsonReadable(file, filename);
  const serialized = JSON.stringify(rows, null, 2);
  const checksum = createHash("sha256").update(serialized).digest("hex");
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(temp, serialized, { mode: 0o600 });
    const readBack = fs.readFileSync(temp, "utf8");
    if (readBack !== serialized || createHash("sha256").update(readBack).digest("hex") !== checksum) {
      throw new Error("agency_json_checksum_mismatch");
    }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function canonicalModeFor(filename: string, companyId: string | null): companyId is string {
  return Boolean(companyId) && isMirroredAgencyFile(filename) && resolveAgencyRepositoryMode() !== "off";
}

export function readAgencyCollection<T>(filename: string): T[] {
  const companyId = currentSquadiaCompanyId();
  if (!canonicalModeFor(filename, companyId)) {
    return legacyRead<T>(filename);
  }
  // Explicit corruption check first: never silently expose an empty collection
  // or overwrite a corrupted file; SQLite remains intact for explicit repair.
  assertLegacyAgencyJsonReadable(agencyFilePath(filename), filename);
  try {
    return readCanonicalAgencyCollection<T>(filename, companyId, resolveSquadiaDataDir());
  } catch (error) {
    squadiaTelemetry.increment("squadia.repository.read_failed");
    squadiaTelemetry.log("error", "squadia.repository.read_failed", {
      companyId,
      fileName: filename,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export function writeAgencyCollection<T>(filename: string, rows: T[]): void {
  const companyId = currentSquadiaCompanyId();
  if (!canonicalModeFor(filename, companyId)) {
    writeLegacyVerified(filename, rows);
    return;
  }
  mutateAgencyCollection<T, void>(filename, () => ({ rows, result: undefined }));
}

export interface AgencyMutation<T, R = T> {
  rows: T[];
  result: R;
}

export function mutateAgencyCollection<T, R = T>(
  filename: string,
  mutate: (rows: T[]) => AgencyMutation<T, R>,
): R {
  const companyId = currentSquadiaCompanyId();
  if (!canonicalModeFor(filename, companyId)) {
    const outcome = mutate(legacyRead<T>(filename));
    writeLegacyVerified(filename, outcome.rows);
    if (companyId) mirrorAgencyCollection(filename, companyId, resolveSquadiaDataDir(), outcome.rows);
    return outcome.result;
  }
  const dataDir = resolveSquadiaDataDir();
  // Fail before the canonical transaction when the export file is corrupted.
  assertLegacyAgencyJsonReadable(agencyFilePath(filename), filename);
  const outcome = mutateCanonicalAgencyCollection<T, R>(filename, companyId, dataDir, mutate);
  try {
    writeAgencyJsonSnapshot(companyId, dataDir, filename, outcome.rows);
  } catch (error) {
    // Canonical commit already succeeded; the export failure is persisted in
    // squadia_agency_json_exports and surfaced via telemetry/diagnostics.
    squadiaTelemetry.increment("squadia.repository.export_failed");
    squadiaTelemetry.log("error", "squadia.repository.export_failed", {
      companyId,
      fileName: filename,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return outcome.result;
}

/**
 * Explicit operator recovery: preserves a corrupted legacy/export file as
 * `<name>.corrupt-<timestamp>` and regenerates it from canonical SQLite.
 */
export function repairAgencyJsonExport(filename: string): {
  repaired: boolean;
  backupPath: string | null;
  checksum: string;
} {
  const companyId = currentSquadiaCompanyId();
  if (!canonicalModeFor(filename, companyId)) {
    throw new Error("agency_repository_mode_off_or_unscoped");
  }
  const dataDir = resolveSquadiaDataDir();
  const file = agencyFilePath(filename);
  let backupPath: string | null = null;
  if (fs.existsSync(file)) {
    try {
      assertLegacyAgencyJsonReadable(file, filename);
    } catch (error) {
      if (!(error instanceof AgencyStorageCorruptionError)) throw error;
      backupPath = `${file}.corrupt-${Date.now()}`;
      fs.renameSync(file, backupPath);
      squadiaTelemetry.increment("squadia.repository.corrupt_file_quarantined");
      squadiaTelemetry.log("warn", "squadia.repository.corrupt_file_quarantined", {
        fileName: filename,
        backupPath,
      });
    }
  }
  const rows = readCanonicalAgencyCollection<unknown>(filename, companyId, dataDir);
  const written = writeAgencyJsonSnapshot(companyId, dataDir, filename, rows);
  return { repaired: true, backupPath, checksum: written.checksum };
}

export function agencyHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function currentAgencyCompanyId(): string | null {
  const companyId = currentSquadiaCompanyId();
  return companyId ? validateTenantCompanyId(companyId) : null;
}

export function agencyNow(): string {
  return new Date().toISOString();
}

export function agencyId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

export function normalizeTag(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim().slice(0, 120) || fallback : fallback;
}

export function paginate<T>(rows: T[], limit: number | undefined, max = 500): T[] {
  const safe = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit!), max)) : max;
  return rows.slice(0, safe);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
  return `{${entries.join(",")}}`;
}

export { writeFileAtomic };
export { markAgencyJsonExport };
