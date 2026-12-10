import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { ArrowLeft, Download, Share2, Pencil, Check, Plus, Trash2, ChevronUp, ChevronDown, Sparkles, X, Copy, Filter as FilterIcon, Info } from "lucide-react";
import { WIDGET_TYPES, type Dashboard, type DataModel, type Filter, type Finding, type Metric, type PaletteName, type Widget, type WidgetType } from "@shared/schema";
import { TYPE_LABEL, switchType } from "@shared/chartSelect";
import { PALETTE_LABEL } from "@/lib/palette";
import { FindingsTable, Sources, SEV_ORDER } from "@/components/Evidence";
import { PageHeader } from "@/components/Shell";
import { WidgetView } from "@/components/WidgetView";
import { PdfButton } from "@/components/PdfButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, apiUrl, invalidateWs, useWs, wk } from "@/lib/api";
import { formatValue } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const TYPES: [WidgetType, string][] = WIDGET_TYPES.map((t) => [t, TYPE_LABEL[t]]);
const NONE = "__none";
const SPAN: Record<number, string> = { 1: "md:col-span-1", 2: "md:col-span-2", 3: "md:col-span-2 xl:col-span-3", 4: "md:col-span-2 xl:col-span-4" };

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Presets count back from the latest date in the data, not from today (documents are often months old). */
function presetRange(p: string, anchor?: string): { from?: string; to?: string } | undefined {
  const today = new Date();
  const a = anchor ? new Date(anchor + "T00:00:00Z") : today;
  const now = a < today ? a : today;
  const to = iso(now);
  const back = (days: number) => iso(new Date(now.getTime() - days * 86400000));
  if (p === "30d") return { from: back(29), to };
  if (p === "90d") return { from: back(89), to };
  if (p === "12m") return { from: iso(new Date(now.getFullYear(), now.getMonth() - 11, 1)), to };
  if (p === "ytd") return { from: `${now.getFullYear()}-01-01`, to };
  if (p === "prevyear") return { from: `${now.getFullYear() - 1}-01-01`, to: `${now.getFullYear() - 1}-12-31` };
  if (p === "q") { const q = Math.floor(now.getMonth() / 3) * 3; return { from: iso(new Date(Date.UTC(now.getFullYear(), q, 1))), to }; }
  return undefined;
}

/** Searchable multi-select over every value of a field (all values, not a top-N). */
function FilterSelect({ wsId, field, label, modelIds, value, onChange }: { wsId: string; field: string; label: string; modelIds: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const { data: vals = [] } = useQuery<string[]>({ queryKey: ["/api/ws", wsId, `values?models=${modelIds.join(",")}&field=${encodeURIComponent(field)}`] });
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const shown = q ? vals.filter((v) => v.toLowerCase().includes(q.toLowerCase())) : vals;
  const picked = new Set(value);
  const toggle = (v: string) => onChange(picked.has(v) ? value.filter((x) => x !== v) : [...value, v]);
  const summary = !value.length ? "All" : value.length === 1 ? value[0] : `${value.length} selected`;
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button type="button" className={cn("inline-flex h-9 min-w-[150px] max-w-[260px] items-center gap-1 rounded-md border bg-background px-3 text-sm", value.length && "border-primary/60 bg-primary/5")} data-testid={`filter-${field}`} aria-label={`${label} filter`}>
          <span className="shrink-0 whitespace-nowrap text-muted-foreground">{label}:</span>
          <span className="min-w-0 truncate">{summary}</span>
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[280px] p-0" data-testid={`filter-menu-${field}`}>
        <div className="border-b p-2">
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${vals.length} values…`} className="h-8" data-testid={`filter-search-${field}`} />
        </div>
        <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs text-muted-foreground">
          <span>{value.length ? `${value.length} of ${vals.length} selected` : `${vals.length} values`}</span>
          <span className="flex gap-2">
            {q && shown.length > 0 && <button type="button" className="hover:text-foreground" onClick={() => onChange(Array.from(new Set([...value, ...shown])))}>Select shown</button>}
            {value.length > 0 && <button type="button" className="hover:text-foreground" onClick={() => onChange([])} data-testid={`filter-clear-${field}`}>Clear</button>}
          </span>
        </div>
        <div className="max-h-[300px] overflow-auto py-1" role="listbox" aria-multiselectable="true">
          {shown.map((v) => (
            <label key={v} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/60" data-testid={`filter-option-${field}`}>
              <Checkbox checked={picked.has(v)} onCheckedChange={() => toggle(v)} />
              <span className="min-w-0 truncate" title={v}>{v}</span>
            </label>
          ))}
          {!shown.length && <div className="px-3 py-2 text-sm text-muted-foreground">No matching values.</div>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function DashboardView() {
  const { id } = useParams<{ id: string }>();
  const { wsId, ws } = useWs();
  const { toast } = useToast();
  const { data: dash } = useQuery<Dashboard>({ queryKey: wk(wsId, "dashboards", id) });
  const { data: findings = [] } = useQuery<Finding[]>({ queryKey: wk(wsId, `findings?dashboard=${id}`) });
  const { data: evidence = [] } = useQuery<any[]>({ queryKey: wk(wsId, "dashboards", id, "evidence") });
  const [extra, setExtra] = useState<{ field: string; label: string }[]>([]);
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const { data: metricList = [] } = useQuery<Metric[]>({ queryKey: wk(wsId, "metrics") });
  const metrics = useMemo(() => Object.fromEntries(metricList.map((m) => [m.id, m])), [metricList]);
  const [draft, setDraft] = useState<Dashboard | null>(null);
  const [editing, setEditing] = useState(false);
  const [preset, setPreset] = useState("all");
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({});
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const [cross, setCross] = useState<{ field: string; value: string } | null>(null);
  const [wEdit, setWEdit] = useState<Widget | null>(null);
  const [insight, setInsight] = useState<any>(null);
  useEffect(() => { if (dash) setDraft(JSON.parse(JSON.stringify(dash))); }, [dash?.id, dash?.updatedAt]);

  const save = useMutation({
    mutationFn: (d: Dashboard) => api<Dashboard>("PUT", `/api/ws/${wsId}/dashboards/${id}`, d),
    onSuccess: () => { invalidateWs(wsId); setEditing(false); toast({ title: "Dashboard saved" }); },
  });
  const share = useMutation({
    mutationFn: (revoke: boolean) => api<Dashboard>("POST", `/api/ws/${wsId}/dashboards/${id}/share`, { revoke }),
    onSuccess: () => invalidateWs(wsId),
  });
  const ins = useMutation({
    mutationFn: () => api("POST", `/api/ws/${wsId}/dashboards/${id}/insights`),
    onSuccess: setInsight,
    onError: (e: Error) => toast({ title: "Insights failed", description: e.message, variant: "destructive" }),
  });

  if (!dash || !draft) return <div className="text-sm text-muted-foreground">Loading…</div>;
  const d = editing ? draft : dash;
  const modelIds = Array.from(new Set(d.widgets.map((w) => w.modelId)));
  const dateRange = preset === "custom" ? custom : presetRange(preset, ws?.period?.to);
  const shownFilters = [...d.filters, ...extra.filter((x) => !d.filters.some((f) => f.field === x.field))];
  const filters: Filter[] = Object.entries(sel).filter(([, v]) => v?.length).map(([field, value]) => ({ field, op: "in" as const, value }));
  const ctx = { filters, dateRange, onCross: editing ? undefined : (field: string, value: string) => setCross(cross?.field === field && cross.value === value ? null : { field, value }), crossActive: cross };
  const shareUrl = dash.shareToken ? new URL(apiUrl(`/api/share/${dash.shareToken}`), window.location.href).href : "";
  const filterable = Array.from(new Map(models.filter((m) => modelIds.includes(m.id)).flatMap((m) => m.fields.filter((f) => f.type === "string" && f.role !== "key").map((f) => [f.name, f.label] as [string, string]))).entries());

  const move = (i: number, dir: -1 | 1) => {
    const w = [...draft.widgets]; const j = i + dir; if (j < 0 || j >= w.length) return;
    [w[i], w[j]] = [w[j], w[i]]; setDraft({ ...draft, widgets: w });
  };
  const upsertWidget = (w: Widget) => {
    const exists = draft.widgets.some((x) => x.id === w.id);
    setDraft({ ...draft, widgets: exists ? draft.widgets.map((x) => (x.id === w.id ? w : x)) : [...draft.widgets, w] });
    setWEdit(null);
  };

  return (
    <div>
      {d.area && <div className="eyebrow mb-1">{d.area}</div>}
      <PageHeader title={d.name} desc={d.description}
        actions={editing ? (<>
          <Select value={draft.palette || "vibrant"} onValueChange={(v: any) => setDraft({ ...draft, palette: v })}>
            <SelectTrigger className="h-9 w-[170px]" aria-label="Chart colours" data-testid="select-dashboard-palette"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(PALETTE_LABEL) as PaletteName[]).map((p) => <SelectItem key={p} value={p}>Colours: {PALETTE_LABEL[p]}</SelectItem>)}</SelectContent>
          </Select>
          <Button variant="ghost" onClick={() => { setDraft(JSON.parse(JSON.stringify(dash))); setEditing(false); }}>Cancel</Button>
          <Button onClick={() => save.mutate(draft)} disabled={save.isPending} data-testid="button-save-dashboard"><Check className="mr-1 h-4 w-4" />Save</Button>
        </>) : (<>
          <Button variant="secondary" onClick={() => ins.mutate()} disabled={ins.isPending} data-testid="button-insights"><Sparkles className="mr-1 h-4 w-4" />{ins.isPending ? "Analyzing…" : "Insights"}</Button>
          <a href={apiUrl(`/api/ws/${wsId}/dashboards/${id}/export`)} target="_blank" rel="noopener noreferrer"><Button variant="secondary" data-testid="button-export"><Download className="mr-1 h-4 w-4" />Export HTML</Button></a>
          <PdfButton wsId={wsId} dashboardId={id} title={d.name} label="Download PDF" />
          <Button variant="secondary" onClick={() => share.mutate(!!dash.shareToken)} disabled={share.isPending} data-testid="button-share"><Share2 className="mr-1 h-4 w-4" />{dash.shareToken ? "Revoke link" : "Share link"}</Button>
          <Button onClick={() => setEditing(true)} data-testid="button-edit-dashboard"><Pencil className="mr-1 h-4 w-4" />Edit</Button>
        </>)} />

      {shareUrl && !editing && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm">
          <span className="text-muted-foreground">Read-only link:</span>
          <a href={shareUrl} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs text-primary hover:underline" data-testid="link-share">{shareUrl}</a>
          <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(shareUrl).then(() => toast({ title: "Link copied" }))}><Copy className="mr-1 h-3.5 w-3.5" />Copy</Button>
        </div>
      )}

      {insight && (
        <div className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm" data-testid="panel-insights">
          <div className="mb-1 flex items-center justify-between"><span className="font-medium">Insights <span className="font-normal text-muted-foreground">· {insight.via}</span></span><Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Close" onClick={() => setInsight(null)}><X className="h-4 w-4" /></Button></div>
          <div className="whitespace-pre-wrap leading-relaxed">{insight.text}</div>
          {insight.note && <div className="mt-2 text-xs text-muted-foreground">{insight.note}</div>}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={preset} onValueChange={setPreset}>
          <SelectTrigger className="h-9 w-[160px]" data-testid="select-date"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All dates</SelectItem><SelectItem value="30d">Last 30 days of data</SelectItem><SelectItem value="90d">Last 90 days of data</SelectItem><SelectItem value="q">Latest quarter</SelectItem><SelectItem value="12m">Last 12 months</SelectItem><SelectItem value="ytd">Year to date</SelectItem><SelectItem value="prevyear">Previous full year</SelectItem><SelectItem value="custom">Custom range</SelectItem></SelectContent>
        </Select>
        {preset === "custom" && (<>
          <Input type="date" className="h-9 w-[150px]" value={custom.from || ""} onChange={(e) => setCustom({ ...custom, from: e.target.value })} data-testid="input-from" />
          <Input type="date" className="h-9 w-[150px]" value={custom.to || ""} onChange={(e) => setCustom({ ...custom, to: e.target.value })} data-testid="input-to" />
        </>)}
        {(editing ? draft.filters : shownFilters).map((f) => (
          <div key={f.field} className="flex items-center">
            <FilterSelect wsId={wsId} field={f.field} label={f.label} modelIds={modelIds} value={sel[f.field] || []} onChange={(v) => setSel({ ...sel, [f.field]: v })} />
            {editing ? <Button size="icon" variant="ghost" aria-label="Remove filter" onClick={() => setDraft({ ...draft, filters: draft.filters.filter((x) => x.field !== f.field) })}><X className="h-4 w-4" /></Button>
              : extra.some((x) => x.field === f.field) && <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove filter" onClick={() => { setExtra(extra.filter((x) => x.field !== f.field)); setSel({ ...sel, [f.field]: [] }); }}><X className="h-3.5 w-3.5" /></Button>}
          </div>
        ))}
        {filterable.some(([n]) => !(editing ? draft.filters : shownFilters).some((f) => f.field === n)) && (
          <Select value="" onValueChange={(v) => { const f = { field: v, label: filterable.find(([n]) => n === v)?.[1] || v }; editing ? setDraft({ ...draft, filters: [...draft.filters, f] }) : setExtra([...extra, f]); }}>
            <SelectTrigger className="h-9 w-[130px] border-dashed" data-testid="select-add-filter"><FilterIcon className="mr-1 h-3.5 w-3.5" /><SelectValue placeholder="Filter" /></SelectTrigger>
            <SelectContent>{filterable.filter(([n]) => !(editing ? draft.filters : shownFilters).some((f) => f.field === n)).map(([n, l]) => <SelectItem key={n} value={n}>{l}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {(Object.values(sel).some((v) => v?.length) || preset !== "all") && !editing && <Button size="sm" variant="ghost" onClick={() => { setSel({}); setPreset("all"); setCross(null); }} data-testid="button-clear-filters">Clear all</Button>}
        {cross && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary" data-testid="chip-cross">
            {models.flatMap((m) => m.fields).find((f) => f.name === cross.field)?.label || cross.field} = {cross.value}
            <button aria-label="Clear cross-filter" onClick={() => setCross(null)}><X className="h-3 w-3" /></button>
          </span>
        )}
        {!editing && !cross && <span className="text-xs text-muted-foreground">Tip: click a bar, slice or table row to cross-filter.</span>}
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {d.widgets.map((w, i) => {
          const model = models.find((m) => m.id === w.modelId);
          return (
            <section key={w.id} className={cn("surface flex min-w-0 flex-col p-4", SPAN[w.span] || "", editing && "ring-1 ring-dashed ring-primary/30")} data-testid={`widget-${w.id}`}>
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0 text-[13px] font-medium"><span className={cn("block truncate", w.type === "kpi" ? "text-muted-foreground" : "text-foreground")} title={w.reason ? `${w.title}\nWhy this chart: ${w.reason}` : w.title}>{w.title}</span></div>
                {editing && (
                  <div className="flex shrink-0">
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move up" onClick={() => move(i, -1)}><ChevronUp className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move down" onClick={() => move(i, 1)}><ChevronDown className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Edit widget" onClick={() => setWEdit({ ...w })} data-testid={`button-edit-widget-${w.id}`}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove widget" onClick={() => setDraft({ ...draft, widgets: draft.widgets.filter((x) => x.id !== w.id) })}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                )}
              </div>
              <div className="min-h-0 flex-1"><WidgetView w={w} ctx={ctx} model={model} metrics={metrics} palette={d.palette} /></div>
            </section>
          );
        })}
        {editing && (
          <button onClick={() => setWEdit({ id: `w_${Math.random().toString(36).slice(2, 10)}`, type: "bar", title: "New chart", modelId: models[0]?.id || "", metrics: [], span: 2, timeGrain: "month" })}
            className="flex min-h-[140px] items-center justify-center rounded-lg border-2 border-dashed text-sm text-muted-foreground hover:border-primary/50 hover:text-foreground md:col-span-2" data-testid="button-add-widget">
            <Plus className="mr-1 h-4 w-4" />Add widget
          </button>
        )}
        {!d.widgets.length && !editing && <div className="col-span-full rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">This dashboard is empty. Click Edit to add KPIs and charts.</div>}
      </div>

      {!editing && <DashboardEvidence wsId={wsId} findings={findings} evidence={evidence} modelIds={modelIds} models={models} isExec={d.key === "executive"} />}

      <WidgetDialog w={wEdit} models={models} metrics={metricList} onClose={() => setWEdit(null)} onSave={upsertWidget} />
    </div>
  );
}

function MetricSelect({ label, value, options, onChange, optional, testId }: { label: string; value?: string; options: Metric[]; onChange: (v?: string) => void; optional?: string; testId?: string }) {
  return (
    <div><Label className="mb-1 block text-xs">{label}</Label>
      <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? undefined : v)}>
        <SelectTrigger data-testid={testId}><SelectValue placeholder="Pick a metric" /></SelectTrigger>
        <SelectContent>{optional && <SelectItem value={NONE}>{optional}</SelectItem>}{options.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

function WidgetDialog({ w, models, metrics, onClose, onSave }: { w: Widget | null; models: DataModel[]; metrics: Metric[]; onClose: () => void; onSave: (w: Widget) => void }) {
  const { wsId } = useWs();
  const [x, setX] = useState<Widget | null>(w);
  useEffect(() => setX(w), [w]);
  const probe = x && x.metrics.length ? { modelId: x.modelId, type: x.type, metrics: x.metrics, dimension: x.dimension, series: x.series, timeGrain: x.timeGrain, mode: x.mode, target: x.target, targetMetric: x.targetMetric, max: x.max, order: x.order } : null;
  const { data: advice } = useQuery<{ suggestions: { type: WidgetType; score: number; reason: string }[]; current: { score?: number; reason?: string; problem?: string } }>({
    queryKey: ["chart-suggest", wsId, JSON.stringify(probe)],
    queryFn: () => api("POST", `/api/ws/${wsId}/chart-suggest`, { widget: probe }),
    enabled: !!probe && !!wsId,
    staleTime: 60_000,
  });
  if (!x) return null;
  const model = models.find((m) => m.id === x.modelId);
  const ms = metrics.filter((m) => m.modelId === x.modelId);
  const dims = model?.fields.filter((f) => f.role === "dimension" || f.role === "attribute" || f.type === "string") || [];
  const t = x.type;
  const single = ["kpi", "pie", "stacked", "heatmap", "funnel", "treemap", "map", "gauge"].includes(t) || (t === "waterfall" && x.mode !== "variance");
  const custom = t === "scatter" || t === "combo" || (t === "waterfall" && x.mode === "variance");
  const change = (type: WidgetType) => setX(switchType(x, type, model, metrics));
  const dimLabel: Partial<Record<WidgetType, string>> = { heatmap: "Rows", funnel: "Stage field", map: "Country or US-state field", scatter: "One point per", waterfall: x.mode === "change" ? "Period" : "Category", treemap: "Category", pie: "Category" };
  const timeOk = !["scatter", "funnel", "map", "treemap", "radar"].includes(t) && !(t === "waterfall" && x.mode !== "change");
  const setMetricAt = (i: number, v?: string) => { const m = [...x.metrics]; if (v) m[i] = v; else m.splice(i, 1); setX({ ...x, metrics: m.filter(Boolean) }); };
  const suggestions = (advice?.suggestions || []).filter((s) => s.type !== t).slice(0, 4);
  return (
    <Dialog open={!!w} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>{w && models.length ? "Widget" : ""}</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Title</Label><Input value={x.title} onChange={(e) => setX({ ...x, title: e.target.value })} data-testid="input-widget-title" /></div>
          <div><Label className="mb-1 block text-xs">Type</Label><Select value={x.type} onValueChange={(v: any) => change(v)}><SelectTrigger data-testid="select-widget-type"><SelectValue /></SelectTrigger><SelectContent>{TYPES.map(([tt, l]) => <SelectItem key={tt} value={tt}>{l}</SelectItem>)}</SelectContent></Select></div>
          <div><Label className="mb-1 block text-xs">Width</Label><Select value={String(x.span)} onValueChange={(v) => setX({ ...x, span: Number(v) as any })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{[1, 2, 3, 4].map((n) => <SelectItem key={n} value={String(n)}>{n} of 4 columns</SelectItem>)}</SelectContent></Select></div>
          {(suggestions.length > 0 || advice?.current?.problem) && (
            <div className="sm:col-span-2 space-y-1.5 rounded-md border border-dashed bg-muted/30 p-2 text-xs" data-testid="widget-suggest">
              {advice?.current?.problem && <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>This data can't be drawn as a {TYPE_LABEL[t].toLowerCase()}: {advice.current.problem}</span></div>}
              {suggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5"><span className="text-muted-foreground">Suggested:</span>
                  {suggestions.map((s) => <button key={s.type} type="button" title={s.reason} onClick={() => change(s.type)} className="rounded-full border bg-card px-2 py-0.5 font-medium hover:border-primary/50 hover:text-primary" data-testid={`suggest-${s.type}`}>{TYPE_LABEL[s.type]}</button>)}
                </div>
              )}
            </div>
          )}
          <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Model</Label><Select value={x.modelId} onValueChange={(v) => setX({ ...x, modelId: v, metrics: [], targetMetric: undefined, dimension: x.type === "kpi" || x.type === "gauge" ? undefined : x.dimension === "__time" ? "__time" : undefined, series: undefined })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{models.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent></Select></div>
          {t === "scatter" && (<>
            <MetricSelect label="X measure" value={x.metrics[0]} options={ms} onChange={(v) => setMetricAt(0, v)} testId="select-scatter-x" />
            <MetricSelect label="Y measure" value={x.metrics[1]} options={ms.filter((m) => m.id !== x.metrics[0])} onChange={(v) => setX({ ...x, metrics: [x.metrics[0], v, x.metrics[2]].filter(Boolean) as string[] })} testId="select-scatter-y" />
            <MetricSelect label="Bubble size (optional)" value={x.metrics[2]} options={ms.filter((m) => !x.metrics.slice(0, 2).includes(m.id))} optional="Same size" onChange={(v) => setX({ ...x, metrics: [x.metrics[0], x.metrics[1], v].filter(Boolean) as string[] })} />
          </>)}
          {t === "combo" && (<>
            <MetricSelect label="Bar metric" value={x.metrics[0]} options={ms} onChange={(v) => setX({ ...x, metrics: [v, x.metrics[1]].filter(Boolean) as string[] })} testId="select-combo-bar" />
            <MetricSelect label="Line metric (right axis)" value={x.metrics[1]} options={ms.filter((m) => m.id !== x.metrics[0])} optional="Growth % vs previous" onChange={(v) => setX({ ...x, metrics: [x.metrics[0], v].filter(Boolean) as string[] })} testId="select-combo-line" />
          </>)}
          {t === "waterfall" && (
            <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Waterfall shows</Label>
              <Select value={x.mode || "contribution"} onValueChange={(v: any) => setX(v === "change" ? { ...x, mode: v, dimension: "__time", series: x.series || dims[0]?.name, metrics: x.metrics.slice(0, 1) } : v === "variance" ? { ...x, mode: v, dimension: x.dimension === "__time" ? dims[0]?.name : x.dimension, series: undefined } : { ...x, mode: v, dimension: x.dimension === "__time" ? dims[0]?.name : x.dimension, series: undefined, metrics: x.metrics.slice(0, 1) })}>
                <SelectTrigger data-testid="select-waterfall-mode"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="contribution">How each category builds the total</SelectItem><SelectItem value="variance">Actual vs budget / plan, by category</SelectItem><SelectItem value="change">What changed since the previous period</SelectItem></SelectContent>
              </Select>
            </div>
          )}
          {t === "waterfall" && x.mode === "variance" && (<>
            <MetricSelect label="Actual" value={x.metrics[0]} options={ms} onChange={(v) => setX({ ...x, metrics: [v, x.metrics[1]].filter(Boolean) as string[] })} />
            <MetricSelect label="Budget / plan" value={x.metrics[1]} options={ms.filter((m) => m.id !== x.metrics[0])} onChange={(v) => setX({ ...x, metrics: [x.metrics[0], v].filter(Boolean) as string[] })} />
          </>)}
          {!custom && (
            <div className="sm:col-span-2">
              <Label className="mb-1 block text-xs">Metric{single ? "" : "s"}</Label>
              <div className="grid gap-1.5 rounded-md border p-2 sm:grid-cols-2">
                {ms.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={x.metrics.includes(m.id)} onCheckedChange={(v) => setX({ ...x, metrics: v ? (single ? [m.id] : [...x.metrics, m.id]) : x.metrics.filter((id) => id !== m.id) })} data-testid={`check-metric-${m.name}`} />{m.label}
                  </label>
                ))}
              </div>
            </div>
          )}
          {t === "gauge" && (<>
            <div><Label className="mb-1 block text-xs">Target value</Label><Input type="number" value={x.target ?? ""} placeholder={x.targetMetric ? "Using target metric" : "e.g. 0.9 or 50000"} onChange={(e) => setX({ ...x, target: e.target.value === "" ? undefined : Number(e.target.value) })} data-testid="input-gauge-target" /></div>
            <MetricSelect label="…or target metric" value={x.targetMetric} options={ms.filter((m) => m.id !== x.metrics[0])} optional="None" onChange={(v) => setX({ ...x, targetMetric: v })} testId="select-gauge-target" />
            <div><Label className="mb-1 block text-xs">Scale maximum (optional)</Label><Input type="number" value={x.max ?? ""} placeholder="Automatic" onChange={(e) => setX({ ...x, max: e.target.value === "" ? undefined : Number(e.target.value) })} /></div>
          </>)}
          {x.type !== "kpi" && x.type !== "gauge" && (<>
            <div><Label className="mb-1 block text-xs">{dimLabel[t] || "Group by"}</Label><Select value={x.dimension || ""} onValueChange={(v) => setX({ ...x, dimension: v })}><SelectTrigger data-testid="select-widget-dim"><SelectValue placeholder="Dimension" /></SelectTrigger><SelectContent>{model?.timeField && timeOk && <SelectItem value="__time">Time ({model.fields.find((f) => f.name === model.timeField)?.label})</SelectItem>}{dims.map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent></Select></div>
            {x.dimension === "__time" || x.series === "__time" ? (
              <div><Label className="mb-1 block text-xs">Time grain</Label><Select value={x.timeGrain || "month"} onValueChange={(v: any) => setX({ ...x, timeGrain: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["day", "week", "month", "quarter", "year"].map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}</SelectContent></Select></div>
            ) : (
              <div><Label className="mb-1 block text-xs">Top N</Label><Input type="number" min={1} max={500} value={x.limit || ""} placeholder={t === "scatter" ? "300" : t === "treemap" ? "40" : "12"} onChange={(e) => setX({ ...x, limit: Number(e.target.value) || undefined })} /></div>
            )}
            {(t === "stacked" || t === "heatmap" || t === "treemap" || (t === "waterfall" && x.mode === "change")) && (
              <div className="sm:col-span-2"><Label className="mb-1 block text-xs">{t === "heatmap" ? "Columns" : t === "treemap" ? "Group into (optional parent)" : t === "waterfall" ? "Explained by" : "Stack by"}</Label>
                <Select value={x.series || NONE} onValueChange={(v) => setX({ ...x, series: v === NONE ? undefined : v })}><SelectTrigger data-testid="select-widget-series"><SelectValue placeholder="Second dimension" /></SelectTrigger>
                  <SelectContent>{t === "treemap" && <SelectItem value={NONE}>No grouping</SelectItem>}{t === "heatmap" && model?.timeField && x.dimension !== "__time" && <SelectItem value="__time">Time</SelectItem>}{dims.filter((f) => f.name !== x.dimension).map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {t === "funnel" && <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Stage order, top to bottom (optional)</Label><Input value={(x.order || []).join(", ")} placeholder="Largest first, e.g. Lead, Qualified, Proposal, Won" onChange={(e) => setX({ ...x, order: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} data-testid="input-funnel-order" /></div>}
            {(t === "line" || t === "area") && x.dimension === "__time" && (
              <div className="flex flex-wrap items-center gap-4 sm:col-span-2 text-sm">
                <label className="flex items-center gap-2"><Checkbox checked={!!x.showTrend} onCheckedChange={(v) => setX({ ...x, showTrend: !!v })} data-testid="check-trend" />Show trend line</label>
                <label className="flex items-center gap-2"><Checkbox checked={!!x.showForecast} onCheckedChange={(v) => setX({ ...x, showForecast: !!v })} data-testid="check-forecast" />Show forecast (95% range)</label>
              </div>
            )}
          </>)}
          {x.type !== "kpi" && x.type !== "table" && (
            <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Colours</Label>
              <Select value={x.palette || NONE} onValueChange={(v: any) => setX({ ...x, palette: v === NONE ? undefined : v })}><SelectTrigger data-testid="select-widget-palette"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={NONE}>Same as dashboard</SelectItem>{(Object.keys(PALETTE_LABEL) as PaletteName[]).map((p) => <SelectItem key={p} value={p}>{PALETTE_LABEL[p]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!x.metrics.length || (x.type !== "kpi" && x.type !== "gauge" && !x.dimension)} onClick={() => onSave({ ...x, reason: x.reason && w && x.type === w.type ? x.reason : undefined })} data-testid="button-save-widget">Apply</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DashboardEvidence({ wsId, findings, evidence, modelIds, models, isExec }: { wsId: string; findings: Finding[]; evidence: any[]; modelIds: string[]; models: DataModel[]; isExec: boolean }) {
  const [tab, setTab] = useState<"findings" | "evidence" | "data">("findings");
  const sorted = [...findings].sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity) || a.rank - b.rank);
  const tabs: [typeof tab, string][] = [["findings", `Findings (${findings.length})`], ["evidence", `What's on this dashboard (${evidence.length})`], ["data", "Underlying data"]];
  return (
    <section className="mt-10" data-testid="section-evidence">
      <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="text-sm font-semibold">All findings and proof, in one place</h2>
          <p className="text-xs text-muted-foreground">{isExec ? "Every finding across the project." : "The findings for the data on this dashboard."} Each row shows the value, how it was calculated and the documents it came from.</p>
        </div>
        <div className="flex gap-1 rounded-lg border bg-card p-1" role="tablist">
          {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("rounded-md px-3 py-1 text-xs transition-colors", tab === k ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")} data-testid={`tab-${k}`}>{l}</button>)}
        </div>
      </div>
      {tab === "findings" && <FindingsTable findings={sorted} testId="table-dashboard-findings" />}
      {tab === "evidence" && (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[860px] text-sm" data-testid="table-evidence">
            <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground"><th className="w-10 px-3 py-2 font-medium">#</th><th className="px-3 py-2 font-medium">Chart / KPI</th><th className="px-3 py-2 font-medium">Calculation</th><th className="px-3 py-2 font-medium">Grouped by</th><th className="px-3 py-2 text-right font-medium">Records</th><th className="px-3 py-2 font-medium">Source documents</th></tr></thead>
            <tbody>{evidence.map((e, i) => (
              <tr key={e.widgetId} className="border-b align-top last:border-0">
                <td className="px-3 py-2.5 text-xs text-muted-foreground tabular">{i + 1}</td>
                <td className="px-3 py-2.5"><div className="font-medium">{e.title}</div><div className="text-xs capitalize text-muted-foreground">{e.type === "kpi" ? "KPI" : e.type === "hbar" ? "bar" : e.type} · {e.model}</div>{e.reason && <div className="mt-0.5 max-w-[280px] text-xs text-muted-foreground">Why this chart: {e.reason}</div>}</td>
                <td className="px-3 py-2.5 text-xs">{e.metrics.map((m: any) => <div key={m.label} className="mb-1 last:mb-0"><span className="font-medium">{m.label}</span> <span className="font-mono text-[11px] text-muted-foreground">= {m.formula}</span><div className="text-muted-foreground">{m.definition}</div></div>)}</td>
                <td className="px-3 py-2.5 text-xs text-muted-foreground">{e.groupedBy}</td>
                <td className="px-3 py-2.5 text-right tabular">{e.rows.toLocaleString("en-US")}</td>
                <td className="px-3 py-2.5"><Sources list={e.sources} /></td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {tab === "data" && <DataTable wsId={wsId} models={models.filter((m) => modelIds.includes(m.id))} />}
    </section>
  );
}

function DataTable({ wsId, models }: { wsId: string; models: DataModel[] }) {
  const [mid, setMid] = useState(models[0]?.id || "");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(q), 300); return () => clearTimeout(t); }, [q]);
  const m = models.find((x) => x.id === mid) || models[0];
  const { data } = useQuery<{ total: number; rows: any[] }>({ queryKey: wk(wsId, "models", m?.id || "", `rows?limit=200&q=${encodeURIComponent(term)}`), enabled: !!m });
  const { ws } = useWs();
  if (!m) return null;
  const cols = m.fields.filter((f) => !f.name.startsWith("_")).slice(0, 12);
  const cell = (f: DataModel["fields"][number], v: any) => v == null || v === "" ? <span className="text-muted-foreground">—</span> : f.type === "money" ? formatValue(Number(v), "currency", ws?.baseCurrency) : typeof v === "number" ? v.toLocaleString("en-US") : String(v);
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        {models.length > 1 && <Select value={m.id} onValueChange={setMid}><SelectTrigger className="h-8 w-[200px]" data-testid="select-data-model"><SelectValue /></SelectTrigger><SelectContent>{models.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent></Select>}
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${m.label.toLowerCase()}`} className="h-8 w-[240px]" data-testid="input-data-search" />
        <span className="ml-auto text-xs text-muted-foreground tabular">{data ? `${Math.min(200, data.rows.length)} of ${data.total.toLocaleString("en-US")} records shown · combined and cleaned` : "Loading…"}</span>
      </div>
      <div className="max-h-[460px] overflow-auto">
        <table className="w-full text-xs" data-testid="table-data">
          <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground">{cols.map((f) => <th key={f.name} className={cn("whitespace-nowrap px-3 py-2 font-medium", ["money", "number", "integer"].includes(f.type) && "text-right")}>{f.label}</th>)}</tr></thead>
          <tbody>{data?.rows.map((r, i) => <tr key={i} className="border-b last:border-0 hover:bg-muted/40">{cols.map((f) => <td key={f.name} className={cn("max-w-[240px] truncate whitespace-nowrap px-3 py-1.5", ["money", "number", "integer"].includes(f.type) && "text-right tabular")}>{cell(f, r[f.name])}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
