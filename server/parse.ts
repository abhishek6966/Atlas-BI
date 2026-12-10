// Locale-aware value parsing and column profiling. These are the rules that let
// one platform read "1.234,56" from a German ERP and "1,234.56" from a US CRM,
// and "03/04/2026" correctly as either 3 April or 4 March.
import type { ColumnProfile, FieldType } from "@shared/schema";

const CURRENCY_SYMBOLS: Record<string, string> = {
  $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR", "₩": "KRW", "₽": "RUB", "₺": "TRY", "R$": "BRL", "₦": "NGN", "₱": "PHP", "฿": "THB", "₫": "VND", "zł": "PLN", "kr": "SEK", "CHF": "CHF", "A$": "AUD", "C$": "CAD", "S$": "SGD", "HK$": "HKD", AED: "AED",
};
export const ISO_CURRENCIES = new Set(
  "USD EUR GBP JPY INR CNY CAD AUD CHF SEK NOK DKK PLN CZK HUF BRL MXN ARS CLP COP PEN ZAR NGN KES EGP AED SAR QAR KWD TRY RUB KRW SGD HKD TWD THB MYR IDR PHP VND NZD ILS PKR BDT LKR".split(" "),
);

export function detectCurrency(s: string): string | undefined {
  const t = s.trim();
  for (const code of Array.from(ISO_CURRENCIES)) if (new RegExp(`(^|[^A-Z])${code}([^A-Z]|$)`).test(t)) return code;
  const syms = Object.keys(CURRENCY_SYMBOLS).sort((a, b) => b.length - a.length);
  for (const sym of syms) if (t.includes(sym)) return CURRENCY_SYMBOLS[sym];
  return undefined;
}

const CODES = "usd|eur|gbp|inr|jpy|cny|rmb|aud|cad|chf|sek|nok|dkk|sgd|hkd|nzd|zar|brl|mxn|aed|sar|rub|try|krw|pln|czk|huf|ils|thb|myr|idr|php|vnd|ngn|egp|kes|pkr|bdt|lkr|cop|clp|ars|pen|twd|qar|kwd|omr|bhd|ron|uah";
const CUR_PREFIX = new RegExp(`^(?:(?:${CODES})\\b\\.?|rs\\.?|r\\$|us\\$|a\\$|c\\$|s\\$|hk\\$|kr\\.?|zł|chf|fr\\.?|dhs?|sr|rm|rp|₱|lei)\\s*`, "i");
const CUR_SUFFIX = new RegExp(`\\s*(?:\\b(?:${CODES})|rs\\.?|kr\\.?|zł|sek|dkk|nok|lei|ft|kč|€|\\$|£|¥|₹)\\.?$`, "i");

/** Parse a number honoring locale. Returns null when not a number. */
export function parseNumber(raw: any, locale: "auto" | "US" | "EU" = "auto"): number | null {
  if (raw == null) return null;
  if (typeof raw === "number") return isFinite(raw) ? raw : null;
  let s = String(raw).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/-$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  const word = String(raw).trim().toLowerCase().replace(/[₹$€£]/g, "");
  const scale = word.match(/([+-]?[\d.,]+)\s*(lakh|lac|crore|cr)\b/);
  if (scale) {
    const base = parseNumber(scale[1]);
    if (base != null) return base * (/crore|^cr$/.test(scale[2]) ? 10_000_000 : 100_000);
  }
  // 85k, $1.2m, 3bn — short scale suffixes in hand-typed sheets.
  const short = s.toLowerCase().replace(/[₹$€£]/g, "").match(/^(?:[a-z]{3}\s*)?([+-]?\d[\d.,]*)\s*(k|m|mn|mm|bn)$/);
  if (short) {
    const base = parseNumber(short[1]);
    if (base != null) return (neg ? -1 : 1) * base * (short[2] === "k" ? 1e3 : short[2] === "bn" ? 1e9 : 1e6);
  }
  // Letters are only allowed as a currency code or symbol before or after the number
  // ("USD 1,200", "1.200 EUR", "Rs. 500"); "E10042", "Person 7" or "6100 Software" are not numbers.
  s = s.replace(/%$/, "").trim();
  const sign = /^[-+]/.test(s) ? s[0] : "";
  if (sign) s = s.slice(1).trim();
  s = sign + s.replace(CUR_PREFIX, "").replace(CUR_SUFFIX, "").trim();
  if (/^[-+]?\d+(\.\d+)?e[-+]?\d+$/i.test(s)) {
    const e = Number(s);
    return isFinite(e) ? (neg ? -e : e) : null;
  }
  if (/[A-Za-z]/.test(s)) return null;
  s = s.replace(/[$€£¥₹₩₽₺₦₱฿₫\s'\u00a0]/g, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (s.startsWith("+")) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s)) return null;
  // 1,23,456.78 — Indian grouping. A single comma (1,234) stays a thousands separator.
  if ((s.match(/,/g) || []).length >= 2 && /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/.test(s)) {
    const n = Number(s.replace(/,/g, ""));
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let loc = locale;
  if (loc === "auto") {
    if (lastDot >= 0 && lastComma >= 0) loc = lastComma > lastDot ? "EU" : "US";
    else if (lastComma >= 0) {
      // "1,234" (thousands) vs "12,5" (decimal)
      const tail = s.length - lastComma - 1;
      loc = tail === 3 && (s.match(/,/g) || []).length >= 1 && !/^0,/.test(s) ? "US" : "EU";
    } else loc = "US";
  }
  if (loc === "EU") s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  if (!isFinite(n)) return null;
  return neg ? -n : n;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  janv: 1, fevr: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, okt: 10, dez: 12, mrz: 3, ene: 1, abr: 4, ago: 8, dic: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");
function valid(y: number, m: number, d: number) {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Parse a date to ISO YYYY-MM-DD. Timestamps with zones are converted to the workspace time zone first. */
export function parseDate(raw: any, order: "auto" | "YMD" | "DMY" | "MDY" = "auto", timezone = "UTC"): string | null {
  if (raw == null || raw === "") return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  if (typeof raw === "number") {
    // Excel serial date
    if (raw > 20000 && raw < 80000) return new Date(Math.round((raw - 25569) * 86400000)).toISOString().slice(0, 10);
    return null;
  }
  const s = String(raw).trim();
  // ISO timestamp with time zone → convert into workspace TZ before bucketing.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      try {
        return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
      } catch {
        return d.toISOString().slice(0, 10);
      }
    }
  }
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})[-/.](\d{1,2})$/); // pay periods like 2026-03
  if (m && +m[2] >= 1 && +m[2] <= 12) return valid(+m[1], +m[2], 1);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y > 60 ? 1900 : 2000;
    const a = +m[1];
    const b = +m[2];
    if (order === "MDY") return valid(y, a, b);
    if (order === "DMY") return valid(y, b, a);
    if (a > 12) return valid(y, b, a);
    if (b > 12) return valid(y, a, b);
    return valid(y, b, a); // ambiguous: default day-first (most of the world); profile overrides
  }
  m = s.match(/^(\d{1,2})\.?[\s\-/]+([A-Za-zÀ-ÿ]+)\.?,?[\s\-/]+(\d{4}|\d{2})\b/);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase().normalize("NFD").replace(/[^a-z]/g, "").slice(0, 4)] || MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mo) return valid(m[3].length === 2 ? 2000 + +m[3] - (+m[3] > 60 ? 100 : 0) : +m[3], mo, +m[1]);
  }
  m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m) {
    const mo = MONTHS[m[1].toLowerCase().slice(0, 3)];
    if (mo) return valid(+m[3], mo, +m[2]);
  }
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  return null;
}

export function parseBool(raw: any): boolean | null {
  if (typeof raw === "boolean") return raw;
  const s = String(raw ?? "").trim().toLowerCase();
  if (["true", "yes", "y", "1", "t", "si", "oui", "ja"].includes(s)) return true;
  if (["false", "no", "n", "0", "f", "non", "nein"].includes(s)) return false;
  return null;
}

export function profileColumns(rows: Record<string, any>[]): ColumnProfile[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) if (!seen.has(k)) seen.add(k), names.push(k);
  const sample = rows.length > 5000 ? rows.filter((_, i) => i % Math.ceil(rows.length / 5000) === 0) : rows;
  return names.map((name) => {
    const vals = sample.map((r) => r[name]).filter((v) => v != null && String(v).trim() !== "");
    const nullRate = sample.length ? 1 - vals.length / sample.length : 1;
    // Distinct over every row (not the sample), so ID columns and category counts are exact.
    const all = new Set<string>();
    if (sample === rows) for (const v of vals) all.add(String(v));
    else
      for (const r of rows) {
        const v = r[name];
        if (v != null && String(v).trim() !== "") all.add(String(v));
      }
    const distinct = all.size;
    let num = 0, int = 0, date = 0, bool = 0, money = 0, eu = 0, us = 0, dmy = 0, mdy = 0;
    for (const v of vals) {
      const s = String(v).trim();
      if (parseDate(v) && !/^\d+(\.\d+)?$/.test(s)) {
        date++;
        const mm = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.]/);
        if (mm) {
          if (+mm[1] > 12) dmy++;
          if (+mm[2] > 12) mdy++;
        }
        continue;
      }
      const n = parseNumber(v);
      if (n != null) {
        num++;
        if (Number.isInteger(n)) int++;
        if (/[$€£¥₹]|\b[A-Z]{3}\b/.test(s)) money++;
        if (/\d\.\d{3},\d/.test(s) || /^\d+,\d{1,2}$/.test(s)) eu++;
        if (/\d,\d{3}\.\d/.test(s)) us++;
        continue;
      }
      if (parseBool(v) != null) bool++;
    }
    const n = vals.length || 1;
    let inferredType: FieldType = "string";
    if (date / n > 0.8) inferredType = "date";
    else if (num / n > 0.9) inferredType = money / n > 0.3 ? "money" : int === num && !/price|amount|total|cost|revenue|value/i.test(name) ? "integer" : "number";
    else if (bool / n > 0.9 && distinct <= 3) inferredType = "boolean";
    const p: ColumnProfile = {
      name,
      inferredType,
      nullRate: Math.round(nullRate * 1000) / 1000,
      distinct,
      samples: Array.from(new Set(vals.slice(0, 50).map((v) => String(v)))).slice(0, 5),
    };
    if (inferredType === "number" || inferredType === "integer" || inferredType === "money") {
      const ns = vals.map((v) => parseNumber(v)).filter((x): x is number => x != null);
      if (ns.length) {
        p.min = Math.min(...ns);
        p.max = Math.max(...ns);
      }
      if (eu > us) p.numberLocale = "EU";
      else if (us > 0) p.numberLocale = "US";
    }
    if (inferredType === "date") {
      p.dateOrder = mdy > dmy ? "MDY" : dmy > 0 ? "DMY" : "YMD";
      const ds = vals.map((v) => parseDate(v, p.dateOrder)).filter(Boolean).sort() as string[];
      if (ds.length) {
        p.min = ds[0];
        p.max = ds[ds.length - 1];
      }
    }
    return p;
  });
}
