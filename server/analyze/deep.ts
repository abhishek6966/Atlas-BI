// Extra, deterministic analyses. Every number is computed from model rows.
// Forecasts are labelled as projections and carry a residual band.
import type { DataModel, Finding, Workspace } from "@shared/schema";
import { formatValue } from "@shared/engine";
import { list, newId, put } from "../db";
import { modelRows } from "../etl";
import { concentrationFacts } from "../present/explore";
import { parseDate, parseNumber } from "../parse";

function add(
  ws: Workspace,
  partial: Omit<Finding, "id" | "workspaceId" | "rank">,
) {
  const n = list<Finding>("finding", ws.id).length;
  put("finding", ws.id, {
    ...partial,
    id: newId("fnd"),
    workspaceId: ws.id,
    rank: n,
    sources: partial.sources || [],
    rows: partial.rows || 0,
  });
}

function quantile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - i) + sorted[hi] * (i - lo);
}

function monthly(
  rows: Record<string, any>[],
  timeField: string,
  field: string,
): { month: string; total: number; n: number }[] {
  const map = new Map<string, { total: number; n: number }>();
  for (const r of rows) {
    const iso =
      parseDate(r[timeField]) ||
      (typeof r[timeField] === "string" ? r[timeField].slice(0, 10) : "");
    if (!iso || iso.length < 7) continue;
    const v = parseNumber(r[field]);
    if (v == null) continue;
    const m = iso.slice(0, 7);
    const cur = map.get(m) || { total: 0, n: 0 };
    cur.total += v;
    cur.n += 1;
    map.set(m, cur);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({ month, ...v }));
}

function project(
  series: number[],
): { next: number; low: number; high: number } | null {
  const n = series.length;
  if (n < 4) return null;
  const xbar = (n - 1) / 2;
  const ybar = series.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xbar) * (series[i] - ybar);
    den += (i - xbar) ** 2;
  }
  const slope = den ? num / den : 0;
  const intercept = ybar - slope * xbar;
  const fitted = series.map((_, i) => intercept + slope * i);
  const resid = series.map((y, i) => y - fitted[i]);
  const sd = Math.sqrt(
    resid.reduce((a, e) => a + e * e, 0) / Math.max(1, n - 2),
  );
  const next = intercept + slope * n;
  return { next, low: next - 1.96 * sd, high: next + 1.96 * sd };
}

export function addDeepFindings(ws: Workspace) {
  const cur = ws.baseCurrency;
  const models = list<DataModel>("model", ws.id).filter(
    (m) => m.domain !== "data_health" && m.domain !== "briefing",
  );
  for (const model of models) {
    const rows = modelRows(model.id);
    if (rows.length < 8) continue;
    // Dependency on a few clients, products, people…: top-1 / top-3 share, Pareto count, HHI.
    const valueField =
      model.fields.find((f) => f.role === "measure" && f.type === "money") ||
      model.fields.find(
        (f) =>
          f.role === "measure" &&
          f.type === "number" &&
          !/prob|percent|pct|rate|ratio|score|age|days/i.test(f.name),
      );
    for (const { dim, stats } of concentrationFacts(
      model,
      rows,
      valueField?.name,
      valueField?.label || "records",
    ).slice(0, 3)) {
      const what = valueField ? valueField.label.toLowerCase() : "records";
      const top = stats.top[0];
      if (!top || stats.total <= 0) continue;
      const hhi = stats.hhi ?? 0;
      const severity: Finding["severity"] =
        stats.count < 5
          ? "info"
          : stats.top1 >= 0.3
            ? "risk"
            : stats.top1 >= 0.2 || hhi >= 2500
              ? "watch"
              : "info";
      const p = (x: number) => `${Math.round(x * 1000) / 10}%`;
      add(ws, {
        domain: model.domain || "custom",
        modelId: model.id,
        severity,
        category: "concentration",
        title: `${top.value} is ${p(stats.top1)} of ${what} by ${dim.label}`,
        detail: `Top 3 ${dim.label} values (${stats.top
          .slice(0, 3)
          .map((t) => t.value)
          .join(
            ", ",
          )}) make up ${p(stats.top3)}; ${stats.pareto80} of ${stats.count} cover 80%. Concentration index (HHI) ${hhi.toLocaleString("en-US")} of 10,000${hhi >= 2500 ? " — highly concentrated" : hhi >= 1500 ? " — moderately concentrated" : " — well spread"}.`,
        value: p(stats.top1),
        basis: `${valueField ? valueField.label + " summed" : "Rows counted"} by ${dim.label} over all rows, largest first; HHI is the sum of squared percentage shares (near 0 = spread, 10,000 = one value; above 2,500 is highly concentrated).`,
        sources: [model.label],
        rows: rows.length,
      });
    }
    const measure =
      model.fields.find((f) => f.role === "measure" && f.type === "money") ||
      model.fields.find(
        (f) =>
          f.role === "measure" &&
          f.type !== "integer" &&
          !/prob|percent|pct|rate|ratio|score/i.test(f.name),
      ) ||
      model.fields.find((f) => f.role === "measure" && f.type !== "integer") ||
      model.fields.find((f) => f.role === "measure");
    const dim = model.fields.find(
      (f) => f.role === "dimension" && f.type === "string",
    );
    const time = model.timeField;
    if (!measure) continue;
    const values = rows
      .map((r) => parseNumber(r[measure.name]))
      .filter((v): v is number => v != null);
    if (values.length < 8) continue;
    const sorted = values.slice().sort((a, b) => a - b);
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = sum / values.length;
    const median = quantile(sorted, 0.5);
    const variance =
      values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length;
    const sd = Math.sqrt(variance);
    const nulls = rows.filter(
      (r) => r[measure.name] == null || r[measure.name] === "",
    ).length;
    const quality = Math.max(0, 1 - nulls / rows.length);
    add(ws, {
      domain: model.domain || "custom",
      modelId: model.id,
      severity: quality < 0.9 ? "watch" : "info",
      category: "quality",
      title: `${model.label}: data quality ${Math.round(quality * 100)}% on ${measure.label}`,
      detail: `${values.length.toLocaleString("en-US")} numeric values. Mean ${formatValue(mean, "number", cur)}, median ${formatValue(median, "number", cur)}, spread ${formatValue(sd, "number", cur)}. ${nulls} row(s) had no ${measure.label}.`,
      value: `${Math.round(quality * 100)}%`,
      basis: `Quality is 1 minus the share of rows missing ${measure.label}. Mean, median and population standard deviation are computed from the values that parsed as numbers.`,
      sources: [model.label],
      rows: rows.length,
    });
    if (sd > 0 && Math.abs(mean - median) / sd > 0.5) {
      add(ws, {
        domain: model.domain || "custom",
        modelId: model.id,
        severity: "info",
        category: "anomaly",
        title: `${measure.label} is skewed ${mean > median ? "upward" : "downward"}`,
        detail: `Mean ${formatValue(mean, "number", cur)} vs median ${formatValue(median, "number", cur)}. A few large values pull the average.`,
        value: formatValue(mean - median, "number", cur),
        basis:
          "Flagged when the mean and median differ by more than half a standard deviation.",
        sources: [model.label],
        rows: values.length,
      });
    }
    if (dim) {
      const by = new Map<string, number>();
      for (const r of rows) {
        const k = String(r[dim.name] ?? "").trim();
        const v = parseNumber(r[measure.name]);
        if (!k || v == null) continue;
        by.set(k, (by.get(k) || 0) + v);
      }
      const ranked = Array.from(by.entries())
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1]);
      const total = ranked.reduce((a, [, v]) => a + v, 0);
      if (ranked.length >= 3 && total > 0) {
        let acc = 0;
        let aCount = 0;
        for (const [, v] of ranked) {
          acc += v;
          aCount++;
          if (acc / total >= 0.8) break;
        }
        add(ws, {
          domain: model.domain || "custom",
          modelId: model.id,
          severity:
            aCount <= Math.max(1, Math.round(ranked.length * 0.2))
              ? "watch"
              : "info",
          category: "concentration",
          title: `${aCount} of ${ranked.length} ${dim.label.toLowerCase()} values cover 80% of ${measure.label.toLowerCase()}`,
          detail: `Pareto (ABC): class A is ${ranked
            .slice(0, aCount)
            .map(([k]) => k)
            .slice(0, 5)
            .join(", ")}.`,
          value: `${aCount}/${ranked.length}`,
          basis: `${measure.label} summed by ${dim.label}, largest first, until the running share reaches 80%.`,
          sources: [model.label],
          rows: rows.length,
        });
      }
    }
    if (time) {
      const series = monthly(rows, time, measure.name);
      if (series.length >= 6) {
        const last3 = series.slice(-3).reduce((a, s) => a + s.total, 0);
        const prev3 = series.slice(-6, -3).reduce((a, s) => a + s.total, 0);
        if (prev3) {
          const change = (last3 - prev3) / Math.abs(prev3);
          add(ws, {
            domain: model.domain || "custom",
            modelId: model.id,
            severity: Math.abs(change) >= 0.25 ? "watch" : "info",
            category: "trend",
            title: `${measure.label} ${change >= 0 ? "up" : "down"} ${Math.abs(change * 100).toFixed(0)}% versus the prior 3 months`,
            detail: `${series[series.length - 6].month}–${series[series.length - 4].month}: ${formatValue(prev3, "number", cur)}. ${series[series.length - 3].month}–${series[series.length - 1].month}: ${formatValue(last3, "number", cur)}.`,
            value: `${change >= 0 ? "+" : ""}${(change * 100).toFixed(0)}%`,
            basis:
              "Sum of the measure in the latest three months divided by the sum of the three months before that.",
            sources: [model.label],
            rows: rows.length,
          });
        }
        const totals = series.map((s) => s.total);
        const meanM = totals.reduce((a, b) => a + b, 0) / totals.length;
        const sdM = Math.sqrt(
          totals.reduce((a, v) => a + (v - meanM) ** 2, 0) / totals.length,
        );
        const odd = series.filter(
          (s) => sdM > 0 && Math.abs(s.total - meanM) / sdM >= 3,
        );
        if (odd.length) {
          add(ws, {
            domain: model.domain || "custom",
            modelId: model.id,
            severity: "watch",
            category: "anomaly",
            title: `${odd.length} month${odd.length === 1 ? "" : "s"} of ${measure.label.toLowerCase()} sit far from the rest`,
            detail:
              odd
                .slice(0, 4)
                .map((s) => `${s.month} ${formatValue(s.total, "number", cur)}`)
                .join(", ") + ".",
            value: String(odd.length),
            basis:
              "A month is flagged when its total is at least 3 standard deviations from the average month.",
            sources: [model.label],
            rows: rows.length,
          });
        }
        if (series.length >= 14) {
          const last = series[series.length - 1];
          const yearAgo = series.find(
            (s) =>
              s.month ===
              `${Number(last.month.slice(0, 4)) - 1}${last.month.slice(4)}`,
          );
          if (yearAgo && yearAgo.total) {
            const change =
              (last.total - yearAgo.total) / Math.abs(yearAgo.total);
            add(ws, {
              domain: model.domain || "custom",
              modelId: model.id,
              severity: "info",
              category: "trend",
              title: `${last.month} versus ${yearAgo.month}: ${change >= 0 ? "up" : "down"} ${Math.abs(change * 100).toFixed(0)}%`,
              detail: `Same month a year earlier was ${formatValue(yearAgo.total, "number", cur)}; this month is ${formatValue(last.total, "number", cur)}.`,
              value: `${change >= 0 ? "+" : ""}${(change * 100).toFixed(0)}%`,
              basis:
                "Seasonal comparison: the latest month against the same calendar month one year earlier.",
              sources: [model.label],
              rows: rows.length,
            });
          }
        }
        const band = project(totals);
        // A total that is never negative (value, count, revenue) can't be projected below zero.
        if (band && totals.every((t) => t >= 0)) {
          band.low = Math.max(0, band.low);
          band.high = Math.max(0, band.high);
        }
        if (band && !(totals.every((t) => t >= 0) && band.next <= 0)) {
          add(ws, {
            domain: model.domain || "custom",
            modelId: model.id,
            severity: "info",
            category: "trend",
            title: `If the recent line continues, next month is about ${formatValue(band.next, "number", cur)}`,
            detail: `Band ${formatValue(band.low, "number", cur)} to ${formatValue(band.high, "number", cur)}. This is a projection from the monthly totals, not a recorded figure.`,
            value: formatValue(band.next, "number", cur),
            basis:
              "Least-squares line through the monthly totals. The band is 1.96 residual standard deviations either side of the next point. It ignores seasonality.",
            sources: [model.label],
            rows: rows.length,
          });
        }
      }
      const customer = model.fields.find(
        (f) =>
          /customer|account|client|student|tenant/.test(f.name) &&
          f.role !== "measure",
      );
      if (customer && seriesFrom(rows, time).length >= 2) {
        const months = Array.from(
          new Set(
            rows
              .map((r) =>
                String(parseDate(r[time]) || r[time] || "").slice(0, 7),
              )
              .filter((m) => m.length === 7),
          ),
        ).sort();
        if (months.length >= 2) {
          const first = months[0];
          const last = months[months.length - 1];
          const cohort = new Set(
            rows
              .filter((r) =>
                String(parseDate(r[time]) || r[time] || "").startsWith(first),
              )
              .map((r) => String(r[customer.name] ?? "").trim())
              .filter(Boolean),
          );
          const later = new Set(
            rows
              .filter((r) =>
                String(parseDate(r[time]) || r[time] || "").startsWith(last),
              )
              .map((r) => String(r[customer.name] ?? "").trim()),
          );
          let kept = 0;
          for (const name of Array.from(cohort)) if (later.has(name)) kept++;
          if (cohort.size >= 3) {
            add(ws, {
              domain: model.domain || "custom",
              modelId: model.id,
              severity: kept / cohort.size < 0.5 ? "watch" : "info",
              category: "coverage",
              title: `${kept} of ${cohort.size} ${customer.label.toLowerCase()}s from ${first} also appear in ${last}`,
              detail: `Retention of the first month's names into the latest month.`,
              value: `${Math.round((kept / cohort.size) * 100)}%`,
              basis: `Distinct ${customer.label} values in ${first} that also have a row in ${last}. This is a name match, not a proven identity.`,
              sources: [model.label],
              rows: rows.length,
            });
          }
        }
      }
    }
  }
}

function seriesFrom(rows: Record<string, any>[], time: string): string[] {
  return rows.map((r) => String(parseDate(r[time]) || "")).filter(Boolean);
}
