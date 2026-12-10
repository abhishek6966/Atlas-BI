import { useQuery } from "@tanstack/react-query";
import { ResponsiveContainer, LineChart, Line, AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from "recharts";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { DataModel, Filter, Metric, QueryResult, Widget } from "@shared/schema";
import { api, useWs } from "@/lib/api";
import { formatValue } from "@/lib/format";
import { cn } from "@/lib/utils";

export const COLORS = [1, 2, 3, 4, 5].map((i) => `hsl(var(--chart-${i}))`).concat(["hsl(200 28% 46%)", "hsl(95 20% 46%)", "hsl(330 26% 52%)"]);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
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

type Ctx = { filters: Filter[]; dateRange?: { from?: string; to?: string }; onCross?: (field: string, value: string) => void; crossActive?: { field: string; value: string } | null };

function useWidgetData(w: Widget, ctx: Ctx, model?: DataModel) {
  const { wsId, ws } = useWs();
  // Only apply dashboard filters whose field exists on this widget's model.
  const names = new Set(model?.fields.map((f) => f.name));
  const cross = ctx.crossActive && ctx.crossActive.field !== w.dimension ? [{ field: ctx.crossActive.field, op: "eq" as const, value: ctx.crossActive.value }] : [];
  // Dashboard filters apply only when the field exists on this widget's model; the clicked chart highlights instead of filtering itself.
  const filters = [...(w.filters || []), ...[...ctx.filters, ...cross].filter((f) => names.has(f.field))];
  const body =
    w.type === "kpi"
      ? { modelId: w.modelId, metricId: w.metrics[0], filters, dateRange: ctx.dateRange }
      : {
          modelId: w.modelId, metrics: w.metrics, filters, dateRange: ctx.dateRange,
          dimensions: [w.dimension, w.series].filter(Boolean),
          timeGrain: w.timeGrain || "month",
          limit: w.dimension === TIME ? undefined : w.series ? 400 : w.limit || (w.type === "table" ? 50 : 12),
          sort: w.dimension === TIME ? { by: TIME, dir: "asc" } : { by: w.metrics[0], dir: "desc" },
        };
  return useQuery<any>({
    queryKey: ["widget", wsId, w.type === "kpi" ? "kpi" : "query", JSON.stringify(body)],
    queryFn: () => api("POST", `/api/ws/${wsId}/${w.type === "kpi" ? "kpi" : "query"}`, body),
    enabled: !!w.modelId && w.metrics.length > 0,
    staleTime: 30_000,
  });
}

export function WidgetView({ w, ctx, model, metrics }: { w: Widget; ctx: Ctx; model?: DataModel; metrics: Record<string, Metric> }) {
  const { ws } = useWs();
  const cur = ws?.baseCurrency || "USD";
  const q = useWidgetData(w, ctx, model);
  const dimLabel = (d?: string) => (d === TIME ? "Period" : model?.fields.find((f) => f.name === d)?.label || d || "");

  if (q.isLoading) return <div className="h-full min-h-[120px] animate-pulse rounded-md bg-muted/60" />;
  if (q.error) return <div className="text-sm text-destructive">{(q.error as Error).message}</div>;
  if (!q.data) return <div className="text-sm text-muted-foreground">Pick a metric to show data.</div>;

  if (w.type === "kpi") {
    const m = metrics[w.metrics[0]];
    const { value, delta, spark, previous } = q.data;
    const up = delta != null && delta >= 0;
    const dir = (m as any)?.goodDirection || "up";
    const good = delta == null || Math.abs(delta) < 0.005 ? null : dir === "neutral" ? null : dir === "down" ? delta < 0 : delta > 0;
    return (
      <div className="flex h-full flex-col justify-between gap-2">
        <div className="text-xl font-semibold tracking-tight tabular md:text-[1.6rem]" data-testid={`kpi-value-${w.id}`}>{formatValue(value, m?.format, cur)}</div>
        <div className="flex items-center gap-2 text-xs">
          {delta != null ? (
            <span className={cn("inline-flex items-center gap-0.5 font-medium tabular", good == null ? "text-muted-foreground" : good ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
              {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
              {(Math.abs(delta) * 100).toFixed(1)}%
            </span>
          ) : <span className="text-muted-foreground">{ctx.dateRange?.from ? "No earlier data to compare" : "All dates"}</span>}
          {previous != null && <span className="truncate text-muted-foreground">vs {formatValue(previous, m?.format, cur, true)} prior period</span>}
        </div>
        {spark?.length > 1 && (
          <div className="h-10">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={spark} margin={{ top: 2, bottom: 0, left: 0, right: 0 }}>
                <Area type="monotone" dataKey="value" stroke={COLORS[0]} fill={COLORS[0]} fillOpacity={0.12} strokeWidth={1.5} dot={false} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    );
  }

  const r = q.data as QueryResult;
  if (!r.rows.length) return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No data for these filters.</div>;
  const mcols = r.columns.filter((c) => c.kind === "metric");
  const fmt = (name: string) => r.columns.find((c) => c.name === name)?.format;
  const tick = (v: any) => formatValue(Number(v), fmt(mcols[0]?.name), cur, true);
  const tip = (v: any, name: any) => [formatValue(Number(v), fmt(String(name)) || fmt(mcols[0]?.name), cur), r.columns.find((c) => c.name === name)?.label || name];
  const dim = w.dimension || "";
  const click = (d: any) => {
    const v = d?.activeLabel ?? d?.payload?.[dim] ?? d?.[dim];
    if (ctx.onCross && dim && dim !== TIME && v != null) ctx.onCross(dim, String(v));
  };
  const axis = { stroke: "hsl(var(--muted-foreground))", fontSize: 11, tickLine: false, axisLine: false } as const;
  const tipStyle = { contentStyle: { background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, boxShadow: "0 8px 24px -12px rgba(0,0,0,.25)" }, labelStyle: { color: "hsl(var(--foreground))" } };
  const grid = <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" vertical={false} />;
  const isActive = (v: any) => !ctx.crossActive || ctx.crossActive.field !== dim || ctx.crossActive.value === String(v);

  if (w.type === "table") {
    return (
      <div className="max-h-[340px] overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-xs text-muted-foreground">
            {r.columns.map((c) => <th key={c.name} className={cn("px-2 py-1.5 font-medium", c.kind === "metric" && "text-right")}>{c.name === TIME ? "Period" : c.label}</th>)}
          </tr></thead>
          <tbody>
            {r.rows.map((row, i) => (
              <tr key={i} className="cursor-pointer border-b last:border-0 hover:bg-muted/50" onClick={() => click({ [dim]: row[dim] })}>
                {r.columns.map((c) => <td key={c.name} className={cn("px-2 py-1.5", c.kind === "metric" && "text-right tabular")}>{c.kind === "metric" ? formatValue(row[c.name], c.format, cur) : c.name === TIME ? timeTick(row[c.name]) : String(row[c.name] ?? "—")}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (w.type === "pie") {
    const m = mcols[0].name;
    return (
      <ResponsiveContainer width="100%" height={260}>
        <PieChart>
          <Pie data={r.rows} dataKey={m} nameKey={dim} innerRadius="55%" outerRadius="85%" paddingAngle={1} onClick={(d: any) => click({ [dim]: d?.payload?.[dim] ?? d?.[dim] })} isAnimationActive={false}>
            {r.rows.map((row, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} opacity={isActive(row[dim]) ? 1 : 0.3} className="cursor-pointer" />)}
          </Pie>
          <Tooltip {...tipStyle} formatter={tip} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  if (w.type === "stacked" && w.series) {
    const keys = Array.from(new Set(r.rows.map((x) => String(x[w.series!] ?? "—")))).slice(0, 8);
    const m = mcols[0].name;
    const by = new Map<string, any>();
    for (const row of r.rows) {
      const k = String(row[dim]);
      const o = by.get(k) || { [dim]: row[dim] };
      o[String(row[w.series!] ?? "—")] = (o[String(row[w.series!] ?? "—")] || 0) + (row[m] || 0);
      by.set(k, o);
    }
    const data = Array.from(by.values()).sort((a, b) => (dim === TIME ? String(a[dim]).localeCompare(String(b[dim])) : 0));
    return (
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={data} onClick={click} margin={{ left: 4, right: 8 }}>
          {grid}<XAxis dataKey={dim} {...axis} tickFormatter={dim === TIME ? timeTick : undefined} /><YAxis {...axis} tickFormatter={tick} width={56} />
          <Tooltip {...tipStyle} labelFormatter={dim === TIME ? timeTick : undefined} formatter={(v: any, n: any) => [formatValue(Number(v), fmt(m), cur), n]} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {keys.map((k, i) => <Bar key={k} dataKey={k} stackId="a" fill={COLORS[i % COLORS.length]} isAnimationActive={false} />)}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  if (w.type === "bar" || w.type === "hbar" || w.type === "stacked") {
    const horiz = w.type === "hbar";
    return (
      <ResponsiveContainer width="100%" height={horiz ? Math.max(200, r.rows.length * 26 + 30) : 260}>
        <BarChart data={r.rows} layout={horiz ? "vertical" : "horizontal"} onClick={click} margin={{ left: 4, right: 24 }}>
          {grid}
          {horiz ? (<><XAxis type="number" {...axis} tickFormatter={tick} /><YAxis type="category" dataKey={dim} {...axis} width={132} tickFormatter={(v: any) => { const t = String(v ?? "—"); return t.length > 20 ? t.slice(0, 19) + "…" : t; }} /></>) : (<><XAxis dataKey={dim} {...axis} tickFormatter={dim === TIME ? timeTick : undefined} /><YAxis {...axis} tickFormatter={tick} width={56} /></>)}
          <Tooltip {...tipStyle} labelFormatter={dim === TIME ? timeTick : undefined} formatter={tip} cursor={{ fill: "hsl(var(--muted))" }} />
          {mcols.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
          {mcols.map((c, i) => (
            <Bar key={c.name} dataKey={c.name} name={c.label} fill={COLORS[i]} radius={horiz ? [0, 3, 3, 0] : [3, 3, 0, 0]} maxBarSize={horiz ? 26 : 48} className="cursor-pointer" isAnimationActive={false}>
              {mcols.length === 1 && r.rows.map((row, j) => <Cell key={j} opacity={isActive(row[dim]) ? 1 : 0.3} />)}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  const Chart = w.type === "area" ? AreaChart : LineChart;
  return (
    <ResponsiveContainer width="100%" height={260}>
      <Chart data={r.rows} onClick={click} margin={{ left: 4, right: 12 }}>
        {grid}<XAxis dataKey={dim} {...axis} minTickGap={16} tickFormatter={dim === TIME ? timeTick : undefined} /><YAxis {...axis} tickFormatter={tick} width={56} />
        <Tooltip {...tipStyle} labelFormatter={dim === TIME ? timeTick : undefined} formatter={tip} />
        {mcols.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
        {mcols.map((c, i) =>
          w.type === "area"
            ? <Area key={c.name} type="monotone" dataKey={c.name} name={c.label} stroke={COLORS[i]} fill={COLORS[i]} fillOpacity={0.12} strokeWidth={2} dot={false} isAnimationActive={false} />
            : <Line key={c.name} type="monotone" dataKey={c.name} name={c.label} stroke={COLORS[i]} strokeWidth={2} dot={false} isAnimationActive={false} />,
        )}
      </Chart>
    </ResponsiveContainer>
  );
}

export { dimLabelOf };
function dimLabelOf(model: DataModel | undefined, d?: string) {
  return d === TIME ? "Period" : model?.fields.find((f) => f.name === d)?.label || d || "";
}
