import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Loader2, Plus, RefreshCw, Upload, Link2, AlertTriangle, ChevronDown, Circle, MessageSquareText, FolderTree, X } from "lucide-react";
import type { Finding, Metric } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WidgetView } from "@/components/WidgetView";
import { PdfButton } from "@/components/PdfButton";
import { FindingCard, SeverityBadge, Sources } from "@/components/Evidence";
import { api, invalidateWs, periodLabel, postFiles, queryClient, useWs, wk } from "@/lib/api";
import { setPendingQuestion } from "@/pages/Ask";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

type Bundle = {
  project: any; documents: any[]; models: any[]; dashboards: any[]; exec: { id: string; kpis: { modelId: string; metricId: string; title: string }[] } | null;
  findings: Finding[]; links: any[]; siblings: any[];
};

const CHART_GLYPH: Record<string, string> = { area: "M2 14 L6 9 L10 11 L14 5 L18 7 L18 16 L2 16Z", line: "M2 13 L6 9 L10 11 L14 5 L18 7", bar: "M3 16V9M8 16V5M13 16V11M18 16V7", hbar: "M2 4H14M2 9H18M2 14H9", stacked: "M4 16V6M10 16V9M16 16V4", pie: "M10 3a7 7 0 1 0 7 7h-7z", table: "M2 5H18M2 10H18M2 15H18", scatter: "M4 13h.01M7 8h.01M10 11h.01M13 5h.01M16 8h.01M15 13h.01", heatmap: "M2 3H8V8H2ZM12 3H18V8H12ZM2 10H8V15H2ZM12 10H18V15H12Z", funnel: "M2 3H18M5 8H15M8 13H12", treemap: "M2 3H18V15H2ZM11 3V15M11 9H18", gauge: "M3 14a7 7 0 0 1 14 0M10 14L14 8", waterfall: "M3 16V8M7 8V5M11 5V9M15 9V16", map: "M2 5L7 3L13 5L18 3V13L13 15L7 13L2 15Z", combo: "M3 16V10M8 16V7M13 16V11M18 16V6M2 9L8 5L13 8L18 3", radar: "M10 2L18 8L15 16H5L2 8Z" };
function Glyph({ t }: { t: string }) {
  const fill = t === "area" || t === "pie";
  return <svg viewBox="0 0 20 18" className="h-4 w-5" fill="none" aria-hidden="true"><path d={CHART_GLYPH[t] || CHART_GLYPH.bar} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill={fill ? "currentColor" : "none"} fillOpacity={fill ? 0.18 : 0} /></svg>;
}

function Progress({ b }: { b: Bundle }) {
  const steps: any[] = b.project.analysis?.steps || [];
  const failed = b.project.status === "failed";
  return (
    <div className="mx-auto max-w-2xl py-6">
      <div className="eyebrow">{b.project.company}</div>
      <h1 className="font-display mt-1 text-xl leading-tight md:text-[1.75rem]">{failed ? "The analysis stopped" : "Analyzing your documents"}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{failed ? b.project.analysis?.error || "Something went wrong." : "This usually takes under a minute. You can leave this page; the work continues in the background."}</p>
      <ol className="surface mt-6 divide-y" data-testid="list-steps">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-3 px-5 py-3.5" data-testid={`step-${s.key}`}>
            <div className="mt-0.5">
              {s.status === "done" ? <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="h-3 w-3" /></span>
                : s.status === "running" ? <Loader2 className="h-5 w-5 animate-spin text-primary" />
                : s.status === "failed" ? <AlertTriangle className="h-5 w-5 text-destructive" />
                : <Circle className="h-5 w-5 text-border" />}
            </div>
            <div className="min-w-0">
              <div className={cn("text-sm", s.status === "pending" ? "text-muted-foreground" : "font-medium")}>{s.label}</div>
              {s.detail && <div className="mt-0.5 text-xs text-muted-foreground">{s.detail}</div>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function AddDocs({ open, onClose, wsId }: { open: boolean; onClose: () => void; wsId: string }) {
  const { toast } = useToast();
  const [files, setFiles] = useState<{ f: File; hint: string }[]>([]);
  const ref = useRef<HTMLInputElement>(null);
  const go = useMutation({
    mutationFn: () => postFiles(`/api/ws/${wsId}/documents`, files.map((x) => x.f), { hints: Object.fromEntries(files.map((x, i) => [String(i), x.hint]).filter(([, h]) => h)) }),
    onSuccess: () => { setFiles([]); onClose(); invalidateWs(wsId); queryClient.invalidateQueries({ queryKey: ["/api/projects"] }); },
    onError: (e: Error) => toast({ title: "Upload failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Add documents to this project</DialogTitle><DialogDescription>The whole project is re-analyzed so the new documents are connected to the existing ones. Dashboards you edited are kept.</DialogDescription></DialogHeader>
        <button onClick={() => ref.current?.click()} className="flex flex-col items-center rounded-lg border-2 border-dashed p-6 text-sm text-muted-foreground hover:border-foreground/30" data-testid="button-pick-docs"><Upload className="mb-2 h-5 w-5" />Choose files</button>
        <input ref={ref} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) setFiles([...files, ...Array.from(e.target.files).map((f) => ({ f, hint: "" }))]); e.target.value = ""; }} data-testid="input-add-files" />
        {files.map((x, i) => (
          <div key={i} className="flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate text-sm">{x.f.name}</div>
            <Input className="h-8 w-[200px]" placeholder="What is it? (optional)" value={x.hint} onChange={(e) => setFiles(files.map((y, j) => (j === i ? { ...y, hint: e.target.value } : y)))} />
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
          </div>
        ))}
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!files.length || go.isPending} onClick={() => go.mutate()} data-testid="button-add-analyze">{go.isPending ? "Uploading…" : "Add and re-analyze"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocRow({ d, i }: { d: any; i: number }) {
  const [open, setOpen] = useState(false);
  const notes = [...(d.decisions || []), ...(d.warnings || []).filter((w: string) => !/No AI model/.test(w))];
  return (
    <>
      <tr className="border-b align-top last:border-0" data-testid={`row-doc-${i}`}>
        <td className="px-3 py-2.5">
          <div className="font-medium leading-snug">{d.label}</div>
          <div className="text-xs text-muted-foreground">{d.fileName} · {d.method}</div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium">{d.recognisedAs || "Not recognised"}</div>
          {d.reasons?.[0] && <div className="text-xs text-muted-foreground">{d.reasons[0]}</div>}
        </td>
        <td className="px-3 py-2.5">
          <div className="flex items-center gap-2"><div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((d.confidence || 0) * 100)}%` }} /></div><span className="text-xs tabular text-muted-foreground">{Math.round((d.confidence || 0) * 100)}%</span></div>
          {d.ocrConfidence != null && <div className="mt-0.5 text-xs text-muted-foreground tabular">Text read {Math.round(d.ocrConfidence * 100)}%</div>}
        </td>
        <td className="px-3 py-2.5 text-right tabular">{d.rows != null ? <>{(d.used ?? d.rows).toLocaleString("en-US")}<span className="text-muted-foreground"> / {d.rows.toLocaleString("en-US")}</span></> : d.extracted ? "1 document" : "—"}</td>
        <td className="px-3 py-2.5">{d.model || "—"}</td>
        <td className="px-3 py-2.5 text-right">
          {notes.length > 0 ? <button className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} data-testid={`button-doc-notes-${i}`}>{notes.length} note{notes.length > 1 ? "s" : ""}<ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} /></button> : <span className="text-xs text-muted-foreground">—</span>}
        </td>
      </tr>
      {open && <tr className="border-b bg-muted/30"><td colSpan={6} className="px-3 py-2.5"><ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{notes.map((n: string, j: number) => <li key={j}>{n}</li>)}</ul></td></tr>}
    </>
  );
}

export default function ProjectHome() {
  const { wsId, ws } = useWs();
  const [, nav] = useLocation();
  const { toast } = useToast();
  const [add, setAdd] = useState(false);
  const { data: b } = useQuery<Bundle>({
    queryKey: wk(wsId, "project"),
    refetchInterval: (q) => ((q.state.data as Bundle | undefined)?.project?.status === "analyzing" ? 1200 : false),
  });
  const { data: metricList = [] } = useQuery<Metric[]>({ queryKey: wk(wsId, "metrics"), enabled: b?.project?.status === "ready" });
  const metrics = useMemo(() => Object.fromEntries(metricList.map((m) => [m.id, m])), [metricList]);
  const wasBusy = useRef(false);
  const status = b?.project?.status;
  useEffect(() => {
    if (status === "analyzing") wasBusy.current = true;
    else if (wasBusy.current && status) {
      // Analysis just finished: refresh everything the project shell shows.
      wasBusy.current = false;
      invalidateWs(wsId);
      queryClient.invalidateQueries({ queryKey: ["/api/workspaces"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    }
  }, [status, wsId]);
  const re = useMutation({
    mutationFn: () => api("POST", `/api/ws/${wsId}/analyze`),
    onSuccess: () => invalidateWs(wsId),
    onError: (e: Error) => toast({ title: "Could not re-analyze", description: e.message, variant: "destructive" }),
  });

  if (!b) return <div className="space-y-4"><div className="h-24 animate-pulse rounded-xl bg-muted/60" /><div className="h-40 animate-pulse rounded-xl bg-muted/60" /></div>;
  const p = b.project;
  if (p.status === "analyzing" || p.status === "failed") return (
    <>
      <Progress b={b} />
      {p.status === "failed" && <div className="mx-auto max-w-2xl"><Button onClick={() => re.mutate()} data-testid="button-retry"><RefreshCw className="mr-1.5 h-4 w-4" />Try again</Button></div>}
    </>
  );

  const flags = b.findings.filter((f) => f.severity === "risk" || f.severity === "watch");
  const good = b.findings.filter((f) => f.severity === "positive" && f.category !== "goal");
  const boards = [...b.dashboards];

  return (
    <div className="flex flex-col gap-10">
      {/* Header */}
      <header>
        <div className="eyebrow">{p.company}{p.period ? ` · ${periodLabel(p.period)}` : ""}</div>
        <div className="mt-1 flex flex-col gap-4 2xl:flex-row 2xl:items-end 2xl:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-[1.75rem] leading-tight md:text-[2.25rem]" data-testid="text-project-title">{p.title || ws?.name}</h1>
            {p.goal && <div className="mt-1 text-sm text-muted-foreground">You asked: “{p.goal}”</div>}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2 2xl:flex-nowrap">
            <Button variant="secondary" onClick={() => setAdd(true)} data-testid="button-add-docs"><Upload className="mr-1.5 h-4 w-4" />Add documents</Button>
            <Button variant="secondary" onClick={() => re.mutate()} disabled={re.isPending} data-testid="button-reanalyze"><RefreshCw className="mr-1.5 h-4 w-4" />Re-analyze</Button>
            <PdfButton wsId={wsId} title={p.title || ws?.name || "Atlas BI report"} />
            <Link href={`~/new/${wsId}`}><Button data-testid="button-new-analysis"><Plus className="mr-1.5 h-4 w-4" />New analysis</Button></Link>
          </div>
        </div>
        <p className="mt-4 max-w-3xl text-[15px] leading-relaxed" data-testid="text-summary">{p.summary}</p>
      </header>

      {/* Headline numbers */}
      {b.exec?.kpis?.length ? (
        <section>
          <div className="mb-3 flex items-baseline justify-between"><h2 className="text-sm font-semibold">Headline numbers</h2><Link href={`/dashboards/${b.exec.id}`} className="text-xs text-muted-foreground hover:text-foreground" data-testid="link-exec">Executive overview <ArrowRight className="inline h-3 w-3" /></Link></div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {b.exec.kpis.slice(0, 8).map((k) => (
              <div key={k.metricId} className="surface flex min-h-[128px] flex-col p-4" data-testid={`kpi-${k.metricId}`}>
                <div className="mb-1 truncate text-xs font-medium text-muted-foreground">{k.title}</div>
                <div className="flex-1"><WidgetView w={{ id: k.metricId, type: "kpi", title: k.title, modelId: k.modelId, metrics: [k.metricId], span: 1 }} ctx={{ filters: [] }} metrics={metrics} /></div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Attention + good news */}
      <section className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="surface p-5">
          <div className="mb-1 flex items-baseline justify-between"><h2 className="text-sm font-semibold">Needs your attention <span className="font-normal text-muted-foreground tabular">· {flags.length}</span></h2><Link href="/findings" className="text-xs text-muted-foreground hover:text-foreground" data-testid="link-all-findings">All {b.findings.length} findings <ArrowRight className="inline h-3 w-3" /></Link></div>
          {flags.length ? flags.slice(0, 6).map((f) => <FindingCard key={f.id} f={f} />) : <div className="py-6 text-sm text-muted-foreground">Nothing flagged. Atlas checked trends, concentration, overdue items and data quality.</div>}
        </div>
        <div className="surface p-5">
          <h2 className="mb-1 text-sm font-semibold">Going well</h2>
          {good.length ? good.slice(0, 5).map((f) => <FindingCard key={f.id} f={f} />) : <div className="py-6 text-sm text-muted-foreground">No clear positives yet. Add more history to compare periods.</div>}
        </div>
      </section>

      {/* Dashboards */}
      <section>
        <div className="mb-3 flex items-baseline justify-between"><h2 className="text-sm font-semibold">Dashboards <span className="font-normal text-muted-foreground tabular">· {boards.length}</span></h2><span className="text-xs text-muted-foreground">Built automatically; each one can be edited.</span></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {boards.map((d) => (
            <Link key={d.id} href={`/dashboards/${d.id}`} className="surface group flex flex-col p-4 transition-shadow hover:shadow-lg" data-testid={`card-dashboard-${d.key || d.id}`}>
              <div className="flex items-center justify-between"><span className="eyebrow">{d.area || "Custom"}</span><span className="flex gap-1 text-muted-foreground">{(d.charts || []).slice(0, 3).map((c: string, i: number) => <Glyph key={i} t={c} />)}</span></div>
              <div className="mt-2 font-medium">{d.name}</div>
              <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{d.description}</div>
              <div className="mt-auto flex items-center justify-between pt-3 text-xs text-muted-foreground"><span className="tabular">{d.widgets} charts and KPIs{d.edited ? " · edited" : ""}</span><ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" /></div>
            </Link>
          ))}
        </div>
      </section>

      {/* Documents */}
      <section>
        <div className="mb-3"><h2 className="text-sm font-semibold">What we understood from your documents</h2><p className="text-xs text-muted-foreground">How each file was recognised, how many records were used, and every automatic decision.</p></div>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[820px] text-sm" data-testid="table-documents">
            <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">Document</th><th className="px-3 py-2 font-medium">Recognised as</th><th className="px-3 py-2 font-medium">Confidence</th><th className="px-3 py-2 text-right font-medium">Records used</th><th className="px-3 py-2 font-medium">Combined into</th><th className="px-3 py-2 text-right font-medium">Decisions</th>
            </tr></thead>
            <tbody>{b.documents.map((d, i) => <DocRow key={d.id} d={d} i={i} />)}</tbody>
          </table>
        </div>
      </section>

      {/* Links */}
      {b.links.length > 0 && (
        <section>
          <div className="mb-3"><h2 className="text-sm font-semibold">How your documents connect</h2><p className="text-xs text-muted-foreground">Shared customers, people and accounts found across documents, after merging spelling variants.</p></div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {b.links.map((l) => (
              <div key={l.id} className="surface p-4" data-testid={`card-link-${l.id}`}>
                <div className="flex items-center gap-2 text-sm font-medium"><Link2 className="h-4 w-4 text-muted-foreground" />{l.from} <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" /> {l.to}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">{l.label.match(/\(by (.*)\)/)?.[1] ? `Matched by ${l.label.match(/\(by (.*)\)/)[1]}` : l.label}</div>
                <div className="mt-3 flex items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(l.matchRate * 100)}%` }} /></div><span className="text-xs font-medium tabular">{Math.round(l.matchRate * 100)}%</span></div>
                <div className="mt-1 text-xs text-muted-foreground tabular">{l.matched} of {l.distinct} found in {l.to}</div>
                {l.enriched?.length > 0 && <div className="mt-2 text-xs">Added from {l.to}: <span className="text-muted-foreground">{l.enriched.join(", ")}</span></div>}
                {l.unmatchedSamples?.length > 0 && <div className="mt-1 text-xs">Not found: <span className="text-muted-foreground">{l.unmatchedSamples.slice(0, 3).join(", ")}{l.unmatchedSamples.length > 3 ? "…" : ""}</span></div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Suggestions */}
      {p.questions?.length > 0 && (
        <section>
          <div className="mb-3"><h2 className="text-sm font-semibold">More you can ask</h2><p className="text-xs text-muted-foreground">Questions your documents can answer, including ones you didn't ask.</p></div>
          <div className="flex flex-wrap gap-2">
            {p.questions.slice(0, 14).map((q: string) => (
              <button key={q} onClick={() => { setPendingQuestion(q); nav("/ask"); }} className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-sm transition-colors hover:border-foreground/30" data-testid={`chip-question-${p.questions.indexOf(q)}`}><MessageSquareText className="h-3.5 w-3.5 text-muted-foreground" />{q}</button>
            ))}
          </div>
        </section>
      )}

      {/* Folder + siblings */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 [&>*]:min-w-0">
        <Link href="/files" className="surface flex items-start gap-3 p-5 transition-shadow hover:shadow-lg" data-testid="link-folder">
          <FolderTree className="mt-0.5 h-5 w-5 text-muted-foreground" />
          <div className="min-w-0"><div className="text-sm font-medium">Project folder</div><div className="mt-0.5 truncate text-xs text-muted-foreground">{p.folderPath}</div><div className="mt-1 text-xs text-muted-foreground">Originals sorted by area, cleaned data, dashboards as HTML, findings and quality reports.</div></div>
        </Link>
        <div className="surface p-5">
          <div className="text-sm font-medium">Other analyses for {p.company}</div>
          {b.siblings.length ? (
            <ul className="mt-2 space-y-1.5">{b.siblings.map((s) => <li key={s.id}><Link href={`~/p/${s.id}`} className="flex items-center justify-between gap-2 text-sm hover:underline" data-testid={`link-sibling-${s.id}`}><span className="truncate">{s.title || s.name}</span><span className="shrink-0 text-xs text-muted-foreground">{s.counts?.dashboards} dashboards</span></Link></li>)}</ul>
          ) : <div className="mt-1 text-xs text-muted-foreground">None yet. Start a new analysis to compare a different period or set of documents.</div>}
        </div>
      </section>

      <AddDocs open={add} onClose={() => setAdd(false)} wsId={wsId} />
    </div>
  );
}
