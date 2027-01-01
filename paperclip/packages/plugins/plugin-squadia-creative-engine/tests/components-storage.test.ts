import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ComponentManager, resolvePlatformKey } from "../src/components.js";
import { layoutFor } from "../src/paths.js";
import { MemoryCreativeDb } from "./helpers.js";

describe("component storage usage", () => {
  it("reports managed component sizes and ignores staging", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "creative-storage-"));
    const layout = layoutFor(dir);
    const db = new MemoryCreativeDb();
    const manager = new ComponentManager({ layout, db, catalog: [], platform: resolvePlatformKey(), autoInstallEssential: false });
    try {
      const empty = await manager.storageUsage();
      expect(empty.totalBytes).toBe(0);
      expect(empty.components).toEqual([]);

      await mkdir(path.join(layout.components, "ffmpeg", "v1"), { recursive: true });
      await writeFile(path.join(layout.components, "ffmpeg", "v1", "ffmpeg"), Buffer.alloc(128, 1));
      await mkdir(path.join(layout.components, "whisper", "v2"), { recursive: true });
      await writeFile(path.join(layout.components, "whisper", "v2", "model.bin"), Buffer.alloc(512, 2));
      await mkdir(path.join(layout.components, ".staging", "junk"), { recursive: true });
      await writeFile(path.join(layout.components, ".staging", "junk", "tmp.bin"), Buffer.alloc(9999, 3));

      const usage = await manager.storageUsage();
      expect(usage.totalBytes).toBe(640);
      expect(usage.components).toEqual([
        { componentId: "whisper", bytes: 512 },
        { componentId: "ffmpeg", bytes: 128 },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
