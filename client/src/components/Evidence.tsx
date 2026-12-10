import { useState } from "react";
import { AlertTriangle, Eye, CheckCircle2, Info, FileText, ChevronDown } from "lucide-react";
import type { Finding } from "@shared/schema";
import { cn } from "@/lib/utils";

export const AREA_OF: Record<string, string> = {
  sales: "Sales", customers: "Customers", pipeline: "Pipeline", expenses: "Spend", marketing: "Marketing", employees: "Workforce",
  skills: "Skills", timesheets: "Utilization", payroll: "Payroll", cash: "Cash flow", inventory: "Inventory", data_health: "Data health", links: "Connections", goal: "Your question",
};
export const SEV: Record<Finding["severity"], { label: string; icon: any; cls: string }> = {
  risk: { label: "Risk", icon: AlertTriangle, cls: "sev-risk" },
  watch: { label: "Watch", icon: Eye, cls: "sev-watch" },
  positive: { label: "Good", icon: CheckCircle2, cls: "sev-positive" },
  info: { label: "Fact", icon: Info, cls: "sev-info" },
};
export const SEV_ORDER: Finding["severity"][] = ["risk", "watch", "positive", "info"];

export function SeverityBadge({ s }: { s: Finding["severity"] }) {
  const x = SEV[s];
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium", x.cls)}><x.icon className="h-3 w-3" />{x.label}</span>;
}

export function Sources({ list, max = 3 }: { list: string[]; max?: number }) {
  const [all, setAll] = useState(false);
  if (!list?.length) return <span className="text-muted-foreground">—</span>;
  const shown = all ? list : list.slice(0, max);
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((s) => <span key={s} className="inline-flex max-w-[220px] items-center gap-1 truncate rounded border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground"><FileText className="h-3 w-3 shrink-0" /><span className="truncate">{s}</span></span>)}
      {list.length > max && !all && <button className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => setAll(true)}>+{list.length - max} more</button>}
    </span>
  );
}

/** The row-and-column table of every finding: what, how much, how it was calculated, from which documents. */
export function FindingsTable({ findings, testId = "table-findings", compact }: { findings: Finding[]; testId?: string; compact?: boolean }) {
  if (!findings.length) return <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No findings for this view.</div>;
  return (
    <div className="overflow-x-auto rounded-lg border bg-card" data-testid={testId}>
      <table className="w-full min-w-[860px] text-sm">
        <thead>
          <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
            <th className="w-10 px-3 py-2 font-medium">#</th>
            <th className="px-3 py-2 font-medium">Finding</th>
            <th className="w-28 px-3 py-2 text-right font-medium">Value</th>
            {!compact && <th className="w-[28%] px-3 py-2 font-medium">How it was calculated</th>}
            <th className="w-[20%] px-3 py-2 font-medium">Source documents</th>
            <th className="w-20 px-3 py-2 font-medium">Flag</th>
          </tr>
        </thead>
        <tbody>
          {findings.map((f, i) => (
            <tr key={f.id} className="border-b align-top last:border-0" data-testid={`row-finding-${i}`}>
              <td className="px-3 py-2.5 text-xs text-muted-foreground tabular">{i + 1}</td>
              <td className="px-3 py-2.5">
                <div className="font-medium leading-snug">{f.title}</div>
                <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{f.detail}</div>
              </td>
              <td className="px-3 py-2.5 text-right font-medium tabular">{f.value ?? "—"}</td>
              {!compact && <td className="px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">{f.basis}{f.rows ? <span className="block pt-0.5 tabular">Based on {f.rows.toLocaleString("en-US")} records.</span> : null}</td>}
              <td className="px-3 py-2.5"><Sources list={f.sources} /></td>
              <td className="px-3 py-2.5"><SeverityBadge s={f.severity} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A finding as a compact card (overview "needs attention"). */
export function FindingCard({ f }: { f: Finding }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b py-3 last:border-0" data-testid={`card-finding-${f.id}`}>
      <div className="flex items-start gap-3">
        <div className="pt-0.5"><SeverityBadge s={f.severity} /></div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="text-sm font-medium leading-snug">{f.title}</div>
            {f.value && <div className="shrink-0 text-sm font-semibold tabular">{f.value}</div>}
          </div>
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{f.detail}</div>
          <button className="mt-1 inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} data-testid={`button-proof-${f.id}`}>
            <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />Proof
          </button>
          {open && (
            <div className="mt-1.5 rounded-md bg-muted/50 p-2.5 text-xs leading-relaxed">
              <div className="text-muted-foreground">{f.basis}</div>
              <div className="mt-1.5"><Sources list={f.sources} max={6} /></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
