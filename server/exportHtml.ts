// Builds a single self-contained interactive HTML file for a dashboard: data
// snapshot + semantic definitions + the shared query engine + Chart.js.
// Only the columns the dashboard needs are embedded (data minimization).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { Dashboard, DataModel, Finding, Metric, Workspace } from "@shared/schema";
import { findingsForDashboard } from "./findings";
import { TIME_DIM } from "@shared/engine";
import { list } from "./db";
import { modelRows } from "./etl";

let runtimeJs: string | null = null;
let chartJs: string | null = null;

function findUp(rel: string) {
  const candidates = [path.resolve(process.cwd(), rel), path.resolve(__dirnameSafe(), "..", rel), path.resolve(__dirnameSafe(), rel)];
  return candidates.find((c) => fs.existsSync(c));
}
function __dirnameSafe() {
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    return typeof __dirname !== "undefined" ? __dirname : process.cwd();
  } catch {
    return process.cwd();
  }
}

function getRuntime() {
  if (runtimeJs) return runtimeJs;
  const prebuilt = findUp("dist/export-runtime.js");
  const src = findUp("export/runtime.ts");
  if (prebuilt && process.env.NODE_ENV === "production") runtimeJs = fs.readFileSync(prebuilt, "utf8");
  else if (src) {
    // esbuild is a dev dependency: only loaded when running from source.
    const { buildSync } = createRequire(path.join(process.cwd(), "package.json"))("esbuild") as typeof import("esbuild");
    const out = buildSync({ entryPoints: [src], bundle: true, minify: true, format: "iife", write: false, target: "es2019" });
    runtimeJs = out.outputFiles[0].text;
  } else if (prebuilt) runtimeJs = fs.readFileSync(prebuilt, "utf8");
  else throw new Error("Export runtime not found");
  return runtimeJs;
}
function getChartJs() {
  if (chartJs) return chartJs;
  let p = findUp("node_modules/chart.js/dist/chart.umd.min.js") || findUp("node_modules/chart.js/dist/chart.umd.js");
  if (!p) {
    const req = createRequire(path.join(process.cwd(), "package.json"));
    p = path.join(path.dirname(req.resolve("chart.js")), "chart.umd.js");
  }
  chartJs = fs.readFileSync(p, "utf8");
  return chartJs;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const SEV_LABEL: Record<string, string> = { risk: "Risk", watch: "Watch", positive: "Good", info: "Fact" };
const SEV_ORDER = ["risk", "watch", "positive", "info"];
function findingsHtml(list: Finding[]) {
  if (!list.length) return "";
  const rows = [...list].sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity) || a.rank - b.rank).map((f, i) => `<tr><td class="muted">${i + 1}</td><td><b>${esc(f.title)}</b><div class="muted">${esc(f.detail)}</div></td><td class="num"><b>${esc(f.value ?? "—")}</b></td><td class="muted">${esc(f.basis)}</td><td class="muted">${esc(f.sources.join(", "))}</td><td><span class="sev ${f.severity}">${SEV_LABEL[f.severity]}</span></td></tr>`).join("");
  return `<section id="findings"><h2>Findings on this dashboard</h2><p class="muted">Every finding is calculated from the documents listed. Nothing is estimated.</p><div class="tablewrap" style="max-height:none"><table><thead><tr><th>#</th><th>Finding</th><th class="num">Value</th><th>How it was calculated</th><th>Source documents</th><th>Flag</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function buildDashboardHtml(ws: Workspace, d: Dashboard, opts: { expiresDays?: number; findings?: boolean } = {}) {
  const fHtml = opts.findings === false ? "" : findingsHtml(findingsForDashboard(ws.id, d));
  const modelIds = Array.from(new Set(d.widgets.map((w) => w.modelId)));
  const models = list<DataModel>("model", ws.id).filter((m) => modelIds.includes(m.id));
  const metrics = list<Metric>("metric", ws.id).filter((m) => modelIds.includes(m.modelId));
  const rows: Record<string, any[]> = {};
  for (const m of models) {
    const need = new Set<string>();
    if (m.timeField) need.add(m.timeField);
    for (const f of d.filters) need.add(f.field);
    for (const w of d.widgets.filter((w) => w.modelId === m.id)) {
      if (w.dimension && w.dimension !== TIME_DIM) need.add(w.dimension);
      if (w.series) need.add(w.series);
      for (const f of w.filters || []) need.add(f.field);
    }
    for (const mt of metrics.filter((x) => x.modelId === m.id)) {
      if (mt.field) need.add(mt.field);
      for (const f of mt.filters || []) need.add(f.field);
    }
    rows[m.id] = modelRows(m.id).map((r) => {
      const o: Record<string, any> = {};
      for (const k of Array.from(need)) if (r[k] != null) o[k] = r[k];
      return o;
    });
  }
  const snapshot = {
    dashboard: d,
    models,
    metrics,
    rows,
    workspace: { name: ws.name, baseCurrency: ws.baseCurrency },
    generatedAt: new Date().toISOString(),
    expiresAt: opts.expiresDays ? new Date(Date.now() + opts.expiresDays * 86400000).toISOString() : undefined,
  };
  const data = JSON.stringify(snapshot).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.name)} · ${esc(ws.name)}</title>
<link rel="icon" type="image/png" href="data:image/png;base64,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">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none';">
<style>
:root{--bg:#f9f7f3;--card:#fefdfb;--text:#171c28;--muted:#5d6170;--border:#e4dfd6;--accent:#1c2333;--up:#1f6e52;--down:#b23a2f}
.dark{--bg:#0e1015;--card:#14171e;--text:#efece6;--muted:#a7a299;--border:#262a33;--accent:#d8b26e;--up:#5cc59a;--down:#f0857a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 Satoshi,Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
#findings{padding:8px 24px 32px}#findings h2{font-size:15px;margin:0 0 2px}.muted{color:var(--muted);font-size:12px}#findings td{vertical-align:top}
.sev{display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600}.sev.risk{background:#b23a2f18;color:#a1342a}.sev.watch{background:#d9901d22;color:#8a560e}.sev.positive{background:#1f6e5218;color:#1f6e52}.sev.info{background:#7772;color:var(--muted)}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:16px 24px;border-bottom:1px solid var(--border);background:var(--card)}
h1{font-size:18px;margin:0}#meta{color:var(--muted);font-size:12px}
#filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end;padding:12px 24px}
#filters label{display:flex;flex-direction:column;font-size:12px;color:var(--muted);gap:4px}
input,select{font:inherit;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text);min-width:140px}
.btn{font:inherit;padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text);cursor:pointer}.btn.small{font-size:12px;margin-top:8px}
#grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;padding:8px 24px 32px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px;min-width:0;box-shadow:0 8px 24px -18px rgba(20,24,35,.25)}
.card h3{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--muted)}
.span-1{grid-column:span 1}.span-2{grid-column:span 2}.span-3{grid-column:span 3}.span-4{grid-column:span 4}
.kpi{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums}.delta{font-size:12px;color:var(--muted)}.delta.up{color:var(--up)}.delta.down{color:var(--down)}
.chartwrap{position:relative;height:260px}.tablewrap{max-height:320px;overflow:auto}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:6px 8px;border-bottom:1px solid var(--border);text-align:left}th{position:sticky;top:0;background:var(--card)}.num{text-align:right;font-variant-numeric:tabular-nums}
#expired{display:none;margin:12px 24px;padding:10px 14px;border-radius:8px;background:#fff4e5;color:#8a4b00;border:1px solid #f3c98b}
footer{color:var(--muted);font-size:12px;padding:0 24px 24px}
@media(max-width:900px){#grid{grid-template-columns:repeat(2,minmax(0,1fr))}.span-3,.span-4{grid-column:span 2}}
@media(max-width:560px){#grid{grid-template-columns:1fr}.span-1,.span-2,.span-3,.span-4{grid-column:span 1}}
@page{size:auto;margin:14mm 12mm}
@media print{#filters,.btn{display:none}html,body{background:#fff}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
:root,.dark{--bg:#fff;--card:#fff;--text:#171c28;--muted:#5d6170;--border:#e4dfd6}
header{border:0;padding:0 0 10px}#grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:0}.span-1,.span-2{grid-column:span 1}.span-3,.span-4{grid-column:span 2}
.card{box-shadow:none;break-inside:avoid;page-break-inside:avoid;padding:10px}.tablewrap{max-height:none;overflow:visible}th{position:static}thead{display:table-header-group}tr{break-inside:avoid}
canvas{max-width:100%!important}#findings{padding:12px 0}footer{padding:8px 0}}
</style></head><body>
<header><div><h1 id="title"></h1><div id="meta"></div></div><span><button class="btn" id="print" type="button">Save as PDF</button> <button class="btn" id="theme" type="button">Toggle theme</button></span></header>
<div id="expired">This snapshot has passed its expiry date. Figures may be out of date. (Expiry in an offline file is advisory only.)</div>
<div id="filters"></div><main id="grid"></main>
${fHtml}
<footer>Exported from Atlas BI. Works offline. All calculations run locally in this file using the same semantic definitions as the platform.</footer>
<script>window.__ATLAS__=${data};</script>
<script>${getChartJs()}</script>
<script>${getRuntime()}</script>
</body></html>`;
}
