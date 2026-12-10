// Server side of the chart recommendation engine (shared/chartSelect.ts):
// designs dashboards for any model, annotates category-profile widgets with
// the reason they were chosen, and answers the widget editor's "Suggested"
// list. Category profiles keep their preferred visuals; the engine only adds
// charts the data supports and that the board doesn't already show.
import type { DataModel, Metric, Widget, WidgetType } from "@shared/schema";
import { TIME_DIM } from "@shared/engine";
import {
  contentKey,
  evaluate,
  profileModel,
  recommend,
  selectDiverse,
  suggestTypes,
  type Candidate,
  type ModelProfile,
} from "@shared/chartSelect";
import { newId } from "../db";

export { profileModel, contentKey };
export type { ModelProfile };

/** Chart types added in 3.2.0; curated boards get these as extras. */
export const RICH_TYPES: WidgetType[] = [
  "scatter",
  "heatmap",
  "funnel",
  "treemap",
  "gauge",
  "waterfall",
  "map",
  "combo",
  "radar",
];

const withId = (c: Candidate): Widget => ({ id: newId("w"), ...c.widget });

/** Pick charts for a model. `existing` are widgets already on the board. */
export function designWidgets(
  P: ModelProfile,
  opts: {
    max: number;
    minScore?: number;
    existing?: Widget[];
    existingKeys?: Set<string>;
    types?: WidgetType[];
  },
): Widget[] {
  return selectDiverse(recommend(P), opts).map(withId);
}

/**
 * Check a template widget against the data and fill in what its type needs
 * (funnel order, map kind, trend/forecast overlays, reason). Returns null
 * when the data can't support it, so no empty or nonsensical chart is made.
 */
export function fitTemplateWidget(
  w: Widget,
  P: ModelProfile,
  source: string,
): Widget | null {
  const x: Widget = { ...w };
  const d = P.dims.find((f) => f.name === x.dimension);
  if (x.type === "funnel") {
    if (!d?.stages) return null;
    x.order = d.stages;
  }
  if (x.type === "map") {
    if (!d?.geo) return null;
    x.geo = d.geo;
  }
  if (
    (x.type === "line" || x.type === "area") &&
    x.dimension === TIME_DIM &&
    P.time
  ) {
    const buckets = periods(P, x.timeGrain || "month");
    if (x.showTrend == null) x.showTrend = buckets >= 4;
    if (x.showForecast == null)
      x.showForecast =
        buckets >= 6 &&
        !P.measures
          .find((m) => m.id === x.metrics[0])
          ?.metric.agg?.startsWith("last");
  }
  const e = evaluate(x, P);
  if ("problem" in e) {
    if (RICH_TYPES.includes(x.type)) return null;
    return x; // classic charts keep their long-standing behaviour
  }
  if (RICH_TYPES.includes(x.type) && e.score < 0.3) return null;
  x.reason = `${source}: ${e.reason}`;
  return x;
}

function periods(P: ModelProfile, grain: string): number {
  if (!P.time) return 0;
  if (grain === P.time.grain) return P.time.buckets;
  const tf = P.model.timeField!;
  const set = new Set<string>();
  for (const r of P.rows) {
    const v = String(r[tf] || "");
    if (!v) continue;
    set.add(
      grain === "year"
        ? v.slice(0, 4)
        : grain === "quarter"
          ? `${v.slice(0, 4)}-${Math.floor((Number(v.slice(5, 7)) - 1) / 3)}`
          : grain === "month"
            ? v.slice(0, 7)
            : v.slice(0, 10),
    );
  }
  return set.size;
}

/** Ranked chart types for the editor's "Suggested" hint, plus how well the current choice fits. */
export function chartSuggestions(
  model: DataModel,
  rows: Record<string, any>[],
  metrics: Metric[],
  w: Widget,
): {
  suggestions: { type: WidgetType; score: number; reason: string }[];
  current: { score?: number; reason?: string; problem?: string };
} {
  const P = profileModel(model, rows, metrics);
  const suggestions = suggestTypes(w, P, metrics).slice(0, 5);
  const e = w.type === "kpi" || w.type === "table" ? null : evaluate(w, P);
  return {
    suggestions,
    current: !e
      ? {}
      : "problem" in e
        ? { problem: e.problem }
        : { score: e.score, reason: e.reason },
  };
}
