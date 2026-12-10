import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Plus, Copy, Trash2, Sparkles, LayoutTemplate, Square } from "lucide-react";
import type { Dashboard, DataModel } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";

export default function Dashboards() {
  const { wsId } = useWs();
  const { toast } = useToast();
  const [, nav] = useLocation();
  const { data: dashes = [] } = useQuery<Dashboard[]>({ queryKey: wk(wsId, "dashboards") });
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const create = useMutation({
    mutationFn: (b: any) => api("POST", `/api/ws/${wsId}/dashboards`, b),
    onSuccess: (r: any) => {
      invalidateWs(wsId); setOpen(false);
      if (r.note) toast({ title: r.via === "template" ? "Built from a template" : "Dashboard created", description: r.note });
      nav(`/dashboards/${r.dashboard.id}`);
    },
    onError: (e: Error) => toast({ title: "Could not create dashboard", description: e.message, variant: "destructive" }),
  });
  const dup = useMutation({ mutationFn: (id: string) => api("POST", `/api/ws/${wsId}/dashboards/${id}/duplicate`), onSuccess: () => invalidateWs(wsId) });
  const del = useMutation({ mutationFn: (id: string) => api("DELETE", `/api/ws/${wsId}/dashboards/${id}`), onSuccess: () => invalidateWs(wsId) });

  return (
    <div>
      <PageHeader title="Dashboards" desc="Interactive dashboards over the consolidated models. Open one to filter, cross-filter by clicking a chart, edit widgets, or export a self-contained HTML file that works offline."
        actions={<Button onClick={() => setOpen(true)} data-testid="button-new-dashboard"><Plus className="mr-1 h-4 w-4" />New dashboard</Button>} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {dashes.map((d) => (
          <div key={d.id} className="group flex flex-col rounded-lg border bg-card p-4 transition-colors hover:border-primary/50" data-testid={`card-dashboard-${d.id}`}>
            <Link href={`/dashboards/${d.id}`} className="flex-1">
              <div className="text-sm font-semibold">{d.name}</div>
              <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{d.description || "No description"}</div>
              <div className="mt-3 grid grid-cols-4 gap-1" aria-hidden>
                {d.widgets.slice(0, 8).map((w) => <div key={w.id} className="h-3 rounded-sm bg-primary/15" style={{ gridColumn: `span ${Math.min(w.span, 4)}` }} />)}
              </div>
            </Link>
            <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
              <span>{d.widgets.length} widgets · {d.createdBy} · {fmtDate(d.updatedAt)}</span>
              <span className="flex">
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Duplicate" onClick={() => dup.mutate(d.id)}><Copy className="h-3.5 w-3.5" /></Button>
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Delete" onClick={() => del.mutate(d.id)} data-testid={`button-delete-dash-${d.id}`}><Trash2 className="h-3.5 w-3.5" /></Button>
              </span>
            </div>
          </div>
        ))}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>New dashboard</DialogTitle></DialogHeader>
          <Tabs defaultValue="template">
            <TabsList className="w-full"><TabsTrigger value="template" className="flex-1"><LayoutTemplate className="mr-1 h-4 w-4" />From a model</TabsTrigger><TabsTrigger value="ai" className="flex-1"><Sparkles className="mr-1 h-4 w-4" />Describe it</TabsTrigger><TabsTrigger value="blank" className="flex-1"><Square className="mr-1 h-4 w-4" />Blank</TabsTrigger></TabsList>
            <TabsContent value="template" className="space-y-3">
              <Select value={modelId} onValueChange={setModelId}><SelectTrigger data-testid="select-dash-model"><SelectValue placeholder="Choose a model" /></SelectTrigger><SelectContent>{models.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent></Select>
              <Input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
              <Button className="w-full" disabled={!modelId || create.isPending} onClick={() => create.mutate({ modelId, name: name || undefined })} data-testid="button-create-template">Generate KPIs and charts</Button>
            </TabsContent>
            <TabsContent value="ai" className="space-y-3">
              <Textarea rows={3} placeholder="e.g. Monthly revenue by region and channel with top customers and AOV" value={prompt} onChange={(e) => setPrompt(e.target.value)} data-testid="input-dash-prompt" />
              <div className="text-xs text-muted-foreground">Uses the AI model assigned to dashboard generation. Without one, a rules-based template is used instead.</div>
              <Button className="w-full" disabled={prompt.trim().length < 4 || create.isPending} onClick={() => create.mutate({ prompt })} data-testid="button-create-ai">{create.isPending ? "Generating…" : "Generate dashboard"}</Button>
            </TabsContent>
            <TabsContent value="blank" className="space-y-3">
              <Input placeholder="Dashboard name" value={name} onChange={(e) => setName(e.target.value)} data-testid="input-dash-name" />
              <Button className="w-full" disabled={create.isPending} onClick={() => create.mutate({ name: name || "Untitled dashboard" })} data-testid="button-create-blank">Create blank dashboard</Button>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </div>
  );
}
