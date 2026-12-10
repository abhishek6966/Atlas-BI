import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-explore-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { parseNumber, parseDate } = await import("../../server/parse.ts");
const { headerIndex } = await import("../../server/parsers/tables.ts");
const { isTotalsRow, normalizeCategories, normalizePercents, modelRows } =
  await import("../../server/etl.ts");
const { hhi, runKpi, runQuery, distinctValues } =
  await import("../../shared/engine.ts");
const { concentration, naturalOrder } =
  await import("../../server/present/explore.ts");
const { newWorkspace } = await import("../../server/seed.ts");
const { put, get, list } = await import("../../server/db.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");

// Deterministic pseudo-random numbers.
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

test("numbers: currency codes and short scales parse, codes and names do not", () => {
  assert.equal(parseNumber("$12,500"), 12500);
  assert.equal(parseNumber("USD 1,200"), 1200);
  assert.equal(parseNumber("1.200,50 EUR"), 1200.5);
  assert.equal(parseNumber("85k"), 85000);
  assert.equal(parseNumber("(2k)"), -2000);
  assert.equal(parseNumber("-$45.10"), -45.1);
  assert.equal(parseNumber("1.5E+03"), 1500);
  assert.equal(parseNumber("E10042"), null);
  assert.equal(parseNumber("Person 7"), null);
  assert.equal(parseNumber("6100 Software"), null);
  assert.equal(parseNumber("INV-500000"), null);
});

test("dates: day-month-name with dashes", () => {
  assert.equal(parseDate("05-Mar-2015"), "2015-03-05");
  assert.equal(parseDate("12-Jan-19"), "2019-01-12");
  assert.equal(parseDate("Mar 04 2025"), "2025-03-04");
});

test("header row is found below titles and export notes", () => {
  const raw = [
    ["Sales pipeline — FY26"],
    [],
    [null, "Exported by CRM", null, "Confidential"],
    ["Project ID", "Client", "Stage", "Status", "Deal Value", "Close"],
    ["P-1", "Pfizer", "Lead", "Open", 100, "2026-01-01"],
    ["P-2", "GSK", "SOW", "Open", 200, "2026-02-01"],
  ];
  assert.equal(headerIndex(raw), 3);
});

test("totals rows are recognised, real rows are not", () => {
  assert.equal(isTotalsRow({ a: "Total", b: null, c: 12345 }, 6), true);
  assert.equal(isTotalsRow({ a: "Grand Total", b: 99 }, 6), true);
  assert.equal(isTotalsRow({ a: "Subtotal", b: 1, c: null }, 13), true);
  assert.equal(
    isTotalsRow(
      { a: "Total Care Ltd", b: "Lead", c: "Open", d: 10, e: "x", f: "y" },
      6,
    ),
    false,
  );
});

test("category spellings collapse to one value", () => {
  const rows = [
    "Closed Won",
    "closed won",
    "CLOSED  WON",
    "Closed-Won",
    "Lead",
    "lead",
    "SOW",
    "sow",
  ].map((stage) => ({ stage }));
  normalizeCategories(rows, [{ name: "stage" }]);
  assert.deepEqual(distinctValues(rows, "stage", 100).sort(), [
    "Closed Won",
    "Lead",
    "SOW",
  ]);
});

test("percent columns with mixed scales end up 0–1", () => {
  const rows = [
    { p: 40 },
    { p: 0.4 },
    { p: 90 },
    { p: 0.1 },
    { p: 10 },
    { p: 0.75 },
  ];
  normalizePercents(rows, [{ name: "p", label: "Score", type: "number" }]);
  // A field that does not look like a percent is left alone.
  assert.equal(rows[0].p, 40);
  const r2 = [
    { probability: 40 },
    { probability: 0.4 },
    { probability: 90 },
    { probability: 0.1 },
    { probability: 10 },
    { probability: 0.75 },
  ];
  normalizePercents(r2, [
    { name: "probability", label: "Probability", type: "number" },
  ]);
  assert.deepEqual(
    r2.map((r) => r.probability),
    [0.4, 0.4, 0.9, 0.1, 0.1, 0.75],
  );
});

test("concentration: top-N share, Pareto count and HHI", () => {
  const rows = [
    ...Array.from({ length: 6 }, () => ({ c: "A", v: 10 })),
    ...Array.from({ length: 2 }, () => ({ c: "B", v: 10 })),
    { c: "C", v: 10 },
    { c: "D", v: 10 },
  ];
  const st = concentration(rows, "c", (r) => r.v)!;
  assert.equal(st.count, 4);
  assert.equal(st.top[0].value, "A");
  assert.ok(Math.abs(st.top1 - 0.6) < 1e-9);
  assert.ok(Math.abs(st.top3 - 0.9) < 1e-9);
  assert.equal(st.pareto80, 2);
  assert.equal(st.hhi, 4200);
  assert.equal(hhi([60, 20, 10, 10]), 4200);
  assert.equal(hhi([1, 1, 1, 1]), 2500);
});

test("stages follow the pipeline, holds and exits go last", () => {
  const values = [
    "Closed Lost",
    "SOW",
    "Lead",
    "On Hold",
    "Negotiation",
    "Closed Won",
    "Qualified",
    "Proposal Sent",
    "Awarded/Awaiting SOW",
  ].map((value) => ({ value, n: 1 }));
  const order = naturalOrder(values, "stage", [])!;
  assert.equal(order[0], "Lead");
  assert.ok(order.indexOf("Qualified") < order.indexOf("Proposal Sent"));
  assert.ok(order.indexOf("Proposal Sent") < order.indexOf("Negotiation"));
  assert.deepEqual(order.slice(-3), ["On Hold", "Closed Won", "Closed Lost"]);
});

/** A messy CRM export: title rows, mixed spellings, text money and percents, blanks, a totals row. */
function messyPipelineCsv(): {
  csv: string;
  truth: {
    open: number;
    won: number;
    lost: number;
    wonN: number;
    lostN: number;
    top: string;
    topShare: number;
  };
} {
  const r = rng(42);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const stages: [string, string, number][] = [
    ["Lead", "Open", 10],
    ["Qualified", "Open", 25],
    ["Proposal Sent", "Open", 40],
    ["Negotiation", "Open", 60],
    ["SOW", "Open", 80],
    ["Awarded/Awaiting SOW", "Open", 90],
    ["On Hold", "On Hold", 30],
    ["Closed Won", "Won", 100],
    ["Closed Lost", "Lost", 0],
  ];
  const clients = [
    "Pfizer",
    "Pfizer",
    "Pfizer",
    "GSK",
    "Roche",
    "Novartis",
    "Bayer",
    "Amgen",
  ];
  const lines = [
    "Pipeline export",
    "Generated by CRM,,,",
    "",
    "Project ID,Client,Deal Type,Stage,Status,Probability,Deal Value,Producer,Expected Close Date",
  ];
  const truth = {
    open: 0,
    won: 0,
    lost: 0,
    wonN: 0,
    lostN: 0,
    top: "Pfizer",
    topShare: 0,
  };
  const byClient = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < 90; i++) {
    const [stage, status, p] = stages[i % stages.length];
    const client = pick(clients);
    const value = 1000 * (5 + Math.floor(r() * 50));
    const stageText =
      i % 4 === 0
        ? stage.toLowerCase()
        : i % 7 === 0
          ? ` ${stage.toUpperCase()} `
          : stage;
    const valueText =
      i % 3 === 0 ? `"$${value.toLocaleString("en-US")}"` : String(value);
    const probText = i % 2 === 0 ? `${p}%` : String(p);
    const close =
      status === "Open" && i % 5 === 0
        ? ""
        : `2026-${String(1 + (i % 12)).padStart(2, "0")}-15`;
    lines.push(
      [
        `P-${1000 + i}`,
        client,
        pick(["New Business", "Renewal", "Upsell", "Pitch", "Change Order"]),
        stageText,
        i % 6 === 0 ? status.toLowerCase() : status,
        probText,
        valueText,
        pick(["Ana", "Ben", "Cy"]),
        close,
      ].join(","),
    );
    total += value;
    byClient.set(client, (byClient.get(client) || 0) + value);
    if (status === "Open") truth.open += value;
    if (status === "Won") ((truth.won += value), truth.wonN++);
    if (status === "Lost") ((truth.lost += value), truth.lostN++);
  }
  lines.push(",,,,,,,,");
  lines.push(`Total,,,,,,${total},,`);
  truth.topShare = (byClient.get("Pfizer") || 0) / total;
  return { csv: lines.join("\n") + "\n", truth };
}

test("messy pipeline: every stage, status and deal type is a filter value and the numbers add up", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-pipe-x-"));
  const { csv, truth } = messyPipelineCsv();
  const file = path.join(dir, "pipeline.csv");
  fs.writeFileSync(file, csv);
  const ws = newWorkspace({ name: "Pipe Co" });
  ws.ownerId = "own_test";
  ws.company = "Pipe Co";
  ws.baseCurrency = "USD";
  put("workspace", ws.id, ws);
  await runAnalysis(ws.id, [
    { path: file, name: "pipeline.csv", mime: "text/csv" },
  ]);
  assert.equal(get<any>("workspace", ws.id).status, "ready");
  const model = list<any>("model", ws.id).find((m) => m.domain === "pipeline");
  assert.ok(model, "pipeline model");
  const rows = modelRows(model.id);
  assert.equal(rows.length, 90, "every deal kept, totals row dropped");
  assert.equal(distinctValues(rows, "stage", 500).length, 9);
  assert.deepEqual(distinctValues(rows, "status", 500).sort(), [
    "Lost",
    "On Hold",
    "Open",
    "Won",
  ]);
  const dealType = model.fields.find((f: any) => f.label === "Deal Type");
  assert.ok(
    dealType && dealType.role === "dimension",
    "Deal Type is a dimension",
  );
  assert.equal(distinctValues(rows, dealType.name, 500).length, 5);

  const metrics = Object.fromEntries(
    list<any>("metric", ws.id).map((m) => [m.id, m]),
  );
  const byName = (n: string) =>
    list<any>("metric", ws.id).find(
      (m) => m.modelId === model.id && m.name === n,
    );
  const kpi = (n: string) =>
    runKpi(rows, model, metrics, byName(n).id, []).value;
  assert.equal(kpi("open_pipeline"), truth.open);
  assert.equal(kpi("won_value"), truth.won);
  assert.equal(kpi("lost_value"), truth.lost);
  assert.ok(
    Math.abs(kpi("win_rate")! - truth.wonN / (truth.wonN + truth.lostN)) < 1e-9,
  );
  const top1 = list<any>("metric", ws.id).find(
    (m) => m.type === "share" && m.shareTop === 1 && m.shareField === "account",
  );
  assert.ok(top1, "top client share metric");
  assert.ok(
    Math.abs(
      runKpi(rows, model, metrics, top1.id, []).value! - truth.topShare,
    ) < 1e-9,
  );

  // Pages: stage funnel, win/loss, team, concentration, breakdowns, detail — all with full filters.
  const boards = list<any>("dashboard", ws.id).filter((d) =>
    d.widgets.every((w: any) => w.modelId === model.id),
  );
  assert.ok(boards.length >= 10, `pages: ${boards.length}`);
  for (const k of ["stages", "winloss", "people", "concentration", "detail"])
    assert.ok(
      boards.some((b) => b.key === `x_pipeline_${k}`),
      `${k} in ${boards.map((b) => b.key).join(",")}`,
    );
  for (const b of boards) {
    const fields = b.filters.map((f: any) => f.field);
    for (const f of ["stage", "status", dealType.name, "account"])
      assert.ok(fields.includes(f), `${b.name} filter ${f}`);
  }
  // A filter on two stages applies to every widget of a page (in operator).
  const filtered = runQuery(rows, model, metrics, {
    modelId: model.id,
    metrics: [byName("deal_count").id],
    dimensions: ["stage"],
    filters: [{ field: "stage", op: "in", value: ["Lead", "SOW"] }],
  });
  assert.deepEqual(filtered.rows.map((x: any) => x.stage).sort(), [
    "Lead",
    "SOW",
  ]);
  // Detail table returns rows, not groups.
  const detail = runQuery(rows, model, metrics, {
    modelId: model.id,
    metrics: [],
    dimensions: [],
    detail: {
      columns: ["opportunity", "account", "stage", "amount"].filter((c) =>
        model.fields.some((f: any) => f.name === c),
      ),
    },
    limit: 500,
  } as any);
  assert.equal(detail.rows.length, 90);
});
