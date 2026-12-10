// Upload pipeline: checksum → detect/parse → datasets or document insights.
import fs from "node:fs";
import type { Dataset, SourceFile, Workspace } from "@shared/schema";
import { limits } from "./config";
import { audit, get, getRows, list, newId, put, putRows } from "./db";
import { classifyText } from "./classify/text";
import { extractDocumentFields, SPEND_KINDS } from "./extract/invoice";
import { extractInsights } from "./extract/insights";
import { detectFormat } from "./intake/detect";
import { unzipSafe } from "./intake/expand";
import { parseFile, type IngestResult, type IngestStats } from "./parsers/index";
import { profileColumns } from "./parse";
import { extractDocWithAi } from "./aiTasks";
import { hashFile } from "./storage/hash";
import { indexDocument } from "./retrieve/bm25";

export const DOC_DATASET_NAME = "Document extractions (OCR inbox)";
const DOC_COLUMNS = ["document_type", "document_number", "document_date", "due_date", "vendor", "customer", "currency", "subtotal", "tax_amount", "total_amount", "arithmetic_check", "min_confidence", "file_name", "source_id", "doc_kind", "document_label"];

export type UploadResult = SourceFile & { skippedDuplicate?: boolean };

function docDataset(ws: Workspace, sourceId: string): Dataset {
  let ds = list<Dataset>("dataset", ws.id).find((d) => d.name === DOC_DATASET_NAME);
  if (!ds) {
    ds = { id: newId("ds"), workspaceId: ws.id, sourceId, name: DOC_DATASET_NAME, rowCount: 0, columns: [] };
    put("dataset", ws.id, ds);
  }
  return ds;
}

export function refreshDocDataset(ws: Workspace) {
  const ds = list<Dataset>("dataset", ws.id).find((d) => d.name === DOC_DATASET_NAME);
  if (!ds) return;
  const docs = list<SourceFile>("source", ws.id).filter((s) => s.kind === "document" && s.extracted && s.status !== "failed");
  const rows = docs.map((s) => {
    const o: Record<string, any> = {};
    for (const c of DOC_COLUMNS) o[c] = null;
    Object.assign(o, s.extracted);
    const confs = Object.values(s.fieldConfidence || {});
    o.min_confidence = confs.length ? Math.min(...confs) : null;
    o.file_name = s.fileName;
    o.source_id = s.id;
    o.doc_kind = s.detected?.domain === "expenses" ? classifyText({ text: s.text, hint: s.userHint, fileName: s.fileName }).key : classifyText({ text: s.text, hint: s.userHint, fileName: s.fileName }).key;
    o.document_label = s.label || s.fileName;
    return o;
  });
  putRows(ds.id, rows);
  ds.rowCount = rows.length;
  ds.columns = rows.length ? profileColumns(rows) : [];
  put("dataset", ws.id, ds);
}

function failSource(src: SourceFile, message: string) {
  src.status = "failed";
  src.error = message;
  if (!src.warnings.includes(message)) src.warnings.push(message);
  src.detected = { domain: "document", label: "Could not be read", confidence: 0, reasons: [message] };
}

async function applyParse(ws: Workspace, src: SourceFile, filePath: string, fileName: string, r: IngestResult) {
  src.kind = r.kind;
  src.method = r.method;
  src.warnings = r.warnings;
  src.pageCount = r.pageCount;
  if (r.ocrConfidence != null) src.ocrConfidence = Math.round(r.ocrConfidence * 100) / 100;
  for (const t of r.tables) {
    if (!t.rows.length) continue;
    const ds: Dataset & { stats?: IngestStats; sourceRows?: number } = {
      id: newId("ds"),
      workspaceId: ws.id,
      sourceId: src.id,
      name: t.name,
      rowCount: r.stats?.sourceRows && r.tables.length === 1 ? r.stats.sourceRows : t.rows.length,
      columns: profileColumns(t.rows),
    };
    if (r.stats) {
      ds.stats = r.stats;
      ds.sourceRows = r.stats.sourceRows;
    }
    putRows(ds.id, t.rows);
    put("dataset", ws.id, ds);
    src.datasetIds.push(ds.id);
  }
  if (r.kind === "document") {
    const full = r.text || "";
    src.text = full.slice(0, limits().displayChars);
    if (full.replace(/\s/g, "").length >= 20) indexDocument(ws.id, src.id, full.slice(0, limits().textChars));
    if (full.replace(/\s/g, "").length < 20 && !r.tables.length) {
      src.status = "needs_review";
      src.warnings.push("Almost no text could be read. Try a sharper scan or a different file.");
      src.extracted = {};
      src.fieldConfidence = {};
    } else {
      const klass = classifyText({ text: full, hint: src.userHint, fileName });
      src.detected = { domain: klass.domain || "document", label: klass.label, confidence: klass.confidence, reasons: klass.reasons };
      if (SPEND_KINDS.includes(klass.key)) {
        const ex = await extractDocWithAi(ws, full, r.ocrConfidence ?? 1);
        src.extracted = ex.fields;
        src.fieldConfidence = ex.confidence;
        src.extractionMethod = ex.via === "rules" ? "rules" : "ai";
        if ((ex as any).note && !/No AI model assigned/i.test((ex as any).note)) src.warnings.push((ex as any).note);
        if (ex.via !== "rules") src.warnings.push(`Fields extracted by ${ex.via}.`);
        const low = Object.entries(ex.confidence).filter(([, c]) => c < 0.7).map(([k]) => k);
        const missing = ["document_date", "total_amount"].filter((k) => ex.fields[k] == null);
        src.status = low.length || missing.length || ex.fields.arithmetic_check === "fail" ? "needs_review" : "ready";
        if (missing.length) src.warnings.push(`Missing: ${missing.join(", ")}.`);
        if (low.length) src.warnings.push(`Low confidence: ${low.join(", ")}.`);
      } else {
        const info = extractInsights(full, fileName, klass.label);
        src.extracted = { document_type: klass.key, summary: info.summary };
        src.fieldConfidence = { document_type: klass.confidence };
        src.extractionMethod = "rules";
        src.status = "ready";
        (src as any).insights = info.items;
      }
      const dds = docDataset(ws, src.id);
      if (!src.datasetIds.includes(dds.id)) src.datasetIds.push(dds.id);
      refreshDocDataset(ws);
    }
  } else src.status = src.datasetIds.length ? "ready" : "failed";
  if (src.status === "failed" && !src.error) failSource(src, "No rows found in file.");
}

export async function processUpload(ws: Workspace, filePath: string, fileName: string, mimeType: string, opts: { depth?: number; budget?: { left: number } } = {}): Promise<UploadResult> {
  const depth = opts.depth || 0;
  const budget = opts.budget || { left: limits().archiveFiles };
  const checksum = await hashFile(filePath);
  const dup = list<SourceFile>("source", ws.id).find((s) => s.checksum === checksum && s.status !== "failed");
  if (dup) {
    const msg = `Identical file “${fileName}” was skipped because it matches “${dup.fileName}”.`;
    if (!dup.warnings.includes(msg)) {
      dup.warnings = [...dup.warnings, msg];
      put("source", ws.id, dup);
    }
    fs.rmSync(filePath, { force: true });
    return { ...dup, skippedDuplicate: true };
  }
  const size = fs.statSync(filePath).size;
  const src: SourceFile = {
    id: newId("src"),
    workspaceId: ws.id,
    fileName,
    mimeType,
    sizeBytes: size,
    kind: "table",
    status: "processing",
    method: "",
    warnings: [],
    datasetIds: [],
    checksum,
    uploadedAt: new Date().toISOString(),
  };
  put("source", ws.id, src);
  try {
    if (detectFormat(filePath, fileName) === "zip") {
      if (depth >= limits().archiveDepth) throw new Error("This archive is nested too deeply and was stopped.");
      const kids = await unzipSafe(filePath);
      if (!kids.length) throw new Error("The archive was empty or contained no files Atlas could unpack.");
      src.kind = "document";
      src.method = "zip";
      src.status = "ready";
      src.warnings.push(`Unpacked ${kids.length} file${kids.length === 1 ? "" : "s"} from this archive. Each one is listed separately.`);
      src.detected = { domain: "document", label: "Archive", confidence: 1, reasons: [`Unpacked ${kids.length} files`] };
      put("source", ws.id, src);
      for (const kid of kids) {
        if (budget.left <= 0) {
          src.warnings.push("Further files were skipped because the archive file limit was reached.");
          break;
        }
        budget.left -= 1;
        await processUpload(ws, kid.path, kid.name, "", { depth: depth + 1, budget });
      }
      audit(ws.id, "source.uploaded", `${fileName} (zip) → ${kids.length} files`);
      return src;
    }
    const r = await parseFile(filePath, fileName);
    await applyParse(ws, src, filePath, fileName, r);
    if (r.sidecars?.length && depth < limits().archiveDepth) {
      for (const side of r.sidecars) {
        if (budget.left <= 0) break;
        budget.left -= 1;
        await processUpload(ws, side.path, side.name, "", { depth: depth + 1, budget });
      }
    }
  } catch (e: any) {
    failSource(src, e?.message || String(e));
  }
  put("source", ws.id, src);
  audit(ws.id, "source.uploaded", `${fileName} (${src.method || "unknown"}) → ${src.status}`);
  return src;
}

export function updateDocFields(ws: Workspace, sourceId: string, fields: Record<string, any>) {
  const src = get<SourceFile>("source", sourceId, ws.id);
  if (!src) throw new Error("Source not found");
  src.extracted = { ...src.extracted, ...fields };
  src.fieldConfidence = { ...src.fieldConfidence };
  for (const k of Object.keys(fields)) src.fieldConfidence[k] = 1;
  src.status = "ready";
  put("source", ws.id, src);
  refreshDocDataset(ws);
  audit(ws.id, "document.reviewed", `${src.fileName}: ${Object.keys(fields).join(", ")} verified`);
  return src;
}

export function datasetPreview(dsId: string, limit = 50) {
  return getRows(dsId).slice(0, limit);
}
