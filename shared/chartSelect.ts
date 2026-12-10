// Chart recommendation engine. Profiles every field of a semantic model
// (role, cardinality, geography, stage order, hierarchy, targets, sign) and
// scores candidate visuals by how well the data fits them and how much they
// are likely to show. Pure and deterministic: the server uses it to design
// dashboards for any data (known categories and unknown files alike), the
// client uses it to switch chart types and to explain why a chart cannot be
// drawn instead of rendering an empty card.
import { TIME_DIM, bucket, runQuery } from "./engine";
import { geoProfile, type GeoKind } from "./geo";
import type { DataModel, Metric, QueryResult, QuerySpec, TimeGrain, Widget, WidgetType } from "./schema";

export type Intent =
  | "headline"
  | "trend"
  | "comparison"
  | "ranking"
  | "composition"
  | "correlation"
  | "distribution"
  | "flow"
  | "variance"
  | "geo"
  | "progress"
  | "detail";

export interface DimProfile {
  name: string;
  label: string;
  card: number;
  avgLen: number;
  topShare: number;
  /** Normalised entropy of row counts, 0 (one value) .. 1 (even). */
  evenness: number;
  idLike: boolean;
  geo: GeoKind | null;
  geoRate: number;
  /** Funnel order (exits such as "lost" removed) when the field is an ordered stage or status. */
  stages: string[] | null;
  /** Coarser dimension this one rolls up into (product → category). */
  parent?: string;
  values: { value: string; n: number }[];
}

export interface MeasureProfile {
  id: string;
  name: string;
  label: string;
  metric: Metric;
  additive: boolean;
  ratio: boolean;
  count: boolean;
  targetLike: boolean;
  actualLike: boolean;
  mixedSign: boolean;
  /** A level (score, age, price, cluster id): fine to average, wrong to add up. */
  level: boolean;
}

export interface ModelProfile {
  model: DataModel;
  rows: Record<string, any>[];
  metrics: Record<string, Metric>;
  measures: MeasureProfile[];
  dims: DimProfile[];
  time: { grain: TimeGrain; buckets: number } | null;
  primary?: MeasureProfile;
  cohort: { month: string } | null;
}

export interface Candidate {
  widget: Omit<Widget, "id">;
  score: number;
  intent: Intent;
  reason: string;
}

export const TYPE_LABEL: Record<WidgetType, string> = {
  kpi: "KPI card",
  line: "Line",
  area: "Area",
  bar: "Bar",
  hbar: "Horizontal bar",
  stacked: "Stacked bar",
  pie: "Donut",
  table: "Table",
  scatter: "Scatter / bubble",
  heatmap: "Heatmap",
  funnel: "Funnel",
  treemap: "Treemap",
  gauge: "Gauge",
  waterfall: "Waterfall",
  map: "Map",
  combo: "Bar + line combo",
  radar: "Radar",
};

const INTENT_OF: Record<WidgetType, Intent> = {
  kpi: "headline",
  line: "trend",
  area: "trend",
  bar: "comparison",
  hbar: "ranking",
  stacked: "composition",
  pie: "composition",
  table: "detail",
  scatter: "correlation",
  heatmap: "distribution",
  funnel: "flow",
  treemap: "composition",
  gauge: "progress",
  waterfall: "variance",
  map: "geo",
  combo: "trend",
  radar: "comparison",
};

const T = TIME_DIM;
const MAX_SAMPLE = 50_000;
const TARGET_RE = /budget|target|plan(ned)?\b|quota|goal|forecast|expected|estimate/i;
const ACTUAL_RE = /actual|spent|spend|cost|amount|revenue|sales|value|total|paid/i;
const STAGE_NAME_RE = /stage|status|phase|step|funnel|pipeline|milestone|lifecycle/i;
/** Numbers that are labels or levels, not amounts: never summed into a share or headline. */
const LEVEL_RE = /(^|_)(id|segment|cluster|rank|year|code|zip|postal|lat|latitude|lon|lng|longitude|months_since_last|days_since\w*|days_past\w*|age|score|rating|probability|pct|percent|rate|balance|price)$/i;
const ID_NAME_RE = /(^|_)(id|no|nr|number|code|key|uuid|guid|ref)$/i;
const ENTITY_RE = /customer|client|account|product|item|sku|vendor|supplier|employee|person|name|campaign|project|store|student|tenant|member|user|ticket|deal|opportunit/i;
const STAGE_RANK: [RegExp, number][] = [
  [/\b(lead|new|prospect\w*|inquir\w*|enquir\w*|visit\w*|impression\w*|open(ed)?|applied|applicant|awareness|backlog|to ?do|created|draft)\b/i, 1],
  [/\b(contact\w*|engag\w*|mql|click\w*|view\w*|screen\w*|interest\w*|submitted|triage)\b/i, 2],
  [/\b(qualif\w*|sql|discovery|demo|meeting|cart|add to cart|assess\w*|interview\w*|in progress|doing|evaluation|consideration)\b/i, 3],
  [/\b(proposal|quote\w*|quotation|offer\w*|trial|checkout|solution|presentation|approved|accepted)\b/i, 4],
  [/\b(negotiat\w*|review\w*|commit\w*|contract\w*|pending|verbal|testing|shipped|dispatched|sow|statement of work|award\w*|shortlist\w*|short-list\w*)\b/i, 5],
  [/\b(won|closed won|signed|purchas\w*|paid|convert\w*|complete\w*|done|delivered|hired|closed|resolved|activated|retained)\b/i, 6],
];
const EXIT_RE = /\b(lost|closed lost|dead|disqualif\w*|cancel\w*|reject\w*|churn\w*|refund\w*|fail\w*|declin\w*|withdrawn|no show|spam|abandon\w*)\b/i;

const stageRank = (v: string) => {
  if (EXIT_RE.test(v)) return -1;
  let best = 0;
  for (const [re, r] of STAGE_RANK) if (re.test(v)) best = Math.max(best, r);
  return best;
};

function sample<T>(rows: T[]): T[] {
  if (rows.length <= MAX_SAMPLE) return rows;
  const step = rows.length / MAX_SAMPLE;
  const out: T[] = [];
  for (let i = 0; i < MAX_SAMPLE; i++) out.push(rows[Math.floor(i * step)]);
  return out;
}

const months = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;

/** Order stage values for a funnel. Returns null unless the values look like an ordered pipeline. */
export function stageOrder(values: { value: string; n: number }[], fieldName = ""): string[] | null {
  const named = STAGE_NAME_RE.test(fieldName);
  const live = values.filter((v) => stageRank(v.value) >= 0);
  if (live.length < 3 || live.length > 15) return null;
  const ranked = live.filter((v) => stageRank(v.value) > 0);
  const distinctRanks = new Set(ranked.map((v) => stageRank(v.value))).size;
  if (named && distinctRanks >= 3 && ranked.length / live.length >= 0.6) {
    return live
      .slice()
      .sort((a, b) => (stageRank(a.value) || 3.5) - (stageRank(b.value) || 3.5) || b.n - a.n)
      .map((v) => v.value);
  }
  if (!named && distinctRanks >= 4 && ranked.length / live.length >= 0.8) {
    return live
      .slice()
      .sort((a, b) => stageRank(a.value) - stageRank(b.value) || b.n - a.n)
      .map((v) => v.value);
  }
  return null;
}

export function profileModel(model: DataModel, allRows: Record<string, any>[], metricList: Metric[]): ModelProfile {
  const rows = sample(allRows);
  const metrics = Object.fromEntries(metricList.map((m) => [m.id, m]));
  const own = metricList.filter((m) => m.modelId === model.id);
  const n = rows.length;
  const dims: DimProfile[] = [];
  for (const f of model.fields) {
    if (f.type !== "string" || !(f.role === "dimension" || f.role === "key")) continue;
    if (f.name === model.currencyField) continue;
    const counts = new Map<string, number>();
    let len = 0;
    let filled = 0;
    for (const r of rows) {
      const v = r[f.name];
      if (v == null || v === "") continue;
      const s = String(v);
      counts.set(s, (counts.get(s) || 0) + 1);
      len += s.length;
      filled++;
    }
    if (!filled) continue;
    const values = Array.from(counts.entries())
      .map(([value, c]) => ({ value, n: c }))
      .sort((a, b) => b.n - a.n);
    const card = values.length;
    let ent = 0;
    for (const v of values) {
      const p = v.n / filled;
      ent -= p * Math.log(p);
    }
    const geo = card >= 3 && card <= 400 ? geoProfile(values.slice(0, 300), f.name + " " + f.label) : null;
    dims.push({
      name: f.name,
      label: f.label,
      card,
      avgLen: len / filled,
      topShare: values[0].n / filled,
      evenness: card > 1 ? ent / Math.log(card) : 0,
      idLike: f.role === "key" || ID_NAME_RE.test(f.name) || (n >= 20 && card >= 0.9 * filled),
      geo: geo?.kind || null,
      geoRate: geo?.rate || 0,
      stages: card <= 15 ? stageOrder(values, f.name + " " + f.label) : null,
      values: values.slice(0, 300),
    });
  }
  // Hierarchy: child → parent when every child value sits under one parent value.
  for (const c of dims) {
    if (c.idLike || c.card < 6) continue;
    for (const p of dims) {
      if (p === c || p.idLike || p.card < 2 || p.card >= c.card || p.card > 20) continue;
      const map = new Map<string, Set<string>>();
      for (const r of rows) {
        const a = r[c.name];
        const b = r[p.name];
        if (a == null || a === "" || b == null || b === "") continue;
        if (!map.has(a)) map.set(a, new Set());
        map.get(a)!.add(String(b));
      }
      const pure = Array.from(map.values()).filter((s) => s.size === 1).length;
      if (map.size >= 6 && pure / map.size >= 0.95) {
        c.parent = p.name;
        break;
      }
    }
  }
  const measures: MeasureProfile[] = own.map((m) => {
    const text = `${m.name} ${m.label} ${m.field || ""}`;
    const ratio = m.type === "ratio" || m.format === "percent" || m.agg === "avg";
    let mixedSign = false;
    if (m.type === "simple" && m.agg === "sum" && m.field) {
      let pos = 0;
      let neg = 0;
      for (const r of rows) {
        const v = r[m.field];
        if (typeof v !== "number" || !v) continue;
        if (v > 0) pos++;
        else neg++;
      }
      mixedSign = pos + neg > 0 && Math.min(pos, neg) / (pos + neg) >= 0.05;
    }
    return {
      id: m.id,
      name: m.name,
      label: m.label,
      metric: m,
      additive: m.type === "simple" && (m.agg === "sum" || m.agg === "count" || m.agg === "count_distinct"),
      ratio,
      count: m.type === "simple" && (m.agg === "count" || m.agg === "count_distinct"),
      targetLike: TARGET_RE.test(text),
      actualLike: !TARGET_RE.test(text) && ACTUAL_RE.test(text),
      mixedSign,
      level: m.type === "simple" && m.agg === "sum" && LEVEL_RE.test(m.field || m.name),
    };
  });
  let time: ModelProfile["time"] = null;
  if (model.timeField) {
    let min = "";
    let max = "";
    for (const r of rows) {
      const d = r[model.timeField];
      if (!d || typeof d !== "string") continue;
      if (!min || d < min) min = d;
      if (d > max) max = d;
    }
    if (min && max) {
      const mo = months(min, max);
      const days = (Date.parse(max.slice(0, 10)) - Date.parse(min.slice(0, 10))) / 86400000;
      const grain: TimeGrain = mo > 36 ? "quarter" : mo >= 3 ? "month" : days >= 21 ? "week" : "day";
      const set = new Set<string>();
      for (const r of rows) {
        const b = bucket(r[model.timeField], grain);
        if (b) set.add(b);
      }
      time = { grain, buckets: set.size };
    }
  }
  const sums = measures.filter((m) => m.metric.agg === "sum" && !m.targetLike && !m.level);
  const primary =
    sums.find((m) => m.metric.format === "currency") || sums[0] || measures.find((m) => m.additive && !m.count) || measures.find((m) => m.additive) || measures[0];
  const monthField = model.fields.find((f) => f.name !== model.timeField && (f.type === "date" || f.name === "month") && /month|period/i.test(f.name));
  const cohort = /cohort/i.test(model.name + model.label) && model.timeField && monthField ? { month: monthField.name } : null;
  return { model, rows, metrics, measures, dims, time, primary, cohort };
}

// ------------------------------------------------------------------ queries
const dimsOf = (w: Pick<Widget, "type" | "dimension" | "series">) => (w.type === "kpi" || w.type === "gauge" ? [] : [w.dimension, w.series].filter(Boolean) as string[]);

/** The query a widget runs; the client sends the same shape. */
export function widgetQuery(w: Omit<Widget, "id">): Omit<QuerySpec, "modelId"> & { limit?: number } {
  if (w.type === "table" && w.columns?.length) {
    return { metrics: [], dimensions: [], detail: { columns: w.columns }, limit: w.limit || 500, ...(w.sortBy ? { sort: w.sortBy } : {}) };
  }
  const dims = dimsOf(w);
  const isTime = w.dimension === T;
  const metrics = w.type === "gauge" && w.targetMetric ? [...w.metrics.slice(0, 1), w.targetMetric] : w.metrics;
  let limit: number | undefined;
  if (!dims.length || isTime || w.type === "waterfall" || w.type === "funnel" || w.type === "map") limit = undefined;
  else if (w.series) limit = w.type === "heatmap" ? 900 : 400;
  else if (w.type === "scatter") limit = w.limit || 300;
  else if (w.type === "treemap") limit = w.limit || 40;
  else if (w.type === "radar") limit = w.limit || 8;
  else limit = w.limit || (w.type === "table" ? 50 : 12);
  return {
    metrics,
    dimensions: dims,
    timeGrain: w.timeGrain || "month",
    limit,
    sort: isTime ? { by: T, dir: "asc" } : metrics[0] ? { by: metrics[0], dir: "desc" } : undefined,
    ...(w.order?.length && !isTime && w.type !== "funnel" ? { order: w.order } : {}),
  };
}

const finite = (v: any): v is number => typeof v === "number" && isFinite(v);
function pearson(xs: number[], ys: number[]) {
  const n = xs.length;
  if (n < 3) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}
function cv(vals: number[]) {
  const v = vals.filter(finite);
  if (v.length < 2) return 0;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
  return m ? Math.abs(sd / m) : sd ? 1 : 0;
}

/**
 * Why a widget's data can't be drawn as its chart type, in words a user
 * understands, or null when it can. Works on the aggregated query result, so
 * the client can call it on whatever the server returned.
 */
export function resultProblem(w: Pick<Widget, "type" | "dimension" | "series" | "metrics" | "target" | "targetMetric" | "mode" | "max" | "columns">, r: QueryResult, dimLabel = "this field"): string | null {
  if (w.type === "table" && w.columns?.length) return null;
  const mcols = r.columns.filter((c) => c.kind === "metric");
  const dim = w.dimension || "";
  const rows = r.rows;
  const m0 = mcols[0]?.name;
  if (!mcols.length) return "Pick at least one metric.";
  switch (w.type) {
    case "scatter": {
      if (mcols.length < 2) return "A scatter plot needs two measures: one for X and one for Y.";
      if (!dim || dim === T) return "A scatter plot needs a field whose items become the dots (for example customer or product).";
      const pts = rows.filter((x) => finite(x[mcols[0].name]) && finite(x[mcols[1].name]));
      return pts.length < 3 ? `Only ${pts.length} ${dimLabel} value${pts.length === 1 ? "" : "s"} to plot; a scatter plot needs at least 3.` : null;
    }
    case "heatmap": {
      if (!w.series || !dim) return "A heatmap needs two fields: one for rows and one for columns.";
      const a = new Set(rows.map((x) => x[dim])).size;
      const b = new Set(rows.map((x) => x[w.series!])).size;
      return a < 2 || b < 2 ? "A heatmap needs at least 2 values on each side." : null;
    }
    case "funnel":
      if (!dim || dim === T) return "A funnel needs a stage or status field.";
      return rows.length < 2 ? "A funnel needs at least 2 stages." : rows.some((x) => finite(x[m0]) && x[m0] < 0) ? "A funnel can't show negative values." : null;
    case "pie":
    case "treemap":
      if (!dim || (w.type === "treemap" && dim === T)) return `A ${w.type === "pie" ? "donut" : "treemap"} needs a category field.`;
      if (rows.some((x) => finite(x[m0]) && x[m0] < 0)) return "Shares can't be drawn for negative values; try a waterfall or bar chart.";
      if (mcols[0].format === "percent") return "Percentages don't add up to a whole; a bar chart compares them better.";
      return rows.filter((x) => finite(x[m0]) && x[m0] > 0).length < 2 ? "There's only one category with a value." : null;
    case "gauge": {
      const v = rows[0]?.[m0];
      if (!finite(v)) return "No value for these filters.";
      if (mcols[0].format !== "percent" && w.target == null && !w.targetMetric && !(w as Widget).max) return "A gauge needs a percentage metric or a target to measure against.";
      if (w.targetMetric) {
        const t = rows[0]?.[w.targetMetric];
        if (!finite(t) || !t) return "The target metric has no value for these filters.";
      }
      return null;
    }
    case "waterfall":
      if (!dim) return "A waterfall needs a category or period field.";
      if (w.mode === "variance" && mcols.length < 2) return "A variance waterfall needs two metrics: actual and budget (or plan).";
      if (w.mode === "change" && (dim !== T || !w.series)) return "A change waterfall needs dates plus a field that explains the change.";
      return rows.length < 2 ? "A waterfall needs at least 2 steps." : null;
    case "map": {
      if (!dim || dim === T) return "A map needs a country or US-state field.";
      const g = geoProfile(
        rows.map((x) => ({ value: String(x[dim]), n: 1 })),
        dim,
      );
      return g ? null : `The values of ${dimLabel} don't look like countries or US states, so they can't be placed on a map.`;
    }
    case "combo":
      return !dim ? "A combo chart needs a category or date field." : rows.length < 2 ? "A combo chart needs at least 2 points." : null;
    case "radar":
      return !dim || dim === T ? "A radar chart needs a category field." : rows.length < 3 ? "A radar chart needs at least 3 categories." : null;
    case "line":
    case "area":
      return rows.length < 2 ? "A trend needs at least 2 periods." : null;
    default:
      return null;
  }
}

/** Score how well a widget fits the data. Returns a problem instead when it can't be drawn. */
export function evaluate(w: Omit<Widget, "id">, P: ModelProfile): { score: number; reason: string } | { problem: string } {
  const { model } = P;
  const ms = w.metrics.map((id) => P.measures.find((m) => m.id === id));
  if (!ms.length || ms.some((m) => !m)) return { problem: "Pick a metric from this model." };
  if (w.type === "kpi") return { score: 0.5, reason: `Headline number: ${ms[0]!.label}.` };
  if (w.dimension === T && !model.timeField) return { problem: "This model has no date field." };
  const D = (name?: string) => P.dims.find((d) => d.name === name);
  const dl = (name?: string) => (name === T ? "Period" : D(name)?.label || name || "");
  const spec = widgetQuery(w);
  const r = runQuery(P.rows, model, P.metrics, { modelId: model.id, ...spec, limit: undefined });
  const problem = resultProblem(w, r, dl(w.dimension));
  if (problem) return { problem };
  const m0 = ms[0]!;
  const d = D(w.dimension);
  const n = r.rows.length;
  const vals = r.rows.map((x) => x[m0.id]).filter(finite);
  const spread = Math.min(1, cv(vals));
  switch (w.type) {
    case "line":
    case "area": {
      if (w.dimension !== T) return { score: 0.15, reason: "Lines suggest order; categories read better as bars." };
      if (n < 3) return { problem: "A trend needs at least 3 periods." };
      const s = (m0.ratio ? 0.75 : 0.9) - (w.type === "area" && m0.ratio ? 0.15 : 0) + (m0 === P.primary ? 0.05 : 0);
      return { score: s, reason: `Time + ${m0.ratio ? "rate" : "measure"} → trend over ${n} periods${w.showForecast ? ", with a trend line and a 3-period forecast" : w.showTrend ? ", with a trend line" : ""}.` };
    }
    case "combo":
      if (w.dimension !== T || n < 4) return { score: 0.2, reason: "Bars plus a growth line work best over at least 4 periods." };
      return { score: 0.55 + 0.1 * spread, reason: ms[1] ? `Two measures on different scales over time: bars for ${m0.label}, a line for ${ms[1]!.label}.` : `Bars show ${m0.label} each period; the line shows % growth on its own axis.` };
    case "bar":
      if (w.dimension === T) return { score: 0.5, reason: `${m0.label} per period as bars.` };
      if (n > 15) return { score: 0.25, reason: "Too many categories for upright bars; a ranking or treemap reads better." };
      return { score: 0.5 + 0.15 * spread, reason: `Compares ${m0.label} across ${n} ${dl(w.dimension)} values.` };
    case "hbar":
      if (w.dimension === T) return { score: 0.2, reason: "Periods read better left to right." };
      return { score: 0.5 + 0.1 * spread + (d && d.avgLen > 12 ? 0.08 : 0) + (n > 8 ? 0.05 : 0), reason: `Ranks ${dl(w.dimension)} by ${m0.label}${d && d.avgLen > 12 ? "; long labels fit sideways" : ""}.` };
    case "stacked": {
      if (!w.series) return { score: 0.3, reason: "Stack by a second field to show the split." };
      const k = new Set(r.rows.map((x) => x[w.series!])).size;
      if (k > 10) return { score: 0.2, reason: "Too many stack segments to read." };
      return { score: 0.45 + 0.1 * spread, reason: `Each ${w.dimension === T ? "period" : dl(w.dimension)} total split by ${dl(w.series)}.` };
    }
    case "pie": {
      if (m0.ratio) return { score: 0.1, reason: "Rates don't add up to a whole." };
      if (n > 8) return { score: 0.15, reason: `${n} slices is too many for a donut; a treemap or ranking reads better.` };
      const even = d ? d.evenness : 0.5;
      const top = Math.max(...vals) / (vals.reduce((a, b) => a + b, 0) || 1);
      if (top > 0.95) return { score: 0.15, reason: "One slice is almost everything." };
      return { score: (n <= 6 ? 0.6 : 0.4) + 0.15 * even, reason: `${n} parts of a whole → donut showing each ${dl(w.dimension)}'s share of ${m0.label}.` };
    }
    case "treemap": {
      if (m0.ratio) return { score: 0.1, reason: "Rates don't add up to a whole." };
      if (n < 6) return { score: 0.3, reason: "Few parts: a donut is easier to read." };
      return { score: 0.55 + 0.15 * (d?.evenness ?? 0.5) + (d?.parent && w.series === d.parent ? 0.08 : 0), reason: `${n} parts of a whole → treemap sized by ${m0.label}${d?.parent && w.series === d.parent ? `, grouped by ${dl(d.parent)}` : ""}.` };
    }
    case "table":
      return { score: 0.3, reason: `Detail by ${dl(w.dimension)} with ${ms.length} measure${ms.length === 1 ? "" : "s"}.` };
    case "scatter": {
      const m1 = ms[1]!;
      const pts = r.rows.filter((x) => finite(x[m0.id]) && finite(x[m1.id]));
      const c = pearson(
        pts.map((x) => x[m0.id]),
        pts.map((x) => x[m1.id]),
      );
      if (pts.length < 8) return { score: 0.25, reason: "Too few points to judge a relationship." };
      if (Math.abs(c) > 0.995) return { score: 0.2, reason: `${m0.label} and ${m1.label} move in lockstep, so a scatter adds little.` };
      const strength = Math.abs(c) <= 0.95 ? Math.abs(c) : 0.95 - (Math.abs(c) - 0.95) * 6;
      return {
        score: 0.45 + 0.35 * strength,
        reason: `Two measures per ${dl(w.dimension)} → scatter of ${m0.label} vs ${m1.label} (correlation ${c.toFixed(2)})${ms[2] ? `, bubble size = ${ms[2]!.label}` : ""}.`,
      };
    }
    case "heatmap": {
      const a = new Set(r.rows.map((x) => x[w.dimension!])).size;
      const b = new Set(r.rows.map((x) => x[w.series!])).size;
      if (a > 40 || b > 40) return { score: 0.15, reason: "Too many rows or columns for a readable heatmap." };
      const fill = n / (a * b);
      if (fill < (w.dimension === T || w.series === T || P.cohort ? 0.35 : 0.6)) return { score: 0.2, reason: "Most cells would be empty." };
      if (a * b < 9) return { score: 0.25, reason: "Too few cells; a bar or stacked chart is simpler." };
      if (P.cohort && w.dimension === T && w.series === P.cohort.month) return { score: 0.9, reason: "Cohort × month grid → heatmap of how many customers are still active." };
      return { score: 0.45 + 0.25 * spread * fill + (w.dimension === T || w.series === T ? 0.05 : 0) + (m0.ratio ? 0.08 : 0), reason: `Two fields × ${m0.label} → heatmap of ${a}×${b} cells, coloured by value.` };
    }
    case "funnel":
      if (d?.stages) return { score: 0.85, reason: `${dl(w.dimension)} is an ordered pipeline (${d.stages.slice(0, 3).join(" → ")}…) → funnel.` };
      return { score: 0.15, reason: `${dl(w.dimension)} doesn't look like ordered stages; shown largest first.` };
    case "gauge": {
      if (w.targetMetric) return { score: 0.7, reason: `${m0.label} against ${P.metrics[w.targetMetric]?.label || "target"} → progress gauge.` };
      if (w.target != null) return { score: 0.65, reason: `${m0.label} against a target of ${w.target} → gauge.` };
      if (w.max) return { score: 0.55, reason: `${m0.label} is a score out of ${w.max} → gauge.` };
      return { score: 0.6, reason: `${m0.label} is a rate between 0 and 100% → gauge.` };
    }
    case "waterfall": {
      if (w.mode === "variance") return { score: 0.8, reason: `${ms[1]!.label} → ${m0.label} bridge by ${dl(w.dimension)}: green helps, red hurts.` };
      if (w.mode === "change") return { score: 0.45 + 0.1 * spread, reason: `What drove the change in ${m0.label} from the previous period to the latest, by ${dl(w.series)}.` };
      if (n > 15) return { score: 0.2, reason: "Too many steps for a waterfall." };
      return m0.mixedSign
        ? { score: 0.75, reason: `${m0.label} has money in and out → waterfall from each ${dl(w.dimension)} to the net total.` }
        : { score: 0.3, reason: `How each ${dl(w.dimension)} builds up the ${m0.label} total.` };
    }
    case "map":
      return { score: 0.85, reason: `${dl(w.dimension)} values are places (${Math.round((d?.geoRate || 1) * 100)}% recognised) → ${d?.geo === "us" ? "US state" : "world"} map of ${m0.label}.` };
    case "radar":
      return { score: ms.length >= 3 ? 0.4 : 0.25, reason: `Profiles ${n} ${dl(w.dimension)} values across ${ms.length} measure${ms.length === 1 ? "" : "s"}.` };
  }
  return { score: 0.3, reason: "" };
}

// ---------------------------------------------------------------- generation
const titleCase = (s: string) => s.replace(/^\w/, (c) => c.toUpperCase());

function proposals(P: ModelProfile): Omit<Widget, "id">[] {
  const out: Omit<Widget, "id">[] = [];
  const mid = P.model.id;
  const prim = P.primary;
  if (!prim) return out;
  const W = (w: Partial<Widget> & Pick<Widget, "type" | "title" | "metrics">): Omit<Widget, "id"> => ({ modelId: mid, span: 2, ...w });
  const cats = P.dims.filter((d) => !d.idLike && d.card >= 2);
  const sums = P.measures.filter((m) => m.additive && !m.targetLike && !m.level);
  const shareable = prim.additive && !prim.level && prim.metric.agg !== "count_distinct";
  const ratios = P.measures.filter((m) => m.ratio);
  const countM = P.measures.find((m) => m.count && !m.metric.filters?.length) || prim;
  // Trend (time + measure) with trend line and forecast.
  if (P.time && P.time.buckets >= 3) {
    const g = P.time.grain;
    const per = g === "day" ? "per day" : `per ${g}`;
    const overlays = { showTrend: P.time.buckets >= 4, showForecast: P.time.buckets >= 6 };
    out.push(W({ type: "area", title: `${prim.label} ${per}`, metrics: [prim.id], dimension: T, timeGrain: g, span: 3, ...overlays }));
    for (const m of [...sums.filter((x) => x !== prim && !x.count).slice(0, 1), ...ratios.slice(0, 1)]) out.push(W({ type: "line", title: `${m.label} ${per}`, metrics: [m.id], dimension: T, timeGrain: g, ...overlays }));
    if (P.time.buckets >= 4) out.push(W({ type: "combo", title: `${prim.label} and growth ${per}`, metrics: [prim.id], dimension: T, timeGrain: g }));
  }
  for (const d of cats) {
    if (d.geo) out.push(W({ type: "map", title: `${prim.label} by ${d.label}`, metrics: [prim.id], dimension: d.name, geo: d.geo }));
    if (d.stages) out.push(W({ type: "funnel", title: `${d.label} funnel`, metrics: [countM.id], dimension: d.name, order: d.stages }));
    if (d.card <= 8 && shareable) out.push(W({ type: "pie", title: `${prim.label} by ${d.label}`, metrics: [prim.id], dimension: d.name, span: 1 }));
    if (d.card >= 6 && d.card <= 400 && shareable) out.push(W({ type: "treemap", title: `${prim.label} by ${d.label}`, metrics: [prim.id], dimension: d.name, series: d.parent, limit: 40 }));
    if (d.card >= 3) out.push(W({ type: d.avgLen > 12 || d.card > 8 ? "hbar" : "bar", title: `${d.card > 10 ? "Top " : ""}${d.label} by ${prim.label}`, metrics: [prim.id], dimension: d.name, limit: d.card > 10 ? 10 : undefined }));
    for (const r of ratios.slice(0, 1)) if (d.card >= 2 && d.card <= 12) out.push(W({ type: "bar", title: `${r.label} by ${d.label}`, metrics: [r.id], dimension: d.name }));
    if (d.card >= 2 && d.card <= 12) {
      for (const m of sums.filter((x) => x.mixedSign).slice(0, 1)) out.push(W({ type: "waterfall", title: `${m.label} by ${d.label}`, metrics: [m.id], dimension: d.name, mode: "contribution" }));
      const actual = P.measures.find((m) => m.actualLike && m.additive && !m.count);
      const target = P.measures.find((m) => m.targetLike && m.additive);
      if (actual && target) out.push(W({ type: "waterfall", title: `${target.label} vs ${actual.label} by ${d.label}`, metrics: [actual.id, target.id], dimension: d.name, mode: "variance" }));
    }
    if (P.time && P.time.buckets >= 2 && d.card >= 2 && d.card <= 8 && !prim.ratio) out.push(W({ type: "waterfall", title: `What changed ${prim.label} last ${P.time.grain}, by ${d.label}`, metrics: [prim.id], dimension: T, series: d.name, timeGrain: P.time.grain, mode: "change" }));
    if (P.time && P.time.buckets >= 3 && d.card >= 2 && d.card <= 8) out.push(W({ type: "stacked", title: `${prim.label} by ${d.label} per ${P.time.grain === "day" ? "day" : P.time.grain}`, metrics: [prim.id], dimension: T, series: d.name, timeGrain: P.time.grain }));
    if (P.time && P.time.buckets >= 4 && P.time.buckets <= 36 && d.card >= 3 && d.card <= 15 && !P.cohort) out.push(W({ type: "heatmap", title: `${prim.label}: ${d.label} by ${P.time.grain}`, metrics: [prim.id], dimension: d.name, series: T, timeGrain: P.time.grain }));
    const many = sums.filter((m) => !m.count);
    if (d.card >= 3 && d.card <= 8 && many.length >= 3) out.push(W({ type: "radar", title: `${d.label} profile`, metrics: many.slice(0, 4).map((m) => m.id), dimension: d.name }));
  }
  // Two categories × measure (and × the main rate, e.g. average score by question and segment).
  for (let i = 0; i < cats.length; i++)
    for (let j = i + 1; j < cats.length; j++) {
      const a = cats[i].card >= cats[j].card ? cats[i] : cats[j];
      const b = a === cats[i] ? cats[j] : cats[i];
      if (a.card < 3 || a.card > 20 || b.card < 3 || b.card > 15 || a.parent === b.name || b.parent === a.name) continue;
      for (const m of [prim, ...ratios.slice(0, 1)]) out.push(W({ type: "heatmap", title: `${m.label}: ${a.label} × ${b.label}`, metrics: [m.id], dimension: a.name, series: b.name }));
    }
  if (P.cohort) {
    const ret = P.measures.find((m) => /retain/i.test(m.name + m.label)) || P.measures.find((m) => /active/i.test(m.name)) || prim;
    out.push(W({ type: "heatmap", title: "Retention by cohort (share still active)", metrics: [ret.id], dimension: T, series: P.cohort.month, timeGrain: "month", span: 4 }));
  }
  // Correlation: two measures per entity.
  const numeric = P.measures.filter((m) => !m.targetLike && m.metric.agg !== "count_distinct" && (m.additive || m.ratio)).slice(0, 5);
  const entities = P.dims
    .filter((d) => d.card >= 10 && d.card <= 3000 && !d.geo && !(d.idLike && ID_NAME_RE.test(d.name)) && !(d.idLike && P.dims.some((o) => o !== d && !o.idLike && o.card >= 10)))
    .sort((a, b) => Number(ENTITY_RE.test(b.name)) - Number(ENTITY_RE.test(a.name)) || b.card - a.card)
    .slice(0, 2);
  for (const e of entities)
    for (let i = 0; i < numeric.length; i++)
      for (let j = i + 1; j < numeric.length; j++) {
        if (numeric[i].count && numeric[j].count) continue;
        // Skip a rate against its own numerator or denominator (e.g. AOV vs revenue): the link is by definition.
        const a = numeric[i].metric;
        const b = numeric[j].metric;
        if ([a.numerator, a.denominator].includes(b.id) || [b.numerator, b.denominator].includes(a.id)) continue;
        const size = numeric.find((m, k) => k !== i && k !== j && m.additive && !m.count);
        out.push(W({ type: "scatter", title: `${titleCase(e.label)}: ${numeric[i].label} vs ${numeric[j].label}`, metrics: [numeric[i].id, numeric[j].id, ...(size ? [size.id] : [])], dimension: e.name, limit: 300 }));
      }
  // Progress vs target.
  for (const r of ratios.filter((m) => m.metric.format === "percent").slice(0, 2)) out.push(W({ type: "gauge", title: r.label, metrics: [r.id], span: 1 }));
  for (const r of ratios.filter((m) => m.metric.format !== "percent" && m.metric.agg === "avg" && /%|percent|pct|score|rating|satisfaction|utili/i.test(m.label)).slice(0, 2)) {
    const f = r.metric.field!;
    let hi = 0;
    for (const row of P.rows) if (finite(row[f])) hi = Math.max(hi, Math.abs(row[f]));
    const max = hi <= 1 ? 0 : hi <= 5 ? 5 : hi <= 10 ? 10 : hi <= 100 ? 100 : 0;
    if (max) out.push(W({ type: "gauge", title: r.label, metrics: [r.id], max, span: 1 }));
  }
  const actual = P.measures.find((m) => m.actualLike && m.additive && !m.count);
  const target = P.measures.find((m) => m.targetLike && m.additive);
  if (actual && target) out.push(W({ type: "gauge", title: `${actual.label} vs ${target.label}`, metrics: [actual.id], targetMetric: target.id, span: 1 }));
  const ent = entities[0];
  if (ent) out.push(W({ type: "table", title: `${ent.label} detail`, metrics: P.measures.filter((m) => !m.targetLike).slice(0, 4).map((m) => m.id), dimension: ent.name, limit: 25, span: 4 }));
  return out;
}

/** Every candidate visual for a model, scored. Best first. */
export function recommend(P: ModelProfile): Candidate[] {
  const out: Candidate[] = [];
  for (const w of proposals(P)) {
    const e = evaluate(w, P);
    if ("problem" in e) continue;
    out.push({ widget: { ...w, reason: e.reason }, score: e.score, intent: INTENT_OF[w.type], reason: e.reason });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** What the widget shows, regardless of chart type: used to avoid showing the same numbers twice. */
export const contentKey = (w: Pick<Widget, "dimension" | "series" | "metrics" | "type" | "mode"> & { targetMetric?: string; target?: number; max?: number }) =>
  w.type === "gauge" && (w.targetMetric || w.target != null || w.max)
    ? `g|${w.metrics[0]}|${w.targetMetric || ""}|${w.target ?? ""}|${w.max ?? ""}`
    : `${w.type === "kpi" || w.type === "gauge" ? "k" : "c"}|${w.dimension || ""}|${w.series || ""}|${w.metrics[0] || ""}${w.type === "waterfall" ? "|" + (w.mode || "") : ""}`;

const TYPE_CAP: Partial<Record<WidgetType, number>> = { area: 1, line: 2, gauge: 2, hbar: 2, bar: 2 };

/**
 * Pick a diverse, non-redundant set. Diversity is only a tie-breaker: a
 * candidate is never picked just to show another chart type when it scores
 * below the bar.
 */
export function selectDiverse(
  cands: Candidate[],
  opts: { max: number; minScore?: number; existing?: Pick<Widget, "type" | "dimension" | "series" | "metrics" | "mode">[]; existingKeys?: Set<string>; types?: WidgetType[] },
): Candidate[] {
  const min = opts.minScore ?? 0.45;
  const keys = new Set([...(opts.existing || []).map(contentKey), ...Array.from(opts.existingKeys || [])]);
  const typeN = new Map<WidgetType, number>();
  const intentN = new Map<Intent, number>();
  const dimN = new Map<string, number>();
  for (const w of opts.existing || []) {
    typeN.set(w.type, (typeN.get(w.type) || 0) + 1);
    if (w.dimension) dimN.set(w.dimension, (dimN.get(w.dimension) || 0) + 1);
  }
  const picked: Candidate[] = [];
  // Small diversity bonus for types not on the board yet.
  const ranked = cands.map((c) => ({ c, s: c.score + (typeN.has(c.widget.type) ? 0 : 0.03) })).sort((a, b) => b.s - a.s);
  for (const { c } of ranked) {
    if (picked.length >= opts.max) break;
    const w = c.widget;
    if (c.score < min) continue;
    if (opts.types && !opts.types.includes(w.type)) continue;
    const k = contentKey(w);
    if (keys.has(k)) continue;
    if ((typeN.get(w.type) || 0) >= (TYPE_CAP[w.type] ?? 1)) continue;
    if ((intentN.get(c.intent) || 0) >= 2) continue;
    // Single-field views of the same field are capped; scatter and heatmap combine fields so they don't count.
    const multi = w.type === "scatter" || w.type === "heatmap";
    if (!multi && w.dimension && w.dimension !== T && (dimN.get(w.dimension) || 0) >= 2) continue;
    keys.add(k);
    typeN.set(w.type, (typeN.get(w.type) || 0) + 1);
    intentN.set(c.intent, (intentN.get(c.intent) || 0) + 1);
    if (w.dimension && !multi) dimN.set(w.dimension, (dimN.get(w.dimension) || 0) + 1);
    picked.push(c);
  }
  return picked;
}

// --------------------------------------------------------------- type switch
type FieldLite = { name: string; label: string; type: string; role: string };
const isCat = (f: FieldLite) => f.type === "string" && (f.role === "dimension" || f.role === "key");
const GEO_NAME_RE = /country|nation|state|province|region|land|pais|territor|market|geo/i;

/**
 * Map a widget's settings onto another chart type so switching keeps as much
 * as makes sense (metrics, fields, title) and fills what the new type needs.
 * Pure: needs only the model's fields and metric list, no rows.
 */
export function switchType(w: Widget, to: WidgetType, model: Pick<DataModel, "fields" | "timeField"> | undefined, metricList: Metric[]): Widget {
  const fields = (model?.fields || []) as FieldLite[];
  // ID-like fields (order id, invoice no) make poor axes, so they come last.
  const idish = (f: FieldLite) => Number(ID_NAME_RE.test(f.name) || ID_NAME_RE.test(String(f.label || "").replace(/\s+/g, "_")));
  const cats = fields.filter(isCat).sort((a, b) => idish(a) - idish(b));
  const own = metricList.filter((m) => m.modelId === w.modelId);
  const additive = own.filter((m) => m.type === "simple" && (m.agg === "sum" || m.agg === "count") && !TARGET_RE.test(m.name + " " + m.label));
  const hasTime = !!model?.timeField;
  const curCat = w.dimension && w.dimension !== T ? w.dimension : undefined;
  const pickCat = (pref?: RegExp, not?: string) => (pref && cats.find((f) => pref.test(f.name + " " + f.label) && f.name !== not)) || cats.find((f) => f.name === curCat && f.name !== not) || cats.find((f) => f.name !== not);
  const first = w.metrics[0];
  const metrics1 = first ? [first] : [];
  const x: Widget = { ...w, type: to };
  // Clear type-specific settings; the cases below set what they need.
  delete x.order;
  delete x.target;
  delete x.targetMetric;
  delete x.mode;
  delete x.geo;
  if (to !== "line" && to !== "area") {
    delete x.showTrend;
    delete x.showForecast;
  }
  delete x.reason;
  switch (to) {
    case "kpi":
    case "gauge":
      x.metrics = metrics1;
      x.dimension = undefined;
      x.series = undefined;
      x.span = 1;
      if (to === "gauge") {
        const m = own.find((o) => o.id === first);
        if (m && m.format !== "percent") {
          const tgt = own.find((o) => o.id !== first && TARGET_RE.test(o.name + " " + o.label));
          if (tgt) x.targetMetric = tgt.id;
          if (w.target != null) x.target = w.target;
        }
      }
      return x;
    case "line":
    case "area":
    case "combo":
      x.dimension = hasTime ? T : w.dimension || pickCat()?.name;
      x.series = undefined;
      x.metrics = to === "combo" ? w.metrics.slice(0, 2) : w.metrics;
      if (to !== "combo" && hasTime) {
        x.showTrend = w.showTrend ?? true;
        x.showForecast = w.showForecast ?? false;
      }
      x.span = Math.max(2, w.span) as Widget["span"];
      return x;
    case "stacked":
      x.metrics = metrics1;
      x.dimension = w.dimension || (hasTime ? T : pickCat()?.name);
      x.series = w.series && w.series !== x.dimension ? w.series : pickCat(undefined, x.dimension)?.name;
      return x;
    case "heatmap":
      x.metrics = metrics1;
      x.dimension = curCat || pickCat()?.name;
      x.series = w.series && w.series !== x.dimension ? w.series : w.dimension === T || hasTime ? T : pickCat(undefined, x.dimension)?.name;
      x.span = Math.max(2, w.span) as Widget["span"];
      return x;
    case "scatter": {
      const ms = w.metrics.slice(0, 3);
      if (ms.length < 2) {
        const other = additive.find((m) => !ms.includes(m.id)) || own.find((m) => !ms.includes(m.id));
        if (other) ms.push(other.id);
      }
      x.metrics = ms;
      x.dimension = pickCat(ENTITY_RE)?.name;
      x.series = undefined;
      x.limit = w.limit && w.limit > 50 ? w.limit : 300;
      x.span = Math.max(2, w.span) as Widget["span"];
      return x;
    }
    case "funnel":
      x.metrics = metrics1;
      x.dimension = pickCat(STAGE_NAME_RE)?.name;
      x.series = undefined;
      return x;
    case "map":
      x.metrics = metrics1;
      x.dimension = pickCat(GEO_NAME_RE)?.name;
      x.series = undefined;
      x.span = Math.max(2, w.span) as Widget["span"];
      return x;
    case "waterfall": {
      const tgt = own.find((o) => o.id !== first && TARGET_RE.test(o.name + " " + o.label));
      if (w.metrics.length >= 2 || tgt) {
        x.mode = "variance";
        x.metrics = [first, w.metrics[1] || tgt!.id].filter(Boolean) as string[];
        x.dimension = curCat || pickCat()?.name;
        x.series = undefined;
      } else if (w.dimension === T && hasTime) {
        x.mode = "change";
        x.metrics = metrics1;
        x.series = w.series || pickCat()?.name;
      } else {
        x.mode = "contribution";
        x.metrics = metrics1;
        x.dimension = curCat || pickCat()?.name;
        x.series = undefined;
      }
      return x;
    }
    case "pie":
    case "treemap":
      x.metrics = metrics1;
      x.dimension = curCat || pickCat()?.name;
      x.series = undefined;
      return x;
    case "radar":
      x.dimension = curCat || pickCat()?.name;
      x.series = undefined;
      x.limit = 8;
      return x;
    case "bar":
    case "hbar":
    case "table":
      x.dimension = w.dimension || (to === "bar" && hasTime ? T : pickCat()?.name);
      if (to !== "table") x.series = undefined;
      return x;
  }
  return x;
}

/** Rank every chart type for the fields the user picked. */
export function suggestTypes(w: Widget, P: ModelProfile, metricList: Metric[]): { type: WidgetType; score: number; reason: string }[] {
  const out: { type: WidgetType; score: number; reason: string }[] = [];
  for (const t of Object.keys(TYPE_LABEL) as WidgetType[]) {
    if (t === "kpi" || t === "table") continue;
    const x = switchType(w, t, P.model, metricList);
    if (t === "funnel") {
      const d = P.dims.find((f) => f.name === x.dimension);
      if (d?.stages) x.order = d.stages;
    }
    if (t === "map") x.geo = P.dims.find((f) => f.name === x.dimension)?.geo || undefined;
    const e = evaluate(x, P);
    if ("problem" in e) continue;
    out.push({ type: t, score: e.score, reason: e.reason });
  }
  return out.sort((a, b) => b.score - a.score);
}
