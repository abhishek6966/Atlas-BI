import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import mammoth from "mammoth";
import { binExists } from "./exec";
import { decodeEntities, htmlTables, normalizeTable } from "./tables";
import type { IngestResult, IngestTable } from "./types";

const run = promisify(execFile);

function locals(xml: string, tag: string): string[] {
  const re = new RegExp(
    `<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`,
    "gi",
  );
  return Array.from(xml.matchAll(re)).map((m) => m[1]);
}

function tableFromXml(
  block: string,
  rowTag: string,
  cellTag: string,
): Record<string, any>[] {
  const rows = locals(block, rowTag).map((r) =>
    locals(r, cellTag).map((c) => decodeEntities(c)),
  );
  return rows.length >= 2 ? normalizeTable(rows) : [];
}

async function readZip(filePath: string): Promise<JSZip> {
  return JSZip.loadAsync(fs.readFileSync(filePath));
}

export async function parseDocx(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const base = path.basename(fileName, path.extname(fileName));
  const buf = fs.readFileSync(filePath);
  const warnings: string[] = [];
  let text = "";
  let html = "";
  try {
    const [raw, rich] = await Promise.all([
      mammoth.extractRawText({ buffer: buf }),
      mammoth.convertToHtml({ buffer: buf }),
    ]);
    text = raw.value || "";
    html = rich.value || "";
  } catch (e: any) {
    throw new Error(`Could not read this Word file: ${e?.message || e}`);
  }
  const tables = htmlTables(html)
    .map((rows, i) => ({ name: `${base} · table ${i + 1}`, rows }))
    .filter((t) => t.rows.length);
  return { kind: "document", method: "docx", tables, text, warnings };
}

export async function parsePptx(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const base = path.basename(fileName, path.extname(fileName));
  const warnings: string[] = [];
  let zip: JSZip;
  try {
    zip = await readZip(filePath);
  } catch (e: any) {
    throw new Error(`Could not open this presentation: ${e?.message || e}`);
  }
  const slides = Object.keys(zip.files)
    .filter((n) => /ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!slides.length)
    throw new Error("This presentation has no slides Atlas could read.");
  const parts: string[] = [];
  const tables: IngestTable[] = [];
  for (const name of slides) {
    const xml = await zip.files[name].async("string");
    const bits = Array.from(xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/gi))
      .map((m) => decodeEntities(m[1]))
      .filter(Boolean);
    parts.push(bits.join(" "));
    let i = 0;
    for (const tbl of xml.match(/<a:tbl[\s\S]*?<\/a:tbl>/gi) || []) {
      const rows = tableFromXml(tbl, "tr", "tc");
      if (rows.length)
        tables.push({
          name: `${base} · slide ${slides.indexOf(name) + 1} table ${++i}`,
          rows,
        });
    }
  }
  return {
    kind: "document",
    method: "pptx",
    tables,
    text: parts.map((p, i) => `Slide ${i + 1}\n${p}`).join("\n\n"),
    pageCount: slides.length,
    warnings,
  };
}

export async function parseOdf(
  filePath: string,
  fileName: string,
  kind: "odt" | "odp" | "ods",
): Promise<IngestResult> {
  const base = path.basename(fileName, path.extname(fileName));
  const warnings: string[] = [];
  const zip = await readZip(filePath);
  const content = zip.file("content.xml");
  if (!content) throw new Error("This OpenDocument file has no content.xml.");
  const xml = await content.async("string");
  if (kind === "ods") {
    const tables: IngestTable[] = [];
    const sheets = xml.match(/<table:table\b[\s\S]*?<\/table:table>/gi) || [];
    sheets.forEach((sheet, i) => {
      const name = sheet.match(/table:name="([^"]+)"/)?.[1] || `Sheet ${i + 1}`;
      const rows = tableFromXml(sheet, "table-row", "table-cell");
      if (rows.length)
        tables.push({
          name: sheets.length > 1 ? `${base} · ${name}` : base,
          rows,
        });
    });
    if (!tables.length)
      warnings.push("Spreadsheet contained no non-empty sheets.");
    return { kind: "table", method: "ods", tables, warnings };
  }
  const paras = (xml.match(/<text:p\b[\s\S]*?<\/text:p>/gi) || [])
    .map((p) => decodeEntities(p))
    .filter(Boolean);
  const tables: IngestTable[] = [];
  (xml.match(/<table:table\b[\s\S]*?<\/table:table>/gi) || []).forEach(
    (sheet, i) => {
      const rows = tableFromXml(sheet, "table-row", "table-cell");
      if (rows.length) tables.push({ name: `${base} · table ${i + 1}`, rows });
    },
  );
  const text = kind === "odp" ? paras.join("\n") : paras.join("\n");
  return { kind: "document", method: kind, tables, text, warnings };
}

export function parseRtf(filePath: string, fileName: string): IngestResult {
  const raw = fs.readFileSync(filePath, "latin1");
  const text = raw
    .replace(/\r\n/g, "\n")
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16)),
    )
    .replace(/\\par[d]?/g, "\n")
    .replace(/\\line/g, "\n")
    .replace(/\\tab/g, "\t")
    .replace(/\\row/g, "\n")
    .replace(/\\cell/g, "\t")
    .replace(/\{\\\*[^{}]*\}/g, "")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  const matrix = text
    .split("\n")
    .map((l) => l.split("\t").map((c) => c.trim()))
    .filter((r) => r.filter(Boolean).length >= 2);
  const tables =
    matrix.length >= 3 && matrix.filter((r) => r.length >= 2).length >= 3
      ? [
          {
            name: `${path.basename(fileName, ".rtf")} · table 1`,
            rows: normalizeTable(matrix),
          },
        ]
      : [];
  return {
    kind: "document",
    method: "rtf",
    tables: tables.filter((t) => t.rows.length),
    text,
    warnings: [],
  };
}

async function sofficeTo(
  filePath: string,
  target: "docx" | "pptx" | "xlsx",
): Promise<string | null> {
  if (!(await binExists("soffice")) && !(await binExists("libreoffice")))
    return null;
  const bin = (await binExists("soffice")) ? "soffice" : "libreoffice";
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-soffice-"));
  try {
    await run(
      bin,
      [
        "--headless",
        "--norestore",
        "--convert-to",
        target,
        "--outdir",
        out,
        filePath,
      ],
      { timeout: 120_000 },
    );
    const produced = fs
      .readdirSync(out)
      .find((f) => f.toLowerCase().endsWith("." + target));
    return produced ? path.join(out, produced) : null;
  } catch {
    fs.rmSync(out, { recursive: true, force: true });
    return null;
  }
}

export async function parseLegacyDoc(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  try {
    const mod = await import("word-extractor");
    const WordExtractor = (mod as any).default || mod;
    const doc = await new WordExtractor().extract(filePath);
    const text = [
      doc.getBody?.(),
      doc.getHeaders?.({ includeFooters: false }),
      doc.getFooters?.(),
    ]
      .filter(Boolean)
      .join("\n");
    if (text && text.replace(/\s/g, "").length > 20)
      return {
        kind: "document",
        method: "doc",
        tables: [],
        text,
        warnings: [],
      };
  } catch {
    /* try LibreOffice */
  }
  const converted = await sofficeTo(filePath, "docx");
  if (!converted)
    throw new Error(
      "Legacy Word .doc could not be read. Install LibreOffice (soffice) or save the file as .docx and upload it again.",
    );
  try {
    return await parseDocx(converted, fileName.replace(/\.doc$/i, ".docx"));
  } finally {
    fs.rmSync(path.dirname(converted), { recursive: true, force: true });
  }
}

export async function parseLegacyPpt(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const converted = await sofficeTo(filePath, "pptx");
  if (!converted)
    throw new Error(
      "Legacy PowerPoint .ppt needs LibreOffice (soffice) on the server, or save the file as .pptx and upload it again.",
    );
  try {
    const r = await parsePptx(converted, fileName.replace(/\.ppt$/i, ".pptx"));
    r.method = "ppt";
    return r;
  } finally {
    fs.rmSync(path.dirname(converted), { recursive: true, force: true });
  }
}
