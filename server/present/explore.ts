// Exhaustive exploration: every measure × every sensible dimension of a model is
// considered, ranked, and laid out over as many pages as the data justifies
// (breakdowns, outcomes, people, concentration, cross comparisons, trends,
// relationships, detail). Nothing here knows a particular file: roles come
// from field types, cardinality, value shapes and generic name patterns.
import type {
  Dashboard,
  DataModel,
  Metric,
  Widget,
  WidgetType,
} from "@shared/schema";
import { TIME_DIM, hhi, runQuery } from "@shared/engine";
import { stageOrder } from "@shared/chartSelect";
import { newId } from "../db";

type Row = Record<string, any>;
const T = TIME_DIM;

export interface ExploreDim {
  name: string;
  label: string;
  card: number;
  coverage: number;
  topShare: number;
  evenness: number;
  values: { value: string; n: number }[];
  kind: "outcome" | "stage" | "owner" | "entity" | "category" | "month";
  order?: string[];
  score: number;
}
export interface ExploreMeasure {
  field: string;
  label: string;
  type: "money" | "number" | "integer";
  rate: boolean;
  coverage: number;
  positive: boolean;
}

/** Most categorical columns a filter or breakdown is useful for; beyond that it is an identifier or free text. */
export const MAX_FILTER_VALUES = 200;
const OWNER_RE =
  /owner|\brep\b|sales ?(person|rep|exec\w*|manager)|account ?(person|manager|exec\w*|lead|director)|\bae\b|\bam\b|\bbdm?\b|producer|agent|consultant|advisor|adviser|handler|assignee|salesman|saleswoman|recruiter|manager|supervisor|lead by|responsible|\bpic\b|key account/i;
const ENTITY_RE =
  /client|customer|account|company|brand|vendor|supplier|product|sku|item|partner|payer|payee|tenant|store|shop|project|program|campaign|employer|organi[sz]ation|buyer|seller|merchant|site|location|branch|department|team|division|region|country|city|channel|category/i;
const REASON_RE = /reason|cause|why|loss|lost|churn/i;
const STAGE_RE =
  /stage|phase|step|funnel|pipeline|milestone|lifecycle|status|state/i;
const PARTY_RE =
  /client|customer|account|payer|payee|buyer|vendor|supplier|tenant|debtor|creditor|partner|merchant|employer|sponsor|donor/i;
const NOT_PARTY_RE =
  /\bgl\b|ledger|account ?(code|no|number|type|group|class)|chart of accounts|cost ?cent(er|re)/i;
/** Lower-case a label for running text, keeping acronyms (GL, AE, SKU) as they are. */
const lower = (t: string) =>
  t
    .split(/(\s+)/)
    .map((w) => (/^[A-Z0-9&]{2,}$/.test(w) ? w : w.toLowerCase()))
    .join("");
const PER_UNIT_RE =
  /unit ?price|unit ?cost|\bprice\b|per ?unit|cost per|per (hour|day|item|head)|\brate\b|hourly|avg|average|\bmean\b|median/i;
const RATE_RE =
  /%|percent|pct|\brate\b|ratio|margin|score|rating|probability|likelihood|confidence|utili[sz]ation|share|retention|conversion|yield|age\b|tenure|days|duration|price|cost per|per unit|avg|average/i;
const INTERNAL =
  /^(is_|_)|(_raw|_id|_orig|_pct)$|^(file_?name|document_?label|source_?file|sheet_?name|row_?number|line_?no)$/i;

const finite = (v: any): v is number => typeof v === "number" && isFinite(v);

export function profileDims(model: DataModel, rows: Row[]): ExploreDim[] {
  const n = rows.length || 1;
  const out: ExploreDim[] = [];
  const prob = model.fields.find(
    (f) =>
      /^probability(_pct)?$/.test(f.name) ||
      (/probab|likelihood/i.test(f.label) && f.type !== "string"),
  );
  for (const f of model.fields) {
    if (f.type !== "string" || f.role === "key" || INTERNAL.test(f.name))
      continue;
    if (!(f.role === "dimension" || f.role === "attribute")) continue;
    // Extra columns judged not to be categories (address parts, free text, text dates, constants).
    if (f.role === "attribute" && f.description?.startsWith("From the "))
      continue;
    const counts = new Map<string, number>();
    let filled = 0;
    for (const r of rows) {
      const v = r[f.name];
      if (v == null || v === "") continue;
      const s = String(v);
      counts.set(s, (counts.get(s) || 0) + 1);
      filled++;
      if (counts.size > MAX_FILTER_VALUES * 5) break;
    }
    const card = counts.size;
    if (card < 2 || card > MAX_FILTER_VALUES || !filled) continue;
    // An identifier or free text: (almost) every row has its own value.
    if (n >= 20 && card >= 0.8 * filled) continue;
    const values = Array.from(counts.entries())
      .map(([value, c]) => ({ value, n: c }))
      .sort((a, b) => b.n - a.n);
    let ent = 0;
    for (const v of values) {
      const p = v.n / filled;
      ent -= p * Math.log(p);
    }
    const text = `${f.name} ${f.label}`;
    const month =
      /_month$/.test(f.name) &&
      values.every((v) => /^\d{4}-\d{2}$/.test(v.value));
    let kind: ExploreDim["kind"] = month
      ? "month"
      : f.name === "stage_group"
        ? "outcome"
        : STAGE_RE.test(text) && card <= 20
          ? "stage"
          : OWNER_RE.test(text)
            ? "owner"
            : ENTITY_RE.test(text)
              ? "entity"
              : "category";
    let order: string[] | undefined;
    if (month) order = values.map((v) => v.value).sort();
    else if (kind === "stage" || kind === "outcome")
      order = naturalOrder(values, f.name, rows, prob?.name);
    if (kind === "stage" && !order) kind = "category";
    const coverage = filled / n;
    const evenness = card > 1 ? ent / Math.log(card) : 0;
    // Useful breakdowns are well filled, not dominated by one value, and readable (2–30 values best).
    const readable = card <= 30 ? 1 : card <= 60 ? 0.75 : 0.5;
    const boost = {
      outcome: 1.3,
      stage: 1.35,
      owner: 1.2,
      entity: 1.15,
      category: 1,
      month: 0.6,
    }[kind];
    const score =
      coverage *
      (0.35 + 0.65 * evenness) *
      readable *
      boost *
      (values[0].n / filled > 0.95 ? 0.2 : 1);
    out.push({
      name: f.name,
      label: f.label,
      card,
      coverage,
      topShare: values[0].n / filled,
      evenness,
      values,
      kind,
      order,
      score,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Pipeline / status values in their natural order: by average probability when there is one, else by stage vocabulary; exits (lost) and holds last. */
export function naturalOrder(
  values: { value: string; n: number }[],
  field: string,
  rows: Row[],
  probField?: string,
): string[] | undefined {
  const tail = (v: string) =>
    /\blost\b|dead|disqualif|declin|reject|cancel|not ?awarded|no ?go|dropped|abandon/i.test(
      v,
    )
      ? 3
      : /\bwon\b|closed ?won|signed|booked/i.test(v)
        ? 2
        : /hold|paused|suspend|frozen|deferred/i.test(v)
          ? 1
          : 0;
  if (probField) {
    const sum = new Map<string, [number, number]>();
    for (const r of rows) {
      const v = r[field];
      const p = r[probField];
      if (v == null || v === "" || !finite(p)) continue;
      const k = String(v);
      const a = sum.get(k) || [0, 0];
      a[0] += p > 1 ? p / 100 : p;
      a[1]++;
      sum.set(k, a);
    }
    if (
      sum.size >= Math.min(values.length, 3) &&
      sum.size >= values.length * 0.7
    ) {
      const avg = (v: string) =>
        sum.has(v) ? sum.get(v)![0] / sum.get(v)![1] : 0.5;
      return values
        .map((v) => v.value)
        .sort(
          (a, b) =>
            tail(a) - tail(b) ||
            (tail(a) === 0 ? avg(a) - avg(b) : 0) ||
            a.localeCompare(b),
        );
    }
  }
  const live = stageOrder(values, field);
  if (!live) {
    // Outcome-style fields (Open / On hold / Won / Lost) still have an obvious order.
    if (values.some((v) => tail(v.value) > 0) && values.length <= 8)
      return values
        .map((v) => v.value)
        .sort((a, b) => tail(a) - tail(b) || a.localeCompare(b));
    return undefined;
  }
  const rest = values.map((v) => v.value).filter((v) => !live.includes(v));
  return [
    ...live.filter((v) => tail(v) === 0),
    ...live.filter((v) => tail(v) > 0),
    ...rest.sort((a, b) => tail(a) - tail(b)),
  ].filter((v, i, a) => a.indexOf(v) === i);
}

export function profileMeasures(
  model: DataModel,
  rows: Row[],
): ExploreMeasure[] {
  const n = rows.length || 1;
  const out: ExploreMeasure[] = [];
  for (const f of model.fields) {
    if (!(f.type === "money" || f.type === "number" || f.type === "integer"))
      continue;
    if (
      f.role !== "measure" ||
      INTERNAL.test(f.name) ||
      /(^|_)(id|no|nr|code|year|zip|postal|lat|latitude|lon|lng|longitude)$/i.test(
        f.name,
      )
    )
      continue;
    let filled = 0;
    let neg = 0;
    let frac = 0;
    let maxAbs = 0;
    for (const r of rows) {
      const v = r[f.name];
      if (!finite(v)) continue;
      filled++;
      if (v < 0) neg++;
      if (v >= 0 && v <= 1.5 && v !== Math.round(v)) frac++;
      maxAbs = Math.max(maxAbs, Math.abs(v));
    }
    if (!filled || filled / n < 0.05 || maxAbs === 0) continue;
    // Prices and other per-unit amounts are averaged, never summed, even when they are money.
    const rate =
      PER_UNIT_RE.test(`${f.name} ${f.label}`) ||
      (f.type !== "money" &&
        (RATE_RE.test(`${f.name} ${f.label}`) || frac / filled > 0.9));
    out.push({
      field: f.name,
      label: f.label,
      type: f.type as ExploreMeasure["type"],
      rate,
      coverage: filled / n,
      positive: neg / filled < 0.05,
    });
  }
  // Money first, then the best-filled.
  return out.sort(
    (a, b) =>
      Number(b.type === "money") - Number(a.type === "money") ||
      Number(a.rate) - Number(b.rate) ||
      b.coverage - a.coverage,
  );
}

export interface ExploreResult {
  boards: Dashboard[];
  metrics: Metric[];
}

interface Ctx {
  wsId: string;
  model: DataModel;
  rows: Row[];
  metrics: Metric[];
  created: Metric[];
  area: string;
  noun: string;
}

const sameFilters = (a?: Metric["filters"], b?: Metric["filters"]) =>
  JSON.stringify(a || []) === JSON.stringify(b || []);

/** Find a metric with this definition, or make one (stable `x_` names so re-analysis keeps ids). */
function ensure(
  c: Ctx,
  spec: Omit<
    Metric,
    "id" | "workspaceId" | "modelId" | "version" | "additivity" | "description"
  > & { description?: string; additivity?: Metric["additivity"] },
): Metric {
  const all = [...c.metrics, ...c.created];
  const hit = all.find(
    (m) =>
      m.type === spec.type &&
      (m.agg || null) === (spec.agg || null) &&
      (m.field || null) === (spec.field || null) &&
      (m.numerator || null) === (spec.numerator || null) &&
      (m.denominator || null) === (spec.denominator || null) &&
      (m.shareField || null) === (spec.shareField || null) &&
      (m.shareTop || null) === (spec.shareTop || null) &&
      sameFilters(m.filters, spec.filters),
  );
  if (hit) return hit;
  const m: Metric = {
    id: newId("met"),
    workspaceId: c.wsId,
    modelId: c.model.id,
    description: spec.description || spec.label,
    additivity:
      spec.additivity ||
      (spec.type === "simple" && (spec.agg === "sum" || spec.agg === "count")
        ? "additive"
        : "non_additive"),
    version: 1,
    certified: false,
    goodDirection: "neutral",
    ...spec,
    name: spec.name.startsWith("x_") ? spec.name : `x_${spec.name}`,
  };
  c.created.push(m);
  return m;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const plural = (s: string) =>
  /(ss|us|x|ch|sh)$/i.test(s)
    ? `${s}es`
    : /s$/i.test(s)
      ? s
      : /[^aeiou]y$/i.test(s)
        ? `${s.slice(0, -1)}ies`
        : `${s}s`;

function W(
  c: Ctx,
  type: WidgetType,
  title: string,
  metrics: Metric[],
  extra: Partial<Widget> = {},
  span: Widget["span"] = 2,
): Widget {
  return {
    id: newId("w"),
    type,
    title,
    modelId: c.model.id,
    metrics: metrics.map((m) => m.id),
    span,
    reason: DEFAULT_REASON[type],
    ...extra,
  };
}

const DEFAULT_REASON: Partial<Record<WidgetType, string>> = {
  funnel:
    "The field has an ordered set of stages, so a funnel shows how much reaches each one.",
  treemap:
    "Many values of one field: area shows each one's share of the total at a glance.",
  heatmap:
    "Two fields with many combinations: colour shows where the totals concentrate.",
  scatter:
    "Two measures that move together: each dot is one value of the field.",
  stacked: "A second field with few values splits every bar into its parts.",
  combo: "Bars for the amount, line for the running share or growth.",
  waterfall: "Shows how the parts build up to the total.",
};

function kpi(c: Ctx, m: Metric | undefined, title?: string): Widget | null {
  return m ? W(c, "kpi", title || m.label, [m], {}, 1) : null;
}

/** True when no group has a negative total (shares of a whole need that). */
function allPositive(c: Ctx, d: ExploreDim, m: Metric): boolean {
  try {
    const byId = Object.fromEntries(
      [...c.metrics, ...c.created].map((x) => [x.id, x]),
    );
    const q = runQuery(c.rows, c.model, byId, {
      modelId: c.model.id,
      metrics: [m.id],
      dimensions: [d.name],
      limit: 200,
    });
    return q.rows.every((r) => !(Number(r[m.id]) < 0));
  } catch {
    return true;
  }
}

/** True when the metric has a non-zero value for at least two values of the field (and they differ). */
function varies(c: Ctx, d: ExploreDim, m: Metric): boolean {
  try {
    const byId = Object.fromEntries(
      [...c.metrics, ...c.created].map((x) => [x.id, x]),
    );
    const q = runQuery(c.rows, c.model, byId, {
      modelId: c.model.id,
      metrics: [m.id],
      dimensions: [d.name],
      limit: 200,
    });
    const vals = q.rows
      .filter(
        (r) =>
          r[d.name] !== "(blank)" && Number(r[m.id]) !== 0 && r[m.id] != null,
      )
      .map((r) => Number(r[m.id]));
    return vals.length >= 2 && new Set(vals.map((v) => v.toFixed(6))).size >= 2;
  } catch {
    return true;
  }
}

/** Bar for a dimension: vertical for few values in natural order, horizontal ranked otherwise. */
function byDim(c: Ctx, d: ExploreDim, m: Metric, title?: string): Widget {
  const t = title || `${m.label} by ${d.label}`;
  if (d.order && d.card <= 16)
    return W(c, "bar", t, [m], {
      dimension: d.name,
      order: d.order,
      reason: `${d.label} in its natural order.`,
    });
  if (d.card <= 6 && m.type === "simple" && m.agg !== "avg")
    return W(c, "pie", t, [m], {
      dimension: d.name,
      reason: `${d.card} ${d.label} values: share of the whole.`,
    });
  const limit = Math.min(d.card, 15);
  return W(
    c,
    "hbar",
    d.card > limit ? `Top ${limit} ${d.label} by ${m.label}` : t,
    [m],
    { dimension: d.name, limit, reason: `Ranks ${d.card} ${d.label} values.` },
  );
}

function board(
  c: Ctx,
  key: string,
  name: string,
  description: string,
  widgets: (Widget | null)[],
  order: number,
): Dashboard | null {
  const ws = widgets.filter(Boolean) as Widget[];
  if (ws.filter((w) => w.type !== "kpi").length < 2 && ws.length < 4)
    return null;
  return {
    id: "",
    workspaceId: c.wsId,
    name,
    description,
    filters: [],
    widgets: pack(ws),
    updatedAt: new Date().toISOString(),
    createdBy: "template",
    key: `x_${c.model.name}_${key}`,
    area: c.area,
    order,
  };
}

/** KPI cards in rows of four; charts two to a row, wide charts (tables, heatmaps) full width. */
export function pack(ws: Widget[]): Widget[] {
  const kpis = ws.filter((w) => w.type === "kpi");
  const rest = ws.filter((w) => w.type !== "kpi");
  kpis.forEach((w, i) => {
    const left = kpis.length - Math.floor(i / 4) * 4;
    w.span = (
      left >= 4 ? 1 : left === 3 ? (i % 4 === 2 ? 2 : 1) : left === 2 ? 2 : 4
    ) as Widget["span"];
  });
  const wide = (w: Widget) =>
    w.type === "table" || w.type === "heatmap" || w.type === "waterfall";
  const half = rest.filter((w) => !wide(w));
  half.forEach(
    (w, i) => (w.span = i === half.length - 1 && half.length % 2 === 1 ? 4 : 2),
  );
  rest.filter(wide).forEach((w) => (w.span = 4));
  return [...kpis, ...half, ...rest.filter(wide)];
}

/** Pearson correlation of two columns over rows where both are numbers. */
export function correlation(
  rows: Row[],
  a: string,
  b: string,
): { r: number; n: number } {
  let n = 0,
    sx = 0,
    sy = 0,
    sxx = 0,
    syy = 0,
    sxy = 0;
  for (const row of rows) {
    const x = row[a],
      y = row[b];
    if (!finite(x) || !finite(y)) continue;
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
  }
  if (n < 8) return { r: 0, n };
  const cov = sxy - (sx * sy) / n;
  const vx = sxx - (sx * sx) / n;
  const vy = syy - (sy * sy) / n;
  return { r: vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0, n };
}

/** Concentration of a measure over a dimension's values: top-1/top-3 share, how many values make 80 %, HHI. */
export function concentration(
  rows: Row[],
  dim: string,
  value: (r: Row) => number | null,
): {
  total: number;
  top: { value: string; v: number }[];
  top1: number;
  top3: number;
  pareto80: number;
  count: number;
  hhi: number | null;
} | null {
  const by = new Map<string, number>();
  for (const r of rows) {
    const k = r[dim];
    const v = value(r);
    if (k == null || k === "" || v == null || !isFinite(v)) continue;
    by.set(String(k), (by.get(String(k)) || 0) + v);
  }
  const top = Array.from(by.entries())
    .map(([k, v]) => ({ value: k, v }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v);
  const total = top.reduce((a, b) => a + b.v, 0);
  if (!total || top.length < 2) return null;
  let run = 0;
  let pareto80 = top.length;
  for (let i = 0; i < top.length; i++) {
    run += top[i].v;
    if (run / total >= 0.8) {
      pareto80 = i + 1;
      break;
    }
  }
  return {
    total,
    top,
    top1: top[0].v / total,
    top3: top.slice(0, 3).reduce((a, b) => a + b.v, 0) / total,
    pareto80,
    count: top.length,
    hhi: hhi(top.map((x) => x.v)),
  };
}

/**
 * Pages for one model. `named` maps well-known metric names (open_pipeline, won_value, win_rate...)
 * from the business-area library when the model was recognised; generic models pass {}.
 */
export function explorePages(opts: {
  wsId: string;
  model: DataModel;
  rows: Row[];
  metrics: Metric[];
  area: string;
  noun: string;
  named: Record<string, Metric>;
  startOrder: number;
  maxPages?: number;
  /** The area's headline metric names, best first; the first money total leads the pages. */
  headline?: string[];
}): ExploreResult {
  const { model, rows, named } = opts;
  const c: Ctx = {
    wsId: opts.wsId,
    model,
    rows,
    metrics: opts.metrics.filter((m) => m.modelId === model.id),
    created: [],
    area: opts.area,
    noun: opts.noun,
  };
  const boards: Dashboard[] = [];
  if (rows.length < 2) return { boards, metrics: [] };
  const dims = profileDims(model, rows);
  const measures = profileMeasures(model, rows);
  const noun = opts.noun || "record";
  const nouns = plural(noun);
  let order = opts.startOrder;
  const add = (b: Dashboard | null) => b && boards.push(b);

  const count =
    named.deal_count ||
    ensure(c, {
      name: "records",
      label: plural(noun.replace(/^\w/, (x) => x.toUpperCase())),
      type: "simple",
      agg: "count",
      format: "integer",
      description: `Number of ${nouns}.`,
    });
  const sumOf = (m: ExploreMeasure) =>
    m.rate
      ? ensure(c, {
          name: `avg_${m.field}`,
          label: `Avg ${m.label}`,
          type: "simple",
          agg: "avg",
          field: m.field,
          format:
            /pct|percent|%|rate|probab|share|conversion|retention|margin/i.test(
              m.field + m.label,
            )
              ? "percent"
              : "number",
          description: `Average of ${m.label}.`,
        })
      : ensure(c, {
          name: `sum_${m.field}`,
          label: m.type === "money" ? `Total ${m.label}` : `Total ${m.label}`,
          type: "simple",
          agg: "sum",
          field: m.field,
          format:
            m.type === "money"
              ? "currency"
              : m.type === "integer"
                ? "integer"
                : "number",
          description: `Sum of ${m.label}.`,
        });
  const additive = measures.filter((m) => !m.rate);
  // The value measure the pages lead with: the library's headline value, else the best money/sum column.
  const headlineSum = (opts.headline || [])
    .map((n) => named[n])
    .find(
      (m) =>
        m && m.type === "simple" && m.agg === "sum" && m.format === "currency",
    );
  const moneyFirst = additive.find((m) => m.type === "money") || additive[0];
  const primary: Metric =
    named.deal_value || headlineSum || (moneyFirst ? sumOf(moneyFirst) : count);
  const primaryField = primary.field;
  const nextAdd = additive.find(
    (m) => m !== moneyFirst && m.field !== primary.field,
  );
  const second = named.open_pipeline || (nextAdd ? sumOf(nextAdd) : undefined);
  const share = (m: Metric, top: number, d: ExploreDim) =>
    ensure(c, {
      name: `top${top}_${d.name}_${m.name.replace(/^x_/, "")}`,
      label:
        `Top ${top === 1 ? "" : top + " "}${top === 1 ? d.label : plural(d.label)} share of ${m.label}`.replace(
          /\s+/g,
          " ",
        ),
      type: "share",
      numerator: m.id,
      shareField: d.name,
      shareTop: top,
      format: "percent",
      description: `Share of ${m.label} held by the top ${top} ${d.label} value${top === 1 ? "" : "s"} (concentration).`,
    });
  const shareOfTotal = (m: Metric) =>
    ensure(c, {
      name: `share_${m.name.replace(/^x_/, "")}`,
      label: `Share of ${m.label}`,
      type: "share",
      numerator: m.id,
      format: "percent",
      description: `Each group's part of the total ${m.label}.`,
    });
  const distinct = (d: ExploreDim) =>
    ensure(c, {
      name: `n_${d.name}`,
      label: plural(d.label),
      type: "simple",
      agg: "count_distinct",
      field: d.name,
      format: "integer",
      description: `Distinct ${d.label} values.`,
    });

  const outcome = dims.find((d) => d.kind === "outcome");
  // The pipeline's own stage column beats a coarser Status (Open/Won/Lost) that also reads like a stage.
  const stageRank = (d: ExploreDim) =>
    d.name === "stage"
      ? 0
      : /stage|phase|funnel|step|milestone/i.test(d.label)
        ? 1
        : 2;
  const stage = dims
    .filter((d) => d.kind === "stage" && d.name !== "stage_group")
    .sort((a, b) => stageRank(a) - stageRank(b) || b.card - a.card)[0];
  const owners = dims.filter((d) => d.kind === "owner" && d.card <= 60);
  const entities = dims.filter((d) => d.kind === "entity" && d.card >= 3);
  const reason = dims.find(
    (d) =>
      REASON_RE.test(`${d.name} ${d.label}`) &&
      d.kind !== "outcome" &&
      d.kind !== "stage",
  );

  // ---- 1. Stage / funnel
  if (stage) {
    const ws: (Widget | null)[] = [
      kpi(c, named.open_pipeline),
      kpi(c, named.weighted_pipeline),
      kpi(c, named.open_deals || count),
      kpi(c, named.avg_open_deal || named.avg_deal),
      W(
        c,
        "funnel",
        `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${stage.label}`,
        [count],
        {
          dimension: stage.name,
          order: (stage.order || []).filter(
            (v) =>
              !/\blost\b|dead|disqualif|declin|reject|cancel|not ?awarded|no ?go|dropped|abandon|hold/i.test(
                v,
              ),
          ),
          reason: `How many ${nouns} sit at each ${stage.label.toLowerCase()}.`,
        },
      ),
      byDim(c, stage, primary, `${primary.label} by ${stage.label}`),
      byDim(
        c,
        stage,
        count,
        `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${stage.label}`,
      ),
      named.weighted_pipeline
        ? byDim(c, stage, named.weighted_pipeline)
        : second
          ? byDim(c, stage, second)
          : null,
      outcome && stage.card * outcome.card <= 120
        ? W(
            c,
            "heatmap",
            `${primary.label}: ${stage.label} × ${outcome.label}`,
            [primary],
            {
              dimension: stage.name,
              series: outcome.name,
              reason: "Where value sits by stage and outcome.",
            },
          )
        : null,
      W(
        c,
        "table",
        `${stage.label} summary`,
        [
          count,
          primary,
          shareOfTotal(primary),
          ...(named.open_pipeline ? [named.open_pipeline] : []),
          ...(named.weighted_pipeline ? [named.weighted_pipeline] : []),
        ],
        {
          dimension: stage.name,
          order: stage.order,
          limit: 40,
          reason: `Count, value and share at every ${stage.label.toLowerCase()}.`,
        },
      ),
    ];
    add(
      board(
        c,
        "stages",
        `${c.area} by ${stage.label.toLowerCase()}`,
        `How many ${nouns} and how much value sit at each ${stage.label.toLowerCase()}, in pipeline order.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 2. Win / loss
  if (outcome && named.won_deals && named.win_rate) {
    const cuts = [
      ...owners,
      ...dims.filter((d) => d.kind === "category" || d.kind === "entity"),
    ]
      .filter((d) => d.card <= 30)
      .slice(0, 3);
    const ws: (Widget | null)[] = [
      kpi(c, named.won_value),
      kpi(c, named.won_deals),
      kpi(c, named.lost_value),
      kpi(c, named.lost_deals),
      kpi(c, named.win_rate),
      kpi(c, named.value_win_rate),
      kpi(c, named.closed_deals, "Total closed"),
      kpi(c, named.avg_won_deal),
      byDim(c, outcome, primary, `${primary.label} by ${outcome.label}`),
      byDim(
        c,
        outcome,
        count,
        `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${outcome.label}`,
      ),
      ...cuts.map((d) =>
        W(c, "hbar", `Win rate by ${d.label}`, [named.win_rate], {
          dimension: d.name,
          limit: 15,
          reason: `Won ÷ closed ${nouns} for every ${d.label}.`,
        }),
      ),
      reason && named.lost_value
        ? W(c, "hbar", `Lost value by ${reason.label}`, [named.lost_value], {
            dimension: reason.name,
            limit: 15,
            reason: "Why deals are lost, by value.",
          })
        : null,
      reason && named.lost_deals
        ? W(c, "hbar", `Lost ${nouns} by ${reason.label}`, [named.lost_deals], {
            dimension: reason.name,
            limit: 15,
            reason: "Why deals are lost, by count.",
          })
        : null,
      owners[0] && named.won_value
        ? W(
            c,
            "hbar",
            `Won value by ${owners[owners.length - 1].label}`,
            [named.won_value],
            { dimension: owners[owners.length - 1].name, limit: 15 },
          )
        : null,
    ];
    add(
      board(
        c,
        "winloss",
        "Win / loss analysis",
        `Won and lost ${nouns} by value and count, win rates by team and type${reason ? `, and why ${nouns} are lost` : ""}.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 3. People / owners
  if (owners.length) {
    const ws: (Widget | null)[] = [];
    for (const d of owners.slice(0, 4)) ws.push(kpi(c, distinct(d)));
    for (const d of owners.slice(0, 4)) {
      const m = named.open_pipeline || primary;
      ws.push(
        W(c, "hbar", `${m.label} by ${d.label}`, [m], {
          dimension: d.name,
          limit: 15,
        }),
      );
      if (named.won_value)
        ws.push(
          W(c, "hbar", `Won value by ${d.label}`, [named.won_value], {
            dimension: d.name,
            limit: 15,
          }),
        );
      else
        ws.push(
          W(
            c,
            "hbar",
            `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${d.label}`,
            [count],
            { dimension: d.name, limit: 15 },
          ),
        );
    }
    const first = owners[0];
    const cols = [
      count,
      primary,
      ...(named.open_pipeline ? [named.open_pipeline] : []),
      ...(named.weighted_pipeline ? [named.weighted_pipeline] : []),
      ...(named.won_value ? [named.won_value] : []),
      ...(named.win_rate ? [named.win_rate] : []),
    ].slice(0, 6);
    for (const d of owners.slice(0, 2))
      ws.push(
        W(c, "table", `${d.label} scorecard`, cols, {
          dimension: d.name,
          limit: 500,
        }),
      );
    add(
      board(
        c,
        "people",
        owners.length > 1 ? "Team performance" : `${first.label} performance`,
        `Every ${owners.map((d) => d.label).join(", ")}: value, ${nouns}${named.win_rate ? ", win rate" : ""} side by side.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 4. Concentration and dependency
  // Counterparties first (client, customer, payer, vendor…): that is where dependency risk lives.
  const party = (d: ExploreDim) =>
    PARTY_RE.test(`${d.name} ${d.label}`) &&
    !NOT_PARTY_RE.test(`${d.name} ${d.label}`)
      ? 0
      : 1;
  const concDims = entities
    .filter((d) => d.card >= 3)
    .slice()
    .sort((a, b) => party(a) - party(b) || b.score - a.score)
    .slice(0, 3);
  if (concDims.length && (primaryField || primary.type === "simple")) {
    const ws: (Widget | null)[] = [];
    const main = concDims[0];
    const base =
      named.open_pipeline && named.deal_value
        ? [named.deal_value, named.open_pipeline]
        : [primary];
    for (const m of base)
      ws.push(kpi(c, share(m, 1, main)), kpi(c, share(m, 3, main)));
    ws.push(kpi(c, distinct(main)));
    if (concDims[1]) ws.push(kpi(c, share(primary, 1, concDims[1])));
    for (const d of concDims) {
      ws.push(
        W(
          c,
          "combo",
          `${d.label}: ${primary.label} and cumulative share (Pareto)`,
          [primary],
          {
            dimension: d.name,
            limit: Math.min(30, d.card),
            pareto: true,
            reason: `How few ${d.label} values make up most of ${primary.label} (80/20).`,
          },
        ),
      );
      if (d === main && allPositive(c, d, primary))
        ws.push(
          W(c, "treemap", `${primary.label} by ${d.label}`, [primary], {
            dimension: d.name,
            limit: 40,
          }),
        );
    }
    if (named.open_pipeline)
      ws.push(
        W(c, "hbar", `Open pipeline by ${main.label}`, [named.open_pipeline], {
          dimension: main.name,
          limit: 15,
        }),
      );
    ws.push(
      W(
        c,
        "hbar",
        `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${main.label}`,
        [count],
        { dimension: main.name, limit: 15 },
      ),
    );
    ws.push(
      W(
        c,
        "table",
        `${main.label} concentration`,
        [
          primary,
          shareOfTotal(primary),
          count,
          ...(named.open_pipeline
            ? [named.open_pipeline, shareOfTotal(named.open_pipeline)]
            : []),
        ],
        {
          dimension: main.name,
          limit: 500,
          reason:
            "Value and share of the total for every value, largest first.",
        },
      ),
    );
    add(
      board(
        c,
        "concentration",
        `${main.label} concentration`,
        `How dependent the totals are on a few ${concDims.map((d) => plural(d.label).toLowerCase()).join(" and ")}: top-N share, Pareto and the long tail.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 5. Breakdowns: every remaining sensible dimension × the headline measures
  const used = new Set<string>(
    [
      stage?.name,
      outcome?.name,
      ...owners.slice(0, 4).map((d) => d.name),
      concDims[0]?.name,
    ].filter(Boolean) as string[],
  );
  const rest = dims.filter((d) => !used.has(d.name) && d.kind !== "month");
  const ratesM = measures
    .filter((m) => m.rate)
    .slice(0, 2)
    .map(sumOf);
  const per = 2;
  for (let i = 0; i < rest.length && i < 16; i += per) {
    const group = rest.slice(i, i + per);
    const ws: (Widget | null)[] = [];
    for (const d of group)
      ws.push(
        kpi(c, distinct(d)),
        kpi(c, share(primary, 1, d), `Top ${d.label} share`),
      );
    for (const d of group) {
      ws.push(byDim(c, d, primary));
      ws.push(
        byDim(
          c,
          d,
          count,
          `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${d.label}`,
        ),
      );
      if (second && second.id !== primary.id && varies(c, d, second))
        ws.push(byDim(c, d, second));
      if (named.win_rate && d.card <= 30 && varies(c, d, named.win_rate))
        ws.push(
          W(c, "hbar", `Win rate by ${d.label}`, [named.win_rate], {
            dimension: d.name,
            limit: 15,
          }),
        );
      else if (ratesM[0] && d.card <= 30 && varies(c, d, ratesM[0]))
        ws.push(
          W(c, "hbar", `${ratesM[0].label} by ${d.label}`, [ratesM[0]], {
            dimension: d.name,
            limit: 15,
          }),
        );
    }
    const lead = group[0];
    ws.push(
      W(
        c,
        "table",
        `${group.map((d) => d.label).join(" and ")}: comparison`,
        [
          count,
          primary,
          shareOfTotal(primary),
          ...(second ? [second] : []),
          ...ratesM.slice(0, 1),
        ],
        { dimension: lead.name, order: lead.order, limit: 500 },
      ),
    );
    add(
      board(
        c,
        `by_${group.map((d) => d.name).join("_")}`,
        `By ${group.map((d) => lower(d.label)).join(" & ")}`,
        `${primary.label}, ${nouns} and shares for every ${group.map((d) => d.label).join(" and every ")}.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 6. Cross comparisons: the strongest pairs as heatmaps / stacked bars
  const pairable = dims
    .filter((d) => d.card >= 2 && d.card <= 20 && d.kind !== "month")
    .slice(0, 6);
  const pairs: [ExploreDim, ExploreDim][] = [];
  for (let i = 0; i < pairable.length; i++)
    for (let j = i + 1; j < pairable.length; j++)
      pairs.push([pairable[i], pairable[j]]);
  pairs.sort((a, b) => b[0].score + b[1].score - (a[0].score + a[1].score));
  if (pairs.length) {
    const ws: Widget[] = [];
    for (const [a, b] of pairs.slice(0, 5)) {
      const [row, col] = a.card >= b.card ? [a, b] : [b, a];
      if (col.card <= 8)
        ws.push(
          W(
            c,
            "stacked",
            `${primary.label} by ${row.label} and ${col.label}`,
            [primary],
            {
              dimension: row.name,
              series: col.name,
              order: row.order,
              limit: 400,
            },
          ),
        );
      else
        ws.push(
          W(
            c,
            "heatmap",
            `${primary.label}: ${row.label} × ${col.label}`,
            [primary],
            { dimension: row.name, series: col.name },
          ),
        );
    }
    add(
      board(
        c,
        "cross",
        "Cross comparisons",
        `${primary.label} across pairs of fields, to see which combinations drive the totals.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 7. Trends over time (the model's date, plus any other date as a month breakdown)
  if (model.timeField) {
    const months = new Set(
      rows
        .map((r) => String(r[model.timeField!] || "").slice(0, 7))
        .filter(Boolean),
    );
    if (months.size >= 2) {
      const tl =
        model.fields.find((f) => f.name === model.timeField)?.label || "date";
      const ws: (Widget | null)[] = [
        W(c, "area", `${primary.label} per month (${tl})`, [primary], {
          dimension: T,
          timeGrain: "month",
          showTrend: months.size >= 4,
          showForecast: months.size >= 6,
        }),
        W(
          c,
          "bar",
          `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} per month (${tl})`,
          [count],
          { dimension: T, timeGrain: "month" },
        ),
        W(c, "combo", `${primary.label} per quarter with growth`, [primary], {
          dimension: T,
          timeGrain: "quarter",
        }),
      ];
      const split = dims.find(
        (d) =>
          (d.kind === "outcome" ||
            d.kind === "stage" ||
            d.kind === "category") &&
          d.card >= 2 &&
          d.card <= 8,
      );
      if (split)
        ws.push(
          W(
            c,
            "stacked",
            `${primary.label} per month by ${split.label}`,
            [primary],
            { dimension: T, series: split.name, timeGrain: "month" },
          ),
        );
      if (second)
        ws.push(
          W(c, "line", `${second.label} per month`, [second], {
            dimension: T,
            timeGrain: "month",
          }),
        );
      for (const d of dims.filter((d) => d.kind === "month").slice(0, 2))
        ws.push(
          W(
            c,
            "bar",
            `${plural(noun.replace(/^\w/, (x) => x.toUpperCase()))} by ${d.label}`,
            [count],
            { dimension: d.name, order: d.order, limit: 120 },
          ),
        );
      add(
        board(
          c,
          "trends",
          "Trends over time",
          `${primary.label} and ${nouns} month by month, with trend and forecast where there is enough history.`,
          ws,
          order++,
        ),
      );
    }
  }

  // ---- 8. Relationships between numeric columns
  const numeric = measures.slice(0, 8);
  const corr: { a: ExploreMeasure; b: ExploreMeasure; r: number }[] = [];
  for (let i = 0; i < numeric.length; i++)
    for (let j = i + 1; j < numeric.length; j++) {
      const k = correlation(rows, numeric[i].field, numeric[j].field);
      if (Math.abs(k.r) >= 0.3 && Math.abs(k.r) < 0.999)
        corr.push({ a: numeric[i], b: numeric[j], r: k.r });
    }
  const dotDim = entities[0] || dims.find((d) => d.card >= 5);
  if (corr.length && dotDim) {
    corr.sort((x, y) => Math.abs(y.r) - Math.abs(x.r));
    const ws = corr.slice(0, 4).map((x) =>
      W(
        c,
        "scatter",
        `${x.a.label} vs ${x.b.label} (r = ${x.r.toFixed(2)})`,
        [sumOf(x.a), sumOf(x.b)],
        {
          dimension: dotDim.name,
          limit: 300,
          reason: `Correlation ${x.r.toFixed(2)} across ${nouns}.`,
        },
      ),
    );
    add(
      board(
        c,
        "relationships",
        "Relationships",
        `Numeric columns that move together (|r| ≥ 0.3), one dot per ${dotDim.label}.`,
        ws,
        order++,
      ),
    );
  }

  // ---- 9. Detail: every column, every row (paged)
  const detailCols = model.fields
    .filter(
      (f) =>
        !INTERNAL.test(f.name) &&
        !/_month$/.test(f.name) &&
        f.name !== model.currencyField,
    )
    .map((f) => f.name)
    .slice(0, 24);
  if (detailCols.length) {
    const sortField =
      primaryField && detailCols.includes(primaryField)
        ? primaryField
        : undefined;
    add({
      id: "",
      workspaceId: c.wsId,
      name: `${noun.replace(/^\w/, (x) => x.toUpperCase())} detail`,
      description: `Every ${noun} with all its columns${sortField ? `, largest ${primary.label.toLowerCase()} first` : ""}. Filters and clicks on other pages narrow it.`,
      filters: [],
      widgets: [
        ...[count, primary, ...(second ? [second] : [])].map((m) =>
          W(c, "kpi", m.label, [m], {}, 1),
        ),
        W(
          c,
          "table",
          `All ${nouns}`,
          [count],
          {
            columns: detailCols,
            limit: 500,
            ...(sortField
              ? { sortBy: { by: sortField, dir: "desc" as const } }
              : {}),
            reason: "Row-level detail with every column.",
          },
          4,
        ),
      ].map((w, i, a) =>
        w.type === "kpi"
          ? {
              ...w,
              span: (a.filter((x) => x.type === "kpi").length === 3 && i === 2
                ? 2
                : 1) as Widget["span"],
            }
          : w,
      ),
      updatedAt: new Date().toISOString(),
      createdBy: "template",
      key: `x_${model.name}_detail`,
      area: c.area,
      order: 90,
    });
  }

  // Over the page budget: keep the core pages (stages, win/loss, team, concentration, trends,
  // detail) and the strongest breakdowns; drop cross comparisons and relationships first.
  const max = opts.maxPages ?? 14;
  if (boards.length <= max) return { boards, metrics: c.created };
  const rank = (b: Dashboard) => {
    const k = String(b.key).replace(`x_${model.name}_`, "");
    if (/^(stages|winloss|people|concentration|detail)$/.test(k)) return 0;
    if (k === "trends") return 1;
    if (k.startsWith("by_")) return 2 + boards.indexOf(b) / 100;
    if (k === "cross") return 3;
    return 4;
  };
  const keep = new Set(
    boards
      .slice()
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, max),
  );
  return { boards: boards.filter((b) => keep.has(b)), metrics: c.created };
}

/** Findings text for concentration: who the totals depend on. */
export function concentrationFacts(
  model: DataModel,
  rows: Row[],
  valueField: string | undefined,
  label: string,
): { dim: ExploreDim; stats: NonNullable<ReturnType<typeof concentration>> }[] {
  const isParty = (d: ExploreDim) =>
    PARTY_RE.test(`${d.name} ${d.label}`) &&
    !NOT_PARTY_RE.test(`${d.name} ${d.label}`);
  // Clients, customers and vendors first: that is the dependency people ask about.
  const dims = profileDims(model, rows)
    .filter((d) => d.kind === "entity" || d.kind === "owner")
    .sort(
      (a, b) => Number(isParty(b)) - Number(isParty(a)) || b.score - a.score,
    );
  const out: {
    dim: ExploreDim;
    stats: NonNullable<ReturnType<typeof concentration>>;
  }[] = [];
  for (const d of dims.slice(0, 5)) {
    const st = concentration(rows, d.name, (r) =>
      valueField ? (finite(r[valueField]) ? r[valueField] : null) : 1,
    );
    if (st && st.count >= 3) out.push({ dim: d, stats: st });
  }
  void label;
  void pct;
  return out;
}
