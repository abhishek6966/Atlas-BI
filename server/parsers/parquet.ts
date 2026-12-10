import path from "node:path";
import { limits } from "../config";
import { cellValue, flatten } from "./tables";
import type { IngestResult } from "./types";

export async function parseParquet(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const base = path.basename(fileName, path.extname(fileName));
  const warnings: string[] = [];
  const cap = limits().maxModelRows;
  try {
    const { asyncBufferFromFile, parquetReadObjects } =
      await import("hyparquet");
    const file = await asyncBufferFromFile(filePath);
    const raw = await parquetReadObjects({ file, rowEnd: cap + 1 });
    let rows = raw.map((r) => {
      const flat = flatten(r);
      for (const [k, v] of Object.entries(flat)) flat[k] = cellValue(v);
      return flat;
    });
    if (raw.length > cap) {
      rows = rows.slice(0, cap);
      warnings.push(
        `Only the first ${cap.toLocaleString("en-US")} rows of this Parquet file were loaded.`,
      );
    }
    return {
      kind: "table",
      method: "parquet",
      tables: rows.length ? [{ name: base, rows }] : [],
      warnings,
      stats: {
        sourceRows: rows.length,
        summarized: raw.length > cap,
        sums: {},
        byMonth: [],
        top: [],
        correlations: [],
      },
    };
  } catch (e: any) {
    throw new Error(`Could not read this Parquet file: ${e?.message || e}`);
  }
}
