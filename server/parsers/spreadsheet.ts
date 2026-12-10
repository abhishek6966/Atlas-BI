import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { limits } from "../config";
import { maybeUnpivot, normalizeTable } from "./tables";
import type { IngestResult } from "./types";

function fillMerges(sheet: XLSX.WorkSheet, matrix: any[][]) {
  for (const m of sheet["!merges"] || []) {
    const v = matrix[m.s.r]?.[m.s.c];
    if (v == null || v === "") continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (!matrix[r]) matrix[r] = [];
        if (matrix[r][c] == null || matrix[r][c] === "") matrix[r][c] = v;
      }
    }
  }
}

export function parseSpreadsheet(
  filePath: string,
  fileName: string,
): IngestResult {
  const ext = path.extname(fileName).toLowerCase();
  const base = path.basename(fileName, ext) || "workbook";
  const warnings: string[] = [];
  const size = fs.statSync(filePath).size;
  const cap = limits().maxModelRows;
  const opts: XLSX.ParsingOptions = { cellDates: true, dense: true };
  if (size > limits().streamBytes) {
    opts.sheetRows = cap + 25;
    warnings.push(
      `This workbook is large. Only the first ${cap.toLocaleString("en-US")} rows of each sheet were read.`,
    );
  }
  let wb: XLSX.WorkBook;
  try {
    // readFile fails under the ESM loader SheetJS ships; the buffer path is reliable.
    wb = XLSX.read(fs.readFileSync(filePath), opts);
  } catch (e: any) {
    throw new Error(
      `Could not read this spreadsheet (${ext || "unknown"}): ${e?.message || e}`,
    );
  }
  const tables = wb.SheetNames.map((s) => {
    const sheet = wb.Sheets[s];
    const matrix = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: true,
      defval: null,
    }) as any[][];
    fillMerges(sheet, matrix);
    const pivoted = maybeUnpivot(matrix);
    if (pivoted.unpivoted)
      warnings.push(
        `Sheet “${s}” looked like a pivot table and was turned into one row per value.`,
      );
    const rows = normalizeTable(pivoted.rows);
    return { name: wb.SheetNames.length > 1 ? `${base} · ${s}` : base, rows };
  }).filter((t) => {
    if (!t.rows.length) return false;
    // Cover sheets and notes ("Read me", one column of text) are not data tables.
    const cols = Object.keys(t.rows[0] || {}).filter(
      (k) => !/^column_\d+$/.test(k),
    ).length;
    if (wb.SheetNames.length > 1 && (cols < 2 || t.rows.length < 2)) {
      warnings.push(
        `Sheet “${t.name.split(" · ").pop()}” looks like notes, not a table, and was skipped.`,
      );
      return false;
    }
    return true;
  });
  if (!tables.length) warnings.push("Workbook contained no non-empty sheets.");
  const sourceRows = tables.reduce((a, t) => a + t.rows.length, 0);
  return {
    kind: "table",
    method: ext.replace(".", "") || "xlsx",
    tables,
    warnings,
    stats: {
      sourceRows,
      summarized: false,
      sums: {},
      byMonth: [],
      top: [],
      correlations: [],
    },
  };
}
