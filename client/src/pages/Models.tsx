import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Hammer, Plus, Search, Save, Trash2, Split } from "lucide-react";
import type { DataModel, ModelBuild } from "@shared/schema";
import { PageHeader, Stat, StatusBadge, Empty } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { fmtDate, fmtInt } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

type M = DataModel & { rowCount: number; latestBuild?: ModelBuild };

export default function Models() {
  const { wsId } = useWs();
  const { toast } = useToast();
  const { data: models = [] } = useQuery<M[]>({ queryKey: wk(wsId, "models") });
  const { data: templates = [] } = useQuery<any[]>({ queryKey: wk(wsId, "model-templates") });
  const [sel, setSel] = useState("");
  const m = models.find((x) => x.id === sel) || models[0];
  const [draft, setDraft] = useState<DataModel | null>(null);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => { if (m) setDraft(JSON.parse(JSON.stringify(m))); }, [m?.id, m?.latestBuild?.id]);
  const { data: rows } = useQuery<any>({ queryKey: ["/api/ws", wsId, "models", m?.id || "x", `rows?q=${encodeURIComponent(search)}&limit=100`], enabled: !!m });
  const b = m?.latestBuild;

  const build = useMutation({
    mutationFn: (force: boolean) => api<ModelBuild>("POST", `/api/ws/${wsId}/models/${m!.id}/build`, { force }),
    onSuccess: (r) => { invalidateWs(wsId); toast({ title: r.status === "published" ? "Build published" : "Build blocked", description: r.status === "published" ? `${fmtInt(r.outputRows)} reconciled rows.` : "Quality checks failed. Fix the issues or force-publish." , variant: r.status === "published" ? undefined : "destructive" }); },
    onError: (e: Error) => toast({ title: "Build failed", description: e.message, variant: "destructive" }),
  });
  const saveModel = useMutation({
    mutationFn: () => api("PUT", `/api/ws/${wsId}/models/${m!.id}`, draft),
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Model saved", description: "Rebuild to apply the new rules." }); },
  });
  const create = useMutation({
    mutationFn: (template: string) => api<DataModel>("POST", `/api/ws/${wsId}/models`, { template }),
    onSuccess: (r) => { invalidateWs(wsId); setSel(r.id); },
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/api/ws/${wsId}/models/${m!.id}`),
    onSuccess: () => { invalidateWs(wsId); setSel(""); },
  });
  const split = useMutation({
    mutationFn: (p: { field: string; value: string }) => api("POST", `/api/ws/${wsId}/models/${m!.id}/entity-split`, p),
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Kept separate", description: "The override is remembered and the model was rebuilt." }); },
  });

  const strFields = draft?.fields.filter((f) => f.type === "string") || [];

  return (
    <div>
      <PageHeader title="Models & reconciliation" desc="A model is the single consolidated table. Each build converts currencies, removes duplicates, merges spelling variants of the same customer or vendor, fills gaps across sources, and runs quality checks before publishing."
        actions={<Select onValueChange={(t) => create.mutate(t)}><SelectTrigger className="w-[210px]" data-testid="select-new-model"><Plus className="mr-1 h-4 w-4" /><SelectValue placeholder="New model from template" /></SelectTrigger><SelectContent>{templates.map((t) => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}</SelectContent></Select>} />
      {!models.length ? <Empty title="No models yet" /> : (
        <>
          <div className="mb-4 flex flex-wrap gap-1">
            {models.map((x) => (
              <Button key={x.id} size="sm" variant={x.id === m?.id ? "default" : "secondary"} onClick={() => setSel(x.id)} data-testid={`button-model-${x.name}`}>
                {x.label} <span className="ml-1.5 tabular opacity-70">{fmtInt(x.rowCount)}</span>
              </Button>
            ))}
          </div>
          {m && draft && (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                <Stat label="Input rows" value={fmtInt(b?.inputRows)} sub={`${b?.sources.length ?? 0} sources`} />
                <Stat label="Published rows" value={fmtInt(b?.outputRows)} sub={b ? <StatusBadge status={b.status} /> : "not built"} />
                <Stat label="Duplicates removed" value={fmtInt(b?.duplicatesRemoved)} />
                <Stat label="FX converted" value={fmtInt(b?.fxConverted)} sub="to base currency" />
                <Stat label="Entity variants merged" value={fmtInt(b?.entitiesMerged)} />
                <Stat label="Rejected / filled" value={`${fmtInt(b?.rejectedRows)} / ${fmtInt(b?.valuesFilled)}`} />
              </div>
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <Button onClick={() => build.mutate(false)} disabled={build.isPending} data-testid="button-build"><Hammer className="mr-1.5 h-4 w-4" />{build.isPending ? "Building…" : "Build & publish"}</Button>
                <Button variant="secondary" onClick={() => build.mutate(true)} disabled={build.isPending} data-testid="button-force">Force publish</Button>
                <span className="text-xs text-muted-foreground">{b ? `Last build ${fmtDate(b.finishedAt)}` : ""}</span>
                <Button className="ml-auto" variant="ghost" size="sm" onClick={() => remove.mutate()} data-testid="button-delete-model"><Trash2 className="mr-1 h-4 w-4" />Delete model</Button>
              </div>

              <Tabs defaultValue="checks">
                <TabsList className="flex-wrap">
                  <TabsTrigger value="checks" data-testid="tab-checks">Quality checks</TabsTrigger>
                  <TabsTrigger value="entities" data-testid="tab-entities">Entity resolution</TabsTrigger>
                  <TabsTrigger value="rules" data-testid="tab-rules">Fields & rules</TabsTrigger>
                  <TabsTrigger value="rejects" data-testid="tab-rejects">Rejects</TabsTrigger>
                  <TabsTrigger value="rows" data-testid="tab-rows">Rows</TabsTrigger>
                </TabsList>

                <TabsContent value="checks">
                  <div className="grid gap-4 lg:grid-cols-3">
                    <div className="divide-y rounded-lg border bg-card lg:col-span-2">
                      {b?.checks.map((c, i) => (
                        <div key={i} className="flex items-start gap-3 px-4 py-3 text-sm"><StatusBadge status={c.status} /><div><div className="font-medium">{c.name}</div><div className="text-xs text-muted-foreground">{c.detail}</div></div></div>
                      )) || <div className="p-4 text-sm text-muted-foreground">Build the model to see checks.</div>}
                    </div>
                    <div className="rounded-lg border bg-card"><div className="border-b px-4 py-3 text-sm font-medium">Lineage: sources in this build</div>
                      <ul className="divide-y text-sm">{b?.sources.map((s) => <li key={s.datasetId} className="flex justify-between gap-2 px-4 py-2"><span className="truncate">{s.name}</span><span className="tabular text-muted-foreground">{fmtInt(s.rows)}</span></li>)}</ul></div>
                  </div>
                </TabsContent>

                <TabsContent value="entities">
                  {!b?.clusters?.length ? <Empty title="No merged entities">Add an entity-resolution rule under Fields & rules, then rebuild.</Empty> : (
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {b.clusters.slice(0, 60).map((c) => (
                        <div key={c.masterId} className="rounded-lg border bg-card p-3" data-testid={`cluster-${c.masterId}`}>
                          <div className="flex items-baseline justify-between gap-2"><div className="truncate text-sm font-medium">{c.golden}</div><span className="font-mono text-xs text-muted-foreground">{c.field}</span></div>
                          <ul className="mt-2 space-y-1">
                            {c.members.map((mm) => (
                              <li key={mm.value} className="flex items-center gap-2 text-xs">
                                <span className="min-w-0 flex-1 truncate" title={mm.sources.join(", ")}>{mm.value}</span>
                                <span className="tabular text-muted-foreground">{mm.count}×</span>
                                <span className="tabular text-muted-foreground">{Math.round(mm.score * 100)}%</span>
                                {mm.value !== c.golden && <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs" onClick={() => split.mutate({ field: c.field, value: mm.value })} data-testid="button-split"><Split className="mr-1 h-3 w-3" />Keep separate</Button>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="rules">
                  <div className="grid gap-4 lg:grid-cols-2">
                    <section className="rounded-lg border bg-card">
                      <div className="border-b px-4 py-3 text-sm font-medium">Fields <span className="font-normal text-muted-foreground">· tick the dedupe key</span></div>
                      <div className="divide-y">{draft.fields.map((f) => (
                        <label key={f.name} className="flex items-center gap-3 px-4 py-2 text-sm">
                          <Checkbox checked={draft.keyFields.includes(f.name)} onCheckedChange={(v) => setDraft({ ...draft, keyFields: v ? [...draft.keyFields, f.name] : draft.keyFields.filter((k) => k !== f.name) })} />
                          <span className="flex-1">{f.label} <span className="font-mono text-xs text-muted-foreground">{f.name}</span></span>
                          <span className="text-xs text-muted-foreground">{f.type} · {f.role}{draft.timeField === f.name ? " · time" : ""}{draft.currencyField === f.name ? " · currency" : ""}</span>
                        </label>
                      ))}</div>
                    </section>
                    <section className="space-y-4 rounded-lg border bg-card p-4 text-sm">
                      <label className="flex items-center justify-between gap-3"><span><span className="font-medium">Deduplicate across sources</span><div className="text-xs text-muted-foreground">Same key in two files counts once.</div></span><Switch checked={draft.dedupeAcrossSources} onCheckedChange={(v) => setDraft({ ...draft, dedupeAcrossSources: v })} data-testid="switch-dedupe" /></label>
                      <div>
                        <div className="mb-1 font-medium">Block publish if rejects exceed</div>
                        <div className="flex items-center gap-2"><Input type="number" min={0} max={100} className="h-9 w-24" value={Math.round(draft.maxRejectRate * 100)} onChange={(e) => setDraft({ ...draft, maxRejectRate: Number(e.target.value) / 100 })} data-testid="input-reject-rate" /><span className="text-muted-foreground">% of rows</span></div>
                      </div>
                      <div>
                        <div className="mb-1 flex items-center justify-between"><span className="font-medium">Entity resolution</span><Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, resolve: [...draft.resolve, { field: strFields[0]?.name, threshold: 0.92 }] })} disabled={!strFields.length}><Plus className="mr-1 h-4 w-4" />Rule</Button></div>
                        {draft.resolve.map((r, i) => (
                          <div key={i} className="mb-2 flex items-center gap-2">
                            <Select value={r.field} onValueChange={(v) => { const x = [...draft.resolve]; x[i] = { ...r, field: v }; setDraft({ ...draft, resolve: x }); }}><SelectTrigger className="h-9 flex-1"><SelectValue /></SelectTrigger><SelectContent>{strFields.map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent></Select>
                            <Input type="number" step="0.01" min={0.7} max={1} className="h-9 w-20" value={r.threshold} onChange={(e) => { const x = [...draft.resolve]; x[i] = { ...r, threshold: Number(e.target.value) }; setDraft({ ...draft, resolve: x }); }} />
                            <Button size="icon" variant="ghost" aria-label="Remove rule" onClick={() => setDraft({ ...draft, resolve: draft.resolve.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                          </div>
                        ))}
                        <div className="text-xs text-muted-foreground">Similarity threshold 0.70–1.00 on normalized names (legal suffixes like Inc, GmbH, Ltd are ignored).</div>
                      </div>
                      <div>
                        <div className="mb-1 flex items-center justify-between"><span className="font-medium">Fill blanks from other sources</span><Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, fillFrom: [...(draft.fillFrom || []), { field: strFields[0]?.name, byField: strFields[1]?.name || strFields[0]?.name }] })} disabled={!strFields.length}><Plus className="mr-1 h-4 w-4" />Rule</Button></div>
                        {(draft.fillFrom || []).map((r, i) => (
                          <div key={i} className="mb-2 flex flex-wrap items-center gap-2">
                            <Select value={r.field} onValueChange={(v) => { const x = [...draft.fillFrom!]; x[i] = { ...r, field: v }; setDraft({ ...draft, fillFrom: x }); }}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger><SelectContent>{strFields.map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent></Select>
                            <span className="text-xs text-muted-foreground">from same</span>
                            <Select value={r.byField} onValueChange={(v) => { const x = [...draft.fillFrom!]; x[i] = { ...r, byField: v }; setDraft({ ...draft, fillFrom: x }); }}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger><SelectContent>{strFields.map((f) => <SelectItem key={f.name} value={f.name}>{f.label}</SelectItem>)}</SelectContent></Select>
                            <Button size="icon" variant="ghost" aria-label="Remove rule" onClick={() => setDraft({ ...draft, fillFrom: draft.fillFrom!.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                          </div>
                        ))}
                      </div>
                      <Button onClick={() => saveModel.mutate()} disabled={saveModel.isPending} data-testid="button-save-model"><Save className="mr-1.5 h-4 w-4" />Save rules</Button>
                    </section>
                  </div>
                </TabsContent>

                <TabsContent value="rejects">
                  {!b?.rejects?.length ? <Empty title="No rejected rows" /> : (
                    <div className="overflow-x-auto rounded-lg border bg-card"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Dataset</th><th className="px-2 py-2 font-medium">Row</th><th className="px-2 py-2 font-medium">Reason</th></tr></thead>
                      <tbody>{b.rejects.map((r, i) => <tr key={i} className="border-b last:border-0"><td className="px-4 py-2">{b.sources.find((s) => s.datasetId === r.datasetId)?.name || r.datasetId}</td><td className="px-2 py-2 tabular">{r.row}</td><td className="px-2 py-2 text-muted-foreground">{r.reason}</td></tr>)}</tbody></table></div>
                  )}
                </TabsContent>

                <TabsContent value="rows">
                  <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(q); }}>
                    <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search any value…" className="max-w-sm" data-testid="input-row-search" />
                    <Button type="submit" variant="secondary"><Search className="mr-1 h-4 w-4" />Search</Button>
                    <span className="self-center text-xs text-muted-foreground tabular">{rows ? `${fmtInt(rows.total)} rows${rows.total > 100 ? " (showing 100)" : ""}` : ""}</span>
                  </form>
                  {rows?.rows?.length > 0 && (
                    <div className="max-h-[520px] overflow-auto rounded-lg border bg-card">
                      <table className="w-full text-xs"><thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground">{Object.keys(rows.rows[0]).map((k) => <th key={k} className={cn("whitespace-nowrap px-3 py-2 font-medium", k.startsWith("_") && "font-mono")}>{k}</th>)}</tr></thead>
                        <tbody>{rows.rows.map((r: any, i: number) => <tr key={i} className="border-b last:border-0">{Object.keys(rows.rows[0]).map((k) => <td key={k} className="whitespace-nowrap px-3 py-1.5 tabular">{typeof r[k] === "number" ? r[k].toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(r[k] ?? "")}</td>)}</tr>)}</tbody></table>
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </>
          )}
        </>
      )}
    </div>
  );
}
