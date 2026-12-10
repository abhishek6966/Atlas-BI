import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Eye, EyeOff, KeyRound, PlugZap, RefreshCw, Trash2, Pin, PinOff, ShieldCheck, FlaskConical, ChevronDown } from "lucide-react";
import type { AiConnection, TaskAssignment, Workspace } from "@shared/schema";
import { Link } from "wouter";
import { PageHeader, StatusBadge, Empty } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { api, invalidateWs, queryClient, useWs, wk } from "@/lib/api";
import { fmtDate, fmtInt } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const AUTO = "__auto";

/** The per-project AI models page: inherits the app-wide key unless this project has its own. */
export default function AiProviders() {
  const { wsId, ws } = useWs();
  return <AiPanel scope="project" wsId={wsId} ws={ws} />;
}

/** The app-wide AI settings page (key, provider, model, test). Every project inherits it. */
export function AppAiSettings() {
  return <AiPanel scope="app" wsId="" ws={null} />;
}

function AiPanel({ scope, wsId, ws }: { scope: "app" | "project"; wsId: string; ws: Workspace | null }) {
  const app = scope === "app";
  const base = app ? "/api/app/ai" : `/api/ws/${wsId}/ai`;
  const inval = () => (app ? queryClient.invalidateQueries({ queryKey: ["/api/app/ai"] }) : invalidateWs(wsId));
  const { toast } = useToast();
  const { data } = useQuery<any>({ queryKey: app ? ["/api/app/ai"] : wk(wsId, "ai") });
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [providerId, setProviderId] = useState("");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [region, setRegion] = useState("");
  const [verify, setVerify] = useState(false);
  const [det, setDet] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [openConn, setOpenConn] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    if (key.trim().length < 8) { setDet(null); return; }
    const t = setTimeout(() => {
      api("POST", `${base}/detect`, { key }).then((r) => { setDet(r); setProviderId(r.candidates?.[0]?.providerId || ""); }).catch(() => setDet(null));
    }, 250);
    return () => clearTimeout(t);
  }, [key, base]);

  const prov = data?.providers?.find((p: any) => p.id === providerId);
  const body = { key, providerId, label: label || undefined, baseUrl: baseUrl || undefined, region: region || prov?.region || undefined, verifyGeneration: verify };
  const test = useMutation({ mutationFn: () => api("POST", `${base}/test`, body), onSuccess: setResult, onError: (e: Error) => setResult({ ok: false, message: e.message, models: [] }) });
  const connect = useMutation({
    mutationFn: () => api("POST", `${base}/connections`, body),
    onSuccess: (r: any) => {
      inval(); setKey(""); setLabel(""); setBaseUrl(""); setRegion(""); setDet(null); setResult(null);
      toast({ title: `Connected ${r.connection.providerName}`, description: `${r.connection.models.length} models discovered and tasks re-assigned.` });
    },
    onError: (e: Error) => setResult({ ok: false, message: e.message, models: [] }),
  });
  const retest = useMutation({
    mutationFn: (id: string) => api("POST", `${base}/connections/${id}/test`, {}),
    onSuccess: (r: any) => { inval(); toast({ title: r.connection.status === "active" ? "Key still valid" : "Key problem", description: `${r.connection.lastTestMessage}${r.added?.length ? ` · ${r.added.length} new models` : ""}${r.removed?.length ? ` · ${r.removed.length} removed` : ""}` }); },
  });
  const remove = useMutation({ mutationFn: (id: string) => api("DELETE", `${base}/connections/${id}`), onSuccess: () => { inval(); toast({ title: "Disconnected", description: "The encrypted key was destroyed." }); } });
  const pin = useMutation({ mutationFn: (b: any) => api("POST", `${base}/assignments`, b), onSuccess: () => inval() });
  const reassign = useMutation({ mutationFn: () => api("POST", `${base}/reassign`), onSuccess: () => inval() });
  const patchWs = useMutation({
    mutationFn: (b: any) => api("PATCH", `/api/ws/${wsId}`, b),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/workspaces"] }); inval(); },
  });

  const conns: AiConnection[] = data?.connections || [];
  const assignments: TaskAssignment[] = data?.assignments || [];
  const usage = data?.usage;
  const allConns: AiConnection[] = [...conns, ...(data?.appConnections || [])];
  const modelName = (cid?: string, mid?: string) => { const c = allConns.find((x) => x.id === cid); const m = c?.models.find((x) => x.id === mid); return c && m ? `${m.displayName} · ${c.label}` : "—"; };

  return (
    <div>
      <PageHeader
        title={app ? "AI key (app-wide)" : "AI models"}
        desc={app
          ? "Set one key for the whole app. Every project uses it automatically; a project can still use its own key instead. Without a key everything still works: the built-in engine does all the analysis, and AI only adds planning help and wording."
          : "Bring your own key for any provider. Paste it, the platform detects who issued it, lists the models your key can use, and assigns the best model to each AI task. Keys are encrypted at rest and only ever sent to the provider that issued them."} />
      {!app && data?.inherited && (
        <div className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm" data-testid="banner-inherited">
          <b>Using the app-wide key</b> ({data.appConnections.map((c: AiConnection) => `${c.providerName} ${c.keyHint}`).join(", ")}). Nothing to set up here. Add a key below only if this project should use a different one.
          <Link href="~/ai" className="ml-2 text-primary hover:underline" data-testid="link-app-ai">Open app-wide settings</Link>
        </div>
      )}
      {!app && !data?.inherited && conns.length > 0 && (
        <div className="mb-4 rounded-lg border bg-card p-3 text-sm" data-testid="banner-override">This project uses its own key instead of the app-wide one. Remove it to go back to the app-wide key.</div>
      )}
      <div className="mb-4 flex items-start gap-2 rounded-lg border bg-card p-3 text-xs text-muted-foreground" data-testid="ai-privacy-note">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <span>What the AI sees: only column names, data types, summary profiles of each column and a few masked sample rows (never your full data, and emails and phone numbers are masked). The AI suggests which columns mean what, which KPIs and pages matter, and writes wording. The numbers are always calculated by the built-in engine on all your rows; any AI suggestion that does not match your data is discarded.</span>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.1fr_1fr]">
        <section className="rounded-lg border bg-card p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium"><KeyRound className="h-4 w-4 text-primary" />Add an API key</div>
          <div className="relative">
            <Input type={show ? "text" : "password"} autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste a key: sk-ant-…, sk-proj-…, AIza…, xai-…, gsk_…, sk-or-…" className="h-10 pr-10 font-mono text-sm" data-testid="input-api-key" />
            <button type="button" aria-label={show ? "Hide key" : "Show key"} onClick={() => setShow(!show)} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
          </div>

          {det && (
            <div className="mt-3 space-y-3" data-testid="panel-detect">
              <div className="text-xs text-muted-foreground">{det.looksInvalid ? det.looksInvalid : det.ambiguous ? "This key format is used by more than one provider. Confirm which one issued it." : "Detected from the key format. You can change it if it's wrong."}</div>
              <div className="flex flex-wrap gap-1.5">
                {det.candidates.map((c: any) => (
                  <button key={c.providerId} onClick={() => setProviderId(c.providerId)} title={c.reason} data-testid={`candidate-${c.providerId}`}
                    className={cn("rounded-md border px-2.5 py-1.5 text-left text-xs", providerId === c.providerId ? "border-primary bg-primary/10" : "hover:bg-muted")}>
                    <div className="font-medium">{c.name}</div><div className="text-muted-foreground tabular">{Math.round(c.confidence * 100)}% match</div>
                  </button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label className="mb-1 block text-xs">Provider</Label>
                  <Select value={providerId} onValueChange={setProviderId}><SelectTrigger data-testid="select-provider"><SelectValue placeholder="Choose" /></SelectTrigger><SelectContent>{data?.providers?.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></div>
                <div><Label className="mb-1 block text-xs">Label (optional)</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={prov?.name || "e.g. Finance team key"} data-testid="input-label" /></div>
                {prov?.needsBaseUrl && <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Base URL (OpenAI-compatible)</Label><Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://your-endpoint.example.com/v1" data-testid="input-baseurl" /></div>}
                {prov?.needsRegion && <div><Label className="mb-1 block text-xs">Region</Label><Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder={prov.region || "us-east-1"} data-testid="input-region" /></div>}
              </div>
              <label className="flex items-start gap-2 text-xs"><Checkbox checked={verify} onCheckedChange={(v) => setVerify(!!v)} data-testid="check-verify" /><span>Also send one tiny generation request to confirm the key has credit (costs a few tokens).</span></label>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => test.mutate()} disabled={!providerId || test.isPending || connect.isPending} data-testid="button-test-key"><FlaskConical className="mr-1.5 h-4 w-4" />{test.isPending ? "Testing…" : "Test key"}</Button>
                <Button onClick={() => connect.mutate()} disabled={!providerId || test.isPending || connect.isPending} data-testid="button-connect"><PlugZap className="mr-1.5 h-4 w-4" />{connect.isPending ? "Connecting…" : "Test & connect"}</Button>
              </div>
            </div>
          )}
          {result && (
            <div className={cn("mt-3 rounded-md border p-3 text-sm", result.ok ? "border-emerald-500/40 bg-emerald-500/5" : "border-red-500/40 bg-red-500/5")} data-testid="panel-test-result">
              <div className="font-medium">{result.ok ? "Key works" : "Key did not work"}</div>
              <div className="text-xs text-muted-foreground">{result.message}</div>
              {result.ok && result.models?.length > 0 && <div className="mt-2 text-xs">{result.models.length} models available{result.generationVerified ? " · generation verified" : ""}: <span className="text-muted-foreground">{result.models.slice(0, 8).map((m: any) => m.displayName).join(", ")}{result.models.length > 8 ? "…" : ""}</span></div>}
            </div>
          )}
          <div className="mt-4 flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />Keys are encrypted with AES-256-GCM per connection and never shown again after saving. Removing a connection destroys the ciphertext.</div>
        </section>

        {!app && (
        <section className="rounded-lg border bg-card p-4">
          <div className="mb-3 text-sm font-medium">Routing & budget</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label className="mb-1 block text-xs">Selection mode</Label>
              <Select value={ws?.aiMode} onValueChange={(v) => patchWs.mutate({ aiMode: v })}><SelectTrigger data-testid="select-ai-mode"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="best_quality">Best quality</SelectItem><SelectItem value="balanced">Balanced</SelectItem><SelectItem value="lowest_cost">Lowest cost</SelectItem></SelectContent></Select></div>
            <div><Label className="mb-1 block text-xs">Data the AI may see</Label>
              <Select value={ws?.aiPolicy} onValueChange={(v) => patchWs.mutate({ aiPolicy: v })}><SelectTrigger data-testid="select-ai-policy"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="schema_only">Column names only</SelectItem><SelectItem value="samples">Names + masked samples</SelectItem><SelectItem value="full">Full rows</SelectItem></SelectContent></Select></div>
            <div className="sm:col-span-2"><Label className="mb-1 block text-xs">Monthly token budget</Label>
              <Input type="number" min={0} step={100000} defaultValue={ws?.aiMonthlyTokenBudget} key={ws?.aiMonthlyTokenBudget} onBlur={(e) => Number(e.target.value) !== ws?.aiMonthlyTokenBudget && patchWs.mutate({ aiMonthlyTokenBudget: Number(e.target.value) })} data-testid="input-budget" /></div>
          </div>
          {usage && (
            <div className="mt-4">
              <div className="mb-1 flex justify-between text-xs"><span className="text-muted-foreground">Used this month</span><span className="tabular">{fmtInt(usage.monthTokens)} / {fmtInt(usage.budget)} tokens</span></div>
              <Progress value={usage.budget ? Math.min(100, (usage.monthTokens / usage.budget) * 100) : 0} />
              <div className="mt-1 text-xs text-muted-foreground tabular">{fmtInt(usage.calls)} calls · {fmtInt(usage.failures)} failed (fallbacks used automatically)</div>
            </div>
          )}
        </section>
        )}
      </div>

      <h2 className="mb-2 mt-6 text-sm font-semibold">Connections</h2>
      {!conns.length ? <Empty title={!app && data?.inherited ? "No project key (using the app-wide key)" : "No AI keys connected"}>Everything works without AI: the built-in engine does the mapping, analysis and question answering. Add a key to add AI planning help and wording.</Empty> : (
        <div className="grid gap-3 lg:grid-cols-2">
          {conns.map((c) => (
            <div key={c.id} className="rounded-lg border bg-card p-4" data-testid={`conn-${c.id}`}>
              <div className="flex items-start justify-between gap-2">
                <div><div className="text-sm font-medium">{c.label}</div><div className="text-xs text-muted-foreground">{c.providerName} · <span className="font-mono">{c.keyHint}</span></div></div>
                <StatusBadge status={c.status} />
              </div>
              <div className="mt-2 text-xs text-muted-foreground">{c.lastTestMessage} · tested {fmtDate(c.lastTestedAt)}{c.generationVerified ? " · generation verified" : ""}</div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setOpenConn(openConn === c.id ? null : c.id)}><ChevronDown className="mr-1 h-4 w-4" />{c.models.length} models</Button>
                <Button size="sm" variant="secondary" onClick={() => retest.mutate(c.id)} disabled={retest.isPending} data-testid={`button-retest-${c.id}`}><RefreshCw className="mr-1 h-4 w-4" />Retest</Button>
                <Button size="sm" variant="ghost" onClick={() => remove.mutate(c.id)} data-testid={`button-remove-${c.id}`}><Trash2 className="mr-1 h-4 w-4" />Remove</Button>
              </div>
              {openConn === c.id && (
                <div className="mt-3 max-h-64 overflow-auto rounded border">
                  <table className="w-full text-xs"><thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground"><th className="px-2 py-1.5 font-medium">Model</th><th className="px-2 py-1.5 font-medium">Capabilities</th><th className="px-2 py-1.5 text-right font-medium">Quality</th><th className="px-2 py-1.5 text-right font-medium">Cost</th></tr></thead>
                    <tbody>{c.models.map((m) => <tr key={m.id} className={cn("border-b last:border-0", m.deprecated && "opacity-50")}><td className="px-2 py-1.5"><div>{m.displayName}</div><div className="font-mono text-muted-foreground">{m.id}</div></td><td className="px-2 py-1.5 text-muted-foreground">{m.capabilities.join(", ")}</td><td className="px-2 py-1.5 text-right tabular">{m.quality}</td><td className="px-2 py-1.5 text-right tabular">{"$".repeat(m.costTier)}</td></tr>)}</tbody></table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="mb-2 mt-6 flex items-center justify-between"><h2 className="text-sm font-semibold">Task assignments</h2><Button size="sm" variant="ghost" onClick={() => reassign.mutate()} disabled={reassign.isPending} data-testid="button-reassign"><RefreshCw className="mr-1 h-4 w-4" />Re-run auto-assignment</Button></div>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full min-w-[720px] text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Task</th><th className="px-2 py-2 font-medium">Model</th><th className="px-2 py-2 font-medium">Why</th><th className="px-2 py-2 font-medium">Override</th></tr></thead>
          <tbody>
            {data?.tasks?.map((t: any) => {
              const a = assignments.find((x) => x.task === t.task);
              const options = (conns.length ? conns : allConns).filter((c) => c.status === "active").flatMap((c) => c.models.filter((m) => !m.deprecated && t.needs.every((n: string) => m.capabilities.includes(n))).map((m) => ({ v: `${c.id}::${m.id}`, l: `${m.displayName} · ${c.label}` })));
              return (
                <tr key={t.task} className="border-b last:border-0" data-testid={`assign-${t.task}`}>
                  <td className="px-4 py-2.5 font-medium">{t.label}</td>
                  <td className="px-2 py-2.5">{a?.modelId ? <span className="flex items-center gap-1">{a.pinned && <Pin className="h-3.5 w-3.5 text-primary" />}{modelName(a.connectionId, a.modelId)}</span> : <span className="text-muted-foreground">Built-in rules (no AI)</span>}{a?.fallbacks?.length ? <div className="text-xs text-muted-foreground">{a.fallbacks.length} fallback(s)</div> : null}</td>
                  <td className="max-w-[280px] px-2 py-2.5 text-xs text-muted-foreground">{a?.reason}</td>
                  <td className="px-2 py-2.5">
                    <Select value={a?.pinned && a.connectionId ? `${a.connectionId}::${a.modelId}` : AUTO} onValueChange={(v) => { if (v === AUTO) pin.mutate({ task: t.task }); else { const [connectionId, modelId] = v.split("::"); pin.mutate({ task: t.task, connectionId, modelId }); } }} disabled={!options.length}>
                      <SelectTrigger className="h-8 w-[220px] text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value={AUTO}><span className="flex items-center gap-1"><PinOff className="h-3.5 w-3.5" />Automatic</span></SelectItem>{options.map((o) => <SelectItem key={o.v} value={o.v}>{o.l}</SelectItem>)}</SelectContent>
                    </Select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <details className="mt-6 rounded-lg border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-medium">Supported providers ({data?.providers?.length || 0})</summary>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {data?.providers?.map((p: any) => (
            <div key={p.id} className="rounded-md border p-2.5 text-xs"><div className="font-medium">{p.name}</div><div className="font-mono text-muted-foreground">{p.prefixes?.length ? p.prefixes.join(" ") : p.needsBaseUrl ? "any key + base URL" : "format-based"}</div>{p.docs && <a href={p.docs} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get a key</a>}</div>
          ))}
        </div>
      </details>
    </div>
  );
}
