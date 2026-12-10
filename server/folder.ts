// Writes every project into one tidy, human-browsable folder:
//   atlas-data/projects/<Company>/<Project>/
//     01_documents/<Business area>/   original uploads, sorted by what they are
//     02_extracted/                   OCR text and the raw tables read from each file
//     03_data_models/                 the reconciled, cleaned model tables (CSV) + definitions
//     04_dashboards/                  every dashboard as a standalone interactive HTML file
//     05_findings/                    findings (CSV + Markdown) with how each was calculated
//     06_quality/                     document inventory and build checks
//     README.md, project.json
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import type { Dashboard, DataLink, DataModel, Dataset, Finding, Metric, ModelBuild, SourceFile, Workspace } from "@shared/schema";
import { DATA_DIR, getRows, list } from "./db";
import { modelRows } from "./etl";
import { buildDashboardHtml } from "./exportHtml";

const slug = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled";

export function projectRoot(ws: Workspace) {
  return path.join(DATA_DIR, "projects", slug(ws.company || "Company"), `${slug(ws.title || ws.name)} (${ws.id.slice(-6)})`);
}

function csv(rows: Record<string, any>[], cols?: string[]) {
  if (!rows.length) return "";
  const all = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) all.add(k);
  const c = cols || Array.from(all);
  const q = (v: any) => {
    if (v == null) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [c.map(q).join(","), ...rows.map((r) => c.map((k) => q(r[k])).join(","))].join("\n");
}

export function writeProjectFolder(ws: Workspace): { root: string; files: number } {
  const root = projectRoot(ws);
  // Remove an older folder for this project (title may have changed).
  const companyDir = path.dirname(root);
  if (fs.existsSync(companyDir)) for (const d of fs.readdirSync(companyDir)) if (d.endsWith(`(${ws.id.slice(-6)})`)) fs.rmSync(path.join(companyDir, d), { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  let n = 0;
  const write = (rel: string, data: string | Buffer) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
    n++;
  };
  const sources = list<SourceFile>("source", ws.id);
  const datasets = list<Dataset>("dataset", ws.id);
  const models = list<DataModel>("model", ws.id);
  const metrics = list<Metric>("metric", ws.id);
  const dashboards = list<Dashboard>("dashboard", ws.id).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  const findings = list<Finding>("finding", ws.id).sort((a, b) => a.rank - b.rank);
  const links = list<DataLink>("link", ws.id);

  // 01 documents, grouped by what they were recognised as.
  for (const s of sources) {
    const area = slug(s.detected?.label || "Other");
    if (s.storedPath && fs.existsSync(s.storedPath)) write(path.join("01_documents", area, s.fileName), fs.readFileSync(s.storedPath));
  }
  // 02 extracted
  for (const s of sources) {
    const base = path.join("02_extracted", slug(s.fileName.replace(/\.[^.]+$/, "")));
    if (s.text) write(path.join(base, "text.txt"), s.text);
    if (s.extracted && Object.keys(s.extracted).length) write(path.join(base, "fields.json"), JSON.stringify({ fields: s.extracted, confidence: s.fieldConfidence, method: s.extractionMethod, ocrConfidence: s.ocrConfidence }, null, 2));
    for (const d of datasets.filter((d) => d.sourceId === s.id && s.datasetIds.includes(d.id) && !d.name.startsWith("Document extractions"))) {
      write(path.join(base, `${slug(d.name)}.csv`), csv(getRows(d.id)));
    }
  }
  // 03 models
  for (const m of models) {
    const rows = modelRows(m.id);
    const cols = [...m.fields.map((f) => f.name), "_source"];
    write(path.join("03_data_models", `${slug(m.label)}.csv`), csv(rows, cols));
    write(path.join("03_data_models", `${slug(m.label)}.definition.json`), JSON.stringify({
      label: m.label, description: m.description, fields: m.fields, timeField: m.timeField, keyFields: m.keyFields, lookups: m.lookups,
      metrics: metrics.filter((x) => x.modelId === m.id).map((x) => ({ name: x.name, label: x.label, type: x.type, agg: x.agg, field: x.field, filters: x.filters, format: x.format, description: x.description })),
      sources: datasets.filter((d) => d.mapping?.modelId === m.id).map((d) => ({ dataset: d.name, mapping: d.mapping, decisions: d.autoNotes })),
    }, null, 2));
  }
  // 04 dashboards (standalone, open by double-click)
  dashboards.forEach((d, i) => {
    try {
      write(path.join("04_dashboards", `${String(i + 1).padStart(2, "0")} ${slug(d.name)}.html`), buildDashboardHtml(ws, d));
    } catch (e: any) {
      write(path.join("04_dashboards", `${String(i + 1).padStart(2, "0")} ${slug(d.name)}.error.txt`), String(e?.message || e));
    }
  });
  // 05 findings
  const frows = findings.map((f, i) => ({ "#": i + 1, flag: f.severity, area: f.domain, finding: f.title, value: f.value || "", detail: f.detail, how_calculated: f.basis, source_documents: f.sources.join("; "), rows: f.rows }));
  write(path.join("05_findings", "findings.csv"), csv(frows));
  const sev = (s: string) => ({ risk: "RISK", watch: "WATCH", positive: "GOOD", info: "INFO" })[s] || s;
  write(path.join("05_findings", "findings.md"), [`# Findings — ${ws.title || ws.name}`, "", ws.summary || "", "", ...findings.map((f, i) => `${i + 1}. **[${sev(f.severity)}] ${f.title}**${f.value ? ` — ${f.value}` : ""}\n   ${f.detail}\n   _How:_ ${f.basis}\n   _Sources:_ ${f.sources.join(", ") || "—"}`)].join("\n"));
  write(path.join("05_findings", "links.csv"), csv(links.map((l) => ({ link: l.label, match_rate: l.matchRate, matched: l.matched, distinct: l.distinct, not_found: l.unmatchedSamples.join("; "), enriched: l.enriched.join("; ") }))));
  // 06 quality
  const builds = list<ModelBuild>("build", ws.id);
  const latest = models.map((m) => builds.filter((b) => b.modelId === m.id).sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1))[0]).filter(Boolean);
  write(path.join("06_quality", "build_checks.json"), JSON.stringify(latest.map((b) => ({ model: models.find((m) => m.id === b.modelId)?.label, status: b.status, input: b.inputRows, output: b.outputRows, rejected: b.rejectedRows, duplicatesRemoved: b.duplicatesRemoved, merged: b.entitiesMerged, checks: b.checks, rejects: b.rejects.slice(0, 50) })), null, 2));
  write(path.join("06_quality", "documents.csv"), csv(sources.map((s) => ({ document: s.label || s.fileName, file: s.fileName, your_description: s.userHint || "", recognised_as: s.detected?.label || "", confidence: s.detected?.confidence ?? "", method: s.method, status: s.status, ocr_confidence: s.ocrConfidence ?? "", warnings: s.warnings.join(" | "), decisions: datasets.filter((d) => d.sourceId === s.id).flatMap((d) => d.autoNotes || []).join(" | ") }))));
  // README + manifest
  const readme = [
    `# ${ws.title || ws.name}`,
    "",
    `Company: ${ws.company || "—"}  `,
    `Created: ${ws.createdAt.slice(0, 10)} · Last analysed: ${(ws.analysis?.finishedAt || ws.updatedAt || "").slice(0, 10)}  `,
    `Reporting currency: ${ws.baseCurrency}${ws.goal ? `  \nGoal: ${ws.goal}` : ""}`,
    "",
    ws.summary || "",
    "",
    "## What is in this folder",
    "",
    "| Folder | Contents |",
    "|---|---|",
    "| 01_documents | Your original files, sorted by what they were recognised as |",
    "| 02_extracted | Text read from PDFs, scans and photos (OCR) and the raw tables read from each file |",
    "| 03_data_models | The cleaned, reconciled tables used by the dashboards, with their definitions |",
    "| 04_dashboards | Every dashboard as a single HTML file; open it in any browser, works offline |",
    "| 05_findings | Every finding with its value, how it was calculated and which documents it came from |",
    "| 06_quality | Document inventory, automatic decisions and data quality checks |",
    "",
    "## Documents",
    "",
    "| Document | Recognised as | Read with |",
    "|---|---|---|",
    ...sources.map((s) => `| ${s.label || s.fileName} | ${s.detected?.label || "—"} | ${s.method} |`),
    "",
    "## Dashboards",
    "",
    ...dashboards.map((d, i) => `${i + 1}. ${d.name} — ${d.description}`),
  ].join("\n");
  write("README.md", readme);
  write("project.json", JSON.stringify({ id: ws.id, company: ws.company, title: ws.title, goal: ws.goal, period: ws.period, areas: ws.areas, documents: sources.length, models: models.length, dashboards: dashboards.length, findings: findings.length, generatedAt: new Date().toISOString() }, null, 2));
  return { root, files: n };
}

export interface TreeNode {
  name: string;
  path: string;
  type: "dir" | "file";
  size?: number;
  children?: TreeNode[];
}

export function folderTree(ws: Workspace): TreeNode | null {
  const root = ws.folderPath && fs.existsSync(ws.folderPath) ? ws.folderPath : projectRoot(ws);
  if (!fs.existsSync(root)) return null;
  const walk = (abs: string, rel: string): TreeNode => {
    const st = fs.statSync(abs);
    if (!st.isDirectory()) return { name: path.basename(abs), path: rel, type: "file", size: st.size };
    const kids = fs.readdirSync(abs).sort().map((k) => walk(path.join(abs, k), rel ? `${rel}/${k}` : k));
    kids.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    return { name: path.basename(abs), path: rel, type: "dir", children: kids };
  };
  return walk(root, "");
}

export function folderFile(ws: Workspace, rel: string): string | null {
  const root = ws.folderPath && fs.existsSync(ws.folderPath) ? ws.folderPath : projectRoot(ws);
  const p = path.resolve(root, rel);
  if (!p.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return null;
  return p;
}

export async function folderZip(ws: Workspace): Promise<Buffer | null> {
  const root = ws.folderPath && fs.existsSync(ws.folderPath) ? ws.folderPath : projectRoot(ws);
  if (!fs.existsSync(root)) return null;
  const zip = new JSZip();
  const top = path.basename(root);
  const add = (abs: string, rel: string) => {
    for (const k of fs.readdirSync(abs)) {
      const a = path.join(abs, k);
      if (fs.statSync(a).isDirectory()) add(a, `${rel}/${k}`);
      else zip.file(`${rel}/${k}`, fs.readFileSync(a));
    }
  };
  add(root, top);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
