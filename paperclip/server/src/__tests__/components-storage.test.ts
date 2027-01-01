import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { measureComponentsStorage } from "../routes/squadia/components-storage.js";

describe("components storage accounting", () => {
  it("aggregates component directories and ignores staging", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-components-storage-"));
    try {
      expect(await measureComponentsStorage(path.join(dir, "missing"))).toEqual({ totalBytes: 0, components: [] });
      fs.mkdirSync(path.join(dir, "ffmpeg", "v1"), { recursive: true });
      fs.writeFileSync(path.join(dir, "ffmpeg", "v1", "ffmpeg"), Buffer.alloc(100, 1));
      fs.mkdirSync(path.join(dir, "whisper", "v2", "models"), { recursive: true });
      fs.writeFileSync(path.join(dir, "whisper", "v2", "models", "tiny.bin"), Buffer.alloc(300, 2));
      fs.mkdirSync(path.join(dir, ".staging", "tmp"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".staging", "tmp", "huge.bin"), Buffer.alloc(9999, 3));
      const usage = await measureComponentsStorage(dir);
      expect(usage.totalBytes).toBe(400);
      expect(usage.components).toEqual([
        { componentId: "whisper", bytes: 300 },
        { componentId: "ffmpeg", bytes: 100 },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
