import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { limits } from "../config";
import { parseDate, parseNumber } from "../parse";
import { sniffEncoding } from "../storage/hash";
import { cleanHeader, maybeUnpivot, normalizeTable } from "./tables";
import type { IngestResult, IngestStats } from "./types";

export function looksDelimited(
  file: string,
  encoding: BufferEncoding,
): boolean {
  const buf = Buffer.alloc(Math.min(4000, fs.statSync(file).size));
  const fd = fs.openSync(file, "r");
  fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  const head = buf.toString(encoding).split(/\r?\n/).slice(0, 5);
  return (
    head.length >= 2 &&
    head.every((l) => (l.match(/[,;\t|]/g) || []).length >= 2)
  );
}

export function parseDelimited(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const encoding = sniffEncoding(filePath);
  const ext = path.extname(fileName).toLowerCase();
  const base = path.basename(fileName, ext) || "table";
  const method = ext === ".tsv" ? "tsv" : "csv";
  const warnings: string[] = [];
  if (encoding === "latin1")
    warnings.push("File was not valid UTF-8; decoded as Latin-1.");
  const size = fs.statSync(filePath).size;
  if (size <= limits().streamBytes)
    return Promise.resolve(
      parseSmall(filePath, encoding, ext, base, method, warnings),
    );
  return parseLarge(filePath, encoding, ext, base, method, warnings);
}

function parseSmall(
  filePath: string,
  encoding: BufferEncoding,
  ext: string,
  base: string,
  method: string,
  warnings: string[],
): IngestResult {
  const text = fs.readFileSync(filePath, encoding).replace(/^\uFEFF/, "");
  const res = Papa.parse<string[]>(text, {
    skipEmptyLines: true,
    delimiter: ext === ".tsv" ? "\t" : "",
  });
  if (res.errors.length)
    warnings.push(
      `${res.errors.length} row(s) had parse issues (e.g. ${res.errors[0].message}).`,
    );
  const matrix = res.data.map((r) => r.map((c) => (c === "" ? null : c)));
  const pivoted = maybeUnpivot(matrix);
  if (pivoted.unpivoted)
    warnings.push("A pivot-style layout was turned into one row per value.");
  const rows = normalizeTable(pivoted.rows);
  const cap = limits().maxModelRows;
  if (rows.length <= cap) {
    return {
      kind: "table",
      method,
      tables: rows.length ? [{ name: base, rows }] : [],
      warnings,
      stats: {
        sourceRows: rows.length,
        summarized: false,
        sums: {},
        byMonth: [],
        top: [],
        correlations: [],
      },
    };
  }
  warnings.push(
    `${rows.length.toLocaleString("en-US")} rows were totaled by month and category so the analysis stays within memory.`,
  );
  const summed = fold(Object.keys(rows[0] || {}), rows);
  return {
    kind: "table",
    method,
    tables: [{ name: base, rows: summed.rows }],
    warnings,
    stats: summed.stats,
  };
}

function parseLarge(
  filePath: string,
  encoding: BufferEncoding,
  ext: string,
  base: string,
  method: string,
  warnings: string[],
): Promise<IngestResult> {
  warnings.push(
    "Large file: totals include every row. Charts use monthly and category totals instead of loading every row.",
  );
  return new Promise((resolve, reject) => {
    const sample: any[][] = [];
    let decided = false;
    let header: string[] = [];
    let errors = 0;
    const acc = makeAcc();
    const stream = fs
      .createReadStream(filePath, { encoding })
      .on("error", reject);
    Papa.parse(stream, {
      skipEmptyLines: "greedy",
      delimiter: ext === ".tsv" ? "\t" : "",
      step: (res) => {
        if (res.errors?.length) errors++;
        const row = (res.data as any[]).map((c) =>
          c === "" || c == null ? null : c,
        );
        if (!row.some((c) => c != null && String(c).trim() !== "")) return;
        if (!decided) {
          sample.push(row);
          if (sample.length >= 40) {
            const normalized = normalizeTable(sample);
            header = normalized.length
              ? Object.keys(normalized[0])
              : decideHeader(sample);
            configure(acc, header, normalized);
            decided = true;
            for (const rec of normalized) addRecord(acc, rec, header);
          }
          return;
        }
        const rec: Record<string, any> = {};
        header.forEach((h, i) => (rec[h] = row[i] ?? null));
        addRecord(acc, rec, header);
      },
      complete: () => {
        if (errors)
          warnings.push(
            `${errors} row(s) had parse issues and were still included where possible.`,
          );
        if (!decided) {
          const rows = normalizeTable(sample);
          resolve({
            kind: "table",
            method,
            tables: rows.length ? [{ name: base, rows }] : [],
            warnings,
            stats: {
              sourceRows: rows.length,
              summarized: false,
              sums: {},
              byMonth: [],
              top: [],
              correlations: [],
            },
          });
          return;
        }
        const built = finish(acc, header, acc.seeded);
        warnings.push(
          `${built.stats.sourceRows.toLocaleString("en-US")} data rows were totaled.`,
        );
        resolve({
          kind: "table",
          method,
          tables: [{ name: base, rows: built.rows }],
          warnings,
          stats: built.stats,
        });
      },
      error: (err) =>
        reject(new Error(`Could not read this delimited file: ${err.message}`)),
    });
  });
}

function decideHeader(sample: any[][]): string[] {
  const rows = normalizeTable(sample);
  if (rows.length && Object.keys(rows[0]).length) return Object.keys(rows[0]);
  const used = new Set<string>();
  return (sample[0] || []).map((c, i) =>
    cleanHeader(c == null ? "" : String(c), i, used),
  );
}

interface Acc {
  seeded: number;
  dateCol: string;
  catCol: string;
  numCols: string[];
  measure: string;
  knownCats: Set<string>;
  buckets: Map<string, Record<string, any>>;
  sums: Record<string, number>;
  monthMap: Map<string, { rows: number; sums: Record<string, number> }>;
  topMap: Map<string, { total: number; rows: number }>;
  num: Record<string, { sum: number; sumsq: number; n: number }>;
  pair: Map<string, number>;
  ready: boolean;
}

function makeAcc(): Acc {
  return {
    seeded: 0,
    dateCol: "",
    catCol: "",
    numCols: [],
    measure: "",
    knownCats: new Set(),
    buckets: new Map(),
    sums: {},
    monthMap: new Map(),
    topMap: new Map(),
    num: {},
    pair: new Map(),
    ready: false,
  };
}

function configure(
  acc: Acc,
  header: string[],
  sampleRows: Record<string, any>[],
) {
  if (acc.ready) return;
  acc.ready = true;
  const sample = sampleRows.slice(0, 400);
  acc.dateCol =
    header.find(
      (h) =>
        sample.filter((r) => parseDate(r[h])).length >
        Math.max(3, sample.length * 0.6),
    ) || "";
  acc.numCols = header.filter(
    (h) =>
      h !== acc.dateCol &&
      sample.filter((r) => parseNumber(r[h]) != null).length >
        Math.max(3, sample.length * 0.7),
  );
  let best = Infinity;
  for (const h of header) {
    if (h === acc.dateCol || acc.numCols.includes(h)) continue;
    const vals = new Set(sample.map((r) => String(r[h] ?? "")).filter(Boolean));
    if (vals.size >= 2 && vals.size <= 40 && vals.size < best) {
      acc.catCol = h;
      best = vals.size;
    }
  }
  acc.measure = acc.numCols[0] || "";
}

function addRecord(acc: Acc, rec: Record<string, any>, header: string[]) {
  if (!acc.ready) configure(acc, header, [rec]);
  acc.seeded += 1;
  let cat = acc.catCol ? String(rec[acc.catCol] ?? "").trim() : "";
  if (cat) {
    if (!acc.knownCats.has(cat) && acc.knownCats.size >= 40) cat = "Other";
    else acc.knownCats.add(cat);
  }
  const iso = acc.dateCol ? parseDate(rec[acc.dateCol]) : null;
  const month = iso ? iso.slice(0, 7) : "";
  const key = `${month}\t${cat}`;
  let row = acc.buckets.get(key);
  if (!row) {
    row = { _records: 0 };
    if (acc.dateCol) row[acc.dateCol] = month ? `${month}-01` : null;
    if (acc.catCol) row[acc.catCol] = cat || null;
    for (const n of acc.numCols) row[n] = 0;
    acc.buckets.set(key, row);
  }
  row._records += 1;
  const nums: Record<string, number> = {};
  for (const n of acc.numCols) {
    const v = parseNumber(rec[n]);
    if (v == null) continue;
    row[n] = (row[n] || 0) + v;
    acc.sums[n] = (acc.sums[n] || 0) + v;
    nums[n] = v;
    const a = acc.num[n] || { sum: 0, sumsq: 0, n: 0 };
    a.sum += v;
    a.sumsq += v * v;
    a.n += 1;
    acc.num[n] = a;
  }
  const names = Object.keys(nums);
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const k = `${names[i]}\t${names[j]}`;
      acc.pair.set(k, (acc.pair.get(k) || 0) + nums[names[i]] * nums[names[j]]);
    }
  }
  if (month) {
    const m = acc.monthMap.get(month) || { rows: 0, sums: {} };
    m.rows += 1;
    for (const [n, v] of Object.entries(nums)) m.sums[n] = (m.sums[n] || 0) + v;
    acc.monthMap.set(month, m);
  }
  if (cat && acc.measure && nums[acc.measure] != null) {
    const t = acc.topMap.get(cat) || { total: 0, rows: 0 };
    t.total += nums[acc.measure];
    t.rows += 1;
    acc.topMap.set(cat, t);
  }
}

function finish(
  acc: Acc,
  header: string[],
  sourceRows: number,
): { rows: Record<string, any>[]; stats: IngestStats } {
  const correlations: IngestStats["correlations"] = [];
  for (const [k, sumxy] of Array.from(acc.pair.entries())) {
    const [a, b] = k.split("\t");
    const A = acc.num[a];
    const B = acc.num[b];
    if (!A || !B || A.n < 8) continue;
    const n = Math.min(A.n, B.n);
    const den = Math.sqrt(
      (n * A.sumsq - A.sum * A.sum) * (n * B.sumsq - B.sum * B.sum),
    );
    if (!den) continue;
    const r = (n * sumxy - A.sum * B.sum) / den;
    if (Number.isFinite(r))
      correlations.push({ a, b, r: Math.round(r * 1000) / 1000 });
  }
  correlations.sort((x, y) => Math.abs(y.r) - Math.abs(x.r));
  return {
    rows: Array.from(acc.buckets.values()),
    stats: {
      sourceRows,
      summarized: true,
      sums: acc.sums,
      byMonth: Array.from(acc.monthMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({ month, rows: v.rows, sums: v.sums })),
      top:
        acc.catCol && acc.measure
          ? [
              {
                column: acc.catCol,
                measure: acc.measure,
                values: Array.from(acc.topMap.entries())
                  .map(([value, v]) => ({
                    value,
                    total: v.total,
                    rows: v.rows,
                  }))
                  .sort((a, b) => b.total - a.total)
                  .slice(0, 15),
              },
            ]
          : [],
      correlations: correlations.slice(0, 6),
    },
  };
}

function fold(header: string[], rows: Record<string, any>[]) {
  const acc = makeAcc();
  for (const r of rows) addRecord(acc, r, header);
  return finish(acc, header, rows.length);
}
