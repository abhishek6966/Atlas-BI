import { SPEND_KINDS } from "../extract/invoice";
import { loadProfiles, type CategoryProfile } from "./profiles";

export interface TextClass {
  key: string;
  label: string;
  domain?: string;
  confidence: number;
  via: "hint" | "text" | "none";
  reasons: string[];
}

function safeRe(pattern: string, flags: string): RegExp | null {
  try {
    return new RegExp(pattern, flags.includes("g") ? flags : flags + "g");
  } catch {
    return null;
  }
}

function scoreOne(
  hay: string,
  hintHay: string,
  p: CategoryProfile,
): { score: number; hits: string[] } {
  let score = 0;
  const hits: string[] = [];
  const cues = p.detection?.cues?.length ? p.detection.cues : p.cues || [];
  const negative = p.detection?.negative?.length
    ? p.detection.negative
    : p.negative || [];
  const keywords = p.detection?.keywords?.length
    ? p.detection.keywords
    : p.keywords || [];
  for (const cue of cues) {
    const re = safeRe(cue.pattern, cue.flags || "i");
    if (!re) continue;
    const found = hay.match(re);
    if (!found) continue;
    const distinct = new Set(found.map((m) => m.toLowerCase())).size;
    score += cue.weight * Math.min(3, distinct);
    if (hits.length < 4) hits.push(cue.note || found[0].toLowerCase());
  }
  for (const neg of negative) {
    const re = safeRe(neg, "i");
    if (re && re.test(hay)) score -= 3;
  }
  let hinted = false;
  for (const k of keywords) {
    if (k && hintHay.toLowerCase().includes(k.toLowerCase())) {
      score += 6;
      hinted = true;
    }
  }
  return {
    score,
    hits: hinted
      ? [`you described it as “${hintHay.trim().slice(0, 80)}”`, ...hits]
      : hits,
  };
}

export function classifyText(input: {
  text?: string;
  hint?: string;
  fileName?: string;
}): TextClass {
  const text = (input.text || "").slice(0, 20_000);
  const hint = input.hint || "";
  const fileName = input.fileName || "";
  const hay = `${hint}\n${fileName}\n${text}`;
  const hintHay = `${hint} ${fileName}`;
  const profiles = loadProfiles().filter((p) => p.family === "text");
  let best: { p: CategoryProfile; score: number; hits: string[] } | null = null;
  let second = 0;
  for (const p of profiles) {
    const s = scoreOne(hay, hintHay, p);
    if (!best || s.score > best.score) {
      second = best?.score || 0;
      best = { p, ...s };
    } else if (s.score > second) second = s.score;
  }
  // Email structure beats a weak keyword inside a forwarded note.
  if (
    /^from:/im.test(text) &&
    /^subject:/im.test(text) &&
    (best?.score || 0) < 8
  ) {
    const email = profiles.find((p) => p.key === "email");
    if (email) best = { p: email, score: 8, hits: ["email headers"] };
  }
  if (!best || best.score < 4) {
    return {
      key: "other",
      label: "Text document",
      domain: "briefing",
      confidence: 0.35,
      via: "none",
      reasons: [
        "No specific document type scored high enough, so a general summary was used",
      ],
    };
  }
  const hinted = best.hits.some((h) => h.startsWith("you described"));
  const confidence = Math.max(0.45, Math.min(0.96, 0.42 + best.score / 18));
  const domain = SPEND_KINDS.includes(best.p.key) ? "expenses" : "briefing";
  const reasons = [
    `Recognised as ${best.p.label.toLowerCase()}${best.hits.length ? ` (${best.hits.slice(0, 3).join(", ")})` : ""}`,
  ];
  if (second > best.score - 2 && second > 0)
    reasons.push(
      "Another type scored close; the stronger set of clues was kept",
    );
  return {
    key: best.p.key,
    label: best.p.label,
    domain,
    confidence: hinted
      ? Math.max(confidence, 0.9)
      : Math.round(confidence * 100) / 100,
    via: hinted ? "hint" : "text",
    reasons,
  };
}

export function questionsFor(key: string): string[] {
  return loadProfiles().find((p) => p.key === key)?.questions || [];
}
