import { parseDate, parseNumber } from "../parse";
import type { BoxWord, IngestStats, IngestTable } from "./types";

export function cleanHeader(h: string, i: number, used: Set<string>): string {
  const n =
    String(h ?? "")
      .replace(/^\uFEFF/, "")
      .replace(/\s+/g, " ")
      .trim() || `column_${i + 1}`;
  let k = n;
  let j = 2;
  while (used.has(k)) k = `${n}_${j++}`;
  used.add(k);
  return k;
}

export function cellValue(v: any): any {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v.toString();
  }
  return v ?? null;
}

/**
 * The heading row: the first row near the top that is mostly text and about as wide as the
 * data under it. Titles, export notes and blank lines above the table are skipped.
 */
export function headerIndex(raw: any[][]): number {
  const filledOf = (r: any[] | undefined) =>
    (r || []).filter((c) => c != null && String(c).trim() !== "").length;
  const top = raw.slice(0, 40);
  const width = Math.max(0, ...top.map(filledOf));
  for (let i = 0; i < Math.min(30, raw.length); i++) {
    const r = raw[i] || [];
    const filled = filledOf(r);
    const texty = r.filter(
      (c) => typeof c === "string" && c.trim() && isNaN(Number(c)),
    ).length;
    if (filled < 2 || texty / Math.max(filled, 1) < 0.5) continue;
    // A title or note row is much narrower than the table.
    if (width >= 4 && filled < Math.max(2, Math.ceil(width * 0.5))) continue;
    return i;
  }
  return 0;
}

export function normalizeTable(raw: any[][]): Record<string, any>[] {
  if (!raw.length) return [];
  const h = headerIndex(raw);
  const used = new Set<string>();
  const header = (raw[h] || []).map((c, i) =>
    cleanHeader(c == null ? "" : String(c), i, used),
  );
  const out: Record<string, any>[] = [];
  for (const r of raw.slice(h + 1)) {
    if (
      !r ||
      r.every(
        (c) =>
          c == null || String(c).trim?.() === "" || String(c).trim() === "",
      )
    )
      continue;
    const o: Record<string, any> = {};
    header.forEach((k, i) => {
      if (!k) return;
      o[k] = cellValue(r[i]);
    });
    out.push(o);
  }
  return out;
}

/** Year-by-column or month-by-column matrices become one row per value. */
export function maybeUnpivot(raw: any[][]): {
  rows: any[][];
  unpivoted: boolean;
} {
  if (raw.length < 3) return { rows: raw, unpivoted: false };
  const h = headerIndex(raw);
  const header = raw[h] || [];
  if (header.length < 4) return { rows: raw, unpivoted: false };
  const rest = header.slice(1);
  const dateish = rest.filter(
    (c) =>
      c != null &&
      (parseDate(c) ||
        /^\d{4}$/.test(String(c).trim()) ||
        /^[A-Za-z]{3,9}[-/\s]\d{2,4}$/.test(String(c).trim())),
  ).length;
  if (dateish < 3 || dateish < rest.length * 0.7)
    return { rows: raw, unpivoted: false };
  const body = raw
    .slice(h + 1)
    .filter((r) => r && r.some((c) => c != null && String(c).trim() !== ""));
  let numeric = 0;
  let seen = 0;
  for (const r of body.slice(0, 30)) {
    for (let c = 1; c < header.length; c++) {
      if (r[c] == null || String(r[c]).trim() === "") continue;
      seen++;
      if (parseNumber(r[c]) != null) numeric++;
    }
  }
  if (!seen || numeric / seen < 0.7) return { rows: raw, unpivoted: false };
  const label = String(header[0] || "item");
  const long: any[][] = [[label, "period", "value"]];
  for (const r of body) {
    if (r[0] == null || String(r[0]).trim() === "") continue;
    for (let c = 1; c < header.length; c++) {
      if (r[c] == null || String(r[c]).trim() === "") continue;
      long.push([r[0], header[c], r[c]]);
    }
  }
  return { rows: long, unpivoted: true };
}

export function flatten(
  obj: any,
  prefix = "",
  out: Record<string, any> = {},
  depth = 0,
): Record<string, any> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date) &&
      depth < 2
    )
      flatten(v, key, out, depth + 1);
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : cellValue(v);
  }
  return out;
}

export function htmlTables(html: string): Record<string, any>[][] {
  const tables: Record<string, any>[][] = [];
  for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
    const rows: string[][] = [];
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const cells = (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map((c) =>
        c
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&nbsp;/g, " ")
          .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
          .replace(/\s+/g, " ")
          .trim(),
      );
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length >= 2) tables.push(normalizeTable(rows));
  }
  return tables;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCharCode(parseInt(n, 16)),
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Rebuild tables from word boxes (PDF bbox or OCR TSV). */
export function tablesFromWords(words: BoxWord[]): IngestTable[] {
  const usable = words.filter((w) => w.text && w.text.trim());
  if (usable.length < 4) return [];
  const heights = usable
    .map((w) => w.h)
    .filter((h) => h > 0)
    .sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 10;
  const yTol = Math.max(2, medH * 0.55);
  const sorted = [...usable].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: BoxWord[][] = [];
  for (const w of sorted) {
    const line = lines.find((l) => Math.abs(l[0].y - w.y) <= yTol);
    if (line) line.push(w);
    else lines.push([w]);
  }
  const cells = lines.map((line) => {
    line.sort((a, b) => a.x - b.x);
    const out: string[] = [];
    let cur = "";
    let prev: BoxWord | null = null;
    for (const w of line) {
      if (!prev) {
        cur = w.text;
        prev = w;
        continue;
      }
      const gap = w.x - (prev.x + prev.w);
      if (gap > Math.max(14, medH * 1.3)) {
        if (cur.trim()) out.push(cur.trim());
        cur = w.text;
      } else cur += (cur.endsWith("-") ? "" : " ") + w.text;
      prev = w;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  });
  const tables: IngestTable[] = [];
  let run: string[][] = [];
  const flush = () => {
    if (run.length >= 3 && run[0].length >= 2) {
      const rows = normalizeTable(run);
      if (rows.length >= 2)
        tables.push({ name: `table ${tables.length + 1}`, rows });
    }
    run = [];
  };
  for (const row of cells) {
    if (row.length < 2) {
      flush();
      continue;
    }
    if (run.length && Math.abs(row.length - run[0].length) > 1) flush();
    run.push(row);
  }
  flush();
  return tables;
}

export function wordsFromBboxXml(xml: string): BoxWord[][] {
  const pages = xml.split(/<page\b/i).slice(1);
  return pages.map((page) => {
    const words: BoxWord[] = [];
    const re = /<word\b([^>]*)>([^<]*)<\/word>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(page))) {
      const attrs = m[1];
      const num = (k: string) =>
        Number(attrs.match(new RegExp(`\\b${k}="([\\d.]+)"`, "i"))?.[1] || 0);
      const text = decodeEntities(m[2]);
      if (!text) continue;
      const x = num("xMin");
      const y = num("yMin");
      words.push({
        text,
        x,
        y,
        w: Math.max(1, num("xMax") - x),
        h: Math.max(1, num("yMax") - y),
      });
    }
    return words;
  });
}

/** Exact-enough aggregates so a huge table still yields true totals. */
export function summarizeRecords(
  header: string[],
  records: Record<string, any>[],
  sourceRows: number,
): { rows: Record<string, any>[]; stats: IngestStats } {
  const sample = records.slice(0, 800);
  const dateCols = header.filter(
    (h) =>
      sample.filter(
        (r) => r[h] != null && String(r[h]).trim() && parseDate(r[h]),
      ).length >
      sample.length * 0.6,
  );
  const numCols = header.filter(
    (h) =>
      sample.filter((r) => parseNumber(r[h]) != null).length >
      sample.length * 0.7,
  );
  const dateCol = dateCols[0];
  let catCol = "";
  let catCard = Infinity;
  for (const h of header) {
    if (h === dateCol || numCols.includes(h)) continue;
    const vals = new Set(sample.map((r) => String(r[h] ?? "")).filter(Boolean));
    if (vals.size >= 2 && vals.size <= 40 && vals.size < catCard) {
      catCol = h;
      catCard = vals.size;
    }
  }
  const knownCats = new Set<string>();
  const buckets = new Map<string, { row: Record<string, any>; n: number }>();
  const sums: Record<string, number> = {};
  const monthMap = new Map<
    string,
    { rows: number; sums: Record<string, number> }
  >();
  const topMap = new Map<string, { total: number; rows: number }>();
  const measure = numCols[0] || "";
  const acc: Record<string, { sum: number; sumsq: number; n: number }> = {};
  const pair = new Map<string, number>();
  for (const rec of records) {
    let cat = catCol ? String(rec[catCol] ?? "").trim() : "";
    if (cat) {
      if (!knownCats.has(cat) && knownCats.size >= 40) cat = "Other";
      else knownCats.add(cat);
    }
    const iso = dateCol ? parseDate(rec[dateCol]) : null;
    const month = iso ? iso.slice(0, 7) : "";
    const key = `${month}\t${cat}`;
    let b = buckets.get(key);
    if (!b) {
      const row: Record<string, any> = { _records: 0 };
      if (dateCol) row[dateCol] = month ? `${month}-01` : null;
      if (catCol) row[catCol] = cat || null;
      for (const n of numCols) row[n] = 0;
      b = { row, n: 0 };
      buckets.set(key, b);
    }
    b.n += 1;
    b.row._records = b.n;
    const nums: Record<string, number> = {};
    for (const n of numCols) {
      const v = parseNumber(rec[n]);
      if (v == null) continue;
      b.row[n] = (b.row[n] || 0) + v;
      sums[n] = (sums[n] || 0) + v;
      nums[n] = v;
      const a = acc[n] || { sum: 0, sumsq: 0, n: 0 };
      a.sum += v;
      a.sumsq += v * v;
      a.n += 1;
      acc[n] = a;
    }
    const names = Object.keys(nums);
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) {
        const k = `${names[i]}\t${names[j]}`;
        pair.set(k, (pair.get(k) || 0) + nums[names[i]] * nums[names[j]]);
      }
    if (month) {
      const m = monthMap.get(month) || { rows: 0, sums: {} };
      m.rows += 1;
      for (const [n, v] of Object.entries(nums))
        m.sums[n] = (m.sums[n] || 0) + v;
      monthMap.set(month, m);
    }
    if (cat && measure && nums[measure] != null) {
      const t = topMap.get(cat) || { total: 0, rows: 0 };
      t.total += nums[measure];
      t.rows += 1;
      topMap.set(cat, t);
    }
  }
  const correlations: IngestStats["correlations"] = [];
  for (const [k, sumxy] of Array.from(pair.entries())) {
    const [a, b] = k.split("\t");
    const A = acc[a];
    const B = acc[b];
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
  const rows = Array.from(buckets.values()).map((b) => b.row);
  const top =
    catCol && measure
      ? [
          {
            column: catCol,
            measure,
            values: Array.from(topMap.entries())
              .map(([value, v]) => ({ value, total: v.total, rows: v.rows }))
              .sort((a, b) => b.total - a.total)
              .slice(0, 15),
          },
        ]
      : [];
  return {
    rows,
    stats: {
      sourceRows,
      summarized: true,
      sums,
      byMonth: Array.from(monthMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({ month, rows: v.rows, sums: v.sums })),
      top,
      correlations: correlations.slice(0, 6),
    },
  };
}
