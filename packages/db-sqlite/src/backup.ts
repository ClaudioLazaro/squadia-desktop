/**
 * Safe SQLite backup/verify/restore helpers. Backups use VACUUM INTO for a
 * consistent snapshot; restores never overwrite an existing destination and
 * validate SQLite integrity before and after copying.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqliteDatabaseProvider } from "./index.ts";

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let read: number;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function quoteSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function inspectSqliteFile(filePath: string): { ok: boolean; integrity: string; bytes: number; sha256: string | null; tables: string[] } {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return { ok: false, integrity: "missing", bytes: 0, sha256: null, tables: [] };
  }
  let integrity = "unknown";
  let tables: string[] = [];
  try {
    const database = new DatabaseSync(filePath, { readOnly: true });
    try {
      const check = database.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
      integrity = String(Object.values(check[0] ?? {})[0] ?? "unknown");
      tables = (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name?: string }>)
        .map((row) => String(row.name ?? ""))
        .filter(Boolean);
    } finally {
      database.close();
    }
    const bytes = fs.statSync(filePath).size;
    return { ok: integrity === "ok", integrity, bytes, sha256: sha256File(filePath), tables };
  } catch (error) {
    return { ok: false, integrity: `error:${(error as Error).message}`, bytes: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0, sha256: null, tables: [] };
  }
}

export function createSqliteBackup(provider: SqliteDatabaseProvider, destinationPath: string): { path: string; bytes: number; sha256: string; integrity: string } {
  const destination = path.resolve(destinationPath);
  if (fs.existsSync(destination)) throw new Error("backup_destination_exists");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  // VACUUM INTO refuses to overwrite; destination existence was checked above.
  provider.execSync(`VACUUM INTO ${quoteSqlString(destination)}`);
  const inspection = inspectSqliteFile(destination);
  if (!inspection.ok) {
    throw new Error(`backup_integrity_failed:${inspection.integrity}`);
  }
  return { path: destination, bytes: inspection.bytes, sha256: inspection.sha256!, integrity: inspection.integrity };
}

export function restoreSqliteBackup(backupPath: string, destinationPath: string, options: { expectedSha256?: string } = {}): { path: string; bytes: number; sha256: string; tables: string[] } {
  const source = path.resolve(backupPath);
  const destination = path.resolve(destinationPath);
  if (fs.existsSync(destination)) throw new Error("restore_destination_exists");
  const inspection = inspectSqliteFile(source);
  if (!inspection.ok || !inspection.sha256) throw new Error(`backup_invalid:${inspection.integrity}`);
  if (options.expectedSha256 && inspection.sha256 !== options.expectedSha256.toLowerCase()) throw new Error("backup_checksum_mismatch");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  const restored = inspectSqliteFile(destination);
  if (!restored.ok) {
    fs.rmSync(destination, { force: true });
    throw new Error(`restore_integrity_failed:${restored.integrity}`);
  }
  return { path: destination, bytes: restored.bytes, sha256: restored.sha256!, tables: restored.tables };
}
