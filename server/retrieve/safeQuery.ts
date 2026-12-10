// A closed SELECT subset. Anything else is refused. Nothing is evaluated
// with eval or passed to the database as text.
import type { DataModel, Workspace } from "@shared/schema";
import { formatValue } from "@shared/engine";
import { list } from "../db";
import { modelRows } from "../etl";
import { parseNumber } from "../parse";
import type { AskAnswer } from "../aiTasks";

const SHAPE =
  /^\s*select\s+(count\(\*\)|sum\(([a-z_][a-z0-9_]*)\)|avg\(([a-z_][a-z0-9_]*)\))\s+from\s+([a-z_][a-z0-9_]*)(?:\s+where\s+([a-z_][a-z0-9_]*)\s*=\s*'([^']{0,80})')?(?:\s+group\s+by\s+([a-z_][a-z0-9_]*))?(?:\s+limit\s+(\d{1,4}))?\s*$/i;

export function safeSelect(ws: Workspace, sql: string): AskAnswer | null {
  const m = sql.match(SHAPE);
  if (!m) return null;
  const agg = m[1].toLowerCase().startsWith("count")
    ? "count"
    : m[1].toLowerCase().startsWith("sum")
      ? "sum"
      : "avg";
  const measure = (m[2] || m[3] || "").toLowerCase();
  const table = m[4].toLowerCase();
  const whereField = m[5]?.toLowerCase();
  const whereValue = m[6];
  const group = m[7]?.toLowerCase();
  const limit = Math.min(50, Math.max(1, Number(m[8] || 20)));
  const models = list<DataModel>("model", ws.id);
  const model = models.find((x) =>
    [x.name, x.domain, x.label].some(
      (n) => (n || "").toLowerCase().replace(/\s+/g, "_") === table,
    ),
  );
  if (!model) return null;
  const names = new Set(model.fields.map((f) => f.name.toLowerCase()));
  if (measure && !names.has(measure)) return null;
  if (whereField && !names.has(whereField)) return null;
  if (group && !names.has(group)) return null;
  const fieldName = (n: string) =>
    model.fields.find((f) => f.name.toLowerCase() === n)!.name;
  let rows = modelRows(model.id);
  if (whereField) {
    const f = fieldName(whereField);
    rows = rows.filter((r) => String(r[f] ?? "") === whereValue);
  }
  const fmt = (n: number) =>
    formatValue(
      n,
      measure &&
        model.fields.find((f) => f.name.toLowerCase() === measure)?.type ===
          "money"
        ? "currency"
        : "number",
      ws.baseCurrency,
    );
  if (!group) {
    let value = rows.length;
    if (agg !== "count") {
      const nums = rows
        .map((r) => parseNumber(r[fieldName(measure)]))
        .filter((v): v is number => v != null);
      const sum = nums.reduce((a, b) => a + b, 0);
      value = agg === "avg" ? (nums.length ? sum / nums.length : 0) : sum;
    }
    return {
      spec: { modelId: model.id, metrics: [], dimensions: [], filters: [] },
      chart: "text",
      title: `${agg} ${measure || "rows"} from ${model.label}`,
      explanation: `${fmt(value)} across ${rows.length.toLocaleString("en-US")} row(s). Only this SELECT shape is run, and only against columns on the model.`,
      via: "safe-select",
    };
  }
  const g = fieldName(group);
  const bucket = new Map<string, { n: number; sum: number }>();
  for (const r of rows) {
    const key = String(r[g] ?? "(blank)");
    const cur = bucket.get(key) || { n: 0, sum: 0 };
    cur.n += 1;
    if (agg !== "count") {
      const v = parseNumber(r[fieldName(measure)]);
      if (v != null) cur.sum += v;
    }
    bucket.set(key, cur);
  }
  const lines = Array.from(bucket.entries())
    .map(([k, v]) => ({
      k,
      v:
        agg === "count" ? v.n : agg === "avg" ? (v.n ? v.sum / v.n : 0) : v.sum,
    }))
    .sort((a, b) => b.v - a.v)
    .slice(0, limit)
    .map((x) => `${x.k}: ${fmt(x.v)}`);
  return {
    spec: { modelId: model.id, metrics: [], dimensions: [g], filters: [] },
    chart: "text",
    title: `${agg} ${measure || "rows"} by ${g}`,
    explanation: lines.join("\n") || "No rows matched.",
    via: "safe-select",
  };
}
