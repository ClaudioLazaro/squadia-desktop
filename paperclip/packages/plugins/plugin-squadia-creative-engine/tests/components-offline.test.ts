import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { ComponentManager, resolvePlatformKey, type ComponentCatalogEntry } from "../src/components.js";
import { layoutFor } from "../src/paths.js";
import { MemoryCreativeDb } from "./helpers.js";

const platform = resolvePlatformKey();
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const binaryName = process.platform === "win32" ? "tool.exe" : "tool";

const archiveBytes = Buffer.from(zipSync({
  [`pkg-1.0/bin/${binaryName}`]: strToU8("#!/bin/sh\necho offline-ok\n"),
  "pkg-1.0/README.txt": strToU8("offline fixture"),
}));
const modelBytes = Buffer.from("offline-model-bytes");
const configBytes = Buffer.from("{\"sample_rate\":22050}");

function catalog(): ComponentCatalogEntry[] {
  if (!platform) return [];
  return [
    {
      id: "offline-tool",
      title: "Ferramenta offline",
      description: "fixture offline",
      kind: "tool",
      license: "MIT",
      autoInstall: false,
      requiresAuthorization: true,
      heavy: true,
      approxBytes: archiveBytes.length,
      provides: ["tool"],
      platforms: {
        [platform]: {
          url: "https://example.invalid/offline-tool.zip",
          sha256: sha(archiveBytes),
          size: archiveBytes.length,
          archive: "zip",
          binaries: ["tool"],
        },
      },
    },
    {
      id: "offline-model",
      title: "Modelo offline",
      description: "fixture de arquivos offline",
      kind: "voice",
      license: "MIT",
      autoInstall: false,
      requiresAuthorization: false,
      heavy: false,
      approxBytes: modelBytes.length + configBytes.length,
      provides: ["model"],
      platforms: {
        [platform]: {
          url: "https://example.invalid/model",
          sha256: null,
          archive: "files",
          files: [
            { name: "model.bin", url: "https://example.invalid/model.bin", sha256: sha(modelBytes), size: modelBytes.length },
            { name: "config.json", url: "https://example.invalid/config.json", sha256: sha(configBytes), size: configBytes.length },
          ],
        },
      },
    },
    {
      id: "offline-runtime",
      title: "Runtime orquestrado",
      description: "fixture runtime",
      kind: "runtime",
      license: "MIT",
      autoInstall: false,
      requiresAuthorization: false,
      heavy: true,
      approxBytes: archiveBytes.length,
      provides: ["runtime"],
      platforms: {
        [platform]: {
          url: "https://example.invalid/runtime.zip",
          sha256: sha(archiveBytes),
          size: archiveBytes.length,
          archive: "zip",
          runtime: { kind: "comfyui" } as never,
        },
      },
    },
  ];
}

const noNetwork: typeof fetch = (async () => {
  throw new Error("offline install must not touch the network");
}) as unknown as typeof fetch;

describe("offline component packages", () => {
  it("installs an archive matching catalog SHA-256 without network access", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false, fetchImpl: noNetwork });
    try {
      const archivePath = path.join(dir, "offline-tool.zip");
      await writeFile(archivePath, archiveBytes);
      await expect(manager.installComponentFromOfflinePackage("offline-tool", { archivePath })).rejects.toMatchObject({ code: "authorization_required" });
      const result = await manager.installComponentFromOfflinePackage("offline-tool", { archivePath }, { authorize: true });
      expect(result.installed).toBe(true);
      expect(result.status.installSource).toBe("offline:offline-tool.zip");
      expect(result.status.metadata.offlinePackage).toBe(true);
      const binaries = result.status.metadata.binaries as Record<string, string>;
      expect(await readFile(binaries.tool!, "utf8")).toContain("offline-ok");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects tampered offline archives and leaves no installed state", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-bad-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false, fetchImpl: noNetwork });
    try {
      const archivePath = path.join(dir, "tampered.zip");
      await writeFile(archivePath, Buffer.from("tampered"));
      await expect(manager.installComponentFromOfflinePackage("offline-tool", { archivePath }, { authorize: true })).rejects.toMatchObject({ code: "integrity_check_failed" });
      expect(await db.getComponent("offline-tool")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("installs multi-file components from an explicit offline file map", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-files-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false, fetchImpl: noNetwork });
    try {
      const modelPath = path.join(dir, "model.bin");
      const configPath = path.join(dir, "config.json");
      await writeFile(modelPath, modelBytes);
      await writeFile(configPath, configBytes);
      await expect(manager.installComponentFromOfflinePackage("offline-model", { files: { "model.bin": modelPath } })).rejects.toMatchObject({ code: "offline_file_missing" });
      const result = await manager.installComponentFromOfflinePackage("offline-model", { files: { "model.bin": modelPath, "config.json": configPath } });
      expect(result.installed).toBe(true);
      expect(result.status.installSource).toBe("offline:files");
      const files = result.status.metadata.files as Record<string, string>;
      expect(await readFile(files["model.bin"]!, "utf8")).toBe("offline-model-bytes");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("installs components from catalog URL→local file mapping without network", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-urls-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false, fetchImpl: noNetwork });
    try {
      const archivePath = path.join(dir, "offline-tool.zip");
      await writeFile(archivePath, archiveBytes);
      const result = await manager.installComponentFromOfflinePackage("offline-tool", {
        urls: { "https://example.invalid/offline-tool.zip": archivePath },
      }, { authorize: true });
      expect(result.installed).toBe(true);
      expect(result.status.installSource).toBe("offline:urls");
      expect(result.status.metadata.offlinePackage).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("validates offline source shape and rejects unsupported runtime packages", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-shape-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false, fetchImpl: noNetwork });
    try {
      const archivePath = path.join(dir, "tool.zip");
      await writeFile(archivePath, archiveBytes);
      await expect(manager.installComponentFromOfflinePackage("offline-tool", {})).rejects.toMatchObject({ code: "offline_source_missing" });
      await expect(manager.installComponent("offline-tool", { authorize: true, offlineFiles: { tool: archivePath } })).rejects.toMatchObject({ code: "offline_source_mismatch" });
      await expect(manager.installComponent("offline-model", { offlineArchivePath: archivePath })).rejects.toMatchObject({ code: "offline_source_mismatch" });
      await expect(manager.installComponent("offline-tool", { authorize: true, offlineArchivePath: archivePath, offlineFiles: { x: archivePath } })).rejects.toMatchObject({ code: "offline_source_ambiguous" });

      const runtimePath = path.join(dir, "runtime.zip");
      await writeFile(runtimePath, archiveBytes);
      await expect(manager.installComponentFromOfflinePackage("offline-runtime", { archivePath: runtimePath })).rejects.toMatchObject({ code: "offline_unsupported" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("component offline plan", () => {
  it("lists every required URL/sha/size for archive, files and runtime components", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-offline-plan-"));
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalog(), platform, autoInstallEssential: false });
    try {
      const archivePlan = manager.offlinePlan("offline-tool");
      expect(archivePlan.entries).toEqual([{
        url: "https://example.invalid/offline-tool.zip",
        sha256: sha(archiveBytes),
        size: archiveBytes.length,
        name: null,
      }]);
      const filesPlan = manager.offlinePlan("offline-model");
      expect(filesPlan.entries.map((entry) => entry.name)).toEqual(["model.bin", "config.json"]);
      expect(filesPlan.entries.every((entry) => entry.sha256 && entry.size)).toBe(true);
      expect(manager.offlinePlan("offline-runtime").entries.map((entry) => entry.url)).toEqual(["https://example.invalid/runtime.zip"]);
      expect(() => manager.offlinePlan("does-not-exist")).toThrow(/Componente desconhecido/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
