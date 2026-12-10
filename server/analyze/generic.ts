// Extra findings for custom tables and for prose. Numbers come from the rows
// or from the streaming totals stored on the dataset.
import type {
  DataModel,
  Dataset,
  Finding,
  Metric,
  Workspace,
} from "@shared/schema";
import { formatValue } from "@shared/engine";
import { list, newId, put } from "../db";
import { modelRows } from "../etl";
import { parseDate, parseNumber } from "../parse";
import type { IngestStats } from "../parsers/types";

function add(
  ws: Workspace,
  partial: Omit<Finding, "id" | "workspaceId" | "rank"> & { rank?: number },
) {
  const existing = list<Finding>("finding", ws.id);
  const f: Finding = {
    ...partial,
    id: newId("fnd"),
    workspaceId: ws.id,
    rank: existing.length + (partial.rank || 0),
    sources: partial.sources || [],
    rows: partial.rows || 0,
  };
  put("finding", ws.id, f);
}

export function addGenericFindings(ws: Workspace, datasets: Dataset[]) {
  const cur = ws.baseCurrency;
  for (const ds of datasets) {
    const stats = (ds as Dataset & { stats?: IngestStats }).stats;
    if (stats?.summarized && stats.sourceRows) {
      const bits = Object.entries(stats.sums)
        .slice(0, 3)
        .map(([k, v]) => `${k} ${formatValue(v, "number", cur)}`);
      add(ws, {
        domain: ds.domain || "custom",
        severity: "info",
        category: "headline",
        title: `${ds.name}: ${stats.sourceRows.toLocaleString("en-US")} rows totaled`,
        detail: bits.length
          ? `Exact totals: ${bits.join("; ")}.`
          : "Every row was included in the totals.",
        value: stats.sourceRows.toLocaleString("en-US"),
        basis:
          "One pass over the file. Charts use monthly and category totals so the full file is not held in memory.",
        sources: [ds.name],
        rows: stats.sourceRows,
      });
      if (stats.byMonth.length >= 3) {
        const measure = Object.keys(stats.sums)[0];
        const series = stats.byMonth.map((m) => m.sums[measure] || 0);
        const last = series[series.length - 1];
        const prev = series[series.length - 2];
        if (prev) {
          const change = (last - prev) / Math.abs(prev);
          add(ws, {
            domain: ds.domain || "custom",
            severity: Math.abs(change) >= 0.25 ? "watch" : "info",
            category: "trend",
            title: `${measure || "Value"} ${change >= 0 ? "rose" : "fell"} ${Math.abs(change * 100).toFixed(0)}% in the latest month`,
            detail: `${stats.byMonth[stats.byMonth.length - 2].month} ${formatValue(prev, "number", cur)} → ${stats.byMonth[stats.byMonth.length - 1].month} ${formatValue(last, "number", cur)}.`,
            value: `${change >= 0 ? "+" : ""}${(change * 100).toFixed(0)}%`,
            basis:
              "Latest complete month versus the month before, from the full-file totals.",
            sources: [ds.name],
            rows: stats.sourceRows,
          });
        }
        if (series.length >= 4) {
          const n = series.length;
          const xs = series.map((_, i) => i);
          const xbar = (n - 1) / 2;
          const ybar = series.reduce((a, b) => a + b, 0) / n;
          let num = 0;
          let den = 0;
          xs.forEach((x, i) => {
            num += (x - xbar) * (series[i] - ybar);
            den += (x - xbar) ** 2;
          });
          const slope = den ? num / den : 0;
          const next = ybar + slope * (n - xbar);
          if (series.every((v) => v >= 0) && next <= 0) continue;
          add(ws, {
            domain: ds.domain || "custom",
            severity: "info",
            category: "trend",
            title: `If the monthly trend continues, next month is about ${formatValue(next, "number", cur)}`,
            detail: `Straight-line projection from ${n} monthly totals of ${measure || "the main number"}. This is a projection, not a recorded figure.`,
            value: formatValue(next, "number", cur),
            basis:
              "Least-squares line through the monthly totals. It assumes the recent pattern continues and ignores seasonality.",
            sources: [ds.name],
            rows: stats.sourceRows,
          });
        }
      }
      for (const top of stats.top) {
        const total = top.values.reduce((a, v) => a + v.total, 0);
        if (top.values[0] && total) {
          add(ws, {
            domain: ds.domain || "custom",
            severity: top.values[0].total / total >= 0.5 ? "watch" : "info",
            category: "concentration",
            title: `Largest ${top.column}: ${top.values[0].value} (${Math.round((top.values[0].total / total) * 100)}%)`,
            detail:
              top.values
                .slice(0, 5)
                .map((v) => `${v.value} ${formatValue(v.total, "number", cur)}`)
                .join(", ") + ".",
            value: formatValue(top.values[0].total, "number", cur),
            basis: `Sum of ${top.measure} by ${top.column} across every row.`,
            sources: [ds.name],
            rows: stats.sourceRows,
          });
        }
      }
      for (const c of stats.correlations
        .filter((c) => Math.abs(c.r) >= 0.8)
        .slice(0, 2)) {
        add(ws, {
          domain: ds.domain || "custom",
          severity: "info",
          category: "anomaly",
          title: `${c.a} and ${c.b} move together (r = ${c.r})`,
          detail:
            "A strong linear relationship in the file. It does not by itself mean one causes the other.",
          value: String(c.r),
          basis:
            "Pearson correlation computed in one pass over the numeric columns.",
          sources: [ds.name],
          rows: stats.sourceRows,
        });
      }
    }
  }
  for (const model of list<DataModel>("model", ws.id).filter(
    (m) => m.domain?.startsWith("custom_") || m.name?.startsWith("custom_"),
  )) {
    const rows = modelRows(model.id);
    if (rows.length < 5) continue;
    const measures = model.fields.filter((f) => f.role === "measure");
    const dims = model.fields.filter((f) => f.role === "dimension");
    const tf = model.timeField;
    const metric = list<Metric>("metric", ws.id).find(
      (m) =>
        m.modelId === model.id &&
        m.field &&
        measures.some((f) => f.name === m.field),
    );
    if (tf && metric?.field) {
      const by = new Map<string, number>();
      for (const r of rows) {
        const d = parseDate(r[tf]) || String(r[tf] || "").slice(0, 7);
        if (!d) continue;
        const month = d.slice(0, 7);
        by.set(
          month,
          (by.get(month) || 0) + (parseNumber(r[metric.field]) || 0),
        );
      }
      const months = Array.from(by.entries()).sort(([a], [b]) =>
        a.localeCompare(b),
      );
      if (months.length >= 2) {
        const [pm, pv] = months[months.length - 2];
        const [lm, lv] = months[months.length - 1];
        if (pv) {
          const change = (lv - pv) / Math.abs(pv);
          add(ws, {
            domain: model.domain || "custom",
            modelId: model.id,
            severity: Math.abs(change) >= 0.25 ? "watch" : "info",
            category: "trend",
            title: `${metric.label} ${change >= 0 ? "up" : "down"} ${Math.abs(change * 100).toFixed(0)}% versus the previous month`,
            detail: `${pm} ${formatValue(pv, metric.format, cur)} → ${lm} ${formatValue(lv, metric.format, cur)}.`,
            value: `${change >= 0 ? "+" : ""}${(change * 100).toFixed(0)}%`,
            basis: `${metric.description} compared across the last two months in ${model.label}.`,
            sources: [model.label],
            rows: rows.length,
          });
        }
      }
    }
    if (dims[0] && metric?.field) {
      const by = new Map<string, number>();
      for (const r of rows) {
        const k = String(r[dims[0].name] ?? "").trim();
        if (!k) continue;
        by.set(k, (by.get(k) || 0) + (parseNumber(r[metric.field]) || 0));
      }
      const ranked = Array.from(by.entries()).sort((a, b) => b[1] - a[1]);
      const total = ranked.reduce((a, [, v]) => a + v, 0);
      if (ranked.length >= 2 && total) {
        add(ws, {
          domain: model.domain || "custom",
          modelId: model.id,
          severity: ranked[0][1] / total >= 0.5 ? "watch" : "info",
          category: "concentration",
          title: `Top ${dims[0].label.toLowerCase()}: ${ranked[0][0]} (${Math.round((ranked[0][1] / total) * 100)}% of ${metric.label.toLowerCase()})`,
          detail:
            ranked
              .slice(0, 5)
              .map(([k, v]) => `${k} ${formatValue(v, metric.format, cur)}`)
              .join(", ") + ".",
          value: formatValue(ranked[0][1], metric.format, cur),
          basis: `Sum of ${metric.label} grouped by ${dims[0].label}.`,
          sources: [model.label],
          rows: rows.length,
        });
        const bottom = ranked[ranked.length - 1];
        add(ws, {
          domain: model.domain || "custom",
          modelId: model.id,
          severity: "info",
          category: "concentration",
          title: `Smallest ${dims[0].label.toLowerCase()}: ${bottom[0]}`,
          detail: `${formatValue(bottom[1], metric.format, cur)} of ${metric.label.toLowerCase()}.`,
          value: formatValue(bottom[1], metric.format, cur),
          basis: `Lowest group total of ${metric.label} by ${dims[0].label}.`,
          sources: [model.label],
          rows: rows.length,
        });
      }
    }
  }
}

export function addBriefingFindings(
  ws: Workspace,
  model: DataModel | undefined,
) {
  if (!model) return;
  const rows = modelRows(model.id);
  if (!rows.length) return;
  const kinds = [
    "risk",
    "deadline",
    "decision",
    "action",
    "obligation",
  ] as const;
  for (const kind of kinds) {
    const hit = rows.filter((r) => r.kind === kind);
    if (!hit.length) continue;
    const severity =
      kind === "risk"
        ? "risk"
        : kind === "deadline" || kind === "obligation"
          ? "watch"
          : "info";
    add(ws, {
      domain: "briefing",
      modelId: model.id,
      severity,
      category:
        kind === "risk"
          ? "anomaly"
          : kind === "deadline"
            ? "threshold"
            : "headline",
      title: `${hit.length} ${kind}${hit.length === 1 ? "" : "s"} pulled from the documents`,
      detail: hit
        .slice(0, 3)
        .map((r) => `${r.document}: ${r.detail}`)
        .join(" "),
      value: String(hit.length),
      basis:
        "Sentences in the uploaded text that match this kind of statement. The wording is quoted from the file, not rewritten.",
      sources: Array.from(
        new Set(hit.map((r) => String(r.document || "")).filter(Boolean)),
      ),
      rows: hit.length,
    });
  }
}
