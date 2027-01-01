import { describe, expect, it } from "vitest";
import { creativeResourceKindForJob } from "../src/resource-kind.js";

describe("creative resource kind mapping", () => {
  it("routes component downloads/installs to the download budget", () => {
    expect(creativeResourceKindForJob("components.install")).toBe("download");
    expect(creativeResourceKindForJob("component.download")).toBe("download");
    expect(creativeResourceKindForJob("package.install")).toBe("download");
  });

  it("routes heavy rendering, audio and generic creative jobs to their budgets", () => {
    expect(creativeResourceKindForJob("video.render")).toBe("render");
    expect(creativeResourceKindForJob("studio.render")).toBe("render");
    expect(creativeResourceKindForJob("hyperframes.render")).toBe("render");
    expect(creativeResourceKindForJob("tts.generate")).toBe("audio");
    expect(creativeResourceKindForJob("voiceover")).toBe("audio");
    expect(creativeResourceKindForJob("image.generate")).toBe("creative");
    expect(creativeResourceKindForJob("orchestrator.run")).toBe("creative");
  });
});
