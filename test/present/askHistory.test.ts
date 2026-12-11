import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-askh-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { newWorkspace } = await import("../../server/seed.ts");
const { put, get } = await import("../../server/db.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");
const { ask, runPlan, askMeta, assistQuestion } =
  await import("../../server/aiTasks.ts");
const { putAskHistory, listAskHistory, getAskHistory, delAskHistory } =
  await import("../../server/db.ts");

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-askh-in-"));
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

test("ask history: saved answers list newest first, reopen in full and delete", () => {
  const base = {
    workspaceId: ws.id,
    answer: { title: "T", kpi: { value: 3 } },
  };
  putAskHistory({
    ...base,
    id: "ask_a",
    question: "first",
    at: "2026-01-01T00:00:00.000Z",
  });
  putAskHistory({
    ...base,
    id: "ask_b",
    question: "second",
    at: "2026-01-02T00:00:00.000Z",
  });
  assert.deepEqual(
    listAskHistory(ws.id)
      .map((e: any) => e.question)
      .slice(0, 2),
    ["second", "first"],
  );
  assert.equal(getAskHistory("ask_a", ws.id).answer.kpi.value, 3);
  assert.equal(getAskHistory("ask_a", "other_ws"), undefined);
  delAskHistory("ask_a", ws.id);
  assert.equal(getAskHistory("ask_a", ws.id), undefined);
  // updating keeps one entry
  putAskHistory({
    ...base,
    id: "ask_b",
    question: "second (edited)",
    at: "2026-01-02T00:00:00.000Z",
  });
  assert.equal(
    listAskHistory(ws.id).filter((e: any) => e.id === "ask_b").length,
    1,
  );
  assert.equal(getAskHistory("ask_b", ws.id).question, "second (edited)");
});

test("manual query run: an edited plan is executed by the engine with correct numbers", async () => {
  const a: any = await ask(ws, "all each stage value individual");
  const plan = a.answer.plan;
  const same: any = runPlan(ws, plan);
  assert.deepEqual(groups(same), groups(a));
  assert.equal(same.via, "manual query");
  // switch the operation to a row count per stage
  const cnt: any = runPlan(ws, {
    ...plan,
    op: "count",
    measure: undefined,
    metricId: undefined,
  });
  const want = sumBy("stage");
  const got = groups(cnt);
  for (const k of Object.keys(want)) assert.equal(got[k], want[k].n, k);
  // limit to top 3
  const top: any = runPlan(ws, { ...plan, rank: { n: 3, dir: "desc" } });
  assert.ok(top.answer.result.rows.length <= 3);
  assert.throws(() => runPlan(ws, { modelId: "nope", op: "bogus" }));
});

test("inline suggestions come from the real columns and values; Ask AI works with and without a key", async () => {
  const meta = askMeta(ws);
  assert.ok(
    meta.suggestions.some((s: string) => /by stage/i.test(s)),
    "has a by-stage suggestion",
  );
  assert.ok(
    meta.suggestions.some((s: string) => /Closed Won/.test(s)),
    "uses real values",
  );
  assert.ok(
    meta.models[0].dims.some((d: any) => d.values.includes("Negotiation")),
  );
  const local: any = await assistQuestion(ws, "value by stage");
  assert.equal(local.via, "local");
  assert.ok(local.suggestions.length > 0);
  const ai: any = await assistQuestion(
    ws,
    "which clients matter most",
    stub({
      understood: "client concentration",
      suggestions: [
        { question: "Top 3 clients share of deal value", why: "dependency" },
      ],
    }),
  );
  assert.equal(ai.via, "stub · stub");
  assert.equal(ai.suggestions[0].question, "Top 3 clients share of deal value");
  const broken: any = await assistQuestion(
    ws,
    "value by stage",
    stub("not json"),
  );
  assert.equal(broken.via, "local");
});
