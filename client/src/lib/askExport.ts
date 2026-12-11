// Ask answer → a self-contained HTML report (works offline), saved as .html or printed to PDF.
import { formatValue } from "@shared/engine";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const answerFileName = (a: any, ext: "html" | "pdf") =>
  `${String(a?.title || a?.question || "Atlas BI answer").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "Atlas BI answer"}.${ext}`;

export function buildAnswerHtml(a: any, opts: { svg?: string; currency?: string; project?: string } = {}): string {
  const cur = opts.currency || "USD";
  const tbl = a.table || a.result;
  const cell = (c: any, v: any) => (v == null ? "—" : c.kind === "metric" ? formatValue(v, c.format, cur) : String(v));
  const table = tbl?.rows?.length
    ? `<table><thead><tr>${tbl.columns.map((c: any) => `<th class="${c.kind === "metric" ? "n" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${tbl.rows
        .slice(0, 5000)
        .map((r: any) => `<tr>${tbl.columns.map((c: any) => `<td class="${c.kind === "metric" ? "n" : ""}">${esc(cell(c, r[c.name]))}</td>`).join("")}</tr>`)
        .join("")}</tbody></table><p class="muted">${tbl.rows.length.toLocaleString("en-US")} row${tbl.rows.length === 1 ? "" : "s"}${tbl.rows.length > 5000 ? " (first 5,000 shown)" : ""}.</p>`
    : "";
  const cards: string[] = [];
  if (a.kpi && a.kpi.value != null) cards.push(`<div class="card"><div class="muted">${esc(a.kpi.label || a.title)}</div><div class="big">${esc(formatValue(a.kpi.value, a.kpi.format, cur))}</div></div>`);
  if (a.calc?.rows != null) cards.push(`<div class="card"><div class="muted">Rows used</div><div class="big">${esc(Number(a.calc.matched ?? a.calc.rows).toLocaleString("en-US"))}</div></div>`);
  if (tbl?.totals) for (const c of (tbl.columns || []).filter((c: any) => c.kind === "metric").slice(0, 2)) if (tbl.totals[c.name] != null) cards.push(`<div class="card"><div class="muted">Total ${esc(c.label)}</div><div class="big">${esc(cell(c, tbl.totals[c.name]))}</div></div>`);
  const when = new Date(a.updatedAt || a.savedAt || Date.now()).toLocaleString();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(a.title || "Atlas BI answer")}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;margin:32px auto;max-width:960px;padding:0 20px;line-height:1.45}
h1{font-size:22px;margin:0 0 4px}.q{font-size:14px;color:#4b5563;margin:0 0 16px}.muted{color:#6b7280;font-size:12px}
.cards{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}.card{border:1px solid #e5e7eb;border-radius:8px;padding:10px 14px;min-width:150px}.big{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
.note{border:1px solid #f59e0b66;background:#f59e0b14;border-radius:6px;padding:6px 10px;font-size:12px;margin:10px 0}
.chart{margin:14px 0;border:1px solid #e5e7eb;border-radius:8px;padding:10px;overflow:hidden}.chart svg{max-width:100%;height:auto}
table{border-collapse:collapse;width:100%;font-size:12px;margin-top:12px}th,td{border-bottom:1px solid #e5e7eb;padding:5px 8px;text-align:left}th{background:#f3f4f6}.n{text-align:right;font-variant-numeric:tabular-nums}
pre{background:#f3f4f6;border-radius:6px;padding:10px;font-size:11px;overflow:auto;white-space:pre-wrap;word-break:break-word}
@media print{body{margin:0;max-width:none}.chart,table,tr{break-inside:avoid}}
</style></head><body>
<div class="muted">Atlas BI${opts.project ? ` · ${esc(opts.project)}` : ""} · ${esc(when)}</div>
<h1>${esc(a.title || "Answer")}</h1>
<p class="q">“${esc(a.question || "")}”</p>
${a.explanation ? `<p style="white-space:pre-wrap">${esc(a.explanation)}${a.note ? ` <span class="muted">(${esc(a.note)})</span>` : ""}</p>` : ""}
${a.notice ? `<div class="note">${esc(a.notice)}</div>` : ""}
${cards.length ? `<div class="cards">${cards.join("")}</div>` : ""}
${opts.svg ? `<div class="chart">${opts.svg}</div>` : ""}
${table}
<h2 style="font-size:15px;margin-top:22px">How this was calculated</h2>
${a.calc?.label ? `<p class="muted">Calculated on: ${esc(a.calc.label)}${a.via ? ` · planned by ${esc(a.via)}` : ""}</p>` : ""}
<pre>${esc(JSON.stringify({ plan: a.plan, query: a.spec }, null, 2))}</pre>
<p class="muted">Every number was computed by the Atlas BI calculation engine on the project's data.</p>
</body></html>`;
}

export function downloadText(name: string, text: string, type = "text/html") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Desktop: a real PDF file via the main process. Browser: the print dialog ("Save as PDF") on a hidden frame. */
export async function saveHtmlAsPdf(html: string, fileName: string): Promise<string | null> {
  const desk = window.atlasDesktop?.saveHtmlPdf;
  if (desk) {
    const r = await desk({ html, fileName });
    if (!r.ok && r.error) throw new Error(r.error);
    return r.ok ? r.path || null : null;
  }
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  const d = f.contentWindow!.document;
  d.open();
  d.write(html);
  d.close();
  await new Promise((r) => setTimeout(r, 300));
  f.contentWindow!.focus();
  f.contentWindow!.print();
  setTimeout(() => f.remove(), 60000);
  return null;
}
