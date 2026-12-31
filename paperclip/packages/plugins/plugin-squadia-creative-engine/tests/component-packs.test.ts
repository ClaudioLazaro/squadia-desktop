import { describe, expect, it } from "vitest";
import { COMPONENT_PACKS, packStatusFromComponents } from "../src/component-packs.js";

describe("component capability packs", () => {
  it("keeps the Core pack bootable without any optional component", () => {
    const packs = packStatusFromComponents([]);
    const core = packs.find((pack) => pack.id === "core");
    expect(core).toMatchObject({ optional: false, installed: true, missingComponentIds: [], approxBytes: 0 });
    for (const pack of packs.filter((entry) => entry.optional && entry.componentIds.length > 0)) {
      expect(pack.installed).toBe(false);
      expect(pack.missingComponentIds.length).toBeGreaterThan(0);
    }
  });

  it("reports missing, unsupported and pending download sizes without faking installed state", () => {
    const packs = packStatusFromComponents([
      { id: "ffmpeg", installed: true, platformSupported: true, approxBytes: 100, requiresAuthorization: true },
      { id: "blender", installed: false, platformSupported: true, approxBytes: 300, requiresAuthorization: true },
      { id: "reavideo", installed: false, platformSupported: false, approxBytes: 700, requiresAuthorization: true },
    ]);
    const video = packs.find((pack) => pack.id === "video")!;
    expect(video).toMatchObject({ installed: true, missingComponentIds: [], approxBytes: 0 });
    const pack3d = packs.find((pack) => pack.id === "3d")!;
    expect(pack3d).toMatchObject({ installed: false, missingComponentIds: ["blender"], approxBytes: 300, requiresAuthorization: true });
    const analysis = packs.find((pack) => pack.id === "video-analysis")!;
    expect(analysis.platformUnsupportedComponentIds).toEqual(["reavideo"]);
    expect(COMPONENT_PACKS.map((pack) => pack.id)).toContain("ai-providers");
  });
});
