import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, FileText, LayoutDashboard, Plus, Trash2, AlertTriangle, Eye, Upload, Wand2, BarChart3, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, periodLabel, queryClient, type ProjectCard } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

function Card({ p, onDelete }: { p: ProjectCard; onDelete: () => void }) {
  const busy = p.status === "analyzing";
  return (
    <div className="surface group relative flex flex-col p-5 transition-shadow hover:shadow-lg" data-testid={`card-project-${p.id}`}>
      <Link href={`/p/${p.id}`} className="absolute inset-0 z-0 rounded-[inherit]" aria-label={`Open ${p.title || p.name}`} data-testid={`link-project-${p.id}`} />
      <div className="flex items-start justify-between gap-3">
        <div className="eyebrow">{p.period ? periodLabel(p.period) : new Date(p.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</div>
        <button onClick={onDelete} className="relative z-10 -mr-1 -mt-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus:opacity-100 group-hover:opacity-100" aria-label="Delete project" data-testid={`button-delete-${p.id}`}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="font-display mt-2 text-[1.35rem] leading-snug">{p.title || p.name || "Untitled analysis"}</div>
      {p.goal && <div className="mt-1 line-clamp-1 text-sm text-muted-foreground">“{p.goal}”</div>}
      {busy ? (
        <div className="mt-4">
          <div className="flex items-center gap-2 text-sm"><Loader2 className="h-3.5 w-3.5 animate-spin" />Analyzing documents…</div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.round((p.progress || 0.05) * 100)}%` }} /></div>
        </div>
      ) : (
        <>
          {!!p.areas?.length && (
            <div className="mt-3 flex flex-wrap gap-1.5">{p.areas.map((a) => <span key={a} className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{a}</span>)}</div>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-5 text-xs text-muted-foreground tabular">
            <span className="inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" />{p.counts.documents} documents</span>
            <span className="inline-flex items-center gap-1"><LayoutDashboard className="h-3.5 w-3.5" />{p.counts.dashboards} dashboards</span>
            {p.counts.risks > 0 && <span className="sev-risk inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"><AlertTriangle className="h-3 w-3" />{p.counts.risks} risk{p.counts.risks > 1 ? "s" : ""}</span>}
            {p.counts.watch > 0 && <span className="sev-watch inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"><Eye className="h-3 w-3" />{p.counts.watch} to watch</span>}
          </div>
        </>
      )}
      {p.status === "failed" && <div className="mt-3 text-xs text-destructive">The analysis failed. Open the project to retry.</div>}
    </div>
  );
}

function FirstRun() {
  const steps = [
    { icon: Upload, t: "Drop your documents", d: "Spreadsheets, CSV exports, PDFs, Word files, scans and phone photos. Telling us what each one is is optional." },
    { icon: Wand2, t: "Press Start analysis", d: "Atlas recognises each document, cleans it, connects them and works out which numbers matter." },
    { icon: BarChart3, t: "Get dashboards with proof", d: "An executive view plus one dashboard per area, each finding traced back to the source documents." },
  ];
  return (
    <div className="surface overflow-hidden">
      <div className="grid gap-0 md:grid-cols-[1.1fr_1fr]">
        <div className="p-8 md:p-10">
          <div className="eyebrow">Business intelligence, without the setup</div>
          <h1 className="font-display mt-3 text-xl leading-tight md:text-[2rem]">Turn a folder of documents into a board-ready analysis.</h1>
          <p className="mt-3 max-w-md text-sm text-muted-foreground">No data team, no formulas. Every number on every dashboard is calculated from your files and shows where it came from.</p>
          <Link href="/new"><Button size="lg" className="mt-6" data-testid="button-first-new">Start your first analysis<ArrowRight className="ml-1.5 h-4 w-4" /></Button></Link>
        </div>
        <ol className="flex flex-col gap-5 border-t bg-muted/40 p-8 md:border-l md:border-t-0 md:p-10">
          {steps.map((s, i) => (
            <li key={s.t} className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-medium tabular">{i + 1}</div>
              <div><div className="text-sm font-medium">{s.t}</div><div className="mt-0.5 text-sm text-muted-foreground">{s.d}</div></div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export default function Home() {
  const { toast } = useToast();
  const { data: projects = [], isLoading } = useQuery<ProjectCard[]>({
    queryKey: ["/api/projects"],
    refetchInterval: (q) => ((q.state.data as ProjectCard[] | undefined)?.some((p) => p.status === "analyzing") ? 1500 : false),
  });
  const [del, setDel] = useState<ProjectCard | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/projects/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/projects"] }); queryClient.invalidateQueries({ queryKey: ["/api/workspaces"] }); setDel(null); toast({ title: "Project deleted" }); },
    onError: (e: Error) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }),
  });
  const byCompany = new Map<string, ProjectCard[]>();
  for (const p of projects) {
    const c = p.company || p.name;
    byCompany.set(c, [...(byCompany.get(c) || []), p]);
  }

  if (isLoading) return <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="h-44 animate-pulse rounded-xl bg-muted/60" />)}</div>;
  if (!projects.length) return <FirstRun />;

  return (
    <div>
      <div className="mb-8 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="eyebrow">Your analyses</div>
          <h1 className="font-display mt-1 text-xl leading-tight md:text-[1.75rem]">Projects</h1>
          <p className="mt-1 text-sm text-muted-foreground">Each analysis is kept separately, so you can start a new one any time without losing earlier work.</p>
        </div>
      </div>
      <div className="flex flex-col gap-10">
        {Array.from(byCompany.entries()).map(([company, ps]) => (
          <section key={company} data-testid={`group-${company}`}>
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-semibold">{company}</h2>
                <span className="text-xs text-muted-foreground">{ps.length} project{ps.length > 1 ? "s" : ""}</span>
              </div>
              <Link href={`/new/${ps[0].id}`}>
                <Button size="sm" variant="ghost" data-testid={`button-new-for-${company}`}><Plus className="mr-1 h-3.5 w-3.5" />New analysis for this company</Button>
              </Link>
            </div>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {ps.map((p) => <Card key={p.id} p={p} onDelete={() => setDel(p)} />)}
            </div>
          </section>
        ))}
      </div>
      <Dialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this project?</DialogTitle>
            <DialogDescription>“{del?.title || del?.name}” and its dashboards, findings and project folder will be removed. Other projects for {del?.company} are not affected.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDel(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => del && remove.mutate(del.id)} disabled={remove.isPending} data-testid="button-confirm-delete">Delete project</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
