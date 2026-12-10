import path from "node:path";
import { detectFormat, type FileFormat } from "../intake/detect";
import { looksDelimited, parseDelimited } from "./delimited";
import { parseImage } from "./image";
import { parseEmail } from "./mail";
import {
  parseHtml,
  parseJson,
  parseMhtml,
  parseText,
  parseXml,
  parseYaml,
} from "./markup";
import {
  parseDocx,
  parseLegacyDoc,
  parseLegacyPpt,
  parseOdf,
  parsePptx,
  parseRtf,
} from "./office";
import { parseParquet } from "./parquet";
import { parsePdf } from "./pdf";
import { parseSpreadsheet } from "./spreadsheet";
import { sniffEncoding } from "../storage/hash";
import type { IngestResult } from "./types";

export type { IngestResult, IngestTable, IngestStats } from "./types";
export { detectFormat };

const SPREADSHEET: FileFormat[] = ["xlsx", "xls", "xlsm", "xlsb", "ods"];

export async function parseFile(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const format = detectFormat(filePath, fileName);
  const ext = path.extname(fileName).toLowerCase();
  try {
    switch (format) {
      case "csv":
      case "tsv":
        return await parseDelimited(
          filePath,
          format === "tsv" && ext !== ".tsv" ? `${fileName}.tsv` : fileName,
        );
      case "text":
        if (
          (ext === ".txt" || ext === ".csv" || ext === "") &&
          looksDelimited(filePath, sniffEncoding(filePath))
        )
          return parseDelimited(filePath, fileName);
        return parseText(filePath, fileName);
      case "xlsx":
      case "xls":
      case "xlsm":
      case "xlsb":
        return parseSpreadsheet(filePath, fileName);
      case "ods":
        try {
          return await parseOdf(filePath, fileName, "ods");
        } catch {
          return parseSpreadsheet(filePath, fileName);
        }
      case "pdf":
        return parsePdf(filePath, fileName);
      case "docx":
        return parseDocx(filePath, fileName);
      case "doc":
        return parseLegacyDoc(filePath, fileName);
      case "pptx":
        return parsePptx(filePath, fileName);
      case "ppt":
        return parseLegacyPpt(filePath, fileName);
      case "odt":
        return parseOdf(filePath, fileName, "odt");
      case "odp":
        return parseOdf(filePath, fileName, "odp");
      case "rtf":
        return parseRtf(filePath, fileName);
      case "html":
        return parseHtml(filePath, fileName);
      case "mhtml":
        return parseMhtml(filePath, fileName);
      case "xml":
        return parseXml(filePath, fileName);
      case "yaml":
        return parseYaml(filePath, fileName);
      case "json":
      case "ndjson":
        return parseJson(filePath, fileName);
      case "parquet":
        return parseParquet(filePath, fileName);
      case "eml":
        return parseEmail(filePath, fileName, "eml");
      case "msg":
        return parseEmail(filePath, fileName, "msg");
      case "image":
        return parseImage(filePath, fileName);
      case "zip":
        throw new Error("ZIP_NEEDS_UNPACK");
      default:
        if (SPREADSHEET.includes(format))
          return parseSpreadsheet(filePath, fileName);
        throw new Error(
          `Could not tell what “${fileName}” is. Atlas reads spreadsheets, CSV, PDF, Word, PowerPoint, email, images, archives and most text formats. If this file is one of those, try saving a fresh copy and upload it again.`,
        );
    }
  } catch (e: any) {
    if (e?.message === "ZIP_NEEDS_UNPACK") throw e;
    const msg = e?.message || String(e);
    if (/corrupt|not a|invalid|end of data|unsupported/i.test(msg))
      throw new Error(
        `Could not read “${fileName}”. The file may be corrupt or incomplete. ${msg}`,
      );
    throw e instanceof Error ? e : new Error(msg);
  }
}
