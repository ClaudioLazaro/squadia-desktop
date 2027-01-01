import { describe, expect, it } from "vitest";
import { artifactSummary, asArray, asBool, asNumber, asRecord, asString, assetSummaryLite, extensionFor, parseBrandRecord, textValue, truncateText } from "../src/engine-utils.js";

describe("engine utilities", () => {
  it("parses scalar and collection inputs", () => {
    expect(textValue("  hi ")).toBe("hi");
    expect(textValue(42)).toBe("");
    expect(truncateText("a   b   c   d", 5)).toBe("a b…");
    expect(asString("ok")).toBe("ok");
    expect(asString("  ")).toBeUndefined();
    expect(asNumber("12.5")).toBe(12.5);
    expect(asNumber("nope")).toBeUndefined();
    expect(asBool(true)).toBe(true);
    expect(asBool("true")).toBe(false);
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord([])).toEqual({});
    expect(asArray([1])).toEqual([1]);
    expect(asArray("x")).toEqual([]);
    expect(extensionFor("jpeg")).toBe("jpg");
    expect(extensionFor("webp")).toBe("webp");
  });

  it("summarizes artifacts and assets and parses brand/runtime records", () => {
    const summary = artifactSummary({
      id: "a1", filename: "x.png", version: 2, contentType: "image/png", byteSize: 10, sha256: "abc",
      attachmentId: null, workProductId: "w1", reviewState: "approved", issueId: null, metadata: { k: 1 },
      delivery: { attached: true, attachmentStatus: "ok", attachmentError: null },
    } as never);
    expect(summary).toMatchObject({ id: "a1", attached: true, attachmentStatus: "ok" });
    const asset = assetSummaryLite({ id: "as1", kind: "image", name: "A", filename: "a.png", contentType: "image/png", byteSize: 1, sha256: "s", durationMs: null, width: 10, height: 10, status: "ready", approved: true, clientId: null, campaignId: null, license: null } as never);
    expect(asset).toMatchObject({ id: "as1", width: 10 });
    const parsed = parseBrandRecord({ concurrency: "3", allowPaidProviders: true, providers: [{ id: "p1", kind: "image", type: "openai", models: { fast: "m" }, bad: 1 }, { id: "", kind: "image" }] });
    expect(parsed.concurrency).toBe(3);
    expect(parsed.allowPaidProviders).toBe(true);
    expect(parsed.providers).toHaveLength(1);
    expect(parsed.providers![0]).toMatchObject({ id: "p1", kind: "image", type: "openai", models: { fast: "m" } });
  });
});
