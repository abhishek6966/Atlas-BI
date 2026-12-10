import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-dash-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { newWorkspace } = await import("../../server/seed.ts");
const { put, list } = await import("../../server/db.ts");
const { runAnalysis } = await import("../../server/autopilot.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-dash-files-"));
const seed = (name: string) => {
  const p = path.join(tmp, name);
  fs.copyFileSync(path.resolve("seed", name), p);
  return { path: p, name, mime: "text/csv" };
};
const file = (name: string, text: string) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, text);
  return { path: p, name, mime: "text/csv" };
};

async function analyse(company: string, files: any[]) {
  const ws: any = newWorkspace({ name: company });
  ws.ownerId = "own_test";
  ws.company = company;
  put("workspace", ws.id, ws);
  await runAnalysis(ws.id, files);
  const boards = list<any>("dashboard", ws.id);
  return { boards, widgets: boards.flatMap((b: any) => b.widgets) };
}

test("known categories get their preferred rich charts automatically", async () => {
  const { widgets } = await analyse("Charts Co", [
    seed("crm_opportunities.csv"),
    seed("bank_statement_2025_2026.csv"),
    seed("shopify_orders_export.csv"),
  ]);
  const funnel = widgets.find((w: any) => w.type === "funnel");
  assert.ok(funnel, "pipeline funnel");
  assert.ok(funnel.order.length >= 3);
  assert.ok(!funnel.order.some((s: string) => /lost/i.test(s)));
  assert.ok(
    widgets.some(
      (w: any) => w.type === "waterfall" && w.mode === "contribution",
    ),
    "cash waterfall",
  );
  assert.ok(
    widgets.some((w: any) => w.type === "map" && w.geo === "world"),
    "sales map",
  );
  assert.ok(
    widgets.some((w: any) => w.type === "area" && w.showForecast),
    "trend with forecast",
  );
  const rich = widgets.filter((w: any) =>
    ["scatter", "heatmap", "funnel", "treemap", "waterfall", "map"].includes(
      w.type,
    ),
  );
  for (const w of rich) assert.ok(w.reason, `${w.title} has a reason`);
});

test("unknown data: the engine designs the dashboard (variance waterfall, gauge)", async () => {
  const ccs = ["IT", "HR", "Facilities", "Marketing", "Travel", "Legal"];
  const lines = ["Month,Cost Center,Budget,Actual,Satisfaction %"];
  for (let m = 1; m <= 12; m++)
    ccs.forEach((c, i) => {
      const b = 10000 + i * 3000;
      lines.push(
        `2025-${String(m).padStart(2, "0")}-01,${c},${b},${Math.round(b * (0.85 + ((m * 7 + i * 3) % 10) / 25))},${(0.6 + ((m + i) % 5) / 15).toFixed(2)}`,
      );
    });
  const { boards } = await analyse("Budget Co", [
    file("departmental_costs_xyz.csv", lines.join("\n")),
  ]);
  const ws = boards
    .filter((b: any) => b.area !== "Data health")
    .flatMap((b: any) => b.widgets);
  const types = ws.map((w: any) => w.type);
  assert.ok(
    ws.some((w: any) => w.type === "waterfall" && w.mode === "variance"),
    `variance waterfall in ${types}`,
  );
  assert.ok(
    ws.some((w: any) => w.type === "gauge"),
    `gauge in ${types}`,
  );
});

test("unsuitable data gets no rich charts", async () => {
  const lines = ["Name,Points"];
  for (let i = 0; i < 6; i++) lines.push(`Item ${i},${i + 1}`);
  const { boards } = await analyse("Tiny Co", [
    file("tiny_list.csv", lines.join("\n")),
  ]);
  const ws = boards
    .filter((b: any) => b.area !== "Data health")
    .flatMap((b: any) => b.widgets);
  const rich = ws.filter((w: any) =>
    [
      "scatter",
      "heatmap",
      "funnel",
      "gauge",
      "waterfall",
      "map",
      "combo",
      "radar",
    ].includes(w.type),
  );
  assert.deepEqual(
    rich.map((w: any) => w.type),
    [],
  );
});
