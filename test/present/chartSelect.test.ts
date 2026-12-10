import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-charts-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const {
  profileModel,
  recommend,
  selectDiverse,
  evaluate,
  switchType,
  stageOrder,
  resultProblem,
} = await import("../../shared/chartSelect.ts");
const { geoProfile, resolveCountry, resolveState } =
  await import("../../shared/geo.ts");
const { trendForecast, nextPeriods } = await import("../../shared/forecast.ts");

type F = { name: string; type: string; role: string; label?: string };

// Deterministic pseudo-random numbers so picks are stable.
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

function model(name: string, fields: F[], timeField?: string): any {
  return {
    id: `mdl_${name}`,
    workspaceId: "ws",
    name,
    label: name.replace(/_/g, " "),
    description: "",
    fields: fields.map((f) => ({ label: f.label || f.name, ...f })),
    timeField,
    keyFields: [],
    dedupeAcrossSources: false,
    resolve: [],
    maxRejectRate: 1,
  };
}
let mid = 0;
function metric(m: any, name: string, extra: any): any {
  return {
    id: `met_${++mid}`,
    workspaceId: "ws",
    modelId: m.id,
    name,
    label: extra.label || name,
    type: "simple",
    format: "number",
    description: "",
    additivity: "additive",
    version: 1,
    ...extra,
  };
}
const sum = (m: any, field: string, label: string, format = "currency") =>
  metric(m, `total_${field}`, { agg: "sum", field, label, format });
const count = (m: any, label = "Records") =>
  metric(m, "records", { agg: "count", label, format: "integer" });

function picks(m: any, rows: any[], metrics: any[], max = 10) {
  const P = profileModel(m, rows, metrics);
  return selectDiverse(recommend(P), { max, minScore: 0.45 }).map(
    (c) => c.widget,
  );
}
const types = (ws: any[]) => ws.map((w) => w.type);
const month = (i: number) =>
  `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-15`;

// ------------------------------------------------------------------ datasets
function salesData() {
  const r = rng(7);
  const m = model(
    "sales_orders",
    [
      { name: "date", type: "date", role: "time" },
      { name: "country", type: "string", role: "dimension", label: "Country" },
      { name: "channel", type: "string", role: "dimension", label: "Channel" },
      {
        name: "category",
        type: "string",
        role: "dimension",
        label: "Category",
      },
      { name: "product", type: "string", role: "dimension", label: "Product" },
      { name: "amount", type: "money", role: "measure", label: "Amount" },
      { name: "qty", type: "integer", role: "measure", label: "Quantity" },
    ],
    "date",
  );
  const countries = [
    "United States",
    "Germany",
    "France",
    "India",
    "Brazil",
    "Japan",
    "UK",
    "Canada",
  ];
  const channels = ["Online", "Retail", "Partner"];
  const cats = ["Furniture", "Tech", "Supplies"];
  const rows = [];
  for (let i = 0; i < 1200; i++) {
    const p = Math.floor(r() * 18);
    const qty = 1 + Math.floor(r() * 9);
    rows.push({
      date: month(Math.floor(r() * 18)),
      country: countries[Math.floor(r() * r() * countries.length)],
      channel: channels[Math.floor(r() * 3)],
      category: cats[p % 3],
      product: `Product ${String.fromCharCode(65 + p)}`,
      qty,
      amount: Math.round(qty * (20 + p * 15) * (0.8 + r() * 0.4) * 100) / 100,
    });
  }
  return {
    m,
    rows,
    metrics: [
      sum(m, "amount", "Revenue"),
      sum(m, "qty", "Units", "integer"),
      count(m, "Orders"),
    ],
  };
}

function hrData() {
  const r = rng(11);
  const m = model("hr_roster", [
    { name: "employee", type: "string", role: "dimension", label: "Employee" },
    { name: "employee_id", type: "string", role: "key", label: "Employee ID" },
    {
      name: "department",
      type: "string",
      role: "dimension",
      label: "Department",
    },
    { name: "location", type: "string", role: "dimension", label: "Office" },
    { name: "salary", type: "money", role: "measure", label: "Salary" },
    { name: "age", type: "integer", role: "measure", label: "Age" },
  ]);
  const depts = ["Sales", "Engineering", "Finance", "Support", "Marketing"];
  const offices = ["London", "Austin", "Pune"];
  const rows = Array.from({ length: 120 }, (_, i) => ({
    employee: `Person ${i}`,
    employee_id: `E${1000 + i}`,
    department: depts[i % 5],
    location: offices[Math.floor(r() * 3)],
    salary: 40000 + Math.round(r() * 80000),
    age: 22 + Math.floor(r() * 40),
  }));
  return {
    m,
    rows,
    metrics: [
      count(m, "Headcount"),
      sum(m, "salary", "Salary cost"),
      sum(m, "age", "Total age", "integer"),
    ],
  };
}

function budgetData() {
  const r = rng(5);
  const m = model(
    "budget_vs_actual",
    [
      { name: "month", type: "date", role: "time" },
      {
        name: "cost_center",
        type: "string",
        role: "dimension",
        label: "Cost center",
      },
      { name: "budget", type: "money", role: "measure", label: "Budget" },
      { name: "actual", type: "money", role: "measure", label: "Actual" },
    ],
    "month",
  );
  const ccs = ["IT", "HR", "Facilities", "Marketing", "Travel", "Legal"];
  const rows = [];
  for (let i = 0; i < 12; i++)
    for (const c of ccs) {
      const b = 10000 + ccs.indexOf(c) * 3000;
      rows.push({
        month: month(i),
        cost_center: c,
        budget: b,
        actual: Math.round(b * (0.8 + r() * 0.45)),
      });
    }
  return {
    m,
    rows,
    metrics: [sum(m, "actual", "Actual spend"), sum(m, "budget", "Budget")],
  };
}

function cashData() {
  const r = rng(3);
  const m = model(
    "cash_ledger",
    [
      { name: "date", type: "date", role: "time" },
      {
        name: "category",
        type: "string",
        role: "dimension",
        label: "Category",
      },
      { name: "net", type: "money", role: "measure", label: "Net amount" },
    ],
    "date",
  );
  const cats: [string, number][] = [
    ["Customer receipts", 1],
    ["Payroll", -1],
    ["Rent", -1],
    ["Software", -1],
    ["Taxes", -1],
    ["Interest", 1],
  ];
  const rows = [];
  for (let i = 0; i < 300; i++) {
    const [c, sgn] = cats[Math.floor(r() * cats.length)];
    rows.push({
      date: month(Math.floor(r() * 12)),
      category: c,
      net: sgn * Math.round(500 + r() * 5000),
    });
  }
  return { m, rows, metrics: [sum(m, "net", "Net cash flow")] };
}

function funnelData() {
  const m = model("marketing_leads", [
    { name: "lead", type: "string", role: "dimension", label: "Lead" },
    { name: "stage", type: "string", role: "dimension", label: "Stage" },
    { name: "source", type: "string", role: "dimension", label: "Source" },
    { name: "value", type: "money", role: "measure", label: "Value" },
  ]);
  const plan: [string, number][] = [
    ["Lead", 400],
    ["Qualified", 180],
    ["Proposal", 90],
    ["Negotiation", 40],
    ["Won", 25],
    ["Lost", 60],
  ];
  const rows: any[] = [];
  let n = 0;
  for (const [s, k] of plan)
    for (let i = 0; i < k; i++)
      rows.push({
        lead: `L${n++}`,
        stage: s,
        source: ["Web", "Event", "Referral"][n % 3],
        value: 1000 + (n % 7) * 250,
      });
  return {
    m,
    rows,
    metrics: [count(m, "Leads"), sum(m, "value", "Pipeline value")],
  };
}

function surveyData() {
  const r = rng(9);
  const m = model("survey_responses", [
    { name: "question", type: "string", role: "dimension", label: "Question" },
    { name: "segment", type: "string", role: "dimension", label: "Segment" },
    { name: "score", type: "number", role: "measure", label: "Score" },
  ]);
  const qs = [
    "Ease of use",
    "Support",
    "Price",
    "Speed",
    "Reliability",
    "Docs",
  ];
  const segs = ["SMB", "Mid-market", "Enterprise", "Public sector"];
  const rows = [];
  for (let i = 0; i < 600; i++) {
    const q = i % 6;
    const seg = Math.floor(r() * 4);
    // Scores differ by question and segment, as in real surveys.
    const mean = 1.8 + q * 0.45 + (seg === 2 ? -0.6 : seg * 0.2);
    rows.push({
      question: qs[q],
      segment: segs[seg],
      score: Math.max(1, Math.min(5, Math.round(mean + (r() - 0.5) * 1.5))),
    });
  }
  return {
    m,
    rows,
    metrics: [
      count(m, "Responses"),
      metric(m, "avg_score", {
        agg: "avg",
        field: "score",
        label: "Avg score (1-5) %",
        format: "number",
        additivity: "non_additive",
      }),
    ],
  };
}

function usStateData() {
  const m = model("store_sales_by_state", [
    { name: "state", type: "string", role: "dimension", label: "State" },
    { name: "store", type: "string", role: "dimension", label: "Store" },
    { name: "sales", type: "money", role: "measure", label: "Sales" },
  ]);
  const states = ["CA", "TX", "NY", "Florida", "Illinois", "WA", "GA", "Ohio"];
  const rows = Array.from({ length: 80 }, (_, i) => ({
    state: states[i % 8],
    store: `Store ${i}`,
    sales: 1000 + i * 37,
  }));
  return { m, rows, metrics: [sum(m, "sales", "Sales")] };
}

function inventoryData() {
  const r = rng(13);
  const m = model("inventory_snapshot", [
    { name: "sku", type: "string", role: "dimension", label: "SKU name" },
    {
      name: "warehouse",
      type: "string",
      role: "dimension",
      label: "Warehouse",
    },
    {
      name: "family",
      type: "string",
      role: "dimension",
      label: "Product family",
    },
    {
      name: "on_hand",
      type: "integer",
      role: "measure",
      label: "Units on hand",
    },
    {
      name: "stock_value",
      type: "money",
      role: "measure",
      label: "Stock value",
    },
  ]);
  const whs = ["North DC", "South DC", "West DC", "East DC"];
  const rows = [];
  for (let s = 0; s < 30; s++)
    for (const w of whs) {
      const u = Math.round(r() * 500);
      rows.push({
        sku: `Item ${s}`,
        warehouse: w,
        family: ["Chairs", "Desks", "Lamps", "Cables"][s % 4],
        on_hand: u,
        stock_value: Math.round(u * (5 + s * 3) * (0.7 + r() * 0.6)),
      });
    }
  return {
    m,
    rows,
    metrics: [
      sum(m, "on_hand", "Units", "integer"),
      sum(m, "stock_value", "Stock value"),
    ],
  };
}

// --------------------------------------------------------------------- tests
test("sales: trend with forecast, map for countries, share and ranking", () => {
  const { m, rows, metrics } = salesData();
  const ws = picks(m, rows, metrics);
  const t = types(ws);
  const trend = ws.find((w) => w.type === "area" && w.dimension === "__time");
  assert.ok(trend, `no trend in ${t}`);
  assert.equal(trend.showForecast, true);
  assert.equal(trend.showTrend, true);
  assert.ok(
    ws.some(
      (w) => w.type === "map" && w.dimension === "country" && w.geo === "world",
    ),
    `no map in ${t}`,
  );
  assert.ok(
    ws.some((w) => w.type === "scatter" || w.type === "treemap"),
    `no scatter/treemap in ${t}`,
  );
  assert.ok(!t.includes("funnel"), "sales has no stages");
  assert.ok(!t.includes("gauge"), "sales has no rate or target");
  for (const w of ws)
    assert.ok(w.reason && w.reason.length > 10, "every pick explains itself");
});

test("HR roster: no time, so no trend; IDs and ages are never shares", () => {
  const { m, rows, metrics } = hrData();
  const ws = picks(m, rows, metrics);
  const t = types(ws);
  assert.ok(
    !t.includes("area") && !t.includes("line") && !t.includes("combo"),
    `time charts without dates: ${t}`,
  );
  assert.ok(
    !ws.some((w) => w.dimension === "employee_id"),
    "ID fields are not chart axes",
  );
  assert.ok(
    !ws.some(
      (w) =>
        (w.type === "pie" || w.type === "treemap") &&
        w.metrics[0] === metrics[2].id,
    ),
    "ages are not summed into shares",
  );
  assert.ok(
    ws.some((w) => w.type === "pie" || w.type === "bar" || w.type === "hbar"),
    `no comparison in ${t}`,
  );
  assert.ok(!t.includes("map"), "office names are not geography");
});

test("finance: budget vs actual gives a variance waterfall and a target gauge", () => {
  const { m, rows, metrics } = budgetData();
  const ws = picks(m, rows, metrics);
  const wf = ws.find((w) => w.type === "waterfall" && w.mode === "variance");
  assert.ok(wf, `no variance waterfall in ${types(ws)}`);
  assert.deepEqual(wf.metrics, [metrics[0].id, metrics[1].id]);
  const g = ws.find((w) => w.type === "gauge");
  assert.ok(g, "no gauge");
  assert.equal(g.targetMetric, metrics[1].id);
});

test("cash: money in and out gives a contribution waterfall", () => {
  const { m, rows, metrics } = cashData();
  const ws = picks(m, rows, metrics);
  assert.ok(
    ws.some(
      (w) =>
        w.type === "waterfall" &&
        w.mode === "contribution" &&
        w.dimension === "category",
    ),
    `${types(ws)}`,
  );
  assert.ok(
    !ws.some((w) => w.type === "pie" || w.type === "treemap"),
    "negative values are never drawn as shares",
  );
});

test("marketing funnel: ordered stages give a funnel without the exit stage", () => {
  const { m, rows, metrics } = funnelData();
  const ws = picks(m, rows, metrics);
  const f = ws.find((w) => w.type === "funnel");
  assert.ok(f, `no funnel in ${types(ws)}`);
  assert.deepEqual(f.order, [
    "Lead",
    "Qualified",
    "Proposal",
    "Negotiation",
    "Won",
  ]);
  assert.equal(f.metrics[0], metrics[0].id, "funnels count leads");
});

test("survey: score gauge out of 5 and a question × segment heatmap", () => {
  const { m, rows, metrics } = surveyData();
  const ws = picks(m, rows, metrics);
  const g = ws.find((w) => w.type === "gauge");
  assert.ok(g, `no gauge in ${types(ws)}`);
  assert.equal(g.max, 5);
  assert.ok(
    ws.some(
      (w) =>
        w.type === "heatmap" &&
        [w.dimension, w.series].includes("question") &&
        [w.dimension, w.series].includes("segment"),
    ),
    `${types(ws)}`,
  );
});

test("geo: US states give a US map", () => {
  const { m, rows, metrics } = usStateData();
  const ws = picks(m, rows, metrics);
  const map = ws.find((w) => w.type === "map");
  assert.ok(map, `${types(ws)}`);
  assert.equal(map.geo, "us");
});

test("inventory: SKU × warehouse heatmap, treemap grouped by family", () => {
  const { m, rows, metrics } = inventoryData();
  const P = profileModel(m, rows, metrics);
  assert.equal(P.dims.find((d) => d.name === "sku")!.parent, "family");
  const all = recommend(P);
  assert.ok(
    all.some(
      (c) => c.widget.type === "treemap" && c.widget.series === "family",
    ),
  );
  const ws = picks(m, rows, metrics);
  assert.ok(
    ws.some((w) => w.type === "heatmap"),
    `${types(ws)}`,
  );
  assert.ok(
    ws.some((w) => w.type === "scatter" && w.dimension === "sku"),
    `${types(ws)}`,
  );
});

test("unsuitable data gets no rich charts", () => {
  const m = model("tiny", [
    { name: "kind", type: "string", role: "dimension" },
    { name: "amount", type: "number", role: "measure" },
  ]);
  const rows = [
    { kind: "A", amount: 5 },
    { kind: "A", amount: 7 },
  ];
  const ws = picks(m, rows, [sum(m, "amount", "Amount")]);
  assert.deepEqual(
    ws.filter((w) =>
      [
        "scatter",
        "heatmap",
        "funnel",
        "treemap",
        "gauge",
        "waterfall",
        "map",
        "combo",
        "radar",
        "pie",
      ].includes(w.type),
    ),
    [],
  );
});

test("each rich type is rejected when the data can't support it", () => {
  const { m, rows, metrics } = hrData();
  const P = profileModel(m, rows, metrics);
  const base = { modelId: m.id, title: "x", span: 2 as const };
  const bad = (w: any) => "problem" in evaluate({ ...base, ...w }, P);
  assert.ok(
    bad({ type: "map", metrics: [metrics[1].id], dimension: "department" }),
    "departments are not places",
  );
  assert.ok(
    bad({ type: "scatter", metrics: [metrics[1].id], dimension: "employee" }),
    "scatter needs two measures",
  );
  assert.ok(
    bad({ type: "heatmap", metrics: [metrics[1].id], dimension: "department" }),
    "heatmap needs two fields",
  );
  assert.ok(
    bad({ type: "gauge", metrics: [metrics[1].id] }),
    "gauge needs a rate or a target",
  );
  assert.ok(
    bad({ type: "line", metrics: [metrics[1].id], dimension: "__time" }),
    "no dates",
  );
  assert.ok(
    !bad({ type: "gauge", metrics: [metrics[1].id], target: 5_000_000 }),
    "a target makes a gauge valid",
  );
  const f = evaluate(
    {
      ...base,
      type: "funnel",
      metrics: [metrics[0].id],
      dimension: "department",
    },
    P,
  );
  assert.ok("score" in f && f.score < 0.3, "departments are not a funnel");
});

test("resultProblem explains blank charts on the client", () => {
  const r = {
    columns: [
      { name: "team", label: "Team", kind: "dimension" as const },
      {
        name: "m",
        label: "Cost",
        kind: "metric" as const,
        format: "currency" as const,
      },
    ],
    rows: [
      { team: "Blue", m: 1 },
      { team: "Red", m: -3 },
    ],
    totals: {},
    rowCount: 2,
    truncated: false,
  };
  assert.match(
    resultProblem(
      { type: "map", metrics: ["m"], dimension: "team" },
      r,
      "Team",
    ) || "",
    /countries or US states/,
  );
  assert.match(
    resultProblem({ type: "pie", metrics: ["m"], dimension: "team" }, r) || "",
    /negative/,
  );
  assert.equal(
    resultProblem({ type: "bar", metrics: ["m"], dimension: "team" }, r),
    null,
  );
});

test("switching type maps settings sensibly", () => {
  const { m, metrics } = salesData();
  const w: any = {
    id: "w1",
    type: "bar",
    title: "Revenue by channel",
    modelId: m.id,
    metrics: [metrics[0].id],
    dimension: "channel",
    span: 2,
  };
  const kpi = switchType(w, "kpi", m, metrics);
  assert.equal(kpi.dimension, undefined);
  assert.equal(kpi.span, 1);
  const line = switchType(w, "line", m, metrics);
  assert.equal(line.dimension, "__time");
  assert.equal(line.showTrend, true);
  const sc = switchType(w, "scatter", m, metrics);
  assert.equal(sc.metrics.length, 2, "scatter gets a second measure");
  assert.equal(sc.metrics[0], metrics[0].id);
  assert.equal(sc.dimension, "product", "one point per entity");
  const hm = switchType(w, "heatmap", m, metrics);
  assert.equal(hm.dimension, "channel");
  assert.equal(hm.series, "__time");
  const map = switchType(w, "map", m, metrics);
  assert.equal(map.dimension, "country");
  const wf = switchType(line, "waterfall", m, metrics);
  assert.equal(wf.mode, "change");
  assert.equal(wf.dimension, "__time");
  assert.ok(wf.series);
  const pie = switchType(sc, "pie", m, metrics);
  assert.equal(pie.metrics.length, 1, "pies use one metric");
  assert.equal(pie.dimension, "product");
  // From a time chart, the heatmap rows avoid ID-like fields such as order_id.
  const withId = {
    ...m,
    fields: [
      { name: "order_id", label: "Order ID", type: "string", role: "key" },
      ...m.fields,
    ],
  };
  const hmTime = switchType(line, "heatmap", withId as any, metrics);
  assert.notEqual(hmTime.dimension, "order_id");
  assert.equal(hmTime.series, "__time");
  const back = switchType(line, "area", m, metrics);
  assert.equal(back.showForecast, line.showForecast);
  // Type-specific settings never leak into another type.
  const g = switchType(
    { ...w, type: "gauge", target: 3, targetMetric: "x" },
    "bar",
    m,
    metrics,
  );
  assert.equal(g.target, undefined);
  assert.equal(g.targetMetric, undefined);
  const { m: bm, metrics: bms } = budgetData();
  const gauge = switchType(
    { ...w, modelId: bm.id, metrics: [bms[0].id], dimension: "cost_center" },
    "gauge",
    bm,
    bms,
  );
  assert.equal(gauge.targetMetric, bms[1].id, "budget becomes the target");
  const fun = switchType(
    { ...w, modelId: "mdl_marketing_leads", dimension: "source" },
    "funnel",
    funnelData().m,
    [],
  );
  assert.equal(fun.dimension, "stage", "funnels pick the stage field");
});

test("stage order recognises pipelines and ignores plain categories", () => {
  const v = (xs: string[]) => xs.map((value, i) => ({ value, n: 100 - i }));
  assert.deepEqual(
    stageOrder(
      v([
        "Closed Won",
        "Prospecting",
        "Proposal",
        "Closed Lost",
        "Qualification",
      ]),
      "stage",
    ),
    ["Prospecting", "Qualification", "Proposal", "Closed Won"],
  );
  assert.equal(
    stageOrder(v(["Red", "Green", "Blue", "Yellow"]), "status"),
    null,
  );
  assert.equal(
    stageOrder(v(["paid", "pending", "refunded"]), "financial status"),
    null,
  );
});

test("geo lookups cover names, codes and US states", () => {
  assert.equal(resolveCountry("Deutschland")?.id, "276");
  assert.equal(resolveCountry("USA")?.id, "840");
  assert.equal(resolveCountry("FR")?.id, "250");
  assert.equal(resolveState("Texas")?.id, "48");
  assert.equal(resolveState("NY")?.id, "36");
  assert.equal(
    geoProfile([{ value: "Sales" }, { value: "Support" }, { value: "R&D" }]),
    null,
  );
});

test("trend and forecast", () => {
  const tf = trendForecast([10, 12, 14, 16, 18, 20], 3)!;
  assert.ok(Math.abs(tf.slope - 2) < 1e-9);
  assert.ok(Math.abs(tf.forecast[0].value - 22) < 1e-9);
  assert.ok(tf.forecast[2].high >= tf.forecast[2].value);
  assert.equal(trendForecast([1, null, 2]), null);
  assert.deepEqual(nextPeriods("2025-11", "month", 3), [
    "2025-12",
    "2026-01",
    "2026-02",
  ]);
  assert.deepEqual(nextPeriods("2025-Q4", "quarter", 2), [
    "2026-Q1",
    "2026-Q2",
  ]);
  assert.deepEqual(nextPeriods("2025-03-03", "week", 1), ["2025-03-10"]);
});

test("forecasts, bands and trend lines never go below zero for non-negative measures", () => {
  const falling = [500, 320, 210, 140, 90, 60, 40, 25, 12, 6];
  const tf = trendForecast(falling, 3)!;
  assert.equal(tf.floor, 0);
  for (const p of tf.forecast) {
    assert.ok(
      p.value >= 0 && p.low >= 0 && p.high >= p.value,
      JSON.stringify(p),
    );
  }
  assert.ok(tf.trend.every((v) => v == null || v >= 0));
  // A measure that can be negative keeps its negative projections.
  const profit = trendForecast([40, 20, 5, -10, -25, -40], 3)!;
  assert.equal(profit.floor, null);
  assert.ok(profit.forecast[2].value < 0);
  assert.equal(
    trendForecast([40, 20, 5, 1, 0], 2, { floor: null })!.floor,
    null,
  );
});

test("the forecast starts from the last real value and settles onto the trend", () => {
  // A series that ends well above its fitted line.
  const v = [10, 12, 14, 16, 18, 20, 22, 24, 40];
  const tf = trendForecast(v, 3)!;
  const lastFit = tf.trend[tf.trend.length - 1]!;
  const gap = v[v.length - 1] - lastFit;
  assert.ok(gap > 5);
  const lineAt = (k: number) => lastFit + tf.slope * (k + 1);
  const off = tf.forecast.map((p, k) => p.value - lineAt(k));
  assert.ok(
    off[0] > off[1] && off[1] > off[2] && off[2] > 0,
    "the carried gap halves every period",
  );
  assert.ok(Math.abs(off[0] - gap / 2) < 1e-9);
});
