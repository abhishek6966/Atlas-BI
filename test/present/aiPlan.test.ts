import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-aiplan-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { newWorkspace } = await import("../../server/seed.ts");
const { put, get, list } = await import("../../server/db.ts");
const { modelRows } = await import("../../server/etl.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");
const { aiPlanHooks, checkNarrative } =
  await import("../../server/present/aiPlan.ts");
const { runKpi } = await import("../../shared/engine.ts");

// A small orders table where the same customer is written three ways and unique invoice numbers the AI must not receive in bulk.
const NAMES = [
  "IBM",
  "International Business Machines",
  "Intl Business Machines",
  "Contoso",
  "Fabrikam",
  "Northwind",
];
const REGIONS = ["EMEA", "AMER", "APAC"];
const PRODUCTS = ["Cloud", "Support", "Hardware", "Training"];
function csv() {
  const lines = ["Invoice,Customer,Region,Product,Order Date,Amount"];
  for (let i = 0; i < 90; i++) {
    const d = new Date(Date.UTC(2026, i % 6, 1 + (i % 27)));
    lines.push(
      [
        `INV-${String(i + 1).padStart(4, "0")}`,
        NAMES[i % 6],
        REGIONS[i % 3],
        PRODUCTS[i % 4],
        d.toISOString().slice(0, 10),
        100 + ((i * 37) % 400),
      ].join(","),
    );
  }
  return lines.join("\n");
}
const truthRows = () =>
  csv()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","))
    .map(([, customer, region, product, , amount]) => ({
      customer,
      region,
      product,
      amount: +amount,
    }));

async function analyse(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-aiplan-in-"));
  const file = path.join(dir, "orders.csv");
  fs.writeFileSync(file, csv());
  const ws = newWorkspace({ name });
  ws.ownerId = "own_test";
  ws.company = name;
  ws.baseCurrency = "USD";
  ws.goal = "Which customers and regions drive revenue?";
  put("workspace", ws.id, ws);
  await runAnalysis(ws.id, [
    { path: file, name: "orders.csv", mime: "text/csv" },
  ]);
  return get<any>("workspace", ws.id);
}

test("without a key the full analysis still runs and no AI page appears", async () => {
  aiPlanHooks.llm = undefined;
  const ws = await analyse("NoKey Co");
  assert.equal(ws.status, "ready");
  const step = ws.analysis.steps.find((s: any) => s.key === "ai");
  assert.match(step.detail, /No AI key/);
  const boards = list<any>("dashboard", ws.id);
  assert.ok(boards.length >= 3);
  assert.ok(!boards.some((b: any) => b.key === "ai_focus"));
  assert.ok(
    !list<any>("metric", ws.id).some((m: any) => m.name.startsWith("ai_")),
  );
});

test("a stubbed AI plans; the engine validates, applies and calculates", async () => {
  let planPrompt = "";
  let narrativeCalls = 0;
  aiPlanHooks.llm = async (system, user) => {
    if (/findings narrative/.test(system)) {
      narrativeCalls++;
      const facts: string[] = JSON.parse(user).facts;
      const emea = facts.find((f) => f.startsWith("EMEA revenue"))!;
      const emeaVal = emea.match(/: ([\d,]+) /)![1];
      return {
        text: JSON.stringify({
          sentences: [
            `EMEA revenue is ${emeaVal}, the largest single slice the data shows.`,
            "Revenue grew 73% last quarter thanks to a surge in the Americas.",
          ],
        }),
        provider: "stub",
        model: "stub-1",
      };
    }
    planPrompt = user;
    const t = JSON.parse(user).tables[0];
    const id = t.model;
    return {
      text: JSON.stringify({
        domain: "B2B orders",
        business_summary:
          "Orders of cloud and support products by customer and region.",
        columns: [
          {
            model: id,
            column: "amount",
            label: "Order value",
            role: "measure",
            meaning: "Value of one order line",
          },
          { model: id, column: "does_not_exist", label: "Ghost" },
        ],
        synonyms: [
          {
            model: id,
            column: "customer",
            canonical: "IBM",
            variants: [
              "International Business Machines",
              "Intl Business Machines",
              "IBM Corporation",
            ],
          },
          {
            model: id,
            column: "customer",
            canonical: "Contoso",
            variants: ["Contoso Ltd", "Contoso Limited"],
          },
          {
            model: id,
            column: "region",
            canonical: "EMEA",
            variants: ["Europe"],
          },
        ],
        relationships: [
          {
            from: { model: id, column: "customer" },
            to: { model: id, column: "ghost_col" },
            why: "made up",
          },
        ],
        kpis: [
          {
            label: "EMEA revenue",
            model: id,
            agg: "sum",
            field: "amount",
            filters: [{ field: "region", op: "eq", value: "EMEA" }],
            why: "Regional dependency",
          },
          {
            label: "Margin %",
            model: id,
            agg: "avg",
            field: "margin_pct",
            why: "no such column",
          },
          {
            label: "Revenue from Atlantis",
            model: id,
            agg: "sum",
            field: "amount",
            filters: [{ field: "region", op: "eq", value: "Atlantis" }],
          },
        ],
        pages: [
          {
            title: "Revenue by product",
            model: id,
            dimension: "product",
            measure: { label: "Revenue", agg: "sum", field: "amount" },
            chart: "bar",
            why: "Which products carry revenue",
          },
          {
            title: "Revenue by ghost",
            model: id,
            dimension: "ghost",
            measure: { label: "Revenue", agg: "sum", field: "amount" },
          },
        ],
        priorities: ["Customer concentration", "Regional mix"],
        total_revenue_estimate: 999999999,
      }),
      provider: "stub",
      model: "stub-1",
    };
  };
  const ws = await analyse("Stub Co");
  aiPlanHooks.llm = undefined;
  assert.equal(ws.status, "ready");
  const step = ws.analysis.steps.find((s: any) => s.key === "ai");
  assert.equal(step.status, "done", step.detail);
  assert.match(step.detail, /AI planned with stub/);
  assert.match(step.detail, /dropped/);

  // privacy: profiles and at most 5 sample rows, never the full table
  const sent = JSON.parse(planPrompt);
  assert.ok(sent.tables[0].sampleRows.length <= 5);
  assert.ok(
    planPrompt.includes("INV-0001") &&
      !planPrompt.includes("INV-0041") &&
      !planPrompt.includes("INV-0090"),
    "only the first sample rows are sent, not the table",
  );
  assert.ok(!planPrompt.includes("999999999"));

  const model = list<any>("model", ws.id).find(
    (m: any) => m.domain === "sales",
  )!;
  const rows = modelRows(model.id);
  const truth = truthRows();

  // synonyms: only the group whose spellings exist was merged, and the engine sums them
  const customers = new Set(rows.map((r: any) => r.customer));
  assert.ok(customers.has("IBM"));
  assert.ok(
    !customers.has("International Business Machines") &&
      !customers.has("Intl Business Machines"),
  );
  assert.ok(
    customers.has("Fabrikam") && customers.has("Contoso"),
    "a group with only one real spelling is dropped",
  );
  const ibm = rows
    .filter((r: any) => r.customer === "IBM")
    .reduce((a: number, r: any) => a + Number(r.amount), 0);
  assert.equal(
    ibm,
    truth
      .filter((r) =>
        [
          "IBM",
          "International Business Machines",
          "Intl Business Machines",
        ].includes(r.customer),
      )
      .reduce((a, r) => a + r.amount, 0),
  );

  // KPI: validated and computed by the engine; invented ones dropped
  const metrics = list<any>("metric", ws.id).filter((m: any) =>
    m.name.startsWith("ai_"),
  );
  assert.deepEqual(metrics.map((m: any) => m.label).sort(), [
    "EMEA revenue",
    "Revenue",
  ]);
  const emea = metrics.find((m: any) => m.label === "EMEA revenue");
  const v = runKpi(
    rows,
    model,
    { [emea.id]: emea },
    emea.id,
    emea.filters,
    undefined,
  ).value;
  assert.equal(
    v,
    truth.filter((r) => r.region === "EMEA").reduce((a, r) => a + r.amount, 0),
  );

  // the page exists with the validated widgets only
  const board = list<any>("dashboard", ws.id).find(
    (b: any) => b.key === "ai_focus",
  );
  assert.ok(board, "AI page created");
  assert.ok(board.name.startsWith("What matters for"));
  assert.equal(board.widgets.filter((w: any) => w.type === "kpi").length, 1);
  assert.ok(board.widgets.some((w: any) => w.dimension === "product"));
  assert.ok(
    !board.widgets.some((w: any) => /ghost|Margin|Atlantis/i.test(w.title)),
  );

  // label from the AI applied, invented column ignored
  assert.equal(
    model.fields.find((f: any) => f.name === "amount")?.label,
    "Order value",
  );

  // narrative: the sentence quoting an engine number is kept, the invented 73% is dropped
  assert.equal(narrativeCalls, 1);
  const findings = list<any>("finding", ws.id);
  const ai = findings.filter((f: any) => /Written by AI/.test(f.basis));
  assert.equal(ai.length, 1);
  assert.match(ai[0].detail, /EMEA revenue is/);
  assert.ok(!findings.some((f: any) => /73%/.test(f.detail)));
  assert.ok(
    findings.some((f: any) => /written several ways/i.test(f.title)),
    "synonym merge is reported",
  );
});

test("a hanging AI call times out and the built-in analysis completes", async () => {
  process.env.ATLAS_AI_PLAN_TIMEOUT_MS = "300";
  aiPlanHooks.llm = () => new Promise(() => {});
  const t0 = Date.now();
  const ws = await analyse("Slow Co");
  aiPlanHooks.llm = undefined;
  delete process.env.ATLAS_AI_PLAN_TIMEOUT_MS;
  assert.ok(Date.now() - t0 < 20_000);
  assert.equal(ws.status, "ready");
  const step = ws.analysis.steps.find((s: any) => s.key === "ai");
  assert.equal(step.status, "warn");
  assert.match(step.detail, /timed out/);
  assert.ok(
    !list<any>("dashboard", ws.id).some((b: any) => b.key === "ai_focus"),
  );
});

test("an AI error or garbage answer falls back without breaking the analysis", async () => {
  aiPlanHooks.llm = async () => ({
    text: "I am not JSON at all",
    provider: "stub",
    model: "x",
  });
  let ws = await analyse("Garbage Co");
  assert.equal(ws.status, "ready");
  assert.equal(
    ws.analysis.steps.find((s: any) => s.key === "ai").status,
    "warn",
  );
  aiPlanHooks.llm = async () => {
    throw new Error("503 upstream");
  };
  ws = await analyse("Error Co");
  aiPlanHooks.llm = undefined;
  assert.equal(ws.status, "ready");
  assert.match(
    ws.analysis.steps.find((s: any) => s.key === "ai").detail,
    /503 upstream/,
  );
});

test("narrative check: only numbers the engine produced survive", () => {
  const facts = [
    "Net revenue: 2,446,778 (sum of Net Amount; 104,500 rows)",
    "Top client share: 16.0% of revenue",
    "Orders in 2026",
  ];
  const r = checkNarrative(
    [
      "Net revenue is 2,446,778 across 104,500 rows.",
      "The top client holds 16% of revenue.",
      "That is about 2.4m in 2026.",
      "Revenue doubled to 5,000,000.",
      "Nothing numeric here at all, just words.",
    ],
    facts,
  );
  assert.deepEqual(r.kept, [
    "Net revenue is 2,446,778 across 104,500 rows.",
    "The top client holds 16% of revenue.",
    "That is about 2.4m in 2026.",
    "Nothing numeric here at all, just words.",
  ]);
  assert.deepEqual(r.dropped, ["Revenue doubled to 5,000,000."]);
});

test("malformed and truncated AI JSON is repaired before parsing", async () => {
  const { parseJsonLoose, repairJson } = await import("../../server/ai.ts");
  // markdown fence + prose + trailing commas
  assert.deepEqual(
    parseJsonLoose(
      'Here you go:\n```json\n{"a": [1, 2,], "b": {"c": "d",},}\n```\nThanks',
    ),
    { a: [1, 2], b: { c: "d" } },
  );
  // missing commas between adjacent objects / elements, raw newline inside a string, comments
  assert.deepEqual(
    parseJsonLoose(
      '{"cols": [{"x": 1} {"x": 2}], "s": "line one\nline two" // note\n "n": [1 2 3]}',
    ),
    { cols: [{ x: 1 }, { x: 2 }], s: "line one\nline two", n: [1, 2, 3] },
  );
  // cut off at the token limit inside a string, inside an array and after a key
  const cut = parseJsonLoose(
    '{"domain": "B2B", "columns": [{"model": "m1", "column": "amount"}, {"model": "m1", "colu',
  );
  assert.equal(cut.domain, "B2B");
  assert.equal(cut.columns[0].column, "amount");
  assert.deepEqual(parseJsonLoose('{"a": 1, "b": [1, 2'), { a: 1, b: [1, 2] });
  assert.deepEqual(parseJsonLoose('{"a": 1, "b":'), { a: 1, b: null });
  // the exact failure users saw: an array element followed by a stray token
  assert.deepEqual(
    parseJsonLoose(
      '{"priorities": ["Revenue mix" "Client concentration"], "x": true}',
    ),
    { priorities: ["Revenue mix", "Client concentration"], x: true },
  );
  // unescaped inner quotes
  assert.deepEqual(parseJsonLoose('{"m": "the "Closed Won" stage"}'), {
    m: 'the "Closed Won" stage',
  });
  assert.throws(() => repairJson("no json here"));
});

test("AI planning retries once with a compact-JSON request when the first reply is unusable", async () => {
  let planCalls = 0;
  let retrySystem = "";
  aiPlanHooks.llm = async (system, user) => {
    if (/findings narrative/.test(system))
      return { text: '{"sentences": []}', provider: "stub", model: "stub-1" };
    planCalls++;
    if (planCalls === 1)
      return {
        text: "I am sorry, here is the plan in words only.",
        provider: "stub",
        model: "stub-1",
      };
    retrySystem = system;
    const id = JSON.parse(user).tables[0].model;
    return {
      text: JSON.stringify({
        domain: "B2B orders",
        business_summary: "Orders.",
        columns: [
          {
            model: id,
            column: "amount",
            label: "Order value",
            role: "measure",
          },
        ],
        priorities: ["Regional mix"],
      }),
      provider: "stub",
      model: "stub-1",
    };
  };
  const ws = await analyse("Retry Co");
  aiPlanHooks.llm = undefined;
  const step = ws.analysis.steps.find((s: any) => s.key === "ai");
  assert.equal(planCalls, 2);
  assert.match(retrySystem, /compact, valid JSON/);
  assert.equal(step.status, "done", step.detail);
});
