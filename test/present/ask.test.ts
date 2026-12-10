import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-ask-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { newWorkspace } = await import("../../server/seed.ts");
const { put, get } = await import("../../server/db.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");
const { ask } = await import("../../server/aiTasks.ts");

const STAGES = [
  "Lead",
  "Qualified",
  "Proposal Sent",
  "Negotiation",
  "On Hold",
  "Closed Won",
  "Closed Lost",
];
const CLIENTS = ["Pfizer", "Novartis", "Roche", "Merck", "Bayer"];
const AES = ["Zara Khan", "Mark Stone", "Nina Rossi"];
type Row = {
  id: string;
  client: string;
  ae: string;
  stage: string;
  value: number;
};
const rows: Row[] = [];
for (let i = 0; i < 84; i++)
  rows.push({
    id: `D-${1000 + i}`,
    client: CLIENTS[(i * 7) % 5 === 0 ? 0 : i % 5],
    ae: AES[i % 3],
    stage: STAGES[(i * 5) % 7],
    value: 10000 + ((i * 7919) % 90000),
  });
const csv = ["Deal ID,Client,AE,Stage,Deal Value"]
  .concat(rows.map((r) => [r.id, r.client, r.ae, r.stage, r.value].join(",")))
  .join("\n");

const sumBy = (k: keyof Row) => {
  const m: Record<string, { n: number; v: number }> = {};
  for (const r of rows)
    ((m[r[k] as string] ||= { n: 0, v: 0 }).n++,
      (m[r[k] as string].v += r.value));
  return m;
};
const total = rows.reduce((s, r) => s + r.value, 0);

let ws: any;
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-ask-in-"));
  const file = path.join(dir, "pipeline.csv");
  fs.writeFileSync(file, csv);
  const w: any = newWorkspace({ name: "Ask Co" });
  w.ownerId = "own_test";
  w.company = "Ask Co";
  w.baseCurrency = "USD";
  put("workspace", w.id, w);
  await runAnalysis(w.id, [
    { path: file, name: "pipeline.csv", mime: "text/csv" },
  ]);
  ws = get("workspace", w.id);
}

const col = (a: any, kind: string) =>
  a.answer.result.columns.find((c: any) => c.kind === kind).name;
const groups = (a: any) =>
  Object.fromEntries(
    a.answer.result.rows.map((r: any) => [
      r[col(a, "dimension")],
      r[col(a, "metric")],
    ]),
  );
const stub = (obj: unknown) => ({
  llm: async () => ({
    text: typeof obj === "string" ? obj : JSON.stringify(obj),
    provider: "stub",
    model: "stub",
  }),
});

test("every stage is listed with sums that match the data, and the calculation source is stated", async () => {
  const a: any = await ask(ws, "all each stage value individual");
  const want = sumBy("stage");
  const got = groups(a);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
  for (const k of Object.keys(want)) assert.equal(got[k], want[k].v, k);
  assert.match(a.answer.calc.label, /^cleaned data \(84 rows/);
  // The table of every value carries count, sum and share.
  const labels = a.answer.table.columns.map((c: any) => c.label).join("|");
  assert.match(labels, /Count/);
  assert.match(labels, /Sum/);
  assert.match(labels, /%/);
  assert.equal(a.answer.table.rows.length, Object.keys(want).length);
});

test("deal value by client, a misspelling and vague wording all give the same, correct numbers", async () => {
  const want = sumBy("client");
  for (const q of [
    "deal value by client",
    "dael valu by cleint",
    "how much is each client worth",
  ]) {
    const got = groups(await ask(ws, q));
    for (const k of Object.keys(want))
      assert.equal(got[k], want[k].v, `${q} → ${k}`);
  }
});

test("win rate by AE and top-2 concentration match a direct calculation", async () => {
  const a: any = await ask(ws, "win rate by AE");
  const g = groups(a);
  for (const ae of AES) {
    const mine = rows.filter((r) => r.ae === ae);
    const won = mine.filter((r) => r.stage === "Closed Won").length;
    const lost = mine.filter((r) => r.stage === "Closed Lost").length;
    assert.ok(Math.abs(g[ae] - won / (won + lost)) < 1e-9, ae);
  }
  const c: any = await ask(ws, "how much revenue comes from top 2 clients");
  const top2 = Object.values(sumBy("client"))
    .map((x) => x.v)
    .sort((x, y) => y - x)
    .slice(0, 2)
    .reduce((s, x) => s + x, 0);
  assert.ok(
    Math.abs(
      (c.answer.kpi.value > 1
        ? c.answer.kpi.value / total
        : c.answer.kpi.value) -
        top2 / total,
    ) < 1e-9 || Math.abs(c.answer.kpi.value - top2) < 1,
    `top2 kpi ${c.answer.kpi.value}`,
  );
});

test("totals, counts, averages, extremes and lists", async () => {
  const t: any = await ask(ws, "total deal value");
  assert.equal(t.answer.kpi.value, total);
  const n: any = await ask(ws, "how many deals are closed won");
  assert.equal(
    n.answer.kpi.value,
    rows.filter((r) => r.stage === "Closed Won").length,
  );
  const avg: any = await ask(ws, "average deal value");
  assert.ok(Math.abs(avg.answer.kpi.value - total / rows.length) < 1e-6);
  const mx: any = await ask(ws, "biggest deal value");
  assert.equal(mx.answer.kpi.value, Math.max(...rows.map((r) => r.value)));
  const l: any = await ask(ws, "list deals from Pfizer");
  assert.equal(
    l.answer.result.rowCount,
    rows.filter((r) => r.client === "Pfizer").length,
  );
});

test("an AI plan with loose names is resolved to real columns and executed by the engine", async () => {
  const model = (await ask(ws, "total deal value")).answer.plan.modelId;
  const a: any = await ask(
    ws,
    "all each stage value individual",
    stub({ modelId: model, op: "SUM", measure: "deal value", by: ["STAGE"] }),
  );
  assert.equal(a.via, "stub · stub");
  const want = sumBy("stage");
  const got = groups(a);
  for (const k of Object.keys(want)) assert.equal(got[k], want[k].v, k);
  assert.equal(Object.keys(got).length, Object.keys(want).length);
});

test("an AI that invents columns, returns junk or an empty plan is replaced by the built-in parser", async () => {
  const model = (await ask(ws, "total deal value")).answer.plan.modelId;
  const want = sumBy("client");
  for (const bad of [
    { modelId: model, op: "sum", measure: "deal value", by: ["Planet"] },
    "I think the answer is 42",
    "{}",
    { modelId: "nope", op: "sum" },
  ]) {
    const a: any = await ask(ws, "deal value by client", stub(bad as any));
    assert.equal(a.via, "rules", JSON.stringify(bad));
    assert.ok(a.note, "tells the user why");
    const got = groups(a);
    for (const k of Object.keys(want)) assert.equal(got[k], want[k].v, k);
  }
});

test("a question the data cannot answer says so instead of inventing a number", async () => {
  await assert.rejects(
    () => ask(ws, "what is the weather on mars"),
    /Could not match|try/i,
  );
});
