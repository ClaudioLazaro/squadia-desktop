import type { BrandKit } from "./types.js";

export function round2(value: number): number { return Math.round(value * 100) / 100; }
export function asVec3Safe(value: unknown[], fallback: [number, number, number]): [number, number, number] {
  return [
    Number.isFinite(Number(value[0])) ? Number(value[0]) : fallback[0],
    Number.isFinite(Number(value[1])) ? Number(value[1]) : fallback[1],
    Number.isFinite(Number(value[2])) ? Number(value[2]) : fallback[2],
  ];
}
export function kf(time: number, value: unknown, easing = "easeInOut"): { time: number; value: unknown; easing: string } {
  return { time: Math.round(time * 1000) / 1000, value, easing };
}

export function hfRec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function hfArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
export function roundMsToSeconds(ms: number): number {
  return Math.max(0.5, Math.round((Number.isFinite(ms) ? ms : 1000) / 10) / 100);
}
export function resolveHyperframesPaletteFromBrand(brand: BrandKit | null, overrides: Record<string, unknown>): Record<string, string> {
  const base: Record<string, string> = {
    primary: "#5C94F2", secondary: "#59E4EA", accent: "#A36AF1", background: "#0B101C", surface: "#141D2D",
    text: "#F4F7FC", muted: "#A9B6CA",
    ...(brand?.palette ? Object.fromEntries(Object.entries(brand.palette).filter(([, v]) => typeof v === "string")) as Record<string, string> : {}),
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => typeof v === "string")) as Record<string, string>,
  };
  return base;
}
