import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOfflineFetch, downloadResumable } from "../src/component-download.js";

const payload = Buffer.from(Array.from({ length: 64 * 1024 }, (_, index) => index % 251));
const digest = createHash("sha256").update(payload).digest("hex");

describe("resumable component download", () => {
  let server: Server;
  let baseUrl = "";
  const seenRanges: Array<string | undefined> = [];
  let truncateNext = false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const range = req.headers.range;
      seenRanges.push(typeof range === "string" ? range : undefined);
      if (url.pathname === "/full") {
        res.setHeader("content-length", String(payload.length));
        res.end(payload);
        return;
      }
      if (url.pathname === "/truncate-once" && truncateNext) {
        truncateNext = false;
        res.writeHead(200, { "content-length": String(payload.length) });
        res.write(payload.subarray(0, 20_000));
        setTimeout(() => res.destroy(), 20);
        return;
      }
      if (url.pathname === "/range" || url.pathname === "/truncate-once") {
        const match = /^bytes=(\d+)-$/.exec(typeof range === "string" ? range : "");
        const start = match ? Number(match[1]) : 0;
        if (start >= payload.length) {
          res.statusCode = 416;
          res.end();
          return;
        }
        if (start > 0) {
          const slice = payload.subarray(start);
          res.statusCode = 206;
          res.setHeader("content-range", `bytes ${start}-${payload.length - 1}/${payload.length}`);
          res.setHeader("content-length", String(slice.length));
          res.end(slice);
        } else {
          res.setHeader("content-length", String(payload.length));
          res.end(payload);
        }
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("resumes an existing .part file with HTTP Range and verifies SHA-256", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-resume-"));
    try {
      const dest = path.join(dir, "model.bin");
      await writeFile(`${dest}.part`, payload.subarray(0, 24_000));
      seenRanges.length = 0;
      const result = await downloadResumable(fetch, new URL(`${baseUrl}/range`), dest, {
        expectedSha256: digest,
        expectedSize: payload.length,
      });
      expect(result.resumedBytes).toBe(24_000);
      expect(result.bytes).toBe(payload.length);
      expect(result.sha256).toBe(digest);
      expect(await readFile(dest)).toEqual(payload);
      expect(seenRanges[0]).toBe("bytes=24000-");
      await expect(readFile(`${dest}.part`)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("restarts from zero when the server ignores Range with 200", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-restart-"));
    try {
      const dest = path.join(dir, "full.bin");
      await writeFile(`${dest}.part`, Buffer.from("garbage partial"));
      const result = await downloadResumable(fetch, new URL(`${baseUrl}/full`), dest, {
        expectedSha256: digest,
        expectedSize: payload.length,
      });
      expect(result.resumedBytes).toBe(0);
      expect(await readFile(dest)).toEqual(payload);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a partial file after a truncated stream and completes on retry", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-truncated-"));
    try {
      const dest = path.join(dir, "video.bin");
      truncateNext = true;
      await expect(downloadResumable(fetch, new URL(`${baseUrl}/truncate-once`), dest, {
        expectedSha256: digest,
        expectedSize: payload.length,
      })).rejects.toBeTruthy();
      await expect(readFile(dest)).rejects.toThrow();
      const partSize = (await readFile(`${dest}.part`)).length;
      expect(partSize).toBeGreaterThan(0);
      const result = await downloadResumable(fetch, new URL(`${baseUrl}/truncate-once`), dest, {
        expectedSha256: digest,
        expectedSize: payload.length,
      });
      expect(result.resumedBytes).toBe(partSize);
      expect(await readFile(dest)).toEqual(payload);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("discards partial + destination files on integrity failure and handles 416 restart", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-integrity-"));
    try {
      const dest = path.join(dir, "bad.bin");
      await expect(downloadResumable(fetch, new URL(`${baseUrl}/full`), dest, {
        expectedSha256: "0".repeat(64),
        expectedSize: payload.length,
      })).rejects.toMatchObject({ code: "integrity_check_failed" });
      await expect(readFile(`${dest}.part`)).rejects.toThrow();
      await expect(readFile(dest)).rejects.toThrow();

      await writeFile(`${dest}.part`, Buffer.alloc(payload.length + 100, 1));
      const result = await downloadResumable(fetch, new URL(`${baseUrl}/range`), dest, {
        expectedSha256: digest,
      });
      expect(result.bytes).toBe(payload.length);
      expect(await readFile(dest)).toEqual(payload);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});


describe("offline fetch mapping", () => {
  it("serves local files for exact catalog URLs and fails offline for unmapped URLs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-fetch-"));
    try {
      const local = path.join(dir, "package.zip");
      await writeFile(local, payload);
      const offlineFetch = createOfflineFetch({ "https://example.invalid/package.zip": local });
      const response = await offlineFetch("https://example.invalid/package.zip");
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(payload);
      await expect(offlineFetch("https://example.invalid/other.zip")).rejects.toMatchObject({ code: "offline_file_missing" });

      const dest = path.join(dir, "downloaded.bin");
      const result = await downloadResumable(offlineFetch, new URL("https://example.invalid/package.zip"), dest, {
        expectedSha256: digest,
        expectedSize: payload.length,
      });
      expect(result.sha256).toBe(digest);
      expect(await readFile(dest)).toEqual(payload);

      const fallbackCalls: string[] = [];
      const fallback = (async (input: RequestInfo | URL) => {
        fallbackCalls.push(String(input));
        return new Response("network", { status: 200 });
      }) as typeof fetch;
      const hybrid = createOfflineFetch({}, { allowNetwork: true, fallback });
      const networkResponse = await hybrid("https://example.invalid/remote");
      expect(await networkResponse.text()).toBe("network");
      expect(fallbackCalls).toEqual(["https://example.invalid/remote"]);

      const missingLocal = createOfflineFetch({ "https://example.invalid/missing.zip": path.join(dir, "nope.zip") });
      await expect(missingLocal("https://example.invalid/missing.zip")).rejects.toMatchObject({ code: "offline_file_missing" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
