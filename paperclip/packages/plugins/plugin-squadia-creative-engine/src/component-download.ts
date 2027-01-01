/**
 * Resumable, integrity-checked download helper for the Component Manager.
 * Downloads go to `<dest>.part` and are renamed atomically only after size and
 * SHA-256 verification. Existing partial files are resumed with HTTP Range;
 * servers that ignore Range (200) safely restart from zero. Invalid ranges
 * (416) or mismatched hashes discard the partial file.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { CreativeError } from "./errors.js";

export interface DownloadResult {
  bytes: number;
  sha256: string;
  resumedBytes: number;
}

async function hashExisting(filePath: string, hash: ReturnType<typeof createHash>): Promise<void> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

export async function downloadResumable(
  fetchImpl: typeof fetch,
  url: URL,
  destPath: string,
  options: {
    expectedSha256: string | null;
    expectedSize?: number;
    signal?: AbortSignal;
    onProgress?: (bytesDownloaded: number) => void;
    maxBytesOverride?: number;
  },
): Promise<DownloadResult> {
  await mkdir(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  const maxBytes = options.maxBytesOverride ?? (options.expectedSize ?? 300_000_000) + 10 * 1024 * 1024;

  let existing = 0;
  try {
    const info = await stat(partPath);
    if (info.isFile()) existing = info.size;
  } catch {
    existing = 0;
  }
  if (existing > maxBytes || (options.expectedSize !== undefined && existing > options.expectedSize)) {
    await rm(partPath, { force: true }).catch(() => undefined);
    existing = 0;
  }
  if (options.expectedSize !== undefined && existing === options.expectedSize) {
    const completeHash = createHash("sha256");
    await hashExisting(partPath, completeHash);
    const completeDigest = completeHash.digest("hex");
    if (!options.expectedSha256 || completeDigest === options.expectedSha256.toLowerCase()) {
      await rename(partPath, destPath);
      return { bytes: existing, sha256: completeDigest, resumedBytes: existing };
    }
    await rm(partPath, { force: true }).catch(() => undefined);
    existing = 0;
  }

  let resumedBytes = existing;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const headers: Record<string, string> = { "user-agent": "SquadIA-Creative-Engine/0.1" };
    if (existing > 0) headers.Range = `bytes=${existing}-`;
    const response = await fetchImpl(url.toString(), { signal: options.signal, redirect: "follow", headers });
    if (response.status === 416 && existing > 0) {
      await response.body?.cancel().catch(() => undefined);
      await rm(partPath, { force: true }).catch(() => undefined);
      existing = 0;
      resumedBytes = 0;
      continue;
    }
    if (!response.ok && response.status !== 206) {
      throw new CreativeError("component_download_failed", `Download de componente falhou (HTTP ${response.status}).`, {
        url: url.toString(),
        status: response.status,
      });
    }
    let append = existing > 0 && response.status === 206;
    if (existing > 0 && response.status === 200) {
      await rm(partPath, { force: true }).catch(() => undefined);
      existing = 0;
      resumedBytes = 0;
      append = false;
    }

    const hash = createHash("sha256");
    if (append) await hashExisting(partPath, hash);
    let bytes = existing;
    const writer = createWriteStream(partPath, { flags: append ? "a" : "w" });
    const finished = new Promise<void>((resolve, reject) => {
      writer.once("finish", () => resolve());
      writer.once("error", reject);
    });
    let streamError: unknown = null;
    const body = response.body;
    try {
      if (!body) {
        const arrayBuffer = Buffer.from(await response.arrayBuffer());
        if (bytes + arrayBuffer.length > maxBytes) {
          throw new CreativeError("component_download_too_large", "Download excedeu o tamanho máximo permitido");
        }
        bytes += arrayBuffer.length;
        hash.update(arrayBuffer);
        if (!writer.write(arrayBuffer)) await new Promise<void>((resolve) => writer.once("drain", resolve));
        options.onProgress?.(bytes);
      } else {
        const nodeStream = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
        try {
          for await (const chunk of nodeStream) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.length;
            if (bytes > maxBytes) {
              nodeStream.destroy();
              throw new CreativeError("component_download_too_large", "Download excedeu o tamanho máximo permitido");
            }
            hash.update(buffer);
            if (!writer.write(buffer)) {
              await new Promise<void>((resolve) => writer.once("drain", resolve));
            }
            options.onProgress?.(bytes);
          }
        } catch (error) {
          streamError = error;
        }
      }
    } catch (error) {
      streamError = error;
    }
    writer.end();
    await finished.catch((error) => {
      if (!streamError) streamError = error;
    });
    if (streamError) {
      // Keep the partial file so a later attempt can resume with Range,
      // except for oversize/integrity errors handled before/after this point.
      if (streamError instanceof CreativeError && streamError.code === "component_download_too_large") {
        await rm(partPath, { force: true }).catch(() => undefined);
      }
      throw streamError;
    }

    const sha256 = hash.digest("hex");
    if (options.expectedSize !== undefined && bytes !== options.expectedSize) {
      await rm(partPath, { force: true }).catch(() => undefined);
      await rm(destPath, { force: true }).catch(() => undefined);
      throw new CreativeError(
        "integrity_check_failed",
        `Tamanho do download não confere: esperado ${options.expectedSize} bytes, recebido ${bytes}.`,
        { expectedSize: options.expectedSize, received: bytes },
      );
    }
    if (options.expectedSha256 && sha256 !== options.expectedSha256.toLowerCase()) {
      await rm(partPath, { force: true }).catch(() => undefined);
      await rm(destPath, { force: true }).catch(() => undefined);
      throw new CreativeError(
        "integrity_check_failed",
        "SHA-256 do componente baixado não confere com o catálogo. Download descartado.",
        { expectedSha256: options.expectedSha256, received: sha256 },
      );
    }
    await rename(partPath, destPath);
    return { bytes, sha256, resumedBytes };
  }
  throw new CreativeError("component_download_failed", "Download de componente falhou após reinício de intervalo inválido.");
}


/**
 * Builds an offline fetch implementation that serves local files for exact
 * catalog URLs (including orchestrated runtime downloads). Unmapped URLs fail
 * offline by default; pass `allowNetwork` to fall back to the provided fetch.
 */
export function createOfflineFetch(
  localFilesByUrl: Record<string, string>,
  options: { allowNetwork?: boolean; fallback?: typeof fetch } = {},
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const localPath = localFilesByUrl[url];
    if (!localPath) {
      if (options.allowNetwork) return (options.fallback ?? fetch)(input as RequestInfo, init);
      throw new CreativeError("offline_file_missing", `Nenhum arquivo offline mapeado para ${url}.`, { url });
    }
    if (init?.signal?.aborted) throw new CreativeError("component_download_failed", "Download offline cancelado.", { url });
    const info = await stat(localPath).catch(() => null);
    if (!info || !info.isFile()) {
      throw new CreativeError("offline_file_missing", `Arquivo offline não encontrado: ${localPath}`, { url, path: localPath });
    }
    const body = Readable.toWeb(createReadStream(localPath)) as ReadableStream<Uint8Array>;
    return new Response(body, {
      status: 200,
      headers: { "content-length": String(info.size), "content-type": "application/octet-stream" },
    });
  }) as typeof fetch;
}
