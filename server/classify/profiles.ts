// Declarative categories. Drop a JSON file in server/profiles/ or set
// ATLAS_PROFILES_DIR and it is picked up with no code change.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DomainDef, MetricTpl } from "../domains";

export interface Cue {
  pattern: string;
  weight: number;
  flags?: string;
  note?: string;
}

export interface CleaningRule {
  /** Collapse repeated whitespace and trim every text field. */
  whitespace?: "collapse";
  numberLocale?: "auto" | "US" | "EU" | "IN";
  dateOrder?: "auto" | "YMD" | "DMY" | "MDY";
  /** Field name → etl transform. */
  transforms?: Record<
    string,
    "trim" | "upper" | "lower" | "title" | "person" | "country" | "abs"
  >;
  /** Drop rows whose field matches one of these values (case-insensitive). */
  dropValues?: { field: string; values: string[] }[];
}

export interface ExtractionSchema {
  /** Canonical fields this category extracts. */
  schema: string[];
  /** For text categories, which statement kinds to keep. */
  insightKinds?: string[];
}

export interface Relationship {
  field: string;
  /** Shared entity kind so this field can join another category. */
  kind: "org" | "person" | "person_id" | "product" | "place" | "document";
  /** Optional "domain.field" this is expected to match. */
  links?: string;
}

export interface SemanticModelSpec {
  entities: string[];
  /** Dimensions, measures and time, with the unit of each measure. */
  grain?: "day" | "week" | "month" | "quarter" | "year";
  keys: string[];
  relationships: Relationship[];
  units?: Record<string, string>;
}

export interface AnalysisSpec {
  kind: "kpi" | "trend" | "ratio" | "anomaly" | "check";
  name: string;
  label?: string;
  field?: string;
  num?: string;
  den?: string;
  grain?: "day" | "week" | "month" | "quarter" | "year";
  /** For a check: which extracted kind or column it watches. */
  match?: string;
  description?: string;
}

export interface VisualSpec {
  type: "kpi" | "line" | "area" | "bar" | "hbar" | "stacked" | "pie" | "table";
  title: string;
  metrics: string[];
  dim?: string;
  series?: string;
  grain?: "day" | "week" | "month" | "quarter" | "year";
  limit?: number;
  span?: 1 | 2 | 3 | 4;
}

export interface CategoryProfile {
  key: string;
  label: string;
  family: "text" | "table";
  area: string;
  keywords?: string[];
  cues?: Cue[];
  negative?: string[];
  questions?: string[];
  fields?: {
    name: string;
    label: string;
    type: string;
    role: string;
    synonyms?: string[];
    unit?: string;
  }[];
  signature?: Record<string, number>;
  required?: string[];
  timeField?: string;
  metrics?: {
    name: string;
    label: string;
    agg?: string;
    field?: string;
    format: string;
    description?: string;
    type?: string;
    num?: string;
    den?: string;
  }[];
  primary?: string;
  /** 1. How the file is recognised. */
  detection?: { keywords?: string[]; cues?: Cue[]; negative?: string[] };
  /** 2. How values are normalised before analysis. */
  cleaning?: CleaningRule;
  /** 3. What is extracted. */
  extraction?: ExtractionSchema;
  /** 4. The semantic model. */
  model?: SemanticModelSpec;
  /** 5. Analyses to run. */
  analyses?: AnalysisSpec[];
  /** 6. Dashboard templates. */
  visuals?: VisualSpec[];
}

function profilesDir(): string {
  const candidates: string[] = [];
  try {
    candidates.push(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../profiles"),
    );
  } catch {
    /* production bundle has no import.meta.url */
  }
  try {
    candidates.push(path.resolve(__dirname, "profiles"));
  } catch {
    /* dev ESM has no __dirname */
  }
  candidates.push(path.resolve(process.cwd(), "server/profiles"));
  return (
    candidates.find((d) => fs.existsSync(path.join(d, "categories.json"))) ||
    candidates[candidates.length - 1]
  );
}
const bundled = profilesDir();

function readJson(file: string): CategoryProfile[] {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(data) ? data : [data];
    return list.filter(
      (p) =>
        p &&
        typeof p.key === "string" &&
        typeof p.label === "string" &&
        (p.family === "text" || p.family === "table"),
    );
  } catch (e) {
    console.warn(`[atlas] skipped profile ${file}: ${(e as Error).message}`);
    return [];
  }
}

let cache: CategoryProfile[] | null = null;

export function loadProfiles(): CategoryProfile[] {
  if (cache) return cache;
  const dirs = [bundled, process.env.ATLAS_PROFILES_DIR].filter(
    (d): d is string => !!d && fs.existsSync(d),
  );
  const files = dirs.flatMap((d) =>
    fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".json"))
      .map((f) => path.join(d, f)),
  );
  const byKey = new Map<string, CategoryProfile>();
  for (const file of files) for (const p of readJson(file)) byKey.set(p.key, p);
  cache = Array.from(byKey.values());
  return cache;
}

export function resetProfiles() {
  cache = null;
}

const T = "__time";

export function profileByKey(key: string): CategoryProfile | undefined {
  return loadProfiles().find((p) => p.key === key);
}

/** Entity kind declared by a profile, so mixed categories can be joined. */
export function profileEntityKind(
  domain: string,
  field: string,
): string | undefined {
  const rel = profileByKey(domain)?.model?.relationships?.find(
    (r) => r.field === field,
  );
  return rel?.kind;
}

export function tableDomainsFromProfiles(): DomainDef[] {
  return loadProfiles()
    .filter((p) => p.family === "table" && p.fields?.length)
    .map((p) => {
      const fields = p.fields!.map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type as any,
        role: f.role as any,
        synonyms: f.synonyms || [],
        description: f.unit ? `Unit: ${f.unit}.` : undefined,
      }));
      const fromAnalyses = (p.analyses || []).filter(
        (a) => a.kind === "kpi" || a.kind === "ratio",
      );
      const metricSrc = p.metrics?.length
        ? p.metrics
        : fromAnalyses.length
          ? fromAnalyses.map((a) => ({
              name: a.name,
              label: a.label || a.name,
              agg: a.kind === "ratio" ? undefined : "sum",
              field: a.field,
              format: "number",
              description: a.description || a.label || a.name,
              type: a.kind === "ratio" ? "ratio" : "simple",
              num: a.num,
              den: a.den,
            }))
          : [
              {
                name: "records",
                label: "Records",
                agg: "count",
                format: "integer",
                description: `Rows in ${p.label}.`,
              },
            ];
      const metrics: MetricTpl[] = metricSrc.map((m) => ({
        name: m.name,
        label: m.label,
        type: (m as { type?: "simple" | "ratio" }).type,
        agg:
          (m.agg as MetricTpl["agg"]) ||
          ((m as { type?: string }).type === "ratio" ? undefined : "count"),
        field: m.field,
        num: (m as { num?: string }).num,
        den: (m as { den?: string }).den,
        format: m.format as MetricTpl["format"],
        description: m.description || m.label,
        good: "neutral" as const,
      }));
      const primary = p.primary || metrics[0].name;
      const dim = fields.find((f) => f.role === "dimension");
      const trend = (p.analyses || []).find((a) => a.kind === "trend");
      const widgets = (
        p.visuals?.length
          ? p.visuals
          : [
              {
                type: "kpi" as const,
                title: metrics[0].label,
                metrics: [metrics[0].name],
                span: 1 as const,
              },
              ...(metrics[1]
                ? [
                    {
                      type: "kpi" as const,
                      title: metrics[1].label,
                      metrics: [metrics[1].name],
                      span: 1 as const,
                    },
                  ]
                : []),
              ...(p.timeField
                ? [
                    {
                      type: "area" as const,
                      title: `${metrics[0].label} over time`,
                      metrics: [primary],
                      dim: T,
                      grain: "month" as const,
                      span: 2 as const,
                    },
                  ]
                : []),
              ...(dim
                ? [
                    {
                      type: "hbar" as const,
                      title: `By ${dim.label}`,
                      metrics: [primary],
                      dim: dim.name,
                      limit: 12,
                      span: 2 as const,
                    },
                  ]
                : []),
              {
                type: "table" as const,
                title: `${p.label} detail`,
                metrics: metrics.slice(0, 4).map((m) => m.name),
                dim: dim?.name,
                limit: 25,
                span: 4 as const,
              },
            ]
      ).map((w) => ({
        ...w,
        span: (w.span || 1) as 1 | 2 | 3 | 4,
        dim: w.dim === "__time" ? T : w.dim,
      }));
      const entities = p.model?.entities || (dim ? [dim.name] : []);
      return {
        key: p.key,
        label: p.label,
        area: p.area,
        noun: entities[0]?.replace(/_/g, " ") || "record",
        description: p.label,
        keywords: new RegExp(
          (p.detection?.keywords || p.keywords || []).length
            ? `\\b(${(p.detection?.keywords || p.keywords || []).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`
            : "^$",
          "i",
        ),
        fields,
        signature:
          p.signature ||
          Object.fromEntries(fields.slice(0, 4).map((f) => [f.name, 1])),
        required: p.required || [],
        timeField: p.timeField,
        keyFields: p.model?.keys || [],
        resolve: (p.model?.relationships || [])
          .filter((r) => r.kind === "person" || r.kind === "org")
          .map((r) => ({ field: r.field, threshold: 0.9 })),
        metrics,
        primary,
        headline: [primary],
        trend: trend
          ? {
              metric:
                trend.name === primary ||
                metrics.some((m) => m.name === trend.name)
                  ? trend.name
                  : primary,
              grain: trend.grain || p.model?.grain || "month",
              type: "area" as const,
              title: trend.label || `${p.label} over time`,
            }
          : undefined,
        entityFields: entities,
        dashboards: [
          {
            key: p.key,
            name: p.label,
            description: `Automatic view of ${p.label.toLowerCase()}.`,
            needs: [],
            widgets,
          },
        ],
        questions: p.questions || [],
      };
    });
}
