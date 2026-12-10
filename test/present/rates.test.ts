import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-rates-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";
const { modelFromDataset } = await import("../../server/templates.ts");

const col = (
  name: string,
  inferredType: string,
  samples: string[],
  min?: number,
  max?: number,
) => ({
  name,
  inferredType,
  nullRate: 0,
  distinct: samples.length,
  samples,
  min,
  max,
});
const ds: any = {
  id: "ds_1",
  workspaceId: "ws_1",
  sourceId: "src_1",
  name: "Rates",
  rowCount: 40,
  columns: [
    col("month", "date", ["2025-01-01", "2025-02-01"]),
    col("customers", "integer", ["40", "38", "31"], 3, 40),
    col("retained", "number", ["0.95", "0.5", "0.333"], 0.1, 1),
    col("Margin %", "number", ["31.5", "29", "40"], 5, 60),
    col("Conversion rate", "number", ["0.12", "0.2"], 0.01, 0.4),
    col("Revenue", "money", ["1200.50", "980"], 10, 5000),
    col("units", "integer", ["1", "0", "1"], 0, 1),
  ],
};

test("rates are averaged and shown as percentages, never summed", () => {
  const { metrics } = modelFromDataset("ws_1", ds, "Cohorts");
  const by = (name: string) => metrics.find((m: any) => m.name === name);
  for (const f of ["retained", "margin__", "conversion_rate"]) {
    const m = metrics.find(
      (x: any) => x.agg === "avg" && x.field.startsWith(f.replace(/_+$/, "")),
    );
    assert.ok(m, `${f} is averaged`);
  }
  assert.equal(by("avg_retained")?.format, "percent");
  assert.equal(by("avg_conversion_rate")?.format, "percent");
  assert.equal(by("total_retained"), undefined);
  assert.equal(
    metrics.filter(
      (m: any) => m.agg === "sum" && /retain|margin|conversion/.test(m.field),
    ).length,
    0,
  );
});

test("counts and money are still summed", () => {
  const { metrics } = modelFromDataset("ws_1", ds, "Cohorts");
  assert.equal(
    metrics.find((m: any) => m.name === "total_customers")?.agg,
    "sum",
  );
  assert.equal(
    metrics.find((m: any) => m.name === "total_revenue")?.format,
    "currency",
  );
  // 0/1 integers are counts, not fractions.
  assert.equal(metrics.find((m: any) => m.name === "total_units")?.agg, "sum");
});
