import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import manifest from "../src/manifest.js";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

describe("CreativeEngine decomposition and lazy loading", () => {
  it("keeps the central engine module reduced and loads landing lazily", () => {
    const engineSource = readFileSync(path.join(srcDir, "engine.ts"), "utf8");
    expect(engineSource.split("\n").length).toBeLessThan(14000);
    expect(engineSource).toContain('await import("./landing-engine.js")');
    for (const moduleName of ["landing.js", "landing-render.js", "landing-quality.js", "landing-publish.js"]) {
      expect(engineSource).not.toContain(`from "./${moduleName}"`);
    }
    const landingSource = readFileSync(path.join(srcDir, "landing-engine.ts"), "utf8");
    expect(landingSource).toContain("export class LandingEngineService");
    expect(landingSource).toContain("export type LandingEngineHost = Pick<");
    expect(landingSource).toContain("this.engine.");
    for (const moduleName of ["landing.js", "landing-render.js", "landing-quality.js", "landing-publish.js"]) {
      expect(landingSource).toContain(`from "./${moduleName}"`);
    }
  });

  it("preserves every advertised tool after the extraction", () => {
    expect(manifest.tools?.length).toBe(109);
    const names = new Set((manifest.tools ?? []).map((tool) => tool.name));
    for (const toolName of [
      "creative_landing_page_create",
      "creative_landing_page_edit",
      "creative_landing_page_preview",
      "creative_landing_page_render",
      "creative_landing_page_audit",
      "creative_landing_page_optimize",
      "creative_landing_page_export",
      "creative_landing_page_publish",
      "creative_landing_page_ab_test",
      "creative_landing_page_analyze_reference",
      "creative_system_info",
    ]) {
      expect(names.has(toolName)).toBe(true);
    }
  });
});
