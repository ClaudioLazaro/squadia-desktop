/**
 * Read-only storage accounting for managed Creative Engine components. Used by
 * the studio API/UI to show local disk usage without exposing absolute paths.
 */
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

export interface ComponentStorageUsage {
  totalBytes: number;
  components: Array<{ componentId: string; bytes: number }>;
}

async function measureDirectory(dir: string, depth = 0): Promise<number> {
  if (depth > 10) return 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let bytes = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      bytes += (await lstat(full).catch(() => null))?.size ?? 0;
    } else if (entry.isDirectory()) {
      bytes += await measureDirectory(full, depth + 1);
    } else if (entry.isFile()) {
      bytes += (await lstat(full).catch(() => null))?.size ?? 0;
    }
  }
  return bytes;
}

export async function measureComponentsStorage(componentsRoot: string): Promise<ComponentStorageUsage> {
  const entries = await readdir(componentsRoot, { withFileTypes: true }).catch(() => []);
  const components: Array<{ componentId: string; bytes: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ".staging") continue;
    const bytes = await measureDirectory(path.join(componentsRoot, entry.name));
    if (bytes > 0) components.push({ componentId: entry.name, bytes });
  }
  components.sort((left, right) => right.bytes - left.bytes || left.componentId.localeCompare(right.componentId));
  return { totalBytes: components.reduce((sum, entry) => sum + entry.bytes, 0), components };
}
