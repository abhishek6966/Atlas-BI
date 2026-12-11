// KPI sparkline data prep: drop empty points at both ends so the line runs from the card's
// left edge to its right edge, and stretch a single point into a flat line.

export interface SparkPoint { value: number | null; [k: string]: any }

const ok = (v: any) => v != null && v !== "" && Number.isFinite(Number(v));

export function trimSpark<T extends { value: any }>(spark: T[] | null | undefined): T[] {
  if (!Array.isArray(spark)) return [];
  let a = 0;
  let b = spark.length - 1;
  while (a <= b && !ok(spark[a].value)) a++;
  while (b >= a && !ok(spark[b].value)) b--;
  if (a > b) return [];
  const out = spark.slice(a, b + 1).map((p) => (ok(p.value) ? { ...p, value: Number(p.value) } : { ...p, value: null }));
  return out.length === 1 ? [out[0], { ...out[0] }] : out;
}

/** Y range from the data, padded a little so the curve never clips at the top or bottom. */
export function sparkRange(spark: { value: any }[]): [number, number] {
  const v = spark.filter((x) => ok(x.value)).map((x) => Number(x.value));
  if (!v.length) return [0, 1];
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const pad = hi > lo ? (hi - lo) * 0.08 : Math.abs(hi) * 0.1 || 1;
  // Never-negative series keep their floor at or above zero.
  return [lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad];
}
