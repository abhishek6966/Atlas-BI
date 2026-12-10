import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowRight, FileWarning } from "lucide-react";
import { PageHeader, Stat, StatusBadge } from "@/components/Shell";
import { useWs, wk } from "@/lib/api";
import { fmtDate, fmtInt } from "@/lib/format";
import { Button } from "@/components/ui/button";

const STEPS = [
  { n: 1, t: "Ingest", d: "CSV, Excel, JSON, PDF, Word, images", href: "/sources" },
  { n: 2, t: "Extract & OCR", d: "Tesseract for scans and photos", href: "/sources" },
  { n: 3, t: "Transform", d: "Per-company column mapping", href: "/pipelines" },
  { n: 4, t: "Reconcile", d: "FX, dedupe, entity resolution", href: "/models" },
  { n: 5, t: "Model", d: "Governed metrics", href: "/metrics" },
  { n: 6, t: "Visualize", d: "Interactive HTML dashboards", href: "/dashboards" },
];

export default function Overview() {
  const { wsId, ws } = useWs();
  const { data } = useQuery<any>({ queryKey: wk(wsId, "overview") });
  const c = data?.counts;
  return (
    <div>
      <PageHeader title={ws?.name || "Overview"} desc={`${ws?.industry || ""}${ws?.country ? " · " + ws.country : ""}. Every number below is computed from files uploaded to this workspace and consolidated into one reconciled source.`}
        actions={<Link href="/dashboards"><Button data-testid="button-open-dashboards">Open dashboards <ArrowRight className="ml-1 h-4 w-4" /></Button></Link>} />

      <div className="mb-6 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        {STEPS.map((s) => (
          <Link key={s.n} href={s.href} className="group rounded-lg border bg-card p-3 transition-colors hover:border-primary/50">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{s.n}</span>
              <span className="text-sm font-medium">{s.t}</span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">{s.d}</div>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat testId="stat-sources" label="Source files" value={fmtInt(c?.sources)} sub={`${c?.documents ?? 0} documents via OCR/text`} />
        <Stat testId="stat-raw" label="Raw rows ingested" value={fmtInt(c?.rawRows)} sub={`${c?.datasets ?? 0} datasets · ${c?.unmapped ?? 0} unmapped`} />
        <Stat testId="stat-model" label="Reconciled rows" value={fmtInt(c?.modelRows)} sub={`${c?.models ?? 0} models · ${c?.metrics ?? 0} metrics`} />
        <Stat testId="stat-dash" label="Dashboards" value={fmtInt(c?.dashboards)} sub={`${c?.aiConnections ?? 0} AI connections`} />
      </div>

      {c?.needsReview > 0 && (
        <Link href="/sources" className="mt-4 flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm" data-testid="banner-review">
          <FileWarning className="h-4 w-4 text-amber-600" />
          <span><b>{c.needsReview}</b> extracted documents are waiting for a human check before they count as verified.</span>
          <ArrowRight className="ml-auto h-4 w-4" />
        </Link>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <section className="rounded-lg border bg-card lg:col-span-2">
          <div className="border-b px-4 py-3 text-sm font-medium">Consolidated models</div>
          <div className="divide-y">
            {data?.models?.map((m: any) => (
              <div key={m.id} className="grid grid-cols-2 gap-2 px-4 py-3 text-sm md:grid-cols-6 md:items-center">
                <div className="col-span-2 font-medium">{m.label}</div>
                <div className="tabular text-muted-foreground"><span className="text-foreground">{fmtInt(m.rows)}</span> rows</div>
                <div className="tabular text-muted-foreground">{m.build ? <><span className="text-foreground">{m.build.sources.length}</span> source{m.build.sources.length === 1 ? "" : "s"}</> : "—"}</div>
                <div className="tabular text-muted-foreground">{m.build ? <><span className="text-foreground">{m.build.duplicatesRemoved}</span> dupes removed</> : ""}</div>
                <div className="md:text-right">{m.build ? <StatusBadge status={m.build.status} /> : <StatusBadge status="not built" />}</div>
              </div>
            ))}
          </div>
        </section>
        <section className="rounded-lg border bg-card">
          <div className="border-b px-4 py-3 text-sm font-medium">Recent activity</div>
          <ul className="max-h-[360px] divide-y overflow-auto">
            {data?.audit?.map((a: any) => (
              <li key={a.id} className="px-4 py-2.5 text-xs">
                <div className="flex justify-between gap-2"><span className="font-mono text-foreground">{a.action}</span><span className="shrink-0 text-muted-foreground">{fmtDate(a.at)}</span></div>
                <div className="mt-0.5 truncate text-muted-foreground">{a.detail}</div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
