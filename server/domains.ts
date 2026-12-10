// Domain library: what the platform knows about common business documents.
// Each domain describes how to recognise a document (column synonyms in many
// languages, keywords), the canonical fields, derived fields, governed
// metrics, the dashboards worth building and the questions it can answer.
// Nothing here is company-specific; every company's files are matched
// against this library and anything unrecognised falls back to a model
// derived from the file's own columns.
import type { DeriveRule, Filter, Metric, ModelField, TimeGrain, WidgetType } from "@shared/schema";
import { classifyText } from "./classify/text";
import { tableDomainsFromProfiles } from "./classify/profiles";

export interface MetricTpl {
  name: string;
  label: string;
  type?: "simple" | "ratio";
  agg?: Metric["agg"];
  field?: string;
  filters?: Filter[];
  num?: string;
  den?: string;
  format: Metric["format"];
  description: string;
  good?: Metric["goodDirection"];
  additivity?: Metric["additivity"];
  needs?: string[];
}
export interface WidgetTpl {
  type: WidgetType;
  title: string;
  metrics: string[];
  dim?: string; // field name or "__time"
  series?: string;
  grain?: TimeGrain;
  limit?: number;
  span: 1 | 2 | 3 | 4;
  needs?: string[];
  /** waterfall mode, gauge target (value or metric name). */
  mode?: "contribution" | "variance" | "change";
  target?: number;
  targetMetric?: string;
}
export interface BoardTpl {
  key: string;
  name: string;
  description: string;
  needs: string[];
  widgets: WidgetTpl[];
}
export interface DomainDef {
  key: string;
  label: string; // model label
  area: string; // short business area name used in titles
  noun: string; // singular entity noun for linked attributes ("customer")
  description: string;
  keywords: RegExp; // matched against the user's hint, file and sheet names
  fields: ModelField[];
  /** Field → weight. Recognition score = weighted share of these fields found. */
  signature: Record<string, number>;
  required: string[];
  timeField?: string;
  currencyField?: string;
  keyFields: string[];
  resolve: { field: string; threshold: number }[];
  fillFrom?: { field: string; byField: string }[];
  derive?: (DeriveRule & { label: string; type: ModelField["type"]; role: ModelField["role"] })[];
  metrics: MetricTpl[];
  primary: string;
  headline: string[]; // metrics for the executive dashboard, in priority order
  trend?: { metric: string; grain: TimeGrain; type: WidgetType; title: string };
  /** Field that identifies one entity per row when this domain is a master list. */
  masterKey?: string;
  /** Attributes other documents may borrow through a link (e.g. customer segment). */
  enrich?: string[];
  /** Fields that refer to entities other documents may also mention. */
  entityFields: string[];
  concentration?: { field: string; metric: string; noun: string }[];
  dashboards: BoardTpl[];
  questions: string[];
}

const f = (name: string, label: string, type: ModelField["type"], role: ModelField["role"], synonyms: string[] = [], extra: Partial<ModelField> = {}): ModelField => ({ name, label, type, role, synonyms, ...extra });
const CUR = ["currency", "curr", "currency code", "ccy", "waehrung", "währung", "moneda", "devise", "valuta"];
const T = "__time";

export const DOMAINS: DomainDef[] = [
  // ------------------------------------------------------------------ SALES
  {
    key: "sales",
    label: "Sales",
    area: "Sales",
    noun: "order",
    description: "Order or invoice lines to customers from every sales system, unified in the reporting currency.",
    keywords: /\b(sales|orders?|order lines?|shop(ify)?|e-?commerce|revenue|invoic(e|es|ing) to customers|billing|pos|wholesale|umsatz|ventas|verkauf|faktur|vbrp)\b/i,
    fields: [
      f("date", "Order date", "date", "time", ["order date", "orderdate", "created at", "created", "transaction date", "invoice date", "posting date", "doc date", "sale date", "datum", "fecha", "buchungsdatum", "belegdatum", "date"], { required: true }),
      f("order_id", "Order ID", "string", "key", ["order id", "order number", "order no", "order", "invoice number", "invoice no", "invoice", "document number", "doc no", "belegnummer", "transaction id", "txn id", "receipt no", "name"]),
      f("customer", "Customer", "string", "dimension", ["customer", "customer name", "client", "client name", "account", "account name", "buyer", "sold to", "bill to", "kunde", "cliente", "billing name", "company"]),
      f("product", "Product", "string", "dimension", ["product", "product name", "item", "item name", "sku", "material", "lineitem name", "artikel", "producto", "line item", "description", "service"]),
      f("category", "Category", "string", "dimension", ["category", "product category", "product type", "product group", "group", "material group", "family", "kategorie", "warengruppe", "line"]),
      f("region", "Country", "string", "dimension", ["country", "billing country", "ship country", "region", "territory", "market", "land", "pais", "state", "province"]),
      f("channel", "Channel", "string", "dimension", ["channel", "sales channel", "store", "marketplace", "vertriebsweg"]),
      f("salesperson", "Salesperson", "string", "dimension", ["salesperson", "sales rep", "rep", "account manager", "seller", "verkäufer"]),
      f("quantity", "Quantity", "integer", "measure", ["quantity", "qty", "units", "lineitem quantity", "menge", "cantidad", "pieces", "volume"]),
      f("amount", "Net amount", "money", "measure", ["net amount", "line total", "amount", "revenue", "sales", "net sales", "net value", "nettowert", "betrag", "importe", "total", "value", "subtotal", "lineitem price", "price"], { required: true, description: "Line net amount excluding tax" }),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { date: 1, amount: 2, customer: 1.2, product: 1.2, quantity: 1, order_id: 0.8 },
    required: ["date", "amount"],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["order_id", "product"],
    resolve: [{ field: "customer", threshold: 0.9 }],
    fillFrom: [{ field: "category", byField: "product" }],
    metrics: [
      { name: "net_revenue", label: "Net revenue", agg: "sum", field: "amount", format: "currency", description: "Sum of line net amounts in the reporting currency after FX conversion.", good: "up" },
      { name: "orders", label: "Orders", agg: "count_distinct", field: "order_id", format: "integer", description: "Distinct order or invoice numbers.", good: "up", additivity: "non_additive", needs: ["order_id"] },
      { name: "units", label: "Units sold", agg: "sum", field: "quantity", format: "integer", description: "Sum of quantities.", good: "up", needs: ["quantity"] },
      { name: "active_customers", label: "Active customers", agg: "count_distinct", field: "customer", format: "integer", description: "Distinct customers (after merging spelling variants) with at least one order.", good: "up", additivity: "non_additive", needs: ["customer"] },
      { name: "aov", label: "Avg order value", type: "ratio", num: "net_revenue", den: "orders", format: "currency", description: "Net revenue ÷ orders, recomputed at every level (never averaged).", good: "up", additivity: "non_additive", needs: ["order_id"] },
    ],
    primary: "net_revenue",
    headline: ["net_revenue", "aov"],
    trend: { metric: "net_revenue", grain: "month", type: "area", title: "Net revenue per month" },
    entityFields: ["customer", "product"],
    concentration: [{ field: "customer", metric: "net_revenue", noun: "customer" }, { field: "product", metric: "net_revenue", noun: "product" }],
    dashboards: [
      {
        key: "sales_performance", name: "Sales performance", description: "Revenue, orders and order value over time and by channel and country.", needs: ["amount"],
        widgets: [
          { type: "kpi", title: "Net revenue", metrics: ["net_revenue"], span: 1 },
          { type: "kpi", title: "Orders", metrics: ["orders"], span: 1 },
          { type: "kpi", title: "Avg order value", metrics: ["aov"], span: 1 },
          { type: "kpi", title: "Active customers", metrics: ["active_customers"], span: 1 },
          { type: "area", title: "Net revenue per month", metrics: ["net_revenue"], dim: T, grain: "month", span: 3 },
          { type: "pie", title: "Revenue by channel", metrics: ["net_revenue"], dim: "channel", span: 1, needs: ["channel"] },
          { type: "map", title: "Revenue by country", metrics: ["net_revenue"], dim: "region", span: 2, needs: ["region"] },
          { type: "hbar", title: "Revenue by country", metrics: ["net_revenue"], dim: "region", limit: 12, span: 2, needs: ["region"] },
          { type: "stacked", title: "Revenue per quarter by channel", metrics: ["net_revenue"], dim: T, series: "channel", grain: "quarter", span: 2, needs: ["channel"] },
          { type: "bar", title: "Orders per month", metrics: ["orders"], dim: T, grain: "month", span: 2, needs: ["order_id"] },
          { type: "line", title: "Avg order value per month", metrics: ["aov"], dim: T, grain: "month", span: 2, needs: ["order_id"] },
        ],
      },
      {
        key: "sales_mix", name: "Customers & products", description: "Who buys, what sells, and how concentrated revenue is.", needs: ["customer", "product"],
        widgets: [
          { type: "hbar", title: "Top 10 customers by revenue", metrics: ["net_revenue"], dim: "customer", limit: 10, span: 2, needs: ["customer"] },
          { type: "hbar", title: "Top 10 products by revenue", metrics: ["net_revenue"], dim: "product", limit: 10, span: 2, needs: ["product"] },
          { type: "pie", title: "Revenue by category", metrics: ["net_revenue"], dim: "category", span: 1, needs: ["category"] },
          { type: "bar", title: "Units sold by category", metrics: ["units"], dim: "category", span: 1, needs: ["category", "quantity"] },
          { type: "pie", title: "Revenue by customer segment", metrics: ["net_revenue"], dim: "customer_segment", span: 2, needs: ["customer_segment"] },
          { type: "table", title: "Customer league table", metrics: ["net_revenue", "orders", "aov", "units"], dim: "customer", limit: 50, span: 4, needs: ["customer"] },
        ],
      },
    ],
    questions: ["Top 10 customers by revenue", "Net revenue by channel per month", "Units sold by category", "Avg order value by country"],
  },
  // -------------------------------------------------------------- CUSTOMERS
  {
    key: "customers",
    label: "Customers",
    area: "Customers",
    noun: "customer",
    description: "Customer master list (CRM accounts, billing contacts).",
    keywords: /\b(customers?|accounts?|crm accounts|clients?|contacts?|kunden|clientes)\b/i,
    fields: [
      f("name", "Customer", "string", "dimension", ["account name", "customer name", "customer", "client", "company", "company name", "name", "organisation", "organization"], { required: true }),
      f("segment", "Segment", "string", "dimension", ["segment", "industry segment", "tier", "industry", "customer type", "type", "class"]),
      f("country", "Country", "string", "dimension", ["country", "billing country", "land", "pais", "region"]),
      f("owner", "Account owner", "string", "dimension", ["account owner", "owner", "account manager", "sales rep"]),
      f("email", "Email", "string", "attribute", ["email", "e-mail", "email address", "mail"]),
      f("since", "Customer since", "date", "time", ["created date", "customer since", "since", "created", "signup date", "start date", "first order"]),
    ],
    signature: { name: 1.5, segment: 1, email: 1, country: 0.6, since: 0.6 },
    required: ["name"],
    timeField: "since",
    keyFields: ["name"],
    resolve: [{ field: "name", threshold: 0.9 }],
    metrics: [{ name: "customer_count", label: "Customer accounts", agg: "count_distinct", field: "name", format: "integer", description: "Distinct customer accounts after merging spelling variants.", good: "up", additivity: "non_additive" }],
    primary: "customer_count",
    headline: ["customer_count"],
    masterKey: "name",
    enrich: ["segment", "owner"],
    entityFields: ["name"],
    dashboards: [
      {
        key: "customer_base", name: "Customer base", description: "Accounts by segment, country and when they joined.", needs: ["name"],
        widgets: [
          { type: "kpi", title: "Customer accounts", metrics: ["customer_count"], span: 1 },
          { type: "pie", title: "Accounts by segment", metrics: ["customer_count"], dim: "segment", span: 1, needs: ["segment"] },
          { type: "bar", title: "Accounts by country", metrics: ["customer_count"], dim: "country", span: 2, needs: ["country"] },
          { type: "bar", title: "New accounts per quarter", metrics: ["customer_count"], dim: T, grain: "quarter", span: 2, needs: ["since"] },
          { type: "table", title: "Accounts by owner", metrics: ["customer_count"], dim: "owner", span: 2, needs: ["owner"] },
        ],
      },
    ],
    questions: ["Customer accounts by segment", "Customer accounts by country"],
  },
  // --------------------------------------------------------------- PIPELINE
  {
    key: "pipeline",
    label: "Sales pipeline",
    area: "Pipeline",
    noun: "deal",
    description: "Open and closed deals (opportunities) with stage, value, probability and expected close date.",
    keywords: /\b(pipeline|opportunit(y|ies)|deals?|forecast|crm deals|leads?|prospects?|funnel)\b/i,
    fields: [
      f("opp_id", "Deal ID", "string", "key", ["opportunity id", "deal id", "opp id", "id", "record id"]),
      f("opportunity", "Deal", "string", "attribute", ["opportunity name", "deal name", "opportunity", "deal", "title"]),
      f("account", "Account", "string", "dimension", ["account name", "account", "company", "customer", "client", "organisation", "organization", "organization name", "org"]),
      f("stage", "Stage", "string", "dimension", ["stage", "deal stage", "sales stage", "pipeline stage", "opportunity stage", "phase"], { required: true }),
      f("status", "Status", "string", "dimension", ["status", "deal status", "opportunity status", "outcome", "result", "won/lost", "win/loss", "state"]),
      f("probability", "Probability", "number", "measure", ["probability", "probability (%)", "win probability", "likelihood", "confidence"]),
      f("amount", "Deal value", "money", "measure", ["amount", "deal value", "value", "opportunity amount", "expected revenue", "contract value", "total"], { required: true }),
      f("close_date", "Expected close", "date", "time", ["close date", "expected close", "expected close date", "closing date", "close"], { required: true }),
      f("created", "Created", "date", "attribute", ["created date", "created", "open date", "created on", "deal created", "date created", "created at", "creation date", "add time", "opportunity created"]),
      f("owner", "Owner", "string", "dimension", ["opportunity owner", "owner", "deal owner", "sales rep", "rep", "account manager"]),
      f("lead_source", "Lead source", "string", "dimension", ["lead source", "source", "origin", "channel", "source origin", "source channel", "deal source"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { stage: 2, amount: 1, close_date: 1.5, probability: 1.2, opportunity: 0.8, owner: 0.5, status: 0.4 },
    required: ["stage", "amount"],
    timeField: "close_date",
    currencyField: "currency",
    keyFields: ["opp_id"],
    resolve: [{ field: "account", threshold: 0.9 }],
    derive: [
      // Outcome from the stage, or from a separate Status column when the stage doesn't say (first match wins).
      { field: "stage_group", kind: "classify", args: ["stage,status", JSON.stringify([["^(closed[\\s_-]*)?(won|win)\\b|\\bclosed[\\s_-]*won\\b|gewonnen|ganad|\\bsigned\\b|\\bbooked\\b", "Won"], ["\\blost\\b|verloren|perdid|\\bdead\\b|disqualif|declin|reject|cancel|not[\\s_-]*awarded|no[\\s_-]*go|dropped|abandon|unsuccessful", "Lost"], ["on[\\s_-]*hold|\\bhold\\b|paused|suspend|frozen|deferred|parked", "On hold"]]), "Open"], label: "Outcome", type: "string", role: "dimension" },
      { field: "is_open", kind: "classify", args: ["stage_group", JSON.stringify([["^Open$", "Y"]]), "N"], label: "Is open", type: "string", role: "attribute" },
      { field: "is_won", kind: "classify", args: ["stage_group", JSON.stringify([["^Won$", "Y"]]), "N"], label: "Is won", type: "string", role: "attribute" },
      { field: "probability_pct", kind: "scale", args: ["probability"], label: "Probability (0-1)", type: "number", role: "attribute" },
      { field: "open_amount", kind: "if_true", args: ["is_open", "amount"], label: "Open value", type: "money", role: "measure" },
      { field: "weighted_amount", kind: "multiply", args: ["open_amount", "probability_pct"], label: "Weighted value", type: "money", role: "measure" },
      { field: "won_amount", kind: "if_true", args: ["is_won", "amount"], label: "Won value", type: "money", role: "measure" },
      { field: "days_past_close", kind: "days_since", args: ["close_date"], label: "Days past expected close", type: "integer", role: "attribute" },
    ],
    metrics: [
      { name: "open_pipeline", label: "Open pipeline", agg: "sum", field: "open_amount", format: "currency", description: "Value of deals not yet won or lost.", good: "up" },
      { name: "weighted_pipeline", label: "Weighted pipeline", agg: "sum", field: "weighted_amount", format: "currency", description: "Open deal value × stage probability.", good: "up", needs: ["probability"] },
      { name: "won_value", label: "Won value", agg: "sum", field: "won_amount", format: "currency", description: "Value of deals marked won.", good: "up" },
      { name: "deal_count", label: "Deals", agg: "count", format: "integer", description: "Number of deals.", good: "up" },
      { name: "deal_value", label: "Total deal value", agg: "sum", field: "amount", format: "currency", description: "Value of all deals regardless of stage.", good: "up" },
      { name: "won_deals", label: "Won deals", agg: "count", filters: [{ field: "stage_group", op: "eq", value: "Won" }], format: "integer", description: "Deals marked won.", good: "up" },
      { name: "closed_deals", label: "Closed deals", agg: "count", filters: [{ field: "stage_group", op: "in", value: ["Won", "Lost"] }], format: "integer", description: "Deals won or lost.", good: "neutral" },
      { name: "win_rate", label: "Win rate", type: "ratio", num: "won_deals", den: "closed_deals", format: "percent", description: "Won deals ÷ closed (won + lost) deals.", good: "up", additivity: "non_additive" },
      { name: "avg_deal", label: "Avg deal size", type: "ratio", num: "deal_value", den: "deal_count", format: "currency", description: "Total deal value ÷ number of deals.", good: "up", additivity: "non_additive" },
      { name: "open_deals", label: "Open deals", agg: "count", filters: [{ field: "stage_group", op: "eq", value: "Open" }], format: "integer", description: "Deals not yet won, lost or on hold.", good: "up" },
      { name: "avg_open_deal", label: "Avg open deal", type: "ratio", num: "open_pipeline", den: "open_deals", format: "currency", description: "Open pipeline ÷ open deals.", good: "up", additivity: "non_additive" },
      { name: "on_hold_value", label: "On hold value", agg: "sum", field: "amount", filters: [{ field: "stage_group", op: "eq", value: "On hold" }], format: "currency", description: "Value of deals on hold (not counted as open pipeline).", good: "down" },
      { name: "on_hold_deals", label: "Deals on hold", agg: "count", filters: [{ field: "stage_group", op: "eq", value: "On hold" }], format: "integer", description: "Deals on hold.", good: "down" },
      { name: "lost_value", label: "Lost value", agg: "sum", field: "amount", filters: [{ field: "stage_group", op: "eq", value: "Lost" }], format: "currency", description: "Value of deals marked lost.", good: "down" },
      { name: "lost_deals", label: "Lost deals", agg: "count", filters: [{ field: "stage_group", op: "eq", value: "Lost" }], format: "integer", description: "Deals marked lost.", good: "down" },
      { name: "closed_value", label: "Closed value", agg: "sum", field: "amount", filters: [{ field: "stage_group", op: "in", value: ["Won", "Lost"] }], format: "currency", description: "Value of deals won or lost.", good: "neutral" },
      { name: "value_win_rate", label: "Win rate by value", type: "ratio", num: "won_value", den: "closed_value", format: "percent", description: "Won value ÷ closed (won + lost) value.", good: "up", additivity: "non_additive" },
      { name: "avg_won_deal", label: "Avg won deal", type: "ratio", num: "won_value", den: "won_deals", format: "currency", description: "Won value ÷ won deals.", good: "up", additivity: "non_additive" },
      { name: "overdue_deals", label: "Overdue open deals", agg: "count", filters: [{ field: "stage_group", op: "eq", value: "Open" }, { field: "days_past_close", op: "gt", value: 0 }], format: "integer", description: "Open deals whose expected close date has passed.", good: "down" },
    ],
    primary: "open_pipeline",
    headline: ["open_pipeline", "win_rate", "weighted_pipeline", "won_value", "open_deals", "on_hold_value", "lost_value", "avg_open_deal", "deal_value", "won_deals", "lost_deals"],
    trend: { metric: "deal_value", grain: "month", type: "stacked", title: "Deal value by expected close month" },
    entityFields: ["account", "owner"],
    concentration: [{ field: "account", metric: "open_pipeline", noun: "account" }, { field: "account", metric: "won_value", noun: "account" }],
    dashboards: [
      {
        key: "pipeline", name: "Sales pipeline", description: "What is in the pipeline, how likely it is to close, and who owns it.", needs: ["stage", "amount"],
        widgets: [
          { type: "kpi", title: "Open pipeline", metrics: ["open_pipeline"], span: 1 },
          { type: "kpi", title: "Weighted pipeline", metrics: ["weighted_pipeline"], span: 1 },
          { type: "kpi", title: "Win rate", metrics: ["win_rate"], span: 1 },
          { type: "kpi", title: "Overdue open deals", metrics: ["overdue_deals"], span: 1 },
          { type: "funnel", title: "Pipeline funnel by stage", metrics: ["deal_count"], dim: "stage", span: 2 },
          { type: "bar", title: "Deal value by stage", metrics: ["deal_value"], dim: "stage", span: 2 },
          { type: "stacked", title: "Deal value by expected close month", metrics: ["deal_value"], dim: T, series: "stage_group", grain: "month", span: 2 },
          { type: "hbar", title: "Open pipeline by owner", metrics: ["open_pipeline"], dim: "owner", span: 2, needs: ["owner"] },
          { type: "bar", title: "Win rate by lead source", metrics: ["win_rate"], dim: "lead_source", span: 2, needs: ["lead_source"] },
          { type: "table", title: "Accounts by open pipeline", metrics: ["open_pipeline", "weighted_pipeline", "deal_count", "won_value"], dim: "account", limit: 25, span: 4, needs: ["account"] },
        ],
      },
    ],
    questions: ["Open pipeline by stage", "Win rate by owner", "Weighted pipeline by account"],
  },
  // --------------------------------------------------------- SUPPLIER SPEND
  {
    key: "expenses",
    label: "Supplier spend",
    area: "Spend",
    noun: "vendor",
    description: "Supplier invoices, bills and receipts, including scans and photos read with OCR.",
    keywords: /\b(invoices?|bills?|receipts?|expenses?|suppliers?|vendors?|purchases?|payables?|ap|rechnung|factura|facture|spend)\b/i,
    fields: [
      f("date", "Invoice date", "date", "time", ["document date", "invoice date", "bill date", "receipt date", "date", "datum", "fecha"], { required: true }),
      f("vendor", "Vendor", "string", "dimension", ["vendor", "supplier", "seller", "payee", "from", "lieferant", "proveedor", "fournisseur", "merchant"]),
      f("document_number", "Document no.", "string", "key", ["document number", "invoice number", "invoice no", "bill number", "receipt number", "reference"]),
      f("document_type", "Document type", "string", "dimension", ["document type", "doc type", "type"]),
      f("amount", "Total amount", "money", "measure", ["total amount", "total", "amount", "gross amount", "invoice total", "amount due", "betrag", "importe"], { required: true }),
      f("tax_amount", "Tax", "money", "measure", ["tax amount", "tax", "vat", "gst", "mwst", "iva", "tva", "sales tax"]),
      f("due_date", "Due date", "date", "attribute", ["due date", "payment due", "fällig"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { vendor: 2, amount: 1.5, date: 1, tax_amount: 1, document_number: 0.8 },
    required: ["date", "amount"],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["vendor", "document_number"],
    resolve: [{ field: "vendor", threshold: 0.9 }],
    derive: [
      { field: "spend_category", kind: "classify", args: ["vendor", JSON.stringify([["aws|amazon web|azure|google cloud|microsoft|adobe|salesforce|slack|atlassian|zoom|software|saas", "Software & cloud"], ["dhl|fedex|ups|tnt|usps|freight|shipping|logistic|courier", "Shipping & logistics"], ["wework|regus|rent|lease|landlord|propert|facilit", "Rent & facilities"], ["staples|office depot|viking|lyreco|supplies|stationery", "Office supplies"], ["ads|advertis|meta|facebook|linkedin", "Advertising"], ["electric|energy|utility|water|gas|telecom|phone|internet", "Utilities & telecom"]]), "Other"], label: "Spend category", type: "string", role: "dimension" },
    ],
    metrics: [
      { name: "total_spend", label: "Supplier spend", agg: "sum", field: "amount", format: "currency", description: "Invoice and receipt totals in the reporting currency.", good: "down" },
      { name: "invoice_count", label: "Invoices", agg: "count", format: "integer", description: "Number of supplier documents.", good: "neutral" },
      { name: "tax_paid", label: "Tax on purchases", agg: "sum", field: "tax_amount", format: "currency", description: "Tax shown on supplier documents.", good: "neutral", needs: ["tax_amount"] },
      { name: "avg_invoice", label: "Avg invoice", type: "ratio", num: "total_spend", den: "invoice_count", format: "currency", description: "Supplier spend ÷ number of invoices.", good: "neutral", additivity: "non_additive" },
    ],
    primary: "total_spend",
    headline: ["total_spend"],
    trend: { metric: "total_spend", grain: "month", type: "bar", title: "Supplier spend per month" },
    entityFields: ["vendor"],
    concentration: [{ field: "vendor", metric: "total_spend", noun: "vendor" }],
    dashboards: [
      {
        key: "spend", name: "Spend & suppliers", description: "What is being bought, from whom, and how much tax is on it.", needs: ["amount"],
        widgets: [
          { type: "kpi", title: "Supplier spend", metrics: ["total_spend"], span: 1 },
          { type: "kpi", title: "Invoices", metrics: ["invoice_count"], span: 1 },
          { type: "kpi", title: "Avg invoice", metrics: ["avg_invoice"], span: 1 },
          { type: "kpi", title: "Tax on purchases", metrics: ["tax_paid"], span: 1 },
          { type: "hbar", title: "Spend by vendor", metrics: ["total_spend"], dim: "vendor", limit: 12, span: 2, needs: ["vendor"] },
          { type: "pie", title: "Spend by category", metrics: ["total_spend"], dim: "spend_category", span: 2 },
          { type: "bar", title: "Supplier spend per month", metrics: ["total_spend"], dim: T, grain: "month", span: 2 },
          { type: "table", title: "Vendor detail", metrics: ["total_spend", "invoice_count", "tax_paid"], dim: "vendor", span: 2, needs: ["vendor"] },
        ],
      },
    ],
    questions: ["Supplier spend by vendor", "Supplier spend by spend category"],
  },
  // -------------------------------------------------------------- MARKETING
  {
    key: "marketing",
    label: "Marketing",
    area: "Marketing",
    noun: "campaign",
    description: "Advertising and campaign results: spend, impressions, clicks and conversions.",
    keywords: /\b(ads?|advertising|campaigns?|marketing|google ads|meta|facebook|linkedin|adwords|media|ppc|sem)\b/i,
    fields: [
      f("date", "Date", "date", "time", ["date", "day", "report date", "period"], { required: true }),
      f("campaign", "Campaign", "string", "dimension", ["campaign name", "campaign", "ad set", "adset", "ad group", "campaign.name"]),
      f("platform", "Platform", "string", "dimension", ["campaign channel", "channel", "platform", "network", "source", "publisher", "campaign.channel"]),
      f("impressions", "Impressions", "integer", "measure", ["impressions", "impr", "views", "metrics impressions"]),
      f("clicks", "Clicks", "integer", "measure", ["clicks", "link clicks", "metrics clicks"]),
      f("spend", "Ad spend", "money", "measure", ["spend", "cost", "amount spent", "metrics spend", "media cost"], { required: true }),
      f("conversions", "Conversions", "number", "measure", ["conversions", "results", "purchases", "leads", "metrics conversions"]),
      f("conv_value", "Conversion value", "money", "measure", ["conversion value", "revenue", "purchase value", "roas value"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { spend: 1.5, clicks: 1.5, impressions: 1, conversions: 1.2, campaign: 1 },
    required: ["date", "spend"],
    timeField: "date",
    currencyField: "currency",
    keyFields: [],
    resolve: [],
    metrics: [
      { name: "ad_spend", label: "Ad spend", agg: "sum", field: "spend", format: "currency", description: "Media spend in the reporting currency.", good: "neutral" },
      { name: "impressions", label: "Impressions", agg: "sum", field: "impressions", format: "integer", description: "Ad impressions.", good: "up", needs: ["impressions"] },
      { name: "clicks", label: "Clicks", agg: "sum", field: "clicks", format: "integer", description: "Ad clicks.", good: "up", needs: ["clicks"] },
      { name: "conversions", label: "Conversions", agg: "sum", field: "conversions", format: "integer", description: "Conversions reported by the ad platform.", good: "up", needs: ["conversions"] },
      { name: "cpa", label: "Cost per conversion", type: "ratio", num: "ad_spend", den: "conversions", format: "currency", description: "Ad spend ÷ conversions.", good: "down", additivity: "non_additive", needs: ["conversions"] },
      { name: "cpc", label: "Cost per click", type: "ratio", num: "ad_spend", den: "clicks", format: "currency", description: "Ad spend ÷ clicks.", good: "down", additivity: "non_additive", needs: ["clicks"] },
      { name: "ctr", label: "Click-through rate", type: "ratio", num: "clicks", den: "impressions", format: "percent", description: "Clicks ÷ impressions.", good: "up", additivity: "non_additive", needs: ["clicks", "impressions"] },
      { name: "conv_rate", label: "Conversion rate", type: "ratio", num: "conversions", den: "clicks", format: "percent", description: "Conversions ÷ clicks.", good: "up", additivity: "non_additive", needs: ["clicks", "conversions"] },
    ],
    primary: "ad_spend",
    headline: ["ad_spend", "cpa"],
    trend: { metric: "conversions", grain: "month", type: "line", title: "Conversions per month" },
    entityFields: ["campaign"],
    concentration: [{ field: "campaign", metric: "ad_spend", noun: "campaign" }],
    dashboards: [
      {
        key: "marketing", name: "Marketing performance", description: "Spend, results and efficiency by platform and campaign.", needs: ["spend"],
        widgets: [
          { type: "kpi", title: "Ad spend", metrics: ["ad_spend"], span: 1 },
          { type: "kpi", title: "Conversions", metrics: ["conversions"], span: 1 },
          { type: "kpi", title: "Cost per conversion", metrics: ["cpa"], span: 1 },
          { type: "kpi", title: "Conversion rate", metrics: ["conv_rate"], span: 1 },
          { type: "area", title: "Ad spend per month", metrics: ["ad_spend"], dim: T, grain: "month", span: 2 },
          { type: "line", title: "Conversions per month", metrics: ["conversions"], dim: T, grain: "month", span: 2 },
          { type: "bar", title: "Cost per conversion by platform", metrics: ["cpa"], dim: "platform", span: 2, needs: ["platform"] },
          { type: "hbar", title: "Spend by campaign", metrics: ["ad_spend"], dim: "campaign", limit: 10, span: 2, needs: ["campaign"] },
          { type: "table", title: "Campaign efficiency", metrics: ["ad_spend", "clicks", "conversions", "cpa"], dim: "campaign", span: 4, needs: ["campaign"] },
        ],
      },
    ],
    questions: ["Cost per conversion by platform", "Ad spend by campaign", "Conversions per month"],
  },
  // -------------------------------------------------------------- EMPLOYEES
  {
    key: "employees",
    label: "Employees",
    area: "Workforce",
    noun: "employee",
    description: "Employee roster from HR: department, role, location, salary, skills, status.",
    keywords: /\b(employees?|staff|roster|headcount|hr|people|personnel|workforce|team list|mitarbeiter|empleados)\b/i,
    fields: [
      f("employee_id", "Employee ID", "string", "key", ["employee id", "emp id", "staff id", "employee number", "personnel number", "id", "personalnummer"]),
      f("name", "Employee", "string", "dimension", ["full name", "employee name", "employee", "name", "staff name", "person"], { required: true }),
      f("department", "Department", "string", "dimension", ["department", "dept", "team", "function", "division", "business unit", "abteilung"]),
      f("title", "Job title", "string", "dimension", ["job title", "title", "role", "position", "designation"]),
      f("location", "Office", "string", "dimension", ["office location", "location", "office", "site", "city", "work location"]),
      f("hire_date", "Hire date", "date", "time", ["hire date", "start date", "joined", "date of joining", "employment start", "eintrittsdatum"]),
      f("employment_type", "Employment type", "string", "dimension", ["employment type", "contract type", "worker type", "type", "fte status"]),
      f("salary", "Annual salary", "money", "measure", ["annual salary", "salary", "base salary", "annual pay", "compensation", "ctc", "gehalt"]),
      f("skills", "Skills", "string", "attribute", ["skills", "skill set", "competencies", "expertise", "certifications"]),
      f("status", "Status", "string", "dimension", ["status", "employment status", "active"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { name: 1, department: 1.5, title: 1.2, hire_date: 1.2, salary: 1, skills: 1, employee_id: 0.8 },
    required: ["name"],
    timeField: "hire_date",
    currencyField: "currency",
    keyFields: ["employee_id"],
    resolve: [],
    derive: [
      { field: "is_active", kind: "classify", args: ["status", JSON.stringify([["leaver|terminated|inactive|left|exited|resigned|former", "N"]]), "Y"], label: "Active", type: "string", role: "dimension" },
      { field: "tenure_years", kind: "days_since", args: ["hire_date", "years"], label: "Tenure (years)", type: "number", role: "measure" },
    ],
    metrics: [
      { name: "headcount", label: "Headcount", agg: "count_distinct", field: "name", filters: [{ field: "is_active", op: "eq", value: "Y" }], format: "integer", description: "Distinct active employees (leavers excluded).", good: "neutral", additivity: "non_additive" },
      { name: "people_listed", label: "People listed", agg: "count", format: "integer", description: "All rows on the roster, including leavers.", good: "neutral" },
      { name: "leavers", label: "Leavers", agg: "count", filters: [{ field: "is_active", op: "eq", value: "N" }], format: "integer", description: "People marked as leavers / inactive.", good: "down", needs: ["status"] },
      { name: "attrition", label: "Attrition", type: "ratio", num: "leavers", den: "people_listed", format: "percent", description: "Leavers ÷ everyone on the roster.", good: "down", additivity: "non_additive", needs: ["status"] },
      { name: "avg_salary", label: "Avg salary", agg: "avg", field: "salary", filters: [{ field: "is_active", op: "eq", value: "Y" }], format: "currency", description: "Average annual salary of active employees.", good: "neutral", needs: ["salary"] },
      { name: "salary_cost", label: "Annual salary cost", agg: "sum", field: "salary", filters: [{ field: "is_active", op: "eq", value: "Y" }], format: "currency", description: "Sum of annual salaries of active employees.", good: "neutral", needs: ["salary"] },
      { name: "avg_tenure", label: "Avg tenure (yrs)", agg: "avg", field: "tenure_years", filters: [{ field: "is_active", op: "eq", value: "Y" }], format: "number", description: "Average years since hire date, active employees.", good: "up", needs: ["hire_date"] },
    ],
    primary: "headcount",
    headline: ["headcount", "salary_cost"],
    masterKey: "name",
    enrich: ["department", "title", "location", "employment_type"],
    entityFields: ["name", "employee_id"],
    concentration: [],
    dashboards: [
      {
        key: "workforce", name: "Workforce overview", description: "Who works here, where, in which teams, and at what cost.", needs: ["name"],
        widgets: [
          { type: "kpi", title: "Headcount", metrics: ["headcount"], span: 1 },
          { type: "kpi", title: "Avg salary", metrics: ["avg_salary"], span: 1 },
          { type: "kpi", title: "Attrition", metrics: ["attrition"], span: 1 },
          { type: "kpi", title: "Avg tenure (yrs)", metrics: ["avg_tenure"], span: 1 },
          { type: "bar", title: "Headcount by department", metrics: ["headcount"], dim: "department", span: 2, needs: ["department"] },
          { type: "pie", title: "Headcount by office", metrics: ["headcount"], dim: "location", span: 1, needs: ["location"] },
          { type: "pie", title: "Employment type", metrics: ["headcount"], dim: "employment_type", span: 1, needs: ["employment_type"] },
          { type: "bar", title: "Hires per year", metrics: ["people_listed"], dim: T, grain: "year", span: 2, needs: ["hire_date"] },
          { type: "table", title: "Department cost & tenure", metrics: ["headcount", "avg_salary", "salary_cost", "avg_tenure"], dim: "department", span: 2, needs: ["department"] },
        ],
      },
    ],
    questions: ["Headcount by department", "Avg salary by department", "Headcount by office"],
  },
  // ----------------------------------------------------------------- SKILLS (derived from employees)
  {
    key: "skills",
    label: "Skills",
    area: "Skills",
    noun: "skill",
    description: "One row per person per skill, split out of the employee roster.",
    keywords: /\b(skills? matrix|skills?|competenc(y|ies))\b/i,
    fields: [
      f("employee", "Employee", "string", "dimension"),
      f("skill", "Skill", "string", "dimension", [], { required: true }),
      f("department", "Department", "string", "dimension"),
      f("title", "Job title", "string", "dimension"),
      f("location", "Office", "string", "dimension"),
    ],
    signature: { skill: 2, employee: 1 },
    required: ["skill"],
    keyFields: ["employee", "skill"],
    resolve: [],
    metrics: [
      { name: "distinct_skills", label: "Distinct skills", agg: "count_distinct", field: "skill", format: "integer", description: "Different skills listed across the roster.", good: "up", additivity: "non_additive" },
      { name: "skilled_people", label: "People", agg: "count_distinct", field: "employee", format: "integer", description: "People with at least one skill listed.", good: "up", additivity: "non_additive" },
      { name: "skill_entries", label: "Skill entries", agg: "count", format: "integer", description: "Person × skill pairs.", good: "up" },
      { name: "skills_per_person", label: "Skills per person", type: "ratio", num: "skill_entries", den: "skilled_people", format: "number", description: "Skill entries ÷ people.", good: "up", additivity: "non_additive" },
    ],
    primary: "skilled_people",
    headline: ["distinct_skills"],
    entityFields: ["employee"],
    dashboards: [
      {
        key: "skills", name: "Skills & capabilities", description: "Which skills the team has, where they sit, and where you depend on one person.", needs: ["skill"],
        widgets: [
          { type: "kpi", title: "Distinct skills", metrics: ["distinct_skills"], span: 1 },
          { type: "kpi", title: "People with skills listed", metrics: ["skilled_people"], span: 1 },
          { type: "kpi", title: "Skills per person", metrics: ["skills_per_person"], span: 2 },
          { type: "hbar", title: "People per skill", metrics: ["skilled_people"], dim: "skill", limit: 25, span: 2 },
          { type: "stacked", title: "Skills by department", metrics: ["skill_entries"], dim: "skill", series: "department", span: 2, needs: ["department"] },
          { type: "table", title: "Skill coverage", metrics: ["skilled_people"], dim: "skill", limit: 60, span: 4 },
        ],
      },
    ],
    questions: ["People by skill", "Skill entries by department"],
  },
  // ------------------------------------------------------------- TIMESHEETS
  {
    key: "timesheets",
    label: "Timesheets",
    area: "Utilization",
    noun: "time entry",
    description: "Hours worked by person, project and client, billable or not.",
    keywords: /\b(timesheets?|time sheets?|hours|time tracking|time entries|utili[sz]ation|harvest|toggl|clockify|zeiterfassung)\b/i,
    fields: [
      f("date", "Work date", "date", "time", ["work date", "date", "day", "entry date", "spent date"], { required: true }),
      f("employee", "Employee", "string", "dimension", ["employee", "employee name", "person", "user", "staff", "consultant", "resource", "name", "worker"]),
      f("project", "Project", "string", "dimension", ["project", "project name", "engagement", "job", "matter"]),
      f("client", "Client", "string", "dimension", ["client", "customer", "account", "client name"]),
      f("task", "Task type", "string", "dimension", ["task type", "task", "activity", "work type", "category"]),
      f("hours", "Hours", "number", "measure", ["hours", "hours worked", "duration", "time", "hrs", "stunden", "horas"], { required: true }),
      f("billable", "Billable", "string", "attribute", ["billable", "is billable", "billable?", "chargeable"]),
      f("rate", "Bill rate", "money", "measure", ["bill rate", "rate", "hourly rate", "billable rate"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { hours: 2, employee: 1, project: 1.2, billable: 1.2, date: 0.8 },
    required: ["date", "hours"],
    timeField: "date",
    currencyField: "currency",
    keyFields: [],
    resolve: [{ field: "employee", threshold: 0.92 }],
    derive: [
      { field: "billable_hours", kind: "if_true", args: ["billable", "hours"], label: "Billable hours", type: "number", role: "measure" },
      { field: "billable_value", kind: "multiply", args: ["billable_hours", "rate"], label: "Billable value", type: "money", role: "measure" },
    ],
    metrics: [
      { name: "total_hours", label: "Hours logged", agg: "sum", field: "hours", format: "number", description: "All hours recorded.", good: "neutral" },
      { name: "billable_hours", label: "Billable hours", agg: "sum", field: "billable_hours", format: "number", description: "Hours flagged billable.", good: "up", needs: ["billable"] },
      { name: "utilization", label: "Utilization", type: "ratio", num: "billable_hours", den: "total_hours", format: "percent", description: "Billable hours ÷ hours logged.", good: "up", additivity: "non_additive", needs: ["billable"] },
      { name: "people_logging", label: "People logging time", agg: "count_distinct", field: "employee", format: "integer", description: "Distinct people with time entries.", good: "neutral", additivity: "non_additive", needs: ["employee"] },
      { name: "projects", label: "Projects", agg: "count_distinct", field: "project", format: "integer", description: "Distinct projects with time.", good: "neutral", additivity: "non_additive", needs: ["project"] },
      { name: "clients", label: "Clients served", agg: "count_distinct", field: "client", format: "integer", description: "Distinct clients with time.", good: "up", additivity: "non_additive", needs: ["client"] },
      { name: "hours_per_person", label: "Hours per person", type: "ratio", num: "total_hours", den: "people_logging", format: "number", description: "Hours logged ÷ people logging time.", good: "neutral", additivity: "non_additive", needs: ["employee"] },
      { name: "billable_value", label: "Billable value", agg: "sum", field: "billable_value", format: "currency", description: "Billable hours × bill rate.", good: "up", needs: ["rate", "billable"] },
    ],
    primary: "total_hours",
    headline: ["utilization", "total_hours"],
    trend: { metric: "utilization", grain: "week", type: "line", title: "Utilization per week" },
    entityFields: ["employee", "client", "project"],
    concentration: [{ field: "client", metric: "billable_hours", noun: "client" }],
    dashboards: [
      {
        key: "utilization", name: "Utilization & hours", description: "How much time is billable, by team and by person.", needs: ["hours"],
        widgets: [
          { type: "kpi", title: "Hours logged", metrics: ["total_hours"], span: 1 },
          { type: "kpi", title: "Billable hours", metrics: ["billable_hours"], span: 1 },
          { type: "kpi", title: "Utilization", metrics: ["utilization"], span: 1 },
          { type: "kpi", title: "People logging time", metrics: ["people_logging"], span: 1 },
          { type: "line", title: "Utilization per week", metrics: ["utilization"], dim: T, grain: "week", span: 2, needs: ["billable"] },
          { type: "bar", title: "Utilization by department", metrics: ["utilization"], dim: "employee_department", span: 2, needs: ["employee_department", "billable"] },
          { type: "bar", title: "Hours per week", metrics: ["total_hours", "billable_hours"], dim: T, grain: "week", span: 2, needs: ["billable"] },
          { type: "table", title: "Utilization by person", metrics: ["total_hours", "billable_hours", "utilization"], dim: "employee", limit: 60, span: 2, needs: ["employee"] },
        ],
      },
      {
        key: "projects", name: "Projects & clients", description: "Where the hours go: projects, clients and team size.", needs: ["project"],
        widgets: [
          { type: "kpi", title: "Projects", metrics: ["projects"], span: 1 },
          { type: "kpi", title: "Clients served", metrics: ["clients"], span: 1 },
          { type: "kpi", title: "Hours per person", metrics: ["hours_per_person"], span: 2 },
          { type: "hbar", title: "Hours by project", metrics: ["total_hours"], dim: "project", span: 2 },
          { type: "pie", title: "Billable hours by client", metrics: ["billable_hours"], dim: "client", span: 2, needs: ["client", "billable"] },
          { type: "stacked", title: "Hours per month by project", metrics: ["total_hours"], dim: T, series: "project", grain: "month", span: 4 },
          { type: "table", title: "Project staffing", metrics: ["total_hours", "billable_hours", "people_logging", "utilization"], dim: "project", span: 4 },
        ],
      },
    ],
    questions: ["Utilization by department", "Hours logged by project", "Billable hours by client"],
  },
  // ---------------------------------------------------------------- PAYROLL
  {
    key: "payroll",
    label: "Payroll",
    area: "Payroll",
    noun: "payslip",
    description: "Payroll register: gross and net pay, tax, overtime and bonuses per person per period.",
    keywords: /\b(payroll|payslips?|pay slips?|salar(y|ies)|wages?|compensation|lohn|nómina|nomina|paie)\b/i,
    fields: [
      f("period", "Pay period", "date", "time", ["pay period", "period", "pay date", "payment date", "month", "payroll date"], { required: true }),
      f("employee_id", "Employee ID", "string", "dimension", ["employee id", "emp id", "staff id", "employee number", "personnel number"]),
      f("employee", "Employee", "string", "dimension", ["employee name", "employee", "name", "full name", "staff name"]),
      f("department", "Department", "string", "dimension", ["department", "dept", "cost center", "cost centre", "team"]),
      f("gross", "Gross pay", "money", "measure", ["gross pay", "gross", "gross salary", "total earnings", "brutto", "bruto"], { required: true }),
      f("overtime_hours", "Overtime hours", "number", "measure", ["overtime hours", "ot hours", "overtime hrs"]),
      f("overtime_pay", "Overtime pay", "money", "measure", ["overtime pay", "overtime", "ot pay", "overtime amount"]),
      f("bonus", "Bonus", "money", "measure", ["bonus", "commission", "incentive"]),
      f("tax", "Tax withheld", "money", "measure", ["tax withheld", "tax", "income tax", "withholding", "paye", "lohnsteuer"]),
      f("net", "Net pay", "money", "measure", ["net pay", "net", "take home", "netto", "neto"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { gross: 2, net: 1.5, tax: 1, overtime_pay: 1, period: 1, employee: 0.6 },
    required: ["period", "gross"],
    timeField: "period",
    currencyField: "currency",
    keyFields: ["employee_id", "period"],
    resolve: [],
    metrics: [
      { name: "gross_pay", label: "Gross pay", agg: "sum", field: "gross", format: "currency", description: "Total gross pay.", good: "neutral" },
      { name: "net_pay", label: "Net pay", agg: "sum", field: "net", format: "currency", description: "Total net pay.", good: "neutral", needs: ["net"] },
      { name: "tax_withheld", label: "Tax withheld", agg: "sum", field: "tax", format: "currency", description: "Payroll tax withheld.", good: "neutral", needs: ["tax"] },
      { name: "overtime_cost", label: "Overtime pay", agg: "sum", field: "overtime_pay", format: "currency", description: "Overtime premiums paid.", good: "down", needs: ["overtime_pay"] },
      { name: "overtime_hrs", label: "Overtime hours", agg: "sum", field: "overtime_hours", format: "number", description: "Overtime hours paid.", good: "down", needs: ["overtime_hours"] },
      { name: "bonus_paid", label: "Bonuses", agg: "sum", field: "bonus", format: "currency", description: "Bonuses and commissions.", good: "neutral", needs: ["bonus"] },
      { name: "employees_paid", label: "Employees paid", agg: "count_distinct", field: "employee", format: "integer", description: "Distinct people on the payroll in the period.", good: "neutral", additivity: "non_additive", needs: ["employee"] },
      { name: "overtime_share", label: "Overtime share", type: "ratio", num: "overtime_cost", den: "gross_pay", format: "percent", description: "Overtime pay ÷ gross pay.", good: "down", additivity: "non_additive", needs: ["overtime_pay"] },
    ],
    primary: "gross_pay",
    headline: ["gross_pay", "overtime_share"],
    trend: { metric: "gross_pay", grain: "month", type: "area", title: "Gross pay per month" },
    entityFields: ["employee", "employee_id"],
    concentration: [],
    dashboards: [
      {
        key: "payroll", name: "Payroll & labor cost", description: "What people cost each month, including overtime and bonuses.", needs: ["gross"],
        widgets: [
          { type: "kpi", title: "Gross pay", metrics: ["gross_pay"], span: 1 },
          { type: "kpi", title: "Overtime pay", metrics: ["overtime_cost"], span: 1 },
          { type: "kpi", title: "Overtime share", metrics: ["overtime_share"], span: 1 },
          { type: "kpi", title: "Employees paid", metrics: ["employees_paid"], span: 1 },
          { type: "area", title: "Gross pay per month", metrics: ["gross_pay"], dim: T, grain: "month", span: 2 },
          { type: "stacked", title: "Gross pay per month by department", metrics: ["gross_pay"], dim: T, series: "employee_department", grain: "month", span: 2, needs: ["employee_department"] },
          { type: "bar", title: "Overtime pay by department", metrics: ["overtime_cost"], dim: "employee_department", span: 2, needs: ["employee_department", "overtime_pay"] },
          { type: "hbar", title: "Top overtime earners", metrics: ["overtime_cost"], dim: "employee", limit: 10, span: 2, needs: ["overtime_pay", "employee"] },
          { type: "table", title: "Payroll by person", metrics: ["gross_pay", "overtime_cost", "bonus_paid", "net_pay"], dim: "employee", limit: 60, span: 4, needs: ["employee"] },
        ],
      },
    ],
    questions: ["Gross pay by department", "Overtime pay by employee", "Gross pay per month"],
  },
  // ------------------------------------------------------------------- CASH
  {
    key: "cash",
    label: "Bank & cash",
    area: "Cash flow",
    noun: "transaction",
    description: "Bank statement lines: money in, money out and running balance.",
    keywords: /\b(bank|statement|cash|transactions?|ledger|account activity|kontoauszug|extracto|relevé)\b/i,
    fields: [
      f("date", "Date", "date", "time", ["transaction date", "date", "posting date", "value date", "booking date", "buchungstag", "fecha"], { required: true }),
      f("description", "Description", "string", "dimension", ["description", "details", "narrative", "memo", "payee", "transaction details", "verwendungszweck", "concepto"]),
      f("category", "Bank category", "string", "dimension", ["category", "type", "transaction type"]),
      f("amount", "Amount", "money", "measure", ["amount", "transaction amount", "value", "betrag", "importe"]),
      f("debit", "Debit", "money", "measure", ["debit", "withdrawal", "withdrawals", "money out", "paid out", "soll", "cargo"]),
      f("credit", "Credit", "money", "measure", ["credit", "deposit", "deposits", "money in", "paid in", "haben", "abono"]),
      f("balance", "Balance", "money", "measure", ["balance", "running balance", "closing balance", "saldo", "kontostand"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { balance: 2, debit: 1.2, credit: 1.2, description: 1, date: 0.8 },
    required: ["date"],
    timeField: "date",
    currencyField: "currency",
    keyFields: [],
    resolve: [],
    derive: [
      { field: "net_amount", kind: "coalesce_diff", args: ["amount", "credit", "debit"], label: "Net amount", type: "money", role: "measure" },
      { field: "inflow", kind: "sign_split", args: ["net_amount", "pos"], label: "Money in", type: "money", role: "measure" },
      { field: "outflow", kind: "sign_split", args: ["net_amount", "neg"], label: "Money out", type: "money", role: "measure" },
      { field: "cash_category", kind: "classify", args: ["description", JSON.stringify([["shopify|stripe|paypal|square|payout", "Online sales receipts"], ["incoming|deposit|received|remittance|wire in|transfer from|customer", "Customer receipts"], ["payroll|salar|adp|gusto|wages|paychex", "Payroll"], ["tax|irs|hmrc|eftps|vat|finanzamt", "Taxes"], ["rent|lease|wework|regus|landlord", "Rent & facilities"], ["aws|azure|google cloud|software|saas|adobe|microsoft", "Software & cloud"], ["ads|advertis|marketing|meta|google ads", "Marketing"], ["dhl|fedex|ups|freight|shipping|courier", "Shipping"], ["staples|office", "Office supplies"], ["supplier|vendor|payment to|purchase", "Suppliers"], ["fee|charge|interest", "Bank fees & interest"]]), "Other"], label: "Cash category", type: "string", role: "dimension" },
      { field: "is_eod", kind: "last_in_group", args: ["date"], label: "End of day row", type: "string", role: "attribute" },
    ],
    metrics: [
      { name: "inflows", label: "Money in", agg: "sum", field: "inflow", format: "currency", description: "Sum of credits (deposits).", good: "up" },
      { name: "outflows", label: "Money out", agg: "sum", field: "outflow", format: "currency", description: "Sum of debits (payments).", good: "down" },
      { name: "net_cash", label: "Net cash flow", agg: "sum", field: "net_amount", format: "currency", description: "Money in minus money out.", good: "up" },
      { name: "closing_balance", label: "Closing balance", agg: "last", field: "balance", filters: [{ field: "is_eod", op: "eq", value: "yes" }], format: "currency", description: "Balance on the last transaction of the latest day in the period (not summed over time).", good: "up", additivity: "semi_additive", needs: ["balance"] },
      { name: "transactions", label: "Transactions", agg: "count", format: "integer", description: "Statement lines.", good: "neutral" },
    ],
    primary: "net_cash",
    headline: ["closing_balance", "net_cash"],
    trend: { metric: "net_cash", grain: "month", type: "bar", title: "Net cash flow per month" },
    entityFields: ["description"],
    concentration: [],
    dashboards: [
      {
        key: "cash", name: "Cash flow", description: "Money in, money out, where it goes and what is left.", needs: ["date"],
        widgets: [
          { type: "kpi", title: "Money in", metrics: ["inflows"], span: 1 },
          { type: "kpi", title: "Money out", metrics: ["outflows"], span: 1 },
          { type: "kpi", title: "Net cash flow", metrics: ["net_cash"], span: 1 },
          { type: "kpi", title: "Closing balance", metrics: ["closing_balance"], span: 1 },
          { type: "bar", title: "Money in vs out per month", metrics: ["inflows", "outflows"], dim: T, grain: "month", span: 2 },
          { type: "line", title: "Balance at month end", metrics: ["closing_balance"], dim: T, grain: "month", span: 2, needs: ["balance"] },
          { type: "hbar", title: "Money out by category", metrics: ["outflows"], dim: "cash_category", span: 2 },
          { type: "pie", title: "Money in by source", metrics: ["inflows"], dim: "cash_category", span: 2 },
          { type: "waterfall", title: "Net cash flow by category", metrics: ["net_cash"], dim: "cash_category", mode: "contribution", span: 4 },
          { type: "table", title: "Largest payees and payers", metrics: ["outflows", "inflows", "transactions"], dim: "description", limit: 25, span: 4 },
        ],
      },
    ],
    questions: ["Money out by cash category", "Net cash flow per month", "Closing balance per month"],
  },
  // -------------------------------------------------------------- INVENTORY
  {
    key: "inventory",
    label: "Inventory",
    area: "Inventory",
    noun: "item",
    description: "Stock-on-hand snapshots by item and warehouse (balances are never summed over time).",
    keywords: /\b(inventory|stock|warehouse|on hand|sku list|lager|inventario)\b/i,
    fields: [
      f("date", "Snapshot date", "date", "time", ["snapshot date", "date", "as of", "count date"], { required: true }),
      f("sku", "Item", "string", "dimension", ["sku", "item", "product", "article", "material", "part number"]),
      f("warehouse", "Warehouse", "string", "dimension", ["warehouse", "location", "site", "store", "bin"]),
      f("on_hand", "On hand", "integer", "measure", ["on hand", "qty on hand", "stock", "quantity", "available", "bestand"], { required: true }),
      f("stock_value", "Stock value", "money", "measure", ["stock value", "inventory value", "value", "extended cost"]),
      f("currency", "Currency", "string", "attribute", CUR),
    ],
    signature: { on_hand: 2, sku: 1, warehouse: 1.2, stock_value: 1 },
    required: ["date", "on_hand"],
    timeField: "date",
    currencyField: "currency",
    keyFields: ["date", "sku", "warehouse"],
    resolve: [],
    metrics: [
      { name: "units_on_hand", label: "Units on hand", agg: "last", field: "on_hand", format: "integer", description: "Units at the latest snapshot in the period.", good: "neutral", additivity: "semi_additive" },
      { name: "inventory_value", label: "Inventory value", agg: "last", field: "stock_value", format: "currency", description: "Stock value at the latest snapshot.", good: "neutral", additivity: "semi_additive", needs: ["stock_value"] },
      { name: "items", label: "Items", agg: "count_distinct", field: "sku", format: "integer", description: "Distinct items.", good: "neutral", additivity: "non_additive" },
    ],
    primary: "units_on_hand",
    headline: ["inventory_value", "units_on_hand"],
    entityFields: ["sku"],
    dashboards: [
      {
        key: "inventory", name: "Inventory", description: "Stock levels and value by item and warehouse.", needs: ["on_hand"],
        widgets: [
          { type: "kpi", title: "Units on hand", metrics: ["units_on_hand"], span: 1 },
          { type: "kpi", title: "Inventory value", metrics: ["inventory_value"], span: 1 },
          { type: "kpi", title: "Items", metrics: ["items"], span: 2 },
          { type: "line", title: "Units on hand over time", metrics: ["units_on_hand"], dim: T, grain: "month", span: 2 },
          { type: "bar", title: "Units by warehouse", metrics: ["units_on_hand"], dim: "warehouse", span: 2, needs: ["warehouse"] },
          { type: "table", title: "Item detail", metrics: ["units_on_hand", "inventory_value"], dim: "sku", span: 4 },
        ],
      },
    ],
    questions: ["Units on hand by warehouse"],
  },
  {
    key: "briefing",
    label: "Document insights",
    area: "Documents",
    noun: "item",
    description: "Decisions, actions, risks, deadlines and facts quoted from text documents.",
    keywords: /^$/,
    fields: [
      f("document", "Document", "string", "dimension"),
      f("category", "Category", "string", "dimension"),
      f("kind", "Kind", "string", "dimension"),
      f("detail", "Detail", "string", "dimension"),
      f("who", "Who", "string", "dimension"),
      f("when_date", "When", "date", "time"),
      f("amount", "Amount", "money", "measure"),
    ],
    signature: { kind: 1, detail: 1 },
    required: [],
    timeField: "when_date",
    keyFields: [],
    resolve: [],
    metrics: [
      { name: "items", label: "Items", agg: "count", format: "integer", description: "Extracted statements.", good: "neutral" },
      { name: "amounts", label: "Amounts mentioned", agg: "sum", field: "amount", format: "currency", description: "Sum of amounts written in the text.", good: "neutral" },
    ],
    primary: "items",
    headline: ["items"],
    entityFields: ["who"],
    dashboards: [
      {
        key: "briefing", name: "Document insights", description: "What the text documents actually say: decisions, actions, risks and deadlines.", needs: [],
        widgets: [
          { type: "kpi", title: "Items", metrics: ["items"], span: 1 },
          { type: "kpi", title: "Amounts mentioned", metrics: ["amounts"], span: 1 },
          { type: "pie", title: "Items by kind", metrics: ["items"], dim: "kind", span: 1 },
          { type: "hbar", title: "Items by category", metrics: ["items"], dim: "category", span: 1 },
          { type: "table", title: "Extracted statements", metrics: ["items"], dim: "detail", limit: 40, span: 4 },
        ],
      },
    ],
    questions: ["What was decided?", "What are the risks?", "Which deadlines are mentioned?"],
  },
];

export const DOMAIN = Object.fromEntries(DOMAINS.map((d) => [d.key, d])) as Record<string, DomainDef>;

let profilesLoaded = false;
/** Code domains plus any table categories added as JSON profiles. */
export function allDomains(): DomainDef[] {
  if (!profilesLoaded) {
    profilesLoaded = true;
    for (const d of tableDomainsFromProfiles()) {
      if (DOMAIN[d.key]) continue;
      DOMAINS.push(d);
      DOMAIN[d.key] = d;
    }
  }
  return DOMAINS;
}

export function domainByKey(key: string): DomainDef | undefined {
  allDomains();
  return DOMAIN[key];
}

/** Document-level recognition for files that are text, not tables. */
export const DOC_KINDS: { kind: string; label: string; re: RegExp; domain?: string }[] = [
  { kind: "invoice", label: "Supplier invoice", re: /\b(invoice|tax invoice|rechnung|factura|facture|fattura|bill to|amount due)\b/i, domain: "expenses" },
  { kind: "receipt", label: "Receipt", re: /\b(receipt|quittung|recibo|reçu|thank you for your (purchase|payment))\b/i, domain: "expenses" },
  { kind: "credit_note", label: "Credit note", re: /\b(credit note|gutschrift)\b/i, domain: "expenses" },
  { kind: "purchase_order", label: "Purchase order", re: /\b(purchase order|bestellung)\b/i, domain: "expenses" },
  { kind: "bank_statement", label: "Bank statement", re: /\b(bank statement|account statement|opening balance|closing balance|kontoauszug)\b/i },
  { kind: "payslip", label: "Payslip", re: /\b(payslip|pay slip|earnings statement|gross pay|net pay)\b/i },
  { kind: "contract", label: "Contract / agreement", re: /\b(agreement|contract|terms and conditions|hereinafter|vertrag)\b/i },
  { kind: "resume", label: "CV / résumé", re: /\b(curriculum vitae|resume|résumé|work experience|education)\b/i },
  { kind: "report", label: "Report", re: /\b(report|summary|quarterly|annual|board pack)\b/i },
];

export const SPEND_DOC_KINDS = ["invoice", "receipt", "credit_note", "purchase_order"];

/** Recognise a text document from clues in the text, the file name and an optional hint. */
export function docKind(text: string | undefined, hint?: string, fileName?: string): { kind: string; label: string; domain?: string; via: "hint" | "text" | "none"; confidence: number; reasons: string[] } {
  const c = classifyText({ text, hint, fileName });
  return { kind: c.key, label: c.label, domain: c.domain, via: c.via, confidence: c.confidence, reasons: c.reasons };
}
