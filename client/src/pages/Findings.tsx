import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Finding } from "@shared/schema";
import { PageHeader } from "@/components/Shell";
import { AREA_OF, FindingsTable, SEV, SEV_ORDER } from "@/components/Evidence";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiUrl, useWs, wk } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function Findings() {
  const { wsId } = useWs();
  const { data: all = [] } = useQuery<Finding[]>({ queryKey: wk(wsId, "findings") });
  const [sev, setSev] = useState<string>("all");
  const [area, setArea] = useState("all");
  const [q, setQ] = useState("");
  const areas = useMemo(() => Array.from(new Set(all.map((f) => f.domain))), [all]);
  const list = all
    .filter((f) => (sev === "all" ? true : sev === "flags" ? f.severity === "risk" || f.severity === "watch" : f.severity === sev))
    .filter((f) => area === "all" || f.domain === area)
    .filter((f) => !q || `${f.title} ${f.detail} ${f.sources.join(" ")}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity) || a.rank - b.rank);
  const count = (s: string) => all.filter((f) => f.severity === s).length;
  return (
    <div>
      <PageHeader title="Findings & risks" desc="Everything Atlas found across your documents, with the calculation and the documents behind each one. Nothing here is estimated or invented."
        actions={<a href={apiUrl(`/api/ws/${wsId}/folder/file?path=${encodeURIComponent("05_findings/findings.csv")}`)} target="_blank" rel="noopener noreferrer"><Button variant="secondary" data-testid="button-findings-csv"><Download className="mr-1 h-4 w-4" />Download CSV</Button></a>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {[["all", `All ${all.length}`], ["flags", `Flags ${count("risk") + count("watch")}`], ...SEV_ORDER.map((s) => [s, `${SEV[s].label} ${count(s)}`])].map(([k, l]) => (
          <button key={k} onClick={() => setSev(k)} className={cn("rounded-full border px-3 py-1 text-xs tabular transition-colors", sev === k ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:text-foreground")} data-testid={`filter-sev-${k}`}>{l}</button>
        ))}
        <Select value={area} onValueChange={setArea}>
          <SelectTrigger className="h-8 w-[170px]" data-testid="select-area"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All areas</SelectItem>{areas.map((a) => <SelectItem key={a} value={a}>{AREA_OF[a] || a}</SelectItem>)}</SelectContent>
        </Select>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search findings or documents" className="h-8 w-[240px]" data-testid="input-search-findings" />
      </div>
      <FindingsTable findings={list} />
    </div>
  );
}
