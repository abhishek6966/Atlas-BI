import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "node:http";
import multer from "multer";
import path from "node:path";
import crypto from "node:crypto";
import type { AiConnection, AiTask, AiUsage, AuditEvent, Dashboard, DataModel, Dataset, Metric, ModelBuild, SourceFile, Workspace } from "@shared/schema";
import { TIME_DIM, distinctValues, runKpi, runQuery } from "@shared/engine";
import { naturalOrder } from "./present/explore";
import { delAskHistory, getAskHistory, listAskHistory, putAskHistory } from "./db";
import { DATA_DIR, audit, del, delSecret, delWorkspace, deleteRows, get, getRows, list, newId, put, putSecret, getSecret } from "./db";
import { limits } from "./config";
import { canSee, ownerFrom } from "./security/session";
import { rateLimit } from "./security/rate";
import { recoverInterrupted } from "./jobs/queue";
import { buildModel, modelRows, suggestMapping, transformDataset } from "./etl";
import { processUpload, refreshDocDataset, updateDocFields, DOC_DATASET_NAME } from "./pipeline";
import { MODEL_TEMPLATES, instantiateTemplate, modelFromDataset } from "./templates";
import { seedDemo, newWorkspace } from "./seed";
import { PROVIDERS, TASKS, appScopeId, appWorkspace, autoAssign, detectProvider, getAssignments, monthUsage, pinAssignment, providerDef, sanitizeKey, testKey } from "./ai";
import { encryptSecret, decryptSecret, keyHint } from "./crypto";
import { ask, askMeta, assistQuestion, generateDashboard, insights, mapWithAi, runPlan, templateDashboard, type AskReply } from "./aiTasks";
import { chartSuggestions } from "./present/chartSelect";
import { widgetQuery } from "@shared/chartSelect";
import { buildDashboardHtml } from "./exportHtml";
import { registerProjectRoutes } from "./projectRoutes";

const upload = multer({ dest: path.join(DATA_DIR, "uploads"), limits: { fileSize: limits().maxUploadMb * 1024 * 1024, files: 20 } });

type WsReq = Request<Record<string, string>> & { ws: Workspace };
const h = (fn: (req: WsReq, res: Response) => any) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    await fn(req as unknown as WsReq, res);
  } catch (e: any) {
    res.status(e.status || 400).json({ message: e?.message || String(e) });
  }
};
const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { status: 404 });

function metricMap(wsId: string) {
  return Object.fromEntries(list<Metric>("metric", wsId).map((m) => [m.id, m]));
}
function latestBuild(wsId: string, modelId: string) {
  return list<ModelBuild>("build", wsId).filter((b) => b.modelId === modelId).pop();
}
function publicConn(c: AiConnection) {
  return c; // AiConnection never contains the key; it lives encrypted in the secrets table.
}

function owner(req: any, res?: any): string {
  return req.ownerId || ownerFrom(req, res);
}

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  recoverInterrupted();
  if (limits().singleUser && process.env.ATLAS_SEED_DEMO !== "0") await seedDemo().catch((e) => console.error("seed failed", e));

  // ---------- Workspaces (tenants) ----------
  app.get("/api/workspaces", h((req, res) => res.json(list<Workspace>("workspace").filter((w) => canSee(w, owner(req, res))))));
  app.post("/api/workspaces", h((req, res) => {
    const b = req.body || {};
    if (!b.name || String(b.name).trim().length < 2) throw new Error("Company name is required.");
    const ws = newWorkspace({ ...b, name: String(b.name).trim() });
    ws.ownerId = owner(req, res);
    put("workspace", ws.id, ws);
    for (const t of (b.templates || ["sales"]) as string[]) {
      if (!MODEL_TEMPLATES[t]) continue;
      const { model, metrics } = instantiateTemplate(ws.id, t);
      put("model", ws.id, model);
      metrics.forEach((m) => put("metric", ws.id, m));
    }
    audit(ws.id, "workspace.created", ws.name);
    res.json(ws);
  }));
  app.post("/api/workspaces/demo", h(async (req, res) => {
    rateLimit(`upload:${owner(req, res)}`, limits().uploadsPerHour);
    const id = owner(req, res);
    for (const w of list<Workspace>("workspace").filter((w) => canSee(w, id) && (w.company || w.name) === "Northwind Trading Co.")) delWorkspace(w.id);
    const ws = await seedDemo(true, id);
    res.json(ws);
  }));

  // Workspace resolver: every /api/ws/:wsId route is tenant-scoped.
  app.use("/api/ws/:wsId", (req, res, next) => {
    const ws = get<Workspace>("workspace", req.params.wsId);
    if (!ws || !canSee(ws, owner(req, res))) return res.status(404).json({ message: "Workspace not found" });
    (req as unknown as WsReq).ws = ws;
    next();
  });
  registerProjectRoutes(app);
  app.patch("/api/ws/:wsId", h((req, res) => {
    const allowed = ["name", "industry", "country", "baseCurrency", "timezone", "locale", "fiscalYearStartMonth", "fxRates", "fxRateType", "aiPolicy", "aiMode", "aiMonthlyTokenBudget"] as const;
    const ws: any = { ...req.ws };
    for (const k of allowed) if (req.body[k] !== undefined) ws[k] = req.body[k];
    if (ws.fxRates) ws.fxRates = Object.fromEntries(Object.entries(ws.fxRates).filter(([k, v]) => /^[A-Z]{3}$/.test(k) && Number(v) > 0).map(([k, v]) => [k, Number(v)]));
    put("workspace", ws.id, ws);
    if (req.body.aiMode && req.body.aiMode !== req.ws.aiMode) autoAssign(ws);
    audit(ws.id, "workspace.updated", Object.keys(req.body).join(", "));
    res.json(ws);
  }));
  app.delete("/api/ws/:wsId", h((req, res) => {
    // Erasure: all docs, rows and encrypted secrets for the tenant are removed (crypto-shredding of keys).
    delWorkspace(req.ws.id);
    res.json({ ok: true });
  }));

  app.get("/api/ws/:wsId/overview", h((req, res) => {
    const id = req.ws.id;
    const sources = list<SourceFile>("source", id);
    const datasets = list<Dataset>("dataset", id);
    const models = list<DataModel>("model", id);
    res.json({
      counts: {
        sources: sources.length,
        documents: sources.filter((s) => s.kind === "document").length,
        needsReview: sources.filter((s) => s.status === "needs_review").length,
        failed: sources.filter((s) => s.status === "failed").length,
        datasets: datasets.length,
        unmapped: datasets.filter((d) => !d.mapping).length,
        models: models.length,
        metrics: list("metric", id).length,
        dashboards: list("dashboard", id).length,
        aiConnections: list("ai_connection", id).length,
        rawRows: datasets.reduce((t, d) => t + d.rowCount, 0),
        modelRows: models.reduce((t, m) => t + modelRows(m.id).length, 0),
      },
      models: models.map((m) => ({ id: m.id, label: m.label, rows: modelRows(m.id).length, build: latestBuild(id, m.id) && { ...latestBuild(id, m.id)!, clusters: undefined, rejects: undefined } })),
      audit: list<AuditEvent>("audit", id).slice(-12).reverse(),
    });
  }));

  // ---------- Sources ----------
  app.get("/api/ws/:wsId/sources", h((req, res) => res.json(list<SourceFile>("source", req.ws.id).map((s) => ({ ...s, text: undefined })).reverse())));
  app.get("/api/ws/:wsId/sources/:id", h((req, res) => {
    const s = get<SourceFile>("source", req.params.id, req.ws.id);
    if (!s) throw notFound("Source");
    res.json(s);
  }));
  app.post("/api/ws/:wsId/sources", upload.array("files", 20), h(async (req, res) => {
    rateLimit(`upload:${owner(req, res)}`, limits().uploadsPerHour);
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) throw new Error("No files received.");
    const out: SourceFile[] = [];
    for (const f of files) out.push(await processUpload(req.ws, f.path, Buffer.from(f.originalname, "latin1").toString("utf8"), f.mimetype));
    res.json(out);
  }));
  app.patch("/api/ws/:wsId/sources/:id/fields", h((req, res) => res.json(updateDocFields(req.ws, req.params.id, req.body.fields || {}))));
  app.delete("/api/ws/:wsId/sources/:id", h((req, res) => {
    const s = get<SourceFile>("source", req.params.id, req.ws.id);
    if (!s) throw notFound("Source");
    for (const dsId of s.datasetIds) {
      const d = get<Dataset>("dataset", dsId, req.ws.id);
      if (d && d.name !== DOC_DATASET_NAME) {
        del("dataset", dsId, req.ws.id);
        deleteRows(dsId);
      }
    }
    del("source", s.id, req.ws.id);
    if (s.kind === "document") refreshDocDataset(req.ws);
    audit(req.ws.id, "source.deleted", s.fileName);
    res.json({ ok: true });
  }));

  // ---------- Datasets / pipelines ----------
  app.get("/api/ws/:wsId/datasets", h((req, res) => res.json(list<Dataset>("dataset", req.ws.id))));
  app.get("/api/ws/:wsId/datasets/:id/rows", h((req, res) => {
    const d = get<Dataset>("dataset", req.params.id, req.ws.id);
    if (!d) throw notFound("Dataset");
    res.json(getRows(d.id).slice(0, Math.min(500, Number(req.query.limit) || 50)));
  }));
  app.post("/api/ws/:wsId/datasets/:id/suggest", h(async (req, res) => {
    const d = get<Dataset>("dataset", req.params.id, req.ws.id);
    const m = get<DataModel>("model", req.body.modelId, req.ws.id);
    if (!d || !m) throw notFound("Dataset or model");
    if (req.body.useAi) return res.json(await mapWithAi(req.ws, d, m));
    res.json({ mapping: suggestMapping(d, m), via: "rules" });
  }));
  app.put("/api/ws/:wsId/datasets/:id/mapping", h((req, res) => {
    const d = get<Dataset>("dataset", req.params.id, req.ws.id);
    if (!d) throw notFound("Dataset");
    d.mapping = req.body.mapping || undefined;
    if (d.mapping) d.mapping.suggestedBy = "user";
    put("dataset", req.ws.id, d);
    audit(req.ws.id, "pipeline.mapping_saved", `${d.name} → ${d.mapping?.modelId || "unmapped"}`);
    res.json(d);
  }));
  app.post("/api/ws/:wsId/datasets/:id/preview", h((req, res) => {
    const d = get<Dataset>("dataset", req.params.id, req.ws.id);
    if (!d) throw notFound("Dataset");
    const mapping = req.body.mapping;
    const m = get<DataModel>("model", mapping?.modelId, req.ws.id);
    if (!m) throw notFound("Model");
    const t = transformDataset({ ...d, mapping }, m, req.ws);
    res.json({ rows: t.rows.slice(0, 25), rejects: t.rejects.slice(0, 25), input: t.input, output: t.rows.length, rejected: t.rejects.length });
  }));
  app.post("/api/ws/:wsId/datasets/:id/create-model", h((req, res) => {
    const d = get<Dataset>("dataset", req.params.id, req.ws.id);
    if (!d) throw notFound("Dataset");
    const { model, metrics } = modelFromDataset(req.ws.id, d, String(req.body.label || d.name).slice(0, 60));
    put("model", req.ws.id, model);
    metrics.forEach((x) => put("metric", req.ws.id, x));
    d.mapping = { modelId: model.id, columns: Object.fromEntries(model.fields.map((f, i) => [f.name, { source: d.columns[i].name }])), numberLocale: "auto", dateOrder: "auto", filters: [], suggestedBy: "rules" };
    put("dataset", req.ws.id, d);
    audit(req.ws.id, "model.created", `${model.label} from ${d.name}`);
    res.json(model);
  }));

  // ---------- Models / reconciliation ----------
  app.get("/api/ws/:wsId/model-templates", h((_req, res) => res.json(Object.entries(MODEL_TEMPLATES).map(([k, t]) => ({ key: k, label: t.label, description: t.description, fields: t.fields.length })))));
  app.get("/api/ws/:wsId/models", h((req, res) => res.json(list<DataModel>("model", req.ws.id).map((m) => ({ ...m, rowCount: modelRows(m.id).length, latestBuild: latestBuild(req.ws.id, m.id) })))));
  app.post("/api/ws/:wsId/models", h((req, res) => {
    if (!MODEL_TEMPLATES[req.body.template]) throw new Error("Unknown template");
    const { model, metrics } = instantiateTemplate(req.ws.id, req.body.template);
    put("model", req.ws.id, model);
    metrics.forEach((m) => put("metric", req.ws.id, m));
    audit(req.ws.id, "model.created", model.label);
    res.json(model);
  }));
  app.put("/api/ws/:wsId/models/:id", h((req, res) => {
    const m = get<DataModel>("model", req.params.id, req.ws.id);
    if (!m) throw notFound("Model");
    const next: DataModel = { ...m, ...req.body, id: m.id, workspaceId: m.workspaceId };
    put("model", req.ws.id, next);
    audit(req.ws.id, "model.updated", next.label);
    res.json(next);
  }));
  app.delete("/api/ws/:wsId/models/:id", h((req, res) => {
    const m = get<DataModel>("model", req.params.id, req.ws.id);
    if (!m) throw notFound("Model");
    del("model", m.id, req.ws.id);
    deleteRows(`model:${m.id}`);
    for (const x of list<Metric>("metric", req.ws.id).filter((x) => x.modelId === m.id)) del("metric", x.id, req.ws.id);
    for (const d of list<Dataset>("dataset", req.ws.id).filter((d) => d.mapping?.modelId === m.id)) put("dataset", req.ws.id, { ...d, mapping: undefined });
    audit(req.ws.id, "model.deleted", m.label);
    res.json({ ok: true });
  }));
  app.post("/api/ws/:wsId/models/:id/build", h((req, res) => {
    const m = get<DataModel>("model", req.params.id, req.ws.id);
    if (!m) throw notFound("Model");
    res.json(buildModel(m, req.ws, !!req.body.force));
  }));
  app.post("/api/ws/:wsId/build-all", h((req, res) => res.json(list<DataModel>("model", req.ws.id).map((m) => buildModel(m, req.ws, !!req.body.force)))));
  app.get("/api/ws/:wsId/models/:id/builds", h((req, res) => res.json(list<ModelBuild>("build", req.ws.id).filter((b) => b.modelId === req.params.id).reverse().slice(0, 20))));
  app.get("/api/ws/:wsId/models/:id/rows", h((req, res) => {
    const rows = modelRows(req.params.id);
    const q = String(req.query.q || "").toLowerCase();
    const filtered = q ? rows.filter((r) => Object.values(r).some((v) => String(v ?? "").toLowerCase().includes(q))) : rows;
    res.json({ total: filtered.length, rows: filtered.slice(0, Math.min(500, Number(req.query.limit) || 100)) });
  }));
  app.post("/api/ws/:wsId/models/:id/entity-split", h((req, res) => {
    const key = `entity_overrides:${req.params.id}:${req.body.field}`;
    const ov = get<any>("entity_overrides", key) || { id: key, split: [], merges: [] };
    if (req.body.value) ov.split = Array.from(new Set([...ov.split, req.body.value]));
    if (req.body.unsplit) ov.split = ov.split.filter((v: string) => v !== req.body.unsplit);
    put("entity_overrides", req.ws.id, ov);
    audit(req.ws.id, "mdm.override", `${req.body.field}: keep "${req.body.value || req.body.unsplit}" separate`);
    const m = get<DataModel>("model", req.params.id, req.ws.id)!;
    res.json(buildModel(m, req.ws, true));
  }));

  // ---------- Semantic layer ----------
  app.get("/api/ws/:wsId/metrics", h((req, res) => res.json(list<Metric>("metric", req.ws.id))));
  app.post("/api/ws/:wsId/metrics", h((req, res) => {
    const b = req.body;
    if (!b.modelId || !b.label) throw new Error("Model and label are required.");
    const m: Metric = { id: newId("met"), workspaceId: req.ws.id, modelId: b.modelId, name: String(b.name || b.label).toLowerCase().replace(/[^a-z0-9]+/g, "_"), label: b.label, type: b.type || "simple", agg: b.agg, field: b.field || undefined, filters: b.filters || [], numerator: b.numerator, denominator: b.denominator, format: b.format || "number", certified: !!b.certified, description: b.description || "", additivity: b.agg === "last" ? "semi_additive" : b.type === "ratio" || b.agg === "count_distinct" || b.agg === "avg" ? "non_additive" : "additive", version: 1 };
    put("metric", req.ws.id, m);
    audit(req.ws.id, "metric.created", m.label);
    res.json(m);
  }));
  app.put("/api/ws/:wsId/metrics/:id", h((req, res) => {
    const m = get<Metric>("metric", req.params.id, req.ws.id);
    if (!m) throw notFound("Metric");
    const definitional = ["agg", "field", "filters", "numerator", "denominator", "type"].some((k) => req.body[k] !== undefined && JSON.stringify(req.body[k]) !== JSON.stringify((m as any)[k]));
    const next = { ...m, ...req.body, id: m.id, workspaceId: m.workspaceId, version: m.version + (definitional ? 1 : 0) };
    put("metric", req.ws.id, next);
    audit(req.ws.id, "metric.updated", `${next.label} v${next.version}`);
    res.json(next);
  }));
  app.delete("/api/ws/:wsId/metrics/:id", h((req, res) => {
    const used = list<Dashboard>("dashboard", req.ws.id).filter((d) => d.widgets.some((w) => w.metrics.includes(req.params.id)));
    if (used.length && !req.query.force) throw new Error(`Metric is used by: ${used.map((d) => d.name).join(", ")}. Remove it from those dashboards first.`);
    del("metric", req.params.id, req.ws.id);
    res.json({ ok: true });
  }));

  // ---------- Query ----------
  app.post("/api/ws/:wsId/query", h((req, res) => {
    const spec = req.body;
    const m = get<DataModel>("model", spec.modelId, req.ws.id);
    if (!m) throw notFound("Model");
    res.json(runQuery(modelRows(m.id), m, metricMap(req.ws.id), spec));
  }));
  // Chart recommendation for the widget editor: ranked types for the chosen fields.
  app.post("/api/ws/:wsId/chart-suggest", h((req, res) => {
    const w = req.body?.widget;
    const m = w && get<DataModel>("model", String(w.modelId), req.ws.id);
    if (!m) throw notFound("Model");
    const metrics = list<Metric>("metric", req.ws.id).filter((x) => x.modelId === m.id);
    const widget = { ...w, metrics: (Array.isArray(w.metrics) ? w.metrics : []).filter((id: string) => metrics.some((x) => x.id === id)) };
    if (!widget.metrics.length) return res.json({ suggestions: [], current: {} });
    res.json(chartSuggestions(m, modelRows(m.id), metrics, widget));
  }));
  // Many widget queries in one request (the PDF report renders every chart at once
  // and would otherwise trip the per-minute API limit). Same engine as /query and /kpi.
  app.post("/api/ws/:wsId/batch", h((req, res) => {
    const items: { kind: "query" | "kpi"; body: any }[] = Array.isArray(req.body?.items) ? req.body.items.slice(0, 400) : [];
    const metricsById = metricMap(req.ws.id);
    const rowsCache = new Map<string, any[]>();
    res.json(items.map((it) => {
      try {
        const b = it?.body || {};
        const m = get<DataModel>("model", String(b.modelId), req.ws.id);
        if (!m) return { error: "Model not found" };
        if (!rowsCache.has(m.id)) rowsCache.set(m.id, modelRows(m.id));
        const rows = rowsCache.get(m.id)!;
        return { data: it.kind === "kpi" ? runKpi(rows, m, metricsById, b.metricId, b.filters, b.dateRange) : runQuery(rows, m, metricsById, b) };
      } catch (e: any) {
        return { error: String(e?.message || e) };
      }
    }));
  }));
  app.post("/api/ws/:wsId/kpi", h((req, res) => {
    const m = get<DataModel>("model", req.body.modelId, req.ws.id);
    if (!m) throw notFound("Model");
    res.json(runKpi(modelRows(m.id), m, metricMap(req.ws.id), req.body.metricId, req.body.filters, req.body.dateRange));
  }));
  app.get("/api/ws/:wsId/values", h((req, res) => {
    const ids = String(req.query.models || "").split(",").filter(Boolean);
    const field = String(req.query.field || "");
    const vals = new Set<string>();
    for (const id of ids) for (const v of distinctValues(modelRows(id), field, 5000)) vals.add(v);
    const sorted = Array.from(vals).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
    // Stages list in pipeline order (Lead → … → Closed), everything else A–Z.
    const m0 = ids.length ? get<DataModel>("model", ids[0], req.ws.id) : undefined;
    const rows0 = m0 ? modelRows(m0.id) : [];
    const counts = new Map<string, number>();
    for (const r of rows0) if (r[field] != null) counts.set(String(r[field]), (counts.get(String(r[field])) || 0) + 1);
    const prob = m0?.fields.find((f) => /prob|likelihood|confidence/i.test(f.name) && f.type !== "string")?.name;
    const flabel = m0?.fields.find((f) => f.name === field)?.label || "";
    const staged = /stage|status|phase|outcome|step|state|pipeline|funnel|result/i.test(`${field} ${flabel}`) && naturalOrder(sorted.map((value) => ({ value, n: counts.get(value) || 0 })), field, rows0, prob);
    res.json(staged ? [...staged, ...sorted.filter((v) => !staged.includes(v))] : sorted);
  }));
  /** The JSON the Ask page shows for one answer (the shape it has always had). */
  const askPayload = (ws: Workspace, a: AskReply) => {
    if (a.answer) {
      const { answer, ...head } = a;
      return { ...head, ...answer, spec: answer.spec, via: a.via, note: a.note, title: a.title, explanation: a.explanation };
    }
    if (a.chart === "text") return { ...a, result: null, kpi: null };
    const m = get<DataModel>("model", a.spec.modelId, ws.id)!;
    const mm = metricMap(ws.id);
    const result = a.chart === "kpi" ? null : runQuery(modelRows(m.id), m, mm, a.spec);
    const kpi = a.chart === "kpi" ? runKpi(modelRows(m.id), m, mm, a.spec.metrics[0], a.spec.filters, a.spec.dateRange) : null;
    return { ...a, result, kpi };
  };
  /** Save (or update) an answer in the project's question history. */
  const remember = (ws: Workspace, question: string, payload: any, opts: { id?: string; manual?: boolean } = {}) => {
    const prev = opts.id ? getAskHistory(opts.id, ws.id) : undefined;
    const now = new Date().toISOString();
    const e = putAskHistory({
      id: prev?.id || newId("ask"), workspaceId: ws.id, question: question.slice(0, 500), at: prev?.at || now, updatedAt: prev ? now : undefined,
      answer: { ...payload, manual: opts.manual ?? prev?.answer?.manual ?? false },
    });
    return { ...e.answer, historyId: e.id, savedAt: e.at, updatedAt: e.updatedAt };
  };
  app.post("/api/ws/:wsId/ask", h(async (req, res) => {
    rateLimit(`ai:${owner(req, res)}`, limits().aiPerHour);
    const q = String(req.body.question || "").trim();
    if (q.length < 3) throw new Error("Type a question.");
    const payload = askPayload(req.ws, await ask(req.ws, q.slice(0, 500)));
    if (req.body.save === false) return res.json(payload);
    res.json(remember(req.ws, q, payload));
  }));
  // Saved questions: list (light), open one (full answer, no re-asking), delete, re-run on current data.
  app.get("/api/ws/:wsId/ask/history", h((req, res) => res.json(listAskHistory(req.ws.id).map((e) => ({
    id: e.id, question: e.question, at: e.at, updatedAt: e.updatedAt, title: e.answer?.title, chart: e.answer?.chart, manual: !!e.answer?.manual,
    kpi: e.answer?.kpi && e.answer.kpi.value != null ? { value: e.answer.kpi.value, format: e.answer.kpi.format } : undefined,
  })))));
  app.get("/api/ws/:wsId/ask/history/:id", h((req, res) => {
    const e = getAskHistory(req.params.id, req.ws.id);
    if (!e) throw notFound("Saved question");
    res.json({ ...e.answer, historyId: e.id, savedAt: e.at, updatedAt: e.updatedAt, question: e.question });
  }));
  app.delete("/api/ws/:wsId/ask/history/:id", h((req, res) => { delAskHistory(req.params.id, req.ws.id); res.json({ ok: true }); }));
  app.delete("/api/ws/:wsId/ask/history", h((req, res) => { for (const e of listAskHistory(req.ws.id)) delAskHistory(e.id, req.ws.id); res.json({ ok: true }); }));
  app.post("/api/ws/:wsId/ask/history/:id/rerun", h(async (req, res) => {
    const e = getAskHistory(req.params.id, req.ws.id);
    if (!e) throw notFound("Saved question");
    let reply: AskReply;
    if (e.answer?.manual && e.answer?.plan) reply = runPlan(req.ws, e.answer.plan);
    else {
      rateLimit(`ai:${owner(req, res)}`, limits().aiPerHour);
      reply = await ask(req.ws, e.question);
    }
    res.json({ ...remember(req.ws, e.question, askPayload(req.ws, reply), { id: e.id }), question: e.question });
  }));
  // "Edit & run query": execute an edited plan deterministically and keep it in history.
  app.post("/api/ws/:wsId/ask/run", h((req, res) => {
    const plan = req.body?.plan;
    if (!plan || typeof plan !== "object") throw new Error("Send a query plan to run.");
    const payload = askPayload(req.ws, runPlan(req.ws, plan));
    const question = String(req.body.question || (payload as any).title || "Custom query").trim();
    res.json({ ...remember(req.ws, question, payload, { id: req.body.historyId ? String(req.body.historyId) : undefined, manual: true }), question });
  }));
  // Live suggestions and the query editor's field lists, from the project's real data.
  app.get("/api/ws/:wsId/ask/meta", h((req, res) => res.json(askMeta(req.ws))));
  app.post("/api/ws/:wsId/ask/assist", h(async (req, res) => {
    const text = String(req.body?.text || "").trim().slice(0, 500);
    if (text.length < 2) throw new Error("Type what you want to check.");
    rateLimit(`ai:${owner(req, res)}`, limits().aiPerHour);
    res.json(await assistQuestion(req.ws, text));
  }));

  // Dashboards list: a few real headline numbers and the first chart's top values per card.
  app.get("/api/ws/:wsId/dashboards/previews", h((req, res) => {
    const mm = metricMap(req.ws.id);
    const out: Record<string, any> = {};
    for (const d of list<Dashboard>("dashboard", req.ws.id)) {
      const kpis: any[] = [];
      let bars: { label: string; value: number }[] = [];
      let barMetric = "";
      let barTitle = "";
      let barTime = false;
      for (const w of d.widgets || []) {
        try {
          const m = w.modelId ? get<DataModel>("model", w.modelId, req.ws.id) : undefined;
          if (!m) continue;
          if ((w.type === "kpi" || w.type === "gauge") && kpis.length < 3 && w.metrics?.[0] && mm[w.metrics[0]]) {
            const k = runKpi(modelRows(m.id), m, mm, w.metrics[0], w.filters, undefined);
            if (k.value != null) kpis.push({ label: w.title || mm[w.metrics[0]].label, value: k.value, format: mm[w.metrics[0]].format, delta: k.delta });
          } else if (!bars.length && w.type !== "table" && w.metrics?.[0] && mm[w.metrics[0]] && w.dimension) {
            const spec: any = { ...widgetQuery(w), modelId: m.id, filters: w.filters };
            spec.limit = Math.min(spec.limit || 8, 8);
            const r = runQuery(modelRows(m.id), m, mm, spec);
            const dim = r.columns.find((c) => c.kind !== "metric")?.name;
            const met = r.columns.find((c) => c.kind === "metric")?.name;
            if (dim && met) {
              bars = r.rows.slice(0, 8).map((row) => ({ label: String(row[dim] ?? "—"), value: Number(row[met]) || 0 }));
              barMetric = met;
              barTitle = w.title || "";
              barTime = w.dimension === TIME_DIM;
            }
          }
        } catch { /* a broken widget never breaks the list */ }
        if (kpis.length >= 3 && bars.length) break;
      }
      out[d.id] = {
        kpis, bars, barTitle, time: barTime || undefined,
        format: barMetric && mm[barMetric] ? mm[barMetric].format : undefined,
        titles: (d.widgets || []).filter((w) => w.title).slice(0, 4).map((w) => w.title),
      };
    }
    res.json(out);
  }));

  // ---------- Dashboards ----------
  app.get("/api/ws/:wsId/dashboards", h((req, res) => res.json(list<Dashboard>("dashboard", req.ws.id))));
  app.get("/api/ws/:wsId/dashboards/:id", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    res.json(d);
  }));
  app.post("/api/ws/:wsId/dashboards", h(async (req, res) => {
    const b = req.body || {};
    let d: Dashboard;
    let via = "user";
    let note: string | undefined;
    if (b.prompt) {
      const g = await generateDashboard(req.ws, String(b.prompt).slice(0, 500));
      d = g.dashboard;
      via = g.via;
      note = g.note;
    } else if (b.modelId) {
      const m = get<DataModel>("model", b.modelId, req.ws.id);
      if (!m) throw notFound("Model");
      d = templateDashboard(req.ws, m, list<Metric>("metric", req.ws.id), b.name);
    } else {
      d = { id: newId("dash"), workspaceId: req.ws.id, name: b.name || "Untitled dashboard", description: "", filters: [], widgets: [], updatedAt: new Date().toISOString(), createdBy: "user" };
    }
    put("dashboard", req.ws.id, d);
    audit(req.ws.id, "dashboard.created", `${d.name} (${via})`);
    res.json({ dashboard: d, via, note });
  }));
  app.put("/api/ws/:wsId/dashboards/:id", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    const next: Dashboard = { ...d, ...req.body, id: d.id, workspaceId: d.workspaceId, shareToken: d.shareToken, key: d.key, edited: d.key ? true : d.edited, updatedAt: new Date().toISOString() };
    put("dashboard", req.ws.id, next);
    res.json(next);
  }));
  app.delete("/api/ws/:wsId/dashboards/:id", h((req, res) => {
    del("dashboard", req.params.id, req.ws.id);
    res.json({ ok: true });
  }));
  app.post("/api/ws/:wsId/dashboards/:id/duplicate", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    const copy: Dashboard = { ...d, id: newId("dash"), name: `${d.name} (copy)`, shareToken: undefined, widgets: d.widgets.map((w) => ({ ...w, id: newId("w") })), updatedAt: new Date().toISOString() };
    put("dashboard", req.ws.id, copy);
    res.json(copy);
  }));
  app.get("/api/ws/:wsId/dashboards/:id/export", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    const html = buildDashboardHtml(req.ws, d, { expiresDays: Number(req.query.expiresDays) || undefined });
    const fname = `${d.name.replace(/[^\w\- ]+/g, "").trim() || "dashboard"}.html`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    audit(req.ws.id, "dashboard.exported", `${d.name} (${Math.round(html.length / 1024)} KB)`);
    res.send(html);
  }));
  app.post("/api/ws/:wsId/dashboards/:id/share", h((req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    d.shareToken = req.body.revoke ? undefined : crypto.randomBytes(18).toString("base64url");
    put("dashboard", req.ws.id, d);
    audit(req.ws.id, req.body.revoke ? "dashboard.unshared" : "dashboard.shared", d.name);
    res.json(d);
  }));
  app.post("/api/ws/:wsId/dashboards/:id/insights", h(async (req, res) => {
    const d = get<Dashboard>("dashboard", req.params.id, req.ws.id);
    if (!d) throw notFound("Dashboard");
    res.json(await insights(req.ws, d));
  }));
  // Public, read-only link. Token is unguessable and revocable.
  app.get("/api/share/:token", (req, res) => {
    const tok = req.params.token;
    for (const ws of list<Workspace>("workspace")) {
      const d = list<Dashboard>("dashboard", ws.id).find((x) => x.shareToken && x.shareToken === tok);
      if (d) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.send(buildDashboardHtml(ws, d));
      }
    }
    res.status(404).send("This shared dashboard link is invalid or was revoked.");
  });

  // ---------- AI Provider Hub ----------
  // The same handlers serve a project (/api/ws/:wsId/ai) and the app-wide settings (/api/app/ai).
  app.use("/api/app/ai", (req, res, next) => {
    (req as unknown as WsReq).ws = appWorkspace(owner(req, res));
    next();
  });
  for (const base of ["/api/ws/:wsId/ai", "/api/app/ai"]) {
  app.get(base, h((req, res) => {
    const usage = list<AiUsage>("ai_usage", req.ws.id);
    res.json({
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, prefixes: p.prefixes, docs: p.docs, needsBaseUrl: !!p.needsBaseUrl, needsRegion: !!p.needsRegion, keyOptional: !!p.keyOptional, region: p.region })),
      tasks: TASKS,
      scope: base === "/api/app/ai" ? "app" : "project",
      inherited: base !== "/api/app/ai" && !list("ai_connection", req.ws.id).length && list("ai_connection", appScopeId(req.ws.ownerId)).length > 0,
      appConnections: base === "/api/app/ai" ? [] : list<AiConnection>("ai_connection", appScopeId(req.ws.ownerId)).map(publicConn),
      connections: list<AiConnection>("ai_connection", req.ws.id).map(publicConn),
      assignments: getAssignments(req.ws),
      usage: { monthTokens: monthUsage(req.ws.id), budget: req.ws.aiMonthlyTokenBudget, calls: usage.length, failures: usage.filter((u) => !u.ok).length, recent: usage.slice(-15).reverse() },
    });
  }));
  app.post(`${base}/detect`, h((req, res) => res.json(detectProvider(String(req.body.key || "")))));
  app.post(`${base}/test`, h(async (req, res) => {
    rateLimit(`ai:${owner(req, res)}`, limits().aiPerHour);
    // Dry-run test without saving.
    const key = sanitizeKey(String(req.body.key || ""));
    const r = await testKey(String(req.body.providerId), key, { baseUrl: req.body.baseUrl, region: req.body.region, verifyGeneration: !!req.body.verifyGeneration });
    res.json({ ...r, models: r.models.slice(0, 200) });
  }));
  app.post(`${base}/connections`, h(async (req, res) => {
    const key = sanitizeKey(String(req.body.key || ""));
    const p = providerDef(String(req.body.providerId));
    if (!p) throw new Error("Choose a provider.");
    const r = await testKey(p.id, key, { baseUrl: req.body.baseUrl, region: req.body.region, verifyGeneration: !!req.body.verifyGeneration });
    if (!r.ok) return res.status(422).json({ message: r.message, status: r.status });
    const conn: AiConnection = {
      id: newId("aic"),
      workspaceId: req.ws.id,
      providerId: p.id,
      providerName: p.name,
      label: String(req.body.label || p.name).slice(0, 60),
      keyHint: keyHint(key),
      baseUrl: req.body.baseUrl || undefined,
      region: req.body.region || undefined,
      status: r.status,
      lastTestedAt: new Date().toISOString(),
      lastTestMessage: r.message,
      generationVerified: r.generationVerified,
      models: r.models,
      createdAt: new Date().toISOString(),
    };
    putSecret(conn.id, req.ws.id, encryptSecret(key, `${req.ws.id}:${conn.id}`));
    put("ai_connection", req.ws.id, conn);
    audit(req.ws.id, "ai.connected", `${p.name} (${conn.keyHint}), ${r.models.length} models`);
    const assignments = autoAssign(req.ws);
    res.json({ connection: conn, assignments });
  }));
  app.post(`${base}/connections/:id/test`, h(async (req, res) => {
    const conn = get<AiConnection>("ai_connection", req.params.id, req.ws.id);
    if (!conn) throw notFound("Connection");
    const blob = getSecret(conn.id, req.ws.id);
    const key = blob ? decryptSecret(blob, `${req.ws.id}:${conn.id}`) : "";
    const r = await testKey(conn.providerId, key, { baseUrl: conn.baseUrl, region: conn.region, verifyGeneration: !!req.body.verifyGeneration });
    const before = new Set(conn.models.map((m) => m.id));
    const after = new Set(r.models.map((m) => m.id));
    conn.status = r.ok ? "active" : r.status;
    conn.lastTestedAt = new Date().toISOString();
    conn.lastTestMessage = r.message;
    if (r.ok) {
      // Models that disappeared are kept but flagged so assignments move off them.
      const gone = conn.models.filter((m) => !after.has(m.id)).map((m) => ({ ...m, deprecated: true }));
      conn.models = [...r.models, ...gone];
      conn.generationVerified = conn.generationVerified || r.generationVerified;
    }
    put("ai_connection", req.ws.id, conn);
    const assignments = autoAssign(req.ws);
    res.json({ connection: conn, assignments, added: Array.from(after).filter((x) => !before.has(x)), removed: Array.from(before).filter((x) => !after.has(x)) });
  }));
  app.delete(`${base}/connections/:id`, h((req, res) => {
    del("ai_connection", req.params.id, req.ws.id);
    delSecret(req.params.id, req.ws.id); // crypto-shred: the ciphertext and its wrapped data key are gone
    audit(req.ws.id, "ai.disconnected", req.params.id);
    res.json({ assignments: autoAssign(req.ws) });
  }));
  app.post(`${base}/assignments`, h((req, res) => res.json(pinAssignment(req.ws, req.body.task as AiTask, req.body.connectionId || null, req.body.modelId || null))));
  app.post(`${base}/reassign`, h((req, res) => res.json(autoAssign(req.ws))));
  }

  app.get("/api/ws/:wsId/audit", h((req, res) => res.json(list<AuditEvent>("audit", req.ws.id).slice(-200).reverse())));

  return httpServer;
}
