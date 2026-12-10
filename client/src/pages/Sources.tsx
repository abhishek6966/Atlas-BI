import { useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Upload, FileText, Image as ImageIcon, Table2, Trash2, Loader2 } from "lucide-react";
import type { SourceFile } from "@shared/schema";
import { PageHeader, StatusBadge, Empty } from "@/components/Shell";
import { Button } from "@/components/ui/button";
import { api, invalidateWs, uploadFiles, useWs, wk } from "@/lib/api";
import { fmtBytes, fmtDate } from "@/lib/format";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const ACCEPT = ".csv,.tsv,.txt,.md,.json,.ndjson,.xml,.yaml,.yml,.parquet,.xlsx,.xls,.xlsm,.xlsb,.ods,.pdf,.doc,.docx,.odt,.rtf,.ppt,.pptx,.odp,.html,.htm,.eml,.msg,.zip,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp,.gif,.heic";

export default function Sources() {
  const { wsId } = useWs();
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [filter, setFilter] = useState<"all" | "table" | "document" | "needs_review">("all");
  const { data: sources = [] } = useQuery<SourceFile[]>({ queryKey: wk(wsId, "sources") });
  const up = useMutation({
    mutationFn: (files: File[]) => uploadFiles(wsId, files),
    onSuccess: (r: any) => {
      invalidateWs(wsId);
      const res = r.results || r;
      const n = Array.isArray(res) ? res.length : 0;
      toast({ title: `Processed ${n} file${n === 1 ? "" : "s"}`, description: "Tables became datasets; documents went through text extraction or OCR." });
    },
    onError: (e: Error) => toast({ title: "Upload failed", description: e.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: string) => api("DELETE", `/api/ws/${wsId}/sources/${id}`),
    onSuccess: () => invalidateWs(wsId),
  });
  const pick = (fl: FileList | null) => fl && fl.length && up.mutate(Array.from(fl));
  const shown = sources.filter((s) => filter === "all" || (filter === "needs_review" ? s.status === "needs_review" : s.kind === filter));

  return (
    <div>
      <PageHeader title="Sources" desc="Drop any mix of files. Spreadsheets and exports become datasets; PDFs, Word files and photos are read with text extraction or Tesseract OCR, then key fields are pulled out for review." />
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files); }}
        className={cn("mb-5 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 text-center transition-colors", drag ? "border-primary bg-primary/5" : "border-border")}
        data-testid="dropzone">
        {up.isPending ? <Loader2 className="h-6 w-6 animate-spin text-primary" /> : <Upload className="h-6 w-6 text-muted-foreground" />}
        <div className="text-sm font-medium">{up.isPending ? "Extracting, running OCR and profiling…" : "Drag files here or browse"}</div>
        <div className="text-xs text-muted-foreground">CSV, TSV, Excel, ODS, JSON, PDF (text or scanned), Word, PNG/JPG/TIFF · up to 20 files, 50 MB each</div>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { pick(e.target.files); e.target.value = ""; }} data-testid="input-files" />
        <Button size="sm" variant="secondary" onClick={() => input.current?.click()} disabled={up.isPending} data-testid="button-browse">Browse files</Button>
      </div>

      <div className="mb-3 flex flex-wrap gap-1">
        {(["all", "table", "document", "needs_review"] as const).map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "default" : "ghost"} onClick={() => setFilter(f)} data-testid={`filter-${f}`}>
            {f === "all" ? "All" : f === "table" ? "Tables" : f === "document" ? "Documents" : "Needs review"}
          </Button>
        ))}
      </div>

      {!shown.length ? <Empty title="No files here yet" /> : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[720px] text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="px-4 py-2 font-medium">File</th><th className="px-2 py-2 font-medium">Method</th><th className="px-2 py-2 font-medium">Result</th><th className="px-2 py-2 font-medium">Status</th><th className="px-2 py-2 font-medium">Uploaded</th><th />
            </tr></thead>
            <tbody>
              {shown.map((s) => {
                const Icon = s.kind === "table" ? Table2 : /image/.test(s.method) ? ImageIcon : FileText;
                return (
                  <tr key={s.id} className="border-b last:border-0 hover:bg-muted/40" data-testid={`row-source-${s.id}`}>
                    <td className="px-4 py-2.5">
                      <Link href={`/sources/${s.id}`} className="flex items-center gap-2 font-medium hover:text-primary">
                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="truncate">{s.fileName}</span>
                      </Link>
                      <div className="ml-6 text-xs text-muted-foreground">{fmtBytes(s.sizeBytes)}{s.warnings?.length ? ` · ${s.warnings.length} warning(s)` : ""}</div>
                    </td>
                    <td className="px-2 py-2.5"><span className="font-mono text-xs">{s.method}</span>{s.ocrConfidence != null && <div className="text-xs text-muted-foreground tabular">OCR conf. {Math.round(s.ocrConfidence * 100)}%</div>}</td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground">
                      {s.kind === "document" && s.extracted ? <span className="text-foreground">{s.extracted.vendor || "—"} · {s.extracted.total_amount != null ? `${s.extracted.currency || ""} ${Number(s.extracted.total_amount).toLocaleString()}` : "no total"}</span> : `${s.datasetIds.length} dataset(s)`}
                    </td>
                    <td className="px-2 py-2.5"><StatusBadge status={s.status} /></td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground">{fmtDate(s.uploadedAt)}</td>
                    <td className="px-2 py-2.5 text-right">
                      <Button size="icon" variant="ghost" aria-label="Delete source" onClick={() => del.mutate(s.id)} data-testid={`button-delete-${s.id}`}><Trash2 className="h-4 w-4" /></Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
