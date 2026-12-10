// Print-optimised analytics report (A4 or Letter). One route serves both the
// browser ("Save as PDF" from the print dialog) and the desktop app, which
// renders this page off-screen and saves it with webContents.printToPDF.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import type {
  Dashboard,
  DataModel,
  Finding,
  Metric,
  Widget,
} from "@shared/schema";
import { TYPE_LABEL } from "@shared/chartSelect";
import { WidgetView, widgetRequest } from "@/components/WidgetView";
import { api, useWs, wk } from "@/lib/api";
import { reportFileName, type PaperSize } from "@/lib/report";
import { PAGE_PX, PrintWidth } from "@/lib/printLayout";
import { GAP, planPages } from "@/lib/paginate";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/BackButton";
import { cn } from "@/lib/utils";
import logoUrl from "@/assets/logo.png";

type Project = {
  project: {
    id: string;
    name: string;
    title?: string;
    company: string;
    goal?: string;
    summary?: string;
    period?: { from: string; to: string };
    createdAt: string;
    updatedAt: string;
    areas: string[];
  };
  documents: {
    id: string;
    label: string;
    fileName: string;
    method: string;
    status: string;
    kind: string;
    recognisedAs: string;
    confidence: number | null;
    rows: number | null;
    used: number | null;
    ocrConfidence: number | null;
    warnings?: string[];
  }[];
  models: {
    id: string;
    label: string;
    rows: number;
    fields: number;
    metrics: number;
    sources: string[];
  }[];
  dashboards: { id: string; name: string }[];
  exec: { id: string } | null;
  findings: Finding[];
};

const SEV: Record<Finding["severity"], { label: string; cls: string }> = {
  risk: { label: "Risk", cls: "bg-red-100 text-red-800" },
  watch: { label: "Watch", cls: "bg-amber-100 text-amber-900" },
  positive: { label: "Good", cls: "bg-emerald-100 text-emerald-800" },
  info: { label: "Info", cls: "bg-slate-100 text-slate-700" },
};
const SEV_RANK: Record<Finding["severity"], number> = {
  risk: 0,
  watch: 1,
  positive: 2,
  info: 3,
};

/** Printable width inside the page margins; the screen preview uses the same width so charts are laid out once. */
const PAPER: Record<PaperSize, { css: string; width: string; label: string }> =
  {
    a4: { css: "A4", width: "186mm", label: "A4" },
    letter: { css: "letter", width: "7.55in", label: "Letter" },
  };

const fmtDate = (s?: string) => {
  if (!s) return "";
  // Plain dates are calendar days, not UTC instants (avoid showing the day before).
  const d = new Date(
    /^\d{4}-\d{2}(-\d{2})?$/.test(s)
      ? `${s.length <= 7 ? `${s}-01` : s}T00:00:00`
      : s,
  );
  return isNaN(+d)
    ? s
    : d.toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: s.length <= 7 ? undefined : "numeric",
      });
};

function params() {
  const q = new URLSearchParams(window.location.search);
  const size: PaperSize = q.get("size") === "letter" ? "letter" : "a4";
  return {
    size,
    autoPrint: q.get("print") === "1",
    pdfMode: q.get("pdf") === "1",
  };
}

/** Printable height of one page (px at 96 dpi): paper height minus the top and bottom margins in pageCss. */
const PAGE_H: Record<PaperSize, number> = {
  a4: ((297 - 16 - 15) / 25.4) * 96,
  letter: ((279.4 - 16 - 15) / 25.4) * 96,
};

/** Page CSS: paper size, margins, running header and page numbers (CSS margin boxes). */
function pageCss(size: PaperSize, header: string, marginBoxes: boolean) {
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
  const boxes = marginBoxes
    ? `@top-left { content: "${esc(header)}"; font: 500 8pt Satoshi, system-ui, sans-serif; color: #6b7280; }
       @top-right { content: "Atlas BI report"; font: 500 8pt Satoshi, system-ui, sans-serif; color: #6b7280; }
       @bottom-left { content: "Generated ${esc(new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }))}"; font: 8pt Satoshi, system-ui, sans-serif; color: #9ca3af; }
       @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 500 8pt Satoshi, system-ui, sans-serif; color: #6b7280; }`
    : "";
  return `@page { size: ${PAPER[size].css}; margin: 16mm 12mm 15mm 12mm; ${boxes} }
@page :first { @top-left { content: none } @top-right { content: none } @bottom-left { content: none } @bottom-right { content: none } }
@media print {
  html, body { background: #fff !important; }
  .report-toolbar { display: none !important; }
  .report-root { margin: 0 !important; box-shadow: none !important; }
}
.report-root, .report-root * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
.report-root * { animation: none !important; transition: none !important; }
.report-root { padding: 0; }
.report-section { padding-top: 2mm; }
.report-h2 { font-family: "Instrument Serif", Georgia, serif; font-size: 22pt; line-height: 1.1; margin: 0 0 3mm; letter-spacing: -0.01em; }
.report-avoid, .report-chart, .report-card { break-inside: avoid; page-break-inside: avoid; }
.report-chart[data-split="1"] { break-inside: auto; page-break-inside: auto; }
.report-chart, .report-card { overflow: hidden; box-sizing: border-box; }
.report-grid { display: grid; grid-template-columns: 1fr 1fr; column-gap: ${GAP}px; row-gap: ${GAP}px; align-items: stretch; }
.report-grid > * { min-width: 0; }
.report-grid[data-measuring="1"] { align-items: start; }
.report-head { break-after: avoid; break-inside: avoid; }
.report-chart > :last-child { max-width: 100%; }
.report-chart figcaption { break-after: avoid; }
.report-root h2, .report-root h3 { break-after: avoid; }
.report-root thead { display: table-header-group; }
/* Scroll boxes (heatmaps, tables) print in full instead of clipping. */
.report-root [class*="max-h-"] { max-height: none !important; overflow: visible !important; }
.report-root [class*="overflow-x-auto"], .report-root [class*="overflow-auto"] { overflow: visible !important; }
.report-root td[class*="min-w-"] { min-width: 0 !important; }
.report-root table.border-separate { table-layout: fixed; }
.report-root table.border-separate th:first-child { width: 30mm; }
.report-root table.border-separate td { height: 3.8mm !important; font-size: 9px; }
.report-root table.border-separate th { overflow: hidden; text-overflow: ellipsis; }
@media screen { .report-root { padding: 14mm 10mm; box-sizing: content-box; } .report-section { margin-top: 10mm; padding-top: 8mm; border-top: 1px dashed #e2e8f0; } }`;
}

export default function ReportView({ dashboardId }: { dashboardId?: string }) {
  const { wsId, ws } = useWs();
  const { size: initialSize, autoPrint, pdfMode } = useMemo(params, []);
  const [size, setSize] = useState<PaperSize>(initialSize);
  const { data: proj } = useQuery<Project>({
    queryKey: wk(wsId, "project"),
    enabled: !!wsId,
  });
  const { data: dashList = [] } = useQuery<Dashboard[]>({
    queryKey: wk(wsId, "dashboards"),
    enabled: !!wsId,
  });
  const { data: models = [] } = useQuery<DataModel[]>({
    queryKey: wk(wsId, "models"),
    enabled: !!wsId,
  });
  const { data: metricList = [] } = useQuery<Metric[]>({
    queryKey: wk(wsId, "metrics"),
    enabled: !!wsId,
  });
  const { data: dashFindings } = useQuery<Finding[]>({
    queryKey: wk(wsId, `findings?dashboard=${dashboardId}`),
    enabled: !!wsId && !!dashboardId,
  });
  const metrics = useMemo(
    () => Object.fromEntries(metricList.map((m) => [m.id, m])),
    [metricList],
  );
  const ctx = useMemo(() => ({ filters: [] }), []);
  const fetching = useIsFetching();
  const rootRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  // Page plan: where each page of cards starts. Measured from the laid-out cards (see planPages).
  const gridRef = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<{
    breaks: Set<string>;
    order: string[];
    pages: number;
    key: string;
  }>({ breaks: new Set(), order: [], pages: 0, key: "" });

  // Reports are always printed in the light theme.
  useEffect(() => {
    const el = document.documentElement;
    const was = el.classList.contains("dark");
    el.classList.remove("dark");
    return () => {
      if (was) el.classList.add("dark");
    };
  }, []);

  const order = proj?.dashboards.map((d) => d.id) || [];
  const dashboards = (
    dashboardId
      ? dashList.filter((d) => d.id === dashboardId)
      : [...dashList].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  )
    .filter((d) => d.widgets.length)
    // A row-level detail table prints as a sample: the first columns and rows only.
    .map((d) => ({
      ...d,
      widgets: d.widgets.map((w) =>
        w.type === "table" && w.columns?.length
          ? {
              ...w,
              columns: w.columns.slice(0, 8),
              limit: Math.min(w.limit || 60, 60),
              title: `${w.title} (first 60 rows)`,
            }
          : w.type === "table" && (w.limit || 0) > 60
            ? { ...w, limit: 60, title: `${w.title} (top 60)` }
            : w,
      ),
    }));
  const findings = (dashboardId ? dashFindings : proj?.findings) || [];
  const top = [...findings]
    .sort(
      (a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.rank - b.rank,
    )
    .slice(0, 6);
  const exec = dashList.find((d) => d.id === proj?.exec?.id) || dashboards[0];
  const headline =
    (dashboardId ? dashboards[0] : exec)?.widgets
      .filter((w) => w.type === "kpi" || w.type === "gauge")
      .slice(0, 8) || [];
  const p = proj?.project;
  const title = dashboardId
    ? `${dashboards[0]?.name || "Dashboard"} — ${p?.title || p?.name || ""}`
    : p?.title || p?.name || ws?.name || "Analytics report";
  const header = `${p?.company || ""}${p?.company ? " · " : ""}${dashboardId ? dashboards[0]?.name || "" : p?.title || p?.name || ""}`;
  const quality = findings.filter(
    (f) => f.category === "quality" || f.category === "coverage",
  );
  const dataLoaded =
    !!proj &&
    !!dashList.length &&
    !!models.length &&
    !!metricList.length &&
    (!dashboardId || !!dashFindings);

  // Fetch every widget's numbers in a few batch requests and seed the cache with the
  // exact keys WidgetView uses, so the charts render without one request each.
  const qc = useQueryClient();
  const [prefetched, setPrefetched] = useState(false);
  const dashKey = dashboards.map((d) => d.id).join(",");
  useEffect(() => {
    if (!dataLoaded) return;
    let cancelled = false;
    (async () => {
      const reqs = dashboards
        .flatMap((d) => d.widgets)
        .map((w) =>
          widgetRequest(
            wsId,
            w,
            ctx,
            models.find((m) => m.id === w.modelId),
          ),
        )
        .filter((r) => r.enabled && !qc.getQueryData(r.key));
      for (let i = 0; i < reqs.length && !cancelled; i += 150) {
        const part = reqs.slice(i, i + 150);
        try {
          const out = await api<{ data?: unknown; error?: string }[]>(
            "POST",
            `/api/ws/${wsId}/batch`,
            { items: part.map((r) => ({ kind: r.kind, body: r.body })) },
          );
          out.forEach(
            (o, j) => o && "data" in o && qc.setQueryData(part[j].key, o.data),
          );
        } catch {
          // Older server or a failed batch: the widgets fall back to their own requests.
        }
      }
      if (!cancelled) setPrefetched(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [dataLoaded, dashKey, wsId]);
  const loaded = dataLoaded && prefetched;
  const planKey = `${size}|${dashKey}`;
  const measuring = plan.key !== planKey;

  // Ready = data loaded, no queries in flight, no loading placeholders (lazy map chunks,
  // widget queries), fonts loaded and two frames painted. Animations are off in WidgetView
  // and by the page CSS, so the charts are final at that point.
  useEffect(() => {
    if (!loaded || fetching > 0) {
      setReady(false);
      return;
    }
    let cancelled = false;
    setReady(false);
    const check = async () => {
      for (let i = 0; i < 200 && !cancelled; i++) {
        const busy = rootRef.current?.querySelector(".animate-pulse");
        if (!busy) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      await (document as any).fonts?.ready;
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      await new Promise((r) => setTimeout(r, 350));
      if (cancelled || rootRef.current?.querySelector(".animate-pulse")) return;
      // Decide the page breaks once the cards have their final size, then wait for that layout.
      if (plan.key !== planKey && gridRef.current) {
        const key = planKey;
        setPlan({ ...planPages(gridRef.current, PAGE_H[size]), key });
        return;
      }
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      if (!cancelled) setReady(true);
    };
    check();
    return () => {
      cancelled = true;
    };
  }, [loaded, fetching, size, plan.key]);

  useEffect(() => {
    document.title = reportFileName(title).replace(/\.pdf$/, "");
  }, [title]);

  useEffect(() => {
    window.__atlasReportReady = ready;
    if (ready && autoPrint && !pdfMode) setTimeout(() => window.print(), 150);
  }, [ready, autoPrint, pdfMode]);

  // Charts that need the full page width (wide ones, tables, heatmaps); the rest go two to a row.
  const isFull = (w: Widget) =>
    (w.span >= 4 &&
      ![
        "area",
        "line",
        "bar",
        "stacked",
        "combo",
        "scatter",
        "hbar",
        "pie",
        "radar",
      ].includes(w.type)) ||
    w.type === "table" ||
    w.type === "heatmap" ||
    w.type === "waterfall";
  const packed = useMemo(
    () =>
      dashboards.map((d, di) => {
        const kpis = d.widgets.filter(
          (w) => w.type === "kpi" || w.type === "gauge",
        );
        const rest = d.widgets.filter(
          (w) => w.type !== "kpi" && w.type !== "gauge",
        );
        // Pair every half-width chart with the next half-width one so no row is left half empty.
        const charts: Widget[] = [];
        while (rest.length) {
          const a = rest.shift()!;
          charts.push(a);
          if (!isFull(a)) {
            const j = rest.findIndex((x) => !isFull(x));
            if (j >= 0) charts.push(...rest.splice(j, 1));
          }
        }
        // A half-width card left without a partner takes the full width instead of leaving a hole.
        const solo = new Set<string>();
        for (let i = 0; i < charts.length; i++) {
          if (isFull(charts[i])) continue;
          if (charts[i + 1] && !isFull(charts[i + 1])) i++;
          else solo.add(charts[i].id);
        }
        return { d, di, kpis, charts, solo };
      }),
    [dashList, dashboardId, proj],
  );
  const sortCells = (cells: any[]) => {
    if (measuring) return cells;
    const at = new Map(plan.order.map((id, i) => [id, i]));
    return [...cells].sort(
      (a, b) => (at.get(String(a.key)) ?? 1e9) - (at.get(String(b.key)) ?? 1e9),
    );
  };
  // Cards go in grids, but a table card (which may run over several pages) is a plain block between
  // them: browsers do not split a grid row cleanly across pages.
  const inGrids = (cells: any[]) => {
    const out: ReactNode[] = [];
    let run: any[] = [];
    const flush = () => {
      if (!run.length) return;
      out.push(
        <div
          key={`grid-${out.length}`}
          className="report-grid"
          data-measuring={measuring ? "1" : "0"}
          style={{ marginTop: out.length ? GAP : 0 }}
        >
          {run}
        </div>,
      );
      run = [];
    };
    for (const c of cells) {
      if (c.props["data-split"]) {
        flush();
        out.push(c);
      } else run.push(c);
    }
    flush();
    return out;
  };
  const kpiW = (PAGE_PX[size] - 3 * 10) / 4 - 26;
  const kpiCards = (ws: Widget[], palette?: Dashboard["palette"]) => (
    <div className="grid grid-cols-4 gap-2.5">
      {ws.map((w) => (
        <div
          key={w.id}
          className={cn(
            "report-card rounded-lg border p-3",
            w.type === "gauge" && "row-span-2",
          )}
        >
          <div className="mb-1 truncate text-[10px] font-medium uppercase tracking-wide text-slate-500">
            {w.title}
          </div>
          {prefetched ? (
            <PrintWidth.Provider value={kpiW}>
              <WidgetView
                w={w}
                ctx={ctx}
                model={models.find((m) => m.id === w.modelId)}
                metrics={metrics}
                palette={w.palette || palette}
              />
            </PrintWidth.Provider>
          ) : (
            <div className="h-32 animate-pulse rounded-md bg-slate-100" />
          )}
        </div>
      ))}
    </div>
  );

  if (!wsId)
    return (
      <div className="p-8 text-sm text-muted-foreground">Loading report…</div>
    );

  return (
    <div
      className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0"
      data-testid="report-page"
    >
      <style>{pageCss(size, header, !pdfMode)}</style>
      <div
        className="report-toolbar sticky top-0 z-10 mx-auto mb-4 flex items-center justify-between gap-3 rounded-lg border bg-white px-4 py-2.5 shadow-sm"
        style={{ width: PAPER[size].width }}
      >
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <BackButton inline />
          <span>
          {ready ? (
            <>
              Report ready. In the print dialog choose <b>Save as PDF</b> as the
              destination{size === "a4" ? " and paper A4" : " and paper Letter"}
              , with <b>Background graphics</b> on.
            </>
          ) : (
            <>Preparing the report: rendering every chart…</>
          )}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="h-8 rounded-md border bg-white px-2 text-xs"
            value={size}
            onChange={(e) => setSize(e.target.value as PaperSize)}
            aria-label="Paper size"
            data-testid="select-paper"
          >
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
          </select>
          <Button
            size="sm"
            onClick={() => window.print()}
            disabled={!ready}
            data-testid="button-print-report"
          >
            <Printer className="mr-1 h-4 w-4" />
            Save as PDF
          </Button>
        </div>
      </div>

      <div
        ref={rootRef}
        className="report-root mx-auto bg-white text-slate-900 shadow-sm print:shadow-none"
        style={{ width: PAPER[size].width }}
        data-ready={ready ? "1" : "0"}
        data-testid="report-root"
      >
        {/* Cover */}
        <section
          className="report-cover flex flex-col justify-between px-2"
          style={{
            minHeight: size === "a4" ? "255mm" : "235mm",
            breakAfter: "page",
          }}
        >
          <div className="pt-10">
            <img src={logoUrl} alt="Atlas BI" className="h-20 w-20" />
            <div className="mt-10 text-xs font-medium uppercase tracking-[0.18em] text-slate-500">
              {p?.company}
            </div>
            <h1 className="mt-2 font-serif text-[34pt] leading-[1.05] tracking-tight">
              {dashboardId ? dashboards[0]?.name : p?.title || p?.name}
            </h1>
            {dashboardId && (
              <div className="mt-2 text-base text-slate-600">
                {p?.title || p?.name}
              </div>
            )}
            {p?.goal && (
              <p className="mt-5 max-w-[150mm] text-sm leading-relaxed text-slate-600">
                “{p.goal}”
              </p>
            )}
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-4 border-t pt-6 text-sm">
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-slate-500">
                Date range
              </dt>
              <dd className="mt-0.5 font-medium">
                {p?.period
                  ? `${fmtDate(p.period.from)} – ${fmtDate(p.period.to)}`
                  : "All dates in the data"}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-slate-500">
                Generated
              </dt>
              <dd className="mt-0.5 font-medium">
                {new Date().toLocaleString("en-US", {
                  dateStyle: "long",
                  timeStyle: "short",
                })}
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[10px] uppercase tracking-wide text-slate-500">
                Sources ({proj?.documents.length || 0})
              </dt>
              <dd className="mt-1 text-xs leading-relaxed text-slate-700">
                {proj?.documents.map((d) => d.label).join(" · ") || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-slate-500">
                Contents
              </dt>
              <dd className="mt-0.5 text-xs text-slate-700">
                Executive summary · {dashboards.length} dashboard
                {dashboards.length === 1 ? "" : "s"} · {findings.length}{" "}
                findings · Appendix
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-slate-500">
                Prepared with
              </dt>
              <dd className="mt-0.5 text-xs text-slate-700">
                Atlas BI {__APP_VERSION__}
              </dd>
            </div>
          </dl>
        </section>

        {/* Executive summary */}
        <section className="report-section" style={{ breakAfter: "page" }}>
          <h2 className="report-h2">Executive summary</h2>
          {p?.summary && (
            <p className="mb-4 text-[10.5pt] leading-relaxed text-slate-700">
              {p.summary}
            </p>
          )}
          {headline.length > 0 && (
            <div className="mb-4">{kpiCards(headline)}</div>
          )}
          <h3 className="mb-2 text-sm font-semibold">Top findings</h3>
          <ol className="space-y-2">
            {top.map((f, i) => (
              <li
                key={f.id}
                className="report-avoid flex gap-3 rounded-lg border p-2.5"
              >
                <span className="mt-0.5 text-xs font-semibold tabular text-slate-400">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-[10.5pt] font-medium leading-snug">
                      {f.title}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {f.value && (
                        <span className="text-sm font-semibold tabular">
                          {f.value}
                        </span>
                      )}
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase",
                          SEV[f.severity].cls,
                        )}
                      >
                        {SEV[f.severity].label}
                      </span>
                    </div>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-slate-600">
                    {f.detail}
                  </div>
                </div>
              </li>
            ))}
            {!top.length && (
              <li className="text-sm text-slate-500">
                No findings for this view.
              </li>
            )}
          </ol>
        </section>

        {/* Dashboards: one continuous stream of cards, packed two to a row and paginated from measured heights */}
        <section className="report-section" data-testid="report-dashboards">
          <div ref={gridRef} data-pages={plan.pages} data-testid="report-flow">
            {inGrids(
              sortCells(
                packed.flatMap(({ d, di, kpis, charts, solo }) => [
                  <div
                    key={`${d.id}-head`}
                    data-pack="head"
                    data-dash={d.id}
                    data-id={`${d.id}-head`}
                    className="report-head"
                    style={{
                      gridColumn: "1 / -1",
                      breakBefore: plan.breaks.has(`${d.id}-head`)
                        ? "page"
                        : "auto",
                    }}
                    data-testid={`report-dashboard-${d.id}`}
                  >
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.16em] text-slate-500">
                      Dashboard {di + 1} of {dashboards.length}
                      {d.area ? ` · ${d.area}` : ""}
                    </div>
                    <h2 className="report-h2">{d.name}</h2>
                    {d.description && (
                      <p className="-mt-2 mb-3 text-xs text-slate-600">
                        {d.description}
                      </p>
                    )}
                    {kpis.length > 0 && kpiCards(kpis, d.palette)}
                  </div>,
                  ...charts.map((w) => {
                    const full = isFull(w) || solo.has(w.id);
                    const width =
                      (full ? PAGE_PX[size] : (PAGE_PX[size] - GAP) / 2) - 26;
                    return (
                      <figure
                        key={w.id}
                        data-pack="chart"
                        data-id={w.id}
                        data-dash={d.id}
                        data-full={full ? "1" : "0"}
                        data-split={w.type === "table" ? "1" : undefined}
                        className="report-chart m-0 rounded-lg border p-3"
                        style={{
                          gridColumn: full ? "1 / -1" : "auto",
                          ...(w.type === "table" ? { marginTop: GAP } : {}),
                          breakBefore: plan.breaks.has(w.id) ? "page" : "auto",
                        }}
                        data-testid={`report-widget-${w.id}`}
                        data-type={w.type}
                      >
                        <figcaption className="mb-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-[10pt] font-semibold leading-snug">
                              {w.title}
                            </span>
                            <span className="shrink-0 text-[8pt] uppercase tracking-wide text-slate-400">
                              {TYPE_LABEL[w.type] || w.type}
                            </span>
                          </div>
                          {w.reason && (
                            <div className="mt-0.5 text-[8pt] leading-snug text-slate-500">
                              <span className="font-medium text-slate-600">
                                Why this chart:{" "}
                              </span>
                              {w.reason.replace(
                                /^[^:]{1,40} profile: |^Recommended: /,
                                "",
                              )}
                            </div>
                          )}
                        </figcaption>
                        {prefetched ? (
                          <PrintWidth.Provider value={width}>
                            <WidgetView
                              w={w}
                              ctx={ctx}
                              model={models.find((m) => m.id === w.modelId)}
                              metrics={metrics}
                              palette={w.palette || d.palette}
                            />
                          </PrintWidth.Provider>
                        ) : (
                          <div className="h-32 animate-pulse rounded-md bg-slate-100" />
                        )}
                      </figure>
                    );
                  }),
                ]),
              ),
            )}
          </div>
        </section>

        {/* Findings with evidence */}
        <section className="report-section" style={{ breakBefore: "page" }}>
          <h2 className="report-h2">Findings and evidence</h2>
          <table className="w-full border-collapse text-[8pt]">
            <thead style={{ display: "table-header-group" }}>
              <tr className="border-b text-left text-[7.5pt] uppercase tracking-wide text-slate-500">
                <th className="w-6 py-1.5 pr-2 font-medium">#</th>
                <th className="py-1.5 pr-2 font-medium">Finding</th>
                <th className="w-20 py-1.5 pr-2 text-right font-medium">
                  Value
                </th>
                <th className="w-[32%] py-1.5 pr-2 font-medium">
                  How it was calculated
                </th>
                <th className="w-14 py-1.5 font-medium">Flag</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, i) => (
                <tr key={f.id} className="report-avoid border-b align-top">
                  <td className="py-1.5 pr-2 tabular text-slate-400">
                    {i + 1}
                  </td>
                  <td className="py-1.5 pr-2">
                    <div className="font-medium leading-snug">{f.title}</div>
                    <div className="mt-0.5 leading-snug text-slate-600">
                      {f.detail}
                    </div>
                    {f.sources?.length ? (
                      <div className="mt-1 text-[7.5pt] text-slate-500">
                        Sources: {f.sources.join(", ")}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-2 text-right font-semibold tabular">
                    {f.value ?? "—"}
                  </td>
                  <td className="py-1.5 pr-2 leading-snug text-slate-600">
                    {f.basis}
                    {f.rows
                      ? ` Based on ${f.rows.toLocaleString("en-US")} records.`
                      : ""}
                  </td>
                  <td className="py-1.5">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[7pt] font-semibold uppercase",
                        SEV[f.severity].cls,
                      )}
                    >
                      {SEV[f.severity].label}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* Appendix */}
        <section className="report-section" style={{ breakBefore: "page" }}>
          <h2 className="report-h2">Appendix</h2>
          <h3 className="mb-2 text-sm font-semibold">A. Data quality</h3>
          {quality.length ? (
            <ul className="mb-5 space-y-1.5 text-xs">
              {quality.map((f) => (
                <li key={f.id} className="report-avoid">
                  <span className="font-medium">{f.title}</span>
                  {f.value ? (
                    <span className="tabular"> ({f.value})</span>
                  ) : null}
                  . <span className="text-slate-600">{f.detail}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-5 text-xs text-slate-600">
              No data-quality issues were flagged.
            </p>
          )}
          <h3 className="mb-2 text-sm font-semibold">B. Sources</h3>
          <table className="mb-5 w-full border-collapse text-[8pt]">
            <thead style={{ display: "table-header-group" }}>
              <tr className="border-b text-left text-[7.5pt] uppercase tracking-wide text-slate-500">
                <th className="py-1.5 pr-2 font-medium">Document</th>
                <th className="py-1.5 pr-2 font-medium">Recognised as</th>
                <th className="py-1.5 pr-2 font-medium">Read by</th>
                <th className="py-1.5 pr-2 text-right font-medium">
                  Rows used
                </th>
                <th className="py-1.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {proj?.documents.map((d) => (
                <tr key={d.id} className="report-avoid border-b align-top">
                  <td className="py-1.5 pr-2 font-medium">
                    {d.label}
                    {d.label !== d.fileName ? (
                      <div className="font-normal text-slate-500">
                        {d.fileName}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-2">
                    {d.recognisedAs}
                    {d.confidence != null ? (
                      <span className="text-slate-500">
                        {" "}
                        · {Math.round(d.confidence * 100)}%
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-2">
                    {d.method}
                    {d.ocrConfidence != null ? (
                      <span className="text-slate-500">
                        {" "}
                        · OCR {Math.round(d.ocrConfidence)}%
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1.5 pr-2 text-right tabular">
                    {d.used != null ? d.used.toLocaleString("en-US") : "—"}
                  </td>
                  <td className="py-1.5">{d.status.replace(/_/g, " ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="mb-2 text-sm font-semibold">C. Data models</h3>
          <table className="mb-5 w-full border-collapse text-[8pt]">
            <thead>
              <tr className="border-b text-left text-[7.5pt] uppercase tracking-wide text-slate-500">
                <th className="py-1.5 pr-2 font-medium">Model</th>
                <th className="py-1.5 pr-2 text-right font-medium">Rows</th>
                <th className="py-1.5 pr-2 text-right font-medium">Fields</th>
                <th className="py-1.5 pr-2 text-right font-medium">Metrics</th>
                <th className="py-1.5 font-medium">Built from</th>
              </tr>
            </thead>
            <tbody>
              {proj?.models.map((m) => (
                <tr key={m.id} className="report-avoid border-b align-top">
                  <td className="py-1.5 pr-2 font-medium">{m.label}</td>
                  <td className="py-1.5 pr-2 text-right tabular">
                    {m.rows.toLocaleString("en-US")}
                  </td>
                  <td className="py-1.5 pr-2 text-right tabular">{m.fields}</td>
                  <td className="py-1.5 pr-2 text-right tabular">
                    {m.metrics}
                  </td>
                  <td className="py-1.5 text-slate-600">
                    {m.sources.join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="mb-2 text-sm font-semibold">D. Method</h3>
          <div className="report-avoid space-y-2 text-xs leading-relaxed text-slate-700">
            <p>
              Atlas BI read every document (spreadsheets directly, PDFs and
              scans with text extraction or OCR), recognised what each one is,
              mapped its columns to a semantic model, cleaned dates, numbers and
              currencies, and reconciled spelling variants of the same customer,
              supplier or employee. Rows that could not be used are counted in
              the sources table.
            </p>
            <p>
              Every number comes from one governed metric definition: sums and
              counts are added up, distinct counts are recounted, and ratios are
              recomputed at every level instead of being averaged. Findings
              state their calculation in “How it was calculated”.
            </p>
            <p>
              Charts were chosen by the recommendation engine, which profiles
              each field (time, measure, category size, places, stages, targets)
              and picks the chart that shows the pattern best; each chart's “Why
              this chart” note gives the reason. Trend lines use least squares;
              forecasts extend that trend with a 95% prediction band and are
              projections, not recorded figures.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
