import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import type { Dataset, SourceFile } from "@shared/schema";
import { PageHeader, StatusBadge } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { fmtBytes, fmtInt } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const DOC_FIELDS: [string, string, string][] = [
  ["document_type", "Document type", "text"], ["document_number", "Document number", "text"], ["vendor", "Vendor", "text"], ["customer", "Bill to", "text"],
  ["document_date", "Document date", "date"], ["due_date", "Due date", "date"], ["currency", "Currency", "text"],
  ["subtotal", "Subtotal", "number"], ["tax_amount", "Tax", "number"], ["total_amount", "Total", "number"],
];

function Conf({ v }: { v?: number }) {
  if (v == null) return <span className="text-xs text-muted-foreground">not found</span>;
  const c = v >= 0.95 ? "text-emerald-600 dark:text-emerald-400" : v >= 0.75 ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400";
  return <span className={cn("text-xs tabular", c)}>{v >= 1 ? "verified" : `${Math.round(v * 100)}%`}</span>;
}

export default function SourceDetail() {
  const { id } = useParams<{ id: string }>();
  const { wsId } = useWs();
  const { toast } = useToast();
  const { data: s } = useQuery<SourceFile>({ queryKey: wk(wsId, "sources", id) });
  const { data: datasets = [] } = useQuery<Dataset[]>({ queryKey: wk(wsId, "datasets") });
  const ds = datasets.filter((d) => s?.datasetIds.includes(d.id));
  const firstDs = s?.kind === "table" ? ds[0] : undefined;
  const { data: rows = [] } = useQuery<any[]>({ queryKey: ["/api/ws", wsId, "datasets", firstDs?.id || "x", "rows"], enabled: !!firstDs });
  const [form, setForm] = useState<Record<string, any>>({});
  useEffect(() => { if (s?.extracted) setForm({ ...s.extracted }); }, [s?.id, s?.extracted]);
  const save = useMutation({
    mutationFn: () => {
      const fields: Record<string, any> = {};
      for (const [k, , t] of DOC_FIELDS) if (form[k] !== undefined && form[k] !== "") fields[k] = t === "number" ? Number(form[k]) : form[k];
      return api("PATCH", `/api/ws/${wsId}/sources/${id}/fields`, { fields });
    },
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Fields verified", description: "The document inbox dataset was refreshed. Rebuild the Expenses model to include the change." }); },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  if (!s) return <div className="text-sm text-muted-foreground">Loading…</div>;
  const arith = s.extracted?.arithmetic_check;

  return (
    <div>
      <Link href="/sources" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Sources</Link>
      <PageHeader title={s.fileName} desc={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={s.status} /><span className="font-mono text-xs">{s.method}</span><span>{fmtBytes(s.sizeBytes)}</span>{s.pageCount ? <span>{s.pageCount} page(s)</span> : null}{s.ocrConfidence != null && <span className="tabular">OCR confidence {Math.round(s.ocrConfidence * 100)}%</span>}</span>} />
      {s.warnings?.length > 0 && <ul className="mb-4 space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">{s.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}

      {s.kind === "document" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-lg border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-medium">Extracted fields <span className="font-normal text-muted-foreground">via {s.extractionMethod || "rules"}</span></div>
              {arith && <span className={cn("text-xs", arith === "pass" ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600")}>Subtotal + tax = total: {arith}</span>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {DOC_FIELDS.map(([k, label, t]) => (
                <div key={k}>
                  <div className="mb-1 flex items-center justify-between"><Label htmlFor={k} className="text-xs">{label}</Label><Conf v={s.fieldConfidence?.[k]} /></div>
                  <Input id={k} type={t} step="0.01" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className="h-9" data-testid={`input-field-${k}`} />
                </div>
              ))}
            </div>
            <Button className="mt-4" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-verify"><CheckCircle2 className="mr-1.5 h-4 w-4" />Save as verified</Button>
          </section>
          <section className="rounded-lg border bg-card">
            <div className="border-b px-4 py-3 text-sm font-medium">Extracted text</div>
            <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs leading-relaxed text-muted-foreground" data-testid="text-ocr">{s.text || "(no text)"}</pre>
          </section>
        </div>
      ) : (
        <div className="space-y-4">
          {ds.map((d) => (
            <section key={d.id} className="rounded-lg border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm">
                <span className="font-medium">{d.name} <span className="font-normal text-muted-foreground tabular">· {fmtInt(d.rowCount)} rows · {d.columns.length} columns</span></span>
                <Link href={`/pipelines/${d.id}`}><Button size="sm" variant="secondary">{d.mapping ? "Edit mapping" : "Map to a model"}</Button></Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className="px-4 py-2 font-medium">Column</th><th className="px-2 py-2 font-medium">Type</th><th className="px-2 py-2 font-medium">Nulls</th><th className="px-2 py-2 font-medium">Distinct</th><th className="px-2 py-2 font-medium">Samples</th></tr></thead>
                  <tbody>{d.columns.map((c) => (
                    <tr key={c.name} className="border-b last:border-0"><td className="px-4 py-1.5 font-mono">{c.name}</td><td className="px-2 py-1.5">{c.inferredType}{c.numberLocale ? ` (${c.numberLocale})` : ""}{c.dateOrder ? ` (${c.dateOrder})` : ""}</td><td className="px-2 py-1.5 tabular">{Math.round(c.nullRate * 100)}%</td><td className="px-2 py-1.5 tabular">{c.distinct}</td><td className="max-w-[320px] truncate px-2 py-1.5 text-muted-foreground">{c.samples.join(" · ")}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          ))}
          {firstDs && rows.length > 0 && (
            <section className="rounded-lg border bg-card">
              <div className="border-b px-4 py-3 text-sm font-medium">First {rows.length} raw rows</div>
              <div className="max-h-[420px] overflow-auto">
                <table className="w-full text-xs"><thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground">{Object.keys(rows[0]).map((k) => <th key={k} className="whitespace-nowrap px-3 py-2 font-medium">{k}</th>)}</tr></thead>
                  <tbody>{rows.map((r, i) => <tr key={i} className="border-b last:border-0">{Object.keys(rows[0]).map((k) => <td key={k} className="whitespace-nowrap px-3 py-1.5">{String(r[k] ?? "")}</td>)}</tr>)}</tbody></table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
