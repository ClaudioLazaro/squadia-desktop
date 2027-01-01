import { describe, expect, it } from "vitest";
import { asVec3Safe, hfArr, hfRec, kf, resolveHyperframesPaletteFromBrand, round2, roundMsToSeconds } from "../src/hyperframes-helpers.js";

describe("hyperframes helpers", () => {
  it("normalizes numeric/vector/keyframe inputs", () => {
    expect(round2(1.2345)).toBe(1.23);
    expect(asVec3Safe(["4", null, 6], [1, 2, 3])).toEqual([4, 0, 6]);
    expect(asVec3Safe([undefined, "x"], [1, 2, 3])).toEqual([1, 2, 3]);
    expect(kf(1.23456, { x: 1 })).toEqual({ time: 1.235, value: { x: 1 }, easing: "easeInOut" });
    expect(kf(0.5, "a", "linear")).toEqual({ time: 0.5, value: "a", easing: "linear" });
    expect(hfRec({ a: 1 })).toEqual({ a: 1 });
    expect(hfRec([])).toEqual({});
    expect(hfArr([1, 2])).toEqual([1, 2]);
    expect(hfArr(null)).toEqual([]);
    expect(roundMsToSeconds(0)).toBe(0.5);
    expect(roundMsToSeconds(1500)).toBe(1.5);
    expect(roundMsToSeconds(Number.NaN)).toBe(1);
  });

  it("merges brand palette with overrides and ignores non-string values", () => {
    const palette = resolveHyperframesPaletteFromBrand(
      { palette: { primary: "#000000", secondary: 12, accent: "#ABCDEF" } } as never,
      { primary: "#111111", text: "white", background: null },
    );
    expect(palette.primary).toBe("#111111");
    expect(palette.accent).toBe("#ABCDEF");
    expect(palette.text).toBe("white");
    expect(palette.background).toBe("#0B101C");
    expect(palette.secondary).toBe("#59E4EA");
    expect(resolveHyperframesPaletteFromBrand(null, {}).primary).toBe("#5C94F2");
  });
});
