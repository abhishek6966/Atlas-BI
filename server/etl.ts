// ETL + reconciliation: map each company's source columns onto a canonical
// model, normalize types/locales/currencies, union all sources, dedupe,
// resolve entities into golden records, run quality checks and only publish
// when checks pass (write-audit-publish).
import type { ColumnMap, DataModel, Dataset, DatasetMapping, EntityCluster, ModelBuild, QualityCheck, Workspace } from "@shared/schema";
import { applyFilters } from "@shared/engine";
import { get, getRows, list, newId, put, putRows, audit } from "./db";
import { parseBool, parseDate, parseNumber } from "./parse";

// Synonyms used for rule-based column matching (multilingual on purpose).
const SYNONYMS: Record<string, string[]> = {
  date: ["date", "order date", "orderdate", "created at", "created", "transaction date", "invoice date", "posting date", "doc date", "datum", "fecha", "buchungsdatum", "belegdatum", "day", "period", "timestamp"],
  order_id: ["order id", "order", "order number", "order no", "invoice", "invoice number", "invoice no", "document number", "doc no", "belegnummer", "transaction id", "txn id", "id", "name"],
  customer: ["customer", "customer name", "client", "account", "account name", "company", "buyer", "sold to", "bill to", "kunde", "cliente", "billing name"],
  product: ["product", "product name", "item", "item name", "sku", "material", "description", "lineitem name", "artikel", "producto", "line item"],
  category: ["category", "product category", "type", "product type", "segment", "group", "material group", "family", "kategorie"],
  region: ["region", "territory", "area", "market", "country", "billing country", "state", "province", "land", "pais", "sales org"],
  channel: ["channel", "source", "sales channel", "medium", "store", "marketplace"],
  quantity: ["quantity", "qty", "units", "lineitem quantity", "menge", "cantidad", "volume"],
  amount: ["amount", "net amount", "revenue", "sales", "total", "net sales", "subtotal", "line total", "value", "net value", "betrag", "importe", "total amount", "lineitem price"],
  currency: ["currency", "curr", "currency code", "ccy", "waehrung", "währung", "moneda"],
  cost: ["cost", "cogs", "cost of goods", "unit cost", "kosten"],
  vendor: ["vendor", "supplier", "seller", "from", "lieferant", "proveedor", "payee"],
  email: ["email", "e-mail", "email address", "mail"],
  name: ["name", "full name", "customer name", "contact", "account name", "company"],
  country: ["country", "billing country", "land", "pais"],
  segment: ["segment", "tier", "industry", "customer type"],
  document_type: ["document type", "doc type"],
  status: ["status", "state", "stage", "financial status"],
};

function norm(s: string) {
  return s.toLowerCase().replace(/[_\-.]/g, " ").replace(/[^a-z0-9 äöüéèñç]/g, "").replace(/\s+/g, " ").trim();
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  const md = Math.max(Math.floor(Math.max(la, lb) / 2) - 1, 0);
  const am = new Array(la).fill(false), bm = new Array(lb).fill(false);
  let m = 0;
  for (let i = 0; i < la; i++) {
    for (let j = Math.max(0, i - md); j < Math.min(lb, i + md + 1); j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true;
      m++;
      break;
    }
  }
  if (!m) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < la; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const j = (m / la + m / lb + (m - t / 2) / m) / 3;
  let p = 0;
  while (p < 4 && a[p] === b[p]) p++;
  return j + p * 0.1 * (1 - j);
}

/**
 * A prefix most column names share ("Deal - ID", "Deal - Value", …: CRM exports), or "".
 * It is left out when matching columns to fields and in display names.
 */
export function columnPrefix(names: string[]): string {
  if (names.length < 4) return "";
  const count = new Map<string, number>();
  for (const n of names) {
    const m = n.match(/^([^\s:|–-][^:|–-]{0,30}?)(\s+[-–|]\s+|\s*:\s+)\S/);
    if (m) count.set(m[1] + m[2], (count.get(m[1] + m[2]) || 0) + 1);
  }
  let best = "";
  let n = 0;
  count.forEach((c, k) => {
    if (c > n) [best, n] = [k, c];
  });
  return n >= Math.max(3, names.length * 0.6) ? best : "";
}
export const stripPrefix = (name: string, prefix: string) => (prefix && name.startsWith(prefix) && name.length > prefix.length + 1 ? name.slice(prefix.length).trim() : name);
/** Placeholder text that means "no value" in exports ("N/A", "#N/A", "none", "-"). TBD stays a value. */
export const PLACEHOLDER = /^\s*(n\s*\/\s*a|#n\/a|n\.a\.?|none|null|nil|not applicable|-+|–|—|\?+)\s*$/i;

export function suggestMapping(ds: Dataset, model: DataModel): DatasetMapping {
  const columns: Record<string, ColumnMap> = {};
  const confidence: Record<string, number> = {};
  // Score every (field, column) pair, then assign globally best-first so a
  // weak early match ("impressions" ≈ "metrics.spend") can't steal a column
  // that is an exact match for a later field ("spend").
  const pairs: { f: string; col: string; score: number }[] = [];
  const prefix = columnPrefix(ds.columns.map((c) => c.name));
  for (const f of model.fields) {
    const syn = [f.name, f.label, ...(f.synonyms || SYNONYMS[f.name] || [])].map(norm);
    for (const c of ds.columns) {
      // A column with no values can't feed a field (an empty "Probability" or "Score" column).
      if (c.nullRate >= 0.999 && ds.rowCount > 0) continue;
      const cname = stripPrefix(c.name, prefix);
      const full = norm(cname);
      const leaf = norm(cname.split(".").pop() || cname);
      // "Total (EUR)", "Amount [USD]", "Salary in $" → also try "total", "amount", "salary"
      const bare = norm(cname.replace(/[\(\[][^\)\]]*[\)\]]/g, " ").replace(/\b(in|en)\s+([A-Z]{3}|[$€£¥₹])\s*$/i, " ").replace(/[$€£¥₹]/g, " "));
      let s = 0;
      for (const cn of Array.from(new Set([full, leaf, bare]))) {
        for (const sy of syn) {
          if (!cn || !sy) continue;
          if (cn === sy) s = Math.max(s, 1);
          else if (cn.includes(sy) || sy.includes(cn)) s = Math.max(s, 0.75 * Math.min(cn.length, sy.length) / Math.max(cn.length, sy.length) + 0.2);
          else s = Math.max(s, jaroWinkler(cn, sy) * 0.85);
        }
      }
      const t = c.inferredType;
      if (f.type === "date") s += t === "date" ? 0.15 : -0.4;
      if (f.type === "money" || f.type === "number" || f.type === "integer") s += ["number", "integer", "money"].includes(t) ? 0.1 : -0.4;
      if (f.name === "currency" && c.samples.length && c.samples.every((v) => /^[A-Z]{3}$/.test(v))) s += 0.3;
      if (s >= 0.72) pairs.push({ f: f.name, col: c.name, score: s });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  const used = new Set<string>();
  for (const p of pairs) {
    if (columns[p.f] || used.has(p.col)) continue;
    columns[p.f] = { source: p.col, transform: "none" };
    confidence[p.f] = Math.min(1, Math.round(p.score * 100) / 100);
    used.add(p.col);
  }
  // Currency stated in a money column header ("Total (EUR)") and no currency column: use it as a constant.
  if (!columns.currency && model.fields.some((f) => f.name === "currency")) {
    const SYM: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR" };
    for (const f of model.fields) {
      if (f.type !== "money" || !columns[f.name]?.source) continue;
      const h = columns[f.name].source!;
      const m = h.match(/[\(\[\s]([A-Z]{3})[\)\]]?\s*$/) || h.match(/([$€£¥₹])/);
      const code = m ? (SYM[m[1]] || m[1]) : null;
      if (code && /^[A-Z]{3}$/.test(code) && !["QTY", "PCS", "PCT", "VAT", "TAX", "NET"].includes(code)) {
        columns.currency = { constant: code, transform: "none" };
        confidence.currency = 0.9;
        break;
      }
    }
  }
  const locs = ds.columns.map((c) => c.numberLocale).filter(Boolean);
  const dates = ds.columns.map((c) => c.dateOrder).filter((x) => x && x !== "YMD");
  return {
    modelId: model.id,
    columns,
    numberLocale: locs.includes("EU") ? "EU" : "auto",
    dateOrder: dates.includes("MDY") ? "MDY" : dates.includes("DMY") ? "DMY" : "auto",
    filters: [],
    suggestedBy: "rules",
    confidence,
  };
}

const COUNTRIES: [string, string, string][] = [
  ["US", "USA", "United States"], ["CA", "CAN", "Canada"], ["MX", "MEX", "Mexico"], ["BR", "BRA", "Brazil"], ["AR", "ARG", "Argentina"], ["GB", "GBR", "United Kingdom"],
  ["IE", "IRL", "Ireland"], ["FR", "FRA", "France"], ["DE", "DEU", "Germany"], ["AT", "AUT", "Austria"], ["CH", "CHE", "Switzerland"], ["NL", "NLD", "Netherlands"],
  ["BE", "BEL", "Belgium"], ["ES", "ESP", "Spain"], ["PT", "PRT", "Portugal"], ["IT", "ITA", "Italy"], ["SE", "SWE", "Sweden"], ["NO", "NOR", "Norway"], ["DK", "DNK", "Denmark"],
  ["FI", "FIN", "Finland"], ["PL", "POL", "Poland"], ["CZ", "CZE", "Czechia"], ["TR", "TUR", "Turkey"], ["AE", "ARE", "United Arab Emirates"], ["SA", "SAU", "Saudi Arabia"],
  ["IN", "IND", "India"], ["CN", "CHN", "China"], ["JP", "JPN", "Japan"], ["KR", "KOR", "South Korea"], ["SG", "SGP", "Singapore"], ["AU", "AUS", "Australia"], ["NZ", "NZL", "New Zealand"],
  ["ZA", "ZAF", "South Africa"], ["NG", "NGA", "Nigeria"], ["KE", "KEN", "Kenya"], ["EG", "EGY", "Egypt"], ["ID", "IDN", "Indonesia"], ["PH", "PHL", "Philippines"], ["VN", "VNM", "Vietnam"], ["TH", "THA", "Thailand"], ["MY", "MYS", "Malaysia"], ["IL", "ISR", "Israel"],
];
const COUNTRY_ALIASES: Record<string, string> = { "usa": "United States", "u.s.": "United States", "u.s.a.": "United States", "united states of america": "United States", "america": "United States", "uk": "United Kingdom", "great britain": "United Kingdom", "england": "United Kingdom", "deutschland": "Germany", "allemagne": "Germany", "españa": "Spain", "espana": "Spain", "frankreich": "France", "holland": "Netherlands", "the netherlands": "Netherlands", "schweiz": "Switzerland", "österreich": "Austria", "osterreich": "Austria", "uae": "United Arab Emirates", "korea": "South Korea", "bharat": "India" };
export function normalizeCountry(v: string): string {
  const t = v.trim();
  const u = t.toUpperCase();
  const hit = COUNTRIES.find(([a2, a3, n]) => a2 === u || a3 === u || n.toUpperCase() === u);
  if (hit) return hit[2];
  return COUNTRY_ALIASES[t.toLowerCase()] || t;
}

function applyTransform(v: any, t?: ColumnMap["transform"]) {
  if (v == null) return v;
  switch (t) {
    case "trim":
      return String(v).trim();
    case "person": {
      // "Sharma, Priya" → "Priya Sharma" (only for simple two-part names).
      const m = String(v).trim().match(/^([^,\d]+),\s*([^,\d]+)$/);
      return m ? `${m[2].trim()} ${m[1].trim()}` : String(v).trim();
    }
    case "upper":
      return String(v).trim().toUpperCase();
    case "lower":
      return String(v).trim().toLowerCase();
    case "title":
      return String(v).trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    case "negate":
      return typeof v === "number" ? -v : v;
    case "abs":
      return typeof v === "number" ? Math.abs(v) : v;
    case "country":
      return normalizeCountry(String(v));
  }
  return typeof v === "string" ? v.trim() : v;
}

/** A totals / subtotal line inside a sheet ("Total", "Grand total", "Subtotal: North"), not a record. */
const TOTAL_RE = /^\s*(grand\s+|sub[\s-]?)?totals?\b|^\s*(sum|overall|all\s+(rows|items|records))\s*:?\s*$/i;
export function isTotalsRow(r: Record<string, any>, columnCount: number): boolean {
  const vals = Object.values(r).filter((v) => v != null && v !== "");
  if (!vals.length) return false;
  const label = vals.find((v) => typeof v === "string" && TOTAL_RE.test(v));
  if (!label) return false;
  // A real record that merely mentions "total" in a text field keeps most of its cells filled.
  return vals.length <= Math.max(2, Math.ceil(columnCount * 0.6));
}

export function transformDataset(ds: Dataset, model: DataModel, ws: Workspace) {
  const m = ds.mapping!;
  const raw = applyFilters(getRows(ds.id), m.filters);
  const out: Record<string, any>[] = [];
  const rejects: { datasetId: string; row: number; reason: string }[] = [];
  // Cells that could not be read are blanked and counted, never a reason to drop the whole record:
  // an open deal without a close date or a value is still a deal.
  const issues: Record<string, number> = {};
  const note = (k: string) => (issues[k] = (issues[k] || 0) + 1);
  const ncols = ds.columns.length || 1;
  let placeholders = 0;
  raw.forEach((r, i) => {
    if (isTotalsRow(r, ncols)) {
      rejects.push({ datasetId: ds.id, row: i + 1, reason: "Totals or subtotal row (not a record)" });
      return;
    }
    const o: Record<string, any> = { _source: ds.name, _dataset: ds.id, _row: i + 1 };
    let filled = 0;
    for (const f of model.fields) {
      const cm = m.columns[f.name];
      if (!cm || (!cm.source && cm.constant == null)) {
        o[f.name] = null;
        continue;
      }
      let v: any = cm.constant != null && cm.constant !== "" && !cm.source ? cm.constant : r[cm.source!];
      if (typeof v === "string" && cm.source && PLACEHOLDER.test(v)) {
        v = null;
        placeholders++;
        note(`${f.label}: placeholder (N/A, none, -) left blank`);
      }
      if (f.type === "date") {
        const d = parseDate(v, m.dateOrder, ws.timezone);
        if (v != null && v !== "" && !d) note(`${f.label}: unreadable date`);
        v = d;
      } else if (f.type === "money" || f.type === "number" || f.type === "integer") {
        const n = parseNumber(v, m.numberLocale);
        if (v != null && v !== "" && n == null) note(`${f.label}: not a number`);
        v = n;
        if (v != null && cm.multiplyBy) {
          const k = parseNumber(r[cm.multiplyBy], m.numberLocale);
          v = k == null ? null : Math.round(v * k * 100) / 100;
        }
        if (v != null && f.type === "integer") v = Math.round(v);
        v = applyTransform(v, cm.transform);
      } else if (f.type === "boolean") v = parseBool(v);
      else v = v == null || v === "" ? null : applyTransform(String(v), cm.transform);
      o[f.name] = v;
      if (v != null && v !== "" && cm.source) filled++;
      else if (f.required) note(`${f.label}: blank`);
    }
    if (!filled) rejects.push({ datasetId: ds.id, row: i + 1, reason: "Empty row" });
    else out.push(o);
  });
  return { rows: out, rejects, input: raw.length, issues, placeholders };
}

/** Spelling key for category values: case, spacing and punctuation don't matter ("Closed-Won " = "closed won"). */
export const categoryKey = (v: string) =>
  v
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_\-–—.\/]+/g, " ")
    .replace(/[()[\]{}'"`’‘“”,;:!?*]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Merge spelling variants of category values (case, spacing, punctuation) into the
 * most common written form, preferring a mixed-case spelling over ALL CAPS or all lower.
 * Returns how many cells changed per field.
 */
const PCT_FIELD = /prob|percent|pct|%|\brate\b|_rate$|ratio|share|margin|likelihood|confidence|completion|utili[sz]ation|discount|commission/i;

/** For percent-like number fields that mix whole percents and fractions, divide the whole percents by 100. */
export function normalizePercents(rows: Record<string, any>[], fields: { name: string; label?: string; type: string; role?: string }[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (!["number", "percent"].includes(f.type) || !PCT_FIELD.test(`${f.name} ${f.label || ""}`)) continue;
    let n = 0, big = 0, small = 0, max = -Infinity, min = Infinity;
    for (const r of rows) {
      const v = r[f.name];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      n++;
      if (v > 1) big++;
      else if (v > 0) small++;
      if (v > max) max = v;
      if (v < min) min = v;
    }
    // Only when both scales really occur and everything fits 0–100.
    if (!n || min < 0 || max > 100 || big < Math.max(2, n * 0.05) || small < Math.max(2, n * 0.05)) continue;
    for (const r of rows) if (typeof r[f.name] === "number" && r[f.name] > 1) r[f.name] = r[f.name] / 100;
    out.push(f.label || f.name);
  }
  return out;
}

export function normalizeCategories(rows: Record<string, any>[], fields: { name: string }[]): Record<string, number> {
  const changed: Record<string, number> = {};
  for (const f of fields) {
    const forms = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const v = r[f.name];
      if (typeof v !== "string" || !v) continue;
      const k = categoryKey(v);
      if (!k) continue;
      let m = forms.get(k);
      if (!m) forms.set(k, (m = new Map()));
      m.set(v, (m.get(v) || 0) + 1);
    }
    if (forms.size > 5000 && forms.size > rows.length * 0.5) continue; // free text, not categories
    const canon = new Map<string, string>();
    for (const [k, m] of Array.from(forms.entries())) {
      const opts = Array.from(m.entries()).map(([v, n]) => ({ v: v.trim().replace(/\s+/g, " "), n, mixed: /[a-z]/.test(v) && /[A-Z]/.test(v) }));
      opts.sort((a, b) => Number(b.mixed) - Number(a.mixed) || b.n - a.n || a.v.localeCompare(b.v));
      // Keep a consistently written ALL CAPS code ("USD", "EMEA") as it is.
      // Without a mixed-case form, prefer an ALL CAPS one over all lower case ("SOW" over "sow").
      const caps = (v: string) => (/[A-Z]/.test(v) ? 1 : 0);
      const best = opts.some((o) => o.mixed) ? opts[0].v : opts.sort((a, b) => caps(b.v) - caps(a.v) || b.n - a.n)[0].v;
      canon.set(k, best);
    }
    let n = 0;
    for (const r of rows) {
      const v = r[f.name];
      if (typeof v !== "string" || !v) continue;
      const c = canon.get(categoryKey(v));
      if (c != null && c !== v) {
        r[f.name] = c;
        n++;
      }
    }
    if (n) changed[f.name] = n;
  }
  return changed;
}

// ---------- Entity resolution ----------

const LEGAL_SUFFIX = /\b(incorporated|inc|corp|corporation|co|company|ltd|limited|llc|llp|plc|gmbh|ag|sa|sas|sarl|srl|spa|bv|nv|oy|ab|as|pty|pvt|private|kk|kg|se|the)\b/g;
const CONNECTORS = new Set(["and", "et", "und", "y", "the"]);
function baseKey(s: string): string {
  return String(s)
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    // German transliteration: Müller = Mueller = Muller, Büro = Buero = Buro
    .replace(/([bcdfghjklmnpqrstvwxz])(a|o|u)e/g, "$1$2")
    // Dotted abbreviations: S.p.A. → spa, U.S.A. → usa
    .replace(/\b([a-z])\.(?=[a-z]\.?)/g, "$1")
    .replace(/&/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(LEGAL_SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Fold plurals so "Office Supply" = "Office Supplies", "System" = "Systems"
    .replace(/\b([a-z]{3,})ies\b/g, "$1y")
    .replace(/\b([a-z]{3,}[^s\s])s\b/g, "$1");
}
export function entityKey(s: string): string {
  return baseKey(s).split(" ").filter((t) => t && !CONNECTORS.has(t)).sort().join(" ");
}
/** Spacing-insensitive key: "Van der Berg Kantoor" = "VanderBerg Kantoor". */
export function compactKey(s: string): string {
  return baseKey(s).replace(/ /g, "");
}

interface Overrides {
  id: string;
  split: string[]; // values that must never be merged ("value" keys)
  merges: [string, string][]; // forced merges
}

/**
 * Whole-string similarity alone over-merges names that share a long token
 * ("Karen Garcia" vs "Susan Garcia"). Require every token of the shorter
 * name to match some token of the longer one (typo-tolerant, initials allowed).
 */
export function tokensCompatible(a: string, b: string): boolean {
  const ta = a.split(/\s+/).filter(Boolean), tb = b.split(/\s+/).filter(Boolean);
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (!short.length) return false;
  return short.every((t) => long.some((u) => t === u || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u)) || (Math.min(t.length, u.length) >= 5 && jaroWinkler(t, u) >= 0.92)));
}

function resolveEntities(rows: Record<string, any>[], model: DataModel, field: string, threshold: number) {
  const idsDocId = `entity_ids:${model.id}:${field}`;
  const stored = get<{ id: string; map: Record<string, string> }>("entity_ids", idsDocId) || { id: idsDocId, map: {} };
  const ov = get<Overrides>("entity_overrides", `entity_overrides:${model.id}:${field}`) || { id: "", split: [], merges: [] };
  const stats = new Map<string, { count: number; sources: Set<string> }>();
  for (const r of rows) {
    const v = r[field];
    if (v == null || v === "") continue;
    const s = stats.get(v) || { count: 0, sources: new Set() };
    s.count++;
    s.sources.add(r._source);
    stats.set(v, s);
  }
  const values = Array.from(stats.keys());
  // Union-find over values, blocked by first character of normalized key.
  const parent = new Map<string, string>(values.map((v) => [v, v]));
  const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  const keys = new Map(values.map((v) => [v, entityKey(v)]));
  const compact = new Map(values.map((v) => [v, compactKey(v)]));
  const score = new Map<string, number>();
  const blocks = new Map<string, string[]>();
  for (const v of values) {
    const k = keys.get(v)!;
    const b = (compact.get(v) || k).slice(0, 1);
    if (!blocks.has(b)) blocks.set(b, []);
    blocks.get(b)!.push(v);
  }
  const split = new Set(ov.split);
  for (const group of Array.from(blocks.values())) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j];
        if (split.has(a) || split.has(b)) continue;
        const ka = keys.get(a)!, kb = keys.get(b)!;
        const same = ka === kb || (compact.get(a)!.length >= 6 && compact.get(a) === compact.get(b));
        // "Vendor 12" and "Vendor 21", "Store 3" and "Store 8" are different things.
        if (!same && (ka.match(/\d+/g) || []).join(",") !== (kb.match(/\d+/g) || []).join(",")) continue;
        const s = same ? 1 : jaroWinkler(ka, kb);
        if (s >= threshold && (same || tokensCompatible(ka, kb))) {
          parent.set(find(a), find(b));
          score.set(a, Math.max(score.get(a) || 0, s));
          score.set(b, Math.max(score.get(b) || 0, s));
        }
      }
    }
  }
  for (const [a, b] of ov.merges) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const clusters = new Map<string, string[]>();
  for (const v of values) {
    const r = find(v);
    if (!clusters.has(r)) clusters.set(r, []);
    clusters.get(r)!.push(v);
  }
  // Golden value: most frequent spelling, then the one seen in most sources.
  const golden = new Map<string, string>();
  const out: EntityCluster[] = [];
  let merged = 0;
  for (const members of Array.from(clusters.values())) {
    members.sort((a, b) => stats.get(b)!.sources.size - stats.get(a)!.sources.size || stats.get(b)!.count - stats.get(a)!.count || a.length - b.length);
    const g = members[0];
    // Stable master IDs: reuse an existing ID if any member already had one.
    let masterId = members.map((m) => stored.map[m]).find(Boolean);
    if (!masterId) masterId = newId("ent");
    for (const m of members) {
      stored.map[m] = masterId;
      golden.set(m, g);
    }
    if (members.length > 1) {
      merged += members.length - 1;
      out.push({
        masterId,
        field,
        golden: g,
        members: members.map((m) => ({ value: m, count: stats.get(m)!.count, sources: Array.from(stats.get(m)!.sources), score: m === g ? 1 : Math.round((score.get(m) || 1) * 100) / 100 })),
      });
    }
  }
  put("entity_ids", null, stored);
  for (const r of rows) {
    const v = r[field];
    if (v == null || v === "") continue;
    r[`${field}_raw`] = v;
    r[field] = golden.get(v) ?? v;
    r[`${field}_id`] = stored.map[v];
  }
  return { clusters: out.sort((a, b) => b.members.length - a.members.length), merged };
}

export function buildModel(model: DataModel, ws: Workspace, force = false): ModelBuild {
  const started = new Date().toISOString();
  const datasets = list<Dataset>("dataset", ws.id).filter((d) => d.mapping?.modelId === model.id);
  const checks: QualityCheck[] = [];
  let rows: Record<string, any>[] = [];
  let rejects: ModelBuild["rejects"] = [];
  let input = 0;
  const sources: ModelBuild["sources"] = [];
  const issues: Record<string, number> = {};
  for (const ds of datasets) {
    const t = transformDataset(ds, model, ws);
    for (const [k, n] of Object.entries(t.issues)) issues[k] = (issues[k] || 0) + n;
    rows = rows.concat(t.rows);
    rejects = rejects.concat(t.rejects);
    input += t.input;
    sources.push({ datasetId: ds.id, name: ds.name, rows: t.rows.length });
    ds.lastRunAt = started;
    ds.lastRunStats = { input: t.input, output: t.rows.length, rejected: t.rejects.length, placeholders: t.placeholders, errors: Array.from(new Set(t.rejects.slice(0, 50).map((r) => r.reason.replace(/".*"/, '"…"')))).slice(0, 5) };
    put("dataset", ws.id, ds);
  }

  // FX: convert every money field into the reporting (base) currency.
  let fxConverted = 0;
  const missingFx = new Set<string>();
  const moneyFields = model.fields.filter((f) => f.type === "money").map((f) => f.name);
  if (moneyFields.length) {
    for (const r of rows) {
      const cur = String((model.currencyField && r[model.currencyField]) || ws.baseCurrency).toUpperCase();
      if (model.currencyField) r[model.currencyField] = cur;
      const rate = cur === ws.baseCurrency ? 1 : ws.fxRates[cur];
      for (const f of moneyFields) {
        if (r[f] == null) continue;
        r[`${f}_orig`] = r[f];
        if (rate == null) {
          missingFx.add(cur);
          r[f] = null;
        } else {
          r[f] = Math.round(r[f] * rate * 100) / 100;
          if (rate !== 1) fxConverted++;
        }
      }
    }
  }

  // One spelling per category value before anything groups by it.
  const catFields = model.fields.filter((f) => f.type === "string" && f.role !== "key" && !/(^|_)(id|email|url)$/i.test(f.name));
  const respelled = normalizeCategories(rows, catFields);
  const respelledN = Object.values(respelled).reduce((a, b) => a + b, 0);
  if (respelledN)
    checks.push({
      name: "Category spellings unified",
      status: "pass",
      detail: `${respelledN} values rewritten to one spelling (case, spacing, punctuation): ${Object.entries(respelled).slice(0, 6).map(([f, n]) => `${model.fields.find((x) => x.name === f)?.label || f} ${n}`).join(", ")}.`,
    });
  // Percent columns typed both ways ("40%" → 0.4 next to a plain 40) end up on one 0–1 scale.
  const rescaled = normalizePercents(rows, model.fields);
  if (rescaled.length) checks.push({ name: "Percent scale unified", status: "pass", detail: `${rescaled.join(", ")}: values written as whole percents (40) and fractions (0.4 or 40%) put on one 0–1 scale.` });
  const issueList = Object.entries(issues).sort((a, b) => b[1] - a[1]);
  if (issueList.length)
    checks.push({
      name: "Incomplete cells",
      status: "warn",
      detail: `Kept every record; blank or unreadable cells were left empty: ${issueList.slice(0, 6).map(([k, n]) => `${k} (${n})`).join(", ")}.`,
    });

  // Derived fields (weighted pipeline, billable hours, inflow/outflow, categories...).
  applyDerive(rows, model);
  // Columns that disagree about the same thing (Stage "Closed Won" with Status "Open"): count them per source.
  for (const c of classifyConflicts(rows, model)) {
    checks.push({
      name: `Conflicting ${c.label.toLowerCase()} signals`,
      status: "warn",
      detail: `${c.count} rows: ${c.pairs.slice(0, 4).map((p) => `${p.a} but ${p.b} (${p.n})`).join("; ")}. ${c.rule}`,
    });
    for (const ds of datasets) {
      if (!ds.lastRunStats) continue;
      ds.lastRunStats.conflicts = (ds.lastRunStats.conflicts || 0) + (c.byDataset[ds.id] || 0);
      put("dataset", ws.id, ds);
    }
  }

  // Dedupe on key fields.
  let duplicatesRemoved = 0;
  if (model.keyFields.length) {
    const seen = new Set<string>();
    rows = rows.filter((r) => {
      const keyParts = model.keyFields.map((k) => r[k]);
      if (keyParts.some((k) => k == null || k === "")) return true;
      const key = (model.dedupeAcrossSources ? "" : r._dataset + "|") + keyParts.join("|");
      if (seen.has(key)) {
        duplicatesRemoved++;
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  // Entity resolution.
  let clusters: EntityCluster[] = [];
  let entitiesMerged = 0;
  for (const rule of model.resolve) {
    const res = resolveEntities(rows, model, rule.field, rule.threshold);
    clusters = clusters.concat(res.clusters);
    entitiesMerged += res.merged;
    // Over-merge guard: a single cluster absorbing > 25% of distinct values is suspicious.
    const distinct = new Set(rows.map((r) => r[`${rule.field}_raw`])).size || 1;
    const biggest = res.clusters[0]?.members.length || 0;
    checks.push({
      name: `Over-merge guard (${rule.field})`,
      status: biggest / distinct > 0.25 && distinct > 8 ? "fail" : "pass",
      detail: `${res.merged} spellings merged into golden records; largest cluster has ${biggest || 1} variants of ${distinct} distinct values.`,
    });
  }

  // Cross-source attribute completion (e.g. category known in ERP, missing in e-commerce).
  let valuesFilled = 0;
  for (const rule of model.fillFrom || []) {
    const votes = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const k = r[rule.byField], v = r[rule.field];
      if (k == null || v == null || v === "") continue;
      if (!votes.has(k)) votes.set(k, new Map());
      votes.get(k)!.set(v, (votes.get(k)!.get(v) || 0) + 1);
    }
    for (const r of rows) {
      if (r[rule.field] != null && r[rule.field] !== "") continue;
      const vs = votes.get(r[rule.byField]);
      if (!vs) continue;
      r[rule.field] = Array.from(vs.entries()).sort((a, b) => b[1] - a[1])[0][0];
      valuesFilled++;
    }
    if (valuesFilled) checks.push({ name: `Filled ${rule.field} from ${rule.byField}`, status: "pass", detail: `${valuesFilled} blank ${rule.field} values completed from other sources with the same ${rule.byField}.` });
  }

  // Cross-document enrichment: copy attributes from another model through a shared key.
  for (const lk of model.lookups || []) {
    const src = modelRows(lk.fromModelId);
    const idx = new Map<string, Record<string, any>>();
    for (const r of src) {
      const k = r[lk.fromField];
      if (k == null || k === "") continue;
      const ek = entityKey(String(k));
      if (!idx.has(ek)) idx.set(ek, r);
      const alt = personKey(String(k));
      if (alt && !idx.has(alt)) idx.set(alt, r);
    }
    let hit = 0, tot = 0;
    for (const r of rows) {
      const k = r[lk.onField];
      if (k == null || k === "") continue;
      tot++;
      const m = idx.get(entityKey(String(k))) || idx.get(personKey(String(k)) || "\u0000");
      if (m) hit++;
      for (const t of lk.take) r[t.as] = m ? (m[t.field] ?? null) : null;
    }
    const fromLabel = (get<DataModel>("model", lk.fromModelId, ws.id) || { label: "linked model" }).label;
    checks.push({ name: `Linked to ${fromLabel}`, status: tot && hit / tot < 0.5 ? "warn" : "pass", detail: `${hit} of ${tot} rows matched on ${lk.onField} → ${lk.fromField} (${tot ? Math.round((hit / tot) * 100) : 0}%).` });
  }

  // Quality checks (audit step).
  const rejectRate = input ? rejects.length / input : 0;
  checks.unshift({
    name: "Row rejection rate",
    status: rejectRate > model.maxRejectRate ? "fail" : rejectRate > 0 ? "warn" : "pass",
    detail: `${rejects.length} of ${input} rows rejected (${(rejectRate * 100).toFixed(1)}%; limit ${(model.maxRejectRate * 100).toFixed(0)}%).`,
  });
  checks.push({ name: "Sources mapped", status: datasets.length ? "pass" : "fail", detail: `${datasets.length} dataset(s) feed this model.` });
  if (moneyFields.length)
    checks.push({
      name: "FX coverage",
      status: missingFx.size ? "fail" : "pass",
      detail: missingFx.size ? `No ${ws.fxRateType} rate to ${ws.baseCurrency} for: ${Array.from(missingFx).join(", ")}. Add rates in Settings.` : `All amounts converted to ${ws.baseCurrency} (${fxConverted} converted, ${ws.fxRateType} rates).`,
    });
  for (const f of model.fields.filter((f) => f.required)) {
    const nulls = rows.filter((r) => r[f.name] == null).length;
    if (nulls) checks.push({ name: `Required: ${f.label}`, status: "warn", detail: `${nulls} rows have no ${f.label}.` });
  }
  if (model.timeField) {
    const today = new Date().toISOString().slice(0, 10);
    const future = rows.filter((r) => r[model.timeField!] && r[model.timeField!] > today).length;
    checks.push({ name: "Future-dated rows", status: future ? "warn" : "pass", detail: future ? `${future} rows dated after today.` : "No rows dated in the future." });
  }
  checks.push({ name: "Duplicates", status: "pass", detail: `${duplicatesRemoved} duplicate rows removed on key (${model.keyFields.join(", ") || "none"}).` });

  const failed = checks.some((c) => c.status === "fail");
  const status: ModelBuild["status"] = failed && !force ? "blocked" : "published";
  if (status === "published") putRows(`model:${model.id}`, rows);

  const build: ModelBuild = {
    id: newId("bld"),
    modelId: model.id,
    workspaceId: ws.id,
    status,
    startedAt: started,
    finishedAt: new Date().toISOString(),
    inputRows: input,
    outputRows: rows.length,
    rejectedRows: rejects.length,
    duplicatesRemoved,
    fxConverted,
    entitiesMerged,
    valuesFilled,
    checks,
    sources,
    clusters: clusters.slice(0, 200),
    rejects: rejects.slice(0, 200),
  };
  put("build", ws.id, build);
  audit(ws.id, status === "published" ? "model.published" : "model.blocked", `${model.label}: ${rows.length} rows from ${datasets.length} source(s)${failed && force ? " (forced past failed checks)" : ""}`);
  return build;
}

/** "Sharma, Priya" → same key as "Priya Sharma". */
export function personKey(s: string): string | null {
  const m = String(s).match(/^\s*([^,]+),\s*([^,]+)\s*$/);
  return m ? entityKey(`${m[2]} ${m[1]}`) : null;
}

/**
 * Rows where the columns a classification reads ("stage,status") point to different answers, e.g.
 * Stage "Closed Won" but Status "Open". The first column that names an outcome decides (so a stage
 * that says Won or Lost wins over a generic Open status); this reports how often that mattered.
 */
export function classifyConflicts(rows: Record<string, any>[], model: DataModel) {
  const out: { field: string; label: string; count: number; byDataset: Record<string, number>; pairs: { a: string; b: string; n: number }[]; rule: string }[] = [];
  for (const d of model.derive || []) {
    if (d.kind !== "classify") continue;
    const src = d.args[0].split(",").map((x) => x.trim()).filter(Boolean);
    if (src.length < 2) continue;
    const res = (JSON.parse(d.args[1] || "[]") as [string, string][]).map(([re, label]) => [new RegExp(re, "i"), label] as const);
    const dflt = d.args[2] || "Other";
    const lab = (f: string) => model.fields.find((x) => x.name === f)?.label || f;
    const pairs = new Map<string, number>();
    const byDataset: Record<string, number> = {};
    let count = 0;
    for (const r of rows) {
      const seen = src.filter((f) => r[f] != null && r[f] !== "").map((f) => ({ f, v: String(r[f]), out: res.find(([re]) => re.test(String(r[f])))?.[1] ?? dflt }));
      if (seen.length < 2 || seen.every((x) => x.out === seen[0].out)) continue;
      count++;
      byDataset[r._dataset] = (byDataset[r._dataset] || 0) + 1;
      const k = `${lab(seen[0].f)} "${seen[0].v}"|${lab(seen[1].f)} "${seen[1].v}"`;
      pairs.set(k, (pairs.get(k) || 0) + 1);
    }
    if (!count) continue;
    const label = model.fields.find((x) => x.name === d.field)?.label || d.field;
    out.push({
      field: d.field,
      label,
      count,
      byDataset,
      pairs: Array.from(pairs.entries()).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ a: k.split("|")[0], b: k.split("|")[1], n })),
      rule: `${label} follows ${src.map(lab).join(", then ")}: the first that names an outcome decides.`,
    });
  }
  return out;
}

const TRUTHY = /^(y|yes|true|1|billable|x|ja|oui|si|sí)$/i;
function num(v: any): number | null {
  return typeof v === "number" && isFinite(v) ? v : null;
}
export function applyDerive(rows: Record<string, any>[], model: DataModel) {
  for (const d of model.derive || []) {
    const [a, b, c] = d.args;
    if (d.kind === "classify") {
      const rules: [string, string][] = JSON.parse(b || "[]");
      const res = rules.map(([re, label]) => [new RegExp(re, "i"), label] as const);
      // "stage,status": the first field whose value matches a rule decides (a Status column can say Won/Lost when the stage doesn't).
      const src = a.split(",").map((x) => x.trim()).filter(Boolean);
      for (const r of rows) {
        let hit: string | undefined;
        for (const fld of src) {
          const v = r[fld] == null ? "" : String(r[fld]);
          hit = res.find(([re]) => re.test(v))?.[1];
          if (hit) break;
        }
        r[d.field] = hit ?? (c || "Other");
      }
      continue;
    }
    if (d.kind === "last_in_group") {
      const last = new Map<string, number>();
      rows.forEach((r, i) => last.set(String(r[a]), i));
      rows.forEach((r, i) => (r[d.field] = last.get(String(r[a])) === i ? "yes" : "no"));
      continue;
    }
    let ref = "";
    if (d.kind === "days_since") ref = new Date().toISOString().slice(0, 10);
    for (const r of rows) {
      let v: any = null;
      switch (d.kind) {
        case "multiply": {
          const x = num(r[a]), y = num(r[b]);
          v = x != null && y != null ? Math.round(x * y * (c ? Number(c) : 1) * 100) / 100 : null;
          break;
        }
        case "subtract": {
          const x = num(r[a]), y = num(r[b]);
          v = x != null || y != null ? Math.round(((x || 0) - (y || 0)) * 100) / 100 : null;
          break;
        }
        case "coalesce_diff": {
          const x = num(r[a]);
          const cr = num(r[b]), db = num(r[c]);
          v = x != null ? x : cr != null || db != null ? Math.round(((cr || 0) - (db || 0)) * 100) / 100 : null;
          break;
        }
        case "if_true": {
          const flag = r[a];
          const ok = flag === true || TRUTHY.test(String(flag ?? "").trim());
          v = ok ? num(r[b]) ?? 0 : 0;
          break;
        }
        case "month_of": {
          const x = r[a];
          v = typeof x === "string" && /^\d{4}-\d{2}/.test(x) ? x.slice(0, 7) : null;
          break;
        }
        case "days_since": {
          const x = r[a];
          v = x ? Math.round((Date.parse(ref) - Date.parse(String(x).slice(0, 10))) / 86400000) : null;
          if (v != null && b === "years") v = Math.round((v / 365.25) * 10) / 10;
          break;
        }
        case "sign_split": {
          const x = num(r[a]);
          v = x == null ? null : b === "neg" ? Math.max(-x, 0) : Math.max(x, 0);
          break;
        }
        case "scale": {
          const x = num(r[a]);
          v = x == null ? null : x > 1 ? x / 100 : x;
          break;
        }
      }
      r[d.field] = v;
    }
  }
}

export function modelRows(modelId: string) {
  return getRows(`model:${modelId}`);
}
