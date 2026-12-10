import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Send, Plus } from "lucide-react";
import type { Dashboard, DataModel, Metric, Widget } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { WidgetView } from "@/components/WidgetView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, invalidateWs, useWs, wk } from "@/lib/api";
import { formatValue } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";

const EXAMPLES = ["Top 10 customers by revenue", "Net revenue per month", "Spend by vendor"];
let pending = "";
/** Lets other pages open Ask with a question already running (no storage APIs). */
export const setPendingQuestion = (q: string) => { pending = q; };

export default function Ask() {
  const { wsId, ws } = useWs();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [answers, setAnswers] = useState<any[]>([]);
  const { data: models = [] } = useQuery<DataModel[]>({ queryKey: wk(wsId, "models") });
  const { data: metricList = [] } = useQuery<Metric[]>({ queryKey: wk(wsId, "metrics") });
  const { data: dashes = [] } = useQuery<Dashboard[]>({ queryKey: wk(wsId, "dashboards") });
  const metrics = useMemo(() => Object.fromEntries(metricList.map((m) => [m.id, m])), [metricList]);
  const ask = useMutation({
    mutationFn: (question: string) => api("POST", `/api/ws/${wsId}/ask`, { question }),
    onSuccess: (r, question) => setAnswers((a) => [{ ...r, question, key: Date.now() }, ...a]),
    onError: (e: Error) => toast({ title: "Could not answer", description: e.message, variant: "destructive" }),
  });
  const pin = useMutation({
    mutationFn: async ({ dashId, w }: { dashId: string; w: Widget }) => {
      const d = dashes.find((x) => x.id === dashId)!;
      return api("PUT", `/api/ws/${wsId}/dashboards/${dashId}`, { ...d, widgets: [...d.widgets, w] });
    },
    onSuccess: () => { invalidateWs(wsId); toast({ title: "Added to dashboard" }); },
  });
  const submit = (text: string) => { if (text.trim().length >= 3) { ask.mutate(text.trim()); setQ(""); } };
  const suggestions: string[] = (ws as any)?.questions?.length ? (ws as any).questions.slice(0, 12) : EXAMPLES;
  useEffect(() => { if (pending) { const p = pending; pending = ""; submit(p); } }, []);

  const toWidget = (a: any): Widget => ({
    id: `w_${Math.random().toString(36).slice(2, 10)}`, type: a.chart, title: a.title, modelId: a.spec.modelId, metrics: a.spec.metrics,
    dimension: a.spec.dimensions?.[0], series: a.spec.dimensions?.[1], timeGrain: a.spec.timeGrain, limit: a.spec.limit, span: a.chart === "kpi" ? 1 : 2, filters: a.spec.filters,
  });

  return (
    <div>
      <PageHeader title="Ask a question" desc="Ask in plain language. Answers use the same calculations as your dashboards, and any answer can be added to a dashboard. Works without an AI key for common questions; connect one in AI models for free-form questions." />
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(q); }}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Net revenue by channel last 90 days" className="h-10" data-testid="input-ask" />
        <Button type="submit" className="h-10" disabled={ask.isPending} data-testid="button-ask"><Send className="mr-1 h-4 w-4" />{ask.isPending ? "Thinking…" : "Ask"}</Button>
      </form>
      <div className="mb-6 flex flex-wrap gap-1.5">
        {suggestions.map((e) => <button key={e} onClick={() => submit(e)} className="rounded-full border px-3 py-1 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground" data-testid="button-example">{e}</button>)}
      </div>
      <div className="space-y-4">
        {answers.map((a) => {
          const prose = a.chart === "text";
          const w = prose ? null : toWidget(a);
          const model = models.find((m) => m.id === a.spec?.modelId);
          return (
            <section key={a.key} className="surface p-4" data-testid="answer">
              <div className="mb-1 text-xs text-muted-foreground">“{a.question}”</div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><div className="text-sm font-semibold">{a.title}</div><div className="text-xs text-muted-foreground whitespace-pre-wrap">{a.explanation} {a.note ? `(${a.note})` : ""}</div></div>
                {!prose && dashes.length > 0 && (
                  <Select value="" onValueChange={(dashId) => w && pin.mutate({ dashId, w })}>
                    <SelectTrigger className="h-8 w-[190px] text-xs" data-testid="select-pin"><Plus className="mr-1 h-3.5 w-3.5" /><SelectValue placeholder="Add to dashboard" /></SelectTrigger>
                    <SelectContent>{dashes.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
                  </Select>
                )}
              </div>
              <div className="mt-3">
                {prose ? null : a.chart === "kpi" && a.kpi ? (
                  <div className="text-xl font-semibold tabular">{formatValue(a.kpi.value, metrics[a.spec.metrics[0]]?.format, ws?.baseCurrency)}</div>
                ) : w ? <WidgetView w={w} ctx={{ filters: [], dateRange: a.spec.dateRange }} model={model} metrics={metrics} /> : null}
              </div>
              <details className="mt-3 text-xs text-muted-foreground"><summary className="cursor-pointer">How this was calculated</summary><pre className="mt-1 overflow-auto rounded bg-muted p-2 font-mono">{JSON.stringify(a.spec, null, 2)}</pre></details>
            </section>
          );
        })}
      </div>
    </div>
  );
}
