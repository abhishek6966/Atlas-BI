// Rule-based invoice / receipt fields. Used only after a document is classified
// as a supplier document, so meeting notes are not forced through this schema.
import { detectCurrency, parseDate, parseNumber } from "../parse";

export interface DocFields {
  fields: Record<string, any>;
  confidence: Record<string, number>;
}

function findLabeled(
  text: string,
  labels: string[],
  valueRe: string,
): { value: string; conf: number } | null {
  for (const l of labels) {
    const re = new RegExp(
      `\\b${l}[ \\t]*(?:no\\.?|number|#|n°)?[ \\t]*[:#.\\-]?[ \\t]*(${valueRe})`,
      "i",
    );
    const m = text.match(re);
    if (m) return { value: m[1].trim(), conf: 0.9 };
  }
  return null;
}

export function extractDocumentFields(text: string, ocrConf = 1): DocFields {
  const fields: Record<string, any> = {};
  const confidence: Record<string, number> = {};
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const lower = text.toLowerCase();
  const docType = /credit note|gutschrift/.test(lower)
    ? "credit_note"
    : /receipt|quittung|recibo/.test(lower)
      ? "receipt"
      : /purchase order|bestellung/.test(lower) &&
          !/invoice|rechnung|facture/.test(lower)
        ? "purchase_order"
        : /invoice|rechnung|facture|factura|fattura/.test(lower)
          ? "invoice"
          : "document";
  fields.document_type = docType;
  confidence.document_type = docType === "document" ? 0.4 : 0.9;

  const num = findLabeled(
    text,
    [
      "invoice",
      "rechnung",
      "facture",
      "factura",
      "fattura",
      "receipt",
      "order",
      "document",
    ],
    "(?=[A-Z\\-/]*\\d)[A-Z0-9][A-Z0-9\\-/]{2,}",
  );
  if (num) {
    fields.document_number = num.value;
    confidence.document_number = num.conf;
  }

  const dateRe =
    "\\d{1,4}[\\-/.]\\d{1,2}[\\-/.]\\d{2,4}|\\d{1,2}\\s+[A-Za-z]{3,9}\\.?\\s+\\d{4}|[A-Za-z]{3,9}\\.?\\s+\\d{1,2},?\\s+\\d{4}";
  const d = findLabeled(
    text,
    ["invoice date", "date of issue", "issue date", "date", "datum", "fecha"],
    dateRe,
  );
  if (d) {
    const iso = parseDate(d.value);
    if (iso) {
      fields.document_date = iso;
      confidence.document_date = 0.85;
    }
  }
  const due = findLabeled(
    text,
    ["due date", "payment due", "due", "fällig", "vencimiento"],
    dateRe,
  );
  if (due) {
    const iso = parseDate(due.value);
    if (iso) {
      fields.due_date = iso;
      confidence.due_date = 0.8;
    }
  }

  const money = "[-(]?[A-Z]{0,3}\\s?[$€£¥₹]?\\s?\\d[\\d.,' ]*\\d(?:\\)?)";
  const total = findLabeled(
    text,
    [
      "grand total",
      "total due",
      "amount due",
      "balance due",
      "total amount",
      "invoice total",
      "amount payable",
      "total",
      "gesamtbetrag",
      "montant total",
      "importe total",
    ],
    money,
  );
  if (total) {
    const n = parseNumber(total.value);
    if (n != null) {
      fields.total_amount = n;
      confidence.total_amount = 0.85;
    }
  }
  const sub = findLabeled(
    text,
    ["subtotal", "sub-total", "net amount", "net total", "zwischensumme"],
    money,
  );
  if (sub) {
    const n = parseNumber(sub.value);
    if (n != null) {
      fields.subtotal = n;
      confidence.subtotal = 0.8;
    }
  }
  const rate = "(?:[ \\t]*\\(?\\d{1,2}(?:[.,]\\d+)?[ \\t]*%\\)?)?";
  const tax = findLabeled(
    text,
    ["sales tax", "vat", "tax", "gst", "mwst", "tva", "iva"].map(
      (l) => l + rate,
    ),
    money,
  );
  if (tax) {
    const n = parseNumber(tax.value);
    if (n != null) {
      fields.tax_amount = n;
      confidence.tax_amount = 0.7;
    }
  }
  const cur =
    detectCurrency(total?.value || "") || detectCurrency(text.slice(0, 4000));
  if (cur) {
    fields.currency = cur;
    confidence.currency = total && detectCurrency(total.value) ? 0.9 : 0.6;
  }

  const vendor = findLabeled(
    text,
    ["from", "vendor", "supplier", "seller", "bill from", "billed by"],
    "[^\\n]{3,60}",
  );
  if (vendor) {
    fields.vendor = vendor.value.replace(/\s{2,}.*/, "");
    confidence.vendor = 0.75;
  } else if (lines.length) {
    const first = lines.find(
      (l) =>
        /[A-Za-z\u00C0-\u024F]{3}/.test(l) &&
        !/^(tax\s+)?(invoice|receipt|date|page)/i.test(l),
    );
    if (first) {
      fields.vendor = first
        .replace(/\s{2,}.*/, "")
        .replace(/\s*(tax\s+)?invoice\b.*$/i, "")
        .slice(0, 80);
      confidence.vendor = 0.5;
    }
  }
  const cust = findLabeled(
    text,
    ["bill to", "billed to", "customer", "sold to", "client"],
    "[^\\n]{3,60}",
  );
  if (cust) {
    fields.customer = cust.value.replace(/\s{2,}.*/, "");
    confidence.customer = 0.7;
  }

  if (
    fields.subtotal != null &&
    fields.tax_amount != null &&
    fields.total_amount != null
  ) {
    const ok =
      Math.abs(fields.subtotal + fields.tax_amount - fields.total_amount) <=
      Math.max(0.02, 0.005 * Math.abs(fields.total_amount));
    for (const k of ["subtotal", "tax_amount", "total_amount"])
      confidence[k] = ok ? 0.97 : Math.min(confidence[k], 0.5);
    fields.arithmetic_check = ok ? "pass" : "fail";
  }
  for (const k of Object.keys(confidence))
    confidence[k] =
      Math.round(confidence[k] * Math.min(1, ocrConf + 0.1) * 100) / 100;
  return { fields, confidence };
}

export const SPEND_KINDS = [
  "invoice",
  "receipt",
  "credit_note",
  "purchase_order",
];
