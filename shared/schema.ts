// Atlas BI — shared domain types used by the server, the React client and the
// offline HTML export runtime. Persistence is a JSON document store in SQLite
// (see server/db.ts), so these interfaces are the canonical schema.

export type FieldType = "string" | "number" | "integer" | "date" | "boolean" | "money";
export type FieldRole = "dimension" | "measure" | "time" | "key" | "attribute";

export interface Workspace {
  id: string;
  name: string;
  industry: string;
  country: string;
  baseCurrency: string;
  timezone: string;
  locale: string;
  fiscalYearStartMonth: number; // 1-12
  /** FX rates: units of base currency per 1 unit of the foreign currency. */
  fxRates: Record<string, number>;
  fxRateType: "average" | "closing";
  /** What the AI is allowed to see. schema_only = column names + types; samples = + 5 masked sample values; full = raw rows. */
  aiPolicy: "schema_only" | "samples" | "full";
  aiMode: "best_quality" | "balanced" | "lowest_cost";
  aiMonthlyTokenBudget: number;
  createdAt: string;
  // ---- Analysis project fields (a project is an isolated workspace) ----
  /** Company this analysis project belongs to; many projects can share one company. */
  company?: string;
  /** Optional plain-language goal the user typed ("what do you want to find out?"). */
  goal?: string;
  /** Title generated from what the documents turned out to contain. */
  title?: string;
  summary?: string;
  status?: "draft" | "analyzing" | "ready" | "failed";
  analysis?: AnalysisRun;
  copiedFrom?: string;
  updatedAt?: string;
  /** Questions this project's data can answer ("More you can ask"). */
  questions?: string[];
  /** Where the organised project folder lives on disk. */
  folderPath?: string;
  /** Browser session or local owner. Projects are hidden from every other owner. */
  ownerId?: string;
  period?: { from: string; to: string };
  areas?: string[];
}

export interface AnalysisStep {
  key: string;
  label: string;
  status: "pending" | "running" | "done" | "warn" | "failed";
  detail: string;
}

export interface AnalysisRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  steps: AnalysisStep[];
  progress: number; // 0..1
  error?: string;
  documents: number;
}

/** An evidence-backed observation. Every number is computed from published model rows. */
export interface Finding {
  id: string;
  workspaceId: string;
  domain: string;
  modelId?: string;
  severity: "positive" | "info" | "watch" | "risk";
  category: "headline" | "trend" | "concentration" | "anomaly" | "quality" | "link" | "threshold" | "coverage" | "goal";
  title: string;
  detail: string;
  value?: string;
  /** How the number was calculated, in plain words (metric definition, filter, period). */
  basis: string;
  sources: string[];
  rows: number;
  rank: number;
}

/** How two documents/models connect (shared customers, employees, vendors...). */
export interface DataLink {
  id: string;
  workspaceId: string;
  fromModelId: string;
  fromField: string;
  toModelId: string;
  toField: string;
  label: string;
  matchRate: number; // share of distinct from-values found in the to-model
  matched: number;
  distinct: number;
  unmatchedSamples: string[];
  enriched: string[]; // labels of attributes copied across
  /** Values in the to-model that never appear in the from-model (e.g. CRM accounts with no orders). */
  reverseUnmatched?: number;
  reverseSamples?: string[];
  kind?: string;
}

export interface DeriveRule {
  field: string;
  kind: "multiply" | "subtract" | "coalesce_diff" | "classify" | "if_true" | "days_since" | "sign_split" | "last_in_group" | "scale" | "month_of";
  args: string[];
}

export interface LookupRule {
  fromModelId: string;
  fromField: string; // key in the other model
  onField: string; // key in this model
  take: { field: string; as: string }[];
}

export interface ColumnProfile {
  name: string;
  inferredType: FieldType;
  nullRate: number;
  distinct: number;
  samples: string[];
  min?: string | number;
  max?: string | number;
  numberLocale?: "US" | "EU";
  dateOrder?: "YMD" | "DMY" | "MDY";
}

export interface SourceFile {
  id: string;
  workspaceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: "table" | "document";
  status: "processing" | "ready" | "needs_review" | "failed";
  method: string; // e.g. "csv", "xlsx", "pdf-text", "pdf-ocr", "image-ocr", "docx"
  ocrConfidence?: number;
  pageCount?: number;
  text?: string; // extracted text for documents (truncated)
  extracted?: Record<string, any>; // extracted document fields
  fieldConfidence?: Record<string, number>;
  extractionMethod?: "rules" | "ai";
  warnings: string[];
  datasetIds: string[];
  checksum: string;
  uploadedAt: string;
  error?: string;
  /** What the user said this document is (optional). */
  userHint?: string;
  /** Short display label derived from the hint or the file name. */
  label?: string;
  storedPath?: string;
  /** What the platform recognised the file as. */
  detected?: { domain: string; label: string; confidence: number; reasons: string[] };
}

export interface ColumnMap {
  source?: string; // source column
  constant?: string; // or constant value
  transform?: "none" | "trim" | "upper" | "lower" | "title" | "negate" | "abs" | "country" | "person";
  /** Optional second source column to multiply by (e.g. unit price × quantity). */
  multiplyBy?: string;
}

export interface DatasetMapping {
  modelId: string;
  columns: Record<string, ColumnMap>; // target field -> mapping
  numberLocale: "auto" | "US" | "EU";
  dateOrder: "auto" | "YMD" | "DMY" | "MDY";
  filters: Filter[]; // row filters applied on SOURCE columns before mapping
  suggestedBy?: "rules" | "ai" | "user";
  confidence?: Record<string, number>;
}

export interface Dataset {
  id: string;
  workspaceId: string;
  sourceId: string;
  name: string;
  rowCount: number;
  columns: ColumnProfile[];
  mapping?: DatasetMapping;
  lastRunAt?: string;
  lastRunStats?: { input: number; output: number; rejected: number; errors: string[]; placeholders?: number; conflicts?: number };
  domain?: string;
  domainLabel?: string;
  domainConfidence?: number;
  domainReasons?: string[];
  /** Automatic decisions taken while mapping (shown to the user as assumptions). */
  autoNotes?: string[];
  /** Full row count when the stored rows are a summary of a larger file. */
  sourceRows?: number;
  stats?: {
    sourceRows: number;
    summarized: boolean;
    sums: Record<string, number>;
    byMonth: { month: string; rows: number; sums: Record<string, number> }[];
    top: { column: string; measure: string; values: { value: string; total: number; rows: number }[] }[];
    correlations: { a: string; b: string; r: number }[];
  };
}

export interface ModelField {
  name: string;
  label: string;
  type: FieldType;
  role: FieldRole;
  required?: boolean;
  description?: string;
  synonyms?: string[];
}

export interface EntityResolutionRule {
  field: string;
  threshold: number; // 0..1 Jaro-Winkler similarity on normalized keys
}

export interface DataModel {
  id: string;
  workspaceId: string;
  name: string;
  label: string;
  description: string;
  fields: ModelField[];
  timeField?: string;
  currencyField?: string; // field holding the ISO currency of money fields
  keyFields: string[]; // dedupe key across sources (in addition to _source)
  dedupeAcrossSources: boolean;
  resolve: EntityResolutionRule[];
  /** Cross-source attribute completion: fill blank `field` from the most common value seen for the same `byField`. */
  fillFrom?: { field: string; byField: string }[];
  /** Fraction of rejected rows above which a publish is blocked (write-audit-publish). */
  maxRejectRate: number;
  /** Business area this model was recognised as (sales, pipeline, workforce...). */
  domain?: string;
  derive?: DeriveRule[];
  lookups?: LookupRule[];
}

export interface QualityCheck {
  name: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface EntityCluster {
  masterId: string;
  field: string;
  golden: string;
  members: { value: string; count: number; sources: string[]; score: number }[];
}

export interface ModelBuild {
  id: string;
  modelId: string;
  workspaceId: string;
  status: "published" | "blocked" | "failed";
  startedAt: string;
  finishedAt: string;
  inputRows: number;
  outputRows: number;
  rejectedRows: number;
  duplicatesRemoved: number;
  fxConverted: number;
  entitiesMerged: number;
  valuesFilled: number;
  checks: QualityCheck[];
  sources: { datasetId: string; name: string; rows: number }[];
  clusters: EntityCluster[];
  rejects: { datasetId: string; row: number; reason: string }[];
}

export interface Filter {
  field: string;
  op: "eq" | "neq" | "in" | "nin" | "gt" | "gte" | "lt" | "lte" | "contains" | "between";
  value: any;
}

export type Agg = "sum" | "count" | "count_distinct" | "avg" | "min" | "max" | "median" | "last";

export interface Metric {
  id: string;
  workspaceId: string;
  modelId: string;
  name: string;
  label: string;
  type: "simple" | "ratio" | "share";
  agg?: Agg;
  field?: string;
  filters?: Filter[];
  numerator?: string; // metric id
  denominator?: string; // metric id
  format: "number" | "integer" | "currency" | "percent";
  description: string;
  additivity: "additive" | "semi_additive" | "non_additive";
  version: number;
  certified?: boolean;
  /** Whether an increase is good news (revenue) or bad news (costs). */
  goodDirection?: "up" | "down" | "neutral";
  /** share: fraction of the numerator metric held by the top `shareTop` values of `shareField` (concentration). */
  shareField?: string;
  shareTop?: number;
}

export type TimeGrain = "day" | "week" | "month" | "quarter" | "year";

export interface QuerySpec {
  modelId: string;
  metrics: string[];
  dimensions?: string[];
  timeGrain?: TimeGrain;
  filters?: Filter[];
  dateRange?: { from?: string; to?: string };
  sort?: { by: string; dir: "asc" | "desc" };
  limit?: number;
  /** Natural order of the first dimension's values (e.g. pipeline stages); unknown values follow. */
  order?: string[];
  /** Row-level detail: return the filtered rows themselves, these columns only. */
  detail?: { columns: string[] };
}

export interface QueryColumn {
  name: string;
  label: string;
  kind: "dimension" | "metric";
  format?: Metric["format"];
}

export interface QueryResult {
  columns: QueryColumn[];
  rows: Record<string, any>[];
  totals: Record<string, number | null>;
  rowCount: number;
  truncated: boolean;
}

export type WidgetType =
  | "kpi"
  | "line"
  | "area"
  | "bar"
  | "hbar"
  | "stacked"
  | "pie"
  | "table"
  // 3.2.0 additions. Older saved dashboards only use the types above and keep rendering unchanged.
  | "scatter"
  | "heatmap"
  | "funnel"
  | "treemap"
  | "gauge"
  | "waterfall"
  | "map"
  | "combo"
  | "radar";

export const WIDGET_TYPES: WidgetType[] = ["kpi", "line", "area", "bar", "hbar", "stacked", "pie", "table", "scatter", "heatmap", "funnel", "treemap", "gauge", "waterfall", "map", "combo", "radar"];

/** Colour presets; every preset is defined for light and dark mode. */
export type PaletteName = "vibrant" | "classic" | "pastel" | "colorblind";

export interface Widget {
  id: string;
  type: WidgetType;
  title: string;
  modelId: string;
  metrics: string[];
  dimension?: string; // category dimension; "__time" uses the model time field
  series?: string; // second dimension for stacked charts
  timeGrain?: TimeGrain;
  limit?: number;
  span: 1 | 2 | 3 | 4; // grid columns out of 4
  filters?: Filter[];
  /** One line on why the recommendation engine (or a category profile) picked this chart. */
  reason?: string;
  /** line / area: draw a least-squares trend line. */
  showTrend?: boolean;
  /** line / area: draw a dashed forecast with a shaded 95% band. */
  showForecast?: boolean;
  /** funnel: stage order, top to bottom. Bars and tables by the same field also follow it. Missing → order by value. */
  order?: string[];
  /** combo: draw the running share of the total (Pareto 80/20) as the line. */
  pareto?: boolean;
  /** table: row-level detail with these fields as columns (instead of a grouped table). */
  columns?: string[];
  /** table with columns: initial sort. */
  sortBy?: { by: string; dir: "asc" | "desc" };
  /** gauge: fixed target value (same unit as the metric). */
  target?: number;
  /** gauge: top of the scale when the metric isn't a 0–1 rate (e.g. 100 for a 0–100 score). */
  max?: number;
  /** gauge: metric id whose value is the target (e.g. budget). */
  targetMetric?: string;
  /** waterfall: contribution (parts build to a total), variance (metric 2 → metric 1 by category) or change (previous → latest period by series). */
  mode?: "contribution" | "variance" | "change";
  /** map: which bundled map to draw; detected from the values when missing. */
  geo?: "world" | "us";
  /** Colour preset for this widget; falls back to the dashboard's, then "vibrant". */
  palette?: PaletteName;
}

export interface DashboardFilter {
  field: string;
  label: string;
}

export interface Dashboard {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  filters: DashboardFilter[];
  widgets: Widget[];
  shareToken?: string;
  updatedAt: string;
  createdBy: "user" | "template" | "ai";
  /** Stable key for auto-generated dashboards so re-analysis updates instead of duplicating. */
  key?: string;
  area?: string;
  order?: number;
  edited?: boolean;
  /** Colour preset for every chart on this dashboard (default "vibrant"). */
  palette?: PaletteName;
}

// ---------- AI Provider Hub ----------

export type AiTask =
  | "column_mapping"
  | "doc_extraction"
  | "nl_query"
  | "dashboard_generation"
  | "insights"
  | "embeddings";

export interface DiscoveredModel {
  id: string;
  displayName: string;
  capabilities: string[]; // chat, json, vision, long_context, reasoning, embeddings, tools
  contextWindow?: number;
  quality: number; // 0-100
  costTier: number; // 1 (cheap) .. 5 (expensive)
  speed: number; // 0-100
  deprecated?: boolean;
  source: "api" | "registry" | "heuristic";
}

export interface AiConnection {
  id: string;
  workspaceId: string;
  providerId: string;
  providerName: string;
  label: string;
  keyHint: string; // e.g. "sk-ant-…9f3a"
  baseUrl?: string;
  region?: string;
  status: "active" | "invalid" | "rate_limited" | "no_credit";
  lastTestedAt: string;
  lastTestMessage: string;
  generationVerified: boolean;
  models: DiscoveredModel[];
  createdAt: string;
}

export interface TaskAssignment {
  task: AiTask;
  connectionId?: string;
  modelId?: string;
  pinned: boolean;
  score?: number;
  reason: string;
  fallbacks: { connectionId: string; modelId: string }[];
}

export interface AiUsage {
  id: string;
  workspaceId: string;
  at: string;
  task: AiTask;
  connectionId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface AuditEvent {
  id: string;
  workspaceId: string;
  at: string;
  action: string;
  detail: string;
}
