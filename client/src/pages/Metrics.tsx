import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Plus, Pencil, Trash2, BadgeCheck } from "lucide-react";
import type { DataModel, Metric } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

const AGGS = ["sum", "count", "count_distinct", "avg", "min", "max", "last"];

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><Label className="mb-1 block text-xs">{label}</Label>{children}</div>;
}

export default function Metrics() {
  const { wsId } = useWs();
  const { toast } = useToast();
  const { data: metrics = [] } = useQuery<Metric[]>({ queryKey: wk(wsId, "metrics") });
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const [edit, setEdit] = useState<Partial<Metric> | null>(null);
  const save = useMutation({
    mutationFn: () => (edit!.id ? api("PUT", `/api/ws/${wsId}/metrics/${edit!.id}`, edit) : api("POST", `/api/ws/${wsId}/metrics`, edit)),
    onSuccess: () => { invalidateWs(wsId); setEdit(null); },
    onError: (e: Error) => toast({ title: "Could not save metric", description: e.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/ws/${wsId}/metrics/${id}`),
    onSuccess: () => invalidateWs(wsId),
    onError: (e: Error) => toast({ title: "Cannot delete", description: e.message, variant: "destructive" }),
  });
  const em = models.find((m) => m.id === edit?.modelId);
  const describe = (x: Metric) => x.type === "ratio" ? `${metrics.find((y) => y.id === x.numerator)?.label} ÷ ${metrics.find((y) => y.id === x.denominator)?.label}` : `${x.agg}(${x.field || "*"})${x.filters?.length ? ` where ${x.filters.map((f) => `${f.field} ${f.op} ${JSON.stringify(f.value)}`).join(" and ")}` : ""}`;

  return (
    <div>
      <PageHeader title="Semantic layer" desc="One governed definition per business metric. Dashboards, exports and AI answers all compute from these, so “revenue” means the same thing everywhere. Ratios are recomputed at every grain instead of averaged."
        actions={<Button onClick={() => setEdit({ modelId: models[0]?.id, type: "simple", agg: "sum", format: "number", additivity: "additive", label: "", description: "" })} data-testid="button-new-metric"><Plus className="mr-1 h-4 w-4" />New metric</Button>} />
      <div className="space-y-4">
        {models.map((m) => {
          const ms = metrics.filter((x) => x.modelId === m.id);
          if (!ms.length) return null;
          return (
            <section key={m.id} className="rounded-lg border bg-card">
              <div className="border-b px-4 py-3 text-sm font-medium">{m.label}</div>
              <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
                <tbody>{ms.map((x) => (
                  <tr key={x.id} className="border-b last:border-0" data-testid={`row-metric-${x.name}`}>
                    <td className="px-4 py-2.5"><div className="flex items-center gap-1.5 font-medium">{x.label}{x.certified && <BadgeCheck className="h-4 w-4 text-primary" aria-label="Certified" />}</div><div className="text-xs text-muted-foreground">{x.description}</div></td>
                    <td className="px-2 py-2.5 font-mono text-xs">{describe(x)}</td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground">{x.format} · {x.additivity.replace("_", "-")} · v{x.version}</td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-right">
                      <Button size="icon" variant="ghost" aria-label="Edit" onClick={() => setEdit({ ...x })} data-testid={`button-edit-${x.name}`}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" aria-label="Delete" onClick={() => del.mutate(x.id)}><Trash2 className="h-4 w-4" /></Button>
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>
            </section>
          );
        })}
      </div>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit metric" : "New metric"}</DialogTitle></DialogHeader>
          {edit && (
            <div className="grid gap-3 sm:grid-cols-2">
              <F label="Model"><Select value={edit.modelId} onValueChange={(v) => setEdit({ ...edit, modelId: v })} disabled={!!edit.id}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{models.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent></Select></F>
              <F label="Label"><Input value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} data-testid="input-metric-label" /></F>
              <F label="Type"><Select value={edit.type} onValueChange={(v: any) => setEdit({ ...edit, type: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="simple">Aggregation</SelectItem><SelectItem value="ratio">Ratio of two metrics</SelectItem></SelectContent></Select></F>
              <F label="Format"><Select value={edit.format} onValueChange={(v: any) => setEdit({ ...edit, format: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["number", "integer", "currency", "percent"].map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent></Select></F>
              {edit.type === "simple" ? (<>
                <F label="Aggregation"><Select value={edit.agg} onValueChange={(v: any) => setEdit({ ...edit, agg: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{AGGS.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></F>
                <F label="Field"><Select value={edit.field || "__all"} onValueChange={(v) => setEdit({ ...edit, field: v === "__all" ? undefined : v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="__all">All rows (*)</SelectItem>{em?.fields.map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent></Select></F>
              </>) : (<>
                <F label="Numerator"><Select value={edit.numerator} onValueChange={(v) => setEdit({ ...edit, numerator: v })}><SelectTrigger><SelectValue placeholder="Metric" /></SelectTrigger><SelectContent>{metrics.filter((x) => x.modelId === edit.modelId && x.id !== edit.id).map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent></Select></F>
                <F label="Denominator"><Select value={edit.denominator} onValueChange={(v) => setEdit({ ...edit, denominator: v })}><SelectTrigger><SelectValue placeholder="Metric" /></SelectTrigger><SelectContent>{metrics.filter((x) => x.modelId === edit.modelId && x.id !== edit.id).map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent></Select></F>
              </>)}
              <F label="Additivity"><Select value={edit.additivity} onValueChange={(v: any) => setEdit({ ...edit, additivity: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="additive">Additive</SelectItem><SelectItem value="semi_additive">Semi-additive (balances)</SelectItem><SelectItem value="non_additive">Non-additive</SelectItem></SelectContent></Select></F>
              <label className="flex items-center gap-2 self-end pb-2 text-sm"><Switch checked={!!edit.certified} onCheckedChange={(v) => setEdit({ ...edit, certified: v })} />Certified</label>
              <div className="sm:col-span-2"><F label="Description"><Textarea rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></F></div>
            </div>
          )}
          <DialogFooter><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button onClick={() => save.mutate()} disabled={save.isPending || !edit?.label} data-testid="button-save-metric">Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
