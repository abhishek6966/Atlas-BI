import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Plus, Trash2, RotateCcw, Save, Building2 } from "lucide-react";
import type { Workspace } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { api, queryClient, useWs } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

const CURRENCIES = ["USD", "EUR", "GBP", "INR", "JPY", "CNY", "CAD", "AUD", "CHF", "SGD", "AED", "SAR", "BRL", "MXN", "ZAR", "KRW", "SEK", "NOK", "DKK", "PLN", "NZD", "HKD", "IDR", "TRY", "NGN", "KES", "EGP"];
const TZS = ["UTC", "America/New_York", "America/Chicago", "America/Los_Angeles", "America/Sao_Paulo", "Europe/London", "Europe/Berlin", "Europe/Paris", "Africa/Lagos", "Africa/Johannesburg", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Shanghai", "Asia/Tokyo", "Australia/Sydney"];
const refreshAll = () => queryClient.invalidateQueries();

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><Label className="mb-1 block text-xs">{label}</Label>{children}</div>;
}

export function NewCompany({ onCreated }: { onCreated?: (id: string) => void }) {
  const { toast } = useToast();
  const { setWsId } = useWs();
  const [f, setF] = useState({ name: "", industry: "", country: "", baseCurrency: "USD", timezone: "UTC", templates: ["sales"] as string[] });
  const create = useMutation({
    mutationFn: () => api<Workspace>("POST", "/api/workspaces", f),
    onSuccess: async (w) => { await queryClient.invalidateQueries({ queryKey: ["/api/workspaces"] }); setWsId(w.id); onCreated?.(w.id); toast({ title: `Created ${w.name}`, description: "Upload files in Sources to get started." }); },
    onError: (e: Error) => toast({ title: "Could not create", description: e.message, variant: "destructive" }),
  });
  const tpl = [["sales", "Sales"], ["customers", "Customers"], ["expenses", "Expenses / AP"], ["inventory", "Inventory"]];
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <F label="Company name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-testid="input-company-name" /></F>
        <F label="Industry"><Input value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} placeholder="e.g. Retail" /></F>
        <F label="Country"><Input value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} placeholder="e.g. India" /></F>
        <F label="Reporting currency"><Select value={f.baseCurrency} onValueChange={(v) => setF({ ...f, baseCurrency: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select></F>
        <F label="Timezone"><Select value={f.timezone} onValueChange={(v) => setF({ ...f, timezone: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{TZS.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select></F>
      </div>
      <div><Label className="mb-1 block text-xs">Starter models</Label>
        <div className="flex flex-wrap gap-3">{tpl.map(([k, l]) => <label key={k} className="flex items-center gap-1.5 text-sm"><Checkbox checked={f.templates.includes(k)} onCheckedChange={(v) => setF({ ...f, templates: v ? [...f.templates, k] : f.templates.filter((x) => x !== k) })} />{l}</label>)}</div></div>
      <Button onClick={() => create.mutate()} disabled={f.name.trim().length < 2 || create.isPending} data-testid="button-create-company"><Building2 className="mr-1.5 h-4 w-4" />Create company workspace</Button>
    </div>
  );
}

export default function SettingsPage() {
  const { ws, wsId } = useWs();
  const { toast } = useToast();
  const [f, setF] = useState<Workspace | null>(ws);
  const [fx, setFx] = useState<[string, string][]>([]);
  const [confirm, setConfirm] = useState<"delete" | "reset" | null>(null);
  useEffect(() => { setF(ws); setFx(Object.entries(ws?.fxRates || {}).map(([k, v]) => [k, String(v)])); }, [ws?.id]);
  const save = useMutation({
    mutationFn: () => api("PATCH", `/api/ws/${wsId}`, { ...f, fxRates: Object.fromEntries(fx.filter(([k, v]) => k && v).map(([k, v]) => [k.toUpperCase(), Number(v)])) }),
    onSuccess: () => { refreshAll(); toast({ title: "Settings saved", description: "Rebuild models to apply new FX rates." }); },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const [, nav] = useLocation();
  const [proj, setProj] = useState({ name: "", company: "", goal: "" });
  useEffect(() => { setProj({ name: ws?.title || ws?.name || "", company: ws?.company || "", goal: ws?.goal || "" }); }, [ws?.id]);
  const saveProj = useMutation({
    mutationFn: () => api("PATCH", `/api/ws/${wsId}/project`, proj),
    onSuccess: () => { refreshAll(); toast({ title: "Project details saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: () => api("DELETE", `/api/projects/${wsId}`), onSuccess: () => { setConfirm(null); refreshAll(); nav("~/"); }, onError: (e: Error) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }) });
  const reset = useMutation({ mutationFn: () => api("POST", "/api/workspaces/demo"), onSuccess: () => { setConfirm(null); refreshAll(); nav("~/"); toast({ title: "Demo projects are being rebuilt" }); } });

  return (
    <div>
      <PageHeader title="Settings" desc="Settings for this analysis project. Other projects, including earlier analyses of the same company, are not affected." />
      <div className="grid gap-4 xl:grid-cols-2">
        {f && (
          <section className="surface p-4">
            <div className="mb-3 text-sm font-medium">Currency and calendar</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <F label="Industry"><Input value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} /></F>
              <F label="Country"><Input value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} /></F>
              <F label="Reporting currency"><Select value={f.baseCurrency} onValueChange={(v) => setF({ ...f, baseCurrency: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select></F>
              <F label="Timezone"><Select value={f.timezone} onValueChange={(v) => setF({ ...f, timezone: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Array.from(new Set([f.timezone, ...TZS])).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select></F>
              <F label="Fiscal year starts"><Select value={String(f.fiscalYearStartMonth)} onValueChange={(v) => setF({ ...f, fiscalYearStartMonth: Number(v) })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => <SelectItem key={m} value={String(i + 1)}>{m}</SelectItem>)}</SelectContent></Select></F>
            </div>
            <div className="mt-4">
              <div className="mb-1 flex items-center justify-between"><span className="text-xs font-medium">FX rates: 1 unit of currency = X {f.baseCurrency}</span><Button size="sm" variant="ghost" onClick={() => setFx([...fx, ["", ""]])} data-testid="button-add-fx"><Plus className="mr-1 h-4 w-4" />Rate</Button></div>
              <div className="space-y-2">{fx.map(([k, v], i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input className="h-9 w-24 font-mono uppercase" maxLength={3} value={k} onChange={(e) => { const x = [...fx]; x[i] = [e.target.value.toUpperCase(), v]; setFx(x); }} placeholder="EUR" />
                  <Input className="h-9 w-32 tabular" type="number" step="0.0001" value={v} onChange={(e) => { const x = [...fx]; x[i] = [k, e.target.value]; setFx(x); }} />
                  <Button size="icon" variant="ghost" aria-label="Remove rate" onClick={() => setFx(fx.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                </div>
              ))}</div>
              <div className="mt-2 w-48"><F label="Rate type"><Select value={f.fxRateType} onValueChange={(v: any) => setF({ ...f, fxRateType: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="average">Period average</SelectItem><SelectItem value="closing">Closing</SelectItem></SelectContent></Select></F></div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-settings"><Save className="mr-1.5 h-4 w-4" />Save</Button>
            </div>
          </section>
        )}
        <div className="space-y-4">
          <section className="surface p-4">
            <div className="mb-3 text-sm font-medium">Project details</div>
            <div className="grid gap-3">
              <F label="Project name"><Input value={proj.name} onChange={(e) => setProj({ ...proj, name: e.target.value })} data-testid="input-project-name" /></F>
              <F label="Company"><Input value={proj.company} onChange={(e) => setProj({ ...proj, company: e.target.value })} data-testid="input-project-company" /></F>
              <F label="What should this analysis answer?"><Input value={proj.goal} onChange={(e) => setProj({ ...proj, goal: e.target.value })} data-testid="input-project-goal" /></F>
            </div>
            <Button className="mt-3" onClick={() => saveProj.mutate()} disabled={saveProj.isPending || proj.name.trim().length < 2} data-testid="button-save-project"><Save className="mr-1.5 h-4 w-4" />Save details</Button>
          </section>
          <section className="surface p-4">
            <div className="text-sm font-medium">Demo data</div>
            <p className="mt-1 text-xs text-muted-foreground">Rebuilds the two “Northwind Trading Co.” sample projects from the sample files (sales exports in three formats, CRM, pipeline, ads, bank statement, scanned invoices, HR roster, timesheets and payroll).</p>
            <Button className="mt-3" variant="secondary" onClick={() => setConfirm("reset")} data-testid="button-reset-demo"><RotateCcw className="mr-1.5 h-4 w-4" />Reset demo projects</Button>
          </section>
          <section className="surface border-destructive/30 p-4">
            <div className="text-sm font-medium">Delete this project</div>
            <p className="mt-1 text-xs text-muted-foreground">Removes this analysis, its dashboards and its project folder. Other analyses of the same company stay.</p>
            <Button className="mt-3 text-destructive" variant="outline" onClick={() => setConfirm("delete")} data-testid="button-delete-ws"><Trash2 className="mr-1.5 h-4 w-4" />Delete this project</Button>
          </section>
        </div>
      </div>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{confirm === "delete" ? `Delete ${ws?.title || ws?.name}?` : "Reset the demo projects?"}</DialogTitle>
            <DialogDescription>{confirm === "delete" ? "This project's documents, data, dashboards, findings, project folder and AI keys are permanently erased. Other projects are kept." : "The demo projects are deleted and rebuilt from the sample files. This takes about a minute because scanned invoices are read again."}</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant={confirm === "delete" ? "destructive" : "default"} disabled={del.isPending || reset.isPending} onClick={() => (confirm === "delete" ? del.mutate() : reset.mutate())} data-testid="button-confirm">{del.isPending || reset.isPending ? "Working…" : confirm === "delete" ? "Delete" : "Reset"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
