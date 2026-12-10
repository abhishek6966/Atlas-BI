import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Download, ExternalLink, FileText, Folder, FolderOpen, FileSpreadsheet, FileImage, FileCode } from "lucide-react";
import { PageHeader } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { apiUrl, useWs, wk } from "@/lib/api";
import { fmtBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

type Node = { name: string; path: string; type: "dir" | "file"; size?: number; children?: Node[] };
const DESC: Record<string, string> = {
  "01_documents": "Your original files, sorted by business area",
  "02_extracted": "Text and fields read from PDFs, Word files and images",
  "03_data_models": "The reconciled, cleaned data as CSV, with definitions",
  "04_dashboards": "Every dashboard as a standalone HTML file",
  "05_findings": "Findings, risks and document links",
  "06_quality": "Data quality and audit reports",
};
const ext = (n: string) => n.toLowerCase().split(".").pop() || "";
function icon(n: string) {
  const e = ext(n);
  if (["csv", "xlsx", "xls", "tsv"].includes(e)) return FileSpreadsheet;
  if (["png", "jpg", "jpeg", "webp", "tif", "tiff"].includes(e)) return FileImage;
  if (["html", "json"].includes(e)) return FileCode;
  return FileText;
}
const fileUrl = (wsId: string, p: string) => apiUrl(`/api/ws/${wsId}/folder/file?path=${encodeURIComponent(p)}`);

function Tree({ n, depth, sel, onSel }: { n: Node; depth: number; sel: string; onSel: (n: Node) => void }) {
  const [open, setOpen] = useState(depth < 1);
  if (n.type === "file") {
    const I = icon(n.name);
    return (
      <button onClick={() => onSel(n)} className={cn("flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm", sel === n.path ? "bg-accent font-medium" : "hover:bg-muted/60")} style={{ paddingLeft: depth * 14 + 8 }} data-testid={`file-${n.path}`}>
        <I className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{n.name}</span><span className="shrink-0 text-[11px] text-muted-foreground tabular">{n.size != null ? fmtBytes(n.size) : ""}</span>
      </button>
    );
  }
  return (
    <div>
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-sm hover:bg-muted/60" style={{ paddingLeft: depth * 14 + 4 }} data-testid={`dir-${n.path || "root"}`}>
        <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        {open ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate font-medium">{n.name}</span>
        {depth === 1 && DESC[n.name] && <span className="hidden truncate text-[11px] text-muted-foreground xl:inline">{DESC[n.name]}</span>}
      </button>
      {open && n.children?.map((c) => <Tree key={c.path} n={c} depth={depth + 1} sel={sel} onSel={onSel} />)}
    </div>
  );
}

function Preview({ wsId, n }: { wsId: string; n: Node }) {
  const e = ext(n.name);
  const text = ["csv", "md", "json", "txt", "tsv"].includes(e);
  const { data, isLoading } = useQuery<string>({
    queryKey: ["folder-file", wsId, n.path],
    queryFn: async () => (await fetch(fileUrl(wsId, n.path))).text(),
    enabled: text && (n.size || 0) < 2_000_000,
  });
  const url = fileUrl(wsId, n.path);
  const dl = url + "&download=1";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="min-w-0"><div className="truncate text-sm font-medium">{n.name}</div><div className="truncate text-xs text-muted-foreground">{n.path}</div></div>
        <a href={e === "html" ? url : dl} target="_blank" rel="noopener noreferrer"><Button size="sm" variant="secondary" data-testid="button-open-file">{e === "html" ? <><ExternalLink className="mr-1 h-3.5 w-3.5" />Open</> : <><Download className="mr-1 h-3.5 w-3.5" />Download</>}</Button></a>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {["png", "jpg", "jpeg", "webp", "gif"].includes(e) ? <img src={url} alt={n.name} className="max-h-[520px] rounded border" />
          : e === "html" ? <iframe src={url} title={n.name} className="h-[560px] w-full rounded border bg-white" sandbox="allow-scripts" />
          : text ? (isLoading ? <div className="h-40 animate-pulse rounded bg-muted/60" /> : e === "csv" ? <CsvTable text={data || ""} /> : <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">{(data || "").slice(0, 60000)}</pre>)
          : <div className="text-sm text-muted-foreground">No preview for this file type. Use Download.</div>}
      </div>
    </div>
  );
}

function CsvTable({ text }: { text: string }) {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length && rows.length < 201; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  if (!head) return null;
  return (
    <table className="w-full text-xs">
      <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground">{head.map((h, i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
      <tbody>{body.map((r, i) => <tr key={i} className="border-b last:border-0">{r.map((c, j) => <td key={j} className="max-w-[260px] truncate whitespace-nowrap px-2 py-1 tabular">{c}</td>)}</tr>)}</tbody>
      {rows.length > 200 && <caption className="caption-bottom pt-2 text-left text-muted-foreground">First 200 rows shown. Download for the full file.</caption>}
    </table>
  );
}

export default function Files() {
  const { wsId } = useWs();
  const { data } = useQuery<{ root: string | null; tree: Node | null }>({ queryKey: wk(wsId, "folder") });
  const [sel, setSel] = useState<Node | null>(null);
  return (
    <div>
      <PageHeader title="Project folder" desc={<>Every file of this analysis in one structured folder: originals, extracted text, cleaned data, dashboards, findings and quality reports.{data?.root && <span className="mt-1 block font-mono text-xs">{data.root}</span>}</>}
        actions={<a href={apiUrl(`/api/ws/${wsId}/folder/zip`)} target="_blank" rel="noopener noreferrer"><Button data-testid="button-zip"><Download className="mr-1.5 h-4 w-4" />Download folder (.zip)</Button></a>} />
      {!data?.tree ? <div className="h-60 animate-pulse rounded-xl bg-muted/60" /> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(300px,420px)_1fr]">
          <div className="surface max-h-[70vh] overflow-auto p-2" data-testid="tree">{data.tree.children?.map((c) => <Tree key={c.path} n={c} depth={0} sel={sel?.path || ""} onSel={setSel} />)}</div>
          <div className="surface min-h-[320px] overflow-hidden">{sel ? <Preview wsId={wsId} n={sel} /> : <div className="flex h-full min-h-[320px] items-center justify-center p-6 text-center text-sm text-muted-foreground">Select a file to preview it.<br />README.md explains the folder layout.</div>}</div>
        </div>
      )}
    </div>
  );
}
