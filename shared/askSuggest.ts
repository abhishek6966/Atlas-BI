// Live "Ask a question" suggestions: candidate questions built from the project's real
// columns, metrics and values, ranked against what the user has typed so far.
// Pure functions (no DB, no DOM) so the server, the client and the tests share them.

export interface SuggestMeta {
  metrics: { label: string }[];
  measures: { label: string; rate?: boolean }[];
  dims: { label: string; values: string[]; stageLike?: boolean }[];
  hasTime?: boolean;
}

const uniq = (a: string[]) => {
  const seen = new Set<string>();
  return a.filter((s) => {
    const k = s.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** Every useful question the data can answer, most general first. */
export function buildSuggestions(meta: SuggestMeta, max = 600): string[] {
  const out: string[] = [];
  const dims = meta.dims.slice(0, 12);
  const topDims = dims.slice(0, 5);
  const measures = meta.measures.filter((m) => !m.rate).slice(0, 8);
  const rates = meta.measures.filter((m) => m.rate).slice(0, 4);
  for (const m of meta.metrics.slice(0, 16)) {
    out.push(m.label);
    for (const d of topDims) out.push(`${m.label} by ${d.label}`);
    if (meta.hasTime) out.push(`${m.label} by month`);
  }
  for (const m of measures) {
    out.push(`Total ${m.label}`);
    for (const d of topDims) {
      out.push(`Total ${m.label} by ${d.label}`);
      out.push(`Average ${m.label} by ${d.label}`);
      out.push(`Top 10 ${d.label} by ${m.label}`);
      out.push(`Share of ${m.label} by ${d.label}`);
    }
    if (meta.hasTime) out.push(`${m.label} by month`, `${m.label} by quarter`);
    out.push(`Largest ${m.label}`, `Smallest ${m.label}`);
  }
  for (const r of rates) for (const d of topDims) out.push(`Average ${r.label} by ${d.label}`);
  for (const d of dims) {
    out.push(`Count by ${d.label}`, `How many distinct ${d.label}?`);
    const vals = d.values.slice(0, d.stageLike ? 12 : 6);
    for (const v of vals) {
      out.push(`How many ${v}?`);
      if (measures[0]) out.push(`Total ${measures[0].label} for ${v}`);
    }
    if (vals.length >= 2) out.push(`Compare ${vals[0]} vs ${vals[1]}`);
    if (measures[0]) out.push(`Top 3 ${d.label} share of ${measures[0].label}`);
  }
  return uniq(out).slice(0, max);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%$ ]+/g, " ").replace(/\s+/g, " ").trim();

/** Rank candidates against the typed text: whole-prefix matches first, then every typed word present. */
export function rankSuggestions(cands: string[], typed: string, limit = 8): string[] {
  const t = norm(typed);
  if (!t) return cands.slice(0, limit);
  const words = t.split(" ");
  const last = words[words.length - 1];
  const scored: { s: string; score: number }[] = [];
  for (const c of cands) {
    const n = norm(c);
    if (n === t) continue;
    let score = 0;
    if (n.startsWith(t)) score = 100 - n.length / 100;
    else {
      const cw = n.split(" ");
      const full = words.slice(0, -1).every((w) => cw.some((x) => x === w || x.startsWith(w)));
      const partial = cw.some((x) => x.startsWith(last));
      if (!full || !partial) continue;
      score = 50 - n.length / 100 + (n.includes(t) ? 10 : 0);
    }
    scored.push({ s: c, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.s);
}

/** The text to show greyed after the cursor (Tab accepts it): only when a suggestion continues what was typed. */
export function ghostCompletion(suggestions: string[], typed: string): string {
  if (!typed.trim()) return "";
  const hit = suggestions.find((s) => s.toLowerCase().startsWith(typed.toLowerCase()) && s.length > typed.length);
  return hit ? hit.slice(typed.length) : "";
}
