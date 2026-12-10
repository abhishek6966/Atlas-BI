// Autopilot: one click turns a pile of uploaded documents into a governed,
// linked, dashboarded analysis project. Every step is deterministic and
// explainable; each automatic decision is written down as an "assumption"
// the user can see and override in Customize.
import fs from "node:fs";
import path from "node:path";
import type {
  AnalysisRun, AnalysisStep, Dashboard, DataLink, DataModel, Dataset, DatasetMapping, Metric, ModelField, SourceFile, Widget, Workspace,
} from "@shared/schema";
import { distinctValues, TIME_DIM } from "@shared/engine";
import { DATA_DIR, audit, del, get, getRows, list, newId, put, putRows } from "./db";
import { buildModel, entityKey, modelRows, suggestMapping } from "./etl";
import { DOC_DATASET_NAME, processUpload, refreshDocDataset } from "./pipeline";
import { modelFromDataset } from "./templates";
import { profileColumns, ISO_CURRENCIES } from "./parse";
import { DOMAIN, SPEND_DOC_KINDS, allDomains, docKind, type BoardTpl, type DomainDef, type WidgetTpl } from "./domains";
import { profileByKey, profileEntityKind } from "./classify/profiles";
import { generateFindings, projectNarrative } from "./findings";
import { addBriefingFindings, addGenericFindings } from "./analyze/generic";
import { addDeepFindings } from "./analyze/deep";
import { addReconciliation } from "./analyze/reconcile";
import { addDerivedModels, addSegmentFindings } from "./analyze/segments";
import { extractInsights } from "./extract/insights";
import { templateDashboard } from "./aiTasks";
import { writeProjectFolder } from "./folder";
import { RICH_TYPES, designWidgets, fitTemplateWidget, profileModel, contentKey, type ModelProfile } from "./present/chartSelect";

export const STEPS: { key: string; label: string }[] = [
  { key: "read", label: "Reading documents" },
  { key: "understand", label: "Recognizing document types" },
  { key: "pipelines", label: "Building data pipelines" },
  { key: "models", label: "Reconciling into data models" },
  { key: "connect", label: "Connecting documents" },
  { key: "metrics", label: "Metrics & KPIs" },
  { key: "dashboards", label: "Designing dashboards" },
  { key: "findings", label: "Finding insights & risks" },
  { key: "folder", label: "Organizing project folder" },
];

/** Display order of business areas; masters (customers, employees) build first. */
export const AREA_ORDER = ["sales", "customers", "pipeline", "marketing", "expenses", "cash", "employees", "skills", "timesheets", "payroll", "inventory", "briefing"];
const BUILD_ORDER = ["customers", "employees", "sales", "pipeline", "marketing", "expenses", "cash", "timesheets", "payroll", "inventory", "briefing"];

export interface PendingFile {
  path: string;
  name: string;
  mime: string;
  hint?: string;
}

const running = new Set<string>();
export const isAnalyzing = (wsId: string) => running.has(wsId);

const T = TIME_DIM;
const pretty = (s: string) =>
  s.replace(/\.[a-z0-9]+$/i, "").replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());
const safeName = (s: string) => s.replace(/[^\w.\- ()]+/g, "_").slice(0, 120);
const fmtInt = (n: number) => n.toLocaleString("en-US");

// --------------------------------------------------------------------- health
/** A built-in "domain" describing the documents themselves (data health). */
export const HEALTH: DomainDef = {
  key: "data_health",
  label: "Document inventory",
  area: "Data health",
  noun: "document",
  description: "Every uploaded document: how it was read, what it was recognised as, and how many rows made it into the models.",
  keywords: /^$/,
  fields: [
    { name: "document", label: "Document", type: "string", role: "dimension" },
    { name: "file", label: "File name", type: "string", role: "attribute" },
    { name: "area", label: "Recognised as", type: "string", role: "dimension" },
    { name: "method", label: "Read with", type: "string", role: "dimension" },
    { name: "status", label: "Status", type: "string", role: "dimension" },
    { name: "rows_read", label: "Rows read", type: "integer", role: "measure" },
    { name: "rows_used", label: "Rows used", type: "integer", role: "measure" },
    { name: "rows_rejected", label: "Rows rejected", type: "integer", role: "measure" },
    { name: "ocr_confidence", label: "OCR confidence", type: "number", role: "measure" },
    { name: "warnings", label: "Warnings", type: "integer", role: "measure" },
    { name: "uploaded", label: "Uploaded", type: "date", role: "time" },
  ],
  signature: {},
  required: [],
  timeField: "uploaded",
  keyFields: [],
  resolve: [],
  metrics: [
    { name: "documents", label: "Documents", agg: "count", format: "integer", description: "Uploaded documents.", good: "neutral" },
    { name: "rows_read", label: "Rows read", agg: "sum", field: "rows_read", format: "integer", description: "Rows (or pages, for documents) read from every file.", good: "neutral" },
    { name: "rows_used", label: "Rows used", agg: "sum", field: "rows_used", format: "integer", description: "Rows that passed validation and feed a data model.", good: "up" },
    { name: "rows_rejected", label: "Rows rejected", agg: "sum", field: "rows_rejected", format: "integer", description: "Rows that failed validation (unreadable date, number or missing required value).", good: "down" },
    { name: "use_rate", label: "Data used", type: "ratio", num: "rows_used", den: "rows_read", format: "percent", description: "Rows used ÷ rows read.", good: "up", additivity: "non_additive" },
    { name: "avg_ocr", label: "Avg OCR confidence", agg: "avg", field: "ocr_confidence", format: "percent", description: "Average OCR engine confidence for scanned and photographed documents.", good: "up", additivity: "non_additive" },
    { name: "warnings", label: "Warnings", agg: "sum", field: "warnings", format: "integer", description: "Warnings raised while reading the files.", good: "down" },
  ],
  primary: "documents",
  headline: [],
  entityFields: [],
  dashboards: [
    {
      key: "data_health", name: "Data health & sources", description: "What was read from each document, how, and how much of it is used.", needs: [],
      widgets: [
        { type: "kpi", title: "Documents", metrics: ["documents"], span: 1 },
        { type: "kpi", title: "Rows read", metrics: ["rows_read"], span: 1 },
        { type: "kpi", title: "Data used", metrics: ["use_rate"], span: 1 },
        { type: "kpi", title: "Avg OCR confidence", metrics: ["avg_ocr"], span: 1 },
        { type: "hbar", title: "Rows read by business area", metrics: ["rows_read"], dim: "area", span: 2 },
        { type: "pie", title: "Documents by reading method", metrics: ["documents"], dim: "method", span: 1 },
        { type: "pie", title: "Documents by status", metrics: ["documents"], dim: "status", span: 1 },
        { type: "table", title: "Document detail", metrics: ["rows_read", "rows_used", "rows_rejected", "avg_ocr", "warnings"], dim: "document", limit: 100, span: 4 },
      ],
    },
  ],
  questions: [],
};

const DEF = (key: string): DomainDef | undefined => (key === HEALTH.key ? HEALTH : DOMAIN[key]);

const METHOD_LABEL: Record<string, string> = {
  csv: "Spreadsheet (CSV)", tsv: "Spreadsheet (TSV)", xlsx: "Excel workbook", xlsm: "Excel workbook", xlsb: "Excel binary", xls: "Excel workbook", ods: "Spreadsheet (ODS)",
  json: "JSON export", ndjson: "JSON lines", xml: "XML", yaml: "YAML", parquet: "Parquet",
  "pdf-text": "PDF (text)", "pdf-ocr": "PDF scan (OCR)", "pdf-mixed": "PDF (text and OCR)", "image-ocr": "Photo / image (OCR)",
  docx: "Word document", doc: "Word document", pptx: "PowerPoint", ppt: "PowerPoint", odp: "Presentation", odt: "OpenDocument text", rtf: "Rich text",
  html: "HTML", mhtml: "HTML archive", eml: "Email", msg: "Outlook message", zip: "Archive", md: "Text file", txt: "Text file", text: "Text file",
};
export const methodLabel = (m: string) => METHOD_LABEL[m] || (m ? m.toUpperCase() : "Unknown");

/** Which kind of real-world thing an entity field refers to; only same-kind fields are compared. */
function entityKind(domain: string, field: string): string | undefined {
  return ENTITY_KIND[`${domain}.${field}`] || profileEntityKind(domain, field) || (/customer|vendor|account|tenant|client|org/.test(field) ? "org" : /employee|student|owner|salesperson|person|who/.test(field) ? "person" : /sku|product|item/.test(field) ? "product" : undefined);
}
const ENTITY_KIND: Record<string, string> = {
  "sales.customer": "org", "customers.name": "org", "pipeline.account": "org", "timesheets.client": "org", "expenses.vendor": "org",
  "sales.product": "product", "inventory.sku": "product",
  "employees.name": "person", "timesheets.employee": "person", "payroll.employee": "person", "pipeline.owner": "person", "sales.salesperson": "person", "customers.owner": "person",
  "employees.employee_id": "person_id", "payroll.employee_id": "person_id",
};

// ------------------------------------------------------------------ classify
function probe(d: DomainDef): DataModel {
  return { id: `probe_${d.key}`, workspaceId: "", name: d.key, label: d.label, description: "", fields: d.fields, keyFields: [], dedupeAcrossSources: false, resolve: [], maxRejectRate: 1 };
}

interface Classification {
  key: string;
  score: number;
  reasons: string[];
  mapping: DatasetMapping;
}

function scoreDomain(ds: Dataset, src: SourceFile | undefined, d: DomainDef): Classification {
  const m = suggestMapping(ds, probe(d));
  let w = 0, got = 0;
  const found: string[] = [];
  for (const [field, wt] of Object.entries(d.signature)) {
    w += wt;
    const conf = m.confidence?.[field] ?? 0;
    if (m.columns[field]?.source && conf >= 0.72) {
      got += wt * Math.min(1, conf);
      const fl = d.fields.find((x) => x.name === field)?.label || field;
      found.push(`${fl} ← “${m.columns[field].source}”`);
    }
  }
  let score = w ? got / w : 0;
  const reasons: string[] = [];
  if (found.length) reasons.push(`Columns found: ${found.slice(0, 5).join(", ")}`);
  const missing = d.required.filter((r) => !m.columns[r]?.source);
  if (missing.length) score *= 0.45;
  const hint = src?.userHint || "";
  if (hint && d.keywords.test(hint)) {
    score += 0.35;
    reasons.unshift(`You described it as “${hint}”`);
  }
  const names = `${src?.fileName || ""} ${ds.name}`.replace(/[_\-.]/g, " ");
  if (d.keywords.test(names)) {
    score += 0.15;
    reasons.push(`File name mentions ${d.area.toLowerCase()}`);
  }
  return { key: d.key, score: Math.round(score * 100) / 100, reasons, mapping: m };
}

function classify(ds: Dataset, src: SourceFile | undefined): Classification | null {
  const ranked = allDomains().filter((d) => d.key !== "skills" && d.key !== "briefing" && d.key !== "data_health").map((d) => scoreDomain(ds, src, d)).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score < 0.42) return null;
  if (ranked[1] && ranked[1].score > best.score - 0.06) best.reasons.push(`Also looked like ${DOMAIN[ranked[1].key].label.toLowerCase()} (${Math.round(ranked[1].score * 100)}%)`);
  return best;
}

// --------------------------------------------------------------- refinement
const SYMBOL_CUR: [RegExp, string][] = [[/€/, "EUR"], [/£/, "GBP"], [/¥/, "JPY"], [/₹/, "INR"], [/₩/, "KRW"], [/R\$/, "BRL"], [/CHF/, "CHF"], [/\$/, "$"]];
const DOLLAR_BASES = ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN"];

function refineMapping(ds: Dataset, d: DomainDef, m: DatasetMapping, src: SourceFile | undefined, ws: Workspace): string[] {
  const notes: string[] = [];
  const raw = getRows(ds.id);
  const col = (f: string) => m.columns[f]?.source;
  const prof = (c?: string) => ds.columns.find((x) => x.name === c);

  // Date order and number format, taken from the columns actually used.
  const dateCols = d.fields.filter((f) => f.type === "date").map((f) => col(f.name)).filter(Boolean) as string[];
  const orders = dateCols.map((c) => prof(c)?.dateOrder).filter(Boolean);
  if (orders.includes("DMY")) m.dateOrder = "DMY";
  else if (orders.includes("MDY")) m.dateOrder = "MDY";
  else m.dateOrder = "auto";
  if (m.dateOrder !== "auto") {
    const c = dateCols.find((c) => prof(c)?.dateOrder === m.dateOrder);
    notes.push(`Dates in “${c}” read as ${m.dateOrder === "DMY" ? "day/month/year" : "month/day/year"} (e.g. “${prof(c)?.samples[0] ?? ""}”).`);
  }
  const numCols = d.fields.filter((f) => ["money", "number", "integer"].includes(f.type)).map((f) => col(f.name)).filter(Boolean) as string[];
  if (numCols.some((c) => prof(c)?.numberLocale === "EU")) {
    m.numberLocale = "EU";
    notes.push(`Numbers use the European format (e.g. “${prof(numCols.find((c) => prof(c)?.numberLocale === "EU"))?.samples[0] ?? "1.234,56"}”).`);
  } else m.numberLocale = "auto";

  // Currency: column → header code → symbol → reporting currency.
  if (d.currencyField && !col(d.currencyField)) {
    const moneyCols = d.fields.filter((f) => f.type === "money").map((f) => col(f.name)).filter(Boolean) as string[];
    let cur: string | undefined;
    let why = "";
    for (const c of moneyCols) {
      const hit = (c.match(/\b[A-Z]{3}\b/g) || []).find((x) => ISO_CURRENCIES.has(x));
      if (hit) { cur = hit; why = `the column header “${c}”`; break; }
    }
    if (!cur) {
      const samples = moneyCols.flatMap((c) => prof(c)?.samples || []).join(" ");
      const sym = SYMBOL_CUR.find(([re]) => re.test(samples));
      if (sym) {
        cur = sym[1] === "$" ? (DOLLAR_BASES.includes(ws.baseCurrency) ? ws.baseCurrency : "USD") : sym[1];
        why = `the “${samples.match(sym[0])?.[0]}” symbol in the amounts`;
      }
    }
    if (cur) notes.push(`Currency set to ${cur} from ${why}.`);
    else {
      cur = ws.baseCurrency;
      if (moneyCols.length) notes.push(`No currency found in the file, so amounts are assumed to be ${cur} (the reporting currency).`);
    }
    m.columns[d.currencyField] = { constant: cur };
  }

  // Sales: never add up an order total that repeats on every line.
  if (d.key === "sales" && col("amount")) {
    const amt = col("amount")!, oid = col("order_id"), q = col("quantity");
    let fixed = false;
    if (oid) {
      const groups = new Map<string, Set<string>>();
      const counts = new Map<string, number>();
      for (const r of raw) {
        const k = String(r[oid] ?? "");
        if (!k) continue;
        counts.set(k, (counts.get(k) || 0) + 1);
        if (!groups.has(k)) groups.set(k, new Set());
        groups.get(k)!.add(String(r[amt] ?? ""));
      }
      const multi = Array.from(counts.entries()).filter(([, n]) => n > 1).map(([k]) => k);
      const repeated = multi.filter((k) => groups.get(k)!.size === 1).length;
      if (multi.length >= 5 && repeated / multi.length >= 0.8) {
        const price = ds.columns.find((c) => c.name !== amt && /price|unit|rate/i.test(c.name) && ["number", "integer", "money"].includes(c.inferredType));
        if (price && q) {
          m.columns.amount = { source: price.name, multiplyBy: q, transform: "none" };
          notes.push(`“${amt}” repeats the order total on every line, so revenue uses “${price.name}” × “${q}” per line instead (prevents double counting).`);
          fixed = true;
        } else notes.push(`“${amt}” repeats on every line of ${repeated} orders and no unit price was found; please check revenue for double counting.`);
      }
    }
    if (!fixed && /price|unit|rate/i.test(amt) && !/total|amount|net|value/i.test(amt) && q && !m.columns.amount.multiplyBy) {
      m.columns.amount = { source: amt, multiplyBy: q, transform: "none" };
      notes.push(`“${amt}” is a unit price, so revenue = “${amt}” × “${q}”.`);
    }
    // Refunds, cancellations and voids are not revenue.
    for (const c of ds.columns) {
      if (!/status|state|financial|storno/i.test(c.name) || c.inferredType !== "string") continue;
      const vals = Array.from(new Set(raw.map((r) => String(r[c.name] ?? "")).filter(Boolean)));
      const bad = vals.filter((v) => /refund|cancel|void|revers|storn|return/i.test(v));
      if (bad.length && bad.length < vals.length) {
        const n = raw.filter((r) => bad.includes(String(r[c.name] ?? ""))).length;
        m.filters = (m.filters || []).filter((f) => f.field !== c.name).concat([{ field: c.name, op: "nin", value: bad }]);
        notes.push(`Excluded ${fmtInt(n)} line(s) where “${c.name}” is ${bad.map((b) => `“${b}”`).join(" / ")} (not revenue).`);
      }
    }
    if (!col("channel")) {
      const label = src?.label || pretty(ds.name);
      m.columns.channel = { constant: label };
      notes.push(`No sales channel column, so every line is tagged “${label}” (from ${src?.userHint ? "your description" : "the file name"}).`);
    }
  }

  // Bank statements: debit/credit columns win over a generic "amount".
  if (d.key === "cash" && col("amount") && (col("debit") || col("credit"))) {
    delete m.columns.amount;
    notes.push("Money in and out taken from the separate credit and debit columns.");
  }

  // Standardise values that are compared across documents.
  for (const f of d.fields) {
    const cm = m.columns[f.name];
    if (!cm?.source || (cm.transform && cm.transform !== "none")) continue;
    if (/country|region/.test(f.name) || /country/i.test(f.label)) cm.transform = "country";
    else if (entityKind(d.key, f.name) === "person" || profileByKey(d.key)?.cleaning?.transforms?.[f.name] === "person") cm.transform = "person";
    const declared = profileByKey(d.key)?.cleaning?.transforms?.[f.name];
    if (declared) cm.transform = declared;
    else if (f.name === "email") cm.transform = "lower";
    else if (f.type === "string" && (d.entityFields.includes(f.name) || f.role === "dimension")) cm.transform = "trim";
  }
  const cleaning = profileByKey(d.key)?.cleaning;
  if (cleaning?.numberLocale === "US" || cleaning?.numberLocale === "EU") m.numberLocale = cleaning.numberLocale;
  if (cleaning?.dateOrder && cleaning.dateOrder !== "auto") m.dateOrder = cleaning.dateOrder;
  if (d.key === "timesheets" && !col("billable")) notes.push("No billable flag found, so utilization cannot be calculated from this file.");
  if (d.key === "pipeline" && !col("probability")) notes.push("No probability column, so a weighted pipeline is not calculated.");
  return notes;
}

function docMapping(ds: Dataset): DatasetMapping {
  return {
    modelId: "",
    columns: {
      date: { source: "document_date" }, vendor: { source: "vendor", transform: "trim" }, document_number: { source: "document_number" },
      document_type: { source: "document_type" }, amount: { source: "total_amount" }, tax_amount: { source: "tax_amount" }, currency: { source: "currency" },
    },
    numberLocale: "auto",
    dateOrder: "auto",
    filters: [{ field: "doc_kind", op: "in", value: SPEND_DOC_KINDS }],
    suggestedBy: "rules",
    confidence: {},
  };
}

// -------------------------------------------------------------------- models
function present(model: DataModel) {
  return new Set(model.fields.map((f) => f.name));
}

function upsertDomainModel(ws: Workspace, d: DomainDef, dsets: Dataset[]): { model: DataModel; metrics: Metric[] } {
  const mapped = new Set<string>();
  for (const ds of dsets) for (const [k, v] of Object.entries(ds.mapping?.columns || {})) if (v.source || v.constant != null) mapped.add(k);
  const derived = (d.derive || []).map((x) => x.field);
  const fields: ModelField[] = d.fields
    .filter((f) => mapped.has(f.name) || f.required || f.name === d.currencyField)
    .map(({ synonyms, ...rest }) => ({ ...rest }));
  for (const x of d.derive || []) fields.push({ name: x.field, label: x.label, type: x.type, role: x.role, description: `Calculated (${x.kind.replace("_", " ")} of ${x.args.filter((a) => !a.startsWith("[")).slice(0, 2).join(", ")}).` });
  const existing = list<DataModel>("model", ws.id).find((m) => m.domain === d.key);
  const keyOk = d.keyFields.every((k) => mapped.has(k) || derived.includes(k));
  const model: DataModel = {
    id: existing?.id || newId("mdl"),
    workspaceId: ws.id,
    name: d.key,
    label: d.label,
    description: d.description,
    fields,
    timeField: d.timeField && (mapped.has(d.timeField) || derived.includes(d.timeField)) ? d.timeField : fields.find((f) => f.type === "date")?.name,
    currencyField: d.currencyField,
    keyFields: keyOk ? d.keyFields : [],
    dedupeAcrossSources: true,
    resolve: d.resolve.filter((r) => mapped.has(r.field)),
    fillFrom: (d.fillFrom || []).filter((r) => mapped.has(r.field) && mapped.has(r.byField)),
    maxRejectRate: 0.1,
    domain: d.key,
    derive: (d.derive || []).map(({ field, kind, args }) => ({ field, kind, args })),
    lookups: [],
  };
  put("model", ws.id, model);
  for (const ds of dsets) {
    ds.mapping!.modelId = model.id;
    put("dataset", ws.id, ds);
  }
  // Governed metrics, skipping any whose inputs this company's files don't have.
  const have = new Set([...Array.from(mapped), ...derived]);
  const old = list<Metric>("metric", ws.id).filter((m) => m.modelId === model.id);
  const byName: Record<string, Metric> = {};
  for (const t of d.metrics) {
    const needsOk = (t.needs || []).every((n) => have.has(n)) && (!t.field || have.has(t.field));
    const prev = old.find((m) => m.name === t.name);
    if (!needsOk) continue;
    const isRatio = t.type === "ratio";
    if (isRatio && (!byName[t.num!] || !byName[t.den!])) continue;
    const m: Metric = {
      id: prev?.id || newId("met"),
      workspaceId: ws.id,
      modelId: model.id,
      name: t.name,
      label: t.label,
      type: isRatio ? "ratio" : "simple",
      agg: isRatio ? undefined : t.agg || "sum",
      field: t.field,
      filters: t.filters,
      numerator: isRatio ? byName[t.num!].id : undefined,
      denominator: isRatio ? byName[t.den!].id : undefined,
      format: t.format,
      description: t.description,
      additivity: t.additivity || "additive",
      version: prev ? prev.version : 1,
      certified: true,
      goodDirection: t.good || "neutral",
    };
    byName[t.name] = m;
  }
  for (const m of old) if (!byName[m.name]) del("metric", m.id, ws.id);
  for (const m of Object.values(byName)) put("metric", ws.id, m);
  return { model, metrics: Object.values(byName) };
}

function syntheticDataset(ws: Workspace, name: string, sourceId: string, rows: Record<string, any>[], domain: string, label: string): Dataset {
  let ds = list<Dataset>("dataset", ws.id).find((d) => d.name === name);
  if (!ds) ds = { id: newId("ds"), workspaceId: ws.id, sourceId, name, rowCount: 0, columns: [] };
  putRows(ds.id, rows);
  ds.rowCount = rows.length;
  ds.columns = rows.length ? profileColumns(rows) : [];
  ds.domain = domain;
  ds.domainLabel = label;
  ds.domainConfidence = 1;
  ds.domainReasons = ["Generated by the platform"];
  const def = DEF(domain)!;
  ds.mapping = {
    modelId: "",
    columns: Object.fromEntries(def.fields.filter((f) => ds!.columns.some((c) => c.name === f.name)).map((f) => [f.name, { source: f.name }])),
    numberLocale: "auto",
    dateOrder: "auto",
    filters: [],
    suggestedBy: "rules",
  };
  put("dataset", ws.id, ds);
  return ds;
}

function healthRows(ws: Workspace): Record<string, any>[] {
  const sources = list<SourceFile>("source", ws.id);
  const datasets = list<Dataset>("dataset", ws.id);
  const docDs = datasets.find((d) => d.name === DOC_DATASET_NAME);
  const docUsed = new Set(
    docDs?.mapping ? getRows(docDs.id).filter((r) => SPEND_DOC_KINDS.includes(r.doc_kind) && r.total_amount != null && r.document_date).map((r) => r.source_id) : [],
  );
  return sources.map((s) => {
    const own = datasets.filter((d) => d.sourceId === s.id && d.name !== DOC_DATASET_NAME && s.datasetIds.includes(d.id));
    const table = s.kind === "table";
    const read = table ? own.reduce((a, d) => a + ((d as Dataset & { sourceRows?: number }).sourceRows || d.rowCount), 0) : 1;
    const used = table ? own.reduce((a, d) => a + ((d as Dataset & { stats?: { summarized?: boolean }; sourceRows?: number }).stats?.summarized ? ((d as Dataset & { sourceRows?: number }).sourceRows || d.rowCount) : d.mapping ? d.lastRunStats?.output || 0 : 0), 0) : docUsed.has(s.id) ? 1 : 0;
    const rejected = table ? own.reduce((a, d) => a + (d.mapping ? d.lastRunStats?.rejected || 0 : 0), 0) : 0;
    const status = s.status === "failed" ? "Failed" : s.status === "needs_review" ? "Needs review" : used ? "Used" : "Read, not used";
    return {
      document: s.label || s.fileName,
      file: s.fileName,
      area: s.detected?.label || "Not recognised",
      method: methodLabel(s.method),
      status,
      rows_read: read,
      rows_used: used,
      rows_rejected: rejected,
      ocr_confidence: /ocr/.test(s.method) && s.ocrConfidence != null ? s.ocrConfidence : null,
      warnings: s.warnings.length,
      uploaded: s.uploadedAt.slice(0, 10),
    };
  });
}

// ---------------------------------------------------------------- dashboards
function packSpans(ws: Widget[]) {
  const kpis = ws.filter((w) => w.type === "kpi");
  const rest = ws.filter((w) => w.type !== "kpi");
  const k = kpis.length;
  const pattern = (n: number): (1 | 2 | 4)[] => (n === 1 ? [4] : n === 2 ? [2, 2] : n === 3 ? [1, 1, 2] : [1, 1, 1, 1]);
  for (let i = 0; i < k; i += 4) {
    const chunk = kpis.slice(i, i + 4);
    const p = pattern(chunk.length);
    chunk.forEach((w, j) => (w.span = p[j]));
  }
  let cur = 0;
  let prev: Widget | null = null;
  for (const w of rest) {
    if (cur + w.span > 4) {
      if (prev) prev.span = (prev.span + (4 - cur)) as Widget["span"];
      cur = 0;
    }
    cur += w.span;
    prev = w;
    if (cur === 4) { cur = 0; prev = null; }
  }
  if (prev && cur > 0) prev.span = (prev.span + (4 - cur)) as Widget["span"];
  return [...kpis, ...rest];
}

function makeWidget(model: DataModel, rows: Record<string, any>[], metrics: Record<string, Metric>, wt: WidgetTpl, P?: ModelProfile, source = "Category profile"): Widget | null {
  const w = makeWidgetBase(model, rows, metrics, wt);
  if (!w || !P) return w;
  return fitTemplateWidget(w, P, source);
}

function makeWidgetBase(model: DataModel, rows: Record<string, any>[], metrics: Record<string, Metric>, wt: WidgetTpl): Widget | null {
  const has = present(model);
  if ((wt.needs || []).some((n) => !has.has(n))) return null;
  const ids = wt.metrics.map((n) => metrics[n]?.id);
  if (!ids.length || ids.some((x) => !x)) return null;
  let type = wt.type;
  let limit = wt.limit;
  if (wt.dim === T && !model.timeField) return null;
  if (wt.dim && wt.dim !== T) {
    if (!has.has(wt.dim)) return null;
    const n = distinctValues(rows, wt.dim, 300).length;
    if (n < 2 && type !== "table") return null;
    if (type === "pie" && n > 8) { type = "hbar"; limit = limit || 10; }
    if ((type === "bar" || type === "hbar") && n > 15) { type = "hbar"; limit = Math.min(limit || 15, 15); }
  }
  if (wt.series && wt.series !== T) {
    if (!has.has(wt.series)) return null;
    const n = distinctValues(rows, wt.series, 50).length;
    if (n < 2 || n > 12) return null;
  }
  if (wt.series === T && !model.timeField) return null;
  const targetMetric = wt.targetMetric ? metrics[wt.targetMetric]?.id : undefined;
  if (wt.targetMetric && !targetMetric) return null;
  return {
    id: newId("w"), type, title: wt.title, modelId: model.id, metrics: ids as string[], dimension: wt.dim, series: wt.series, timeGrain: wt.grain, limit, span: wt.span,
    ...(wt.mode ? { mode: wt.mode } : {}), ...(wt.target != null ? { target: wt.target } : {}), ...(targetMetric ? { targetMetric } : {}),
  };
}

function autoFilters(model: DataModel, rows: Record<string, any>[]) {
  const out: { field: string; label: string }[] = [];
  for (const f of model.fields) {
    if (f.type !== "string" || f.role !== "dimension") continue;
    const n = distinctValues(rows, f.name, 100).length;
    if (n >= 2 && n <= 60) out.push({ field: f.name, label: f.label });
    if (out.length >= 6) break;
  }
  return out;
}

const wKey = (w: Widget) => `${w.modelId}|${w.metrics.join(",")}|${w.dimension || ""}|${w.series || ""}|${w.dimension === T ? w.timeGrain : ""}|${w.type === "kpi" ? "k" : RICH_TYPES.includes(w.type) ? w.type : "c"}`;

function boardFrom(ws: Workspace, area: string, bt: BoardTpl, model: DataModel, metrics: Record<string, Metric>, seen: Set<string>, order: number): Dashboard | null {
  const has = present(model);
  if (bt.needs.some((n) => !has.has(n))) return null;
  const rows = modelRows(model.id);
  if (!rows.length) return null;
  const local = new Set<string>();
  const widgets: Widget[] = [];
  const P = profileModel(model, rows, list<Metric>("metric", ws.id).filter((m) => m.modelId === model.id));
  for (const wt of bt.widgets) {
    const w = makeWidget(model, rows, metrics, wt, P, `${area} profile`);
    if (!w) continue;
    const k = wKey(w);
    if (local.has(k) || (w.type !== "kpi" && seen.has(k))) continue;
    local.add(k);
    widgets.push(w);
  }
  // Recommendation engine: add the richer visuals this model's data supports
  // and that no board for this model shows yet (never just for variety).
  const modelKeys = new Set(Array.from(seen).filter((k) => k.startsWith(`${model.id}#`)).map((k) => k.slice(model.id.length + 1)));
  const extras = designWidgets(P, { max: 3, minScore: 0.55, existing: widgets, existingKeys: modelKeys, types: RICH_TYPES });
  for (const w of extras) w.reason = `Recommended: ${w.reason}`;
  widgets.push(...extras);
  const charts = widgets.filter((w) => w.type !== "kpi");
  if (widgets.length < 3 || !charts.length) return null;
  charts.forEach((w) => seen.add(wKey(w)));
  widgets.forEach((w) => seen.add(`${model.id}#${contentKey(w)}`));
  return {
    id: "",
    workspaceId: ws.id,
    name: bt.name,
    description: bt.description,
    filters: autoFilters(model, rows),
    widgets: packSpans(widgets),
    updatedAt: new Date().toISOString(),
    createdBy: "template",
    key: bt.key,
    area,
    order,
  };
}

function executiveBoard(ws: Workspace, domainModels: { d: DomainDef; model: DataModel; metrics: Record<string, Metric> }[]): Dashboard | null {
  const kpis: Widget[] = [];
  const used = new Set<string>();
  for (let round = 0; round < 3 && kpis.length < 8; round++) {
    for (const { d, model, metrics } of domainModels) {
      const name = d.headline[round];
      const m = name && metrics[name];
      if (!m || used.has(m.id) || kpis.length >= 8) continue;
      if (!modelRows(model.id).length) continue;
      used.add(m.id);
      kpis.push({ id: newId("w"), type: "kpi", title: m.label, modelId: model.id, metrics: [m.id], span: 1 });
    }
  }
  const charts: Widget[] = [];
  for (const { d, model, metrics } of domainModels) {
    if (!d.trend || !model.timeField || charts.length >= 6) continue;
    const m = metrics[d.trend.metric];
    if (!m) continue;
    const rows = modelRows(model.id);
    const buckets = new Set(rows.map((r) => String(r[model.timeField!] || "").slice(0, 7)).filter(Boolean));
    if (buckets.size < 2) continue;
    const tw: Widget = { id: newId("w"), type: d.trend.type, title: d.trend.title, modelId: model.id, metrics: [m.id], dimension: T, timeGrain: d.trend.grain, span: 2 };
    const P = profileModel(model, rows, list<Metric>("metric", ws.id).filter((x) => x.modelId === model.id));
    charts.push(fitTemplateWidget(tw, P, `${d.area} headline trend`) || tw);
  }
  if (kpis.length + charts.length < 2) return null;
  const areas = domainModels.map((x) => x.d.area);
  return {
    id: "",
    workspaceId: ws.id,
    name: "Executive overview",
    description: `The headline numbers from ${areas.length > 1 ? areas.slice(0, -1).join(", ") + " and " + areas[areas.length - 1] : areas[0]} on one page.`,
    filters: [],
    widgets: packSpans([...kpis, ...charts]),
    updatedAt: new Date().toISOString(),
    createdBy: "template",
    key: "executive",
    area: "Executive",
    order: 0,
  };
}

// ------------------------------------------------------------------- linking
function connect(ws: Workspace, models: { d: DomainDef; model: DataModel }[]) {
  for (const l of list<DataLink>("link", ws.id)) del("link", l.id, ws.id);
  const keysCache = new Map<string, Map<string, string>>();
  const keys = (m: DataModel, field: string) => {
    const ck = `${m.id}|${field}`;
    if (!keysCache.has(ck)) {
      const map = new Map<string, string>();
      for (const r of modelRows(m.id)) {
        const v = r[field];
        if (v == null || v === "") continue;
        const k = entityKey(String(v));
        if (k && !map.has(k)) map.set(k, String(v));
      }
      keysCache.set(ck, map);
    }
    return keysCache.get(ck)!;
  };
  const cands: { a: (typeof models)[number]; fa: string; b: (typeof models)[number]; fb: string; kind: string; matched: number; distinct: number; rate: number }[] = [];
  for (const a of models) {
    for (const b of models) {
      if (a === b) continue;
      let best: (typeof cands)[number] | null = null;
      for (const fa of a.d.entityFields) {
        const ka = entityKind(a.d.key, fa);
        if (!ka || !present(a.model).has(fa)) continue;
        for (const fb of b.d.entityFields) {
          if (entityKind(b.d.key, fb) !== ka || !present(b.model).has(fb)) continue;
          const A = keys(a.model, fa), B = keys(b.model, fb);
          if (!A.size || !B.size) continue;
          let matched = 0;
          for (const k of Array.from(A.keys())) if (B.has(k)) matched++;
          const rate = matched / A.size;
          if (matched >= 3 && rate >= 0.3 && (!best || matched > best.matched || (matched === best.matched && ka === "person_id"))) best = { a, fa, b, fb, kind: ka, matched, distinct: A.size, rate };
        }
      }
      if (best) cands.push(best);
    }
  }
  // One link per pair of models; prefer the direction that points at a master list.
  const isMaster = (x: (typeof models)[number], f: string) => !!x.d.masterKey && (x.d.masterKey === f || x.d.entityFields.includes(f)) && ["customers", "employees"].includes(x.d.key);
  const chosen: typeof cands = [];
  for (const c of cands) {
    const rev = cands.find((o) => o.a === c.b && o.b === c.a);
    if (rev) {
      const cScore = (isMaster(c.b, c.fb) ? 2 : 0) + (c.distinct < rev.distinct ? 1 : 0);
      const rScore = (isMaster(rev.b, rev.fb) ? 2 : 0) + (rev.distinct < c.distinct ? 1 : 0);
      if (rScore > cScore || (rScore === cScore && chosen.includes(rev))) continue;
    }
    chosen.push(c);
  }
  const links: DataLink[] = [];
  const touched = new Set<string>();
  for (const c of chosen) {
    const A = keys(c.a.model, c.fa), B = keys(c.b.model, c.fb);
    const unmatched = Array.from(A.entries()).filter(([k]) => !B.has(k)).map(([, v]) => v);
    const reverse = Array.from(B.entries()).filter(([k]) => !A.has(k)).map(([, v]) => v);
    const faL = c.a.model.fields.find((f) => f.name === c.fa)?.label || c.fa;
    const fbL = c.b.model.fields.find((f) => f.name === c.fb)?.label || c.fb;
    const enriched: string[] = [];
    if (isMaster(c.b, c.fb) && !isMaster(c.a, c.fa) && c.rate >= 0.3) {
      const take = (c.b.d.enrich || [])
        .filter((f) => present(c.b.model).has(f))
        .map((f) => ({ field: f, as: `${c.b.d.noun}_${f}` }))
        .filter((t) => !present(c.a.model).has(t.as));
      if (take.length) {
        c.a.model.lookups = [...(c.a.model.lookups || []).filter((l) => l.fromModelId !== c.b.model.id), { fromModelId: c.b.model.id, fromField: c.fb, onField: c.fa, take }];
        for (const t of take) {
          const src = c.b.model.fields.find((f) => f.name === t.field)!;
          const label = `${c.b.d.noun.replace(/^\w/, (x) => x.toUpperCase())} ${src.label.toLowerCase()}`;
          c.a.model.fields.push({ name: t.as, label, type: "string", role: "dimension", description: `Looked up from ${c.b.model.label} by ${faL.toLowerCase()}.` });
          enriched.push(label);
        }
        put("model", ws.id, c.a.model);
        touched.add(c.a.model.id);
      }
    }
    links.push(
      put("link", ws.id, {
        id: newId("lnk"),
        workspaceId: ws.id,
        fromModelId: c.a.model.id,
        fromField: c.fa,
        toModelId: c.b.model.id,
        toField: c.fb,
        label: `${c.a.model.label} → ${c.b.model.label} (by ${faL.toLowerCase()})`,
        matchRate: Math.round(c.rate * 1000) / 1000,
        matched: c.matched,
        distinct: c.distinct,
        unmatchedSamples: unmatched.slice(0, 8),
        enriched,
        reverseUnmatched: reverse.length,
        reverseSamples: reverse.slice(0, 8),
        kind: c.kind,
      } as DataLink),
    );
  }
  return { links, touched };
}

// ------------------------------------------------------------------ the run
function saveWs(ws: Workspace) {
  ws.updatedAt = new Date().toISOString();
  put("workspace", ws.id, ws);
}

export async function runAnalysis(wsId: string, files: PendingFile[]): Promise<void> {
  if (running.has(wsId)) throw new Error("This project is already being analyzed.");
  running.add(wsId);
  const ws = get<Workspace>("workspace", wsId)!;
  const run: AnalysisRun = {
    id: newId("run"),
    startedAt: new Date().toISOString(),
    steps: STEPS.map((s) => ({ ...s, status: "pending", detail: "" }) as AnalysisStep),
    progress: 0,
    documents: files.length,
  };
  ws.status = "analyzing";
  ws.analysis = run;
  saveWs(ws);
  const tick = () => new Promise((r) => setImmediate(r));
  const step = async (key: string, fn: () => Promise<string | [string, "warn"]> | string | [string, "warn"]) => {
    const s = run.steps.find((x) => x.key === key)!;
    s.status = "running";
    saveWs(ws);
    await tick();
    try {
      const out = await fn();
      if (Array.isArray(out)) { s.detail = out[0]; s.status = "warn"; }
      else { s.detail = out; s.status = "done"; }
    } catch (e: any) {
      s.status = "failed";
      s.detail = e?.message || String(e);
      throw e;
    }
    run.progress = (run.steps.findIndex((x) => x.key === key) + 1) / run.steps.length;
    saveWs(ws);
    await tick();
  };

  try {
    // 1. Read every file: tables are profiled, PDFs/Word/images go through text extraction or OCR.
    await step("read", async () => {
      const dir = path.join(DATA_DIR, "files", ws.id);
      fs.mkdirSync(dir, { recursive: true });
      let added = 0, ocr = 0, dups = 0;
      const failedNames: string[] = [];
      for (const f of files) {
        const stored = path.join(dir, `${Date.now().toString(36)}_${safeName(f.name)}`);
        fs.copyFileSync(f.path, stored);
        const src = await processUpload(ws, f.path, f.name, f.mime);
        if ((src as { skippedDuplicate?: boolean }).skippedDuplicate || src.uploadedAt < run.startedAt) {
          dups++;
          fs.rmSync(stored, { force: true });
          continue;
        }
        src.userHint = f.hint?.trim() || undefined;
        src.label = src.userHint && src.userHint.length <= 48 ? src.userHint.replace(/^\w/, (c) => c.toUpperCase()) : pretty(f.name);
        src.storedPath = stored;
        put("source", ws.id, src);
        fs.rmSync(f.path, { force: true });
        added++;
        if (/ocr/.test(src.method)) ocr++;
        if (src.status === "failed") failedNames.push(`${src.fileName}: ${src.error || "could not be read"}`);
      }
      for (const s of list<SourceFile>("source", ws.id)) {
        if (s.uploadedAt >= run.startedAt && s.status === "failed" && !failedNames.some((n) => n.startsWith(s.fileName))) failedNames.push(`${s.fileName}: ${s.error || "could not be read"}`);
      }
      refreshDocDataset(ws);
      run.documents = list<SourceFile>("source", ws.id).length;
      const parts = [`${added} new document${added === 1 ? "" : "s"} read`];
      if (ocr) parts.push(`${ocr} scanned or photographed (OCR)`);
      if (dups) parts.push(`${dups} identical file${dups === 1 ? "" : "s"} skipped`);
      if (failedNames.length) return [`${parts.join(" · ")} · ${failedNames.length} could not be read (${failedNames.slice(0, 3).join("; ")})`, "warn"];
      return parts.join(" · ");
    });

    const sources = () => list<SourceFile>("source", ws.id);
    const srcOf = (ds: Dataset) => sources().find((s) => s.id === ds.sourceId);

    // 2. Recognise what each document is.
    await step("understand", () => {
      const datasets = list<Dataset>("dataset", ws.id).filter((d) => !d.domainReasons?.includes("Generated by the platform"));
      for (const s of sources().filter((s) => s.kind === "document" && s.status !== "failed" && s.method !== "zip")) {
        const k = docKind(s.text, s.userHint, s.fileName);
        s.detected = { domain: k.domain || "document", label: k.label, confidence: k.confidence, reasons: k.reasons };
        put("source", ws.id, s);
      }
      refreshDocDataset(ws);
      const counts: Record<string, number> = {};
      for (const ds of datasets) {
        const src = srcOf(ds);
        if (ds.mapping?.suggestedBy === "user" && ds.domain) { counts[ds.domain] = (counts[ds.domain] || 0) + 1; continue; }
        // Tables found inside a PDF/Word document are kept as extracted evidence; the document itself is recognised above.
        if (src?.kind === "document" && ds.name !== DOC_DATASET_NAME) {
          const kind = docKind(src.text, src.userHint, src.fileName).kind;
          const spend = SPEND_DOC_KINDS.includes(kind);
          if (spend || ds.rowCount < 3 || ds.columns.length < 2) {
            ds.domain = undefined;
            ds.mapping = undefined;
            ds.domainReasons = [spend ? "Table inside an invoice; kept with the document so it is not counted twice" : "Small table kept with the document"];
            put("dataset", ws.id, ds);
            continue;
          }
        }
        if (ds.name === DOC_DATASET_NAME) {
          const spend = getRows(ds.id).filter((r) => SPEND_DOC_KINDS.includes(r.doc_kind)).length;
          if (spend) {
            ds.domain = "expenses";
            ds.domainLabel = DOMAIN.expenses.label;
            ds.domainConfidence = 0.9;
            ds.domainReasons = [`${spend} invoice/receipt document(s) recognised by OCR`];
            ds.mapping = docMapping(ds);
          } else { ds.domain = undefined; ds.mapping = undefined; }
          put("dataset", ws.id, ds);
          continue;
        }
        const c = classify(ds, src);
        if (c) {
          ds.domain = c.key;
          ds.domainLabel = DOMAIN[c.key].label;
          ds.domainConfidence = Math.min(0.99, c.score);
          ds.domainReasons = c.reasons;
          ds.mapping = c.mapping;
        } else {
          ds.domain = "custom";
          ds.domainLabel = pretty(ds.name);
          ds.domainConfidence = 0.3;
          ds.domainReasons = ["Did not match a known business document, so a model was built from its own columns"];
          ds.mapping = undefined;
        }
        counts[ds.domain] = (counts[ds.domain] || 0) + 1;
        put("dataset", ws.id, ds);
        if (src) {
          src.detected = { domain: ds.domain, label: ds.domain === "custom" ? "Other table" : DOMAIN[ds.domain].label, confidence: ds.domainConfidence || 0, reasons: ds.domainReasons || [] };
          put("source", ws.id, src);
        }
      }
      const insightRows: Record<string, any>[] = [];
      for (const s of sources().filter((s) => s.kind === "document" && s.status !== "failed" && s.method !== "zip")) {
        const kind = s.detected?.domain === "expenses" ? "invoice" : docKind(s.text, s.userHint, s.fileName).kind;
        if (SPEND_DOC_KINDS.includes(kind)) continue;
        const saved = (s as SourceFile & { insights?: Record<string, any>[] }).insights;
        let items = saved?.length ? saved : s.text ? extractInsights(s.text, s.label || s.fileName, s.detected?.label || "Text").items : [];
        const wanted = profileByKey(kind)?.extraction?.insightKinds;
        if (wanted?.length) items = items.filter((it) => wanted.includes(String(it.kind)));
        insightRows.push(...items);
      }
      if (insightRows.length && sources()[0]) {
        syntheticDataset(ws, "Document insights (extracted)", sources()[0].id, insightRows.slice(0, 400), "briefing", DOMAIN.briefing.label);
        counts.briefing = (counts.briefing || 0) + 1;
      }
      const parts = Object.entries(counts).map(([k, n]) => `${DOMAIN[k]?.label || "Other"}${n > 1 ? ` ×${n}` : ""}`);
      return parts.length ? `Recognised: ${parts.join(", ")}` : ["No tables recognised", "warn"];
    });

    // 3. Pipelines: map columns, set formats, fix the classic traps.
    await step("pipelines", () => {
      let n = 0, notes = 0;
      for (const ds of list<Dataset>("dataset", ws.id)) {
        if (!ds.domain || ds.domain === "custom" || !DOMAIN[ds.domain] || ds.name === DOC_DATASET_NAME || ds.domainReasons?.includes("Generated by the platform")) continue;
        if (ds.mapping?.suggestedBy === "user") { n++; continue; }
        const d = DOMAIN[ds.domain];
        const m = ds.mapping || suggestMapping(ds, probe(d));
        ds.autoNotes = refineMapping(ds, d, m, srcOf(ds), ws);
        ds.mapping = m;
        notes += ds.autoNotes.length;
        put("dataset", ws.id, ds);
        n++;
      }
      return `${n} pipeline${n === 1 ? "" : "s"} configured · ${notes} automatic decision${notes === 1 ? "" : "s"} recorded`;
    });

    // 4. Models: one per business area, union of all its documents.
    const domainModels: { d: DomainDef; model: DataModel; metrics: Record<string, Metric> }[] = [];
    await step("models", () => {
      const datasets = list<Dataset>("dataset", ws.id);
      const byDomain = new Map<string, Dataset[]>();
      for (const ds of datasets) if (ds.domain && DOMAIN[ds.domain] && ds.domain !== "skills" && ds.mapping) byDomain.set(ds.domain, [...(byDomain.get(ds.domain) || []), ds]);
      // Remove auto models whose area disappeared.
      for (const m of list<DataModel>("model", ws.id)) if (m.domain && m.domain !== HEALTH.key && m.domain !== "skills" && !m.domain.startsWith("custom") && !byDomain.has(m.domain)) del("model", m.id, ws.id);
      let rows = 0, merged = 0, dups = 0;
      const order = [...BUILD_ORDER];
      for (const d of allDomains()) if (!order.includes(d.key) && d.key !== "skills") order.push(d.key);
      for (const key of order) {
        const ds = byDomain.get(key);
        if (!ds) continue;
        const { model, metrics } = upsertDomainModel(ws, DOMAIN[key], ds);
        const b = buildModel(model, ws, true);
        rows += b.outputRows; merged += b.entitiesMerged; dups += b.duplicatesRemoved;
        domainModels.push({ d: DOMAIN[key], model, metrics: Object.fromEntries(metrics.map((m) => [m.name, m])) });
      }
      // Skills are exploded out of the roster ("Python; SQL; Excel").
      const emp = domainModels.find((x) => x.d.key === "employees");
      if (emp && present(emp.model).has("skills")) {
        const out: Record<string, any>[] = [];
        for (const r of modelRows(emp.model.id)) {
          if (!r.skills || r.is_active === "N") continue;
          for (const sk of String(r.skills).split(/[;,/|\n]+/).map((x) => x.trim()).filter(Boolean)) out.push({ employee: r.name, skill: sk.replace(/^\w/, (c) => c.toUpperCase()), department: r.department ?? null, title: r.title ?? null, location: r.location ?? null });
        }
        if (out.length) {
          const empDs = datasets.find((d) => d.mapping?.modelId === emp.model.id)!;
          const sds = syntheticDataset(ws, "Skills list (from roster)", empDs.sourceId, out, "skills", DOMAIN.skills.label);
          const { model, metrics } = upsertDomainModel(ws, DOMAIN.skills, [sds]);
          buildModel(model, ws, true);
          domainModels.push({ d: DOMAIN.skills, model, metrics: Object.fromEntries(metrics.map((m) => [m.name, m])) });
        }
      }
      // Anything unrecognised still gets a model built from its own columns.
      for (const ds of datasets.filter((d) => d.domain === "custom")) {
        const name = `custom_${ds.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}`;
        const label = srcOf(ds)?.label || pretty(ds.name);
        const prev = list<DataModel>("model", ws.id).find((m) => m.name === name);
        const mk = modelFromDataset(ws.id, ds, label);
        mk.model.name = name;
        mk.model.domain = name;
        if (prev) {
          mk.model.id = prev.id;
          for (const m of list<Metric>("metric", ws.id).filter((m) => m.modelId === prev.id)) del("metric", m.id, ws.id);
        }
        mk.model.fields = mk.model.fields.map((f) => ({ ...f, label: f.label.replace(/^(\w+)\.(.+)$/, "$2 ($1)").replace(/^\w/, (c) => c.toUpperCase()) }));
        mk.metrics.forEach((m) => { m.modelId = mk.model.id; m.certified = false; m.goodDirection = "neutral"; put("metric", ws.id, m); });
        put("model", ws.id, mk.model);
        ds.mapping = { modelId: mk.model.id, columns: Object.fromEntries(mk.model.fields.map((f, i) => [f.name, { source: ds.columns[i].name }])), numberLocale: "auto", dateOrder: "auto", filters: [], suggestedBy: "rules" };
        put("dataset", ws.id, ds);
        buildModel(mk.model, ws, true);
      }
      const areas = domainModels.map((x) => x.d.label);
      const extra = [merged ? `${merged} name variants merged` : "", dups ? `${dups} duplicates removed` : ""].filter(Boolean).join(" · ");
      return `${areas.length} model${areas.length === 1 ? "" : "s"} (${areas.join(", ")}) · ${fmtInt(rows)} rows${extra ? " · " + extra : ""}`;
    });

    // 5. Connect documents through shared customers, people, products, vendors.
    let links: DataLink[] = [];
    await step("connect", () => {
      const linkable = domainModels.filter((x) => x.d.key !== "skills");
      for (const m of list<DataModel>("model", ws.id)) {
        if (!m.domain?.startsWith("custom_") || linkable.some((x) => x.model.id === m.id)) continue;
        const entityFields = m.fields.filter((f) => f.role !== "measure" && entityKind(m.domain || m.name, f.name)).map((f) => f.name);
        if (!entityFields.length) continue;
        linkable.push({ d: { ...HEALTH, key: m.domain || m.name, label: m.label, entityFields, fields: m.fields, area: "Data", noun: "record", description: m.description }, model: m, metrics: {} });
      }
      const res = connect(ws, linkable);
      links = res.links;
      for (const id of Array.from(res.touched)) buildModel(get<DataModel>("model", id, ws.id)!, ws, true);
      if (!links.length) return domainModels.length > 1 ? ["No shared customers, people or products found between documents", "warn"] : "Only one business area, nothing to connect";
      return links.map((l) => `${l.label.replace(/ \(by .*\)$/, "")} ${Math.round(l.matchRate * 100)}% matched`).join(" · ");
    });

    // 6. Metrics were created with the models; report them and add the data-health model.
    let healthModel: { model: DataModel; metrics: Record<string, Metric> } | null = null;
    await step("metrics", () => {
      const hrows = healthRows(ws);
      const firstSrc = sources()[0];
      if (hrows.length && firstSrc) {
        const hds = syntheticDataset(ws, "Document inventory (generated)", firstSrc.id, hrows, HEALTH.key, HEALTH.label);
        const { model, metrics } = upsertDomainModel(ws, HEALTH, [hds]);
        buildModel(model, ws, true);
        healthModel = { model, metrics: Object.fromEntries(metrics.map((m) => [m.name, m])) };
      }
      const all = list<Metric>("metric", ws.id);
      return `${all.length} governed metrics · ${all.filter((m) => m.type === "ratio").length} ratios recomputed at every level`;
    });

    // 7. Dashboards: executive + one or more per area + data health.
    await step("dashboards", () => {
      addDerivedModels(ws);
      const sorted = domainModels.slice().sort((a, b) => AREA_ORDER.indexOf(a.d.key) - AREA_ORDER.indexOf(b.d.key));
      const goal = (ws.goal || "").toLowerCase();
      if (goal) sorted.sort((a, b) => Number(b.d.keywords.test(goal)) - Number(a.d.keywords.test(goal)));
      const boards: Dashboard[] = [];
      const ex = executiveBoard(ws, sorted.filter((x) => x.d.key !== "skills"));
      if (ex) boards.push(ex);
      const seen = new Set<string>();
      let order = 1;
      for (const x of sorted) for (const bt of x.d.dashboards) {
        const b = boardFrom(ws, x.d.area, bt, x.model, x.metrics, seen, order++);
        if (b) boards.push(b);
      }
      for (const m of list<DataModel>("model", ws.id).filter((m) => (m.domain || "").startsWith("custom_"))) {
        const metrics = list<Metric>("metric", ws.id).filter((x) => x.modelId === m.id);
        if (!metrics.length || !modelRows(m.id).length) continue;
        const b = templateDashboard(ws, m, metrics, m.label);
        b.key = `auto_${m.name}`;
        b.area = "Data";
        b.order = 40;
        boards.push(b);
      }
      const hm = healthModel as { model: DataModel; metrics: Record<string, Metric> } | null;
      if (hm) {
        const b = boardFrom(ws, "Data health", HEALTH.dashboards[0], hm.model, hm.metrics, seen, 99);
        if (b) boards.push(b);
      }
      const existing = list<Dashboard>("dashboard", ws.id);
      const keep = new Set<string>();
      let kept = 0;
      for (const b of boards) {
        const prev = existing.find((e) => e.key === b.key);
        if (prev?.edited) { keep.add(prev.id); kept++; continue; }
        b.id = prev?.id || newId("dsh");
        if (prev?.shareToken) b.shareToken = prev.shareToken;
        put("dashboard", ws.id, b);
        keep.add(b.id);
      }
      for (const e of existing) if (e.key && !e.edited && !keep.has(e.id)) del("dashboard", e.id, ws.id);
      return `${boards.length} dashboards${kept ? ` (${kept} you edited were kept as they are)` : ""} · ${boards.reduce((a, b) => a + b.widgets.length, 0)} charts and KPIs`;
    });

    // 8. Findings: deterministic, every number traceable to rows and documents.
    await step("findings", async () => {
      generateFindings(ws, domainModels, links);
      addGenericFindings(ws, list<Dataset>("dataset", ws.id));
      addDeepFindings(ws);
      addReconciliation(ws);
      addSegmentFindings(ws);
      addBriefingFindings(ws, domainModels.find((x) => x.d.key === "briefing")?.model);
      const fs_ = list<import("@shared/schema").Finding>("finding", ws.id);
      await projectNarrative(ws, domainModels, fs_);
      const risks = fs_.filter((f) => f.severity === "risk").length;
      const watch = fs_.filter((f) => f.severity === "watch").length;
      return `${fs_.length} findings · ${risks} risk${risks === 1 ? "" : "s"} · ${watch} to watch`;
    });

    // 9. The organised project folder on disk.
    await step("folder", () => {
      const r = writeProjectFolder(ws);
      ws.folderPath = r.root;
      return `${r.files} files written to ${path.relative(DATA_DIR, r.root)}`;
    });

    run.finishedAt = new Date().toISOString();
    run.progress = 1;
    ws.status = "ready";
    saveWs(ws);
    audit(ws.id, "analysis.finished", `${run.documents} documents → ${list<Dashboard>("dashboard", ws.id).length} dashboards`);
  } catch (e: any) {
    run.error = e?.message || String(e);
    run.finishedAt = new Date().toISOString();
    ws.status = "failed";
    saveWs(ws);
    audit(ws.id, "analysis.failed", run.error!);
    console.error("[autopilot]", e);
  } finally {
    running.delete(wsId);
  }
}
