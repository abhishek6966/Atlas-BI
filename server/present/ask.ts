// Ask a question: a deterministic question → query planner and executor.
//
// A question (typed by the user, or turned into a structured plan by an AI model) becomes an
// AskPlan: an operation (count, sum, average, median, share, top-N, concentration, comparison,
// period-over-period, row list...), a measure, grouping fields and filters. Every name in a plan
// is resolved to a real field or metric by fuzzy matching, every filter value to a real value of
// that field, and the plan is executed by the same engine as the dashboards, over the cleaned
// semantic model. No number ever comes from an AI model.
import type {
  DataModel,
  Dataset,
  Filter,
  Metric,
  QueryResult,
  QuerySpec,
  TimeGrain,
  WidgetType,
  Workspace,
} from "@shared/schema";
import { TIME_DIM, runQuery } from "@shared/engine";
import { getRows, list } from "../db";
import { modelRows } from "../etl";
import { parseNumber } from "../parse";
import { naturalOrder } from "./explore";

type Row = Record<string, any>;

export interface AskPlan {
  modelId: string;
  op:
    | "count"
    | "distinct"
    | "sum"
    | "avg"
    | "min"
    | "max"
    | "median"
    | "metric"
    | "share_of"
    | "concentration"
    | "compare"
    | "change"
    | "list";
  /** Model field to aggregate (sum, avg, min, max, median, distinct). */
  measure?: string;
  /** Governed metric (op "metric", "change"). */
  metricId?: string;
  by?: string[];
  timeGrain?: TimeGrain;
  filters?: Filter[];
  dateRange?: { from?: string; to?: string };
  rank?: { n: number; dir: "desc" | "asc" };
  /** Names the AI gave that match no field, metric or value of the model. */
  unresolved?: string[];
  /** Keep only groups whose row count passes the test ("clients with more than 10 deals"). */
  having?: {
    op: "gt" | "gte" | "lt" | "lte" | "eq";
    value: number;
    asCount?: boolean;
  };
  /** concentration: the top N values' share. */
  topN?: number;
  compare?: { field: string; values: [string, string] };
  /** share_of: the filters that define the part (the rest define the whole). */
  of?: Filter[];
  columns?: string[];
  title?: string;
}

export interface AskResult {
  plan: AskPlan;
  chart: WidgetType | "text";
  title: string;
  explanation: string;
  result: QueryResult;
  kpi?: { value: number | null; format: Metric["format"]; label: string };
  /** Every value of the first grouping field with count, sum and % of total. */
  table?: QueryResult;
  metrics: Metric[];
  spec: QuerySpec;
  calc: {
    source: "cleaned" | "cleaned (filters ignored)" | "raw";
    rows: number;
    matched: number;
    rawRows: number;
    label: string;
  };
  notice?: string;
}

// ---------------------------------------------------------------- text helpers

const stem = (w: string) =>
  w.length > 3 && w.endsWith("ies")
    ? w.slice(0, -3) + "y"
    : w.length > 3 && /[^s]s$/.test(w)
      ? w.slice(0, -1)
      : w;
export const nk = (s: string) =>
  String(s)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
const toks = (s: string) => nk(s).split(" ").filter(Boolean).map(stem);

function lev(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** True when the two words differ only by two neighbouring letters swapped ("valeu" / "value"). */
function swapped(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    i < a.length - 1 &&
    a[i] === b[i + 1] &&
    a[i + 1] === b[i] &&
    a.slice(i + 2) === b.slice(i + 2)
  );
}

const STOP = new Set(
  "a an the of for in on at to by per and or is are was were be been do does did we our us my me you your i it its this that these those with from as how what which who whom where when why show give tell list display get find me please can could would should will all any each every total overall number there their than then so if not no yes vs versus compared against between into about across over under above below more less most least much many also just only still now current currently".split(
    " ",
  ),
);
const KEYWORDS =
  "average mean median minimum maximum smallest largest biggest highest lowest cheapest top bottom best worst count distinct unique different percent percentage share proportion ratio concentration dependent dependency compare comparison growth change monthly quarterly yearly weekly daily month quarter year week day trend revenue sales value amount money worth price cost spend profit rate".split(
    " ",
  );

const NUM_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
};

// ---------------------------------------------------------------- catalog

interface Dim {
  field: string;
  label: string;
  values: { v: string; toks: string[]; c: number }[];
  card: number;
  labelToks: string[][];
  /** Not a category (address part, free text, text date): its values are only matched in full. */
  attr?: boolean;
  /** The pipeline stage / status kind of field: wins when a value exists in several fields. */
  stageLike?: boolean;
}
export interface Cat {
  model: DataModel;
  rows: Row[];
  dims: Dim[];
  measures: {
    field: string;
    label: string;
    type: string;
    labelToks: string[][];
    rate: boolean;
  }[];
  metrics: Metric[];
  rawNames: Record<string, string[]>;
  vocab: Set<string>;
}

const INTERNAL = /^(is_|_)|(_raw|_orig|_pct)$/;
const RATEISH =
  /prob|percent|pct|rate|ratio|score|margin|share|likelihood|confidence|%/i;

function labelToks(f: { name: string; label: string }): string[][] {
  const out = [toks(f.label), toks(f.name.replace(/_/g, " "))];
  return out
    .filter((t) => t.length)
    .filter((t, i, a) => a.findIndex((x) => x.join(" ") === t.join(" ")) === i);
}

export function buildCatalog(
  ws: Workspace,
  models: DataModel[],
  allMetrics: Metric[],
): Cat[] {
  const datasets = list<Dataset>("dataset", ws.id);
  const out: Cat[] = [];
  for (const model of models) {
    if (model.domain === "data_health" || model.domain === "briefing") continue;
    const rows = modelRows(model.id);
    if (!rows.length) continue;
    const rawNames: Record<string, string[]> = {};
    for (const ds of datasets)
      if (ds.mapping?.modelId === model.id)
        for (const [f, c] of Object.entries(ds.mapping.columns))
          if (c.source) (rawNames[f] ||= []).push(c.source);
    const dims: Dim[] = [];
    const measures: Cat["measures"] = [];
    const vocab = new Set<string>();
    for (const f of model.fields) {
      if (INTERNAL.test(f.name)) continue;
      const lt = [
        ...labelToks(f),
        ...(rawNames[f.name] || []).map((n) => toks(n)).filter((t) => t.length),
      ];
      lt.flat().forEach((t) => vocab.add(t));
      if (f.type === "string" && f.role !== "key") {
        const counts = new Map<string, number>();
        for (const r of rows) {
          const v = r[f.name];
          if (v != null && v !== "")
            counts.set(String(v), (counts.get(String(v)) || 0) + 1);
        }
        if (counts.size < 2 || counts.size > 2000) continue;
        const values = Array.from(counts.keys())
          .sort((a, b) => counts.get(b)! - counts.get(a)!)
          .map((v) => ({ v, toks: toks(v), c: counts.get(v)! }))
          .filter((x) => x.toks.length);
        values.forEach((x) => x.toks.forEach((t) => vocab.add(t)));
        dims.push({
          field: f.name,
          label: f.label,
          values,
          card: counts.size,
          labelToks: lt,
          attr: f.role === "attribute",
          stageLike:
            /^(stage|status|stage_group)$/.test(f.name) ||
            /\b(stage|phase|status)\b/i.test(f.label),
        });
      } else if (
        f.type === "money" ||
        f.type === "number" ||
        f.type === "integer"
      ) {
        if (
          f.role !== "measure" ||
          /(^|_)(id|no|nr|code|zip|postal)$/i.test(f.name)
        )
          continue;
        measures.push({
          field: f.name,
          label: f.label,
          type: f.type,
          labelToks: lt,
          rate: RATEISH.test(`${f.name} ${f.label}`),
        });
      } else if (f.type === "date") lt.flat().forEach((t) => vocab.add(t));
    }
    const metrics = allMetrics.filter((m) => m.modelId === model.id);
    for (const m of metrics) toks(m.label).forEach((t) => vocab.add(t));
    out.push({ model, rows, dims, measures, metrics, rawNames, vocab });
  }
  return out;
}

/** Position of phrase tokens as a contiguous run in the question tokens, or -1. */
function find(q: string[], phrase: string[], used?: boolean[]): number {
  if (!phrase.length) return -1;
  outer: for (let i = 0; i + phrase.length <= q.length; i++) {
    for (let j = 0; j < phrase.length; j++)
      if (q[i + j] !== phrase[j] || used?.[i + j]) continue outer;
    return i;
  }
  return -1;
}

// ---------------------------------------------------------------- fuzzy resolution of names a model (or user) gives

function sim(a: string, b: string): number {
  const x = nk(a),
    y = nk(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const tx = toks(a),
    ty = toks(b);
  if (tx.join(" ") === ty.join(" ")) return 0.98;
  const inter = tx.filter((t) => ty.includes(t)).length;
  const jac = inter / new Set([...tx, ...ty]).size;
  const cont = x.includes(y) || y.includes(x) ? 0.7 : 0;
  const ed = 1 - lev(x, y, 4) / Math.max(x.length, y.length);
  return Math.max(
    jac,
    cont *
      Math.min(
        1,
        Math.min(x.length, y.length) / Math.max(x.length, y.length) + 0.3,
      ),
    ed > 0.7 ? ed : 0,
  );
}

const GENERIC = new Set([
  "name",
  "field",
  "column",
  "col",
  "id",
  "code",
  "type",
  "value",
  "amount",
  "total",
  "of",
  "the",
  "by",
  "usd",
  "eur",
  "gbp",
]);
const SYN: string[][] = [
  [
    "client",
    "customer",
    "account",
    "buyer",
    "company",
    "payer",
    "organization",
    "org",
  ],
  [
    "revenue",
    "sale",
    "income",
    "turnover",
    "worth",
    "price",
    "value",
    "amount",
    "spend",
    "cost",
  ],
  ["owner", "rep", "salesperson", "seller", "exec", "executive", "manager"],
  ["brand", "product", "item"],
  ["division", "department", "team", "unit", "segment"],
  ["status", "outcome", "result", "state"],
  ["stage", "phase", "step"],
];
const tokEq = (a: string, b: string) =>
  a === b ||
  SYN.some((g) => g.includes(a) && g.includes(b)) ||
  (a.length > 4 && b.length > 4 && lev(a, b, 1) <= 1);
const initials = (t: string[]) => t.map((x) => x[0]).join("");

/** How well a name given by a model or user matches one real field name (0–1), by words, synonyms, initials and spelling. */
function nameScore(ref: string, name: string): number {
  const base = sim(ref, name);
  const content = (s: string) => {
    const t = toks(s);
    const c = t.filter((x) => !GENERIC.has(x));
    return c.length ? c : t;
  };
  const a = content(
      ref.replace(/[_\-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"),
    ),
    b = content(name.replace(/[_\-]+/g, " "));
  if (!a.length || !b.length) return base;
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  if (a.join("") === b.join("")) return Math.max(base, 0.97);
  if (
    (a.length === 1 && a[0].length <= 4 && initials(b) === a[0]) ||
    (b.length === 1 && b[0].length <= 4 && initials(a) === b[0])
  )
    return Math.max(base, 0.92);
  const hit = small.filter((t) => large.some((u) => tokEq(t, u))).length;
  const cov = hit / small.length;
  const tokenScore =
    cov === 1 ? 0.8 + 0.15 * (small.length / large.length) : cov * 0.5;
  return Math.max(base, tokenScore);
}

export function resolveField(
  cat: Cat,
  ref: string,
  kind: "dim" | "measure" | "any" = "any",
): string | null {
  if (!ref) return null;
  if (ref === TIME_DIM || /^(__time|time|date|month|period)$/i.test(ref))
    return cat.model.timeField ? TIME_DIM : null;
  let best: { f: string; s: number } | null = null;
  for (const f of cat.model.fields) {
    if (kind === "dim" && !cat.dims.some((d) => d.field === f.name)) continue;
    if (kind === "measure" && !cat.measures.some((d) => d.field === f.name))
      continue;
    const names = [f.name, f.label, ...(cat.rawNames[f.name] || [])];
    const s = Math.max(...names.map((n) => nameScore(ref, n)));
    if (!best || s > best.s) best = { f: f.name, s };
  }
  return best && best.s >= 0.6 ? best.f : null;
}

export function resolveMetric(cat: Cat, ref: string): Metric | null {
  if (!ref) return null;
  const byId = cat.metrics.find((m) => m.id === ref || m.name === ref);
  if (byId) return byId;
  let best: { m: Metric; s: number } | null = null;
  for (const m of cat.metrics) {
    const s = Math.max(
      nameScore(ref, m.label),
      nameScore(ref, m.name.replace(/_/g, " ")),
    );
    if (!best || s > best.s) best = { m, s };
  }
  return best && best.s >= 0.6 ? best.m : null;
}

export function resolveValue(
  cat: Cat,
  field: string,
  value: any,
): string | null {
  const d = cat.dims.find((x) => x.field === field);
  if (!d) return value == null ? null : String(value);
  const t = toks(String(value)).join(" ");
  const exact =
    d.values.find((x) => x.v === String(value)) ||
    d.values.find((x) => x.toks.join(" ") === t);
  const compact = String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const cexact = compact
    ? d.values.find(
        (x) => x.v.toLowerCase().replace(/[^a-z0-9]/g, "") === compact,
      )
    : undefined;
  if (!exact && cexact) return cexact.v;
  if (exact) return exact.v;
  let best: { v: string; s: number } | null = null;
  for (const x of d.values) {
    const s = sim(String(value), x.v);
    if (!best || s > best.s) best = { v: x.v, s };
  }
  return best && best.s >= 0.8 ? best.v : null;
}

// ---------------------------------------------------------------- dates

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
function parseDates(
  ql: string,
  maxDate: string,
): { range?: { from: string; to: string }; text?: string; rest: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  const endOf = (y: number, m: number) =>
    new Date(Date.UTC(y, m, 0)).getUTCDate();
  let m = ql.match(/\bq([1-4])\s*(?:of\s*)?(20\d\d)\b/);
  if (m) {
    const q = +m[1],
      y = +m[2];
    return {
      range: {
        from: `${y}-${pad(q * 3 - 2)}-01`,
        to: `${y}-${pad(q * 3)}-${endOf(y, q * 3)}`,
      },
      text: `Q${q} ${y}`,
      rest: ql.replace(m[0], " "),
    };
  }
  m = ql.match(
    new RegExp(
      `\\b(${MONTHS.map((x) => x.slice(0, 3) + "[a-z]*").join("|")})\\.?,?\\s+(20\\d\\d)\\b`,
    ),
  );
  if (m) {
    const mo = MONTHS.findIndex((x) => x.startsWith(m![1].slice(0, 3))) + 1;
    const y = +m[2];
    return {
      range: {
        from: `${y}-${pad(mo)}-01`,
        to: `${y}-${pad(mo)}-${endOf(y, mo)}`,
      },
      text: `${MONTHS[mo - 1]} ${y}`,
      rest: ql.replace(m[0], " "),
    };
  }
  m = ql.match(/\b(?:in|during|for|of|from)?\s*\b(20\d\d)\b/);
  if (m)
    return {
      range: { from: `${m[1]}-01-01`, to: `${m[1]}-12-31` },
      text: m[1],
      rest: ql.replace(m[0], " "),
    };
  m = ql.match(/\blast (\d+) (day|week|month|year)s?\b/);
  if (m && maxDate) {
    const d = new Date(maxDate + "T00:00:00Z"),
      n = +m[1];
    if (m[2] === "day") d.setUTCDate(d.getUTCDate() - n + 1);
    if (m[2] === "week") d.setUTCDate(d.getUTCDate() - 7 * n + 1);
    if (m[2] === "month") d.setUTCMonth(d.getUTCMonth() - n);
    if (m[2] === "year") d.setUTCFullYear(d.getUTCFullYear() - n);
    return {
      range: { from: d.toISOString().slice(0, 10), to: maxDate },
      text: `last ${n} ${m[2]}s`,
      rest: ql.replace(m[0], " "),
    };
  }
  if (maxDate && /\b(this year|year to date|ytd)\b/.test(ql))
    return {
      range: { from: `${maxDate.slice(0, 4)}-01-01`, to: maxDate },
      text: "this year",
      rest: ql.replace(/\b(this year|year to date|ytd)\b/, " "),
    };
  if (maxDate && /\blast year\b/.test(ql)) {
    const y = +maxDate.slice(0, 4) - 1;
    return {
      range: { from: `${y}-01-01`, to: `${y}-12-31` },
      text: String(y),
      rest: ql.replace(/\blast year\b/, " "),
    };
  }
  return { rest: ql };
}

// ---------------------------------------------------------------- the rule-based planner

const OUTCOME_SYNONYMS: { re: RegExp; value: RegExp }[] = [
  {
    re: /\b(won|win|wins|winning|closed won|successful)\b/,
    value: /^(closed )?won$/,
  },
  {
    re: /\b(lost|lose|loses|losing|loss|losses|closed lost|unsuccessful)\b/,
    value: /^(closed )?lost$/,
  },
  {
    re: /\b(open|active|live|ongoing|in progress|in play|outstanding)\b/,
    value: /^open$/,
  },
  { re: /\b(on hold|paused|stalled|frozen|suspended)\b/, value: /^on hold$/ },
];

const ROW_NOUN =
  /\b(deals?|projects?|rows?|records?|entries|entry|opportunit(?:y|ies)|orders?|invoices?|employees?|people|persons?|transactions?|items?|lines?|leads?|tickets?|cases?|accounts?)\b/;
const GROUP_CUE =
  /\b(?:by|per|each|every|across|for each|for every|wise|grouped by|group by|split by|broken down by|breakdown by|breakdown of|individual|individually|separately|segment(?:ed)? by)\b/;

export function planQuestion(
  cats: Cat[],
  question: string,
): { plan: AskPlan; cat: Cat; notes: string[] } | null {
  const notes: string[] = [];
  let ql =
    " " +
    question
      .toLowerCase()
      .replace(/[“”"']/g, " ")
      .replace(/\s+/g, " ") +
    " ";
  // "1 million", "250 thousand", "2 billion" → 1m, 250k, 2bn
  ql = ql
    .replace(/(\d[\d,.]*)\s*(?:million|mio|mill?)\b/g, "$1m")
    .replace(/(\d[\d,.]*)\s*(?:thousand|grand)\b/g, "$1k")
    .replace(/(\d[\d,.]*)\s*(?:billion)\b/g, "$1bn")
    .replace(/\b(?:a|one) million\b/g, "1m");
  // numeric thresholds first (they contain digits and unit letters)
  type Thr = { op: Filter["op"]; text: string; n: number };
  const thr: Thr[] = [];
  const hv: { v?: NonNullable<AskPlan["having"]> } = {};
  ql = ql.replace(
    /\b(over|above|more than|greater than|at least|under|below|less than|fewer than|at most|exactly)\s+(\d+)\s+(deals?|projects?|rows?|records?|orders?|invoices?|transactions?|items?|opportunit(?:y|ies)|entries|employees?|people)\b/,
    (_m, w, n, noun) => {
      hv.v = {
        op: /at least/.test(w)
          ? "gte"
          : /at most/.test(w)
            ? "lte"
            : /exactly/.test(w)
              ? "eq"
              : /under|below|less|fewer/.test(w)
                ? "lt"
                : "gt",
        value: +n,
      };
      return ` ${noun} `;
    },
  );
  ql = ql.replace(
    /\bbetween\s*\$?\s*(\d[\d,.]*\s?(?:k|m|mn|bn)?)\s*(?:and|to|-)\s*\$?\s*(\d[\d,.]*\s?(?:k|m|mn|bn)?)\b/g,
    (_m, a, b) => {
      const lo = parseNumber(String(a).replace(/\s/g, ""));
      const hi = parseNumber(String(b).replace(/\s/g, ""));
      if (lo != null && hi != null) {
        thr.push({ op: "gte", text: `from ${a}`, n: Math.min(lo, hi) });
        thr.push({ op: "lte", text: `to ${b}`, n: Math.max(lo, hi) });
      }
      return " ";
    },
  );
  ql = ql.replace(
    /\b(over|above|more than|greater than|bigger than|larger than|exceeding|exceeds|at least|>=|>)\s*\$?\s*(\d[\d,.]*\s?(?:k|m|mn|bn)?)\b/g,
    (_m, w, num) => {
      const n = parseNumber(String(num).replace(/\s/g, ""));
      if (n != null)
        thr.push({
          op: /at least|>=/.test(w) ? "gte" : "gt",
          text: `${w} ${num}`,
          n,
        });
      return " ";
    },
  );
  ql = ql.replace(
    /\b(under|below|less than|smaller than|lower than|fewer than|at most|<=|<)\s*\$?\s*(\d[\d,.]*\s?(?:k|m|mn|bn)?)\b/g,
    (_m, w, num) => {
      const n = parseNumber(String(num).replace(/\s/g, ""));
      if (n != null)
        thr.push({
          op: /at most|<=/.test(w) ? "lte" : "lt",
          text: `${w} ${num}`,
          n,
        });
      return " ";
    },
  );
  // "a value of zero", "value is 0", "worth exactly 500k"
  ql = ql.replace(
    /\b(value|amount|worth|revenue|price|total)\s+(?:of|is|=|equal to|equals|exactly)\s*\$?\s*(zero|\d[\d,.]*\s?(?:k|m|mn|bn)?)(?![\d%])/g,
    (_m, w, num) => {
      const n =
        num === "zero" ? 0 : parseNumber(String(num).replace(/\s/g, ""));
      if (n != null) thr.push({ op: "eq", text: `= ${num}`, n });
      return ` ${w} `;
    },
  );
  if (/\b(zero|0)[\s-]+(value|amount|revenue)\b/.test(ql) && !thr.length) {
    thr.push({ op: "eq", text: "= 0", n: 0 });
    ql = ql.replace(/\b(zero|0)[\s-]+(value|amount|revenue)\b/, " $2 ");
  }
  // Top-N phrases are read before digits are dropped.
  let topN: number | undefined;
  let rankDir: "desc" | "asc" | undefined;
  const topM = ql.match(
    /\b(top|bottom|best|worst|biggest|largest|highest|lowest|smallest|first|last|leading|lagging)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\b/,
  );
  if (topM) {
    topN = /^\d+$/.test(topM[2]) ? +topM[2] : NUM_WORDS[topM[2]];
    rankDir = /bottom|worst|lowest|smallest|last|lagging/.test(topM[1])
      ? "asc"
      : "desc";
  } else {
    const m2 = ql.match(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\s+(top|bottom|best|worst|biggest|largest|highest|lowest|smallest|leading|lagging)\b/,
    );
    if (m2) {
      topN = /^\d+$/.test(m2[1]) ? +m2[1] : NUM_WORDS[m2[1]];
      rankDir = /bottom|worst|lowest|smallest|lagging/.test(m2[2])
        ? "asc"
        : "desc";
    }
  }
  // Dates
  const maxByModel = (c: Cat) =>
    c.model.timeField
      ? c.rows.reduce(
          (m, r) =>
            r[c.model.timeField!] && r[c.model.timeField!] > m
              ? r[c.model.timeField!]
              : m,
          "",
        )
      : "";
  const dp0 = parseDates(ql, "");
  const rawQl = ql;

  // --- spelling: snap unknown words to the nearest word the data knows
  const allVocab = new Set<string>(KEYWORDS.map(stem));
  cats.forEach((c) => c.vocab.forEach((v) => allVocab.add(v)));
  const fix = (words: string[]) =>
    words.map((w) => {
      if (
        w.length < 4 ||
        STOP.has(w) ||
        allVocab.has(w) ||
        /\d/.test(w) ||
        NUM_WORDS[w]
      )
        return w;
      const max = w.length >= 8 ? 2 : 1;
      let best: { v: string; d: number } | null = null;
      for (const v of Array.from(allVocab)) {
        if (v[0] !== w[0] || v.length < 4) continue;
        const d = swapped(w, v) ? 1 : lev(w, v, max);
        if (d <= max && (!best || d < best.d)) best = { v, d };
      }
      return best ? best.v : w;
    });
  const rawWords = nk(ql).split(" ").filter(Boolean);
  const fixedWords = fix(rawWords.map(stem));
  const qt = fixedWords;
  const qFixed = fixedWords.join(" ");
  void dp0;
  void rawQl;

  // --- model: the one the question talks about most
  const score = (c: Cat) => {
    let s = 0;
    for (const d of c.dims) {
      if (d.labelToks.some((lt) => find(qt, lt) >= 0)) s += 3;
      for (const v of d.values.slice(0, 300))
        if (find(qt, v.toks) >= 0) {
          s += 2;
          break;
        }
    }
    for (const m of c.measures)
      if (m.labelToks.some((lt) => find(qt, lt) >= 0)) s += 3;
    for (const m of c.metrics)
      if (toks(m.label).every((t) => qt.includes(t) || t === "total")) s += 2;
    return s + Math.min(1, c.rows.length / 1e6);
  };
  const cat = cats.slice().sort((a, b) => score(b) - score(a))[0];
  if (!cat) return null;
  const model = cat.model;
  const used: boolean[] = qt.map(() => false);
  const mark = (i: number, n: number) => {
    for (let k = 0; k < n; k++) used[i + k] = true;
  };

  // --- governed metric named in the question
  const claimed = new Set<string>();
  let metric: Metric | null = null;
  {
    let bestLen = 0;
    for (const m of cat.metrics) {
      if (m.name.startsWith("x_") && m.type === "share") continue;
      const lt = toks(m.label).filter((t) => t !== "total");
      if (!lt.length) continue;
      if (
        m.agg === "count_distinct" &&
        !/\b(how many|number of|distinct|unique|different)\b/.test(qFixed)
      )
        continue;
      const i = find(qt, lt);
      if (
        i >= 0 &&
        GROUP_CUE.test(" " + qt.slice(Math.max(0, i - 2), i).join(" ") + " ")
      )
        continue;
      if (
        i >= 0 &&
        lt.length > bestLen &&
        !(lt.length === 1 && STOP.has(lt[0]))
      ) {
        metric = m;
        bestLen = lt.length;
        claimed.add(`${i}:${lt.length}`);
      }
    }
    if (metric) {
      const lt = toks(metric.label).filter((t) => t !== "total");
      mark(find(qt, lt), lt.length);
    }
  }

  // --- grouping fields named in the question (longest, then last-token matches)
  const mentioned: { d: Dim; i: number; n: number }[] = [];
  const lastTokOwners = new Map<string, number>();
  cat.dims.forEach((d) =>
    d.labelToks.forEach(
      (lt) =>
        lt.length > 1 &&
        lastTokOwners.set(
          lt[lt.length - 1],
          (lastTokOwners.get(lt[lt.length - 1]) || 0) + 1,
        ),
    ),
  );
  const ALIAS: string[][] = [
    ["client", "customer", "account", "buyer", "company"],
    [
      "owner",
      "rep",
      "salesperson",
      "seller",
      "person",
      "manager",
      "ae",
      "producer",
    ],
    ["brand", "product"],
    ["division", "department", "team", "unit"],
    ["status", "outcome", "result"],
  ];
  // "Country of Delivery Location", "Producer/ PM": the head word alone names the field when no other field starts with it.
  // (Not when the word is itself a value or an outcome: "lost" is not the "Lost reason" field.)
  const headOwners = new Map<string, Set<string>>();
  const valueWords = new Set<string>();
  cat.dims.forEach((d) => {
    if (!d.attr)
      d.values.forEach((x) => x.toks.length === 1 && valueWords.add(x.toks[0]));
  });
  cat.dims.forEach((d) =>
    d.labelToks.forEach((lt) => {
      if (
        lt.length > 1 &&
        lt[0].length >= 4 &&
        !GENERIC.has(lt[0]) &&
        !valueWords.has(lt[0]) &&
        !/^(won|win|lost|lose|loss|open|hold|closed?|active|cancel\w*|total|average)$/.test(
          lt[0],
        )
      )
        headOwners.set(
          lt[0],
          new Set([...Array.from(headOwners.get(lt[0]) || []), d.field]),
        );
    }),
  );
  const cand: { d: Dim; i: number; n: number; w: number }[] = [];
  for (const d of cat.dims) {
    for (const lt of d.labelToks) {
      const i = find(qt, lt, used);
      if (i >= 0) cand.push({ d, i, n: lt.length, w: lt.length * 2 });
      else if (lt.length > 1 && headOwners.get(lt[0])?.size === 1) {
        const j = qt.findIndex((t, k) => t === lt[0] && !used[k]);
        if (j >= 0) cand.push({ d, i: j, n: 1, w: d.attr ? 0.8 : 1.2 });
      } else if (
        lt.length > 1 &&
        lastTokOwners.get(lt[lt.length - 1]) === 1 &&
        lt[lt.length - 1].length >= 4
      ) {
        const j = qt.findIndex((t, k) => t === lt[lt.length - 1] && !used[k]);
        if (j >= 0) cand.push({ d, i: j, n: 1, w: 1 });
      }
    }
  }
  // alias words ("customers" for a "Client" field) when no field is named that way
  for (const g of ALIAS) {
    const j = qt.findIndex(
      (t, k) =>
        g.includes(t) &&
        !used[k] &&
        !cand.some((c) => k >= c.i && k < c.i + c.n),
    );
    if (j < 0) continue;
    const dd = cat.dims.find((d) =>
      d.labelToks.some((lt) => lt.some((t) => g.includes(t))),
    );
    if (dd && !cand.some((c) => c.d === dd))
      cand.push({ d: dd, i: j, n: 1, w: 0.5 });
  }
  cand.sort((a, b) => b.w - a.w || a.i - b.i);
  for (const c of cand) {
    if (
      used.slice(c.i, c.i + c.n).some(Boolean) &&
      !mentioned.some((m) => m.d === c.d)
    )
      continue;
    if (mentioned.some((m) => m.d === c.d)) continue;
    if (Array.from({ length: c.n }, (_, k) => used[c.i + k]).some(Boolean))
      continue;
    mentioned.push(c);
    mark(c.i, c.n);
  }
  mentioned.sort((a, b) => a.i - b.i);

  // --- values named in the question → filters
  const filters: Filter[] = [];
  const valueSpans: {
    d: Dim;
    v: string;
    i: number;
    n: number;
    neg: boolean;
  }[] = [];
  const vcand: { d: Dim; v: string; i: number; n: number }[] = [];
  for (const d of cat.dims) {
    for (const x of d.values) {
      if (x.toks.length === 1 && x.toks[0].length < 2) continue;
      if (/^[\d ]+$/.test(x.toks.join(" "))) {
        // a number is a value only right after its field's name ("job year 2027", "region 5")
        const i = find(qt, x.toks);
        const prev = i > 0 ? qt[i - 1] : "";
        if (i > 0 && d.labelToks.some((lt) => lt[lt.length - 1] === prev))
          vcand.push({ d, v: x.v, i, n: x.toks.length });
        continue;
      }
      const i = find(qt, x.toks, used);
      if (i >= 0) vcand.push({ d, v: x.v, i, n: x.toks.length });
    }
  }
  // one distinctive word of a longer value ("competitor" for "Lost to competitor"), never a word that
  // names a field ("created", "country", "state") and never inside free text or address parts
  const fieldWords = new Set<string>();
  cat.model.fields.forEach((f) =>
    toks(f.label).forEach((t) => fieldWords.add(t)),
  );
  cat.dims.forEach((d) =>
    d.labelToks.forEach((lt) => lt.forEach((t) => fieldWords.add(t))),
  );
  for (const d of cat.dims) {
    const multi = d.values.filter((x) => x.toks.length > 1);
    if (!multi.length || d.card > 60 || d.attr) continue;
    const owners = new Map<string, string[]>();
    for (const x of d.values)
      for (const t of Array.from(new Set(x.toks)))
        owners.set(t, [...(owners.get(t) || []), x.v]);
    for (const x of multi) {
      if (vcand.some((c) => c.d === d && c.v === x.v)) continue;
      for (const t of x.toks) {
        if (
          t.length < 5 ||
          STOP.has(t) ||
          KEYWORDS.includes(t) ||
          fieldWords.has(t) ||
          owners.get(t)!.length !== 1
        )
          continue;
        const i = qt.findIndex((q, k) => q === t && !used[k]);
        if (i >= 0 && !vcand.some((c) => c.i === i))
          vcand.push({ d, v: x.v, i, n: 1 });
      }
    }
  }
  // The same words can be a value of several fields ("Proposal" as a Stage and as a Job/Proposal type):
  // the stage/status field wins, then a real category over free text, then the field where it is commoner.
  const vrank = (c: { d: Dim; v: string }) =>
    (c.d.stageLike ? 0 : 2) +
    (c.d.attr ? 4 : 0) -
    Math.min(
      1,
      (c.d.values.find((x) => x.v === c.v)?.c || 0) /
        Math.max(1, cat.rows.length),
    );
  vcand.sort((a, b) => b.n - a.n || a.i - b.i || vrank(a) - vrank(b));
  const vused = used.slice();
  for (const c of vcand) {
    if (Array.from({ length: c.n }, (_, k) => vused[c.i + k]).some(Boolean))
      continue;
    if (valueSpans.some((s) => s.i === c.i && s.n === c.n && s.d !== c.d))
      continue;
    const before = qt.slice(Math.max(0, c.i - 2), c.i).join(" ");
    valueSpans.push({
      ...c,
      neg: /\b(not|excluding|except|without|exclude|other than|besides|non)\b/.test(
        before,
      ),
    });
    for (let k = 0; k < c.n; k++) vused[c.i + k] = true;
  }
  // outcome words ("lost", "winning", "paused") → the matching value of any small status-like field
  for (const sy of OUTCOME_SYNONYMS) {
    const m = qFixed.match(sy.re);
    if (!m) continue;
    const mi = qt.findIndex(
      (t, k) =>
        !vused[k] &&
        !used[k] &&
        new RegExp(sy.re.source.replace(/\\b/g, "")).test(t) &&
        t.length > 1,
    );
    if (mi < 0) continue;
    for (const d of cat.dims) {
      if (d.card > 12) continue;
      const hit = d.values.find((x) => sy.value.test(nk(x.v)));
      if (hit && !valueSpans.some((s) => s.d === d)) {
        const before = qt.slice(Math.max(0, mi - 2), mi).join(" ");
        valueSpans.push({
          d,
          v: hit.v,
          i: mi,
          n: 1,
          neg: /\b(not|excluding|except|without|exclude|non)\b/.test(before),
        });
      }
    }
    vused[mi] = true;
  }
  // group by field
  const byField = new Map<string, { vals: string[]; neg: boolean }>();
  for (const s of valueSpans) {
    const e = byField.get(s.d.field) || { vals: [], neg: s.neg };
    if (!e.vals.includes(s.v)) e.vals.push(s.v);
    byField.set(s.d.field, e);
  }
  // A field whose values are compared ("Pfizer vs GSK") becomes a comparison.
  const isCompare =
    /\b(vs|versus|compared? (to|with)|compare|against|difference between|than)\b/.test(
      qFixed + " " + ql,
    );
  let compare: AskPlan["compare"];
  for (const [field, e] of Array.from(byField.entries())) {
    if (isCompare && e.vals.length === 2)
      compare = { field, values: [e.vals[0], e.vals[1]] };
    else
      filters.push({
        field,
        op: e.vals.length > 1 ? (e.neg ? "nin" : "in") : e.neg ? "neq" : "eq",
        value: e.vals.length > 1 ? e.vals : e.vals[0],
      });
  }
  void ROW_NOUN;

  // --- measure fields
  const money =
    cat.measures.find((m) => m.type === "money" && !m.rate) ||
    cat.measures.find((m) => !m.rate) ||
    cat.measures[0];
  let measure = cat.measures.find((m) =>
    m.labelToks.some((lt) => find(qt, lt, used) >= 0),
  );
  if (!measure) {
    const lastOwners = new Map<string, number>();
    cat.measures.forEach((m) =>
      m.labelToks.forEach(
        (lt) =>
          lt.length > 1 &&
          lastOwners.set(
            lt[lt.length - 1],
            (lastOwners.get(lt[lt.length - 1]) || 0) + 1,
          ),
      ),
    );
    measure = cat.measures.find((m) =>
      m.labelToks.some(
        (lt) =>
          lt.length > 1 &&
          lastOwners.get(lt[lt.length - 1]) === 1 &&
          qt.some(
            (t, k) =>
              !used[k] &&
              t === lt[lt.length - 1] &&
              t.length >= 4 &&
              !STOP.has(t),
          ),
      ),
    );
  }
  if (!measure && /\b(probabilit|chance|likelihood)/.test(qFixed))
    measure = cat.measures.find((m) =>
      /prob|likelihood|confidence/i.test(m.field + m.label),
    );
  const moneyWord =
    /\b(revenue|sale|sales|value|amount|money|worth|size|price|cost|spend|income|dollar|usd|turnover|fee|budget|pipeline|portfolio|volume|book)\b/.test(
      qFixed,
    ) ||
    qt.some((t) =>
      [
        "revenue",
        "sale",
        "value",
        "amount",
        "money",
        "worth",
        "price",
        "cost",
        "spend",
        "pipeline",
        "portfolio",
        "volume",
      ].includes(t),
    );

  // --- operation
  const has = (re: RegExp) => re.test(qFixed) || re.test(nk(ql));
  // "which month has the highest deal value": rank the periods of the time field
  const unitM = qFixed.match(/\b(month|quarter|year|week|day)\b/);
  const rankTimeUnit: TimeGrain | undefined =
    unitM &&
    model.timeField &&
    has(/\b(which|what|when|with the|in which)\b/) &&
    has(
      /\b(highest|most|biggest|largest|best|lowest|least|smallest|worst|fewest|peak|busiest)\b/,
    ) &&
    !has(/\b(by|per|each|every) (month|quarter|year|week|day)\b/)
      ? (unitM[1] as TimeGrain)
      : undefined;
  // "biggest client" / "which brand has the lowest total": a superlative on a named dimension ranks its values
  const superNoun = mentioned.some((m) => {
    const before = qt.slice(Math.max(0, m.i - 3), m.i).join(" ");
    const around =
      qt.slice(Math.max(0, m.i - 2), m.i).join(" ") +
      " " +
      qt.slice(m.i + m.n, m.i + m.n + 2).join(" ");
    return (
      !GROUP_CUE.test(" " + before + " ") &&
      !/\b(wise|individual|individually|each|every|separately)\b/.test(around)
    );
  });
  const explicitAgg0: AskPlan["op"] | null = has(/\b(median)\b/)
    ? "median"
    : has(/\b(average|averages|avg|mean|typical)\b/)
      ? "avg"
      : has(/\b(minimum|min|smallest|lowest|cheapest|least)\b/) &&
          !topN &&
          !superNoun
        ? "min"
        : has(/\b(maximum|max|largest|biggest|highest|most expensive)\b/) &&
            !topN &&
            !superNoun &&
            !/\b(which|who|what)\b/.test(qFixed)
          ? "max"
          : null;
  const explicitAgg: AskPlan["op"] | null =
    rankTimeUnit && explicitAgg0 !== "avg" && explicitAgg0 !== "median"
      ? null
      : explicitAgg0;
  const wantsCount = has(
    /\bhow many\b|\bnumber of\b|\bcount\b|\bcounts\b|\bhow much (?:are|is) there\b/,
  );
  const wantsDistinct =
    has(/\b(distinct|unique|different|separate|individual)\b/) && wantsCount;
  const wantsShare = has(
    /\b(percent|percentage|proportion|fraction|%|pct)\b|\bshare\b/,
  );
  const wantsList =
    has(/\b(list|show|display|give|see|which|what are)\b/) &&
    !(
      has(
        /\b(most|least|fewest|highest|lowest|biggest|largest|smallest|best|worst)\b/,
      ) && !has(/\b(list|show|display|give|see)\b/)
    ) &&
    ROW_NOUN.test(qFixed.replace(/\bdeal value\b/, "")) &&
    !wantsCount &&
    !has(/\b(total|sum|average|how much|by|per)\b/);
  const wantsList2 =
    !wantsList &&
    thr.length > 0 &&
    ROW_NOUN.test(qFixed) &&
    !wantsCount &&
    !wantsShare &&
    !explicitAgg &&
    !has(/\b(total|sum|how much|by|per)\b/);
  // a bare noun phrase about a value ("Zara Khan's deals") lists the matching rows
  const wantsList3 =
    !wantsList &&
    !wantsList2 &&
    valueSpans.length > 0 &&
    ROW_NOUN.test(qFixed) &&
    !wantsCount &&
    !wantsShare &&
    !explicitAgg &&
    !moneyWord &&
    !thr.length &&
    !has(/\b(how much|worth|cost)\b/) &&
    qt.every(
      (t, k) =>
        vused[k] || used[k] || STOP.has(t) || ROW_NOUN.test(t) || t === "s",
    );
  const metricAsFilters = (m: Metric) =>
    (m.filters || []).map((f) => ({ ...f }));
  if (
    metric &&
    metric.type === "simple" &&
    !metric.field &&
    metric.agg === "count"
  ) {
    if ((wantsList || wantsList2 || wantsList3) && !wantsCount) {
      filters.push(...metricAsFilters(metric));
      metric = null;
    } else if (
      (moneyWord || explicitAgg || (wantsShare && valueSpans.length > 0)) &&
      !wantsCount
    ) {
      // "total value of won deals": the count metric only supplies the condition
      filters.push(...metricAsFilters(metric));
      metric = null;
    }
  }
  const conc =
    (has(
      /\b(concentrat|dependen|depend|reliance|rely|reliant|comes? from|come from|account(s|ing)? for|make up|makes up|contribut)/,
    ) ||
      (!!topN && wantsShare)) &&
    (topN || has(/\b(biggest|largest|top|major|main|single)\b/));
  const growth = has(
    /\b(month over month|mom|year over year|yoy|quarter over quarter|qoq|growth|growing|grew|period over period|change over|vs last|versus last|compared to last|increase|decrease|trend|over time)\b/,
  );
  const grain: TimeGrain | undefined = has(
    /\b(year over year|yoy|yearly|annual|per year|by year|each year|annually)\b/,
  )
    ? "year"
    : has(
          /\b(quarter over quarter|qoq|quarterly|per quarter|by quarter|each quarter)\b/,
        )
      ? "quarter"
      : has(/\b(weekly|per week|by week|each week)\b/)
        ? "week"
        : has(/\b(daily|per day|by day|each day)\b/)
          ? "day"
          : has(
                /\b(monthly|month over month|mom|per month|by month|each month|every month|growth|trend|over time)\b/,
              )
            ? "month"
            : undefined;

  // grouping: dimensions named after a cue, or any named dimension that is not a rank/distinct target
  const cueDims: Dim[] = [];
  for (const m of mentioned) {
    const before = qt.slice(Math.max(0, m.i - 3), m.i).join(" ");
    const around =
      qt.slice(Math.max(0, m.i - 2), m.i).join(" ") +
      " " +
      qt.slice(m.i + m.n, m.i + m.n + 2).join(" ");
    if (
      GROUP_CUE.test(" " + before + " ") ||
      /\b(wise|individual|individually|each|every|separately)\b/.test(around)
    )
      cueDims.push(m.d);
  }
  const by: string[] = [];
  let distinctField: string | undefined;
  let rankDim: Dim | undefined;
  const nounDims = mentioned.filter((m) => !cueDims.includes(m.d));
  if (cueDims.length) by.push(...cueDims.map((d) => d.field));
  const timeCue = grain && model.timeField && !conc;
  if (timeCue && !by.includes(TIME_DIM) && (growth || grain))
    by.unshift(TIME_DIM);
  if (!by.length && nounDims.length) {
    const d = nounDims[0].d;
    if (wantsCount && wantsDistinct) distinctField = d.field;
    else if (wantsCount && !ROW_NOUN.test(qFixed)) distinctField = d.field;
    else if (
      topN ||
      has(
        /\b(which|who|what|best|worst|top|bottom|most|biggest|largest|highest|lowest|smallest|least)\b/,
      ) ||
      conc
    )
      rankDim = d;
    // "deal value for job year 2027": the field was named only to say whose value 2027 is
    else if (!filters.some((f) => f.field === d.field && f.op === "eq"))
      by.push(d.field);
  }
  if (rankDim) by.push(rankDim.field);

  // --- assemble
  // A year that is a field's value ("job year 2027") is a filter on that field, not a date range.
  const yearVals = valueSpans
    .filter((v) => /^\d{4}$/.test(v.v))
    .map((v) => v.v);
  const dp = parseDates(
    yearVals.length
      ? ql.replace(new RegExp(`\\b(${yearVals.join("|")})\\b`, "g"), " ")
      : ql,
    maxByModel(cat),
  );
  const dateRange = dp.range;
  const plan: AskPlan = {
    modelId: model.id,
    op: "count",
    filters,
    by: by.slice(0, 2),
    timeGrain: by.includes(TIME_DIM) ? grain || "month" : undefined,
    dateRange,
  };
  if (thr.length) {
    const f = measure || money;
    if (f)
      for (const t of thr)
        filters.push({ field: f.field, op: t.op, value: t.n });
  }
  const meas =
    measure ||
    (moneyWord || explicitAgg || (!wantsCount && !wantsList)
      ? money
      : undefined);
  const nothingMatched =
    !metric &&
    !measure &&
    !mentioned.length &&
    !valueSpans.length &&
    !moneyWord &&
    !wantsCount &&
    !wantsList &&
    !explicitAgg &&
    !thr.length;
  if (nothingMatched) return null;

  const havingDim = hv.v
    ? rankDim || nounDims[0]?.d || mentioned[0]?.d || cueDims[0]
    : undefined;
  if (hv.v && havingDim) {
    plan.op = "count";
    plan.by = [havingDim.field];
    plan.having = {
      ...hv.v,
      asCount: wantsCount || !has(/\b(which|who|list|show|what)\b/),
    };
    plan.filters = filters.filter((f) => f.field !== havingDim.field);
  } else if (compare) {
    plan.op =
      explicitAgg === "avg"
        ? "avg"
        : wantsCount && !moneyWord
          ? "count"
          : "sum";
    plan.compare = compare;
    plan.measure = meas?.field;
    if (!meas) plan.op = "count";
    plan.by = [compare.field];
    plan.title = `${compare.values[0]} vs ${compare.values[1]}`;
  } else if (conc) {
    plan.op = "concentration";
    plan.topN =
      topN || (has(/\b(biggest|largest|top|major|main|single)\b/) ? 1 : 1);
    plan.measure = meas?.field;
    const d =
      rankDim ||
      nounDims[0]?.d ||
      mentioned[0]?.d ||
      cat.dims.find((x) =>
        /client|customer|account|vendor|supplier|payer/i.test(x.label),
      ) ||
      cat.dims[0];
    plan.by = d ? [d.field] : [];
  } else if ((wantsList || wantsList2 || wantsList3) && !metric) {
    plan.op = "list";
    plan.measure = (measure || money)?.field;
    plan.rank = { n: topN || 50, dir: rankDir || "desc" };
    plan.by = [];
  } else if (wantsDistinct && distinctField) {
    plan.op = "distinct";
    plan.measure = distinctField;
    plan.by = [];
  } else if (
    growth &&
    (metric || meas || wantsCount) &&
    model.timeField &&
    !by.some((x) => x !== TIME_DIM)
  ) {
    plan.op = "change";
    plan.by = [TIME_DIM];
    plan.timeGrain = grain || "month";
    if (metric && !explicitAgg) plan.metricId = metric.id;
    else if (wantsCount && !moneyWord) plan.measure = undefined;
    else plan.measure = meas?.field;
    plan.title = `${metric ? metric.label : wantsCount && !moneyWord ? "Count" : meas?.label || "Value"} per ${plan.timeGrain}, with change vs the previous ${plan.timeGrain}`;
  } else if (wantsShare && !by.length && valueSpans.length && !growth) {
    plan.op = "share_of";
    plan.measure =
      wantsCount || !(moneyWord || measure) ? undefined : meas?.field;
    plan.of = filters.filter((f) =>
      valueSpans.some((s) => s.d.field === f.field),
    );
    plan.filters = filters.filter((f) => !plan.of!.includes(f));
  } else if (explicitAgg || (wantsCount && !metric)) {
    plan.op = wantsCount && !explicitAgg ? "count" : explicitAgg!;
    if (plan.op !== "count") plan.measure = (measure || money)?.field;
    if (!plan.measure && plan.op !== "count") plan.op = "count";
  } else if (metric) {
    plan.op = "metric";
    plan.metricId = metric.id;
  } else if (wantsShare && by.length) {
    plan.op = "sum";
    plan.measure = meas?.field;
    if (!meas) plan.op = "count";
  } else if (meas || moneyWord) {
    plan.op = "sum";
    plan.measure = meas?.field;
  } else if (wantsCount || by.length) plan.op = "count";
  else return null;
  if (plan.op === "avg" && !plan.measure) plan.measure = money?.field;
  if ((topN || rankDim) && !plan.rank && plan.op !== "list")
    plan.rank = { n: topN || (rankDim ? 1 : 10), dir: rankDir || "desc" };
  if (rankDim && !topN && plan.op !== "concentration")
    plan.rank = {
      n: 1,
      dir:
        rankDir ||
        (has(/\b(least|lowest|smallest|worst|fewest)\b/) ? "asc" : "desc"),
    };
  if (
    rankTimeUnit &&
    plan.op !== "list" &&
    plan.op !== "concentration" &&
    !plan.compare
  ) {
    plan.by = [TIME_DIM];
    plan.timeGrain = rankTimeUnit;
    plan.rank = {
      n: topN || 1,
      dir:
        rankDir ||
        (has(/\b(lowest|least|smallest|worst|fewest)\b/) ? "asc" : "desc"),
    };
    if (plan.op === "count" || plan.op === "distinct") plan.op = "count";
    else if (plan.op !== "metric" && !plan.measure && money) {
      plan.op = "sum";
      plan.measure = money.field;
    }
  }
  // a governed count metric that was not used as the answer still supplies its condition ("biggest lost deal")
  if (metric && plan.metricId !== metric.id && metric.type === "simple")
    for (const f of metric.filters || [])
      if (
        !filters.some(
          (x) =>
            x.field === f.field &&
            JSON.stringify(x.value) === JSON.stringify(f.value),
        )
      )
        filters.push({ ...f });
  if (wantsShare && by.length && !plan.title)
    notes.push("Showing each value's share of the total.");
  if (plan.having) {
    plan.rank = undefined;
    plan.measure = undefined;
    plan.metricId = undefined;
  }
  return { plan, cat, notes };
}

// ---------------------------------------------------------------- normalise an AI plan (or any plan) onto real names

export function normalizePlan(cats: Cat[], raw: any): AskPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const metricRefs = [
    raw.metricId,
    ...(Array.isArray(raw.metrics) ? raw.metrics : [raw.metric]),
  ]
    .filter(Boolean)
    .map(String);
  let cat =
    cats.find((c) => c.model.id === raw.modelId) ||
    cats.find(
      (c) =>
        sim(String(raw.modelId || ""), c.model.label) >= 0.7 ||
        c.model.name === raw.modelId,
    );
  if (!cat)
    for (const r of metricRefs)
      cat = cats.find((c) => resolveMetric(c, r)) || cat;
  const modelGuessed = !cat && !!raw.modelId;
  if (!cat) cat = cats.slice().sort((a, b) => b.rows.length - a.rows.length)[0];
  if (!cat) return null;
  const ops = [
    "count",
    "distinct",
    "sum",
    "avg",
    "min",
    "max",
    "median",
    "metric",
    "share_of",
    "concentration",
    "compare",
    "change",
    "list",
  ];
  const alias: Record<string, AskPlan["op"]> = {
    average: "avg",
    mean: "avg",
    total: "sum",
    ratio: "metric",
    share: "share_of",
    percent: "share_of",
    top: "sum",
    rank: "sum",
    count_distinct: "distinct",
    unique: "distinct",
    rows: "list",
    detail: "list",
    growth: "change",
    trend: "change",
    comparison: "compare",
  };
  const op = (
    ops.includes(String(raw.op))
      ? raw.op
      : alias[String(raw.op || "").toLowerCase()]
  ) as AskPlan["op"] | undefined;
  const plan: AskPlan = { modelId: cat.model.id, op: op || "sum", filters: [] };
  const mref = metricRefs.map((r) => resolveMetric(cat!, r)).find(Boolean);
  if (mref) plan.metricId = mref.id;
  const measRef = raw.measure || raw.field || raw.column;
  const meas = measRef
    ? resolveField(
        cat,
        String(measRef),
        plan.op === "distinct" ||
          raw.op === "distinct" ||
          raw.op === "count_distinct"
          ? "any"
          : "measure",
      )
    : null;
  if (meas && meas !== TIME_DIM) plan.measure = meas;
  const byRaw: any[] = Array.isArray(raw.by)
    ? raw.by
    : Array.isArray(raw.dimensions)
      ? raw.dimensions
      : raw.by || raw.dimension
        ? [raw.by || raw.dimension]
        : [];
  plan.by = byRaw
    .map((b) => resolveField(cat!, String(b), "dim"))
    .filter((x): x is string => !!x)
    .slice(0, 2);
  const unresolved: string[] = [];
  if (modelGuessed) unresolved.push(`model ${String(raw.modelId)}`);
  if (measRef && !meas && !(op === "count" || op === "metric"))
    unresolved.push(String(measRef));
  byRaw.forEach((b) => {
    if (!resolveField(cat!, String(b), "dim")) unresolved.push(String(b));
  });
  if (!mref && metricRefs.length) unresolved.push(...metricRefs);
  if (!op) plan.op = plan.metricId ? "metric" : plan.measure ? "sum" : "count";
  if (plan.op === "distinct" && !plan.measure) {
    plan.measure = plan.by?.[0];
    plan.by = [];
  }
  if (
    ["sum", "avg", "min", "max", "median"].includes(plan.op) &&
    !plan.measure
  ) {
    if (plan.metricId) plan.op = "metric";
    else
      plan.measure = (
        cat.measures.find((m) => m.type === "money" && !m.rate) ||
        cat.measures[0]
      )?.field;
    if (!plan.measure && plan.op !== "metric") plan.op = "count";
  }
  if (plan.op === "metric" && !plan.metricId)
    plan.op = plan.measure ? "sum" : "count";
  if (
    plan.by?.includes(TIME_DIM) ||
    ["day", "week", "month", "quarter", "year"].includes(raw.timeGrain)
  ) {
    plan.timeGrain = ["day", "week", "month", "quarter", "year"].includes(
      raw.timeGrain,
    )
      ? raw.timeGrain
      : "month";
    if (plan.op === "change" && !plan.by?.includes(TIME_DIM))
      plan.by = [TIME_DIM];
  }
  for (const f of Array.isArray(raw.filters) ? raw.filters : []) {
    const field = resolveField(cat, String(f?.field ?? ""), "any");
    if (!field || field === TIME_DIM) {
      if (!field) unresolved.push(String(f?.field ?? ""));
      continue;
    }
    const opx = [
      "eq",
      "neq",
      "in",
      "nin",
      "gt",
      "gte",
      "lt",
      "lte",
      "contains",
      "between",
    ].includes(f.op)
      ? f.op
      : Array.isArray(f.value)
        ? "in"
        : "eq";
    const isDim = cat.dims.some((d) => d.field === field);
    const val = isDim
      ? Array.isArray(f.value)
        ? f.value
            .map((v: any) => resolveValue(cat!, field, v))
            .filter((v: any) => v != null)
        : resolveValue(cat!, field, f.value)
      : f.value;
    if (val == null || (Array.isArray(val) && !val.length)) {
      unresolved.push(`${f.field} = ${JSON.stringify(f.value)}`);
      continue;
    }
    plan.filters!.push({ field, op: opx, value: val });
  }
  if (raw.dateRange && (raw.dateRange.from || raw.dateRange.to))
    plan.dateRange = {
      from: raw.dateRange.from || undefined,
      to: raw.dateRange.to || undefined,
    };
  if (
    raw.having &&
    Number.isFinite(Number(raw.having.value)) &&
    plan.by?.length
  )
    plan.having = {
      op: ["gt", "gte", "lt", "lte", "eq"].includes(raw.having.op)
        ? raw.having.op
        : "gt",
      value: Number(raw.having.value),
      asCount: !!raw.having.asCount,
    };
  if (raw.rank?.n || raw.limit || raw.topN) {
    plan.rank = {
      n: Math.max(
        1,
        Math.min(
          1000,
          parseInt(String(raw.rank?.n ?? raw.limit ?? raw.topN), 10) || 10,
        ),
      ),
      dir: raw.rank?.dir === "asc" || raw.sort?.dir === "asc" ? "asc" : "desc",
    };
  }
  if (plan.op === "concentration")
    plan.topN = Math.max(
      1,
      parseInt(String(raw.topN ?? raw.rank?.n ?? raw.limit ?? 1), 10) || 1,
    );
  if (plan.op === "compare") {
    const field = resolveField(
      cat,
      String(raw.compare?.field || plan.by?.[0] || ""),
      "dim",
    );
    const vals = (raw.compare?.values || [])
      .map((v: any) => (field ? resolveValue(cat!, field, v) : null))
      .filter(Boolean);
    if (field && vals.length === 2) {
      plan.compare = { field, values: [vals[0], vals[1]] };
      plan.by = [field];
    } else plan.op = plan.measure ? "sum" : "count";
  }
  if (plan.op === "share_of") {
    plan.of = plan.filters;
    plan.filters = [];
    if (!plan.of?.length) plan.op = plan.measure ? "sum" : "count";
  }
  if (Array.isArray(raw.columns))
    plan.columns = raw.columns
      .map((c: any) => resolveField(cat!, String(c), "any"))
      .filter((x: any): x is string => !!x && x !== TIME_DIM);
  if (raw.title) plan.title = String(raw.title).slice(0, 120);
  if (unresolved.length) plan.unresolved = unresolved;
  return plan;
}

// ---------------------------------------------------------------- execution

let seq = 0;
const adhoc = (
  cat: Cat,
  name: string,
  label: string,
  agg: Metric["agg"],
  field: string | undefined,
  format: Metric["format"],
): Metric => ({
  id: `adhoc_${name}_${++seq}`,
  workspaceId: "",
  modelId: cat.model.id,
  name,
  label,
  type: "simple",
  agg,
  field,
  format,
  description: label,
  additivity: "non_additive",
  version: 1,
});
const fmtOf = (f: string | undefined, cat: Cat): Metric["format"] => {
  const m = cat.measures.find((x) => x.field === f);
  return !m
    ? "integer"
    : m.type === "money"
      ? "currency"
      : m.rate
        ? "percent"
        : m.type === "integer"
          ? "integer"
          : "number";
};
const label = (cat: Cat, f?: string) =>
  f === TIME_DIM
    ? cat.model.fields.find((x) => x.name === cat.model.timeField)?.label ||
      "Date"
    : cat.model.fields.find((x) => x.name === f)?.label || f || "";
const OPLABEL: Record<string, string> = {
  sum: "Total",
  avg: "Average",
  min: "Smallest",
  max: "Largest",
  median: "Median",
};

function describeFilters(
  cat: Cat,
  filters: Filter[] = [],
  dr?: AskPlan["dateRange"],
) {
  const parts = filters.map(
    (f) =>
      `${label(cat, f.field)} ${f.op === "eq" ? "=" : f.op === "neq" ? "≠" : f.op === "in" ? "is one of" : f.op === "nin" ? "is none of" : f.op === "gt" ? ">" : f.op === "gte" ? "≥" : f.op === "lt" ? "<" : f.op === "lte" ? "≤" : f.op} ${Array.isArray(f.value) ? f.value.join(", ") : f.value}`,
  );
  if (dr?.from || dr?.to)
    parts.push(
      `${label(cat, cat.model.timeField)} ${dr.from || "…"} to ${dr.to || "…"}`,
    );
  return parts.join("; ");
}

const empty = (r: QueryResult) =>
  !r.rows.length ||
  r.rows.every((x) =>
    Object.entries(x).every(
      ([k, v]) =>
        r.columns.find((c) => c.name === k)?.kind !== "metric" || v == null,
    ),
  );

export function executePlan(
  ws: Workspace,
  cat: Cat,
  plan: AskPlan,
  allMetrics: Metric[],
  notes: string[] = [],
): AskResult {
  const model = cat.model;
  const mm: Record<string, Metric> = Object.fromEntries(
    allMetrics.map((m) => [m.id, m]),
  );
  const created: Metric[] = [];
  const mk = (
    ...a: Parameters<typeof adhoc> extends [any, ...infer R] ? R : never
  ) => {
    const m = adhoc(
      cat,
      ...(a as [
        string,
        string,
        Metric["agg"],
        string | undefined,
        Metric["format"],
      ]),
    );
    mm[m.id] = m;
    created.push(m);
    return m;
  };
  const by = (plan.by || []).filter(Boolean);
  const dimsNoTime = by.filter((d) => d !== TIME_DIM);
  const grain = plan.timeGrain || "month";
  const filters = plan.filters || [];
  let subject: Metric;
  let title = plan.title || "";
  const mlabel = plan.measure ? label(cat, plan.measure) : "";
  const countM = () =>
    mk(
      "count",
      model.domain === "pipeline" ? "Deals" : "Records",
      "count",
      undefined,
      "integer",
    );
  switch (plan.op) {
    case "metric":
    case "change":
      subject =
        plan.metricId && mm[plan.metricId]
          ? mm[plan.metricId]
          : plan.measure
            ? mk(
                "sum",
                `Total ${mlabel}`,
                "sum",
                plan.measure,
                fmtOf(plan.measure, cat),
              )
            : countM();
      break;
    case "distinct":
      subject = mk(
        "distinct",
        `Distinct ${mlabel}`,
        "count_distinct",
        plan.measure,
        "integer",
      );
      break;
    case "sum":
    case "avg":
    case "min":
    case "max":
    case "median":
      subject = mk(
        plan.op,
        `${OPLABEL[plan.op]} ${mlabel}`,
        plan.op,
        plan.measure,
        fmtOf(plan.measure, cat),
      );
      break;
    case "share_of":
      subject = plan.measure
        ? mk(
            "sum",
            `Total ${mlabel}`,
            "sum",
            plan.measure,
            fmtOf(plan.measure, cat),
          )
        : countM();
      break;
    default:
      subject =
        plan.measure && plan.op !== "count"
          ? mk(
              "sum",
              `Total ${mlabel}`,
              "sum",
              plan.measure,
              fmtOf(plan.measure, cat),
            )
          : countM();
  }
  const spec: QuerySpec = {
    modelId: model.id,
    metrics: [subject.id],
    dimensions: by,
    filters,
    dateRange: plan.dateRange,
    timeGrain: by.includes(TIME_DIM) ? grain : undefined,
  };
  let chart: WidgetType = "kpi";
  let kpi: AskResult["kpi"];
  let explanation = "";
  let extraNote = "";
  const run = (s: QuerySpec) => runQuery(cat.rows, model, mm, s);
  const withNatural = (s: QuerySpec) => {
    const d = (s.dimensions || [])[0];
    if (d && d !== TIME_DIM) {
      const counts = new Map<string, number>();
      for (const r of cat.rows)
        if (r[d] != null && r[d] !== "")
          counts.set(String(r[d]), (counts.get(String(r[d])) || 0) + 1);
      const prob = model.fields.find(
        (f) => /prob|likelihood/i.test(f.name) && f.type !== "string",
      )?.name;
      if (
        /stage|status|phase|outcome|step|state|funnel|result/i.test(
          `${d} ${label(cat, d)}`,
        )
      ) {
        const o = naturalOrder(
          Array.from(counts, ([value, n]) => ({ value, n })),
          d,
          cat.rows,
          prob,
        );
        if (o) s.order = o;
      }
    }
    return s;
  };
  let result: QueryResult;
  let nTable: QueryResult | undefined;
  const sortBy = (m: Metric, dir: "asc" | "desc") => ({ by: m.id, dir });

  if (plan.op === "list") {
    const cols = (
      plan.columns && plan.columns.length
        ? plan.columns
        : model.fields
            .filter((f) => !INTERNAL.test(f.name) && !/_month$/.test(f.name))
            .map((f) => f.name)
    ).slice(0, 14);
    const sortField =
      plan.measure && !cols.includes(plan.measure)
        ? [plan.measure, ...cols]
        : cols;
    const s: QuerySpec = {
      modelId: model.id,
      metrics: [],
      filters,
      dateRange: plan.dateRange,
      detail: { columns: sortField },
      limit: plan.rank?.n || 50,
      sort: plan.measure
        ? { by: plan.measure, dir: plan.rank?.dir || "desc" }
        : undefined,
    };
    result = run(s);
    Object.assign(spec, s);
    chart = "table";
    title ||= `${plan.rank?.dir === "asc" ? "Lowest" : "Top"} ${model.domain === "pipeline" ? "deals" : "rows"}${plan.measure ? ` by ${label(cat, plan.measure)}` : ""}`;
    explanation = `${result.rowCount.toLocaleString("en-US")} row${result.rowCount === 1 ? "" : "s"} match${result.rowCount === 1 ? "es" : ""}${result.truncated ? `; showing the first ${result.rows.length}` : ""}.`;
  } else if (plan.compare && plan.op !== "concentration") {
    const { field, values } = plan.compare;
    const s: QuerySpec = {
      ...spec,
      dimensions: [field],
      filters: [
        ...filters.filter((f) => f.field !== field),
        { field, op: "in", value: values },
      ],
    };
    result = run(s);
    Object.assign(spec, s);
    chart = "bar";
    const a = result.rows.find((r) => r[field] === values[0]);
    const b = result.rows.find((r) => r[field] === values[1]);
    const va = a ? (a[subject.id] as number | null) : null;
    const vb = b ? (b[subject.id] as number | null) : null;
    title ||= `${values[0]} vs ${values[1]}`;
    explanation =
      `${subject.label} for ${values[0]}: ${fmtN(va, subject.format)}; for ${values[1]}: ${fmtN(vb, subject.format)}.` +
      (va != null && vb != null && vb !== 0
        ? ` ${values[0]} is ${va >= vb ? "+" : ""}${(((va - vb) / Math.abs(vb)) * 100).toFixed(1)}% vs ${values[1]} (${(va / vb).toFixed(2)}×, difference ${fmtN(va - vb, subject.format)}).`
        : "");
    const pct = mk("share", "% of the two", "sum", undefined, "percent");
    void pct;
  } else if (plan.op === "concentration") {
    const d = by[0];
    const n = plan.topN || 1;
    const share = adhoc(
      cat,
      "top_share",
      `Top ${n === 1 ? "" : n + " "}${label(cat, d)} share of ${subject.label}`.replace(
        /\s+/g,
        " ",
      ),
      "sum",
      undefined,
      "percent",
    );
    Object.assign(share, {
      type: "share",
      numerator: subject.id,
      shareField: d,
      shareTop: n,
      agg: undefined,
    });
    mm[share.id] = share;
    created.push(share);
    const part = mk(
      "part",
      `Share of ${subject.label}`,
      "sum",
      undefined,
      "percent",
    );
    Object.assign(part, {
      type: "share",
      numerator: subject.id,
      agg: undefined,
    });
    const s: QuerySpec = {
      modelId: model.id,
      metrics: [subject.id, part.id],
      dimensions: [d],
      filters,
      dateRange: plan.dateRange,
      sort: sortBy(subject, "desc"),
      limit: Math.max(10, n),
    };
    result = run(s);
    Object.assign(spec, s);
    const k = run({
      modelId: model.id,
      metrics: [share.id, subject.id],
      dimensions: [],
      filters,
      dateRange: plan.dateRange,
    });
    const v = k.rows[0]?.[share.id] ?? null;
    kpi = { value: v, format: "percent", label: share.label };
    const topRows = result.rows.slice(0, n);
    chart = "hbar";
    title ||= share.label;
    explanation = `The top ${n === 1 ? label(cat, d).toLowerCase() : n + " " + label(cat, d).toLowerCase() + " values"} (${topRows.map((r) => r[d]).join(", ")}) account for ${v == null ? "—" : (v * 100).toFixed(1) + "%"} of ${subject.label.toLowerCase()} (${fmtN(
      topRows.reduce((a, r) => a + (Number(r[subject.id]) || 0), 0),
      subject.format,
    )} of ${fmtN(k.rows[0]?.[subject.id] ?? null, subject.format)}).`;
  } else if (plan.op === "change") {
    const s: QuerySpec = { ...spec, dimensions: [TIME_DIM], timeGrain: grain };
    result = run(s);
    Object.assign(spec, s);
    const chg = mk(
      "change",
      `Change vs previous ${grain}`,
      "sum",
      undefined,
      "percent",
    );
    result.columns.push({
      name: chg.id,
      label: chg.label,
      kind: "metric",
      format: "percent",
    });
    let prev: number | null = null;
    for (const r of result.rows) {
      const cur = r[subject.id] as number | null;
      r[chg.id] =
        prev != null && cur != null && prev !== 0
          ? (cur - prev) / Math.abs(prev)
          : null;
      prev = cur;
    }
    chart = "combo";
    const last = result.rows[result.rows.length - 1];
    const before = result.rows[result.rows.length - 2];
    title ||= `${subject.label} per ${grain}, with change vs the previous ${grain}`;
    explanation =
      last && before
        ? `Latest ${grain} (${last[TIME_DIM]}): ${fmtN(last[subject.id], subject.format)}; previous (${before[TIME_DIM]}): ${fmtN(before[subject.id], subject.format)}; change ${last[chg.id] == null ? "—" : (last[chg.id] * 100).toFixed(1) + "%"}.`
        : `${result.rows.length} ${grain}(s).`;
  } else if (plan.op === "share_of") {
    const part = run({
      ...spec,
      dimensions: [],
      filters: [...filters, ...(plan.of || [])],
    });
    const whole = run({ ...spec, dimensions: [], filters });
    const pv = part.rows[0]?.[subject.id] as number | null;
    const wv = whole.rows[0]?.[subject.id] as number | null;
    const v = pv != null && wv ? pv / wv : null;
    const pm = mk("pct", `% of ${subject.label}`, "sum", undefined, "percent");
    result = {
      columns: [
        { name: "what", label: "", kind: "dimension" },
        {
          name: subject.id,
          label: subject.label,
          kind: "metric",
          format: subject.format,
        },
        { name: pm.id, label: "% of total", kind: "metric", format: "percent" },
      ],
      rows: [
        {
          what: describeFilters(cat, plan.of) || "Matching",
          [subject.id]: pv,
          [pm.id]: v,
        },
        { what: "All (without that condition)", [subject.id]: wv, [pm.id]: 1 },
      ],
      totals: {},
      rowCount: 2,
      truncated: false,
    };
    kpi = {
      value: v,
      format: "percent",
      label: `${describeFilters(cat, plan.of)}: share of ${subject.label.toLowerCase()}`,
    };
    spec.filters = [...filters, ...(plan.of || [])];
    title ||= `${describeFilters(cat, plan.of)}: share of ${subject.label.toLowerCase()}`;
    explanation = `${fmtN(pv, subject.format)} of ${fmtN(wv, subject.format)} = ${v == null ? "—" : (v * 100).toFixed(1) + "%"}.`;
    chart = "kpi";
  } else {
    // count / sum / avg / ... / distinct / governed metric, optionally grouped
    const s: QuerySpec = withNatural({ ...spec });
    if (by.length && !plan.rank && by[0] !== TIME_DIM && !s.order)
      s.sort = sortBy(subject, "desc");
    if (plan.rank && by.length) {
      s.sort = sortBy(subject, plan.rank.dir);
      s.limit = plan.rank.n;
      delete s.order;
    }
    if (plan.rank && !by.length)
      extraNote = "No grouping field was named, so the ranking was skipped.";
    result = run(s);
    Object.assign(spec, s);
    const hv = plan.having;
    if (hv && by.length) {
      const pass = (n: any) =>
        n != null &&
        (hv.op === "gt"
          ? n > hv.value
          : hv.op === "gte"
            ? n >= hv.value
            : hv.op === "lt"
              ? n < hv.value
              : hv.op === "lte"
                ? n <= hv.value
                : n === hv.value);
      result.rows = result.rows.filter((r) => pass(r[subject.id]));
      result.rowCount = result.rows.length;
    }
    if (
      by.length &&
      !by.includes(TIME_DIM) &&
      result.rows.some((r) => r[subject.id] != null)
    ) {
      // groups with no matching rows (e.g. a "lost value" bar for deals that are not lost) are not answers;
      // nor are zeros of a conditional measure ("open value" of closed stages)
      const conditional =
        "field" in subject &&
        !!subject.field &&
        (cat.model.derive || []).some(
          (d) => d.field === subject.field && d.kind === "if_true",
        );
      result.rows = result.rows.filter(
        (r) => r[subject.id] != null && !(conditional && r[subject.id] === 0),
      );
      result.rowCount = result.rows.length;
    }
    if (!by.length) {
      kpi = {
        value: (result.rows[0]?.[subject.id] as number | null) ?? null,
        format: subject.format,
        label: subject.label,
      };
      chart = "kpi";
      explanation = `${subject.label}: ${fmtN(kpi.value, subject.format)}.`;
    } else {
      chart = by.includes(TIME_DIM)
        ? by.length > 1
          ? "stacked"
          : "line"
        : by.length > 1
          ? "stacked"
          : result.rows.length > 7 || plan.rank
            ? "hbar"
            : "bar";
      if (plan.rank && result.rows[0])
        explanation = `${plan.rank.dir === "asc" ? "Lowest" : "Highest"} ${label(cat, by[0]).toLowerCase()}: ${result.rows[0][by[0]]} (${fmtN(result.rows[0][subject.id], subject.format)}).`;
      else
        explanation = `${result.rows.length} ${label(cat, by[0]).toLowerCase()} value${result.rows.length === 1 ? "" : "s"}, ${plan.rank ? "ranked" : "all listed"}.`;
      if (plan.having) {
        const hv = plan.having;
        const word = {
          gt: "more than",
          gte: "at least",
          lt: "fewer than",
          lte: "at most",
          eq: "exactly",
        }[hv.op];
        const names = result.rows
          .slice(0, 12)
          .map((r) => r[by[0]])
          .join(", ");
        explanation = `${result.rows.length} ${label(cat, by[0]).toLowerCase()} value${result.rows.length === 1 ? " has" : "s have"} ${word} ${hv.value} ${subject.label.toLowerCase()}${result.rows.length ? `: ${names}${result.rows.length > 12 ? ", …" : ""}` : ""}.`;
        if (hv.asCount)
          kpi = {
            value: result.rows.length,
            format: "integer",
            label: `${label(cat, by[0])} values with ${word} ${hv.value} ${subject.label.toLowerCase()}`,
          };
      }
    }
    title ||= `${subject.label}${by.length ? " by " + by.map((b) => label(cat, b)).join(" & ") + (by.includes(TIME_DIM) ? ` (${grain})` : "") : ""}`;
  }

  // The table of every value: count, sum and % of total for the first grouping field.
  const g = dimsNoTime[0] || (plan.compare ? plan.compare.field : undefined);
  if (g && plan.op !== "list") {
    const money =
      cat.measures.find((m) => m.type === "money" && !m.rate) ||
      cat.measures.find((m) => !m.rate);
    const sumField =
      plan.measure &&
      cat.measures.find((m) => m.field === plan.measure && !m.rate)
        ? plan.measure
        : money?.field;
    const cnt = mk("count", "Count", "count", undefined, "integer");
    const mcols: Metric[] = [cnt];
    let sm: Metric | undefined;
    if (sumField) {
      sm = mk(
        "sum",
        `Sum of ${label(cat, sumField)}`,
        "sum",
        sumField,
        fmtOf(sumField, cat),
      );
      mcols.push(sm);
      const pc = mk(
        "pct",
        `% of ${label(cat, sumField)}`,
        "sum",
        undefined,
        "percent",
      );
      Object.assign(pc, { type: "share", numerator: sm.id, agg: undefined });
      mcols.push(pc);
    }
    const pcount = mk("pctn", "% of count", "sum", undefined, "percent");
    Object.assign(pcount, { type: "share", numerator: cnt.id, agg: undefined });
    mcols.push(pcount);
    const extra =
      mm[subject.id] && !mcols.includes(subject) && subject.type !== "simple"
        ? [subject]
        : [];
    const ts: QuerySpec = withNatural({
      modelId: model.id,
      metrics: [...extra, ...mcols].map((m) => m.id),
      dimensions: [g],
      filters: [
        ...(spec.filters || []),
        ...(plan.op === "metric" && subject.type === "simple"
          ? subject.filters || []
          : []),
      ],
      dateRange: plan.dateRange,
      limit: 2000,
    });
    if (!ts.order) ts.sort = { by: (sm || cnt).id, dir: "desc" };
    nTable = run(ts);
    if (plan.having) {
      const hv = plan.having;
      nTable.rows = nTable.rows.filter((r) => {
        const n = r[cnt.id] as number;
        return hv.op === "gt"
          ? n > hv.value
          : hv.op === "gte"
            ? n >= hv.value
            : hv.op === "lt"
              ? n < hv.value
              : hv.op === "lte"
                ? n <= hv.value
                : n === hv.value;
      });
      nTable.rowCount = nTable.rows.length;
    }
  }

  // Fallbacks: nothing matched → drop the filters → raw table.
  let source: AskResult["calc"]["source"] = "cleaned";
  let notice: string | undefined;
  const failed =
    plan.op === "list"
      ? !result.rows.length
      : kpi
        ? kpi.value == null &&
          !result.rows.some((r) =>
            Object.values(r).some((v) => typeof v === "number" && v),
          )
        : empty(result);
  const matched = (() => {
    try {
      return (
        run({
          modelId: model.id,
          metrics: [mk("c", "n", "count", undefined, "integer").id],
          dimensions: [],
          filters: spec.filters,
          dateRange: spec.dateRange,
        }).rows[0]?.[created[created.length - 1].id] ?? 0
      );
    } catch {
      return 0;
    }
  })();
  let finalResult = result;
  if (failed && ((spec.filters || []).length || spec.dateRange)) {
    const dropped = describeFilters(cat, spec.filters, spec.dateRange);
    const plan2: AskPlan = {
      ...plan,
      filters: [],
      dateRange: undefined,
      of: plan.op === "share_of" ? undefined : plan.of,
      op: plan.op === "share_of" ? "sum" : plan.op,
    };
    const r2 = executePlan(ws, cat, plan2, allMetrics, notes);
    if (!empty(r2.result) || r2.kpi?.value != null) {
      r2.calc.source = "cleaned (filters ignored)";
      r2.notice = `No rows matched “${dropped}” in the cleaned data (${cat.rows.length.toLocaleString("en-US")} rows), so the answer below ignores those conditions.`;
      return r2;
    }
  }
  if (failed) {
    const raw = rawFallback(ws, cat, plan);
    if (raw) {
      source = "raw";
      notice =
        "The cleaned data had nothing for this question, so it was calculated on the raw uploaded table (values are as typed, not cleaned).";
      finalResult = raw;
      nTable = raw;
    }
  }
  const rawRows = list<Dataset>("dataset", ws.id)
    .filter((d) => d.mapping?.modelId === model.id)
    .reduce((a, d) => a + d.rowCount, 0);
  return {
    plan,
    chart,
    title: title || "Answer",
    explanation: [explanation, extraNote, ...notes].filter(Boolean).join(" "),
    result: finalResult,
    kpi,
    table: nTable,
    metrics: created,
    spec,
    calc: {
      source,
      rows: cat.rows.length,
      matched: Number(matched),
      rawRows,
      label:
        source === "raw"
          ? `raw data (${rawRows.toLocaleString("en-US")} rows)`
          : `cleaned data (${cat.rows.length.toLocaleString("en-US")} rows${spec.filters?.length || spec.dateRange ? `, ${Number(matched).toLocaleString("en-US")} match` : ""})`,
    },
    notice,
  };
}

const fmtN = (v: any, f?: Metric["format"]) => {
  if (v == null || !isFinite(v)) return "—";
  if (f === "percent") return `${(v * 100).toFixed(1)}%`;
  if (f === "currency") return `${Math.round(v).toLocaleString("en-US")}`;
  return Number.isInteger(v)
    ? v.toLocaleString("en-US")
    : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
};

/** Last resort: group the raw uploaded rows by the raw column of the first grouping field. */
function rawFallback(
  ws: Workspace,
  cat: Cat,
  plan: AskPlan,
): QueryResult | null {
  const sets = list<Dataset>("dataset", ws.id).filter(
    (d) => d.mapping?.modelId === cat.model.id,
  );
  if (!sets.length) return null;
  const g = (plan.by || []).find((d) => d !== TIME_DIM);
  const rows: Row[] = [];
  const groups = new Map<string, { n: number; sum: number }>();
  for (const ds of sets) {
    const gc = g ? ds.mapping!.columns[g]?.source : undefined;
    const mc = plan.measure
      ? ds.mapping!.columns[plan.measure]?.source
      : cat.model.fields.find((f) => f.type === "money")?.name
        ? ds.mapping!.columns[
            cat.model.fields.find((f) => f.type === "money")!.name
          ]?.source
        : undefined;
    for (const r of getRows(ds.id)) {
      const k = gc ? nk(String(r[gc] ?? "")) || "(blank)" : "All";
      const e = groups.get(k) || { n: 0, sum: 0 };
      e.n++;
      const v = mc ? parseNumber(r[mc]) : null;
      if (v != null) e.sum += v;
      groups.set(k, e);
    }
    void rows;
  }
  const out = Array.from(groups, ([k, e]) => ({
    [g || "what"]: k,
    count: e.n,
    sum: e.sum,
  }));
  const tot = out.reduce((a, r) => a + r.count, 0) || 1;
  return {
    columns: [
      { name: g || "what", label: g ? label(cat, g) : "", kind: "dimension" },
      { name: "count", label: "Count", kind: "metric", format: "integer" },
      { name: "sum", label: "Sum", kind: "metric", format: "number" },
      { name: "pct", label: "% of count", kind: "metric", format: "percent" },
    ],
    rows: out
      .sort((a, b) => b.count - a.count)
      .map((r) => ({ ...r, pct: r.count / tot })),
    totals: {},
    rowCount: out.length,
    truncated: false,
  };
}
