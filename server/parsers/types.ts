export interface IngestTable {
  name: string;
  rows: Record<string, any>[];
}

export interface IngestStats {
  sourceRows: number;
  summarized: boolean;
  sums: Record<string, number>;
  byMonth: { month: string; rows: number; sums: Record<string, number> }[];
  top: {
    column: string;
    measure: string;
    values: { value: string; total: number; rows: number }[];
  }[];
  correlations: { a: string; b: string; r: number }[];
}

export interface IngestResult {
  kind: "table" | "document";
  method: string;
  tables: IngestTable[];
  text?: string;
  ocrConfidence?: number;
  pageCount?: number;
  warnings: string[];
  stats?: IngestStats;
  /** Attachments or archive members written to temp files for a later pass. */
  sidecars?: { path: string; name: string }[];
}

export interface BoxWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  conf?: number;
}
