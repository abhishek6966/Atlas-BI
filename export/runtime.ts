// Runtime for exported, self-contained dashboards. Bundled by esbuild into the
// HTML file together with Chart.js and the data snapshot. Works from file://
// (no workers, no fetch, no WASM) and when shared online.
import { TIME_DIM, distinctValues, formatValue, runKpi, runQuery } from "../shared/engine";
import type { Dashboard, DataModel, Filter, Metric, Widget } from "../shared/schema";

declare const Chart: any;
interface Snapshot {
  dashboard: Dashboard;
  models: DataModel[];
  metrics: Metric[];
  rows: Record<string, any[]>;
  workspace: { name: string; baseCurrency: string };
  generatedAt: string;
  expiresAt?: string;
}
const S: Snapshot = (window as any).__ATLAS__;
const metrics = Object.fromEntries(S.metrics.map((m) => [m.id, m]));
const models = Object.fromEntries(S.models.map((m) => [m.id, m]));
const PALETTE = ["#2f4a74", "#3e8476", "#c68c2e", "#b9634a", "#7f7599", "#5e7c8c", "#758a5e", "#a46784", "#64748b", "#9a7b3c"];
const state: { filters: Record<string, string[]>; from: string; to: string } = { filters: {}, from: "", to: "" };
const charts: any[] = [];

const el = (tag: string, attrs: Record<string, any> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === "class") e.className = v; else if (k.startsWith("on")) (e as any)[k] = v; else e.setAttribute(k, v);
  for (const k of kids) e.append(k);
  return e;
};

function activeFilters(model: DataModel, w: Widget): Filter[] {
  const fs: Filter[] = [...(w.filters || [])];
  for (const [field, vals] of Object.entries(state.filters)) if (vals.length && model.fields.some((f) => f.name === field)) fs.push({ field, op: "in", value: vals });
  return fs;
}
const range = () => (state.from || state.to ? { from: state.from || undefined, to: state.to || undefined } : undefined);
const fmt = (v: any, id: string, compact = false) => formatValue(v, metrics[id]?.format, S.workspace.baseCurrency, compact);

function render() {
  charts.splice(0).forEach((c) => c.destroy());
  const dark = document.documentElement.classList.contains("dark");
  Chart.defaults.color = dark ? "#b3ad9f" : "#5b6070";
  Chart.defaults.borderColor = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.07)";
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  const grid = document.getElementById("grid")!;
  grid.innerHTML = "";
  for (const w of S.dashboard.widgets) {
    const model = models[w.modelId];
    if (!model) continue;
    const rows = S.rows[w.modelId] || [];
    const card = el("section", { class: `card span-${w.span}` }, el("h3", {}, w.title));
    grid.append(card);
    if (w.type === "kpi") {
      const k = runKpi(rows, model, metrics, w.metrics[0], activeFilters(model, w), range());
      const d = k.delta;
      card.append(el("div", { class: "kpi" }, fmt(k.value, w.metrics[0], false)));
      card.append(el("div", { class: `delta ${d == null ? "" : d >= 0 ? "up" : "down"}` }, d == null ? (range() ? "No earlier data to compare" : "All dates") : `${d >= 0 ? "▲" : "▼"} ${(Math.abs(d) * 100).toFixed(1)}% vs prior period`));
      continue;
    }
    const dims = [w.dimension || TIME_DIM, ...(w.series ? [w.series] : [])];
    const res = runQuery(rows, model, metrics, { modelId: model.id, metrics: w.metrics, dimensions: dims, timeGrain: w.timeGrain, filters: activeFilters(model, w), dateRange: range(), limit: w.series ? undefined : w.limit });
    if (w.type === "table") {
      const t = el("table");
      t.append(el("thead", {}, el("tr", {}, ...res.columns.map((c) => el("th", { class: c.kind === "metric" ? "num" : "" }, c.label)))));
      const tb = el("tbody");
      for (const r of res.rows) tb.append(el("tr", {}, ...res.columns.map((c) => el("td", { class: c.kind === "metric" ? "num" : "" }, c.kind === "metric" ? fmt(r[c.name], c.name) : String(r[c.name])))));
      t.append(tb);
      const wrap = el("div", { class: "tablewrap" }, t);
      const btn = el("button", { class: "btn small", onclick: () => downloadCsv(w.title, res) }, "Download CSV");
      card.append(wrap, btn);
      continue;
    }
    const canvas = el("canvas") as HTMLCanvasElement;
    card.append(el("div", { class: "chartwrap" }, canvas));
    let labels: string[];
    let datasets: any[];
    if (w.series) {
      labels = Array.from(new Set(res.rows.map((r) => r[dims[0]]))).sort();
      const series = Array.from(new Set(res.rows.map((r) => r[w.series!])));
      datasets = series.map((s, i) => ({ label: s, backgroundColor: PALETTE[i % PALETTE.length], data: labels.map((l) => res.rows.find((r) => r[dims[0]] === l && r[w.series!] === s)?.[w.metrics[0]] ?? 0) }));
    } else {
      labels = res.rows.map((r) => r[dims[0]]);
      datasets = w.metrics.map((id, i) => ({ label: metrics[id]?.label, data: res.rows.map((r) => r[id]), borderColor: PALETTE[i], backgroundColor: w.type === "pie" ? PALETTE : w.type === "area" ? PALETTE[i] + "33" : PALETTE[i], fill: w.type === "area", tension: 0.3, pointRadius: 2 }));
    }
    const type = w.type === "hbar" || w.type === "stacked" ? "bar" : w.type === "area" ? "line" : w.type === "pie" ? "doughnut" : w.type;
    charts.push(
      new Chart(canvas, {
        type,
        data: { labels, datasets },
        options: {
          maintainAspectRatio: false,
          indexAxis: w.type === "hbar" ? "y" : "x",
          plugins: { legend: { display: w.type === "pie" || !!w.series || w.metrics.length > 1, position: "bottom" }, tooltip: { callbacks: { label: (c: any) => `${c.dataset.label || c.label}: ${fmt(c.raw, w.metrics[0])}` } } },
          scales: type === "doughnut" ? {} : { x: { stacked: !!w.series, grid: { display: false } }, y: { stacked: !!w.series, ticks: { callback: (v: any) => (w.type === "hbar" ? labels[v] : fmt(v, w.metrics[0], true)) } } },
          onClick: (_e: any, els: any[]) => {
            // Cross-filter: click a bar/slice to filter the whole dashboard.
            if (!els.length || !w.dimension || w.dimension === TIME_DIM) return;
            const v = labels[els[0].index];
            state.filters[w.dimension] = state.filters[w.dimension]?.[0] === v ? [] : [v];
            buildFilters();
            render();
          },
        },
      }),
    );
    if (w.type === "hbar") charts[charts.length - 1].options.scales.y.ticks.callback = (_v: any, i: number) => String(labels[i]).slice(0, 22);
    if (w.type === "hbar") charts[charts.length - 1].options.scales.x.ticks = { callback: (v: any) => fmt(v, w.metrics[0], true) };
    charts[charts.length - 1].update();
  }
}

function downloadCsv(name: string, res: ReturnType<typeof runQuery>) {
  const esc = (v: any) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // CSV/formula injection guard
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [res.columns.map((c) => esc(c.label)).join(","), ...res.rows.map((r) => res.columns.map((c) => esc(r[c.name])).join(","))].join("\n");
  const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: `${name}.csv` });
  document.body.append(a);
  (a as HTMLAnchorElement).click();
  a.remove();
}

function buildFilters() {
  const bar = document.getElementById("filters")!;
  bar.innerHTML = "";
  const from = el("input", { type: "date", value: state.from, "aria-label": "From date" }) as HTMLInputElement;
  const to = el("input", { type: "date", value: state.to, "aria-label": "To date" }) as HTMLInputElement;
  from.onchange = () => ((state.from = from.value), render());
  to.onchange = () => ((state.to = to.value), render());
  bar.append(el("label", {}, "From ", from), el("label", {}, "To ", to));
  for (const f of S.dashboard.filters) {
    const vals = Array.from(new Set(Object.values(S.rows).flatMap((rows) => distinctValues(rows, f.field, 300)))).sort();
    const sel = el("select", { "aria-label": f.label }) as HTMLSelectElement;
    sel.append(el("option", { value: "" }, `All ${f.label}`));
    for (const v of vals) {
      const o = el("option", { value: v }, v) as HTMLOptionElement;
      if (state.filters[f.field]?.[0] === v) o.selected = true;
      sel.append(o);
    }
    sel.onchange = () => ((state.filters[f.field] = sel.value ? [sel.value] : []), render());
    bar.append(el("label", {}, `${f.label} `, sel));
  }
  bar.append(el("button", { class: "btn", onclick: () => ((state.filters = {}), (state.from = state.to = ""), buildFilters(), render()) }, "Reset"));
}

document.getElementById("title")!.textContent = S.dashboard.name;
document.getElementById("meta")!.textContent = `${S.workspace.name} · Snapshot ${new Date(S.generatedAt).toLocaleString()} · Amounts in ${S.workspace.baseCurrency}`;
if (S.expiresAt && new Date(S.expiresAt) < new Date()) {
  document.getElementById("expired")!.style.display = "block";
}
document.getElementById("theme")!.onclick = () => {
  document.documentElement.classList.toggle("dark");
  render();
};
buildFilters();
render();
