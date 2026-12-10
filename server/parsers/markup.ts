import fs from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { parse as parseYamlDoc } from "yaml";
import { flatten, htmlTables, normalizeTable } from "./tables";
import type { IngestResult } from "./types";

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h\d|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseHtml(filePath: string, fileName: string): IngestResult {
  const raw = fs.readFileSync(filePath, "utf8");
  const base = path.basename(fileName, path.extname(fileName));
  const tables = htmlTables(raw)
    .map((rows, i) => ({ name: `${base} · table ${i + 1}`, rows }))
    .filter((t) => t.rows.length);
  return {
    kind: "document",
    method: "html",
    tables,
    text: htmlToText(raw),
    warnings: [],
  };
}

function decodeTransfer(body: string, encoding: string): string {
  const enc = encoding.toLowerCase();
  if (enc.includes("base64"))
    return Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8");
  if (enc.includes("quoted-printable")) {
    return body
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-F]{2})/gi, (_, h) =>
        String.fromCharCode(parseInt(h, 16)),
      );
  }
  return body;
}

export function parseMhtml(filePath: string, fileName: string): IngestResult {
  const raw = fs.readFileSync(filePath, "latin1");
  const boundary = raw.match(/boundary="?([^"\r\n;]+)"?/i)?.[1];
  const warnings: string[] = [];
  if (!boundary) return parseHtml(filePath, fileName);
  let html = "";
  const chunks: string[] = [];
  for (const part of raw.split("--" + boundary)) {
    const split = part.split(/\r?\n\r?\n/);
    const head = split[0] || "";
    const body = split.slice(1).join("\n\n");
    const type = head.match(/content-type:\s*([^;\r\n]+)/i)?.[1] || "";
    const enc = head.match(/content-transfer-encoding:\s*(\S+)/i)?.[1] || "";
    if (/html/i.test(type)) html += decodeTransfer(body, enc);
    else if (/plain/i.test(type)) chunks.push(decodeTransfer(body, enc));
  }
  const base = path.basename(fileName, path.extname(fileName));
  const tables = html
    ? htmlTables(html)
        .map((rows, i) => ({ name: `${base} · table ${i + 1}`, rows }))
        .filter((t) => t.rows.length)
    : [];
  const text = [html ? htmlToText(html) : "", chunks.join("\n")]
    .filter(Boolean)
    .join("\n");
  if (!text.trim())
    warnings.push("No HTML or text part was found in this MHTML file.");
  return { kind: "document", method: "mhtml", tables, text, warnings };
}

function asRecords(value: any): Record<string, any>[] | null {
  if (
    Array.isArray(value) &&
    value.length &&
    value.every((v) => v && typeof v === "object" && !Array.isArray(v))
  )
    return value.map((v) => flatten(v));
  return null;
}

function findRecordArray(node: any, depth = 0): Record<string, any>[] | null {
  const direct = asRecords(node);
  if (direct && direct.length >= 1) return direct;
  if (!node || typeof node !== "object" || depth > 4) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findRecordArray(item, depth + 1);
      if (hit && hit.length >= 2) return hit;
    }
    return null;
  }
  let best: Record<string, any>[] | null = null;
  for (const v of Object.values(node)) {
    const hit = findRecordArray(v, depth + 1);
    if (hit && (!best || hit.length > best.length)) best = hit;
  }
  return best;
}

function textOf(node: any, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || node == null) return out;
  if (typeof node === "string" || typeof node === "number") {
    const s = String(node).trim();
    if (s) out.push(s);
    return out;
  }
  if (Array.isArray(node)) {
    for (const v of node) textOf(v, out, depth + 1);
    return out;
  }
  if (typeof node === "object")
    for (const v of Object.values(node)) textOf(v, out, depth + 1);
  return out;
}

export function parseXml(filePath: string, fileName: string): IngestResult {
  const raw = fs.readFileSync(filePath, "utf8");
  const base = path.basename(fileName, path.extname(fileName));
  const warnings: string[] = [];
  let doc: any;
  try {
    doc = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@",
      processEntities: false,
    }).parse(raw);
  } catch (e: any) {
    throw new Error(`Could not read this XML file: ${e?.message || e}`);
  }
  const records = findRecordArray(doc);
  const text = textOf(doc).join("\n");
  if (records && records.length >= 2 && Object.keys(records[0]).length >= 2) {
    return {
      kind: "table",
      method: "xml",
      tables: [{ name: base, rows: records }],
      text,
      warnings,
    };
  }
  return {
    kind: "document",
    method: "xml",
    tables: records ? [{ name: base, rows: records }] : [],
    text,
    warnings,
  };
}

export function parseYaml(filePath: string, fileName: string): IngestResult {
  const raw = fs.readFileSync(filePath, "utf8");
  const base = path.basename(fileName, path.extname(fileName));
  let doc: any;
  try {
    doc = parseYamlDoc(raw);
  } catch (e: any) {
    throw new Error(`Could not read this YAML file: ${e?.message || e}`);
  }
  const records =
    findRecordArray(doc) ||
    (doc && typeof doc === "object" && !Array.isArray(doc) ? null : null);
  if (Array.isArray(doc) && doc.every((v) => v && typeof v === "object")) {
    return {
      kind: "table",
      method: "yaml",
      tables: [{ name: base, rows: doc.map((v) => flatten(v)) }],
      warnings: [],
    };
  }
  if (records && records.length >= 2)
    return {
      kind: "table",
      method: "yaml",
      tables: [{ name: base, rows: records }],
      warnings: [],
    };
  const text = typeof doc === "string" ? doc : textOf(doc).join("\n");
  return {
    kind: "document",
    method: "yaml",
    tables: [],
    text: text || raw.slice(0, 20_000),
    warnings: [],
  };
}

export function parseJson(filePath: string, fileName: string): IngestResult {
  const ext = path.extname(fileName).toLowerCase();
  const base = path.basename(fileName, ext);
  const text = fs.readFileSync(filePath, "utf8");
  const warnings: string[] = [];
  try {
    let data: any;
    if (ext === ".ndjson" || ext === ".jsonl")
      data = text
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
    else {
      data = JSON.parse(text);
      if (!Array.isArray(data)) {
        const arr = Object.values(data).find(
          (v) => Array.isArray(v) && v.length && typeof v[0] === "object",
        );
        data = arr || [data];
      }
    }
    const rows = (data as any[]).map((r) =>
      r && typeof r === "object" ? flatten(r) : { value: r },
    );
    return {
      kind: "table",
      method: ext === ".json" ? "json" : "ndjson",
      tables: [{ name: base, rows }],
      warnings,
    };
  } catch (e: any) {
    throw new Error(`Could not read this JSON file: ${e?.message || e}`);
  }
}

export function parseText(filePath: string, fileName: string): IngestResult {
  const encoding =
    fs.readFileSync(filePath).subarray(0, 2).toString("hex") === "fffe"
      ? "utf16le"
      : "utf8";
  const text = fs.readFileSync(filePath, encoding).replace(/^\uFEFF/, "");
  return {
    kind: "document",
    method: path.extname(fileName).toLowerCase() === ".md" ? "md" : "text",
    tables: [],
    text,
    warnings: [],
  };
}

void normalizeTable;
