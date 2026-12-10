import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-seg-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { cohortRows, clusterRows } =
  await import("../../server/analyze/segments.ts");

test("cohort grid covers each later month", () => {
  const rows = [
    { customer: "A", date: "2024-01-15", amount: 10 },
    { customer: "A", date: "2024-03-01", amount: 5 },
    { customer: "B", date: "2024-01-02", amount: 8 },
    { customer: "B", date: "2024-02-02", amount: 8 },
    { customer: "C", date: "2024-02-11", amount: 3 },
  ];
  const grid = cohortRows(rows, "customer", "date");
  const jan = grid.filter((r) => r.cohort === "2024-01");
  assert.equal(jan.length, 3);
  const janMar = jan.find((r) => r.month === "2024-03-01");
  assert.ok(janMar);
  assert.equal(janMar.customers, 2);
  assert.equal(janMar.still_active, 1);
  assert.equal(janMar.retained, 0.5);
  const feb = grid.find(
    (r) => r.cohort === "2024-02" && r.month === "2024-02-01",
  );
  assert.equal(feb.customers, 1);
  assert.equal(feb.still_active, 1);
});

test("k-means separates a wide gap and repeats", () => {
  const entities = [];
  for (let i = 0; i < 6; i++)
    entities.push({ name: `low-${i}`, features: [10, 1, 5] });
  for (let i = 0; i < 6; i++)
    entities.push({ name: `high-${i}`, features: [5000, 40, 0] });
  const a = clusterRows(entities);
  const b = clusterRows(entities);
  assert.ok(a.k >= 2 && a.k <= 4);
  assert.equal(a.rows.length, 12);
  const group = (rows: { name: string; cluster: string }[], name: string) =>
    rows.find((r) => r.name === name)!.cluster;
  assert.notEqual(group(a.rows, "low-0"), group(a.rows, "high-0"));
  assert.equal(group(a.rows, "low-0"), group(a.rows, "low-5"));
  assert.deepEqual(a.rows, b.rows);
  assert.deepEqual(clusterRows(entities.slice(0, 5)), { rows: [], k: 0 });
});
