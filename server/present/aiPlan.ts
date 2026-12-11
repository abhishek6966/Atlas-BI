// AI-assisted planning. An AI model (when a key is connected) acts as a planner, never a calculator:
//   - it reads column profiles and a few masked sample rows (never the full data),
//   - it proposes column meanings, synonyms, relationships, extra KPIs, pages and wording,
//   - the engine validates every suggestion against the real semantic model, drops what does not
//     match, applies the rest, and computes every number itself on all rows.
// Without a key (or when the call fails or times out) none of this runs and the built-in analysis
// is complete on its own.
import type {
  Dashboard,
  DataModel,
  Finding,
  Metric,
  Widget,
  Workspace,
} from "@shared/schema";
import { TIME_DIM, runKpi, runQuery } from "@shared/engine";
import { del, get, list, newId, put, putRows } from "../db";
import { modelRows } from "../etl";
import { AiUnavailable, getAssignments, parseJsonLoose, runTask } from "../ai";
import { buildCatalog, resolveField, resolveValue, type Cat } from "./ask";

type Row = Record<string, any>;
export type PlanLlm = (
  system: string,
  user: string,
) => Promise<{ text: string; provider: string; model: string }>;

/** Test hook: when set, it stands in for the connected AI provider. */
export const aiPlanHooks: { llm?: PlanLlm } = {};

const PLAN_MS = () => Number(process.env.ATLAS_AI_PLAN_TIMEOUT_MS) || 60_000;
const NARR_MS = () =>
  Number(process.env.ATLAS_AI_NARRATIVE_TIMEOUT_MS) || 40_000;

export function aiAvailable(ws: Workspace): boolean {
  if (aiPlanHooks.llm) return true;
  return getAssignments(ws).some(
    (a) =>
      (a.task === "dashboard_generation" || a.task === "insights") &&
      !!a.connectionId &&
      !!a.modelId,
  );
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>(
      (_, rej) =>
        (t = setTimeout(
          () =>
            rej(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)),
          ms,
        )),
    ),
  ]).finally(() => clearTimeout(t));
}

/** Output budget for the analysis plan: big enough that a full plan is never cut off mid-JSON. */
export const PLAN_TOKENS = 8192;
export const COMPACT_RETRY =
  "Your previous reply was not valid JSON. Reply again with compact, valid JSON only: no markdown, no comments, no trailing commas, short strings, and at most 8 items in any list.";

async function callAi(
  ws: Workspace,
  task: "dashboard_generation" | "insights",
  system: string,
  user: string,
  maxTokens: number,
  ms: number,
  what: string,
) {
  const call: PlanLlm =
    aiPlanHooks.llm ||
    (async (s, u) => {
      const r = await runTask(ws, task, s, u, { json: true, maxTokens });
      return { text: r.text, provider: r.provider, model: r.model };
    });
  return withTimeout(call(system, user), ms, what);
}

// ------------------------------------------------------------------ what the AI is allowed to see

const mask = (v: unknown) =>
  String(v ?? "")
    .replace(/[\w.+-]+@([\w-]+\.)+\w+/g, "***@***")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "#########")
    .slice(0, 40);

/** Column profiles and at most a handful of masked sample rows per table. */
export function profilesForAi(ws: Workspace, cats: Cat[]) {
  const full = ws.aiPolicy !== "schema_only";
  return cats.map((c) => {
    const rows = c.rows;
    const fields = c.model.fields
      .filter((f) => !/^(is_|_)/.test(f.name))
      .map((f) => {
        const vals = rows
          .map((r) => r[f.name])
          .filter((v) => v != null && v !== "");
        const out: Record<string, unknown> = {
          name: f.name,
          label: f.label,
          type: f.type,
          role: f.role,
          rawColumn: c.rawNames[f.name]?.[0],
          nullRate: rows.length
            ? +(1 - vals.length / rows.length).toFixed(3)
            : 0,
        };
        if (f.type === "string") {
          const counts = new Map<string, number>();
          for (const v of vals)
            counts.set(String(v), (counts.get(String(v)) || 0) + 1);
          out.distinct = counts.size;
          if (full && (counts.size <= 40 || counts.size < vals.length * 0.8))
            out.topValues = Array.from(counts)
              .sort((a, b) => b[1] - a[1])
              .slice(0, counts.size <= 40 ? 40 : 8)
              .map(([v, n]) => ({ v: mask(v), n }));
        } else if (f.type === "date") {
          const s = vals.map(String).sort();
          out.min = s[0];
          out.max = s[s.length - 1];
        } else {
          const nums = vals.map(Number).filter((n) => isFinite(n));
          if (nums.length)
            out.stats = {
              min: Math.min(...nums),
              max: Math.max(...nums),
              mean: +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2),
            };
        }
        return out;
      });
    return {
      model: c.model.id,
      label: c.model.label,
      domain: c.model.domain,
      rows: rows.length,
      fields,
      ...(full
        ? {
            sampleRows: rows.slice(0, 5).map((r) =>
              Object.fromEntries(
                c.model.fields
                  .filter((f) => !/^(is_|_)/.test(f.name))
                  .slice(0, 24)
                  .map((f) => [f.name, mask(r[f.name])]),
              ),
            ),
          }
        : {}),
    };
  });
}

// ------------------------------------------------------------------ the plan and its validation

export interface ValidKpi {
  modelId: string;
  label: string;
  agg: "sum" | "avg" | "count" | "count_distinct" | "min" | "max" | "median";
  field?: string;
  filters: {
    field: string;
    op: "eq" | "neq" | "in" | "nin" | "gt" | "gte" | "lt" | "lte";
    value: any;
  }[];
  format: Metric["format"];
  why: string;
}
export interface ValidPage {
  modelId: string;
  title: string;
  dimension: string;
  kpi: ValidKpi;
  chart: "bar" | "hbar" | "line" | "pie";
  why: string;
}
export interface ValidPlan {
  domain?: string;
  summary?: string;
  columns: {
    modelId: string;
    field: string;
    label?: string;
    description?: string;
    role?: "dimension" | "measure";
  }[];
  synonyms: {
    modelId: string;
    field: string;
    canonical: string;
    variants: string[];
  }[];
  relationships: {
    fromModel: string;
    fromField: string;
    toModel: string;
    toField: string;
    matched: number;
    distinct: number;
    rate: number;
    why: string;
  }[];
  kpis: ValidKpi[];
  pages: ValidPage[];
  priorities: string[];
  dropped: string[];
}

const AGGS: Record<string, ValidKpi["agg"]> = {
  sum: "sum",
  total: "sum",
  avg: "avg",
  average: "avg",
  mean: "avg",
  count: "count",
  rows: "count",
  distinct: "count_distinct",
  count_distinct: "count_distinct",
  unique: "count_distinct",
  min: "min",
  max: "max",
  median: "median",
};
const OPS = new Set(["eq", "neq", "in", "nin", "gt", "gte", "lt", "lte"]);
const clean = (s: unknown, n = 80) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
const compact = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const digits = (s: string) => (s.match(/\d+/g) || []).join(",");

function pickCat(cats: Cat[], ref: unknown): Cat | undefined {
  const r = String(ref ?? "");
  return (
    cats.find((c) => c.model.id === r) ||
    cats.find(
      (c) =>
        compact(c.model.label) === compact(r) ||
        compact(c.model.name) === compact(r),
    ) ||
    (cats.length === 1 ? cats[0] : undefined)
  );
}

/** Keep only what is true of this data. Everything else is listed in `dropped` and never used. */
export function validatePlan(cats: Cat[], raw: any): ValidPlan {
  const out: ValidPlan = {
    columns: [],
    synonyms: [],
    relationships: [],
    kpis: [],
    pages: [],
    priorities: [],
    dropped: [],
  };
  if (!raw || typeof raw !== "object") {
    out.dropped.push("The AI answer was not a JSON object.");
    return out;
  }
  const drop = (m: string) => out.dropped.length < 60 && out.dropped.push(m);
  if (raw.domain) out.domain = clean(raw.domain, 60);
  if (raw.business_summary || raw.summary)
    out.summary = clean(raw.business_summary || raw.summary, 400);
  out.priorities = (Array.isArray(raw.priorities) ? raw.priorities : [])
    .map((p: unknown) => clean(p, 200))
    .filter(Boolean)
    .slice(0, 8);

  const fieldOf = (c: Cat, ref: unknown, kind: "dim" | "measure" | "any") => {
    const exact = c.model.fields.find((f) => f.name === ref || f.label === ref);
    const f = exact?.name || resolveField(c, String(ref ?? ""), kind);
    if (!f || f === TIME_DIM) return null;
    if (kind === "dim" && !c.dims.some((d) => d.field === f)) return null;
    if (kind === "measure" && !c.measures.some((m) => m.field === f))
      return null;
    return f;
  };

  for (const x of Array.isArray(raw.columns) ? raw.columns : []) {
    const c = pickCat(cats, x?.model);
    const f = c && fieldOf(c, x?.column, "any");
    if (!c || !f) {
      drop(`column “${clean(x?.column, 40)}” does not exist`);
      continue;
    }
    const mf = c.model.fields.find((q) => q.name === f)!;
    const label = clean(x.label, 40);
    const role =
      x.role === "measure" || x.role === "dimension" ? x.role : undefined;
    const roleOk =
      role === "measure"
        ? (mf.type === "number" ||
            mf.type === "money" ||
            mf.type === "integer") &&
          mf.role === "attribute"
        : role === "dimension"
          ? mf.type === "string" && mf.role === "attribute"
          : false;
    out.columns.push({
      modelId: c.model.id,
      field: f,
      label:
        label &&
        label.length >= 2 &&
        !c.model.fields.some(
          (q) => q.name !== f && q.label.toLowerCase() === label.toLowerCase(),
        )
          ? label
          : undefined,
      description: clean(x.meaning, 160) || undefined,
      role: roleOk ? role : undefined,
    });
  }

  for (const x of Array.isArray(raw.synonyms) ? raw.synonyms : []) {
    const c = pickCat(cats, x?.model);
    const f = c && fieldOf(c, x?.column, "dim");
    const d = c && f ? c.dims.find((q) => q.field === f) : undefined;
    if (!c || !f || !d) {
      drop(
        `synonyms for column “${clean(x?.column, 40)}” (no such category column)`,
      );
      continue;
    }
    const byCompact = new Map<string, string>(
      d.values.map((v) => [compact(v.v), v.v] as [string, string]),
    );
    const listed: unknown[] = [
      ...(Array.isArray(x.variants) ? x.variants : []),
      ...(x.canonical ? [x.canonical] : []),
    ];
    const real: string[] = [];
    for (const v of listed) {
      const hit = byCompact.get(compact(v));
      if (hit) real.push(hit);
    }
    const uniq = Array.from(new Set(real));
    if (uniq.length < 2) {
      drop(
        `synonyms in “${d.label}”: fewer than two of the listed values exist`,
      );
      continue;
    }
    if (new Set(uniq.map((v) => digits(v))).size > 1) {
      drop(
        `synonyms in “${d.label}”: ${uniq.join(" / ")} differ by a number, kept separate`,
      );
      continue;
    }
    const counts = new Map(
      d.values.map((v) => [v.v, c.rows.filter((r) => r[f] === v.v).length]),
    );
    const canon =
      byCompact.get(compact(x.canonical)) ||
      uniq.sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0))[0];
    out.synonyms.push({
      modelId: c.model.id,
      field: f,
      canonical: canon,
      variants: uniq.filter((v) => v !== canon),
    });
  }

  const kpiOf = (x: any, defaultCat?: Cat): ValidKpi | null => {
    const c = pickCat(cats, x?.model) || defaultCat;
    if (!c) return null;
    const agg = AGGS[String(x?.agg || "").toLowerCase()];
    if (!agg) return null;
    let field: string | undefined;
    if (agg === "count") field = undefined;
    else if (agg === "count_distinct") {
      const f = fieldOf(c, x?.field, "any");
      if (!f) return null;
      field = f;
    } else {
      const f = fieldOf(c, x?.field, "measure");
      if (!f) return null;
      field = f;
    }
    const filters: ValidKpi["filters"] = [];
    for (const fl of Array.isArray(x?.filters) ? x.filters : []) {
      const ff = fieldOf(c, fl?.field, "any");
      if (!ff) return null;
      const op = OPS.has(fl?.op)
        ? fl.op
        : Array.isArray(fl?.value)
          ? "in"
          : "eq";
      const isDim = c.dims.some((d) => d.field === ff);
      let value = fl?.value;
      if (isDim) {
        const exact = (v: any): string | null => {
          const d = c.dims.find((q) => q.field === ff)!;
          const m = d.values.find((q) => compact(q.v) === compact(v));
          return (
            m?.v ??
            (resolveValue(c, ff, v) &&
            compact(resolveValue(c, ff, v)) === compact(v)
              ? resolveValue(c, ff, v)
              : null)
          );
        };
        value = Array.isArray(value)
          ? value.map(exact).filter(Boolean)
          : exact(value);
        if (value == null || (Array.isArray(value) && !value.length))
          return null;
      } else if (!(
        typeof value === "number" ||
        (typeof value === "string" &&
          value.trim() !== "" &&
          isFinite(Number(value)))
      ))
        return null;
      else value = Number(value);
      filters.push({ field: ff, op, value });
    }
    const mf = field ? c.model.fields.find((q) => q.name === field) : undefined;
    const rateish = mf && c.measures.find((m) => m.field === field)?.rate;
    const fmt: Metric["format"] =
      agg === "count" || agg === "count_distinct"
        ? "integer"
        : mf?.type === "money"
          ? "currency"
          : rateish
            ? "percent"
            : mf?.type === "integer"
              ? "integer"
              : "number";
    const label = clean(x?.label, 60);
    if (label.length < 3) return null;
    return {
      modelId: c.model.id,
      label,
      agg,
      field,
      filters,
      format: fmt,
      why: clean(x?.why, 200),
    };
  };

  const seen = new Set<string>();
  for (const x of Array.isArray(raw.kpis) ? raw.kpis : []) {
    const k = kpiOf(x);
    if (!k) {
      drop(
        `KPI “${clean(x?.label, 50)}” refers to a column or value that does not exist`,
      );
      continue;
    }
    const key = `${k.modelId}|${k.agg}|${k.field}|${JSON.stringify(k.filters)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.kpis.push(k);
  }

  for (const x of Array.isArray(raw.pages) ? raw.pages : []) {
    const c = pickCat(cats, x?.model);
    if (!c) {
      drop(`page “${clean(x?.title, 50)}” names an unknown table`);
      continue;
    }
    const wantsTime =
      x?.dimension === TIME_DIM ||
      /^(__time|time|date|month|period)$/i.test(String(x?.dimension || ""));
    const dim = wantsTime
      ? c.model.timeField
        ? TIME_DIM
        : null
      : fieldOf(c, x?.dimension, "dim");
    const kpi = kpiOf(
      {
        ...(x?.measure && typeof x.measure === "object"
          ? x.measure
          : { agg: x?.agg, field: x?.field, filters: x?.filters }),
        label: x?.measure?.label || x?.title,
        model: c.model.id,
      },
      c,
    );
    if (!dim || !kpi) {
      drop(
        `page “${clean(x?.title, 50)}” uses a column or measure that does not exist`,
      );
      continue;
    }
    if (dim !== TIME_DIM) {
      const card = c.dims.find((d) => d.field === dim)!.card;
      if (card < 2 || card > 60) {
        drop(
          `page “${clean(x?.title, 50)}”: ${card} distinct values do not make a readable chart`,
        );
        continue;
      }
    }
    const chart =
      dim === TIME_DIM
        ? "line"
        : x?.chart === "pie"
          ? "pie"
          : x?.chart === "bar"
            ? "bar"
            : "hbar";
    out.pages.push({
      modelId: c.model.id,
      title: clean(x?.title, 70) || `${kpi.label} by ${dim}`,
      dimension: dim,
      kpi,
      chart,
      why: clean(x?.why, 200),
    });
  }
  out.pages = out.pages.slice(0, 6);
  out.kpis = out.kpis.slice(0, 10);

  for (const x of Array.isArray(raw.relationships) ? raw.relationships : []) {
    const a = pickCat(cats, x?.from?.model);
    const b = pickCat(cats, x?.to?.model);
    const fa = a && fieldOf(a, x?.from?.column, "dim");
    const fb = b && fieldOf(b, x?.to?.column, "dim");
    if (!a || !b || !fa || !fb || (a === b && fa === fb)) {
      drop("a suggested relationship names a column that does not exist");
      continue;
    }
    const A = new Set(a.rows.map((r) => compact(r[fa])).filter(Boolean));
    const B = new Set(b.rows.map((r) => compact(r[fb])).filter(Boolean));
    let matched = 0;
    for (const k of Array.from(A)) if (B.has(k)) matched++;
    const rate = A.size ? matched / Math.min(A.size, B.size) : 0;
    if (matched < 3 || rate < 0.3) {
      drop(
        `relationship ${a.model.label}.${fa} → ${b.model.label}.${fb}: only ${matched} shared values, not a real link`,
      );
      continue;
    }
    out.relationships.push({
      fromModel: a.model.id,
      fromField: fa,
      toModel: b.model.id,
      toField: fb,
      matched,
      distinct: Math.min(A.size, B.size),
      rate,
      why: clean(x?.why, 160),
    });
  }
  return out;
}

// ------------------------------------------------------------------ applying a validated plan

export interface AppliedPlan {
  via: string;
  plan: ValidPlan;
  summary: string;
  boardWidgets: Widget[];
  metrics: Metric[];
  notes: string[];
  facts: string[];
  merged: { model: string; field: string; groups: string[] }[];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40);

function describeKpi(c: Cat, k: ValidKpi) {
  const lab = (f?: string) =>
    c.model.fields.find((x) => x.name === f)?.label || f || "";
  const flt = k.filters
    .map(
      (f) =>
        `${lab(f.field)} ${f.op === "eq" ? "=" : f.op === "neq" ? "≠" : f.op === "in" ? "in" : f.op === "nin" ? "not in" : f.op} ${Array.isArray(f.value) ? f.value.join("/") : f.value}`,
    )
    .join(", ");
  const a =
    k.agg === "count"
      ? "Count of rows"
      : k.agg === "count_distinct"
        ? `Distinct ${lab(k.field)}`
        : `${k.agg} of ${lab(k.field)}`;
  return `${a}${flt ? ` where ${flt}` : ""}`;
}

export function applyPlan(
  ws: Workspace,
  cats: Cat[],
  plan: ValidPlan,
  via: string,
): AppliedPlan {
  const notes: string[] = [];
  const merged: AppliedPlan["merged"] = [];
  const byId = new Map(cats.map((c) => [c.model.id, c]));

  // 1. Synonym groups → one spelling in the cleaned rows (the originals stay in the source files).
  const touched = new Set<string>();
  for (const s of plan.synonyms) {
    const c = byId.get(s.modelId);
    if (!c) continue;
    const map = new Map(s.variants.map((v) => [v, s.canonical]));
    let n = 0;
    for (const r of c.rows) {
      const to = map.get(r[s.field]);
      if (to) {
        r[s.field] = to;
        n++;
      }
    }
    if (n) {
      touched.add(c.model.id);
      merged.push({
        model: c.model.label,
        field: c.model.fields.find((f) => f.name === s.field)?.label || s.field,
        groups: [
          `${[...s.variants, s.canonical].join(" = ")} → ${s.canonical} (${n} rows)`,
        ],
      });
    }
  }
  for (const id of Array.from(touched))
    putRows(`model:${id}`, byId.get(id)!.rows);

  // 2. Better labels, descriptions and roles for columns.
  const changed = new Set<string>();
  for (const x of plan.columns) {
    const m = get<DataModel>("model", x.modelId, ws.id);
    const f = m?.fields.find((q) => q.name === x.field);
    if (!m || !f) continue;
    let did = false;
    if (x.label && x.label !== f.label) {
      f.label = x.label;
      did = true;
    }
    if (x.description && !f.description) {
      f.description = x.description;
      did = true;
    }
    if (x.role && f.role === "attribute") {
      f.role = x.role;
      did = true;
    }
    if (did) {
      put("model", ws.id, m);
      changed.add(m.id);
    }
  }
  if (changed.size)
    notes.push(
      `${plan.columns.length} column meanings reviewed, ${changed.size} model${changed.size === 1 ? "" : "s"} updated`,
    );

  // 3. KPIs → governed metrics computed by the engine; a KPI that is empty on this data is dropped.
  const metrics: Metric[] = [];
  const facts: string[] = [];
  const metricFor = (k: ValidKpi, c: Cat): Metric => {
    const m: Metric = {
      id: newId("met"),
      workspaceId: ws.id,
      modelId: k.modelId,
      name: `ai_${slug(k.label)}`,
      label: k.label,
      type: "simple",
      agg: k.agg,
      field: k.field,
      filters: k.filters.length ? (k.filters as Metric["filters"]) : undefined,
      format: k.format,
      description: `${describeKpi(c, k)}. Suggested by AI, calculated by the engine.`,
      additivity: "non_additive",
      version: 1,
      certified: false,
      goodDirection: "neutral",
    };
    return m;
  };
  const made = new Map<string, Metric>();
  const make = (k: ValidKpi): Metric | null => {
    const c = byId.get(k.modelId);
    if (!c) return null;
    const key = `${k.modelId}|${k.agg}|${k.field}|${JSON.stringify(k.filters)}`;
    if (made.has(key)) return made.get(key)!;
    const m = metricFor(k, c);
    const mm: Record<string, Metric> = { [m.id]: m };
    let v: number | null = null;
    try {
      v = runKpi(c.rows, c.model, mm, m.id, m.filters, undefined).value as
        number | null;
    } catch {
      v = null;
    }
    if (v == null || !isFinite(v as number)) {
      plan.dropped.push(`KPI “${k.label}” has no value on this data`);
      return null;
    }
    put("metric", ws.id, m);
    metrics.push(m);
    made.set(key, m);
    const shown =
      m.format === "percent"
        ? `${((v as number) * 100).toFixed(1)}%`
        : Number.isInteger(v)
          ? Math.round(v as number).toLocaleString("en-US")
          : (v as number).toLocaleString("en-US", { maximumFractionDigits: 2 });
    facts.push(
      `${k.label}: ${shown} (${describeKpi(c, k)}; ${c.rows.length.toLocaleString("en-US")} rows in ${c.model.label})`,
    );
    return m;
  };

  const widgets: Widget[] = [];
  for (const k of plan.kpis) {
    const m = make(k);
    if (m)
      widgets.push({
        id: newId("w"),
        type: "kpi",
        title: k.label,
        modelId: k.modelId,
        metrics: [m.id],
        span: 1,
        reason: k.why || "Suggested by AI as important for this business.",
      });
  }
  for (const p of plan.pages) {
    const m = make(p.kpi);
    const c = byId.get(p.modelId);
    if (!m || !c) continue;
    widgets.push({
      id: newId("w"),
      type: p.chart,
      title: p.title,
      modelId: p.modelId,
      metrics: [m.id],
      dimension: p.dimension,
      timeGrain: p.dimension === TIME_DIM ? "month" : undefined,
      limit: p.dimension === TIME_DIM ? undefined : 12,
      span: 2,
      reason: p.why || "Suggested by AI as a useful comparison.",
    });
    // facts for the narrative: the engine's own top values for this comparison
    try {
      const r = runQuery(
        c.rows,
        c.model,
        { [m.id]: m },
        {
          modelId: p.modelId,
          metrics: [m.id],
          dimensions: [p.dimension],
          timeGrain: p.dimension === TIME_DIM ? "month" : undefined,
          sort:
            p.dimension === TIME_DIM ? undefined : { by: m.id, dir: "desc" },
          limit: 5,
        },
      );
      const total = runKpi(
        c.rows,
        c.model,
        { [m.id]: m },
        m.id,
        m.filters,
        undefined,
      ).value as number | null;
      const top = r.rows.slice(0, 3).map((row) => {
        const v = row[m.id] as number | null;
        const pct =
          m.agg === "sum" && total && v != null
            ? ` (${((v / total) * 100).toFixed(1)}% of the total)`
            : "";
        return `${row[p.dimension]}: ${v == null ? "—" : Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 })}${pct}`;
      });
      if (p.dimension !== TIME_DIM && top.length)
        facts.push(
          `${p.kpi.label} by ${c.model.fields.find((f) => f.name === p.dimension)?.label || p.dimension}, highest first: ${top.join("; ")}`,
        );
    } catch {
      /* the chart still renders; only the narrative fact is skipped */
    }
  }
  if (merged.length)
    notes.push(
      `${merged.length} synonym group${merged.length === 1 ? "" : "s"} merged`,
    );
  if (metrics.length)
    notes.push(`${metrics.length} extra KPI${metrics.length === 1 ? "" : "s"}`);
  if (plan.relationships.length)
    notes.push(
      `${plan.relationships.length} relationship${plan.relationships.length === 1 ? "" : "s"} verified`,
    );
  return {
    via,
    plan,
    summary: plan.summary || "",
    boardWidgets: widgets,
    metrics,
    notes,
    facts,
    merged,
  };
}

// ------------------------------------------------------------------ the AI call

const SYSTEM =
  "You are a senior BI analyst PLANNING an analysis of a company's uploaded tables. You see column profiles and a few masked sample rows, never the full data. " +
  "You do not calculate anything: a deterministic engine computes every number on all rows. Use only the table ids (model), column names and category values that appear in the input, exactly as written. " +
  "Say what each column means, which category values are the same thing written differently, how tables relate, which extra KPIs and comparisons matter for THIS business and why. " +
  "Suggestions that do not match the real columns or values are discarded. Answer with compact, valid JSON only (no markdown, no comments, keep lists short).";

const SCHEMA =
  '{"domain":"what kind of business/data this is","business_summary":"1-2 sentences",' +
  '"columns":[{"model":"table id","column":"column name","label":"clear business label","role":"dimension|measure","meaning":"what it holds"}],' +
  '"synonyms":[{"model":"table id","column":"category column","canonical":"preferred value","variants":["same thing written differently, values that exist in the column"]}],' +
  '"relationships":[{"from":{"model":"id","column":"col"},"to":{"model":"id","column":"col"},"why":"..."}],' +
  '"kpis":[{"label":"KPI name","model":"table id","agg":"sum|avg|count|distinct|min|max|median","field":"column (not for count)","filters":[{"field":"column","op":"eq|neq|in|nin|gt|gte|lt|lte","value":"an existing value or number"}],"why":"why it matters"}],' +
  '"pages":[{"title":"chart title","model":"table id","dimension":"category column or __time","measure":{"label":"...","agg":"sum|avg|count|distinct","field":"column","filters":[]},"chart":"bar|hbar|line|pie","why":"..."}],' +
  '"priorities":["what matters most for this business, one line each"]}';

export interface AiPlanOutcome {
  status: "applied" | "skipped" | "failed";
  note: string;
  applied?: AppliedPlan;
}

export async function runAiPlanning(
  ws: Workspace,
  models: DataModel[],
  metrics: Metric[],
): Promise<AiPlanOutcome> {
  if (!aiAvailable(ws))
    return {
      status: "skipped",
      note: "No AI key connected: the built-in analysis is used (it is complete without AI).",
    };
  for (const m of list<Metric>("metric", ws.id))
    if (m.name.startsWith("ai_")) del("metric", m.id, ws.id);
  metrics = metrics.filter((m) => !m.name.startsWith("ai_"));
  const cats = buildCatalog(ws, models, metrics).filter(
    (c) => c.model.domain !== "data_health",
  );
  if (!cats.length) return { status: "skipped", note: "Nothing to plan yet." };
  try {
    const profiles = profilesForAi(ws, cats);
    const user = JSON.stringify({
      company: ws.company || ws.name,
      industry: ws.industry,
      question: ws.goal || "(none given: find what matters most)",
      tables: profiles,
      output: SCHEMA,
    });
    let r = await callAi(
      ws,
      "dashboard_generation",
      SYSTEM,
      user,
      PLAN_TOKENS,
      PLAN_MS(),
      "AI planning",
    );
    let parsed: any;
    try {
      parsed = parseJsonLoose(r.text);
    } catch {
      // One lightweight retry asking for compact, valid JSON (a long reply was cut off or malformed).
      r = await callAi(
        ws,
        "dashboard_generation",
        `${SYSTEM} ${COMPACT_RETRY}`,
        user,
        PLAN_TOKENS,
        PLAN_MS(),
        "AI planning",
      );
      parsed = parseJsonLoose(r.text);
    }
    const plan = validatePlan(cats, parsed);
    const applied = applyPlan(ws, cats, plan, `${r.provider} · ${r.model}`);
    const bits = [...applied.notes];
    if (plan.dropped.length)
      bits.push(
        `${plan.dropped.length} suggestion${plan.dropped.length === 1 ? "" : "s"} did not match your data and were dropped`,
      );
    return {
      status: "applied",
      note: `AI planned with ${applied.via}${bits.length ? ": " + bits.join(" · ") : ""}`,
      applied,
    };
  } catch (e: any) {
    return {
      status: "failed",
      note:
        e instanceof AiUnavailable
          ? e.message
          : `AI planning failed (${e.message}); the built-in analysis was used.`,
    };
  }
}

// ------------------------------------------------------------------ the page, the narrative, the findings

export function aiBoard(
  ws: Workspace,
  a: AppliedPlan,
  pack: (w: Widget[]) => Widget[],
): Dashboard | null {
  if (!a.boardWidgets.length) return null;
  return {
    id: "",
    workspaceId: ws.id,
    name: `What matters for ${ws.company || ws.name}`,
    description:
      a.summary ||
      "KPIs and comparisons an AI planner judged important for this business, checked against your data and calculated by the engine.",
    filters: [],
    widgets: pack(a.boardWidgets),
    updatedAt: new Date().toISOString(),
    createdBy: "template",
    key: "ai_focus",
    area: "AI-suggested",
    order: 1,
  } as Dashboard;
}

/** Numbers that appear in the engine's facts. A sentence may use only these. */
function factNumbers(text: string): number[] {
  const out: number[] = [];
  for (const m of Array.from(text.matchAll(/-?\d[\d,]*(?:\.\d+)?/g))) {
    const n = parseFloat(m[0].replace(/,/g, ""));
    if (isFinite(n)) out.push(n);
  }
  return out;
}

/** Keep only sentences whose every number can be found in the facts. */
export function checkNarrative(
  sentences: string[],
  facts: string[],
): { kept: string[]; dropped: string[] } {
  const nums = factNumbers(facts.join("\n"));
  const years = new Set(facts.join(" ").match(/\b(19|20)\d\d\b/g) || []);
  const ok = (n: number, scale: number, pct: boolean, dec: number) => {
    const v = n * scale;
    const half = 0.5 * Math.pow(10, -dec) * scale * 1.0001;
    return nums.some(
      (f) =>
        Math.abs(v - f) <= Math.max(0.006 * Math.abs(f), 0.051, half) ||
        (pct && Math.abs(v - f * 100) <= 0.051) ||
        (Math.abs(f) >= 1 && Math.abs(v - f) <= 0.5 && Number.isInteger(v)),
    );
  };
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const s of sentences) {
    let bad = false;
    for (const m of Array.from(
      s.matchAll(
        /(-?\d[\d,]*(?:\.\d+)?)\s*(%|k\b|m\b|bn?\b|million|billion|thousand)?/gi,
      ),
    )) {
      const raw = m[1].replace(/,/g, "");
      if (/^(19|20)\d\d$/.test(raw) && years.has(raw)) continue;
      const n = parseFloat(raw);
      const u = (m[2] || "").toLowerCase();
      const scale =
        u === "k" || u === "thousand"
          ? 1e3
          : u === "m" || u === "million"
            ? 1e6
            : u === "b" || u === "bn" || u === "billion"
              ? 1e9
              : 1;
      if (!ok(n, scale, u === "%", (raw.split(".")[1] || "").length))
        bad = true;
    }
    (bad ? dropped : kept).push(s);
  }
  return { kept, dropped };
}

export async function aiNarrative(
  ws: Workspace,
  a: AppliedPlan,
  engineFacts: string[],
): Promise<{ sentences: string[]; dropped: number; note?: string }> {
  const facts = [...a.facts, ...engineFacts].slice(0, 40);
  if (!facts.length) return { sentences: [], dropped: 0 };
  try {
    const sys =
      'You write the findings narrative of a business analysis. Use ONLY the facts provided, with their numbers exactly as given; do not compute, round differently, or invent any number. 3 to 6 short plain sentences about what matters for this business, mentioning the biggest dependencies, risks or opportunities that the facts show. Return JSON: {"sentences":["..."]}.';
    const r = await callAi(
      ws,
      "insights",
      sys,
      JSON.stringify({
        company: ws.company || ws.name,
        question: ws.goal || undefined,
        priorities: a.plan.priorities,
        facts,
      }),
      700,
      NARR_MS(),
      "AI narrative",
    );
    let j: any;
    try {
      j = parseJsonLoose(r.text);
    } catch {
      j = { sentences: String(r.text).split(/(?<=[.!?])\s+/) };
    }
    const sentences = (Array.isArray(j?.sentences) ? j.sentences : [])
      .map((s: unknown) => clean(s, 300))
      .filter((s: string) => s.length > 15)
      .slice(0, 8);
    const { kept, dropped } = checkNarrative(sentences, facts);
    return { sentences: kept, dropped: dropped.length };
  } catch (e: any) {
    return {
      sentences: [],
      dropped: 0,
      note: `AI narrative skipped (${e.message})`,
    };
  }
}

/** Findings that report what the AI planner contributed (all verified by the engine). */
export function aiFindings(ws: Workspace, a: AppliedPlan, narrative: string[]) {
  const mk = (
    f: Omit<Finding, "id" | "workspaceId" | "sources" | "rows" | "domain">,
  ) => {
    const id = newId("fnd");
    put("finding", ws.id, {
      id,
      workspaceId: ws.id,
      domain: "ai",
      sources: [],
      rows: 0,
      ...f,
    } as Finding);
  };
  narrative.forEach((s, i) =>
    mk({
      severity: "info",
      category: "headline",
      title: s.length > 110 ? s.slice(0, 107).replace(/\s+\S*$/, "") + "…" : s,
      detail: s,
      basis: `Written by AI (${a.via}) from numbers the engine calculated; any sentence containing a number the engine did not produce was dropped.`,
      rank: -20 + i,
    }),
  );
  for (const m of a.merged)
    mk({
      severity: "info",
      category: "quality",
      title: `AI found the same ${m.field.toLowerCase()} written several ways`,
      detail: m.groups.join("; "),
      basis:
        "Suggested by AI, accepted only because every listed spelling exists in the column; the original files are unchanged.",
      rank: 40,
    });
  for (const r of a.plan.relationships) {
    const from = list<DataModel>("model", ws.id).find(
      (m) => m.id === r.fromModel,
    );
    const to = list<DataModel>("model", ws.id).find((m) => m.id === r.toModel);
    mk({
      severity: "info",
      category: "link",
      title: `${from?.label || "Table"} connects to ${to?.label || "table"} through ${from?.fields.find((f) => f.name === r.fromField)?.label || r.fromField}`,
      detail:
        `${r.matched} of ${r.distinct} values match (${Math.round(r.rate * 100)}%). ${r.why}`.trim(),
      basis:
        "Relationship suggested by AI and verified by comparing the actual values in both columns.",
      rank: 45,
    });
  }
}
