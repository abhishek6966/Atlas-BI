// Keyword retrieval over document chunks. No local model, so it fits a 512 MB
// instance. When an AI key is configured the caller may rephrase the hits.
import { chunksFor, replaceChunks } from "../db";

const STOP = new Set(
  "a an the of to and or for in on at by from with as is are was were be been being it this that these those you your we our they their not no".split(
    " ",
  ),
);

export function chunkText(text: string, size = 700, overlap = 80): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const out: string[] = [];
  let i = 0;
  while (i < clean.length && out.length < 80) {
    const slice = clean.slice(i, i + size);
    out.push(slice);
    if (i + size >= clean.length) break;
    i += size - overlap;
  }
  return out;
}

export function indexDocument(
  workspaceId: string,
  sourceId: string,
  text: string,
) {
  replaceChunks(workspaceId, sourceId, chunkText(text));
}

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f₹]+/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
}

export interface Hit {
  sourceId: string;
  text: string;
  score: number;
}

export function searchChunks(
  workspaceId: string,
  query: string,
  limit = 5,
): Hit[] {
  const chunks = chunksFor(workspaceId);
  if (!chunks.length) return [];
  const q = tokens(query);
  if (!q.length) return [];
  const df = new Map<string, number>();
  const docs = chunks.map((c) => {
    const tf = new Map<string, number>();
    for (const t of tokens(c.text)) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of Array.from(tf.keys()))
      if (q.includes(t)) df.set(t, (df.get(t) || 0) + 1);
    return { ...c, tf, len: tokens(c.text).length || 1 };
  });
  const n = docs.length;
  const avg = docs.reduce((a, d) => a + d.len, 0) / n;
  const k1 = 1.2;
  const b = 0.75;
  const scored = docs.map((d) => {
    let score = 0;
    for (const t of q) {
      const f = d.tf.get(t) || 0;
      if (!f) continue;
      const idf = Math.log(
        1 + (n - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5),
      );
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / avg))));
    }
    return { sourceId: d.sourceId, text: d.text, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, c) => c.score - a.score)
    .slice(0, limit);
}
