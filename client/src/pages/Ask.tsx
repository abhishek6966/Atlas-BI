import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Send, Plus, History, Search, Trash2, RefreshCw, FileDown, FileCode, Sparkles, Play, X, Wand2 } from "lucide-react";
import type { Dashboard, DataModel, Metric, Widget } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { WidgetView } from "@/components/WidgetView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { formatValue } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { ghostCompletion, rankSuggestions } from "@shared/askSuggest";
import { answerFileName, buildAnswerHtml, downloadText, saveHtmlAsPdf } from "@/lib/askExport";
import { EXPORT_EVENT } from "@/components/MenuBridge";

const EXAMPLES = ["Top 10 customers by revenue", "Net revenue per month", "Spend by vendor"];
let pending = "";
/** Lets other pages open Ask with a question already running (no storage APIs). */
export const setPendingQuestion = (q: string) => { pending = q; };

export default function Ask() {
  const { wsId, ws } = useWs();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [answers, setAnswers] = useState<any[]>([]);
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const { data: metricList = [] } = useQuery<Metric[]>({ queryKey: wk(wsId, "metrics") });
  const { data: dashes = [] } = useQuery<Dashboard[]>({ queryKey: wk(wsId, "dashboards") });
  const metrics = useMemo(() => Object.fromEntries(metricList.map((m) => [m.id, m])), [metricList]);
  const ask = useMutation({
    mutationFn: (question: string) => api("POST", `/api/ws/${wsId}/ask`, { question }),
    onSuccess: (r, question) => { show({ ...r, question }); refreshHistory(); },
    onError: (e: Error) => toast({ title: "Could not answer", description: e.message, variant: "destructive" }),
  });
  const pin = useMutation({
    mutationFn: async ({ dashId, w }: { dashId: string; w: Widget }) => {
      const d = dashes.find((x) => x.id === dashId)!;
      return api("PUT", `/api/ws/${wsId}/dashboards/${dashId}`, { ...d, widgets: [...d.widgets, w] });
    },
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Added to dashboard" }); },
  });
  const submit = (text: string) => { if (text.trim().length >= 3) { ask.mutate(text.trim()); setQ(""); setAssist(null); setOpenSug(false); } };
  /** Put an answer at the top (replacing the same saved question if it is already on screen). */
  const show = (r: any) => setAnswers((a) => [{ ...r, key: Date.now() + Math.random() }, ...a.filter((x) => !r.historyId || x.historyId !== r.historyId)]);
  const histKey = wk(wsId, "ask", "history");
  const refreshHistory = () => queryClient.invalidateQueries({ queryKey: histKey });
  const { data: history = [] } = useQuery<any[]>({ queryKey: histKey, enabled: !!wsId });
  const { data: meta } = useQuery<{ suggestions: string[]; models: any[] }>({ queryKey: wk(wsId, "ask", "meta"), enabled: !!wsId, staleTime: 60000 });
  const [hq, setHq] = useState("");
  const [openSug, setOpenSug] = useState(false);
  const [hi, setHi] = useState(-1);
  const [assist, setAssist] = useState<any>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const live = useMemo(() => (q.trim() ? rankSuggestions(meta?.suggestions || [], q, 8) : []), [meta, q]);
  const ghost = ghostCompletion(live, q);
  const openSaved = useMutation({
    mutationFn: (id: string) => api("GET", `/api/ws/${wsId}/ask/history/${id}`),
    onSuccess: (r) => show(r),
    onError: (e: Error) => toast({ title: "Could not open it", description: e.message, variant: "destructive" }),
  });
  const rerun = useMutation({
    mutationFn: (id: string) => api("POST", `/api/ws/${wsId}/ask/history/${id}/rerun`),
    onSuccess: (r) => { show(r); refreshHistory(); toast({ title: "Re-run on the current data" }); },
    onError: (e: Error) => toast({ title: "Could not re-run", description: e.message, variant: "destructive" }),
  });
  const forget = useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/ws/${wsId}/ask/history/${id}`),
    onSuccess: (_r, id) => { refreshHistory(); setAnswers((a) => a.map((x) => (x.historyId === id ? { ...x, historyId: undefined } : x))); },
  });
  const runQ = useMutation({
    mutationFn: (b: { plan: any; historyId?: string; question?: string }) => api("POST", `/api/ws/${wsId}/ask/run`, b),
    onSuccess: (r) => { show(r); refreshHistory(); },
    onError: (e: Error) => toast({ title: "Could not run the query", description: e.message, variant: "destructive" }),
  });
  const aiHelp = useMutation({
    mutationFn: (text: string) => api("POST", `/api/ws/${wsId}/ask/assist`, { text }),
    onSuccess: (r) => setAssist(r),
    onError: (e: Error) => toast({ title: "Ask AI did not answer", description: e.message, variant: "destructive" }),
  });
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab" && ghost) { e.preventDefault(); setQ(q + ghost); return; }
    if (!openSug || !live.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => (h + 1) % live.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => (h <= 0 ? live.length - 1 : h - 1)); }
    else if (e.key === "Escape") setOpenSug(false);
    else if (e.key === "Enter" && hi >= 0 && live[hi]) { e.preventDefault(); submit(live[hi]); }
  };
  // Edit → Ask a Question (Ctrl+K) focuses the box; File → Export uses the newest answer on this page.
  const answersRef = useRef<any[]>([]);
  answersRef.current = answers;
  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    const exp = (e: Event) => {
      const a = answersRef.current[0];
      if (!a) return;
      e.preventDefault();
      exportAnswer(a, (e as CustomEvent).detail?.format === "html" ? "html" : "pdf");
    };
    window.addEventListener("atlas:focus-ask", focus);
    window.addEventListener(EXPORT_EVENT, exp);
    return () => { window.removeEventListener("atlas:focus-ask", focus); window.removeEventListener(EXPORT_EVENT, exp); };
  }, []);
  const exportAnswer = async (a: any, format: "html" | "pdf") => {
    const el = document.querySelector(`[data-answer-key="${a.key}"] svg.recharts-surface`);
    const html = buildAnswerHtml(a, { svg: el ? el.outerHTML : undefined, currency: ws?.baseCurrency, project: ws?.title || ws?.name });
    try {
      if (format === "html") { downloadText(answerFileName(a, "html"), html); return; }
      const saved = await saveHtmlAsPdf(html, answerFileName(a, "pdf"));
      if (saved) toast({ title: "PDF saved", description: saved });
    } catch (err: any) {
      toast({ title: "Could not create the file", description: String(err?.message || err), variant: "destructive" });
    }
  };
  const shownHistory = history.filter((h) => !hq.trim() || `${h.question} ${h.title || ""}`.toLowerCase().includes(hq.trim().toLowerCase()));
  const suggestions: string[] = (ws as any)?.questions?.length ? (ws as any).questions.slice(0, 12) : EXAMPLES;
  useEffect(() => { if (pending) { const p = pending; pending = ""; submit(p); } }, []);

  const toWidget = (a: any): Widget => ({
    id: `w_${Math.random().toString(36).slice(2, 10)}`, type: a.chart, title: a.title, modelId: a.spec.modelId, metrics: a.spec.metrics,
    dimension: a.spec.dimensions?.[0], series: a.spec.dimensions?.[1], timeGrain: a.spec.timeGrain, limit: a.spec.limit, span: a.chart === "kpi" ? 1 : 2, filters: a.spec.filters,
    columns: a.spec.detail?.columns, sortBy: a.spec.sort && a.spec.detail ? a.spec.sort : undefined, order: a.spec.order,
  });
  /** Answers built on one-off measures (a plain count, sum, median…) can be shown but not pinned; governed ones can. */
  const pinnable = (a: any) => a.chart !== "text" && a.calc?.source !== "raw" && (a.spec?.metrics || []).every((id: string) => !!metrics[id]) && !!a.spec?.metrics?.length || (a.chart === "table" && !!a.spec?.detail);

  return (
    <div>
      <PageHeader title="Ask a question" desc="Ask anything about your data in plain language. Every answer is calculated on all rows of the cleaned data the dashboards use (with the raw table as a fallback) and shows what it was calculated on. An AI key only helps with wording and planning; the numbers always come from the calculation engine. Every question is saved in History." />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0">
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(q); }}>
        <div className="relative min-w-0 flex-1">
          {ghost && openSug && (
            <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre px-[13px] text-base md:text-sm">
              <span className="invisible">{q}</span><span className="text-muted-foreground/60">{ghost}</span>
              <span className="ml-2 rounded border px-1 text-[10px] text-muted-foreground">Tab</span>
            </div>
          )}
          <Input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setOpenSug(true); setHi(-1); }} onKeyDown={onKey}
            onFocus={() => setOpenSug(true)} onBlur={() => setTimeout(() => setOpenSug(false), 150)}
            placeholder="e.g. Net revenue by channel last 90 days" className="h-10 bg-transparent" autoComplete="off" data-testid="input-ask" />
          {openSug && live.length > 0 && (
            <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 overflow-auto rounded-md border bg-popover py-1 text-sm shadow-md" role="listbox" data-testid="ask-suggestions">
              {live.map((s, i) => (
                <li key={s} role="option" aria-selected={i === hi}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => submit(s)} onMouseEnter={() => setHi(i)}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === hi ? "bg-accent" : "hover:bg-accent/60"}`} data-testid="ask-suggestion">
                    <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{s}</span>
                  </button>
                </li>
              ))}
              <li className="border-t px-3 pt-1 text-[11px] text-muted-foreground">From your columns and values · ↑↓ to pick · Tab to complete · Enter to ask</li>
            </ul>
          )}
        </div>
        <Button type="submit" className="h-10" disabled={ask.isPending} data-testid="button-ask"><Send className="mr-1 h-4 w-4" />{ask.isPending ? "Thinking…" : "Ask"}</Button>
        <Button type="button" variant="secondary" className="h-10" disabled={aiHelp.isPending || q.trim().length < 2} onClick={() => aiHelp.mutate(q.trim())} title="Let the AI turn what you typed into precise questions about your data" data-testid="button-ask-ai">
          <Sparkles className="mr-1 h-4 w-4" />{aiHelp.isPending ? "Thinking…" : "Ask AI"}
        </Button>
      </form>
      {assist && (
        <div className="surface mb-4 p-3" data-testid="ask-assist">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><Wand2 className="h-3.5 w-3.5" />{assist.via === "local" ? "Suggestions from your data" : `Suggested by ${assist.via}`}{assist.note ? ` · ${assist.note}` : ""}</span>
            <button type="button" onClick={() => setAssist(null)} aria-label="Close"><X className="h-3.5 w-3.5" /></button>
          </div>
          {assist.understood && <div className="mb-2 text-sm">{assist.understood}</div>}
          <div className="flex flex-col gap-1">
            {(assist.suggestions || []).map((s: any) => (
              <button key={s.question} type="button" onClick={() => submit(s.question)} className="rounded-md border px-3 py-1.5 text-left text-sm hover:border-primary/50" data-testid="ask-assist-item">
                <span className="font-medium">{s.question}</span>{s.why && <span className="block text-xs text-muted-foreground">{s.why}</span>}
              </button>
            ))}
          </div>
          <div className="mt-2 text-[11px] text-muted-foreground">Click one to run it. The AI only plans the question; every number is calculated by the engine.</div>
        </div>
      )}
      <div className="mb-6 flex flex-wrap gap-1.5">
        {suggestions.map((e) => <button key={e} onClick={() => submit(e)} className="rounded-full border px-3 py-1 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground" data-testid="button-example">{e}</button>)}
      </div>
      <div className="space-y-4">
        {answers.map((a) => {
          const prose = a.chart === "text";
          const raw = a.calc?.source === "raw";
          const w = prose || raw ? null : toWidget(a);
          const model = models.find((m) => m.id === a.spec?.modelId);
          const allMetrics: Record<string, Metric> = { ...metrics, ...Object.fromEntries((a.metrics || []).map((m: Metric) => [m.id, m])) };
          const tbl = a.table || (raw || a.chart === "kpi" ? a.result : null);
          const fmt = (c: any, v: any) => (v == null ? "—" : c.kind === "metric" ? formatValue(v, c.format, ws?.baseCurrency) : String(v));
          return (
            <section key={a.key} className="surface p-4" data-testid="answer" data-answer-key={a.key}>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>“{a.question}”{a.savedAt ? ` · saved ${new Date(a.updatedAt || a.savedAt).toLocaleString()}` : ""}{a.manual ? " · custom query" : ""}</span>
                <span className="flex flex-wrap gap-1 print:hidden">
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => exportAnswer(a, "html")} data-testid="button-answer-html"><FileCode className="mr-1 h-3.5 w-3.5" />HTML</Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => exportAnswer(a, "pdf")} data-testid="button-answer-pdf"><FileDown className="mr-1 h-3.5 w-3.5" />PDF</Button>
                  {a.historyId && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={rerun.isPending} onClick={() => rerun.mutate(a.historyId)} data-testid="button-answer-rerun"><RefreshCw className="mr-1 h-3.5 w-3.5" />Re-run</Button>}
                  <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Close answer" onClick={() => setAnswers((x) => x.filter((y) => y.key !== a.key))}><X className="h-3.5 w-3.5" /></Button>
                </span>
              </div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><div className="text-sm font-semibold" data-testid="answer-title">{a.title}</div><div className="text-xs text-muted-foreground whitespace-pre-wrap">{a.explanation} {a.note ? `(${a.note})` : ""}</div></div>
                {w && pinnable(a) && dashes.length > 0 && (
                  <Select value="" onValueChange={(dashId) => pin.mutate({ dashId, w })}>
                    <SelectTrigger className="h-8 w-[190px] text-xs" data-testid="select-pin"><Plus className="mr-1 h-3.5 w-3.5" /><SelectValue placeholder="Add to dashboard" /></SelectTrigger>
                    <SelectContent>{dashes.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
                  </Select>
                )}
              </div>
              {a.notice && <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs" data-testid="answer-notice">{a.notice}</div>}
              {a.calc?.label && <div className="mt-2 text-xs text-muted-foreground" data-testid="answer-calc">Calculated on: <span className="font-medium text-foreground">{a.calc.label}</span>{a.via ? ` · planned by ${a.via}` : ""}</div>}
              <div className="mt-3">
                {prose ? null : a.chart === "kpi" && a.kpi ? (
                  <div className="text-3xl font-semibold tabular" data-testid="answer-kpi">{formatValue(a.kpi.value, a.kpi.format, ws?.baseCurrency)}</div>
                ) : w ? <WidgetView w={w} ctx={{ filters: [], dateRange: a.spec.dateRange }} model={model} metrics={allMetrics} data={a.result} /> : null}
              </div>
              {tbl && tbl.rows?.length > 0 && !(a.chart === "kpi" && tbl.rows.length < 2) && a.chart !== "table" && (
                <div className="mt-3 max-h-80 overflow-auto rounded-md border" data-testid="answer-table">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted text-left"><tr>{tbl.columns.map((c: any) => <th key={c.name} className={`px-2 py-1.5 font-medium ${c.kind === "metric" ? "text-right" : ""}`}>{c.label}</th>)}</tr></thead>
                    <tbody>{tbl.rows.map((r: any, i: number) => <tr key={i} className="border-t">{tbl.columns.map((c: any) => <td key={c.name} className={`px-2 py-1 ${c.kind === "metric" ? "text-right tabular" : ""}`}>{fmt(c, r[c.name])}</td>)}</tr>)}</tbody>
                  </table>
                  <div className="border-t px-2 py-1 text-[11px] text-muted-foreground">{tbl.rows.length.toLocaleString("en-US")} value{tbl.rows.length === 1 ? "" : "s"}, every one listed.</div>
                </div>
              )}
              <details className="mt-3 text-xs text-muted-foreground"><summary className="cursor-pointer">How this was calculated</summary>
                {a.plan && !prose && <QueryEditor plan={a.plan} models={meta?.models || []} busy={runQ.isPending} onRun={(plan) => runQ.mutate({ plan, historyId: a.manual ? a.historyId : undefined, question: a.manual ? a.question : `${a.question} (edited)` })} />}
                <pre className="mt-1 overflow-auto rounded bg-muted p-2 font-mono">{JSON.stringify({ plan: a.plan, query: a.spec }, null, 2)}</pre>
              </details>
            </section>
          );
        })}
      </div>
      </div>
      <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start" data-testid="ask-history">
        <div className="surface p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-sm font-semibold"><History className="h-4 w-4" />Saved questions</div>
            <span className="text-xs text-muted-foreground">{history.length}</span>
          </div>
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input value={hq} onChange={(e) => setHq(e.target.value)} placeholder="Search saved questions" className="h-8 pl-7 text-xs" data-testid="input-history-search" />
          </div>
          {shownHistory.length === 0 ? (
            <div className="px-1 py-4 text-center text-xs text-muted-foreground">{history.length ? "No saved question matches." : "Questions you ask are saved here. Click one to see its answer again without re-asking."}</div>
          ) : (
            <ul className="max-h-[70vh] space-y-1 overflow-auto">
              {shownHistory.map((h) => (
                <li key={h.id} className="group rounded-md border px-2 py-1.5 hover:border-primary/50" data-testid="history-item">
                  <button type="button" className="block w-full min-w-0 text-left" onClick={() => openSaved.mutate(h.id)} title={h.question}>
                    <div className="truncate text-xs font-medium">{h.question}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{h.kpi ? `${formatValue(h.kpi.value, h.kpi.format, ws?.baseCurrency, true)} · ` : ""}{h.title || ""}</div>
                    <div className="text-[10px] text-muted-foreground">{new Date(h.updatedAt || h.at).toLocaleString()}{h.manual ? " · custom query" : ""}</div>
                  </button>
                  <div className="mt-1 flex gap-1">
                    <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => rerun.mutate(h.id)} disabled={rerun.isPending} data-testid="button-history-rerun"><RefreshCw className="mr-1 h-3 w-3" />Re-run</Button>
                    <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-destructive" onClick={() => forget.mutate(h.id)} data-testid="button-history-delete"><Trash2 className="mr-1 h-3 w-3" />Delete</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
      </div>
    </div>
  );
}

const OPS: { v: string; label: string }[] = [
  { v: "sum", label: "Sum" }, { v: "avg", label: "Average" }, { v: "count", label: "Count rows" }, { v: "min", label: "Minimum" }, { v: "max", label: "Maximum" },
  { v: "median", label: "Median" }, { v: "distinct", label: "Count distinct" }, { v: "share_of", label: "Share (%)" }, { v: "metric", label: "Governed metric" },
  { v: "concentration", label: "Top-N concentration" }, { v: "change", label: "Change over time" }, { v: "list", label: "List rows" },
];
const NONE = "__none";

/** "Edit & run query": quick controls synced with the raw JSON plan; Run executes it on the engine. */
function QueryEditor({ plan, models, busy, onRun }: { plan: any; models: any[]; busy: boolean; onRun: (plan: any) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => JSON.stringify(plan, null, 2));
  const [err, setErr] = useState("");
  const [fField, setFField] = useState("");
  useEffect(() => { setText(JSON.stringify(plan, null, 2)); }, [plan]);
  let cur: any = null;
  try { cur = JSON.parse(text); } catch { cur = null; }
  const model = models.find((m) => m.id === cur?.modelId) || models[0];
  const set = (patch: Record<string, any>) => {
    if (!cur) return;
    const next = { ...cur, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete next[k];
    setText(JSON.stringify(next, null, 2));
    setErr("");
  };
  if (!open)
    return <Button size="sm" variant="secondary" className="mt-2 h-7 text-xs" onClick={() => setOpen(true)} data-testid="button-edit-query"><Wand2 className="mr-1 h-3.5 w-3.5" />Edit & run query</Button>;
  const by = cur?.by?.[0] || NONE;
  const filters: any[] = Array.isArray(cur?.filters) ? cur.filters : [];
  const fDim = model?.dims?.find((d: any) => d.field === fField);
  const sel = (value: string, onChange: (v: string) => void, items: { v: string; label: string }[], placeholder: string, testId: string) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 text-xs" data-testid={testId}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{items.map((i) => <SelectItem key={i.v} value={i.v}>{i.label}</SelectItem>)}</SelectContent>
    </Select>
  );
  return (
    <div className="mt-2 space-y-2 rounded-md border p-2 text-foreground" data-testid="query-editor">
      {cur && model && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Operation</span>{sel(cur.op || "sum", (v) => set({ op: v }), OPS, "Operation", "qe-op")}</label>
          {cur.op === "metric" || cur.op === "change" ? (
            <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Metric</span>{sel(cur.metricId || NONE, (v) => set({ metricId: v === NONE ? undefined : v }), [{ v: NONE, label: "—" }, ...model.metrics.map((m: any) => ({ v: m.id, label: m.label }))], "Metric", "qe-metric")}</label>
          ) : (
            <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Measure</span>{sel(cur.measure || NONE, (v) => set({ measure: v === NONE ? undefined : v }), [{ v: NONE, label: "— (rows)" }, ...(cur.op === "distinct" ? model.dims : model.measures).map((m: any) => ({ v: m.field, label: m.label }))], "Measure", "qe-measure")}</label>
          )}
          <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Group by</span>{sel(by, (v) => set({ by: v === NONE ? undefined : [v] }), [{ v: NONE, label: "— (no grouping)" }, ...(model.hasTime ? [{ v: "__time", label: "Period (time)" }] : []), ...model.dims.map((d: any) => ({ v: d.field, label: d.label }))], "Group by", "qe-by")}</label>
          {by === "__time" && <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Time grain</span>{sel(cur.timeGrain || "month", (v) => set({ timeGrain: v }), ["day", "week", "month", "quarter", "year"].map((g) => ({ v: g, label: g })), "Grain", "qe-grain")}</label>}
          <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Sort</span>{sel(cur.rank?.dir || NONE, (v) => set({ rank: v === NONE ? undefined : { n: cur.rank?.n || 10, dir: v } }), [{ v: NONE, label: "Default" }, { v: "desc", label: "Largest first" }, { v: "asc", label: "Smallest first" }], "Sort", "qe-sort")}</label>
          <label className="space-y-0.5"><span className="text-[11px] text-muted-foreground">Limit</span>
            <Input type="number" min={1} max={5000} className="h-8 text-xs" value={cur.rank?.n ?? ""} placeholder="All" data-testid="qe-limit"
              onChange={(e) => { const n = Math.floor(Number(e.target.value)); set({ rank: n > 0 ? { n, dir: cur.rank?.dir || "desc" } : undefined }); }} />
          </label>
        </div>
      )}
      {cur && model && (
        <div className="space-y-1">
          <div className="text-[11px] text-muted-foreground">Filters</div>
          <div className="flex flex-wrap gap-1">
            {filters.map((f, i) => (
              <span key={i} className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-[11px]" data-testid="qe-filter">
                {model.dims.find((d: any) => d.field === f.field)?.label || f.field} {f.op === "eq" ? "=" : f.op} {Array.isArray(f.value) ? f.value.join(", ") : String(f.value)}
                <button type="button" aria-label="Remove filter" onClick={() => set({ filters: filters.filter((_, j) => j !== i) })}><X className="h-3 w-3" /></button>
              </span>
            ))}
            {!filters.length && <span className="text-[11px] text-muted-foreground">None</span>}
          </div>
          <div className="flex flex-wrap gap-1">
            <div className="w-40">{sel(fField || NONE, (v) => setFField(v === NONE ? "" : v), [{ v: NONE, label: "Add filter on…" }, ...model.dims.map((d: any) => ({ v: d.field, label: d.label }))], "Field", "qe-filter-field")}</div>
            {fDim && <div className="w-48">{sel(NONE, (v) => { if (v !== NONE) { set({ filters: [...filters, { field: fDim.field, op: "eq", value: v }] }); setFField(""); } }, [{ v: NONE, label: "Pick a value" }, ...fDim.values.map((x: string) => ({ v: x, label: x }))], "Value", "qe-filter-value")}</div>}
          </div>
        </div>
      )}
      <textarea value={text} onChange={(e) => { setText(e.target.value); try { JSON.parse(e.target.value); setErr(""); } catch (x: any) { setErr(x.message); } }}
        spellCheck={false} rows={8} className="w-full rounded border bg-muted p-2 font-mono text-[11px]" data-testid="qe-json" />
      {err && <div className="text-[11px] text-destructive">JSON: {err}</div>}
      <div className="flex gap-2">
        <Button size="sm" className="h-7 text-xs" disabled={!cur || busy} onClick={() => onRun(cur)} data-testid="button-run-query"><Play className="mr-1 h-3.5 w-3.5" />{busy ? "Running…" : "Run query"}</Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setText(JSON.stringify(plan, null, 2)); setErr(""); }}>Reset</Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </div>
  );
}
