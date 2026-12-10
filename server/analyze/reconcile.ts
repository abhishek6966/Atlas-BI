// Cross-document checks. A gap is reported as a gap, not as proof that a
// record is missing: the two sources often cover different things.
import type { DataModel, Finding, Workspace } from "@shared/schema";
import { formatValue } from "@shared/engine";
import { list, newId, put } from "../db";
import { modelRows } from "../etl";
import { parseDate, parseNumber } from "../parse";

function add(
  ws: Workspace,
  partial: Omit<Finding, "id" | "workspaceId" | "rank">,
) {
  const n = list<Finding>("finding", ws.id).length;
  put("finding", ws.id, {
    ...partial,
    id: newId("fnd"),
    workspaceId: ws.id,
    rank: n,
    sources: partial.sources,
    rows: partial.rows,
  });
}

function moneyField(model: DataModel): string | undefined {
  return (
    model.fields.find((f) => f.type === "money" && f.role === "measure")
      ?.name ||
    model.fields.find(
      (f) =>
        /amount|total|spend|revenue|rent|gross/.test(f.name) &&
        f.role === "measure",
    )?.name
  );
}

function span(
  rows: Record<string, any>[],
  time?: string,
): { from: string; to: string; total: number } | null {
  if (!time) return null;
  let from = "";
  let to = "";
  for (const r of rows) {
    const d = parseDate(r[time]) || "";
    if (!d) continue;
    if (!from || d < from) from = d;
    if (!to || d > to) to = d;
  }
  return from ? { from, to, total: 0 } : null;
}

function sumBetween(
  rows: Record<string, any>[],
  time: string,
  field: string,
  from: string,
  to: string,
): number {
  let t = 0;
  for (const r of rows) {
    const d = parseDate(r[time]) || "";
    if (!d || d < from || d > to) continue;
    const v = parseNumber(r[field]);
    if (v != null) t += v;
  }
  return t;
}

export function addReconciliation(ws: Workspace) {
  const models = list<DataModel>("model", ws.id);
  const by = (key: string) => models.find((m) => m.domain === key);
  const expenses = by("expenses");
  const cash = by("cash");
  const cur = ws.baseCurrency;
  if (expenses?.timeField && cash?.timeField) {
    const ef = moneyField(expenses);
    const cf =
      cash.fields.find(
        (f) => /out|debit|spend/.test(f.name) && f.role === "measure",
      )?.name || moneyField(cash);
    if (ef && cf) {
      const er = modelRows(expenses.id);
      const cr = modelRows(cash.id);
      const a = span(er, expenses.timeField);
      const b = span(cr, cash.timeField);
      if (a && b) {
        const from = a.from > b.from ? a.from : b.from;
        const to = a.to < b.to ? a.to : b.to;
        if (from < to) {
          const inv = sumBetween(er, expenses.timeField, ef, from, to);
          const paid = sumBetween(cr, cash.timeField, cf, from, to);
          if (inv > 0 && paid > 0) {
            const gap = inv - paid;
            const share = Math.abs(gap) / inv;
            add(ws, {
              domain: "expenses",
              modelId: expenses.id,
              severity: share >= 0.15 ? "watch" : "info",
              category: "link",
              title: `Invoices ${formatValue(inv, "currency", cur)} vs payments ${formatValue(paid, "currency", cur)} in the overlap`,
              detail: `${from} to ${to}. Difference ${formatValue(gap, "currency", cur)}. The bank file and the invoices do not have to match one-for-one (timing, partial payments, items that are not invoices).`,
              value: formatValue(gap, "currency", cur),
              basis: `Sum of ${ef} on supplier documents and sum of ${cf} on the cash model, limited to the dates both cover.`,
              sources: [expenses.label, cash.label],
              rows: er.length + cr.length,
            });
          }
        }
      }
    }
  }
  const budget = models.find(
    (m) =>
      /budget|plan|forecast/.test(
        `${m.name} ${m.label} ${m.fields.map((f) => f.name).join(" ")}`,
      ) && m.domain !== "sales",
  );
  const actual =
    by("sales") ||
    models.find((m) => moneyField(m) && m.timeField && m.id !== budget?.id);
  if (budget?.timeField && actual?.timeField) {
    const bf = moneyField(budget);
    const af = moneyField(actual);
    if (bf && af) {
      const br = modelRows(budget.id);
      const ar = modelRows(actual.id);
      const bs = span(br, budget.timeField);
      const as = span(ar, actual.timeField);
      if (bs && as) {
        const from = bs.from > as.from ? bs.from : as.from;
        const to = bs.to < as.to ? bs.to : as.to;
        if (from < to) {
          const bsum = sumBetween(br, budget.timeField, bf, from, to);
          const asum = sumBetween(ar, actual.timeField, af, from, to);
          if (bsum > 0 && asum !== 0) {
            const gap = asum - bsum;
            add(ws, {
              domain: actual.domain || "custom",
              modelId: actual.id,
              severity: Math.abs(gap) / bsum >= 0.1 ? "watch" : "info",
              category: "link",
              title: `Actual ${formatValue(asum, "currency", cur)} vs budget ${formatValue(bsum, "currency", cur)}`,
              detail: `${from} to ${to}. Actual minus budget is ${formatValue(gap, "currency", cur)}.`,
              value: formatValue(gap, "currency", cur),
              basis: `Sum of ${af} and sum of ${bf} on the overlapping dates. Columns were matched because one model looks like a budget and the other has a money total.`,
              sources: [actual.label, budget.label],
              rows: ar.length + br.length,
            });
          }
        }
      }
    }
  }
}
