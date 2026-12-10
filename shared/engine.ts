// Semantic query engine. Pure functions, no imports at runtime, so the same
// code runs on the server, in the React client and inside exported offline
// HTML dashboards (bundled by esbuild). This guarantees a number on an
// exported dashboard is computed by exactly the same logic as in the app.
import type {
  DataModel,
  Filter,
  Metric,
  QueryColumn,
  QueryResult,
  QuerySpec,
  TimeGrain,
} from "./schema";

export type Row = Record<string, any>;

export const TIME_DIM = "__time";

export function bucket(iso: string | null | undefined, grain: TimeGrain): string | null {
  if (!iso || typeof iso !== "string" || iso.length < 10) return null;
  const y = iso.slice(0, 4);
  const m = iso.slice(5, 7);
  switch (grain) {
    case "day":
      return iso.slice(0, 10);
    case "month":
      return `${y}-${m}`;
    case "quarter":
      return `${y}-Q${Math.floor((parseInt(m, 10) - 1) / 3) + 1}`;
    case "year":
      return y;
    case "week": {
      const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
      const day = (d.getUTCDay() + 6) % 7; // Monday = 0
      d.setUTCDate(d.getUTCDate() - day);
      return d.toISOString().slice(0, 10);
    }
  }
}

function cmp(a: any, b: any): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

export function matchFilter(row: Row, f: Filter): boolean {
  const v = row[f.field];
  switch (f.op) {
    case "eq":
      return String(v ?? "") === String(f.value ?? "");
    case "neq":
      return String(v ?? "") !== String(f.value ?? "");
    case "in":
      return Array.isArray(f.value) ? f.value.map(String).includes(String(v ?? "")) : true;
    case "nin":
      return Array.isArray(f.value) ? !f.value.map(String).includes(String(v ?? "")) : true;
    case "gt":
      return cmp(v, f.value) > 0;
    case "gte":
      return cmp(v, f.value) >= 0;
    case "lt":
      return cmp(v, f.value) < 0;
    case "lte":
      return cmp(v, f.value) <= 0;
    case "contains":
      return String(v ?? "").toLowerCase().includes(String(f.value ?? "").toLowerCase());
    case "between":
      return Array.isArray(f.value) && cmp(v, f.value[0]) >= 0 && cmp(v, f.value[1]) <= 0;
  }
  return true;
}

export function applyFilters(rows: Row[], filters: Filter[] | undefined): Row[] {
  if (!filters || filters.length === 0) return rows;
  const active = filters.filter(
    (f) => !(f.op === "in" && Array.isArray(f.value) && f.value.length === 0),
  );
  if (active.length === 0) return rows;
  return rows.filter((r) => active.every((f) => matchFilter(r, f)));
}

export function dateRangeFilter(rows: Row[], timeField: string | undefined, range?: { from?: string; to?: string }): Row[] {
  if (!timeField || !range || (!range.from && !range.to)) return rows;
  return rows.filter((r) => {
    const d = r[timeField];
    if (!d) return false;
    const day = String(d).slice(0, 10);
    if (range.from && day < range.from) return false;
    if (range.to && day > range.to) return false;
    return true;
  });
}

/** Aggregate one simple metric over a group of rows. */
function aggregate(rows: Row[], m: Metric, timeField?: string): number | null {
  const scoped = m.filters && m.filters.length ? applyFilters(rows, m.filters) : rows;
  const f = m.field;
  switch (m.agg) {
    case "count":
      return f ? scoped.filter((r) => r[f] != null && r[f] !== "").length : scoped.length;
    case "count_distinct": {
      if (!f) return scoped.length;
      const s = new Set<string>();
      for (const r of scoped) if (r[f] != null && r[f] !== "") s.add(String(r[f]));
      return s.size;
    }
    case "sum": {
      let t = 0;
      let any = false;
      for (const r of scoped) {
        const v = r[f!];
        if (typeof v === "number" && isFinite(v)) {
          t += v;
          any = true;
        }
      }
      return any ? t : scoped.length ? 0 : null;
    }
    case "avg": {
      let t = 0;
      let n = 0;
      for (const r of scoped) {
        const v = r[f!];
        if (typeof v === "number" && isFinite(v)) {
          t += v;
          n++;
        }
      }
      return n ? t / n : null;
    }
    case "min":
    case "max": {
      let best: number | null = null;
      for (const r of scoped) {
        const v = r[f!];
        if (typeof v === "number" && isFinite(v)) {
          if (best === null || (m.agg === "min" ? v < best : v > best)) best = v;
        }
      }
      return best;
    }
    case "median": {
      const v = scoped.map((r) => r[f!]).filter((x): x is number => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
      if (!v.length) return null;
      const h = v.length >> 1;
      return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
    }
    case "last": {
      // Semi-additive (e.g. balances, inventory): sum of values on the latest
      // date present in the group, never summed across time.
      if (!timeField) return null;
      let latest = "";
      for (const r of scoped) if (r[timeField] && r[timeField] > latest) latest = r[timeField];
      let t = 0;
      for (const r of scoped) if (r[timeField] === latest && typeof r[f!] === "number") t += r[f!];
      return latest ? t : null;
    }
  }
  return null;
}

export function evalMetric(rows: Row[], id: string, metrics: Record<string, Metric>, timeField?: string, depth = 0): number | null {
  const m = metrics[id];
  if (!m || depth > 5) return null;
  if (m.type === "ratio") {
    const n = evalMetric(rows, m.numerator!, metrics, timeField, depth + 1);
    const d = evalMetric(rows, m.denominator!, metrics, timeField, depth + 1);
    if (n == null || d == null || d === 0) return null;
    return n / d;
  }
  if (m.type === "share") return topShare(rows, m, metrics, timeField, depth);
  return aggregate(rows, m, timeField);
}

/** Concentration: share of the base metric held by the top N values of a field (e.g. top 3 clients' share of revenue). */
function topShare(rows: Row[], m: Metric, metrics: Record<string, Metric>, timeField: string | undefined, depth: number): number | null {
  const base = m.numerator;
  const field = m.shareField;
  if (!base || !metrics[base]) return null;
  if (!field) return rows.length ? 1 : null; // share of total, ungrouped

  const scoped = m.filters && m.filters.length ? applyFilters(rows, m.filters) : rows;
  const total = evalMetric(scoped, base, metrics, timeField, depth + 1);
  if (total == null || total <= 0) return null;
  const groups = new Map<string, Row[]>();
  for (const r of scoped) {
    const v = r[field];
    if (v == null || v === "") continue;
    const k = String(v);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(r);
  }
  const vals = Array.from(groups.values())
    .map((g) => evalMetric(g, base, metrics, timeField, depth + 1) || 0)
    .sort((a, b) => b - a);
  const top = vals.slice(0, Math.max(1, m.shareTop || 1)).reduce((a, b) => a + Math.max(0, b), 0);
  return Math.min(1, top / total);
}

/** Herfindahl–Hirschman index (0..10,000) of a set of non-negative values. */
export function hhi(values: number[]): number | null {
  const pos = values.filter((v) => v > 0);
  const t = pos.reduce((a, b) => a + b, 0);
  if (!t) return null;
  return Math.round(pos.reduce((a, v) => a + ((v / t) * 100) ** 2, 0));
}

export function runQuery(allRows: Row[], model: DataModel, metrics: Record<string, Metric>, spec: QuerySpec): QueryResult {
  const timeField = model.timeField;
  let rows = dateRangeFilter(allRows, timeField, spec.dateRange);
  rows = applyFilters(rows, spec.filters);
  if (spec.detail) return detailRows(rows, model, spec);
  const dims = (spec.dimensions || []).filter(Boolean);
  const grain = spec.timeGrain || "month";
  const keyOf = (r: Row) =>
    dims.map((d) => (d === TIME_DIM ? bucket(r[timeField!], grain) : r[d])).map((v) => (v == null || v === "" ? "(blank)" : String(v)));

  const groups = new Map<string, { key: string[]; rows: Row[] }>();
  if (dims.length === 0) {
    groups.set("__all", { key: [], rows });
  } else {
    for (const r of rows) {
      const k = keyOf(r);
      if (dims.includes(TIME_DIM) && k[dims.indexOf(TIME_DIM)] === "(blank)") continue;
      const ks = k.join("\u0001");
      let g = groups.get(ks);
      if (!g) groups.set(ks, (g = { key: k, rows: [] }));
      g.rows.push(r);
    }
  }

  const fieldLabel = (n: string) =>
    n === TIME_DIM ? (model.fields.find((f) => f.name === timeField)?.label || "Date") : model.fields.find((f) => f.name === n)?.label || n;

  const columns: QueryColumn[] = [
    ...dims.map((d) => ({ name: d, label: fieldLabel(d), kind: "dimension" as const })),
    ...spec.metrics.filter((id) => metrics[id]).map((id) => ({ name: id, label: metrics[id].label, kind: "metric" as const, format: metrics[id].format })),
  ];

  // "Share of total" metrics (share without a field): each group's part of the filtered total.
  const whole: Record<string, number | null> = {};
  for (const id of spec.metrics) {
    const m = metrics[id];
    if (m?.type === "share" && !m.shareField && m.numerator) whole[id] = evalMetric(rows, m.numerator, metrics, timeField);
  }
  let out: Row[] = [];
  for (const g of Array.from(groups.values())) {
    const o: Row = {};
    dims.forEach((d, i) => (o[d] = g.key[i]));
    for (const id of spec.metrics) {
      if (id in whole) {
        const part = evalMetric(g.rows, metrics[id].numerator!, metrics, timeField);
        o[id] = part == null || !whole[id] ? null : part / whole[id]!;
      } else o[id] = evalMetric(g.rows, id, metrics, timeField);
    }
    out.push(o);
  }

  const totals: Record<string, number | null> = {};
  for (const id of spec.metrics) totals[id] = evalMetric(rows, id, metrics, timeField);

  if (spec.order?.length && dims.length && dims[0] !== TIME_DIM) {
    const idx = new Map(spec.order.map((v, i) => [String(v), i]));
    const by = spec.metrics[0];
    const at = (r: Row) => idx.get(String(r[dims[0]])) ?? spec.order!.length;
    out.sort((a, b) => at(a) - at(b) || (by ? cmp(b[by], a[by]) : 0));
  } else if (spec.sort) {
    const { by, dir } = spec.sort;
    out.sort((a, b) => (dir === "asc" ? 1 : -1) * cmp(a[by], b[by]));
  } else if (dims.includes(TIME_DIM)) {
    out.sort((a, b) => cmp(a[TIME_DIM], b[TIME_DIM]));
  } else if (dims.length && spec.metrics.length) {
    const by = spec.metrics[0];
    out.sort((a, b) => cmp(b[by], a[by]));
  }
  const total = out.length;
  let truncated = false;
  if (spec.limit && out.length > spec.limit) {
    out = out.slice(0, spec.limit);
    truncated = true;
  }
  return { columns, rows: out, totals, rowCount: total, truncated };
}

/** Row-level detail table: the filtered rows, chosen columns, sorted, capped. */
function detailRows(rows: Row[], model: DataModel, spec: QuerySpec): QueryResult {
  const fields = spec.detail!.columns.map((n) => model.fields.find((f) => f.name === n)).filter(Boolean) as DataModel["fields"];
  const columns: QueryColumn[] = fields.map((f) =>
    f.type === "money" || f.type === "number" || f.type === "integer"
      ? { name: f.name, label: f.label, kind: "metric" as const, format: f.type === "money" ? ("currency" as const) : f.type === "integer" ? ("integer" as const) : ("number" as const) }
      : { name: f.name, label: f.label, kind: "dimension" as const },
  );
  let out = rows;
  if (spec.sort && fields.some((f) => f.name === spec.sort!.by)) {
    const { by, dir } = spec.sort;
    out = rows.slice().sort((a, b) => (dir === "asc" ? 1 : -1) * cmp(a[by], b[by]));
  }
  const limit = spec.limit || 500;
  const total = out.length;
  const page = out.slice(0, limit).map((r) => {
    const o: Row = {};
    for (const f of fields) o[f.name] = f.type === "date" && typeof r[f.name] === "string" ? r[f.name].slice(0, 10) : r[f.name];
    return o;
  });
  return { columns, rows: page, totals: {}, rowCount: total, truncated: total > limit };
}

/** KPI value with comparison to the immediately preceding period of equal length. */
export function runKpi(
  allRows: Row[],
  model: DataModel,
  metrics: Record<string, Metric>,
  metricId: string,
  filters: Filter[] | undefined,
  range: { from?: string; to?: string } | undefined,
) {
  const tf = model.timeField;
  const filtered = applyFilters(allRows, filters);
  let from = range?.from;
  let to = range?.to;
  if (tf && (!from || !to)) {
    let min = "9999";
    let max = "";
    for (const r of filtered) {
      const d = r[tf];
      if (!d) continue;
      if (d < min) min = d;
      if (d > max) max = d;
    }
    if (max) {
      from = from || min.slice(0, 10);
      to = to || max.slice(0, 10);
    }
  }
  // "All dates" keeps rows without a date (open deals with no close date still count).
  const current = range?.from || range?.to ? dateRangeFilter(filtered, tf, { from, to }) : filtered;
  const value = evalMetric(current, metricId, metrics, tf);
  let previous: number | null = null;
  let prevRange: { from: string; to: string } | null = null;
  if (tf && from && to) {
    const f = Date.parse(from + "T00:00:00Z");
    const t = Date.parse(to + "T00:00:00Z");
    const len = t - f + 86400000;
    const pf = new Date(f - len).toISOString().slice(0, 10);
    const pt = new Date(f - 86400000).toISOString().slice(0, 10);
    prevRange = { from: pf, to: pt };
    const prevRows = dateRangeFilter(filtered, tf, prevRange);
    previous = prevRows.length ? evalMetric(prevRows, metricId, metrics, tf) : null;
  }
  const spark = tf
    ? runQuery(current, model, metrics, { modelId: model.id, metrics: [metricId], dimensions: [TIME_DIM], timeGrain: "month" }).rows.map((r) => ({
        period: r[TIME_DIM],
        value: r[metricId],
      }))
    : [];
  const delta = value != null && previous != null && previous !== 0 ? (value - previous) / Math.abs(previous) : null;
  return { value, previous, delta, spark, range: { from, to }, prevRange };
}

export function distinctValues(rows: Row[], field: string, limit = 500): string[] {
  const s = new Map<string, number>();
  for (const r of rows) {
    const v = r[field];
    if (v == null || v === "") continue;
    s.set(String(v), (s.get(String(v)) || 0) + 1);
  }
  return Array.from(s.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k]) => k)
    .sort((a, b) => a.localeCompare(b));
}

export function formatValue(v: number | null | undefined, format: Metric["format"] | undefined, currency = "USD", compact = false): string {
  if (v == null || !isFinite(v)) return "—";
  const opts: Intl.NumberFormatOptions = {};
  if (format === "percent") {
    return (v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0) + "%";
  }
  if (compact && Math.abs(v) >= 10000) {
    opts.notation = "compact";
    opts.maximumFractionDigits = 1;
  } else {
    opts.maximumFractionDigits = format === "integer" ? 0 : Math.abs(v) >= 1000 ? 0 : 2;
  }
  if (format === "currency") {
    opts.style = "currency";
    opts.currency = currency;
    if (!compact || Math.abs(v) < 10000) opts.maximumFractionDigits = Math.abs(v) >= 1000 ? 0 : 2;
  }
  try {
    return new Intl.NumberFormat("en-US", opts).format(v);
  } catch {
    return String(Math.round(v * 100) / 100);
  }
}
