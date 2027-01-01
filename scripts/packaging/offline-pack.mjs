/**
 * Automatic offline packager for Creative Engine component plans. Downloads
 * every entry declared by the read-only offline plan, verifies size and
 * SHA-256, writes files atomically and emits an offline-package manifest that
 * maps catalog URLs to local files (usable with `offlineUrls`).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export const OFFLINE_PACKAGE_SCHEMA = "squadia.component-offline-package.v1";

function safeSegment(value) {
  const cleaned = String(value ?? "").normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return cleaned || "file";
}

function fileNameFor(entry) {
  if (entry.name) {
    const base = path.basename(entry.name.replaceAll("\\", "/"));
    return safeSegment(base);
  }
  try {
    const base = path.basename(new URL(entry.url).pathname);
    if (base && base !== "/" && base !== ".") return safeSegment(base);
  } catch {
    // fall through to hash-based name
  }
  return `${createHash("sha256").update(entry.url).digest("hex").slice(0, 16)}.bin`;
}

export function validateOfflinePlan(plan) {
  if (!plan || typeof plan !== "object" || plan.schema !== "squadia.component-offline-plan.v1" || !Array.isArray(plan.components)) {
    throw new Error("offline_plan_invalid");
  }
  for (const component of plan.components) {
    if (!component || typeof component.componentId !== "string" || !Array.isArray(component.entries)) throw new Error("offline_plan_invalid_component");
    for (const entry of component.entries) {
      if (!entry || typeof entry.url !== "string" || !/^https?:\/\//i.test(entry.url)) throw new Error("offline_plan_invalid_url");
    }
  }
  return plan;
}

async function downloadToFile(fetchImpl, url, partPath, options) {
  if (options.signal?.aborted) throw new Error("offline_pack_aborted");
  const response = await fetchImpl(url, { redirect: "follow", headers: { "user-agent": "SquadIA-Component-Offline-Pack/1" } });
  if (!response.ok) throw new Error(`offline_pack_download_failed:${response.status}:${url}`);
  fs.mkdirSync(path.dirname(partPath), { recursive: true });
  const hash = createHash("sha256");
  let bytes = 0;
  const writer = fs.createWriteStream(partPath, { flags: "w", mode: 0o600 });
  const finished = new Promise((resolve, reject) => {
    writer.once("finish", () => resolve());
    writer.once("error", reject);
  });
  let streamError = null;
  try {
    if (!response.body) {
      const buffer = Buffer.from(await response.arrayBuffer());
      bytes += buffer.length;
      if (bytes > options.maxBytes) throw new Error(`offline_pack_too_large:${url}`);
      hash.update(buffer);
      writer.write(buffer);
      options.onProgress?.({ url, bytes, totalBytes: bytes });
    } else {
      const nodeStream = Readable.fromWeb(response.body);
      try {
        for await (const chunk of nodeStream) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > options.maxBytes) {
            nodeStream.destroy();
            throw new Error(`offline_pack_too_large:${url}`);
          }
          hash.update(buffer);
          if (!writer.write(buffer)) await new Promise((resolve) => writer.once("drain", resolve));
          options.onProgress?.({ url, bytes, totalBytes: options.expectedSize ?? bytes });
        }
      } catch (error) {
        streamError = error;
      }
    }
  } catch (error) {
    streamError = error;
  }
  writer.end();
  await finished.catch((error) => { if (!streamError) streamError = error; });
  if (streamError) {
    fs.rmSync(partPath, { force: true });
    throw streamError;
  }
  return { bytes, sha256: hash.digest("hex") };
}

export async function packOfflinePlan(plan, options) {
  validateOfflinePlan(plan);
  if (!options?.outputDir) throw new Error("output_dir_required");
  const outputDir = path.resolve(options.outputDir);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytesPerFile ?? (2 * 1024 ** 3) + 10 * 1024 * 1024;
  fs.mkdirSync(outputDir, { recursive: true });
  const files = [];
  const urls = {};
  const seen = new Set();
  let totalBytes = 0;
  for (const component of plan.components) {
    const componentId = safeSegment(component.componentId);
    for (const entry of component.entries) {
      if (seen.has(entry.url)) continue;
      seen.add(entry.url);
      const relativePath = path.join("files", componentId, fileNameFor(entry));
      const destination = path.join(outputDir, relativePath);
      const partPath = `${destination}.part`;
      const downloaded = await downloadToFile(fetchImpl, entry.url, partPath, {
        signal: options.signal,
        maxBytes,
        expectedSize: entry.size ?? undefined,
        onProgress: options.onProgress,
      });
      try {
        if (entry.size !== null && entry.size !== undefined && downloaded.bytes !== entry.size) {
          throw new Error(`offline_pack_size_mismatch:${entry.url}:expected=${entry.size}:received=${downloaded.bytes}`);
        }
        if (entry.sha256 && downloaded.sha256 !== String(entry.sha256).toLowerCase()) {
          throw new Error(`offline_pack_checksum_mismatch:${entry.url}:expected=${entry.sha256}:received=${downloaded.sha256}`);
        }
        fs.renameSync(partPath, destination);
      } catch (error) {
        fs.rmSync(partPath, { force: true });
        throw error;
      }
      const record = {
        componentId: component.componentId,
        url: entry.url,
        name: entry.name ?? null,
        path: relativePath.split(path.sep).join("/"),
        sha256: downloaded.sha256,
        bytes: downloaded.bytes,
      };
      files.push(record);
      urls[entry.url] = record.path;
      totalBytes += downloaded.bytes;
    }
  }
  const manifest = {
    schema: OFFLINE_PACKAGE_SCHEMA,
    platform: plan.platform ?? null,
    generatedAt: new Date().toISOString(),
    files,
    urls,
    totalBytes,
  };
  const manifestPath = path.join(outputDir, "offline-package.json");
  const tempManifest = `${manifestPath}.tmp-${process.pid}`;
  fs.writeFileSync(tempManifest, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tempManifest, manifestPath);
  return { manifestPath, manifest, files, totalBytes };
}
