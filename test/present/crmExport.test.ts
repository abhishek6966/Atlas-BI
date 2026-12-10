import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-crm-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { newWorkspace } = await import("../../server/seed.ts");
const { put, get, list } = await import("../../server/db.ts");
const { modelRows, columnPrefix } = await import("../../server/etl.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");
const { runKpi } = await import("../../shared/engine.ts");
const { ask } = await import("../../server/aiTasks.ts");

// A Pipedrive-style export: every header starts with "Deal - ", Status says Open while Stage says Closed Won,
// "N/A" placeholders, an almost empty expected close date, address parts and a numeric Job Year.
const STAGES = [
  "Lead Identified",
  "Proposal",
  "Awarded- Awaiting SOW",
  "Closed Won",
  "Closed Won",
  "Closed Lost",
];
const ORGS = ["BMS", "AbbVie", "Servier", "Amgen", "Incyte"];
const head = [
  "ID",
  "Title",
  "Owner",
  "Value",
  "Currency of Value",
  "Organization",
  "Stage",
  "Status",
  "Deal created",
  "Expected close date",
  "Lost reason",
  "AE",
  "Brand Name",
  "Pitch Date",
  "Job/ Proposal/ Capabilities",
  "City/town/village/locality of Delivery Location",
  "ZIP/Postal code of Delivery Location",
  "Street/road name of Delivery Location",
  "Latitude of Delivery Location",
  "Contact person",
  "Job Year",
  "MRR",
];
type R = {
  stage: string;
  status: string;
  value: number;
  org: string;
  ae: string | null;
  brand: string | null;
};
const rows: R[] = [];
const lines = [head.map((h) => `Deal - ${h}`).join(",")];
for (let i = 0; i < 60; i++) {
  const stage = STAGES[i % 6];
  const status = stage === "Closed Lost" ? "Lost" : "Open";
  const value = i % 9 === 0 ? 0 : 10000 * (1 + (i % 7));
  const org = ORGS[i % 5];
  const ae = i % 10 === 3 ? "N/A" : i % 2 ? "CO" : "PB";
  const brand = i % 3 ? "N/A" : `Brand ${i % 4}`;
  rows.push({
    stage,
    status,
    value,
    org,
    ae: ae === "N/A" ? null : ae,
    brand: brand === "N/A" ? null : brand,
  });
  lines.push(
    [
      i + 1,
      `Job ${i}`,
      ["Deanna", "Audrey", "DH"][i % 3],
      value,
      "USD",
      org,
      stage,
      status,
      `2026-0${1 + (i % 9)}-1${i % 9} 10:00:00`,
      i === 0 ? "2027-02-26" : "",
      stage === "Closed Lost" ? "Budget" : "",
      ae,
      brand,
      i % 2 ? "N/A" : "January 27-29, 2026",
      i % 4 ? "Job" : "Proposal",
      ["Anaheim", "New York", "Chicago"][i % 3],
      `9${i}000`,
      `Street ${i}`,
      "",
      `Person ${i}`,
      2026 + (i % 2),
      0,
    ]
      .map((v) => (/,/.test(String(v)) ? `"${v}"` : v))
      .join(","),
  );
}

let ws: any;
let model: any;
let mrows: any[];
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-crm-in-"));
  const file = path.join(dir, "deals.csv");
  fs.writeFileSync(file, lines.join("\n"));
  const w: any = newWorkspace({ name: "CRM Co" });
  w.ownerId = "own_test";
  w.company = "CRM Co";
  w.baseCurrency = "USD";
  put("workspace", w.id, w);
  await runAnalysis(w.id, [
    { path: file, name: "deals.csv", mime: "text/csv" },
  ]);
  ws = get("workspace", w.id);
  model = list<any>("model", ws.id).find((m: any) => m.domain === "pipeline");
  mrows = modelRows(model.id);
}
const metric = (name: string) => {
  const ms = list<any>("metric", ws.id).filter(
    (m: any) => m.modelId === model.id,
  );
  const m = ms.find((x: any) => x.name === name);
  return runKpi(
    mrows,
    model,
    Object.fromEntries(ms.map((x: any) => [x.id, x])),
    m.id,
    undefined,
    undefined,
  ).value;
};

test("a shared header prefix is found and left out of field names", () => {
  assert.equal(columnPrefix(head.map((h) => `Deal - ${h}`)), "Deal - ");
  assert.equal(columnPrefix(["Name", "Amount", "Date", "Owner - Region"]), "");
  assert.ok(model.fields.every((f: any) => !f.label.startsWith("Deal - ")));
  assert.equal(
    model.fields.find((f: any) => f.name === "account")?.label,
    "Organization",
  );
});

test("Stage wins over a conflicting Status, and the conflicts are counted in Data health", () => {
  const won = rows.filter((r) => r.stage === "Closed Won");
  const lost = rows.filter((r) => r.stage === "Closed Lost");
  assert.equal(metric("won_deals"), won.length);
  assert.equal(metric("lost_deals"), lost.length);
  assert.equal(
    metric("open_pipeline"),
    rows
      .filter((r) => !/Closed/.test(r.stage))
      .reduce((a, r) => a + r.value, 0),
  );
  assert.ok(
    Math.abs(metric("win_rate")! - won.length / (won.length + lost.length)) <
      1e-12,
  );
  const ds = list<any>("dataset", ws.id).find(
    (d: any) => d.mapping?.modelId === model.id,
  );
  assert.equal(ds.lastRunStats.conflicts, won.length);
  const health = list<any>("dashboard", ws.id).find(
    (d: any) => d.key === "data_health",
  );
  assert.ok(health.widgets.some((w: any) => w.title === "Conflicting values"));
});

test("N/A placeholders are blanks, not values", () => {
  const ae = new Set(mrows.map((r) => r.ae ?? null));
  assert.ok(!ae.has("N/A"));
  assert.equal(
    mrows.filter((r) => r.ae == null).length,
    rows.filter((r) => r.ae == null).length,
  );
  assert.ok(!mrows.some((r) => r.brand_name === "N/A"));
});

test("address parts, coordinates, IDs, text dates and constant columns are not filters or KPIs; city and year are", () => {
  const f = (label: string) => model.fields.find((x: any) => x.label === label);
  for (const l of [
    "ZIP of Delivery Location",
    "Street of Delivery Location",
    "Pitch Date",
    "Contact person",
    "MRR",
  ])
    assert.ok(
      ["attribute", "key"].includes(f(l)?.role),
      `${l} ${JSON.stringify(f(l))}`,
    );
  assert.equal(f("City of Delivery Location")?.role, "dimension");
  assert.equal(f("Job Year")?.type, "string");
  assert.equal(f("Job Year")?.role, "dimension");
  const filters = new Set(
    list<any>("dashboard", ws.id).flatMap((d: any) =>
      d.filters.map((x: any) => x.label),
    ),
  );
  for (const l of [
    "ZIP of Delivery Location",
    "Street of Delivery Location",
    "Pitch Date",
    "Contact person",
    "Title",
  ])
    assert.ok(!filters.has(l), l);
  for (const l of [
    "Stage",
    "Status",
    "Organization",
    "AE",
    "City of Delivery Location",
    "Job Year",
  ])
    assert.ok(filters.has(l), l);
  const kpiFields = list<any>("metric", ws.id).map((m: any) => m.field);
  assert.ok(
    !kpiFields.includes("mrr") &&
      !kpiFields.includes("zip_of_delivery_location"),
  );
});

test("a mostly empty expected close date is replaced by the deal created date for trends", () => {
  assert.equal(model.timeField, "created");
  const boards = list<any>("dashboard", ws.id);
  assert.ok(
    !boards.some((b: any) =>
      b.widgets.some((w: any) => /expected close month/i.test(w.title)),
    ),
  );
  assert.ok(boards.some((b: any) => b.name === "Pipeline by stage"));
});

test("Ask uses Stage for a value that also exists elsewhere, and a field's year as a filter", async () => {
  const a: any = await ask(ws, "how many deals in proposal");
  assert.equal(
    a.answer.kpi.value,
    rows.filter((r) => r.stage === "Proposal").length,
  );
  const b: any = await ask(ws, "deal value for job year 2027");
  assert.equal(
    b.answer.kpi.value,
    rows.filter((_, i) => i % 2 === 1).reduce((s, r) => s + r.value, 0),
  );
  const c: any = await ask(ws, "how many deals have a value of zero");
  assert.equal(c.answer.kpi.value, rows.filter((r) => r.value === 0).length);
});
