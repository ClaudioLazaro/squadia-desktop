import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

function makeArchive(marker: string): Buffer {
  return Buffer.from(zipSync({
    [`pkg/bin/${binaryName}`]: strToU8(`#!/bin/sh\necho ${marker}\n`),
  }));
}

function catalogFor(archive: Buffer): ComponentCatalogEntry[] {
  if (!platform) return [];
  return [{
    id: "lifecycle-tool",
    title: "Ferramenta lifecycle",
    description: "fixture",
    kind: "tool",
    license: "MIT",
    autoInstall: false,
    requiresAuthorization: false,
    heavy: false,
    approxBytes: archive.length,
    provides: ["tool"],
    platforms: {
      [platform]: {
        url: "https://example.invalid/lifecycle.zip",
        sha256: sha(archive),
        size: archive.length,
        archive: "zip",
        binaries: ["tool"],
      },
    },
  }];
}

describe("component lifecycle atomicity", () => {
  it("upgrades to a new version and removes the previous install directory", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-lifecycle-upgrade-"));
    const db = new MemoryCreativeDb();
    const archiveA = makeArchive("v1");
    const archiveB = makeArchive("v2");
    const pathA = path.join(dir, "a.zip");
    const pathB = path.join(dir, "b.zip");
    await writeFile(pathA, archiveA);
    await writeFile(pathB, archiveB);
    try {
      const managerA = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalogFor(archiveA), platform, autoInstallEssential: false });
      const first = await managerA.installComponentFromOfflinePackage("lifecycle-tool", { archivePath: pathA });
      const oldPath = first.installPath;
      expect((await readFile(path.join((first.status.metadata.binaries as Record<string, string>).tool!), "utf8"))).toContain("v1");

      const managerB = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalogFor(archiveB), platform, autoInstallEssential: false });
      const second = await managerB.installComponentFromOfflinePackage("lifecycle-tool", { archivePath: pathB });
      expect(second.installPath).not.toBe(oldPath);
      expect((await readFile(path.join((second.status.metadata.binaries as Record<string, string>).tool!), "utf8"))).toContain("v2");
      await expect(stat(oldPath)).rejects.toThrow();
      expect((await db.getComponent("lifecycle-tool"))?.version).not.toBe(first.version);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("restores files and state when uninstall fails, and removes both on success", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-lifecycle-uninstall-"));
    const db = new MemoryCreativeDb();
    const archive = makeArchive("uninstall");
    const archivePath = path.join(dir, "u.zip");
    await writeFile(archivePath, archive);
    try {
      const manager = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalogFor(archive), platform, autoInstallEssential: false });
      const installed = await manager.installComponentFromOfflinePackage("lifecycle-tool", { archivePath });
      const originalRemove = db.removeComponent.bind(db);
      let failRemove = true;
      db.removeComponent = async (componentId: string) => {
        if (failRemove) throw new Error("db unavailable");
        return originalRemove(componentId);
      };
      await expect(manager.uninstallComponent("lifecycle-tool")).rejects.toMatchObject({ code: "component_uninstall_failed" });
      expect(await db.getComponent("lifecycle-tool")).not.toBeNull();
      expect((await stat(installed.installPath)).isDirectory()).toBe(true);

      failRemove = false;
      const removed = await manager.uninstallComponent("lifecycle-tool");
      expect(removed).toMatchObject({ uninstalled: true, removedPath: installed.installPath, componentId: "lifecycle-tool" });
      expect(await db.getComponent("lifecycle-tool")).toBeNull();
      await expect(stat(installed.installPath)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the previous valid installation when an upgrade fails", async () => {
    if (!platform) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-lifecycle-fail-"));
    const db = new MemoryCreativeDb();
    const archiveA = makeArchive("stable");
    const archiveB = makeArchive("broken-upgrade");
    const pathA = path.join(dir, "a.zip");
    const pathB = path.join(dir, "b-tampered.zip");
    await writeFile(pathA, archiveA);
    await writeFile(pathB, Buffer.from("tampered"));
    try {
      const managerA = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalogFor(archiveA), platform, autoInstallEssential: false });
      const first = await managerA.installComponentFromOfflinePackage("lifecycle-tool", { archivePath: pathA });
      // Invalidate binaries validation artificially so the manager attempts an upgrade.
      const state = (await db.getComponent("lifecycle-tool"))!;
      await rm(first.installPath, { recursive: true, force: true });
      await db.upsertComponent(state);
      const managerB = new ComponentManager({ layout: layoutFor(dir), db, catalog: catalogFor(archiveB), platform, autoInstallEssential: false });
      await expect(managerB.installComponentFromOfflinePackage("lifecycle-tool", { archivePath: pathB })).rejects.toMatchObject({ code: "integrity_check_failed" });
      expect((await db.getComponent("lifecycle-tool"))?.installPath).toBe(first.installPath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
