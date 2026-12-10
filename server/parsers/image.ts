import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { limits } from "../config";
import { binExists, runTool, toolMissing } from "./exec";
import { tablesFromWords } from "./tables";
import type { BoxWord, IngestResult, IngestTable } from "./types";

const RASTER = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".tif",
  ".tiff",
  ".bmp",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
]);

export function isRaster(ext: string): boolean {
  return RASTER.has(ext);
}

export async function ocrImage(
  file: string,
  warnings: string[],
): Promise<{ text: string; conf: number; tables: IngestTable[] }> {
  if (!(await binExists("tesseract")))
    throw new Error(
      toolMissing(
        "Tesseract OCR",
        "tesseract-ocr",
        "UB-Mannheim.Tesseract.Tesseract",
      ),
    );
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-ocr-"));
  const pre = path.join(tmp, "pre.png");
  try {
    if (await binExists("convert")) {
      try {
        await runTool(
          "convert",
          [
            file + "[0]",
            "-colorspace",
            "Gray",
            "-resize",
            "200%",
            "-normalize",
            "-deskew",
            "40%",
            "-sharpen",
            "0x1",
            pre,
          ],
          { timeout: 60_000 },
        );
      } catch {
        warnings.push(
          "Image preprocessing failed; OCR ran on the original image.",
        );
        fs.copyFileSync(file, pre);
      }
    } else fs.copyFileSync(file, pre);
    const lang = process.env.ATLAS_OCR_LANG || "eng";
    const runTess = async (img: string, psm: string) =>
      (
        await runTool(
          "tesseract",
          [
            img,
            "stdout",
            "--oem",
            "1",
            "--psm",
            psm,
            "-l",
            lang,
            "--dpi",
            "150",
            "tsv",
          ],
          { timeout: 120_000 },
        )
      ).stdout;
    let stdout = "";
    try {
      stdout = await runTess(pre, "6");
    } catch {
      warnings.push(
        "OCR on the cleaned image failed; retried on the original.",
      );
      stdout = await runTess(file, "6");
    }
    const readable = (tsv: string) =>
      tsv
        .split("\n")
        .map((l) => l.split("\t")[11] || "")
        .filter((w) => /^[A-Za-z]{4,}$/.test(w) || /^\d{2,}$/.test(w)).length;
    const noisy = /[|[\]_]/.test(stdout);
    if (readable(stdout) < 4 || noisy) {
      try {
        const alt = await runTess(file, "11");
        if (readable(alt) > readable(stdout)) stdout = alt;
      } catch {
        /* keep the first pass */
      }
    }
    const words: BoxWord[] = [];
    const lines = new Map<string, string[]>();
    let confSum = 0;
    let confN = 0;
    for (const line of stdout.split("\n").slice(1)) {
      const c = line.split("\t");
      if (c.length < 12) continue;
      const word = c[11];
      if (!word || !word.trim() || word === "-1") continue;
      const conf = parseFloat(c[10]);
      if (conf >= 0) {
        confSum += conf;
        confN++;
      }
      const key = `${c[1]}-${c[2]}-${c[3]}-${c[4]}`;
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key)!.push(word);
      words.push({
        text: word,
        x: Number(c[6]) || 0,
        y: Number(c[7]) || 0,
        w: Number(c[8]) || 1,
        h: Number(c[9]) || 1,
        conf,
      });
    }
    const text = Array.from(lines.values())
      .map((w) => w.join(" "))
      .join("\n");
    const tables = tablesFromWords(words).map((t, i) => ({
      name: `ocr table ${i + 1}`,
      rows: t.rows,
    }));
    return { text, conf: confN ? confSum / confN / 100 : 0, tables };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function rasterPages(file: string, ext: string): Promise<string[]> {
  if (![".tif", ".tiff", ".gif", ".heic", ".heif"].includes(ext)) return [file];
  if (!(await binExists("convert"))) return [file];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-img-"));
  try {
    try {
      await runTool("convert", [file, path.join(tmp, "p.png")], {
        timeout: 90_000,
      });
    } catch {
      if (await binExists("heif-convert"))
        await runTool("heif-convert", [file, path.join(tmp, "p.png")], {
          timeout: 90_000,
        });
      else throw new Error("This image could not be converted for OCR.");
    }
    const pages = fs
      .readdirSync(tmp)
      .filter((f) => f.endsWith(".png"))
      .sort();
    if (pages.length <= 1) {
      const only = pages[0] ? path.join(tmp, pages[0]) : file;
      if (pages.length === 1) {
        const dest = file + ".atlas.png";
        fs.copyFileSync(only, dest);
        fs.rmSync(tmp, { recursive: true, force: true });
        return [dest];
      }
      return [file];
    }
    return pages.map((p) => path.join(tmp, p));
  } catch {
    fs.rmSync(tmp, { recursive: true, force: true });
    return [file];
  }
}

export async function parseImage(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const ext = path.extname(fileName).toLowerCase();
  const warnings: string[] = [];
  const cap = limits().ocrPages;
  let pages: string[] = [];
  try {
    pages = await rasterPages(filePath, ext);
  } catch (e: any) {
    throw new Error(`Could not read this image: ${e?.message || e}`);
  }
  if (pages.length > cap) {
    warnings.push(
      `Only the first ${cap} of ${pages.length} image pages were OCR'd.`,
    );
    pages = pages.slice(0, cap);
  }
  let text = "";
  let conf = 0;
  const tables: IngestTable[] = [];
  try {
    for (const p of pages) {
      const r = await ocrImage(p, warnings);
      text += (text ? "\n\f\n" : "") + r.text;
      conf += r.conf;
      for (const t of r.tables)
        tables.push({
          name: `${path.basename(fileName, ext)} · ${t.name}`,
          rows: t.rows,
        });
    }
  } finally {
    for (const p of pages) if (p !== filePath) fs.rmSync(p, { force: true });
  }
  const avg = pages.length ? conf / pages.length : 0;
  if (avg && avg < 0.6)
    warnings.push(
      `Low OCR confidence (${Math.round(avg * 100)}%). Check the reading below.`,
    );
  if (!text.trim() && !tables.length)
    warnings.push("OCR did not find any text in this image.");
  return {
    kind: "document",
    method: "image-ocr",
    tables,
    text: text.trim(),
    ocrConfidence: avg,
    pageCount: pages.length,
    warnings,
  };
}
