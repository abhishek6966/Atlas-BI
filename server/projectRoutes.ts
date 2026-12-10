// Project-level API: the simple flow (upload → Start analysis → results).
import type { Express, Request, Response, NextFunction } from "express";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import type { AiConnection, Dashboard, DataLink, DataModel, Dataset, Finding, Metric, SourceFile, Workspace } from "@shared/schema";
import { TIME_DIM } from "@shared/engine";
import { DATA_DIR, audit, delWorkspace, get, getSecret, list, newId, put, putSecret } from "./db";
import { modelRows } from "./etl";
import { autoAssign } from "./ai";
import { newWorkspace } from "./seed";
import { isAnalyzing, methodLabel, STEPS, type PendingFile } from "./autopilot";
import { enqueueAnalysis } from "./jobs/queue";
import { limits } from "./config";
import { canSee, ownerFrom } from "./security/session";
import { rateLimit } from "./security/rate";
import { sourcesOf } from "./findings";
import { folderFile, folderTree, folderZip, projectRoot } from "./folder";
import { findingsForDashboard } from "./findings";

const upload = multer({ dest: path.join(DATA_DIR, "uploads"), limits: { fileSize: limits().maxUploadMb * 1024 * 1024, files: 60 } });
const h = (fn: (req: any, res: Response) => any) => async (req: Request, res: Response, _next: NextFunction) => {
  try {
    await fn(req, res);
  } catch (e: any) {
    res.status(e.status || 400).json({ message: e?.message || String(e) });
  }
};
const fixName = (s: string) => Buffer.from(s, "latin1").toString("utf8");

function filesFrom(req: any): PendingFile[] {
  const files = (req.files as Express.Multer.File[]) || [];
  let hints: Record<string, string> = {};
  try { hints = JSON.parse(req.body?.hints || "{}"); } catch { hints = {}; }
  return files.map((f, i) => {
    const name = fixName(f.originalname);
    return { path: f.path, name, mime: f.mimetype, hint: hints[String(i)] ?? hints[name] ?? "" };
  });
}

/** Re-use the BYOK AI connections from the company's latest project so keys are entered once. */
function inheritAi(ws: Workspace, from?: Workspace) {
  if (!from) return;
  for (const c of list<AiConnection>("ai_connection", from.id)) {
    const secret = getSecret(c.id, from.id);
    if (!secret) continue;
    const id = newId("aic");
    put("ai_connection", ws.id, { ...c, id, workspaceId: ws.id });
    putSecret(id, ws.id, secret);
  }
  if (list("ai_connection", ws.id).length) autoAssign(ws);
}

export function projectSummary(ws: Workspace) {
  const findings = list<Finding>("finding", ws.id);
  return {
    id: ws.id,
    name: ws.name,
    title: ws.title,
    company: ws.company || ws.name,
    goal: ws.goal,
    status: ws.status || "ready",
    summary: ws.summary,
    areas: ws.areas || [],
    period: ws.period,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt || ws.createdAt,
    progress: ws.analysis?.progress ?? 1,
    counts: {
      documents: list("source", ws.id).length,
      dashboards: list("dashboard", ws.id).length,
      risks: findings.filter((f) => f.severity === "risk").length,
      watch: findings.filter((f) => f.severity === "watch").length,
    },
  };
}

function owner(req: any, res?: any): string {
  return req.ownerId || ownerFrom(req, res);
}

export function registerProjectRoutes(app: Express) {
  app.get("/api/projects", h((req, res) => {
    res.json(list<Workspace>("workspace").filter((w) => canSee(w, owner(req, res))).map(projectSummary).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
  }));

  app.post("/api/projects", upload.array("files", 60), h(async (req, res) => {
    const b = req.body || {};
    const company = String(b.company || "").trim();
    if (company.length < 2) throw new Error("Please enter the company name.");
    rateLimit(`upload:${owner(req, res)}`, limits().uploadsPerHour);
    const files = filesFrom(req);
    const id = owner(req, res);
    const from = b.copyFrom ? get<Workspace>("workspace", String(b.copyFrom)) : undefined;
    if (from && !canSee(from, id)) throw Object.assign(new Error("Project not found"), { status: 404 });
    if (!files.length && !from) throw new Error("Add at least one document.");
    const sibling = from || list<Workspace>("workspace").filter((w) => canSee(w, id) && (w.company || w.name) === company).sort((a, b) => ((a.updatedAt || a.createdAt) < (b.updatedAt || b.createdAt) ? 1 : -1))[0];
    const ws = newWorkspace({
      name: String(b.name || "").trim(),
      baseCurrency: String(b.currency || sibling?.baseCurrency || "USD").toUpperCase(),
      fxRates: sibling?.fxRates || { EUR: 1.08, GBP: 1.27, CAD: 0.73, AUD: 0.66, INR: 0.012, JPY: 0.0067, CHF: 1.13 },
      timezone: sibling?.timezone || "UTC",
      country: sibling?.country,
      industry: sibling?.industry,
    });
    ws.company = company;
    ws.ownerId = id;
    if (String(b.name || "").trim()) (ws as any).titleLocked = true;
    ws.goal = String(b.goal || "").trim() || undefined;
    ws.status = "analyzing";
    ws.copiedFrom = from?.id;
    put("workspace", ws.id, ws);
    inheritAi(ws, sibling);
    // "Copy documents from a previous project" re-reads the stored originals.
    if (from) {
      for (const s of list<SourceFile>("source", from.id)) {
        if (!s.storedPath || !fs.existsSync(s.storedPath)) continue;
        const tmp = path.join(DATA_DIR, "uploads", `${newId("cp")}_${path.basename(s.storedPath)}`);
        fs.copyFileSync(s.storedPath, tmp);
        files.push({ path: tmp, name: s.fileName, mime: s.mimeType, hint: s.userHint });
      }
    }
    audit(ws.id, "project.created", `${company}: ${files.length} document(s)`);
    enqueueAnalysis(ws.id, files);
    res.json(projectSummary(get<Workspace>("workspace", ws.id)!));
  }));

  app.delete("/api/projects/:id", h((req, res) => {
    const ws = get<Workspace>("workspace", req.params.id);
    if (!ws || !canSee(ws, owner(req, res))) throw Object.assign(new Error("Project not found"), { status: 404 });
    if (isAnalyzing(ws.id)) throw new Error("Wait for the analysis to finish before deleting.");
    const rel = ws.folderPath || projectRoot(ws);
    const root = path.isAbsolute(rel) ? rel : path.join(DATA_DIR, rel);
    delWorkspace(ws.id);
    fs.rmSync(path.join(DATA_DIR, "files", ws.id), { recursive: true, force: true });
    if (root.startsWith(path.join(DATA_DIR, "projects"))) fs.rmSync(root, { recursive: true, force: true });
    res.json({ ok: true });
  }));

  app.get("/api/analysis-steps", (_req, res) => res.json(STEPS));

  // ---- inside a project (the /api/ws/:wsId resolver has already loaded req.ws)
  app.post("/api/ws/:wsId/documents", upload.array("files", 60), h(async (req, res) => {
    rateLimit(`upload:${owner(req, res)}`, limits().uploadsPerHour);
    const files = filesFrom(req);
    if (!files.length) throw new Error("Add at least one document.");
    if (isAnalyzing(req.ws.id)) throw new Error("An analysis is already running.");
    enqueueAnalysis(req.ws.id, files);
    res.json({ ok: true });
  }));
  app.post("/api/ws/:wsId/analyze", h(async (req, res) => {
    if (isAnalyzing(req.ws.id)) throw new Error("An analysis is already running.");
    enqueueAnalysis(req.ws.id, []);
    res.json({ ok: true });
  }));
  app.patch("/api/ws/:wsId/project", h((req, res) => {
    const ws: Workspace = { ...req.ws };
    if (typeof req.body.name === "string" && req.body.name.trim()) { ws.name = req.body.name.trim().slice(0, 120); ws.title = ws.name; (ws as any).titleLocked = true; }
    if (typeof req.body.goal === "string") ws.goal = req.body.goal.trim() || undefined;
    if (typeof req.body.company === "string" && req.body.company.trim()) ws.company = req.body.company.trim();
    put("workspace", ws.id, ws);
    res.json(ws);
  }));

  app.get("/api/ws/:wsId/project", h((req, res) => {
    const ws: Workspace = req.ws;
    const sources = list<SourceFile>("source", ws.id);
    const datasets = list<Dataset>("dataset", ws.id);
    const models = list<DataModel>("model", ws.id);
    const metrics = list<Metric>("metric", ws.id);
    const dashboards = list<Dashboard>("dashboard", ws.id).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
    const findings = list<Finding>("finding", ws.id).sort((a, b) => a.rank - b.rank);
    const links = list<DataLink>("link", ws.id);
    const siblings = list<Workspace>("workspace").filter((w) => w.id !== ws.id && canSee(w, owner(req, res)) && (w.company || w.name) === (ws.company || ws.name)).map(projectSummary);
    // Headline KPIs: the executive dashboard's KPI widgets.
    const exec = dashboards.find((d) => d.key === "executive");
    res.json({
      project: { ...projectSummary(ws), analysis: ws.analysis, folderPath: ws.folderPath ? path.relative(DATA_DIR, ws.folderPath) : null, questions: ws.questions || [], baseCurrency: ws.baseCurrency, summaryVia: (ws as any).summaryVia },
      documents: sources.map((s) => {
        const own = datasets.filter((d) => d.sourceId === s.id && s.datasetIds.includes(d.id));
        const tables = own.filter((d) => !d.name.startsWith("Document extractions"));
        return {
          id: s.id,
          label: s.label || s.fileName,
          fileName: s.fileName,
          hint: s.userHint,
          method: methodLabel(s.method),
          status: s.status,
          kind: s.kind,
          recognisedAs: s.detected?.label || (tables[0]?.domainLabel ?? "—"),
          confidence: s.detected?.confidence ?? tables[0]?.domainConfidence ?? null,
          reasons: s.detected?.reasons || tables[0]?.domainReasons || [],
          rows: s.kind === "table" ? tables.reduce((a, d) => a + (d.sourceRows || d.rowCount), 0) : null,
          used: s.kind === "table" ? tables.reduce((a, d) => a + (d.stats?.summarized ? (d.sourceRows || d.rowCount) : d.mapping ? d.lastRunStats?.output || 0 : 0), 0) : null,
          ocrConfidence: s.ocrConfidence ?? null,
          decisions: tables.flatMap((d) => d.autoNotes || []),
          warnings: s.warnings,
          extracted: s.kind === "document" ? s.extracted : undefined,
          model: models.find((m) => tables.some((d) => d.mapping?.modelId === m.id))?.label || (s.kind === "document" && s.detected?.domain === "expenses" ? models.find((m) => m.domain === "expenses")?.label : undefined),
        };
      }),
      models: models.map((m) => ({ id: m.id, label: m.label, domain: m.domain, rows: modelRows(m.id).length, fields: m.fields.length, metrics: metrics.filter((x) => x.modelId === m.id).length, sources: sourcesOf(ws, m.id) })),
      dashboards: dashboards.map((d) => ({ id: d.id, name: d.name, description: d.description, area: d.area, key: d.key, widgets: d.widgets.length, edited: !!d.edited, charts: d.widgets.filter((w) => w.type !== "kpi").slice(0, 3).map((w) => w.type) })),
      exec: exec ? { id: exec.id, kpis: exec.widgets.filter((w) => w.type === "kpi").map((w) => ({ modelId: w.modelId, metricId: w.metrics[0], title: w.title })) } : null,
      findings,
      links: links.map((l) => ({ ...l, from: models.find((m) => m.id === l.fromModelId)?.label, to: models.find((m) => m.id === l.toModelId)?.label })),
      siblings,
    });
  }));

  app.get("/api/ws/:wsId/findings", h((req, res) => {
    let f = list<Finding>("finding", req.ws.id).sort((a, b) => a.rank - b.rank);
    if (req.query.dashboard) {
      const d = get<Dashboard>("dashboard", String(req.query.dashboard), req.ws.id);
      if (d) f = findingsForDashboard(req.ws.id, d);
    }
    res.json(f);
  }));

  // Evidence: what every tile on a dashboard shows and where it comes from.
  app.get("/api/ws/:wsId/dashboards/:id/evidence", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw Object.assign(new Error("Dashboard not found"), { status: 404 });
    const models = list<DataModel>("model", req.ws.id);
    const metrics = Object.fromEntries(list<Metric>("metric", req.ws.id).map((m) => [m.id, m]));
    const fieldLabel = (m: DataModel | undefined, f?: string) => (!f ? "" : f === TIME_DIM ? `${m?.fields.find((x) => x.name === m.timeField)?.label || "Date"}` : m?.fields.find((x) => x.name === f)?.label || f);
    res.json(d.widgets.map((w) => {
      const m = models.find((x) => x.id === w.modelId);
      const ms = w.metrics.map((id) => metrics[id]).filter(Boolean);
      const describe = (x: Metric): string => x.type === "ratio" ? `${metrics[x.numerator!]?.label} ÷ ${metrics[x.denominator!]?.label}` : `${x.agg}(${fieldLabel(m, x.field) || "rows"})${x.filters?.length ? ` where ${x.filters.map((f) => `${fieldLabel(m, f.field)} ${f.op} ${Array.isArray(f.value) ? f.value.join("/") : f.value}`).join(" and ")}` : ""}`;
      return {
        widgetId: w.id,
        title: w.title,
        type: w.type,
        reason: w.reason,
        metrics: ms.map((x) => ({ label: x.label, definition: x.description, formula: describe(x) })),
        groupedBy: [w.dimension ? fieldLabel(m, w.dimension) + (w.dimension === TIME_DIM ? ` (${w.timeGrain || "month"})` : "") : "", w.series ? fieldLabel(m, w.series) : ""].filter(Boolean).join(" × ") || "—",
        model: m?.label,
        rows: m ? modelRows(m.id).length : 0,
        sources: m ? sourcesOf(req.ws, m.id) : [],
      };
    }));
  }));

  app.get("/api/ws/:wsId/folder", h((req, res) => res.json({ root: req.ws.folderPath ? path.relative(DATA_DIR, req.ws.folderPath) : null, tree: folderTree(req.ws) })));
  app.get("/api/ws/:wsId/folder/file", h((req, res) => {
    const p = folderFile(req.ws, String(req.query.path || ""));
    if (!p) throw Object.assign(new Error("File not found"), { status: 404 });
    const name = path.basename(p);
    if (req.query.download) res.setHeader("Content-Disposition", `attachment; filename="${name.replace(/"/g, "")}"`);
    res.sendFile(p);
  }));
  app.get("/api/ws/:wsId/folder/zip", h(async (req, res) => {
    const buf = await folderZip(req.ws);
    if (!buf) throw Object.assign(new Error("Folder not ready yet"), { status: 404 });
    const name = `${(req.ws.title || req.ws.name).replace(/[^\w\- ]+/g, "").trim() || "project"}.zip`;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(buf);
  }));
}
