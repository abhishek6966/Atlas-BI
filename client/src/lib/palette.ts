// Chart colour presets. "vibrant" reads the --chart-N CSS variables so the
// light/dark theme (and any custom theme) still applies; the other presets
// carry explicit light and dark variants.
import { useEffect, useState } from "react";
import type { PaletteName } from "@shared/schema";

const v = (i: number) => `hsl(var(--chart-${i}))`;
const VIBRANT = Array.from({ length: 12 }, (_, i) => v(i + 1));

const PRESETS: Record<Exclude<PaletteName, "vibrant">, { light: string[]; dark: string[] }> = {
  classic: {
    light: ["#2f4a74", "#3e8476", "#c68c2e", "#b9634a", "#7f7599", "#5e7c8c", "#758a5e", "#a46784", "#64748b", "#9a7b3c"],
    dark: ["#7fa3d9", "#6cbfa9", "#ddb36b", "#df9580", "#ab9fd0", "#8fb0c0", "#a3b98a", "#cf97b2", "#9aa7ba", "#c9a86a"],
  },
  pastel: {
    light: ["#7aa6f0", "#6fcfae", "#f4c26b", "#f49aa8", "#b39ddb", "#7fd3e0", "#f7a978", "#f2a2cf", "#a9d17a", "#9fa8f2", "#86c9f0", "#d9a4e6"],
    dark: ["#9dbdf5", "#8fdcc0", "#f7d08f", "#f7b3be", "#c7b5e6", "#9fdee8", "#f9bf98", "#f5b9da", "#bfdc99", "#b6bdf6", "#a3d6f4", "#e3bbec"],
  },
  // Okabe–Ito: distinguishable with the common colour-vision deficiencies.
  colorblind: {
    light: ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#000000"],
    dark: ["#56B4E9", "#E69F00", "#2FC49A", "#E59BC5", "#9AD3F5", "#F07B3A", "#F0E442", "#E6E6E6"],
  },
};

export const PALETTE_LABEL: Record<PaletteName, string> = { vibrant: "Vibrant", classic: "Classic", pastel: "Pastel", colorblind: "Colour-blind safe" };

export function useIsDark() {
  const get = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(get);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(get()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => o.disconnect();
  }, []);
  return dark;
}

export function paletteColors(name: PaletteName | undefined, dark: boolean): string[] {
  if (!name || name === "vibrant") return VIBRANT;
  const p = PRESETS[name];
  return p ? (dark ? p.dark : p.light) : VIBRANT;
}

export const POS = "hsl(var(--chart-pos))";
export const NEG = "hsl(var(--chart-neg))";

/** Parse "#rrggbb" or "hsl(h s% l%)" (after var resolution) into rgb. */
function toRgb(c: string): [number, number, number] | null {
  const hex = c.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as [number, number, number];
  const m = c.match(/hsl\(\s*([\d.]+)[ ,]+([\d.]+)%[ ,]+([\d.]+)%/i);
  if (!m) return null;
  const h = +m[1] / 360;
  const s = +m[2] / 100;
  const l = +m[3] / 100;
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** Resolve "hsl(var(--x))" to a concrete colour so it can be interpolated. */
export function resolveColor(c: string): string {
  const m = c.match(/var\((--[\w-]+)\)/);
  if (!m || typeof document === "undefined") return c;
  const val = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
  return val ? `hsl(${val.replace(/ /g, " ")})` : c;
}

function mix(a: [number, number, number], b: [number, number, number], t: number) {
  const r = a.map((x, i) => Math.round(x + (b[i] - x) * t));
  return `rgb(${r[0]}, ${r[1]}, ${r[2]})`;
}

/** Sequential scale: t in 0..1 from a pale tint to the full colour. */
export function sequential(base: string, dark: boolean): (t: number) => string {
  const b = toRgb(resolveColor(base)) || [37, 99, 235];
  const lo: [number, number, number] = dark ? [38, 42, 54] : [239, 244, 255];
  return (t) => mix(lo, b, 0.12 + 0.88 * Math.max(0, Math.min(1, t)));
}

/** Diverging scale: t in -1..1, red (bad) through neutral to green (good). */
export function diverging(dark: boolean): (t: number) => string {
  const pos = toRgb(resolveColor(POS)) || [22, 163, 74];
  const neg = toRgb(resolveColor(NEG)) || [220, 38, 38];
  const mid: [number, number, number] = dark ? [58, 62, 72] : [241, 242, 245];
  return (t) => (t >= 0 ? mix(mid, pos, Math.min(1, t)) : mix(mid, neg, Math.min(1, -t)));
}

/** Readable text colour on a given background. */
export function inkOn(bg: string): string {
  const m = bg.match(/rgb\((\d+), (\d+), (\d+)\)/);
  if (!m) return "currentColor";
  const [r, g, b] = [+m[1], +m[2], +m[3]];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111827" : "#ffffff";
}
