import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { limits } from "../config";
import { binExists, runTool, toolMissing } from "./exec";
import { ocrImage } from "./image";
import { tablesFromWords, wordsFromBboxXml } from "./tables";
import type { IngestResult, IngestTable } from "./types";

export async function parsePdf(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  if (!(await binExists("pdftotext")) || !(await binExists("pdfinfo"))) {
    throw new Error(
      toolMissing(
        "Poppler (pdftotext)",
        "poppler-utils",
        "oschwartz10612.Poppler",
      ),
    );
  }
  const warnings: string[] = [];
  let info = "";
  try {
    info = (await runTool("pdfinfo", [filePath], { timeout: 30_000 })).stdout;
  } catch (e: any) {
    const msg = `${e?.stderr || ""} ${e?.message || ""}`;
    if (/password|encrypt/i.test(msg))
      throw new Error(
        "This PDF is password-protected. Remove the password and upload it again.",
      );
    throw new Error(
      `Could not read this PDF. It may be corrupt. ${msg}`.trim(),
    );
  }
  if (/^Encrypted:\s+yes/im.test(info) && !/no copy/i.test(info)) {
    // pdfinfo still prints Encrypted: yes for some owner-password files that pdftotext can read.
  }
  const pages = Math.max(
    1,
    parseInt(info.match(/Pages:\s+(\d+)/)?.[1] || "1", 10),
  );
  let layout = "";
  try {
    layout = (
      await runTool("pdftotext", ["-layout", filePath, "-"], {
        timeout: 120_000,
      })
    ).stdout;
  } catch (e: any) {
    const msg = `${e?.stderr || ""} ${e?.message || ""}`;
    if (/password|encrypt/i.test(msg))
      throw new Error(
        "This PDF is password-protected. Remove the password and upload it again.",
      );
    warnings.push("Text extraction failed; trying OCR.");
  }
  const pageTexts = layout.length
    ? layout.split("\f")
    : Array.from({ length: pages }, () => "");
  while (pageTexts.length && pageTexts[pageTexts.length - 1].trim() === "")
    pageTexts.pop();
  while (pageTexts.length < pages) pageTexts.push("");
  const empty: number[] = [];
  pageTexts.forEach((p, i) => {
    if (p.replace(/\s/g, "").length < 40) empty.push(i + 1);
  });
  const cap = limits().ocrPages;
  const toOcr = empty.slice(0, cap);
  if (empty.length > cap)
    warnings.push(
      `Only the first ${cap} of ${empty.length} low-text pages were OCR'd. Set ATLAS_OCR_MAX_PAGES to raise this.`,
    );
  let confSum = 0;
  let confN = 0;
  const ocrTables: IngestTable[] = [];
  if (toOcr.length) {
    if (!(await binExists("pdftoppm")) || !(await binExists("tesseract"))) {
      warnings.push(
        toolMissing(
          "Tesseract OCR and Poppler",
          "tesseract-ocr poppler-utils",
          "UB-Mannheim.Tesseract.Tesseract",
        ),
      );
    } else {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-pdf-"));
      try {
        for (const n of toOcr) {
          if (n > pages) continue;
          const prefix = path.join(tmp, `p${n}`);
          try {
            await runTool(
              "pdftoppm",
              [
                "-r",
                String(limits().ocrDpi),
                "-png",
                "-f",
                String(n),
                "-l",
                String(n),
                filePath,
                prefix,
              ],
              { timeout: 120_000 },
            );
          } catch {
            warnings.push(`Page ${n} could not be rasterized for OCR.`);
            continue;
          }
          const img = fs
            .readdirSync(tmp)
            .find((f) => f.startsWith(`p${n}`) && f.endsWith(".png"));
          if (!img) continue;
          const r = await ocrImage(path.join(tmp, img), warnings);
          pageTexts[n - 1] = r.text;
          confSum += r.conf;
          confN++;
          for (const t of r.tables)
            ocrTables.push({
              name: `${path.basename(fileName, path.extname(fileName))} · page ${n} ${t.name}`,
              rows: t.rows,
            });
          fs.rmSync(path.join(tmp, img), { force: true });
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
  const bboxTables: IngestTable[] = [];
  try {
    const xml = (
      await runTool("pdftotext", ["-bbox-layout", filePath, "-"], {
        timeout: 120_000,
      })
    ).stdout;
    const base = path.basename(fileName, path.extname(fileName));
    wordsFromBboxXml(xml).forEach((words, i) => {
      for (const t of tablesFromWords(words))
        bboxTables.push({
          name: `${base} · page ${i + 1} ${t.name}`,
          rows: t.rows,
        });
    });
  } catch {
    /* bbox is optional; layout text still stands */
  }
  const text = pageTexts.join("\n\f\n").trim();
  const tables = [...bboxTables, ...ocrTables].filter(
    (t) => t.rows.length >= 2,
  );
  const method =
    confN &&
    confN >= Math.min(pages, cap) &&
    text.replace(/\s/g, "").length < 40 * pages
      ? "pdf-ocr"
      : confN
        ? "pdf-mixed"
        : "pdf-text";
  if (!text.replace(/\s/g, "").length && !tables.length)
    warnings.push("No text or tables could be read from this PDF.");
  const result: IngestResult = {
    kind: "document",
    method,
    tables,
    text,
    pageCount: pages,
    warnings,
  };
  if (confN) result.ocrConfidence = confSum / confN;
  return result;
}
