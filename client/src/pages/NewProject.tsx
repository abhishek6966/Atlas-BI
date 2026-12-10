import { useRef, useState } from "react";
import { useLocation, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, FileSpreadsheet, FileText, FileImage, File as FileIcon, UploadCloud, X, Loader2, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { postFiles, queryClient } from "@/lib/api";
import { fmtBytes } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const ACCEPT = ".csv,.tsv,.txt,.md,.json,.ndjson,.jsonl,.xml,.yaml,.yml,.parquet,.xlsx,.xls,.xlsm,.xlsb,.ods,.pdf,.doc,.docx,.odt,.rtf,.ppt,.pptx,.odp,.html,.htm,.mhtml,.mht,.eml,.msg,.zip,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp,.gif,.heic,.heif";
const KINDS = ["Sales export", "Customer list", "CRM / sales pipeline", "Bank statement", "Supplier invoice", "Receipt", "Expense report", "Ad platform report", "Employee roster", "Timesheets", "Payroll", "Skills matrix", "Inventory list", "Purchase orders"];
const GOALS = ["How is the business doing overall?", "Where are we losing money?", "Which customers and products matter most?", "Is our team well utilized?", "How healthy is our cash flow?", "Is our marketing paying off?"];
const CURRENCIES = ["USD", "EUR", "GBP", "INR", "JPY", "CNY", "CAD", "AUD", "CHF", "SGD", "AED", "SAR", "BRL", "MXN", "ZAR"];

function iconFor(name: string) {
  const e = name.toLowerCase().split(".").pop() || "";
  if (["csv", "tsv", "xlsx", "xls", "xlsm", "ods", "json"].includes(e)) return FileSpreadsheet;
  if (["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"].includes(e)) return FileImage;
  if (["pdf", "docx", "txt"].includes(e)) return FileText;
  return FileIcon;
}

type Item = { file: File; hint: string; key: string };

export default function NewProject() {
  const { from } = useParams<{ from?: string }>();
  const [, nav] = useLocation();
  const { toast } = useToast();
  const { data: src } = useQuery<any>({ queryKey: ["/api/ws", from || "", "project"], enabled: !!from });
  const [company, setCompany] = useState("");
  const [goal, setGoal] = useState("");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("");
  const [copy, setCopy] = useState(false);
  const [more, setMore] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const srcCompany = src?.project?.company || "";
  const companyValue = company || srcCompany;

  const add = (fs: FileList | File[]) => {
    const next = Array.from(fs).filter((f) => !items.some((i) => i.file.name === f.name && i.file.size === f.size));
    setItems((cur) => [...cur, ...next.map((file) => ({ file, hint: "", key: `${file.name}-${file.size}-${Math.random()}` }))]);
  };
  const start = useMutation({
    mutationFn: () => postFiles<{ id: string }>("/api/projects", items.map((i) => i.file), {
      company: companyValue.trim(), goal: goal.trim(), name: name.trim(), currency,
      hints: Object.fromEntries(items.map((i, n) => [String(n), i.hint.trim()]).filter(([, h]) => h)),
      copyFrom: copy && from ? from : "",
    }),
    onSuccess: (p) => { queryClient.invalidateQueries({ queryKey: ["/api/projects"] }); queryClient.invalidateQueries({ queryKey: ["/api/workspaces"] }); nav(`/p/${p.id}`); },
    onError: (e: Error) => toast({ title: "Could not start the analysis", description: e.message, variant: "destructive" }),
  });
  const ready = companyValue.trim().length >= 2 && (items.length > 0 || copy);

  return (
    <div className="mx-auto max-w-3xl pb-28">
      <div className="eyebrow">{from && srcCompany ? `New analysis for ${srcCompany}` : "New analysis"}</div>
      <h1 className="font-display mt-1 text-xl leading-tight md:text-[1.75rem]">What would you like to understand?</h1>
      <p className="mt-1 text-sm text-muted-foreground">Add your documents and press Start. Atlas works out what each one is, connects them and builds the dashboards. Everything below except the company name is optional.</p>

      <div className="surface mt-6 grid gap-5 p-5 md:p-6">
        <div>
          <Label htmlFor="company" className="mb-1.5 block text-sm font-medium">Company</Label>
          <Input id="company" value={companyValue} onChange={(e) => setCompany(e.target.value)} placeholder="e.g. Northwind Trading Co." data-testid="input-company" />
        </div>
        <div>
          <Label htmlFor="goal" className="mb-1.5 block text-sm font-medium">What should this analysis answer? <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="goal" rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="In your own words. Atlas will also suggest things you didn't ask for." data-testid="input-goal" />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {GOALS.map((g) => (
              <button key={g} type="button" onClick={() => setGoal(goal ? `${goal.replace(/\s+$/, "")} ${g}` : g)} className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground" data-testid={`chip-goal-${GOALS.indexOf(g)}`}>{g}</button>
            ))}
          </div>
        </div>
        <button type="button" onClick={() => setMore(!more)} className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="button-more-options">
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", more && "rotate-180")} />Project name and currency
        </button>
        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label className="mb-1.5 block text-xs">Project name</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Generated from your documents" data-testid="input-name" /></div>
            <div><Label className="mb-1.5 block text-xs">Reporting currency</Label>
              <Select value={currency || "auto"} onValueChange={(v) => setCurrency(v === "auto" ? "" : v)}>
                <SelectTrigger data-testid="select-currency"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="auto">{src?.project?.baseCurrency ? `Same as before (${src.project.baseCurrency})` : "USD (default)"}</SelectItem>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
        )}
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
        role="button" tabIndex={0} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        className={cn("mt-5 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
          drag ? "border-primary bg-primary/5" : "border-border hover:border-foreground/25 hover:bg-muted/40")}
        data-testid="dropzone">
        <UploadCloud className="h-7 w-7 text-muted-foreground" />
        <div className="mt-3 text-sm font-medium">Drop documents here, or click to choose</div>
        <div className="mt-1 text-xs text-muted-foreground">Spreadsheets, PDF, Word, slides, email, images, archives and most other files · up to 60 files</div>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} data-testid="input-files" />
      </div>

      {from && src?.documents?.length > 0 && (
        <label className="surface mt-3 flex cursor-pointer items-start gap-3 p-4 text-sm">
          <Checkbox checked={copy} onCheckedChange={(v) => setCopy(!!v)} className="mt-0.5" data-testid="check-copy" />
          <span>Also include the {src.documents.length} documents from <span className="font-medium">{src.project.title}</span><span className="block text-xs text-muted-foreground">The earlier project stays exactly as it is.</span></span>
        </label>
      )}

      {items.length > 0 && (
        <div className="surface mt-4 divide-y" data-testid="list-files">
          <datalist id="doc-kinds">{KINDS.map((k) => <option key={k} value={k} />)}</datalist>
          {items.map((it, i) => {
            const Icon = iconFor(it.file.name);
            return (
              <div key={it.key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-4" data-testid={`row-file-${i}`}>
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0"><div className="truncate text-sm font-medium">{it.file.name}</div><div className="text-xs text-muted-foreground tabular">{fmtBytes(it.file.size)}</div></div>
                </div>
                <Input list="doc-kinds" value={it.hint} onChange={(e) => setItems(items.map((x) => (x.key === it.key ? { ...x, hint: e.target.value } : x)))} placeholder="What is this document? (optional)" className="h-9" data-testid={`input-hint-${i}`} />
                <Button size="icon" variant="ghost" className="h-8 w-8 justify-self-end" aria-label={`Remove ${it.file.name}`} onClick={() => setItems(items.filter((x) => x.key !== it.key))} data-testid={`button-remove-${i}`}><X className="h-4 w-4" /></Button>
              </div>
            );
          })}
        </div>
      )}

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <div className="text-sm text-muted-foreground tabular" data-testid="text-file-count">
            {items.length ? `${items.length} document${items.length > 1 ? "s" : ""} ready` : copy ? "Re-using earlier documents" : "No documents yet"}
          </div>
          <Button size="lg" disabled={!ready || start.isPending} onClick={() => start.mutate()} data-testid="button-start">
            {start.isPending ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" />Uploading…</> : <>Start analysis<ArrowRight className="ml-1.5 h-4 w-4" /></>}
          </Button>
        </div>
      </div>
    </div>
  );
}
