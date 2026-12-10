import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import { Wand2, Sparkles, Eye, Save, Plus, X, Boxes } from "lucide-react";
import type { DataModel, Dataset, DatasetMapping, ColumnMap, Filter } from "@shared/schema";
import { PageHeader, Empty } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { fmtInt } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const NONE = "__none";
const CONST = "__const";
const TRANSFORMS = ["none", "trim", "upper", "lower", "title", "negate", "abs", "country"];
const OPS: Filter["op"][] = ["eq", "neq", "contains", "gt", "gte", "lt", "lte", "in", "nin"];

export default function Pipelines() {
  const params = useParams<{ id?: string }>();
  const [, nav] = useLocation();
  const { wsId } = useWs();
  const { toast } = useToast();
  const { data: datasets = [] } = useQuery<Dataset[]>({ queryKey: wk(wsId, "datasets") });
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const selId = params.id || datasets[0]?.id;
  const ds = datasets.find((d) => d.id === selId);
  const [mapping, setMapping] = useState<DatasetMapping | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    setPreview(null); setNote("");
    if (!ds) return;
    setMapping(ds.mapping ? JSON.parse(JSON.stringify(ds.mapping)) : models[0] ? { modelId: "", columns: {}, numberLocale: "auto", dateOrder: "auto", filters: [] } : null);
  }, [ds?.id, models.length]);

  const model = models.find((m) => m.id === mapping?.modelId);
  const cols = ds?.columns.map((c) => c.name) || [];

  const suggest = useMutation({
    mutationFn: (useAi: boolean) => api("POST", `/api/ws/${wsId}/datasets/${ds!.id}/suggest`, { modelId: mapping!.modelId, useAi }),
    onSuccess: (r: any) => {
      setMapping({ ...mapping!, ...r.mapping, filters: mapping!.filters?.length ? mapping!.filters : r.mapping.filters || [] });
      setNote(r.via === "rules" ? `Suggested by rules (synonyms + fuzzy match).${r.note ? " " + r.note : ""}` : `Suggested by ${r.via}.`);
    },
    onError: (e: Error) => toast({ title: "Suggestion failed", description: e.message, variant: "destructive" }),
  });
  const runPreview = useMutation({
    mutationFn: () => api("POST", `/api/ws/${wsId}/datasets/${ds!.id}/preview`, { mapping }),
    onSuccess: setPreview,
    onError: (e: Error) => toast({ title: "Preview failed", description: e.message, variant: "destructive" }),
  });
  const save = useMutation({
    mutationFn: () => api("PUT", `/api/ws/${wsId}/datasets/${ds!.id}/mapping`, { mapping }),
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Mapping saved", description: `Rebuild "${model?.label}" in Models to publish the change.` }); },
  });
  const unmap = useMutation({
    mutationFn: () => api("PUT", `/api/ws/${wsId}/datasets/${ds!.id}/mapping`, { mapping: null }),
    onSuccess: () => { invalidateWs(wsId); setMapping({ modelId: "", columns: {}, numberLocale: "auto", dateOrder: "auto", filters: [] }); },
  });
  const createModel = useMutation({
    mutationFn: () => api("POST", `/api/ws/${wsId}/datasets/${ds!.id}/create-model`, { label: ds!.name }),
    onSuccess: (m: any) => { invalidateWs(wsId); toast({ title: "Model created", description: `${m.label} with ${m.fields.length} fields. Build it in Models.` }); },
  });

  const setCol = (field: string, patch: Partial<ColumnMap> | null) => {
    const next = { ...mapping!.columns };
    if (patch === null) delete next[field];
    else next[field] = { ...(next[field] || {}), ...patch };
    setMapping({ ...mapping!, columns: next });
  };

  if (!datasets.length) return <div><PageHeader title="Pipelines" /><Empty title="No datasets yet">Upload a file in Sources first.</Empty></div>;

  return (
    <div>
      <PageHeader title="Pipelines" desc="Each company's data is shaped differently. Map every dataset onto a shared model once; the mapping is saved and re-applied on every refresh." />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="rounded-lg border bg-card p-2 lg:max-h-[calc(100vh-180px)] lg:overflow-auto">
          {datasets.map((d) => (
            <button key={d.id} onClick={() => nav(`/pipelines/${d.id}`)} data-testid={`button-ds-${d.id}`}
              className={cn("block w-full rounded-md px-3 py-2 text-left text-sm", d.id === selId ? "bg-accent" : "hover:bg-muted/60")}>
              <div className="truncate font-medium">{d.name}</div>
              <div className="text-xs text-muted-foreground tabular">{fmtInt(d.rowCount)} rows · {d.mapping ? `→ ${models.find((m) => m.id === d.mapping!.modelId)?.label || "?"}` : "unmapped"}</div>
            </button>
          ))}
        </aside>

        {ds && mapping && (
          <div className="min-w-0 space-y-4">
            <section className="rounded-lg border bg-card p-4">
              <div className="grid gap-3 md:grid-cols-4">
                <div className="md:col-span-2">
                  <div className="mb-1 text-xs font-medium text-muted-foreground">Target model</div>
                  <Select value={mapping.modelId || NONE} onValueChange={(v) => setMapping({ ...mapping, modelId: v === NONE ? "" : v, columns: v === mapping.modelId ? mapping.columns : {} })}>
                    <SelectTrigger data-testid="select-model"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value={NONE}>Choose a model…</SelectItem>{models.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <div className="mb-1 text-xs font-medium text-muted-foreground">Number format</div>
                  <Select value={mapping.numberLocale} onValueChange={(v: any) => setMapping({ ...mapping, numberLocale: v })}>
                    <SelectTrigger data-testid="select-locale"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="auto">Auto-detect</SelectItem><SelectItem value="US">1,234.56 (US/UK)</SelectItem><SelectItem value="EU">1.234,56 (EU)</SelectItem></SelectContent>
                  </Select>
                </div>
                <div>
                  <div className="mb-1 text-xs font-medium text-muted-foreground">Date order</div>
                  <Select value={mapping.dateOrder} onValueChange={(v: any) => setMapping({ ...mapping, dateOrder: v })}>
                    <SelectTrigger data-testid="select-dateorder"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="auto">Auto-detect</SelectItem><SelectItem value="YMD">Year-Month-Day</SelectItem><SelectItem value="DMY">Day/Month/Year</SelectItem><SelectItem value="MDY">Month/Day/Year</SelectItem></SelectContent>
                  </Select>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={!model || suggest.isPending} onClick={() => suggest.mutate(false)} data-testid="button-suggest"><Wand2 className="mr-1.5 h-4 w-4" />Auto-map (rules)</Button>
                <Button size="sm" variant="secondary" disabled={!model || suggest.isPending} onClick={() => suggest.mutate(true)} data-testid="button-suggest-ai"><Sparkles className="mr-1.5 h-4 w-4" />Auto-map with AI</Button>
                <Button size="sm" variant="ghost" onClick={() => createModel.mutate()} disabled={createModel.isPending} data-testid="button-create-model"><Boxes className="mr-1.5 h-4 w-4" />Create a new model from this dataset</Button>
                {ds.mapping && <Button size="sm" variant="ghost" onClick={() => unmap.mutate()} data-testid="button-unmap">Remove mapping</Button>}
              </div>
              {note && <div className="mt-2 text-xs text-muted-foreground">{note}</div>}
            </section>

            {model && (
              <section className="rounded-lg border bg-card">
                <div className="border-b px-4 py-3 text-sm font-medium">Column mapping <span className="font-normal text-muted-foreground">· model field ← source column</span></div>
                <div className="divide-y">
                  {model.fields.map((f) => {
                    const c = mapping.columns[f.name];
                    const srcVal = c?.constant !== undefined ? CONST : c?.source || NONE;
                    const conf = mapping.confidence?.[f.name];
                    return (
                      <div key={f.name} className="grid gap-2 px-4 py-2.5 md:grid-cols-[180px_1fr_1fr_130px] md:items-center" data-testid={`map-row-${f.name}`}>
                        <div>
                          <div className="text-sm font-medium">{f.label}{f.required && <span className="text-destructive"> *</span>}</div>
                          <div className="font-mono text-xs text-muted-foreground">{f.name} · {f.type}{conf != null && <span className="ml-1 tabular">· {Math.round(conf * 100)}%</span>}</div>
                        </div>
                        <div className="flex gap-2">
                          <Select value={srcVal} onValueChange={(v) => v === NONE ? setCol(f.name, null) : v === CONST ? setCol(f.name, { source: undefined, constant: "" }) : setCol(f.name, { source: v, constant: undefined })}>
                            <SelectTrigger className="h-9" data-testid={`select-src-${f.name}`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE}>— not mapped —</SelectItem>
                              <SelectItem value={CONST}>Constant value…</SelectItem>
                              {cols.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          {srcVal === CONST && <Input className="h-9 w-32" value={c?.constant || ""} onChange={(e) => setCol(f.name, { constant: e.target.value })} placeholder="e.g. GBP" data-testid={`input-const-${f.name}`} />}
                        </div>
                        <div>
                          {(f.type === "number" || f.type === "money" || f.type === "integer") && srcVal !== NONE && srcVal !== CONST ? (
                            <Select value={c?.multiplyBy || NONE} onValueChange={(v) => setCol(f.name, { multiplyBy: v === NONE ? undefined : v })}>
                              <SelectTrigger className="h-9" data-testid={`select-mult-${f.name}`}><SelectValue /></SelectTrigger>
                              <SelectContent><SelectItem value={NONE}>No multiplier</SelectItem>{cols.map((x) => <SelectItem key={x} value={x}>× {x}</SelectItem>)}</SelectContent>
                            </Select>
                          ) : <span className="hidden md:block" />}
                        </div>
                        <Select value={c?.transform || "none"} onValueChange={(v: any) => setCol(f.name, { transform: v })} disabled={srcVal === NONE}>
                          <SelectTrigger className="h-9" data-testid={`select-tx-${f.name}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{TRANSFORMS.map((t) => <SelectItem key={t} value={t}>{t === "none" ? "No transform" : t === "country" ? "Normalize country" : t}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {model && (
              <section className="rounded-lg border bg-card p-4">
                <div className="mb-2 flex items-center justify-between">
                  <div className="text-sm font-medium">Row filters <span className="font-normal text-muted-foreground">· applied to source columns before mapping</span></div>
                  <Button size="sm" variant="ghost" onClick={() => setMapping({ ...mapping, filters: [...(mapping.filters || []), { field: cols[0], op: "neq", value: "" }] })} data-testid="button-add-filter"><Plus className="mr-1 h-4 w-4" />Add filter</Button>
                </div>
                {!mapping.filters?.length && <div className="text-xs text-muted-foreground">No filters. All rows are kept (cancelled or refunded rows can be excluded here).</div>}
                <div className="space-y-2">
                  {mapping.filters?.map((fl, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <Select value={fl.field} onValueChange={(v) => { const f = [...mapping.filters]; f[i] = { ...fl, field: v }; setMapping({ ...mapping, filters: f }); }}>
                        <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger><SelectContent>{cols.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
                      </Select>
                      <Select value={fl.op} onValueChange={(v: any) => { const f = [...mapping.filters]; f[i] = { ...fl, op: v }; setMapping({ ...mapping, filters: f }); }}>
                        <SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger><SelectContent>{OPS.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                      </Select>
                      <Input className="h-9 w-48" value={Array.isArray(fl.value) ? fl.value.join(", ") : fl.value ?? ""} placeholder={fl.op === "in" || fl.op === "nin" ? "a, b, c" : "value"}
                        onChange={(e) => { const f = [...mapping.filters]; f[i] = { ...fl, value: fl.op === "in" || fl.op === "nin" ? e.target.value.split(",").map((s) => s.trim()) : e.target.value }; setMapping({ ...mapping, filters: f }); }} />
                      <Button size="icon" variant="ghost" aria-label="Remove filter" onClick={() => setMapping({ ...mapping, filters: mapping.filters.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></Button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {model && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => runPreview.mutate()} disabled={runPreview.isPending} data-testid="button-preview"><Eye className="mr-1.5 h-4 w-4" />Preview transform</Button>
                <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-mapping"><Save className="mr-1.5 h-4 w-4" />Save mapping</Button>
                <Link href="/models"><Button variant="ghost">Go to build</Button></Link>
              </div>
            )}

            {preview && (
              <section className="rounded-lg border bg-card" data-testid="preview">
                <div className="border-b px-4 py-3 text-sm"><span className="font-medium">Preview</span> <span className="text-muted-foreground tabular">· {fmtInt(preview.input)} in → {fmtInt(preview.output)} out · {fmtInt(preview.rejected)} rejected</span></div>
                {preview.rows.length > 0 && (
                  <div className="max-h-[360px] overflow-auto">
                    <table className="w-full text-xs"><thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground">{Object.keys(preview.rows[0]).map((k) => <th key={k} className="whitespace-nowrap px-3 py-2 font-medium">{k}</th>)}</tr></thead>
                      <tbody>{preview.rows.map((r: any, i: number) => <tr key={i} className="border-b last:border-0">{Object.keys(preview.rows[0]).map((k) => <td key={k} className="whitespace-nowrap px-3 py-1.5 tabular">{String(r[k] ?? "")}</td>)}</tr>)}</tbody></table>
                  </div>
                )}
                {preview.rejects.length > 0 && (
                  <div className="border-t p-4"><div className="mb-1 text-xs font-medium">Rejected rows</div>
                    <ul className="space-y-0.5 text-xs text-muted-foreground">{preview.rejects.map((r: any, i: number) => <li key={i}><span className="tabular">Row {r.row}:</span> {r.reason}</li>)}</ul></div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
