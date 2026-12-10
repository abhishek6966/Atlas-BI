// Canonical model templates. Companies start from these and edit them, or
// derive a custom model straight from any dataset's columns.
import type {
  ColumnProfile,
  DataModel,
  Dataset,
  Metric,
  ModelField,
} from "@shared/schema";
import { newId } from "./db";

type Tpl = {
  fillFrom?: { field: string; byField: string }[];
  name: string;
  label: string;
  description: string;
  fields: ModelField[];
  timeField?: string;
  currencyField?: string;
  keyFields: string[];
  resolve: { field: string; threshold: number }[];
  metrics: Omit<Metric, "id" | "workspaceId" | "modelId" | "version">[];
};

const f = (
  name: string,
  label: string,
  type: ModelField["type"],
  role: ModelField["role"],
  extra: Partial<ModelField> = {},
): ModelField => ({ name, label, type, role, ...extra });

export const MODEL_TEMPLATES: Record<string, Tpl> = {
  sales: {
    name: "sales",
    label: "Sales",
    description:
      "Order lines from every sales system (e-commerce, ERP, POS, resellers), unified in reporting currency.",
    fields: [
      f("date", "Order date", "date", "time", { required: true }),
      f("order_id", "Order ID", "string", "key"),
      f("customer", "Customer", "string", "dimension"),
      f("product", "Product", "string", "dimension"),
      f("category", "Category", "string", "dimension"),
      f("region", "Country", "string", "dimension"),
      f("channel", "Channel", "string", "dimension"),
      f("quantity", "Quantity", "integer", "measure"),
      f("amount", "Net amount", "money", "measure", {
        required: true,
        description: "Line net amount excluding tax",
      }),
      f("currency", "Currency", "string", "attribute"),
    ],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["order_id", "product"],
    resolve: [{ field: "customer", threshold: 0.9 }],
    fillFrom: [{ field: "category", byField: "product" }],
    metrics: [
      {
        name: "net_revenue",
        label: "Net revenue",
        type: "simple",
        agg: "sum",
        field: "amount",
        format: "currency",
        description: "Sum of line net amounts in reporting currency, after FX.",
        additivity: "additive",
        certified: true,
      },
      {
        name: "orders",
        label: "Orders",
        type: "simple",
        agg: "count_distinct",
        field: "order_id",
        format: "integer",
        description: "Distinct order IDs.",
        additivity: "non_additive",
        certified: true,
      },
      {
        name: "units",
        label: "Units sold",
        type: "simple",
        agg: "sum",
        field: "quantity",
        format: "integer",
        description: "Sum of quantities.",
        additivity: "additive",
      },
      {
        name: "active_customers",
        label: "Active customers",
        type: "simple",
        agg: "count_distinct",
        field: "customer",
        format: "integer",
        description:
          "Distinct golden-record customers with at least one order.",
        additivity: "non_additive",
      },
    ],
  },
  customers: {
    name: "customers",
    label: "Customers",
    description:
      "Customer master data consolidated from CRM, billing and e-commerce.",
    fields: [
      f("name", "Customer", "string", "dimension", { required: true }),
      f("segment", "Segment", "string", "dimension"),
      f("country", "Country", "string", "dimension"),
      f("email", "Email", "string", "attribute"),
      f("since", "Customer since", "date", "time"),
    ],
    timeField: "since",
    keyFields: ["name"],
    resolve: [{ field: "name", threshold: 0.9 }],
    metrics: [
      {
        name: "customer_count",
        label: "Customers",
        type: "simple",
        agg: "count_distinct",
        field: "name",
        format: "integer",
        description: "Distinct golden-record customers.",
        additivity: "non_additive",
      },
    ],
  },
  expenses: {
    name: "expenses",
    label: "Expenses (AP)",
    description:
      "Supplier invoices and receipts captured from PDFs, scans and photos via OCR.",
    fields: [
      f("date", "Invoice date", "date", "time", { required: true }),
      f("vendor", "Vendor", "string", "dimension"),
      f("document_number", "Document no.", "string", "key"),
      f("document_type", "Document type", "string", "dimension"),
      f("amount", "Total amount", "money", "measure", { required: true }),
      f("tax_amount", "Tax", "money", "measure"),
      f("currency", "Currency", "string", "attribute"),
    ],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["vendor", "document_number"],
    resolve: [{ field: "vendor", threshold: 0.9 }],
    metrics: [
      {
        name: "total_spend",
        label: "Total spend",
        type: "simple",
        agg: "sum",
        field: "amount",
        format: "currency",
        description: "Invoice totals in reporting currency.",
        additivity: "additive",
      },
      {
        name: "invoice_count",
        label: "Invoices",
        type: "simple",
        agg: "count",
        format: "integer",
        description: "Number of supplier documents.",
        additivity: "additive",
      },
      {
        name: "tax_paid",
        label: "Tax paid",
        type: "simple",
        agg: "sum",
        field: "tax_amount",
        format: "currency",
        description: "Input tax on supplier invoices.",
        additivity: "additive",
      },
    ],
  },
  inventory: {
    name: "inventory",
    label: "Inventory snapshots",
    description:
      "Daily or monthly stock-on-hand snapshots. Balances are semi-additive: summed across warehouses, never across time.",
    fields: [
      f("date", "Snapshot date", "date", "time", { required: true }),
      f("sku", "SKU", "string", "dimension"),
      f("warehouse", "Warehouse", "string", "dimension"),
      f("on_hand", "On hand", "integer", "measure"),
      f("stock_value", "Stock value", "money", "measure"),
      f("currency", "Currency", "string", "attribute"),
    ],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["date", "sku", "warehouse"],
    resolve: [],
    metrics: [
      {
        name: "units_on_hand",
        label: "Units on hand",
        type: "simple",
        agg: "last",
        field: "on_hand",
        format: "integer",
        description:
          "Units at the latest snapshot in the period (semi-additive).",
        additivity: "semi_additive",
      },
      {
        name: "inventory_value",
        label: "Inventory value",
        type: "simple",
        agg: "last",
        field: "stock_value",
        format: "currency",
        description: "Stock value at the latest snapshot (semi-additive).",
        additivity: "semi_additive",
      },
    ],
  },
};

export function instantiateTemplate(
  workspaceId: string,
  key: string,
): { model: DataModel; metrics: Metric[] } {
  const t = MODEL_TEMPLATES[key];
  const model: DataModel = {
    id: newId("mdl"),
    workspaceId,
    name: t.name,
    label: t.label,
    description: t.description,
    fields: t.fields,
    timeField: t.timeField,
    currencyField: t.currencyField,
    keyFields: t.keyFields,
    dedupeAcrossSources: true,
    resolve: t.resolve,
    fillFrom: t.fillFrom,
    maxRejectRate: 0.05,
  };
  const metrics: Metric[] = t.metrics.map((m) => ({
    ...m,
    id: newId("met"),
    workspaceId,
    modelId: model.id,
    version: 1,
  }));
  if (key === "sales") {
    const rev = metrics.find((m) => m.name === "net_revenue")!;
    const ord = metrics.find((m) => m.name === "orders")!;
    metrics.push({
      id: newId("met"),
      workspaceId,
      modelId: model.id,
      name: "aov",
      label: "Avg order value",
      type: "ratio",
      numerator: rev.id,
      denominator: ord.id,
      format: "currency",
      description:
        "Net revenue ÷ orders. Ratio is recomputed at every grain, never averaged.",
      additivity: "non_additive",
      version: 1,
      certified: true,
    });
  }
  return { model, metrics };
}

const RATE_COL =
  /%|percent|pct|\brate\b|ratio|margin %|score|rating|satisfaction|nps|probability|utili[sz]ation|\bshare\b|retain|retention|churn|conversion|attainment|occupancy|yield/i;

/** Numbers of a column as plain numbers (currency symbols, % and thousands separators removed). */
const colNumbers = (col?: {
  samples?: string[];
  min?: string | number;
  max?: string | number;
}) =>
  [col?.min, col?.max, ...(col?.samples || [])]
    .map((v) => Number(String(v ?? "").replace(/[%\s,$€£]/g, "")))
    .filter((v) => String(v) !== "NaN" && isFinite(v));

/**
 * A field that behaves like a rate even without a telling name: every value sits between 0 and 1
 * (a share, retention or probability) and at least one has decimals. Adding such values up is meaningless.
 */
const looksLikeFraction = (col?: ColumnProfile) => {
  const v = colNumbers(col);
  return (
    v.length >= 2 &&
    v.every((x) => x >= 0 && x <= 1.5) &&
    v.some((x) => x !== Math.round(x))
  );
};

const isRate = (f: ModelField, col?: ColumnProfile) =>
  RATE_COL.test(f.label) || (f.type !== "money" && looksLikeFraction(col));

/** Build a custom model directly from a dataset's profiled columns. */
export function modelFromDataset(
  workspaceId: string,
  ds: Dataset,
  label: string,
): { model: DataModel; metrics: Metric[] } {
  const used = new Set<string>();
  const fields: ModelField[] = ds.columns.map((c) => {
    let name =
      c.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "") || "col";
    while (used.has(name)) name += "_2";
    used.add(name);
    const numeric = ["number", "integer", "money"].includes(c.inferredType);
    const idLike =
      /(?:^|_)(id|code|number|no|key)$/i.test(c.name) || /\bid\b/i.test(c.name);
    const role: ModelField["role"] =
      c.inferredType === "date"
        ? "time"
        : numeric
          ? "measure"
          : idLike && c.distinct > Math.max(5, ds.rowCount * 0.5)
            ? "key"
            : "dimension";
    const unit =
      c.inferredType === "money"
        ? "currency"
        : /%|percent|pct/i.test(c.name)
          ? "percent"
          : numeric && /qty|quantity|count|units|hours/i.test(c.name)
            ? "count"
            : undefined;
    return {
      name,
      label: c.name,
      type: c.inferredType === "boolean" ? "string" : c.inferredType,
      role,
      description: unit
        ? `Inferred ${role}. Unit: ${unit}.`
        : `Inferred ${role} from the column's values.`,
    };
  });
  const model: DataModel = {
    id: newId("mdl"),
    workspaceId,
    name: label.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    label,
    description: `Custom model derived from ${ds.name}.`,
    fields,
    timeField: fields.find((f) => f.role === "time")?.name,
    currencyField: fields.find((f) => /currency|curr|ccy/.test(f.name))?.name,
    keyFields: fields
      .filter((f) => f.role === "key")
      .map((f) => f.name)
      .slice(0, 3),
    dedupeAcrossSources: false,
    resolve: [],
    maxRejectRate: 0.05,
  };
  const metrics: Metric[] = [
    {
      id: newId("met"),
      workspaceId,
      modelId: model.id,
      name: "row_count",
      label: `${label} records`,
      type: "simple",
      agg: "count",
      format: "integer",
      description: "Number of rows.",
      additivity: "additive",
      version: 1,
    },
    ...fields
      .filter((f) => f.role === "measure")
      .slice(0, 6)
      .map((f, i) => {
        // Rates, scores and percentages are averaged, never summed (a sum of margins is meaningless).
        const col = ds.columns.find((c) => c.name === f.label) || ds.columns[i];
        if (!isRate(f, col)) return null;
        const max = Math.max(
          ...[col?.max, ...(col?.samples || [])]
            .map((v) =>
              Math.abs(Number(String(v ?? "").replace(/[%\s,]/g, ""))),
            )
            .filter((v) => isFinite(v)),
        );
        const isPct =
          /%|percent|pct|rate|ratio|margin|share|utili[sz]ation|retain|retention|churn|conversion|attainment|occupancy/i.test(
            f.label,
          ) || looksLikeFraction(col);
        const fraction = isPct && isFinite(max) && max <= 1.5;
        const text = String(col?.samples?.[0] ?? "");
        const pctText = /%/.test(text);
        return {
          id: newId("met"),
          workspaceId,
          modelId: model.id,
          name: `avg_${f.name}`,
          label: `Avg ${f.label}`,
          type: "simple" as const,
          agg: "avg" as const,
          field: f.name,
          format: (fraction || (pctText && isFinite(max) && max <= 1.5)
            ? "percent"
            : "number") as Metric["format"],
          description: `Average of ${f.label}.`,
          additivity: "non_additive" as const,
          version: 1,
        } as Metric;
      })
      .filter((m): m is Metric => !!m),
    ...fields
      .filter(
        (f) =>
          f.role === "measure" &&
          !isRate(
            f,
            ds.columns.find((c) => c.name === f.label),
          ),
      )
      .slice(0, 6)
      .map((f) => ({
        id: newId("met"),
        workspaceId,
        modelId: model.id,
        name: `total_${f.name}`,
        label: `Total ${f.label.replace(/^([\w ]+)\.(.+)$/, "$2 ($1)")}`,
        type: "simple" as const,
        agg: "sum" as const,
        field: f.name,
        format: (f.type === "money"
          ? "currency"
          : f.type === "integer"
            ? "integer"
            : "number") as Metric["format"],
        description: `Sum of ${f.label}.`,
        additivity: "additive" as const,
        version: 1,
      })),
  ];
  return { model, metrics };
}
