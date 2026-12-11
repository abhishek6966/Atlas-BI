import { Suspense, lazy, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  ZAxis,
  Tooltip,
  CartesianGrid,
  Legend,
  ComposedChart,
  ScatterChart,
  Scatter,
  Treemap,
  RadarChart,
  Radar,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  ReferenceLine,
} from "recharts";
import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import type {
  DataModel,
  Filter,
  Metric,
  PaletteName,
  QueryResult,
  Widget,
} from "@shared/schema";
import { resultProblem, widgetQuery, TYPE_LABEL } from "@shared/chartSelect";
import { trendForecast, nextPeriods } from "@shared/forecast";
import { api, useWs } from "@/lib/api";
import { formatValue } from "@/lib/format";
import {
  NEG,
  POS,
  diverging,
  inkOn,
  paletteColors,
  sequential,
  useIsDark,
} from "@/lib/palette";
import { cn } from "@/lib/utils";
import { sparkRange, trimSpark } from "@shared/spark";
import { Fit, usePrintWidth } from "@/lib/printLayout";

const GeoMap = lazy(() => import("./charts/GeoMap"));

/** Stable palette slot for a metric, so a measure keeps its colour everywhere. */
export function accentIndex(key: string, n: number) {
  let h = 7;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % Math.min(n, 8);
}

/** Default (vibrant) chart colours; they follow the theme through --chart-N. */
export const COLORS = paletteColors("vibrant", false);
const MON = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
/** "2025-03" → "Mar 25", "2025-Q1" stays, "2025-03-14" → "14 Mar". */
export const timeTick = (v: any) => {
  const s = String(v ?? "");
  let m = s.match(/^(\d{4})-(\d{2})$/);
  if (m) return `${MON[+m[2] - 1]} ${m[1].slice(2)}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${+m[3]} ${MON[+m[2] - 1]}`;
  return s;
};
const TIME = "__time";
// Spending above budget is bad news even when a metric has no direction set.
const COSTISH = /cost|spend|expense|opex|capex|payroll/i;

type Ctx = {
  filters: Filter[];
  dateRange?: { from?: string; to?: string };
  onCross?: (field: string, value: string) => void;
  crossActive?: { field: string; value: string } | null;
};

/** The request a widget sends (kpi or query) and its cache key; the PDF report prefetches these in one batch. */
export function widgetRequest(
  wsId: string,
  w: Widget,
  ctx: Ctx,
  model?: DataModel,
) {
  // Only apply dashboard filters whose field exists on this widget's model.
  const names = new Set(model?.fields.map((f) => f.name));
  const cross =
    ctx.crossActive && ctx.crossActive.field !== w.dimension
      ? [
          {
            field: ctx.crossActive.field,
            op: "eq" as const,
            value: ctx.crossActive.value,
          },
        ]
      : [];
  // Dashboard filters apply only when the field exists on this widget's model; the clicked chart highlights instead of filtering itself.
  const filters = [
    ...(w.filters || []),
    ...[...ctx.filters, ...cross].filter((f) => names.has(f.field)),
  ];
  const body =
    w.type === "kpi"
      ? {
          modelId: w.modelId,
          metricId: w.metrics[0],
          filters,
          dateRange: ctx.dateRange,
        }
      : {
          modelId: w.modelId,
          filters,
          dateRange: ctx.dateRange,
          ...widgetQuery(w),
        };
  const kind = w.type === "kpi" ? ("kpi" as const) : ("query" as const);
  return {
    kind,
    body,
    key: ["widget", wsId, kind, JSON.stringify(body)],
    enabled: !!w.modelId && w.metrics.length > 0,
  };
}

function useWidgetData(w: Widget, ctx: Ctx, model?: DataModel, preset?: unknown) {
  const { wsId } = useWs();
  const req = widgetRequest(wsId, w, ctx, model);
  return useQuery<any>({
    queryKey: preset ? ["widget-preset", w.id] : req.key,
    queryFn: () => (preset ? Promise.resolve(preset) : api("POST", `/api/ws/${wsId}/${req.kind}`, req.body)),
    enabled: preset ? true : req.enabled,
    initialData: preset || undefined,
    staleTime: preset ? Infinity : 30_000,
  });
}

function Hint({ type, text }: { type: Widget["type"]; text: string }) {
  return (
    <div
      className="flex h-full min-h-[120px] items-center justify-center p-3"
      data-testid="widget-hint"
    >
      <div className="flex max-w-sm items-start gap-2 rounded-md border border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          <span className="font-medium text-foreground">
            Can't draw a {TYPE_LABEL[type].toLowerCase()} here.
          </span>{" "}
          {text}
        </span>
      </div>
    </div>
  );
}

/** Sparkline y-range: from the data, padded slightly so the curve never clips at the top or bottom. */
const sparkDomain = (spark: { value: any }[]): [number, number] => sparkRange(spark);

/** Shorten text with an ellipsis so it fits a width (bold capitals are about 0.74 em wide). */
const fitText = (t: string, px: number, size: number) => {
  const n = Math.max(1, Math.floor(px / (size * 0.74)));
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t;
};

export function WidgetView({
  w,
  ctx,
  model,
  metrics,
  palette,
  data,
}: {
  w: Widget;
  ctx: Ctx;
  model?: DataModel;
  metrics: Record<string, Metric>;
  palette?: PaletteName;
  /** Already-computed result (Ask answers), used instead of fetching. */
  data?: unknown;
}) {
  const { ws } = useWs();
  const cur = ws?.baseCurrency || "USD";
  const dark = useIsDark();
  const C = useMemo(
    () => paletteColors(w.palette || palette, dark),
    [w.palette, palette, dark],
  );
  const q = useWidgetData(w, ctx, model, data);
  const printW = usePrintWidth();
  // One colour per measure (the same metric is the same colour on every chart and KPI card);
  // further series step along the palette from there.
  const ai = accentIndex(w.metrics[0] || w.id, C.length);
  const A = C[ai];
  const S = (i: number) => C[(ai + i) % C.length];
  const dimLabel = (d?: string) =>
    d === TIME
      ? "Period"
      : model?.fields.find((f) => f.name === d)?.label || d || "";

  if (q.isLoading)
    return (
      <div className="h-full min-h-[120px] animate-pulse rounded-md bg-muted/60" />
    );
  if (q.error)
    return (
      <div className="text-sm text-destructive">
        {(q.error as Error).message}
      </div>
    );
  if (!q.data)
    return (
      <div className="text-sm text-muted-foreground">
        Pick a metric to show data.
      </div>
    );

  if (w.type === "kpi") {
    const m = metrics[w.metrics[0]];
    const { value, delta, previous } = q.data;
    // Empty periods at either end are dropped so the line spans the card edge to edge.
    const spark = trimSpark(q.data.spark);
    const up = delta != null && delta >= 0;
    const dir = (m as any)?.goodDirection || "up";
    const good =
      delta == null || Math.abs(delta) < 0.005
        ? null
        : dir === "neutral"
          ? null
          : dir === "down"
            ? delta < 0
            : delta > 0;
    return (
      <div
        className={cn(
          "flex flex-col justify-between gap-2",
          printW == null && "h-full",
        )}
      >
        <div
          className="text-xl font-semibold tracking-tight tabular md:text-[1.6rem]"
          data-testid={`kpi-value-${w.id}`}
        >
          {formatValue(value, m?.format, cur)}
        </div>
        <div className="flex items-center gap-2 text-xs">
          {delta != null ? (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 font-medium tabular",
                good == null
                  ? "text-muted-foreground"
                  : good
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-red-700 dark:text-red-400",
              )}
            >
              {up ? (
                <ArrowUpRight className="h-3.5 w-3.5" />
              ) : (
                <ArrowDownRight className="h-3.5 w-3.5" />
              )}
              {(Math.abs(delta) * 100).toFixed(1)}%
            </span>
          ) : (
            <span className="text-muted-foreground">
              {ctx.dateRange?.from ? "No earlier data to compare" : "All dates"}
            </span>
          )}
          {previous != null && (
            <span className="truncate text-muted-foreground">
              vs {formatValue(previous, m?.format, cur, true)} prior period
            </span>
          )}
        </div>
        {spark?.length > 1 && (
          // Fixed box with a little padding all round; the fill is clipped to the card's rounded corners.
          <div
            className={cn(
              "w-full shrink-0 overflow-hidden rounded-md",
              printW != null ? "h-9" : "h-11",
            )}
            data-testid={`kpi-spark-${w.id}`}
          >
            {printW != null ? (
              <AreaChart
                width={Math.max(40, printW)}
                height={32}
                data={spark}
                margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
              >
                <XAxis hide dataKey="period" padding={{ left: 0, right: 0 }} />
                <YAxis hide domain={sparkDomain(spark)} />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke={A}
                  fill={A}
                  fillOpacity={0.18}
                  strokeWidth={1.75}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              </AreaChart>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={spark}
                  margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
                >
                  <XAxis hide dataKey="period" padding={{ left: 0, right: 0 }} />
                  <YAxis hide domain={sparkDomain(spark)} />
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke={A}
                    fill={A}
                    fillOpacity={0.18}
                    strokeWidth={1.75}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        )}
      </div>
    );
  }

  const r = q.data as QueryResult;
  if (!r.rows.length)
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        No data for these filters.
      </div>
    );
  const problem = resultProblem(w, r, dimLabel(w.dimension));
  if (problem) return <Hint type={w.type} text={problem} />;
  const mcols = r.columns.filter((c) => c.kind === "metric");
  const fmt = (name: string) => r.columns.find((c) => c.name === name)?.format;
  const tick = (v: any) =>
    formatValue(Number(v), fmt(mcols[0]?.name), cur, true);
  const tip = (v: any, name: any) => [
    Array.isArray(v)
      ? v
          .map((x) => formatValue(Number(x), fmt(mcols[0]?.name), cur))
          .join(" – ")
      : formatValue(Number(v), fmt(String(name)) || fmt(mcols[0]?.name), cur),
    r.columns.find((c) => c.name === name)?.label || name,
  ];
  const dim = w.dimension || "";
  const click = (d: any) => {
    const v = d?.activeLabel ?? d?.payload?.[dim] ?? d?.[dim];
    if (ctx.onCross && dim && dim !== TIME && v != null)
      ctx.onCross(dim, String(v));
  };
  const axis = {
    stroke: "hsl(var(--muted-foreground))",
    fontSize: 11,
    tickLine: false,
    axisLine: false,
  } as const;
  const tipStyle = {
    contentStyle: {
      background: "hsl(var(--popover))",
      border: "1px solid hsl(var(--border))",
      borderRadius: 8,
      fontSize: 12,
      boxShadow: "0 8px 24px -12px rgba(0,0,0,.25)",
    },
    labelStyle: { color: "hsl(var(--foreground))" },
  };
  const grid = (
    <CartesianGrid
      stroke="hsl(var(--border))"
      strokeDasharray="3 3"
      vertical={false}
    />
  );
  const isActive = (v: any) =>
    !ctx.crossActive ||
    ctx.crossActive.field !== dim ||
    ctx.crossActive.value === String(v);
  const label = (v: any) => (dim === TIME ? timeTick(v) : String(v ?? "—"));
  // n is in lower-case characters; capitals and digits are wider, and a label with no spaces can't wrap.
  const short = (v: any, n = 20) => {
    const t = label(v);
    let w = 0;
    for (let i = 0; i < t.length; i++) {
      w += /[A-Z0-9@#%&WM]/.test(t[i]) ? 1.35 : 1;
      if (w > n) return t.slice(0, Math.max(1, i - 1)) + "…";
    }
    return t;
  };

  if (w.type === "table") {
    const detail = !!w.columns?.length;
    return (
      <div className={cn("overflow-auto", detail ? "max-h-[520px]" : "max-h-[340px]")}>
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b text-left text-xs text-muted-foreground">
              {r.columns.map((c) => (
                <th
                  key={c.name}
                  className={cn(
                    "px-2 py-1.5 font-medium",
                    c.kind === "metric" && "text-right",
                  )}
                >
                  {c.name === TIME ? "Period" : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.rows.map((row, i) => (
              <tr
                key={i}
                className={cn("border-b last:border-0 hover:bg-muted/50", !detail && "cursor-pointer")}
                onClick={detail ? undefined : () => click({ [dim]: row[dim] })}
              >
                {r.columns.map((c) => (
                  <td
                    key={c.name}
                    className={cn(
                      "px-2 py-1.5",
                      c.kind === "metric" && "text-right tabular",
                    )}
                  >
                    {c.kind === "metric"
                      ? formatValue(row[c.name], c.format, cur)
                      : c.name === TIME
                        ? timeTick(row[c.name])
                        : String(row[c.name] ?? "—")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {detail && r.truncated && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground" data-testid="detail-truncated">
            Showing the first {r.rows.length.toLocaleString()} rows. Use the filters to narrow it down.
          </div>
        )}
      </div>
    );
  }

  if (w.type === "pie") {
    const m = mcols[0].name;
    return (
      <Fit height={260}>
        <PieChart>
          <Pie
            data={r.rows}
            dataKey={m}
            nameKey={dim}
            innerRadius="55%"
            outerRadius="85%"
            paddingAngle={1.5}
            stroke="hsl(var(--card))"
            strokeWidth={2}
            onClick={(d: any) =>
              click({ [dim]: d?.payload?.[dim] ?? d?.[dim] })
            }
            isAnimationActive={false}
          >
            {r.rows.map((row, i) => (
              <Cell
                key={i}
                fill={C[i % C.length]}
                opacity={isActive(row[dim]) ? 1 : 0.3}
                className="cursor-pointer"
              />
            ))}
          </Pie>
          <Tooltip {...tipStyle} formatter={tip} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </Fit>
    );
  }

  if (w.type === "stacked" && w.series) {
    const keys = Array.from(
      new Set(r.rows.map((x) => String(x[w.series!] ?? "—"))),
    ).slice(0, 12);
    const m = mcols[0].name;
    const by = new Map<string, any>();
    for (const row of r.rows) {
      const k = String(row[dim]);
      const o = by.get(k) || { [dim]: row[dim] };
      o[String(row[w.series!] ?? "—")] =
        (o[String(row[w.series!] ?? "—")] || 0) + (row[m] || 0);
      by.set(k, o);
    }
    const rank = (v: any) => {
      const i = w.order?.indexOf(String(v)) ?? -1;
      return i < 0 ? 1e6 : i;
    };
    const data = Array.from(by.values()).sort((a, b) =>
      dim === TIME
        ? String(a[dim]).localeCompare(String(b[dim]))
        : w.order?.length
          ? rank(a[dim]) - rank(b[dim])
          : 0,
    );
    return (
      <Fit height={260}>
        <BarChart data={data} onClick={click} margin={{ left: 4, right: 8 }}>
          {grid}
          <XAxis
            dataKey={dim}
            {...axis}
            tickFormatter={dim === TIME ? timeTick : undefined}
          />
          <YAxis {...axis} tickFormatter={tick} width={56} />
          <Tooltip
            {...tipStyle}
            labelFormatter={dim === TIME ? timeTick : undefined}
            formatter={(v: any, n: any) => [
              formatValue(Number(v), fmt(m), cur),
              n,
            ]}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {keys.map((k, i) => (
            <Bar
              key={k}
              dataKey={k}
              stackId="a"
              fill={C[i % C.length]}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </Fit>
    );
  }

  if (w.type === "bar" || w.type === "hbar" || w.type === "stacked") {
    const horiz = w.type === "hbar";
    return (
      <Fit height={horiz ? Math.max(200, r.rows.length * 26 + 30) : 260}>
        <BarChart
          data={r.rows}
          layout={horiz ? "vertical" : "horizontal"}
          onClick={click}
          margin={{ left: 4, right: 24 }}
        >
          {grid}
          {horiz ? (
            <>
              <XAxis type="number" {...axis} tickFormatter={tick} />
              <YAxis
                type="category"
                dataKey={dim}
                {...axis}
                width={132}
                interval={0}
                tickFormatter={(v: any) => short(v)}
              />
            </>
          ) : (
            <>
              <XAxis
                dataKey={dim}
                {...axis}
                tickFormatter={dim === TIME ? timeTick : undefined}
              />
              <YAxis {...axis} tickFormatter={tick} width={56} />
            </>
          )}
          <Tooltip
            {...tipStyle}
            labelFormatter={dim === TIME ? timeTick : undefined}
            formatter={tip}
            cursor={{ fill: "hsl(var(--muted))" }}
          />
          {mcols.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
          {mcols.map((c, i) => (
            <Bar
              key={c.name}
              dataKey={c.name}
              name={c.label}
              fill={S(i)}
              radius={horiz ? [0, 4, 4, 0] : [4, 4, 0, 0]}
              maxBarSize={horiz ? 26 : 48}
              className="cursor-pointer"
              isAnimationActive={false}
            >
              {mcols.length === 1 &&
                r.rows.map((row, j) => (
                  <Cell
                    key={j}
                    fill={
                      dim === TIME || r.rows.length > 14
                        ? S(i)
                        : C[j % C.length]
                    }
                    opacity={isActive(row[dim]) ? 1 : 0.3}
                  />
                ))}
            </Bar>
          ))}
        </BarChart>
      </Fit>
    );
  }

  // ------------------------------------------------------------ 3.2.0 charts
  if (w.type === "scatter") {
    const [mx, my, mz] = mcols;
    const all = r.rows.filter(
      (x) => Number.isFinite(x[mx.name]) && Number.isFinite(x[my.name]),
    );
    // Heavily skewed positive axes (a few giants, many small) read better on a log scale.
    const skewed = (key: string) => {
      const v = all.map((x) => Number(x[key])).sort((a, b) => a - b);
      return (
        v.length >= 8 &&
        v[0] > 0 &&
        v[v.length - 1] / Math.max(v[Math.floor(v.length / 2)], 1e-9) > 25
      );
    };
    const logX = skewed(mx.name);
    const logY = skewed(my.name);
    const pts = all;
    const zMax = mz
      ? Math.max(...pts.map((x) => Number(x[mz.name]) || 0), 1e-9)
      : 1;
    const shade = sequential(A, dark);
    const color = (row: any, _i: number) =>
      mz
        ? shade(
            0.4 +
              0.6 *
                Math.max(0, Math.min(1, (Number(row[mz.name]) || 0) / zMax)),
          )
        : A;
    return (
      <Fit height={280}>
        <ScatterChart margin={{ left: 4, right: 16, top: 8, bottom: 4 }}>
          <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
          <XAxis
            type="number"
            dataKey={mx.name}
            name={mx.label}
            padding={{ left: 10, right: 10 }}
            {...axis}
            {...(logX
              ? { scale: "log" as const, domain: ["auto", "auto"] as any }
              : {})}
            tickFormatter={(v) => formatValue(Number(v), mx.format, cur, true)}
            label={{
              value: logX ? `${mx.label} (log)` : mx.label,
              position: "insideBottomRight",
              offset: -2,
              fontSize: 10,
              fill: "hsl(var(--muted-foreground))",
            }}
          />
          <YAxis
            type="number"
            dataKey={my.name}
            name={my.label}
            padding={{ top: 10, bottom: 10 }}
            {...axis}
            {...(logY
              ? { scale: "log" as const, domain: ["auto", "auto"] as any }
              : {})}
            width={56}
            tickFormatter={(v) => formatValue(Number(v), my.format, cur, true)}
          />
          {mz ? (
            <ZAxis
              type="number"
              dataKey={mz.name}
              range={[40, 520]}
              name={mz.label}
            />
          ) : (
            <ZAxis range={[70, 70]} />
          )}
          <Tooltip
            {...tipStyle}
            cursor={{ strokeDasharray: "3 3" }}
            content={({ active, payload }: any) => {
              const p = active && payload?.[0]?.payload;
              if (!p) return null;
              return (
                <div className="rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md">
                  <div className="mb-0.5 font-medium">{label(p[dim])}</div>
                  {[mx, my, mz].filter(Boolean).map((c) => (
                    <div
                      key={c!.name}
                      className="tabular text-muted-foreground"
                    >
                      {c!.label}:{" "}
                      <span className="text-foreground">
                        {formatValue(p[c!.name], c!.format, cur)}
                      </span>
                    </div>
                  ))}
                </div>
              );
            }}
          />
          <Scatter
            data={pts}
            onClick={(d: any) =>
              click({ [dim]: d?.payload?.[dim] ?? d?.[dim] })
            }
            isAnimationActive={false}
            className="cursor-pointer"
          >
            {pts.map((row, i) => (
              <Cell
                key={i}
                fill={color(row, i)}
                fillOpacity={isActive(row[dim]) ? 0.72 : 0.15}
                stroke={color(row, i)}
              />
            ))}
          </Scatter>
        </ScatterChart>
      </Fit>
    );
  }

  if (w.type === "heatmap") {
    const m = mcols[0];
    const sKey = w.series!;
    const totals = (key: string) => {
      const t = new Map<string, number>();
      for (const row of r.rows)
        t.set(
          String(row[key]),
          (t.get(String(row[key])) || 0) + (Number(row[m.name]) || 0),
        );
      return t;
    };
    const order = (key: string, cap: number) => {
      const t = totals(key);
      const vals = Array.from(t.keys());
      return key === TIME || /month|date|cohort|period/i.test(key)
        ? vals.sort().slice(-cap)
        : vals.sort((a, b) => (t.get(b) || 0) - (t.get(a) || 0)).slice(0, cap);
    };
    const rowsK = order(dim, 24);
    const colsK = order(sKey, 24);
    const cell = new Map<string, number>();
    for (const row of r.rows)
      cell.set(`${row[dim]}\u0001${row[sKey]}`, Number(row[m.name]));
    const vals = Array.from(cell.values()).filter(Number.isFinite);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const div = lo < 0 && hi > 0;
    const asPct =
      m.format === "percent" ||
      (/retain|rate|share/i.test(m.label) && hi <= 1 && lo >= 0);
    const f = (v: number) =>
      asPct ? `${Math.round(v * 100)}%` : formatValue(v, m.format, cur, true);
    const seq = sequential(A, dark);
    const dv = diverging(dark);
    const bg = (v: number) =>
      div
        ? dv(v / Math.max(Math.abs(lo), Math.abs(hi)))
        : seq(hi > lo ? (v - Math.min(0, lo)) / (hi - Math.min(0, lo)) : 1);
    const lab = (k: string, key: string) =>
      key === TIME
        ? timeTick(k)
        : /^\d{4}-\d{2}-01$/.test(k)
          ? timeTick(k.slice(0, 7))
          : k;
    const showText = colsK.length <= 12;
    // Printed heatmaps have narrow fixed columns: long column labels are set sideways.
    const tilt = printW != null && colsK.length > 9;
    const cellText = (v: number) => {
      if (asPct) return `${Math.round(v * 100)}%`;
      const a = Math.abs(v);
      const o: Intl.NumberFormatOptions = {
        maximumFractionDigits: a >= 1000 ? 1 : a >= 10 ? 0 : 2,
      };
      if (a >= 1000) o.notation = "compact";
      if (m.format === "currency")
        Object.assign(o, {
          style: "currency",
          currency: cur,
          minimumFractionDigits: 0,
        });
      try {
        return new Intl.NumberFormat("en-US", o).format(v);
      } catch {
        return f(v);
      }
    };
    return (
      <div className="max-h-[340px] overflow-auto">
        <table
          className="w-full border-separate text-[11px]"
          style={{ borderSpacing: 2 }}
        >
          <thead className="sticky top-0 bg-card">
            <tr>
              <th className="sticky left-0 bg-card" />
              {colsK.map((c) => (
                <th
                  key={c}
                  className="whitespace-nowrap px-1 pb-1 text-center font-medium text-muted-foreground"
                  style={
                    tilt
                      ? {
                          writingMode: "vertical-rl",
                          transform: "rotate(180deg)",
                          height: `${Math.min(19, 3 + 1.7 * Math.max(...colsK.map((c) => lab(c, sKey).slice(0, 12).length)))}mm`,
                          padding: "0 0 2px",
                          verticalAlign: "bottom",
                          textAlign: "left",
                        }
                      : undefined
                  }
                >
                  {lab(c, sKey).slice(0, 12)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowsK.map((rk) => (
              <tr key={rk}>
                <th
                  className="sticky left-0 max-w-[140px] truncate bg-card pr-2 text-left font-medium text-muted-foreground"
                  title={lab(rk, dim)}
                >
                  {lab(rk, dim)}
                </th>
                {colsK.map((ck) => {
                  const v = cell.get(`${rk}\u0001${ck}`);
                  const has = v != null && Number.isFinite(v);
                  const b = has ? bg(v!) : "transparent";
                  return (
                    <td
                      key={ck}
                      title={`${lab(rk, dim)} · ${lab(ck, sKey)}: ${has ? f(v!) : "no data"}`}
                      onClick={() => has && click({ [dim]: rk })}
                      className={cn(
                        "h-7 min-w-[34px] rounded-[3px] text-center tabular",
                        has ? "cursor-pointer" : "bg-muted/30",
                        !isActive(rk) && "opacity-30",
                      )}
                      style={{
                        background: has ? b : undefined,
                        color: has ? inkOn(b) : undefined,
                      }}
                    >
                      {has && showText ? cellText(v!) : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="tabular">{f(div ? lo : Math.min(0, lo))}</span>
          <span
            className="h-2 w-24 rounded-full"
            style={{
              background: div
                ? `linear-gradient(90deg, ${dv(-1)}, ${dv(0)}, ${dv(1)})`
                : `linear-gradient(90deg, ${seq(0)}, ${seq(0.5)}, ${seq(1)})`,
            }}
          />
          <span className="tabular">{f(hi)}</span>
        </div>
      </div>
    );
  }

  if (w.type === "funnel") {
    const m = mcols[0];
    const byName = new Map(
      r.rows.map((x) => [String(x[dim]), Number(x[m.name]) || 0]),
    );
    const ordered = (
      w.order?.length ? w.order.filter((s) => byName.has(s)) : []
    ).concat(
      Array.from(byName.keys())
        .filter((k) => !w.order?.includes(k))
        .sort((a, b) => (byName.get(b) || 0) - (byName.get(a) || 0))
        .filter(() => !w.order?.length),
    );
    const raw = ordered.map((k) => ({ k, v: byName.get(k) || 0 }));
    // A pipeline snapshot counts each record at its current stage. When the
    // order is known and the metric adds up, show how many reached each stage
    // (this stage or a later one) so the funnel narrows as it should.
    const agg = (metrics[w.metrics[0]] as any)?.agg;
    const cumulative =
      !!w.order?.length &&
      (agg === "sum" || agg === "count") &&
      raw.some((s, i) => i > 0 && s.v > raw[i - 1].v);
    const steps = cumulative
      ? raw.map((s, i) => ({
          k: s.k,
          v: raw.slice(i).reduce((a, x) => a + x.v, 0),
        }))
      : raw;
    const top = Math.max(...steps.map((s) => s.v), 1);
    return (
      <div className="flex flex-col gap-1.5 py-1" data-testid="funnel">
        {steps.map((s, i) => {
          const pctW = Math.max(4, (s.v / top) * 100);
          const conv = i > 0 && steps[i - 1].v ? s.v / steps[i - 1].v : null;
          return (
            <button
              key={s.k}
              onClick={() => click({ [dim]: s.k })}
              className={cn(
                "group grid grid-cols-[minmax(80px,32%)_1fr_auto] items-center gap-2 text-left text-xs",
                !isActive(s.k) && "opacity-30",
              )}
            >
              <span className="truncate text-muted-foreground" title={s.k}>
                {s.k}
              </span>
              <span className="flex justify-center">
                <span
                  className="flex h-7 items-center justify-center rounded-md text-[11px] font-medium tabular transition-[filter] group-hover:brightness-110"
                  style={{
                    width: `${pctW}%`,
                    background: C[i % C.length],
                    color: "#fff",
                  }}
                >
                  {pctW > 22 ? formatValue(s.v, m.format, cur, true) : ""}
                </span>
              </span>
              <span className="w-16 text-right tabular text-muted-foreground">
                {conv == null
                  ? formatValue(s.v, m.format, cur, true)
                  : `${Math.round(conv * 100)}% ↓`}
              </span>
            </button>
          );
        })}
        {steps.length > 1 && (
          <div className="pt-1 text-[11px] text-muted-foreground">
            Overall:{" "}
            {Math.round(
              ((steps[steps.length - 1].v || 0) / (steps[0].v || 1)) * 100,
            )}
            % of {steps[0].k} reach {steps[steps.length - 1].k}.{" "}
            {cumulative
              ? " Each step counts records at that stage or later."
              : ""}{" "}
            Right column: share kept from the step above.
          </div>
        )}
      </div>
    );
  }

  if (w.type === "treemap") {
    const m = mcols[0];
    const pos = r.rows.filter((x) => Number(x[m.name]) > 0);
    const parentKey = w.series && w.series !== dim ? w.series : null;
    const parents = parentKey
      ? Array.from(new Set(pos.map((x) => String(x[parentKey]))))
      : [];
    const data = parentKey
      ? parents.map((p, i) => ({
          name: p,
          color: C[i % C.length],
          children: pos
            .filter((x) => String(x[parentKey]) === p)
            .map((x) => ({
              name: String(x[dim]),
              size: Number(x[m.name]),
              color: C[i % C.length],
            })),
        }))
      : pos.map((x, i) => ({
          name: String(x[dim]),
          size: Number(x[m.name]),
          color: C[i % C.length],
        }));
    const total = pos.reduce((a, x) => a + Number(x[m.name]), 0) || 1;
    const Content = (p: any) => {
      const { x, y, width, height, name, depth, size } = p;
      if (
        depth === 0 ||
        (parentKey && depth === 1) ||
        width <= 0 ||
        height <= 0
      )
        return <g />;
      const color = p.color || p.root?.color || A;
      const big = width > 56 && height > 30;
      return (
        <g className="cursor-pointer" opacity={isActive(name) ? 1 : 0.3}>
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            rx={3}
            fill={color}
            fillOpacity={0.92}
            stroke="hsl(var(--card))"
            strokeWidth={2}
          />
          {big && (
            <text
              x={x + 6}
              y={y + 15}
              fontSize={11}
              fontWeight={600}
              fill="#fff"
            >
              {fitText(String(name), width - 12, 11)}
            </text>
          )}
          {big && height > 44 && (
            <text
              x={x + 6}
              y={y + 29}
              fontSize={10}
              fill="#fff"
              fillOpacity={0.85}
            >
              {fitText(
                `${formatValue(size, m.format, cur, true)} · ${Math.round((size / total) * 100)}%`,
                width - 12,
                10,
              )}
            </text>
          )}
        </g>
      );
    };
    return (
      <div>
        <Fit height={270}>
          <Treemap
            data={data as any}
            dataKey="size"
            nameKey="name"
            isAnimationActive={false}
            content={<Content />}
            onClick={(n: any) => n?.name && click({ [dim]: n.name })}
          >
            <Tooltip
              {...tipStyle}
              formatter={(v: any) => [
                `${formatValue(Number(v), m.format, cur)} (${Math.round((Number(v) / total) * 100)}%)`,
                m.label,
              ]}
            />
          </Treemap>
        </Fit>
        {parentKey && (
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {parents.slice(0, 10).map((p, i) => (
              <span key={p} className="inline-flex items-center gap-1">
                <span
                  className="h-2 w-2 rounded-sm"
                  style={{ background: C[i % C.length] }}
                />
                {p}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (w.type === "gauge") {
    const m = mcols[0];
    const metric = metrics[w.metrics[0]];
    const value = Number(r.rows[0]?.[m.name]);
    const target = w.targetMetric
      ? Number(r.rows[0]?.[w.targetMetric])
      : w.target;
    const pct = m.format === "percent";
    const max =
      w.max ||
      (pct && value <= 1 && (target ?? 0) <= 1
        ? 1
        : target
          ? Math.max(target * 1.25, value * 1.05)
          : Math.max(value, 1));
    const t = Math.max(0, Math.min(1, value / max));
    const ratio = target ? value / target : null;
    const down =
      (metric as any)?.goodDirection === "down" ||
      (ratio != null &&
        COSTISH.test(`${m.label} ${w.title} ${model?.label || ""}`));
    const health =
      ratio == null
        ? pct || w.max
          ? t
          : null
        : down
          ? ratio <= 1
            ? 1
            : ratio <= 1.1
              ? 0.6
              : 0
          : ratio >= 1
            ? 1
            : ratio >= 0.8
              ? 0.6
              : 0;
    const color =
      health == null
        ? A
        : health >= 0.75
          ? POS
          : health >= 0.5
            ? "hsl(var(--chart-3))"
            : NEG;
    const R = 80;
    const arc = (a0: number, a1: number) => {
      const p = (a: number) => [
        100 + R * Math.cos(Math.PI * (1 - a)),
        100 - R * Math.sin(Math.PI * (1 - a)),
      ];
      const [x0, y0] = p(a0);
      const [x1, y1] = p(a1);
      // The dial is a half circle, so no segment ever needs the large-arc flag.
      return `M ${x0} ${y0} A ${R} ${R} 0 0 1 ${x1} ${y1}`;
    };
    const tt = target ? Math.max(0, Math.min(1, target / max)) : null;
    const mark =
      tt == null
        ? null
        : [
            100 + (R - 14) * Math.cos(Math.PI * (1 - tt)),
            100 - (R - 14) * Math.sin(Math.PI * (1 - tt)),
            100 + (R + 10) * Math.cos(Math.PI * (1 - tt)),
            100 - (R + 10) * Math.sin(Math.PI * (1 - tt)),
          ];
    return (
      <div
        className={cn(
          "flex flex-col items-center justify-center",
          printW == null && "h-full",
        )}
        data-testid="gauge"
      >
        <svg viewBox="0 0 200 116" className="w-full max-w-[240px]">
          <path
            d={arc(0, 1)}
            stroke="hsl(var(--muted))"
            strokeWidth={16}
            fill="none"
            strokeLinecap="round"
          />
          {t > 0 && (
            <path
              d={arc(0, Math.max(0.005, t))}
              stroke={color}
              strokeWidth={16}
              fill="none"
              strokeLinecap="round"
            />
          )}
          {mark && (
            <line
              x1={mark[0]}
              y1={mark[1]}
              x2={mark[2]}
              y2={mark[3]}
              stroke="hsl(var(--foreground))"
              strokeWidth={2.5}
              strokeLinecap="round"
            />
          )}
          <text
            x={100}
            y={92}
            textAnchor="middle"
            fontSize={22}
            fontWeight={650}
            fill="hsl(var(--foreground))"
            className="tabular"
          >
            {w.max && !pct
              ? `${formatValue(value, m.format, cur, true)}`
              : formatValue(value, m.format, cur, true)}
          </text>
          <text
            x={20}
            y={114}
            textAnchor="middle"
            fontSize={9}
            fill="hsl(var(--muted-foreground))"
          >
            0
          </text>
          <text
            x={180}
            y={114}
            textAnchor="middle"
            fontSize={9}
            fill="hsl(var(--muted-foreground))"
          >
            {formatValue(max, m.format, cur, true)}
          </text>
        </svg>
        <div className="mt-0.5 text-center text-xs text-muted-foreground tabular">
          {ratio != null ? (
            <>
              {Math.round(ratio * 100)}% of{" "}
              {w.targetMetric
                ? metrics[w.targetMetric]?.label || "target"
                : "target"}{" "}
              ({formatValue(target!, m.format, cur, true)})
            </>
          ) : w.max ? (
            <>out of {w.max}</>
          ) : (
            <>{m.label}</>
          )}
        </div>
      </div>
    );
  }

  if (w.type === "waterfall") {
    const m = mcols[0];
    const metric = metrics[w.metrics[0]];
    const down =
      (metric as any)?.goodDirection === "down" ||
      (w.mode === "variance" &&
        COSTISH.test(`${m.label} ${w.title} ${model?.label || ""}`));
    type Step = {
      name: string;
      range: [number, number];
      delta: number;
      kind: "total" | "up" | "down";
    };
    const steps: Step[] = [];
    const add = (
      deltas: { name: string; d: number }[],
      startName: string | null,
      start: number,
      endName: string,
    ) => {
      let run = start;
      if (startName)
        steps.push({
          name: startName,
          range: [0, start],
          delta: start,
          kind: "total",
        });
      const sorted = deltas.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
      const keep = sorted.slice(0, 10);
      const rest = sorted.slice(10).reduce((a, x) => a + x.d, 0);
      if (sorted.length > 10) keep.push({ name: "Other", d: rest });
      for (const s of keep) {
        steps.push({
          name: s.name,
          range: [run, run + s.d],
          delta: s.d,
          kind: s.d >= 0 ? "up" : "down",
        });
        run += s.d;
      }
      steps.push({ name: endName, range: [0, run], delta: run, kind: "total" });
    };
    if (w.mode === "variance" && mcols[1]) {
      const b = mcols[1];
      const sumB = r.rows.reduce((a, x) => a + (Number(x[b.name]) || 0), 0);
      add(
        r.rows.map((x) => ({
          name: label(x[dim]),
          d: (Number(x[m.name]) || 0) - (Number(x[b.name]) || 0),
        })),
        b.label,
        sumB,
        m.label,
      );
    } else if (w.mode === "change" && w.series) {
      const periods = Array.from(
        new Set(r.rows.map((x) => String(x[TIME]))),
      ).sort();
      const [p1, p2] = periods.slice(-2);
      const val = (p: string, s: string) =>
        r.rows
          .filter((x) => String(x[TIME]) === p && String(x[w.series!]) === s)
          .reduce((a, x) => a + (Number(x[m.name]) || 0), 0);
      const series = Array.from(
        new Set(r.rows.map((x) => String(x[w.series!]))),
      );
      const start = series.reduce((a, s) => a + val(p1, s), 0);
      add(
        series.map((s) => ({ name: s, d: val(p2, s) - val(p1, s) })),
        timeTick(p1),
        start,
        timeTick(p2),
      );
    } else {
      add(
        r.rows.map((x) => ({ name: label(x[dim]), d: Number(x[m.name]) || 0 })),
        null,
        0,
        "Total",
      );
    }
    const good = (s: Step) => (down ? s.delta < 0 : s.delta >= 0);
    // Budget-vs-actual and period-change bridges move a little around a big
    // total: zoom the axis on the moving part so the steps stay readable.
    let yDomain: [number, number] | undefined;
    if (w.mode === "variance" || w.mode === "change") {
      const ends = steps.flatMap((s) =>
        s.kind === "total" ? [s.range[1]] : s.range,
      );
      const lo = Math.min(...ends);
      const hi = Math.max(...ends);
      const pad = (hi - lo) * 0.25 || Math.abs(hi) * 0.05;
      if (lo > 0 && lo - pad > hi * 0.2)
        yDomain = [Math.max(0, lo - pad), hi + pad];
    }
    // Zoomed axes need more digits than the usual compact ticks (1.25M, not 1.3M).
    const zoomTick = (v: number) => {
      try {
        return new Intl.NumberFormat("en-US", {
          notation: "compact",
          maximumSignificantDigits: 4,
          ...(m.format === "currency"
            ? { style: "currency", currency: cur }
            : {}),
        }).format(v);
      } catch {
        return String(v);
      }
    };
    return (
      <Fit height={270}>
        <BarChart data={steps} margin={{ left: 4, right: 8, top: 8 }}>
          {grid}
          <XAxis
            dataKey="name"
            {...axis}
            interval={0}
            tickFormatter={(v: any) =>
              String(v).length > 12 ? String(v).slice(0, 11) + "…" : v
            }
            angle={steps.length > 7 ? -25 : 0}
            textAnchor={steps.length > 7 ? "end" : "middle"}
            height={steps.length > 7 ? 48 : 24}
          />
          <YAxis
            {...axis}
            tickFormatter={yDomain ? zoomTick : tick}
            width={56}
            {...(yDomain ? { domain: yDomain, allowDataOverflow: true } : {})}
          />
          <ReferenceLine y={0} stroke="hsl(var(--border))" />
          <Tooltip
            {...tipStyle}
            cursor={{ fill: "hsl(var(--muted))" }}
            formatter={(_v: any, _n: any, p: any) => [
              `${p.payload.kind === "total" ? "" : p.payload.delta >= 0 ? "+" : "−"}${formatValue(Math.abs(p.payload.delta), m.format, cur)}`,
              p.payload.kind === "total" ? "Total" : "Change",
            ]}
          />
          <Bar
            dataKey="range"
            radius={[3, 3, 3, 3]}
            isAnimationActive={false}
            onClick={(d: any) =>
              d?.payload?.kind !== "total" &&
              w.mode !== "change" &&
              click({ [dim]: d?.payload?.name })
            }
            className="cursor-pointer"
          >
            {steps.map((s, i) => (
              <Cell
                key={i}
                fill={s.kind === "total" ? A : good(s) ? POS : NEG}
              />
            ))}
          </Bar>
        </BarChart>
      </Fit>
    );
  }

  if (w.type === "map") {
    const m = mcols[0];
    const kind = w.geo || (/state|province/i.test(dim) ? "us" : "world");
    return (
      <Suspense
        fallback={
          <div className="h-[260px] animate-pulse rounded-md bg-muted/60" />
        }
      >
        <GeoMap
          rows={r.rows}
          dim={dim}
          metric={m.name}
          kind={kind}
          base={A}
          dark={dark}
          format={(v) => formatValue(v, m.format, cur, true)}
          onPick={(v) => click({ [dim]: v })}
          active={ctx.crossActive?.field === dim ? ctx.crossActive.value : null}
        />
      </Suspense>
    );
  }

  if (w.type === "combo") {
    const [mb, ml0] = mcols;
    // Pareto: bars ranked high to low, line = cumulative share of the whole (filtered) total.
    const ml = w.pareto ? undefined : ml0;
    const total =
      Number(r.totals?.[mb.name]) ||
      r.rows.reduce((a, x) => a + (Number(x[mb.name]) || 0), 0);
    let run = 0;
    const data = r.rows.map((x, i) => {
      const prev = i > 0 ? Number(r.rows[i - 1][mb.name]) : NaN;
      const cur_ = Number(x[mb.name]);
      run += Number.isFinite(cur_) ? cur_ : 0;
      return {
        ...x,
        __growth: w.pareto
          ? total
            ? run / total
            : null
          : Number.isFinite(prev) && prev !== 0
            ? (cur_ - prev) / Math.abs(prev)
            : null,
      };
    });
    const lineKey = ml ? ml.name : "__growth";
    const lineFmt = ml ? ml.format : "percent";
    const lineName = ml ? ml.label : w.pareto ? "Cumulative share" : "Growth vs previous";
    return (
      <Fit height={270}>
        <ComposedChart
          data={data}
          onClick={click}
          margin={{ left: 4, right: 4 }}
        >
          {grid}
          <XAxis
            dataKey={dim}
            {...axis}
            minTickGap={12}
            tickFormatter={dim === TIME ? timeTick : undefined}
          />
          <YAxis yAxisId="l" {...axis} tickFormatter={tick} width={56} />
          <YAxis
            yAxisId="r"
            orientation="right"
            {...axis}
            width={44}
            tickFormatter={(v) => formatValue(Number(v), lineFmt, cur, true)}
          />
          <Tooltip
            {...tipStyle}
            labelFormatter={dim === TIME ? timeTick : undefined}
            formatter={(v: any, n: any) => [
              v == null
                ? "—"
                : formatValue(
                    Number(v),
                    n === "__growth" ||
                      n === "Growth vs previous" ||
                      n === "Cumulative share"
                      ? "percent"
                      : fmt(String(n)) || lineFmt,
                    cur,
                  ),
              n,
            ]}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar
            yAxisId="l"
            dataKey={mb.name}
            name={mb.label}
            fill={A}
            radius={[4, 4, 0, 0]}
            maxBarSize={40}
            isAnimationActive={false}
          />
          <Line
            yAxisId="r"
            type="monotone"
            dataKey={lineKey}
            name={lineName}
            stroke={S(2)}
            strokeWidth={2.25}
            dot={{ r: 2.5, fill: S(2) }}
            connectNulls
            isAnimationActive={false}
          />
        </ComposedChart>
      </Fit>
    );
  }

  if (w.type === "radar") {
    const norm = mcols.length > 1;
    const maxes = Object.fromEntries(
      mcols.map((c) => [
        c.name,
        Math.max(...r.rows.map((x) => Math.abs(Number(x[c.name]) || 0)), 1e-9),
      ]),
    );
    const data = r.rows.map((x) => ({
      ...x,
      __label: short(x[dim], 16),
      ...Object.fromEntries(
        mcols.map((c) => [
          `n_${c.name}`,
          norm
            ? ((Number(x[c.name]) || 0) / maxes[c.name]) * 100
            : Number(x[c.name]) || 0,
        ]),
      ),
    }));
    return (
      <Fit height={280}>
        <RadarChart data={data} outerRadius="72%">
          <PolarGrid stroke="hsl(var(--border))" />
          <PolarAngleAxis
            dataKey="__label"
            tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
          />
          <PolarRadiusAxis tick={false} axisLine={false} />
          <Tooltip
            {...tipStyle}
            formatter={(_v: any, n: any, p: any) => {
              const c = mcols.find((x) => x.label === n);
              return c
                ? [formatValue(p.payload[c.name], c.format, cur), n]
                : [_v, n];
            }}
          />
          {mcols.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
          {mcols.map((c, i) => (
            <Radar
              key={c.name}
              dataKey={`n_${c.name}`}
              name={c.label}
              stroke={S(i)}
              fill={S(i)}
              fillOpacity={0.18}
              strokeWidth={2}
              isAnimationActive={false}
            />
          ))}
        </RadarChart>
      </Fit>
    );
  }

  // Line / area, optionally with a trend line and a forecast with a 95% band.
  const overlay =
    dim === TIME && (w.showTrend || w.showForecast) && mcols.length >= 1;
  if (overlay) {
    const m = mcols[0];
    const tf = trendForecast(
      r.rows.map((x) => (x[m.name] == null ? null : Number(x[m.name]))),
      3,
    );
    if (tf) {
      const data: any[] = r.rows.map((x, i) => ({
        ...x,
        __trend: w.showTrend ? tf.trend[i] : undefined,
      }));
      if (w.showForecast && data.length) {
        const last = data[data.length - 1];
        last.__fc = last[m.name];
        last.__band = [last[m.name], last[m.name]];
        const labels = nextPeriods(
          String(last[TIME]),
          w.timeGrain || "month",
          3,
        );
        tf.forecast.forEach((p, k) =>
          data.push({
            [TIME]: labels[k],
            __fc: p.value,
            __band: [p.low, p.high],
            __trend: w.showTrend ? p.value : undefined,
            __projected: true,
          }),
        );
      }
      const base = A;
      return (
        <Fit height={260}>
          <ComposedChart
            data={data}
            onClick={click}
            margin={{ left: 4, right: 14, top: 6 }}
          >
            {grid}
            <XAxis
              dataKey={TIME}
              {...axis}
              minTickGap={16}
              tickFormatter={timeTick}
            />
            <YAxis
              {...axis}
              tickFormatter={tick}
              width={56}
              {...(tf.floor != null ? { domain: [0, "auto"] as any } : {})}
            />
            <Tooltip
              {...tipStyle}
              labelFormatter={(v: any, p: any) =>
                `${timeTick(v)}${p?.[0]?.payload?.__projected ? " (projected)" : ""}`
              }
              formatter={(v: any, n: any) => [
                Array.isArray(v)
                  ? v
                      .map((x) => formatValue(Number(x), m.format, cur, true))
                      .join(" – ")
                  : formatValue(Number(v), m.format, cur),
                n,
              ]}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            {w.showForecast && (
              <Area
                dataKey="__band"
                name="95% range"
                stroke="none"
                fill={base}
                fillOpacity={0.12}
                isAnimationActive={false}
                legendType="square"
              />
            )}
            {w.type === "area" ? (
              <Area
                type="monotone"
                dataKey={m.name}
                name={m.label}
                stroke={base}
                fill={base}
                fillOpacity={0.16}
                strokeWidth={2.25}
                dot={false}
                isAnimationActive={false}
              />
            ) : (
              <Line
                type="monotone"
                dataKey={m.name}
                name={m.label}
                stroke={base}
                strokeWidth={2.25}
                dot={false}
                isAnimationActive={false}
              />
            )}
            {mcols.slice(1).map((c, i) => (
              <Line
                key={c.name}
                type="monotone"
                dataKey={c.name}
                name={c.label}
                stroke={S(i + 1)}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            ))}
            {w.showTrend && (
              <Line
                type="linear"
                dataKey="__trend"
                name="Trend"
                stroke={S(3)}
                strokeWidth={1.5}
                strokeDasharray="2 3"
                dot={false}
                isAnimationActive={false}
              />
            )}
            {w.showForecast && (
              <Line
                type="linear"
                dataKey="__fc"
                name="Forecast"
                stroke={base}
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={(d: any) =>
                  d.payload?.__projected ? (
                    <circle
                      key={d.index}
                      cx={d.cx}
                      cy={d.cy}
                      r={2.75}
                      fill={base}
                      stroke="#fff"
                      strokeWidth={1}
                    />
                  ) : (
                    <g key={d.index} />
                  )
                }
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </Fit>
      );
    }
  }

  const Chart = w.type === "area" ? AreaChart : LineChart;
  // Areas of measures that never go negative start at zero.
  const fromZero =
    w.type === "area" &&
    mcols.every((c) =>
      r.rows.every((x) => x[c.name] == null || Number(x[c.name]) >= 0),
    );
  return (
    <Fit height={260}>
      <Chart
        data={r.rows}
        onClick={click}
        margin={{ left: 4, right: 14, top: 6 }}
      >
        {grid}
        <XAxis
          dataKey={dim}
          {...axis}
          minTickGap={16}
          tickFormatter={dim === TIME ? timeTick : undefined}
        />
        <YAxis
          {...axis}
          tickFormatter={tick}
          width={56}
          {...(fromZero ? { domain: [0, "auto"] as any } : {})}
        />
        <Tooltip
          {...tipStyle}
          labelFormatter={dim === TIME ? timeTick : undefined}
          formatter={tip}
        />
        {mcols.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
        {mcols.map((c, i) =>
          w.type === "area" ? (
            <Area
              key={c.name}
              type="monotone"
              dataKey={c.name}
              name={c.label}
              stroke={S(i)}
              fill={S(i)}
              fillOpacity={0.16}
              strokeWidth={2.25}
              dot={false}
              isAnimationActive={false}
            />
          ) : (
            <Line
              key={c.name}
              type="monotone"
              dataKey={c.name}
              name={c.label}
              stroke={S(i)}
              strokeWidth={2.25}
              dot={false}
              isAnimationActive={false}
            />
          ),
        )}
      </Chart>
    </Fit>
  );
}

export { dimLabelOf };
function dimLabelOf(model: DataModel | undefined, d?: string) {
  return d === TIME
    ? "Period"
    : model?.fields.find((f) => f.name === d)?.label || d || "";
}
