// Pulls decisions, actions, risks, deadlines, amounts and a short summary out of
// prose. Every item is a sentence that is actually in the document.
import { parseDate, parseNumber } from "../parse";

export interface InsightItem {
  document: string;
  category: string;
  kind: string;
  detail: string;
  who: string | null;
  when_date: string | null;
  amount: number | null;
}

const SENT = /(?<=[.!?])\s+(?=[A-Z0-9“"(\[])|\n+/;

function sentences(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split(SENT)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 12 && s.length <= 400);
}

function whoOf(s: string): string | null {
  const m = s.match(
    /\b(?:by|from|owner[: ]+|assignee[: ]+)\s+([A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){0,2})/,
  );
  if (m) return m[1];
  const m2 = s.match(
    /^([A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){0,2})\s+(?:to|will|shall|must)\b/,
  );
  return m2 ? m2[1] : null;
}

function whenOf(s: string): string | null {
  const m = s.match(
    /(\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/,
  );
  return m ? parseDate(m[1]) : null;
}

function amountOf(s: string): number | null {
  const m = s.match(
    /([$€£¥₹]\s?\d[\d,.' ]*|\b\d[\d,.' ]*\s?(?:lakh|crore|cr)\b|\b(?:USD|EUR|GBP|INR|JPY|CHF|CAD|AUD)\s?\d[\d,.' ]*)/i,
  );
  return m ? parseNumber(m[1]) : null;
}

const RULES: { kind: string; re: RegExp }[] = [
  {
    kind: "decision",
    re: /\b(resolved that|decided that|approved|it was agreed|the board agreed|motion (?:carried|passed)|hereby agree)\b/i,
  },
  {
    kind: "action",
    re: /\b(action item|to-?do|will follow up|responsible for|next step|please (?:send|review|prepare|confirm)|assigned to)\b/i,
  },
  {
    kind: "risk",
    re: /\b(risk|liabilit(?:y|ies)|penalty|breach|default|non-compliance|hazard|overdue|shortfall)\b/i,
  },
  {
    kind: "obligation",
    re: /\b(shall|must|is required to|obligat|undertakes to|covenant)\b/i,
  },
  {
    kind: "deadline",
    re: /\b(due by|no later than|deadline|expires on|by close of|payment due)\b/i,
  },
];

export function extractInsights(
  text: string,
  document: string,
  category: string,
): { summary: string; items: InsightItem[] } {
  const clean = (text || "").replace(/\u0000/g, "").slice(0, 200_000);
  const lines = sentences(clean);
  const summaryBits = lines
    .filter((s) => /[a-z]/.test(s) && !/^(page|confidential|draft)\b/i.test(s))
    .slice(0, 3);
  const summary = (
    summaryBits.join(" ") || clean.replace(/\s+/g, " ").slice(0, 400)
  ).slice(0, 600);
  const items: InsightItem[] = [];
  const seen = new Set<string>();
  const push = (kind: string, detail: string) => {
    const key = `${kind}:${detail.slice(0, 80).toLowerCase()}`;
    if (seen.has(key) || items.length >= 40) return;
    seen.add(key);
    items.push({
      document,
      category,
      kind,
      detail: detail.slice(0, 280),
      who: whoOf(detail),
      when_date: whenOf(detail),
      amount: amountOf(detail),
    });
  };
  for (const s of lines) {
    for (const rule of RULES) if (rule.re.test(s)) push(rule.kind, s);
    if (
      /\d/.test(s) &&
      /\b(total|percent|%|revenue|cost|headcount|score|balance|units)\b/i.test(
        s,
      )
    )
      push("fact", s);
  }
  const email = clean.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  for (const e of Array.from(new Set(email)).slice(0, 8)) push("entity", e);
  const orgs =
    clean.match(
      /\b[A-Z][\w&.'’-]+(?:\s+[A-Z][\w&.'’-]+){0,3}\s(?:Inc\.?|LLC|Ltd\.?|GmbH|S\.?A\.?|PLC|LLP|Corp\.?|Pvt\.?\s?Ltd\.?)\b/g,
    ) || [];
  for (const o of Array.from(new Set(orgs)).slice(0, 8)) push("entity", o);
  return { summary, items };
}
