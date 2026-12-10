import fs from "node:fs";
import path from "node:path";

export type FileFormat =
  | "csv"
  | "tsv"
  | "xlsx"
  | "xls"
  | "xlsm"
  | "xlsb"
  | "ods"
  | "pdf"
  | "docx"
  | "doc"
  | "pptx"
  | "ppt"
  | "odt"
  | "odp"
  | "rtf"
  | "html"
  | "mhtml"
  | "xml"
  | "yaml"
  | "json"
  | "ndjson"
  | "parquet"
  | "eml"
  | "msg"
  | "zip"
  | "text"
  | "image"
  | "unknown";

const EXT: Record<string, FileFormat> = {
  ".csv": "csv",
  ".tsv": "tsv",
  ".tab": "tsv",
  ".xlsx": "xlsx",
  ".xls": "xls",
  ".xlsm": "xlsm",
  ".xlsb": "xlsb",
  ".ods": "ods",
  ".pdf": "pdf",
  ".docx": "docx",
  ".doc": "doc",
  ".pptx": "pptx",
  ".ppt": "ppt",
  ".odt": "odt",
  ".odp": "odp",
  ".rtf": "rtf",
  ".html": "html",
  ".htm": "html",
  ".mhtml": "mhtml",
  ".mht": "mhtml",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".json": "json",
  ".ndjson": "ndjson",
  ".jsonl": "ndjson",
  ".parquet": "parquet",
  ".eml": "eml",
  ".msg": "msg",
  ".zip": "zip",
  ".txt": "text",
  ".md": "text",
  ".log": "text",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".tif": "image",
  ".tiff": "image",
  ".bmp": "image",
  ".webp": "image",
  ".gif": "image",
  ".heic": "image",
  ".heif": "image",
};

function zipKind(buf: Buffer): FileFormat | null {
  const head = buf.subarray(0, Math.min(buf.length, 8000)).toString("latin1");
  if (head.includes("word/document")) return "docx";
  if (head.includes("ppt/slides")) return "pptx";
  if (head.includes("xl/workbook") || head.includes("xl/workbook.bin"))
    return head.includes("workbook.bin") ? "xlsb" : "xlsx";
  if (head.includes("application/vnd.oasis.opendocument.text")) return "odt";
  if (head.includes("application/vnd.oasis.opendocument.presentation"))
    return "odp";
  if (head.includes("application/vnd.oasis.opendocument.spreadsheet"))
    return "ods";
  if (head.includes("[Content_Types].xml") && head.includes("spreadsheetml"))
    return "xlsx";
  return null;
}

function oleKind(buf: Buffer): FileFormat | null {
  const head = buf
    .subarray(0, Math.min(buf.length, 262_144))
    .toString("latin1");
  if (head.includes("WordDocument")) return "doc";
  if (head.includes("PowerPoint Document")) return "ppt";
  if (head.includes("__substg1.0_") || head.includes("__properties_version1.0"))
    return "msg";
  if (head.includes("Workbook") || head.includes("Book")) return "xls";
  return null;
}

function textKind(sample: string, ext: FileFormat | undefined): FileFormat {
  const s = sample.replace(/^\uFEFF/, "").trim();
  if (
    ext === "csv" ||
    ext === "tsv" ||
    ext === "yaml" ||
    ext === "html" ||
    ext === "xml" ||
    ext === "json" ||
    ext === "ndjson" ||
    ext === "eml" ||
    ext === "mhtml"
  )
    return ext;
  if (/^\{\\rtf/i.test(s)) return "rtf";
  if (
    /^<\?xml\b/i.test(s) ||
    (/^<[A-Za-z_]/.test(s) &&
      /<\/[A-Za-z_]+>/.test(s.slice(0, 2000)) &&
      !/<html[\s>]/i.test(s))
  )
    return "xml";
  if (/^<!doctype html/i.test(s) || /^<html[\s>]/i.test(s)) return "html";
  if (
    /^multipart\/related/i.test(s) ||
    (/MIME-Version:/i.test(s) && /multipart\/related/i.test(s))
  )
    return "mhtml";
  if (
    /^(From|Return-Path|Received|MIME-Version):/m.test(s) &&
    /^(Subject|From):/m.test(s)
  )
    return "eml";
  if (s.startsWith("{") || s.startsWith("[")) return "json";
  if (ext === "text") return "text";
  return ext || "text";
}

/** Content first, extension second. A renamed file still parses as what it is. */
export function detectFormat(filePath: string, fileName: string): FileFormat {
  const ext = EXT[path.extname(fileName).toLowerCase()];
  let fd: number | null = null;
  try {
    const size = fs.statSync(filePath).size;
    if (!size) return ext || "unknown";
    const buf = Buffer.alloc(Math.min(size, 262_144));
    fd = fs.openSync(filePath, "r");
    fs.readSync(fd, buf, 0, buf.length, 0);
    if (
      buf.length >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
    ) {
      const z = zipKind(buf);
      if (z && ext !== "zip") return z;
      if (z && ext === "zip") return "zip";
      if (
        ext &&
        ["xlsx", "xlsm", "xlsb", "docx", "pptx", "odt", "ods", "odp"].includes(
          ext,
        )
      )
        return ext;
      return "zip";
    }
    if (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0
    )
      return oleKind(buf) || ext || "unknown";
    if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
    if (buf.subarray(0, 4).toString("latin1") === "PAR1") return "parquet";
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    )
      return "image";
    if (buf[0] === 0xff && buf[1] === 0xd8) return "image";
    if (buf.subarray(0, 4).toString("latin1") === "GIF8") return "image";
    if (buf.subarray(0, 2).toString("latin1") === "BM") return "image";
    if (
      (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
    )
      return "image";
    if (
      buf.subarray(0, 4).toString("latin1") === "RIFF" &&
      buf.subarray(8, 12).toString("latin1") === "WEBP"
    )
      return "image";
    if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") {
      const brand = buf.subarray(8, 16).toString("latin1");
      if (/heic|heix|hevc|hevx|heif|mif1|msf1|avif|avis/i.test(brand))
        return "image";
    }
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
      return ext === "csv" ? "csv" : "text";
    const head = buf.subarray(0, Math.min(buf.length, 512));
    let controls = 0;
    for (let i = 0; i < head.length; i++) {
      const b = head[i];
      if (b === 0 || b < 9 || (b > 13 && b < 32)) controls++;
    }
    if (head.length && controls / head.length > 0.3) return "unknown";
    const sample = buf.toString("utf8");
    return textKind(sample, ext);
  } catch {
    return ext || "unknown";
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}
