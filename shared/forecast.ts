// Trend line and short forecast for a time series, used to draw overlays on
// line and area charts. Same method as the server's findings (least squares
// with a 95% residual band), so the chart and the written projection agree.
import type { TimeGrain } from "./schema";

export interface TrendForecast {
  /** Fitted trend value for every input point (null where the input was null). */
  trend: (number | null)[];
  /** Projected points after the last input, with a 95% band that widens with distance. */
  forecast: { value: number; low: number; high: number }[];
  slope: number;
  /** Lowest value the series can take (0 for counts, revenue and other non-negative measures), or null. */
  floor: number | null;
}

/**
 * Least-squares trend and projection. A series that never goes below zero (counts,
 * customers, revenue, quantities) is a non-negative measure: its trend, forecast and
 * 95% band are clamped at 0 instead of dipping below it. Pass `{ floor: null }` for a
 * measure that can legitimately be negative (profit, variance).
 */
export function trendForecast(
  values: (number | null | undefined)[],
  horizon = 3,
  opts: { floor?: number | null } = {},
): TrendForecast | null {
  const pts = values
    .map((v, i) => [i, v] as const)
    .filter(
      (p): p is readonly [number, number] =>
        typeof p[1] === "number" && isFinite(p[1]),
    );
  const n = pts.length;
  if (n < 3) return null;
  const xbar = pts.reduce((a, p) => a + p[0], 0) / n;
  const ybar = pts.reduce((a, p) => a + p[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) {
    num += (x - xbar) * (y - ybar);
    den += (x - xbar) ** 2;
  }
  const slope = den ? num / den : 0;
  const floor =
    opts.floor !== undefined
      ? opts.floor
      : pts.every((p) => p[1] >= 0)
        ? 0
        : null;
  const clamp = (v: number) => (floor == null ? v : Math.max(floor, v));
  const intercept = ybar - slope * xbar;
  const sd = Math.sqrt(
    pts.reduce((a, [x, y]) => a + (y - (intercept + slope * x)) ** 2, 0) /
      Math.max(1, n - 2),
  );
  const last = values.length - 1;
  const trend = values.map((v, i) =>
    typeof v === "number" && isFinite(v) ? clamp(intercept + slope * i) : null,
  );
  // Start the projection from where the series actually ended: the gap between the last real
  // value and the fitted line is carried forward and halves every period, so the dashed
  // forecast joins the solid line smoothly and settles onto the trend.
  const lastVal = values[last];
  const gap =
    typeof lastVal === "number" && isFinite(lastVal)
      ? lastVal - (intercept + slope * last)
      : 0;
  const forecast = Array.from({ length: horizon }, (_, k) => {
    const x = last + k + 1;
    const carry = gap * 0.5 ** (k + 1);
    const raw = intercept + slope * x + carry;
    const value = clamp(raw);
    // Prediction interval widens with distance from the mean of x.
    const se = sd * Math.sqrt(1 + 1 / n + (den ? (x - xbar) ** 2 / den : 0));
    return {
      value,
      low: clamp(raw - 1.96 * se),
      high: Math.max(value, clamp(raw + 1.96 * se)),
    };
  });
  return { trend, forecast, slope, floor };
}

/** The labels of the next `n` periods after `last`, in the engine's bucket format. */
export function nextPeriods(
  last: string,
  grain: TimeGrain,
  n: number,
): string[] {
  const out: string[] = [];
  let m = last.match(/^(\d{4})-(\d{2})$/);
  if (m && grain === "month") {
    let y = +m[1];
    let mo = +m[2];
    for (let i = 0; i < n; i++) {
      mo++;
      if (mo > 12) ((mo = 1), y++);
      out.push(`${y}-${String(mo).padStart(2, "0")}`);
    }
    return out;
  }
  m = last.match(/^(\d{4})-Q(\d)$/);
  if (m) {
    let y = +m[1];
    let q = +m[2];
    for (let i = 0; i < n; i++) {
      q++;
      if (q > 4) ((q = 1), y++);
      out.push(`${y}-Q${q}`);
    }
    return out;
  }
  if (/^\d{4}$/.test(last))
    return Array.from({ length: n }, (_, i) => String(+last + i + 1));
  if (/^\d{4}-\d{2}-\d{2}$/.test(last)) {
    const step = grain === "week" ? 7 : 1;
    const d = Date.parse(last + "T00:00:00Z");
    return Array.from({ length: n }, (_, i) =>
      new Date(d + (i + 1) * step * 86400000).toISOString().slice(0, 10),
    );
  }
  return Array.from({ length: n }, (_, i) => `+${i + 1}`);
}
