// AI Provider Hub (bring-your-own-key).
// paste key → sanitize → detect provider by prefix (hint only) → user confirms
// if ambiguous → test with the free list-models call → optional 1-token
// generation probe → enrich models from registry → auto-assign best model per
// task → gateway with fallbacks, budgets and usage logging.
// SECURITY: a key is only ever sent to the single provider the user confirmed.
import type { AiConnection, AiTask, AiUsage, DiscoveredModel, TaskAssignment, Workspace } from "@shared/schema";
import { audit, get, getSecret, list, newId, put } from "./db";
import { decryptSecret } from "./crypto";
import { limits } from "./config";
import { assertPublicHttpUrl } from "./security/ssrf";

export type ApiStyle = "openai" | "anthropic" | "google" | "cohere" | "bedrock";

export interface ProviderDef {
  id: string;
  name: string;
  prefixes: string[];
  keyPattern?: RegExp; // shape check for prefix-less keys
  baseUrl: string;
  style: ApiStyle;
  modelsPath: string;
  docs: string;
  needsBaseUrl?: boolean;
  needsRegion?: boolean;
  keyOptional?: boolean;
  noModelList?: boolean; // provider has no list endpoint → registry list + generation probe
  staticModels?: string[];
  region?: string;
}

export const PROVIDERS: ProviderDef[] = [
  { id: "anthropic", name: "Anthropic (Claude)", prefixes: ["sk-ant-"], baseUrl: "https://api.anthropic.com/v1", style: "anthropic", modelsPath: "/models?limit=1000", docs: "https://platform.claude.com/docs/en/api/models/list", region: "US / global" },
  { id: "openrouter", name: "OpenRouter", prefixes: ["sk-or-"], baseUrl: "https://openrouter.ai/api/v1", style: "openai", modelsPath: "/models", docs: "https://openrouter.ai/docs/api_reference/authentication", region: "Global (routes to many providers)" },
  { id: "openai", name: "OpenAI (ChatGPT)", prefixes: ["sk-proj-", "sk-svcacct-", "sk-admin-", "sk-None-", "sk-"], baseUrl: "https://api.openai.com/v1", style: "openai", modelsPath: "/models", docs: "https://developers.openai.com/api/reference/resources/models/methods/list", region: "US (EU data residency on eligible projects)" },
  { id: "deepseek", name: "DeepSeek", prefixes: ["sk-"], keyPattern: /^sk-[a-f0-9]{32}$/, baseUrl: "https://api.deepseek.com", style: "openai", modelsPath: "/models", docs: "https://api-docs.deepseek.com/api/list-models", region: "China" },
  { id: "google", name: "Google Gemini", prefixes: ["AIza"], baseUrl: "https://generativelanguage.googleapis.com/v1beta", style: "google", modelsPath: "/models?pageSize=1000", docs: "https://aistudio.google.com/api-reference/models/list-models", region: "Global (Vertex AI for regional)" },
  { id: "xai", name: "xAI (Grok)", prefixes: ["xai-"], baseUrl: "https://api.x.ai/v1", style: "openai", modelsPath: "/models", docs: "https://docs.x.ai/developers/rest-api-reference/inference/models", region: "US (regional endpoints available)" },
  { id: "groq", name: "Groq", prefixes: ["gsk_"], baseUrl: "https://api.groq.com/openai/v1", style: "openai", modelsPath: "/models", docs: "https://console.groq.com/docs/models", region: "US" },
  { id: "perplexity", name: "Perplexity (Sonar)", prefixes: ["pplx-"], baseUrl: "https://api.perplexity.ai", style: "openai", modelsPath: "", noModelList: true, staticModels: ["sonar-pro", "sonar", "sonar-reasoning-pro"], docs: "https://docs.perplexity.ai", region: "US" },
  { id: "huggingface", name: "Hugging Face Inference", prefixes: ["hf_"], baseUrl: "https://router.huggingface.co/v1", style: "openai", modelsPath: "/models", docs: "https://huggingface.co/docs/inference-providers", region: "Global" },
  { id: "nvidia", name: "NVIDIA NIM", prefixes: ["nvapi-"], baseUrl: "https://integrate.api.nvidia.com/v1", style: "openai", modelsPath: "/models", docs: "https://docs.api.nvidia.com", region: "US" },
  { id: "cerebras", name: "Cerebras", prefixes: ["csk-"], baseUrl: "https://api.cerebras.ai/v1", style: "openai", modelsPath: "/models", docs: "https://inference-docs.cerebras.ai", region: "US" },
  { id: "fireworks", name: "Fireworks AI", prefixes: ["fw_"], baseUrl: "https://api.fireworks.ai/inference/v1", style: "openai", modelsPath: "/models", docs: "https://docs.fireworks.ai", region: "US" },
  { id: "together", name: "Together AI", prefixes: ["tgp_v1_"], baseUrl: "https://api.together.xyz/v1", style: "openai", modelsPath: "/models", docs: "https://docs.together.ai", region: "US" },
  { id: "bedrock", name: "AWS Bedrock (API key)", prefixes: ["ABSK"], baseUrl: "https://bedrock.{region}.amazonaws.com", style: "bedrock", modelsPath: "/foundation-models", needsRegion: true, docs: "https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html", region: "Chosen AWS region" },
  { id: "mistral", name: "Mistral AI", prefixes: [], keyPattern: /^[A-Za-z0-9]{32}$/, baseUrl: "https://api.mistral.ai/v1", style: "openai", modelsPath: "/models", docs: "https://docs.mistral.ai/api/endpoint/models", region: "EU (France)" },
  { id: "cohere", name: "Cohere", prefixes: [], keyPattern: /^[A-Za-z0-9]{40}$/, baseUrl: "https://api.cohere.com", style: "cohere", modelsPath: "/v1/models?page_size=1000", docs: "https://docs.cohere.com/reference/list-models", region: "US / Canada" },
  { id: "custom", name: "OpenAI-compatible (custom URL)", prefixes: [], baseUrl: "", style: "openai", modelsPath: "/models", needsBaseUrl: true, keyOptional: true, docs: "Ollama, LM Studio, vLLM, LiteLLM, Azure AI Foundry, Moonshot, Qwen/DashScope, Zhipu and any /v1/chat/completions server", region: "Wherever you host it" },
];

export const TASKS: { task: AiTask; label: string; needs: string[]; prefer: "quality" | "speed" | "context" }[] = [
  { task: "column_mapping", label: "Column mapping", needs: ["chat"], prefer: "speed" },
  { task: "doc_extraction", label: "Document field extraction", needs: ["chat"], prefer: "context" },
  { task: "nl_query", label: "Ask questions (NL → query)", needs: ["chat"], prefer: "quality" },
  { task: "dashboard_generation", label: "Dashboard generation", needs: ["chat"], prefer: "quality" },
  { task: "insights", label: "Narrative insights", needs: ["chat"], prefer: "quality" },
  { task: "embeddings", label: "Embeddings (semantic search)", needs: ["embeddings"], prefer: "quality" },
];

/** Strip whitespace, quotes, "Bearer ", "export X=" and env-file wrappers people paste by accident. */
export function sanitizeKey(raw: string): string {
  let k = String(raw || "").trim();
  k = k.replace(/^export\s+/i, "").replace(/^[A-Z0-9_]+\s*=\s*/, "");
  k = k.replace(/^Bearer\s+/i, "").replace(/^["'`]+|["'`;,]+$/g, "");
  return k.replace(/\s+/g, "");
}

export function detectProvider(rawKey: string) {
  const key = sanitizeKey(rawKey);
  const cands: { providerId: string; name: string; confidence: number; reason: string }[] = [];
  // Most specific prefix first, so sk-ant- / sk-or- are never mistaken for OpenAI.
  const byLen = PROVIDERS.flatMap((p) => p.prefixes.map((pre) => ({ p, pre }))).sort((a, b) => b.pre.length - a.pre.length);
  const hit = byLen.find(({ pre }) => key.startsWith(pre));
  if (hit) {
    if (hit.pre === "sk-") {
      // Plain sk- is shared by OpenAI legacy keys, DeepSeek and others.
      if (/^sk-[a-f0-9]{32}$/.test(key)) {
        cands.push({ providerId: "deepseek", name: "DeepSeek", confidence: 0.6, reason: "sk- followed by 32 hex characters matches DeepSeek's key shape." });
        cands.push({ providerId: "openai", name: "OpenAI (ChatGPT)", confidence: 0.35, reason: "Legacy OpenAI keys also start with sk-." });
      } else {
        cands.push({ providerId: "openai", name: "OpenAI (ChatGPT)", confidence: 0.75, reason: "Starts with sk-; most likely an OpenAI legacy/user key." });
        cands.push({ providerId: "deepseek", name: "DeepSeek", confidence: 0.15, reason: "DeepSeek and some OpenAI-compatible hosts also use sk-." });
      }
    } else {
      cands.push({ providerId: hit.p.id, name: hit.p.name, confidence: 0.97, reason: `Key starts with "${hit.pre}".` });
    }
  } else {
    for (const p of PROVIDERS) if (p.keyPattern && !p.prefixes.length && p.keyPattern.test(key)) cands.push({ providerId: p.id, name: p.name, confidence: 0.45, reason: `Prefix-less key of ${key.length} characters matches ${p.name}'s usual shape.` });
  }
  cands.push({ providerId: "custom", name: "OpenAI-compatible (custom URL)", confidence: 0.05, reason: "Any self-hosted or other OpenAI-compatible endpoint." });
  const top = cands[0];
  const ambiguous = !top || top.confidence < 0.9;
  const looksInvalid = key.length < 16 || /[^\x21-\x7e]/.test(key);
  return { sanitizedLength: key.length, candidates: cands, ambiguous, looksInvalid };
}

// ---------- Model registry / enrichment ----------

type Meta = { q: number; c: number; s: number; caps?: string[] };
const REGISTRY: [RegExp, Meta][] = [
  [/claude.*opus/, { q: 96, c: 5, s: 45, caps: ["vision", "long_context", "reasoning", "tools"] }],
  [/claude.*sonnet/, { q: 93, c: 3, s: 65, caps: ["vision", "long_context", "reasoning", "tools"] }],
  [/claude.*haiku/, { q: 82, c: 1, s: 90, caps: ["vision", "long_context", "tools"] }],
  [/gpt-5.*nano/, { q: 74, c: 1, s: 95, caps: ["vision", "long_context"] }],
  [/gpt-5.*mini/, { q: 86, c: 2, s: 85, caps: ["vision", "long_context", "reasoning"] }],
  [/gpt-5/, { q: 95, c: 3, s: 60, caps: ["vision", "long_context", "reasoning", "tools"] }],
  [/gpt-4\.1-nano/, { q: 70, c: 1, s: 95, caps: ["long_context"] }],
  [/gpt-4\.1-mini/, { q: 80, c: 1, s: 90, caps: ["vision", "long_context"] }],
  [/gpt-4\.1/, { q: 87, c: 3, s: 70, caps: ["vision", "long_context", "tools"] }],
  [/gpt-4o-mini/, { q: 76, c: 1, s: 90, caps: ["vision"] }],
  [/gpt-4o/, { q: 84, c: 3, s: 75, caps: ["vision", "tools"] }],
  [/^o\d.*mini/, { q: 85, c: 2, s: 50, caps: ["reasoning"] }],
  [/^o\d/, { q: 90, c: 4, s: 35, caps: ["reasoning", "vision"] }],
  [/gpt-oss-120b/, { q: 84, c: 1, s: 90, caps: ["reasoning"] }],
  [/gpt-oss-20b/, { q: 74, c: 1, s: 96, caps: ["reasoning"] }],
  [/gemini.*pro/, { q: 94, c: 3, s: 60, caps: ["vision", "long_context", "reasoning", "tools"] }],
  [/gemini.*flash-lite/, { q: 76, c: 1, s: 96, caps: ["vision", "long_context"] }],
  [/gemini.*flash/, { q: 87, c: 1, s: 90, caps: ["vision", "long_context", "reasoning"] }],
  [/gemma/, { q: 66, c: 1, s: 85, caps: [] }],
  [/grok.*(fast|mini)/, { q: 85, c: 1, s: 90, caps: ["long_context", "reasoning"] }],
  [/grok-4/, { q: 93, c: 4, s: 55, caps: ["vision", "long_context", "reasoning", "tools"] }],
  [/grok-3/, { q: 85, c: 3, s: 65, caps: ["long_context"] }],
  [/grok.*code/, { q: 80, c: 1, s: 90, caps: [] }],
  [/deepseek-(reasoner|r1)/, { q: 89, c: 1, s: 35, caps: ["reasoning", "long_context"] }],
  [/deepseek-(chat|v3)/, { q: 86, c: 1, s: 60, caps: ["long_context", "tools"] }],
  [/(mistral-large|magistral-medium)/, { q: 88, c: 3, s: 60, caps: ["long_context", "tools", "vision"] }],
  [/mistral-medium/, { q: 85, c: 2, s: 70, caps: ["long_context", "tools", "vision"] }],
  [/(mistral-small|ministral|magistral-small)/, { q: 76, c: 1, s: 90, caps: ["tools"] }],
  [/(codestral|devstral)/, { q: 78, c: 1, s: 85, caps: [] }],
  [/pixtral-large/, { q: 84, c: 3, s: 60, caps: ["vision"] }],
  [/command-a/, { q: 86, c: 2, s: 70, caps: ["long_context", "tools"] }],
  [/command-r-plus/, { q: 80, c: 3, s: 60, caps: ["long_context", "tools"] }],
  [/command-r/, { q: 74, c: 1, s: 80, caps: ["long_context", "tools"] }],
  [/llama-?4.*maverick/, { q: 84, c: 1, s: 85, caps: ["vision", "long_context"] }],
  [/llama-?4.*scout/, { q: 78, c: 1, s: 90, caps: ["vision", "long_context"] }],
  [/llama-?3\.[13].*(70b|405b)/, { q: 82, c: 1, s: 80, caps: ["long_context"] }],
  [/llama.*(8b|3b|1b)/, { q: 64, c: 1, s: 98, caps: [] }],
  [/qwen.*(235b|max|480b|coder)/, { q: 87, c: 1, s: 70, caps: ["long_context", "reasoning"] }],
  [/qwen/, { q: 78, c: 1, s: 85, caps: [] }],
  [/(kimi|moonshot)/, { q: 88, c: 1, s: 60, caps: ["long_context", "reasoning"] }],
  [/glm-?4/, { q: 85, c: 1, s: 70, caps: ["long_context", "reasoning"] }],
  [/sonar-reasoning/, { q: 86, c: 3, s: 50, caps: ["reasoning"] }],
  [/sonar-pro/, { q: 85, c: 3, s: 60, caps: ["long_context"] }],
  [/sonar/, { q: 78, c: 1, s: 80, caps: [] }],
];
const EMBED_REGISTRY: [RegExp, number][] = [
  [/text-embedding-3-large/, 90], [/gemini-embedding/, 91], [/embed-v4/, 90], [/embed-(english|multilingual)-v3/, 85], [/text-embedding-3-small/, 82], [/mistral-embed|codestral-embed/, 82], [/titan-embed/, 80], [/text-embedding-004|embedding-001/, 78], [/embed/, 70],
];
// Non-chat models we never route BI tasks to.
const EXCLUDE = /(whisper|tts|dall-e|gpt-image|-image|imagen|veo|sora|moderation|audio|realtime|transcribe|computer-use|davinci|babbage|guard|rerank|aqa|lyria|-live|native-audio|deep-research|search-preview|codex|chatgpt-image|vision-preview|-ocr|robotics)/;

function versionBonus(id: string) {
  const m = id.match(/(\d+)(?:[.-](\d))?(?![\d])/);
  if (!m) return 0;
  const v = parseInt(m[1], 10) + (m[2] ? parseInt(m[2], 10) / 10 : 0);
  return v > 100 ? 0 : Math.min(2, v / 10); // tiny tiebreaker for newer families
}

export function enrichModel(providerId: string, raw: any): DiscoveredModel | null {
  let id: string = raw.id || raw.name || raw.modelId || "";
  if (providerId === "google") id = id.replace(/^models\//, "");
  if (!id) return null;
  const lid = id.toLowerCase();
  const display = raw.display_name || raw.displayName || raw.modelName || raw.name?.replace?.(/^models\//, "") || id;
  // Provider-reported capabilities win over the registry when present.
  const methods: string[] = raw.supportedGenerationMethods || raw.endpoints || [];
  const isEmbed = /embed/.test(lid) || methods.includes("embedContent") || (raw.outputModalities || []).includes?.("EMBEDDING");
  if (isEmbed) {
    const q = EMBED_REGISTRY.find(([re]) => re.test(lid))?.[1] ?? 65;
    return { id, displayName: display, capabilities: ["embeddings"], quality: q, costTier: 1, speed: 90, source: "registry" };
  }
  if (EXCLUDE.test(lid)) return null;
  if (providerId === "openai" && /(^|-)pro($|-)/.test(lid)) return null; // responses-API-only models
  if (providerId === "google" && methods.length && !methods.includes("generateContent")) return null;
  if (providerId === "bedrock" && raw.outputModalities && !raw.outputModalities.includes("TEXT")) return null;
  if (providerId === "cohere" && raw.endpoints && !raw.endpoints.includes("chat")) return null;
  const hit = REGISTRY.find(([re]) => re.test(lid));
  const meta: Meta = hit ? hit[1] : { q: 60, c: 2, s: 70, caps: [] };
  let quality = meta.q + versionBonus(lid);
  if (/(preview|exp|experimental|beta)/.test(lid)) quality -= 3; // reliability penalty
  if (/\d{4}-?\d{2}-?\d{2}|-\d{3,4}$/.test(lid)) quality -= 0.5; // prefer stable aliases over dated snapshots
  const ctx = raw.context_length || raw.inputTokenLimit || raw.max_input_tokens || raw.context_window || raw.max_context_length || undefined;
  const caps = new Set(["chat", "json", ...(meta.caps || [])]);
  if (ctx && ctx >= 100000) caps.add("long_context");
  if (raw.capabilities && typeof raw.capabilities === "object") {
    const c = raw.capabilities;
    if (c.image_input?.supported || c.vision) caps.add("vision");
    if (c.thinking?.supported) caps.add("reasoning");
  }
  let costTier = meta.c;
  const promptPrice = parseFloat(raw.pricing?.prompt);
  if (isFinite(promptPrice) && promptPrice > 0) costTier = promptPrice < 3e-7 ? 1 : promptPrice < 1.5e-6 ? 2 : promptPrice < 4e-6 ? 3 : promptPrice < 1e-5 ? 4 : 5;
  const deprecated = raw.deprecation || raw.deprecated || raw.lifecycle_status === "deprecated" || raw.status === "deprecated" ? true : undefined;
  return { id, displayName: display, capabilities: Array.from(caps), contextWindow: ctx, quality: Math.round(quality * 10) / 10, costTier, speed: meta.s, deprecated, source: hit ? "registry" : "heuristic" };
}

// ---------- HTTP helpers ----------

export function providerDef(id: string) {
  return PROVIDERS.find((p) => p.id === id);
}

function baseFor(p: ProviderDef, conn: { baseUrl?: string; region?: string }) {
  let b = (conn.baseUrl || p.baseUrl).replace(/\/+$/, "");
  if (p.needsRegion) b = b.replace("{region}", conn.region || "us-east-1");
  return b;
}

function authHeaders(p: ProviderDef, key: string): Record<string, string> {
  if (!key) return {};
  if (p.style === "anthropic") return { "x-api-key": key, "anthropic-version": "2023-06-01" };
  if (p.style === "google") return { "x-goog-api-key": key };
  return { Authorization: `Bearer ${key}` };
}

export function explainHttp(status: number, body: string, providerName: string): string {
  const b = body.slice(0, 300);
  if (status === 400 && /api key not valid|invalid api key|API_KEY_INVALID/i.test(body)) return `${providerName} rejected the key as invalid. Copy the full key again.`;
  if (status === 401) return `${providerName} rejected the key (401). It may be mistyped, revoked, or belong to a different provider.`;
  if (status === 403) return `The key is valid but not allowed here (403). Check project/model access, IP allow-lists or regional restrictions.`;
  if (status === 402) return `No credit or billing on this ${providerName} account (402). Add a payment method or credits.`;
  if (status === 404) return `Endpoint not found (404). Wrong provider or base URL?`;
  if (status === 429) return /quota|billing|credit|insufficient/i.test(body) ? `Quota exhausted or no credit on ${providerName} (429).` : `Rate limited by ${providerName} (429). Try again shortly.`;
  if (status >= 500) return `${providerName} returned a server error (${status}). The key was not judged; try again later.`;
  return `${providerName} returned ${status}: ${b}`;
}

async function http(url: string, init: RequestInit, timeoutMs = 20000, hops = 0): Promise<{ status: number; ok: boolean; text: string }> {
  try {
    await assertPublicHttpUrl(url, { allowPrivate: limits().allowPrivateAi });
  } catch (e: any) {
    return { status: 0, ok: false, text: e?.message || "Blocked URL" };
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, redirect: "manual", signal: ctl.signal });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get("location");
      if (!loc || hops >= 3) return { status: r.status, ok: false, text: "The AI server redirected too many times, or to a missing location." };
      return http(new URL(loc, url).href, init, timeoutMs, hops + 1);
    }
    const text = await r.text();
    return { status: r.status, ok: r.ok, text };
  } catch (e: any) {
    return { status: 0, ok: false, text: e?.name === "AbortError" ? `Timed out after ${timeoutMs / 1000}s` : `Network error: ${e?.message || e}` };
  } finally {
    clearTimeout(t);
  }
}

export interface TestResult {
  ok: boolean;
  status: AiConnection["status"];
  message: string;
  models: DiscoveredModel[];
  generationVerified: boolean;
}

export async function testKey(providerId: string, key: string, opts: { baseUrl?: string; region?: string; verifyGeneration?: boolean }): Promise<TestResult> {
  const p = providerDef(providerId);
  if (!p) return { ok: false, status: "invalid", message: "Unknown provider.", models: [], generationVerified: false };
  if (p.needsBaseUrl && !opts.baseUrl) return { ok: false, status: "invalid", message: "This provider needs a base URL, e.g. http://localhost:11434/v1 for Ollama.", models: [], generationVerified: false };
  if (!key && !p.keyOptional) return { ok: false, status: "invalid", message: "Paste an API key first.", models: [], generationVerified: false };
  const base = baseFor(p, opts);
  let models: DiscoveredModel[] = [];
  let message = "";
  if (p.noModelList) {
    models = (p.staticModels || []).map((id) => enrichModel(p.id, { id })).filter(Boolean) as DiscoveredModel[];
    opts.verifyGeneration = true; // the only way to validate this provider's key
  } else {
    const url = base + p.modelsPath;
    const r = await http(url, { headers: authHeaders(p, key) });
    if (!r.ok) {
      const msg = r.status === 0 ? `Could not reach ${p.name}: ${r.text}` : explainHttp(r.status, r.text, p.name);
      return { ok: false, status: r.status === 429 ? "rate_limited" : r.status === 402 ? "no_credit" : "invalid", message: msg, models: [], generationVerified: false };
    }
    let json: any;
    try {
      json = JSON.parse(r.text);
    } catch {
      return { ok: false, status: "invalid", message: `${p.name} answered with something that is not JSON. Check the base URL.`, models: [], generationVerified: false };
    }
    const rawList: any[] = json.data || json.models || json.modelSummaries || (Array.isArray(json) ? json : []);
    models = rawList.map((m) => enrichModel(p.id, m)).filter(Boolean) as DiscoveredModel[];
    // OpenRouter's model list is public, so confirm the key itself.
    if (p.id === "openrouter") {
      const k = await http(base + "/key", { headers: authHeaders(p, key) });
      if (!k.ok) return { ok: false, status: "invalid", message: explainHttp(k.status, k.text, p.name), models: [], generationVerified: false };
    }
    message = `Key valid. ${rawList.length} models listed, ${models.filter((m) => m.capabilities.includes("chat")).length} usable for BI chat tasks${models.some((m) => m.capabilities.includes("embeddings")) ? ", embeddings available" : ", no embedding models"}.`;
  }
  // Dedupe ids
  const seen = new Set<string>();
  models = models.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true))).sort((a, b) => b.quality - a.quality);
  let generationVerified = false;
  if (opts.verifyGeneration) {
    const cheapest = [...models].filter((m) => m.capabilities.includes("chat")).sort((a, b) => a.costTier - b.costTier || b.speed - a.speed)[0];
    if (cheapest) {
      const g = await chatRaw(p, key, opts, cheapest.id, "Reply with OK.", "ping", 5, false);
      if (!g.ok) {
        const status: AiConnection["status"] = /402|credit|billing|quota/i.test(g.error || "") ? "no_credit" : /429/.test(g.error || "") ? "rate_limited" : "invalid";
        return { ok: p.noModelList ? false : true, status: p.noModelList ? status : status === "invalid" ? "active" : status, message: `${message} Generation probe on ${cheapest.id} failed: ${g.error}`.trim(), models: p.noModelList ? [] : models, generationVerified: false };
      }
      generationVerified = true;
      message = `${message || "Key valid."} Generation verified with ${cheapest.id} (${g.inputTokens + g.outputTokens} tokens).`.trim();
    }
  }
  if (!models.length) return { ok: false, status: "invalid", message: "The key works but no usable chat or embedding models were found on this account.", models, generationVerified };
  return { ok: true, status: "active", message, models, generationVerified };
}

// ---------- Chat call per API style ----------

export interface ChatOut {
  ok: boolean;
  text: string;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

async function chatRaw(p: ProviderDef, key: string, conn: { baseUrl?: string; region?: string }, model: string, system: string, user: string, maxTokens: number, json: boolean): Promise<ChatOut> {
  const out = await chatRawOnce(p, key, conn, model, system, user, maxTokens, json);
  // Large output budgets (AI planning asks for 8k) are refused by some older models: retry within their cap.
  if (!out.ok && maxTokens > 4096 && /max[_ ]?(completion[_ ]?)?tokens|maxOutputTokens|output tokens|too large|maximum/i.test(String((out as any).raw || out.error || "")))
    return chatRawOnce(p, key, conn, model, system, user, 4096, json);
  return out;
}

async function chatRawOnce(p: ProviderDef, key: string, conn: { baseUrl?: string; region?: string }, model: string, system: string, user: string, maxTokens: number, json: boolean): Promise<ChatOut> {
  const base = baseFor(p, conn);
  const fail = (s: number, t: string): ChatOut => Object.assign({ ok: false, text: "", inputTokens: 0, outputTokens: 0, error: s === 0 ? t : explainHttp(s, t, p.name) }, { raw: s === 400 ? String(t).slice(0, 2000) : "" }) as ChatOut;
  if (p.style === "anthropic") {
    const r = await http(`${base}/messages`, { method: "POST", headers: { ...authHeaders(p, key), "content-type": "application/json" }, body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }) }, 90000);
    if (!r.ok) return fail(r.status, r.text);
    const j = JSON.parse(r.text);
    return { ok: true, text: (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(""), inputTokens: j.usage?.input_tokens || 0, outputTokens: j.usage?.output_tokens || 0 };
  }
  if (p.style === "google") {
    const r = await http(`${base}/models/${model}:generateContent`, {
      method: "POST",
      headers: { ...authHeaders(p, key), "content-type": "application/json" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: { maxOutputTokens: Math.max(maxTokens, 16), ...(json ? { responseMimeType: "application/json" } : {}) } }),
    }, 90000);
    if (!r.ok) return fail(r.status, r.text);
    const j = JSON.parse(r.text);
    return { ok: true, text: (j.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || "").join(""), inputTokens: j.usageMetadata?.promptTokenCount || 0, outputTokens: j.usageMetadata?.candidatesTokenCount || 0 };
  }
  if (p.style === "cohere") {
    const r = await http(`${base}/v2/chat`, { method: "POST", headers: { ...authHeaders(p, key), "content-type": "application/json" }, body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }], ...(json ? { response_format: { type: "json_object" } } : {}) }) }, 90000);
    if (!r.ok) return fail(r.status, r.text);
    const j = JSON.parse(r.text);
    return { ok: true, text: (j.message?.content || []).map((c: any) => c.text || "").join(""), inputTokens: j.usage?.tokens?.input_tokens || 0, outputTokens: j.usage?.tokens?.output_tokens || 0 };
  }
  if (p.style === "bedrock") {
    const rt = base.replace("bedrock.", "bedrock-runtime.");
    const r = await http(`${rt}/model/${encodeURIComponent(model)}/converse`, { method: "POST", headers: { ...authHeaders(p, key), "content-type": "application/json" }, body: JSON.stringify({ system: [{ text: system }], messages: [{ role: "user", content: [{ text: user }] }], inferenceConfig: { maxTokens } }) }, 90000);
    if (!r.ok) return fail(r.status, r.text);
    const j = JSON.parse(r.text);
    return { ok: true, text: (j.output?.message?.content || []).map((c: any) => c.text || "").join(""), inputTokens: j.usage?.inputTokens || 0, outputTokens: j.usage?.outputTokens || 0 };
  }
  // OpenAI-compatible
  const isOpenAI = p.id === "openai";
  const body: any = { model, messages: [{ role: "system", content: system }, { role: "user", content: user }] };
  if (isOpenAI) body.max_completion_tokens = Math.max(maxTokens, /^(o\d|gpt-5)/.test(model) ? 2000 : maxTokens);
  else body.max_tokens = maxTokens;
  if (json && !["perplexity"].includes(p.id)) body.response_format = { type: "json_object" };
  let r = await http(`${base}/chat/completions`, { method: "POST", headers: { ...authHeaders(p, key), "content-type": "application/json" }, body: JSON.stringify(body) }, 90000);
  if (!r.ok && r.status === 400 && body.response_format && /response_format|json/i.test(r.text)) {
    delete body.response_format; // provider/model without JSON mode → rely on the prompt
    r = await http(`${base}/chat/completions`, { method: "POST", headers: { ...authHeaders(p, key), "content-type": "application/json" }, body: JSON.stringify(body) }, 90000);
  }
  if (!r.ok) return fail(r.status, r.text);
  const j = JSON.parse(r.text);
  return { ok: true, text: j.choices?.[0]?.message?.content || "", inputTokens: j.usage?.prompt_tokens || 0, outputTokens: j.usage?.completion_tokens || 0 };
}

// ---------- Assignment ----------

function scoreModel(m: DiscoveredModel, mode: Workspace["aiMode"], prefer: "quality" | "speed" | "context") {
  let s: number;
  if (mode === "best_quality") s = m.quality * 1 + m.speed * 0.05 - m.costTier * 0.5;
  else if (mode === "lowest_cost") s = (m.quality < 70 ? m.quality - 30 : m.quality * 0.35) + (5 - m.costTier) * 12 + m.speed * 0.1;
  else s = m.quality * 0.7 + m.speed * 0.12 + (5 - m.costTier) * 4;
  if (prefer === "speed") s += m.speed * 0.1;
  if (prefer === "context" && m.capabilities.includes("long_context")) s += 4;
  if (prefer === "quality" && m.capabilities.includes("reasoning")) s += 2;
  if (m.deprecated) s -= 50;
  return Math.round(s * 10) / 10;
}

/** The app-wide AI settings of one user (one place for the key; every project inherits it unless it has its own). */
export const appScopeId = (ownerId?: string) => `app_ai:${ownerId || "local"}`;

/** Where this project's AI connections live: its own when it has any (an override), otherwise the app-wide ones. */
export function aiScope(ws: Workspace): string {
  return list("ai_connection", ws.id).length ? ws.id : appScopeId(ws.ownerId);
}
function scopeWs(ws: Workspace): Workspace {
  const sc = aiScope(ws);
  return sc === ws.id ? ws : ({ ...ws, id: sc, aiMonthlyTokenBudget: ws.aiMonthlyTokenBudget } as Workspace);
}
/** A stand-in workspace record for the app-wide settings, so the same routes and storage serve both. */
export function appWorkspace(ownerId?: string): Workspace {
  return { id: appScopeId(ownerId), ownerId, name: "App-wide AI settings", aiMode: "balanced", aiPolicy: "samples", aiMonthlyTokenBudget: 0 } as unknown as Workspace;
}

export function getAssignments(ws: Workspace): TaskAssignment[] {
  const sc = aiScope(ws);
  return TASKS.map((t) => get<TaskAssignment & { id: string }>("ai_assignment", `asg:${sc}:${t.task}`, sc) || { task: t.task, pinned: false, reason: "No AI provider connected yet. Rule-based fallback is used.", fallbacks: [] });
}

export function autoAssign(ws0: Workspace) {
  const ws = scopeWs(ws0);
  const conns = list<AiConnection>("ai_connection", ws.id).filter((c) => c.status === "active" || c.status === "rate_limited");
  const out: TaskAssignment[] = [];
  for (const t of TASKS) {
    const docId = `asg:${ws.id}:${t.task}`;
    const existing = get<TaskAssignment & { id: string }>("ai_assignment", docId, ws.id);
    const cands = conns
      .flatMap((c) => c.models.filter((m) => t.needs.every((n) => m.capabilities.includes(n))).map((m) => ({ c, m, s: scoreModel(m, ws.aiMode, t.prefer) })))
      .sort((a, b) => b.s - a.s);
    const stillValid = existing?.pinned && conns.some((c) => c.id === existing.connectionId && c.models.some((m) => m.id === existing.modelId && !m.deprecated));
    // Embeddings stay pinned once chosen: changing model invalidates every stored vector.
    const keepEmbedding = t.task === "embeddings" && existing?.modelId && conns.some((c) => c.id === existing.connectionId && c.models.some((m) => m.id === existing.modelId && !m.deprecated));
    let a: TaskAssignment;
    if ((stillValid || keepEmbedding) && existing) {
      a = { ...existing, reason: existing.pinned ? "Pinned by an admin." : "Embedding model kept stable (changing it requires a re-index)." };
    } else if (cands.length) {
      const best = cands[0];
      const fallbacks: TaskAssignment["fallbacks"] = [];
      for (const c of cands.slice(1)) {
        if (fallbacks.length >= 2) break;
        if (c.c.id !== best.c.id || fallbacks.length >= 1 || conns.length === 1) fallbacks.push({ connectionId: c.c.id, modelId: c.m.id });
      }
      a = {
        task: t.task,
        connectionId: best.c.id,
        modelId: best.m.id,
        pinned: false,
        score: best.s,
        reason: `Best ${ws.aiMode.replace("_", " ")} score among ${cands.length} capable models across ${conns.length} connection(s): quality ${best.m.quality}, cost tier ${best.m.costTier}/5, speed ${best.m.speed}.`,
        fallbacks,
      };
      if (existing?.pinned && !stillValid) a.reason = `Pinned model is no longer available; auto-replaced. ${a.reason}`;
    } else {
      a = { task: t.task, pinned: false, reason: t.task === "embeddings" ? "No connected provider offers embedding models (e.g. xAI and Groq don't). Semantic search falls back to keyword matching." : "No capable model connected. Rule-based fallback is used.", fallbacks: [] };
    }
    put("ai_assignment", ws.id, { id: docId, ...a });
    out.push(a);
  }
  return out;
}

export function pinAssignment(ws0: Workspace, task: AiTask, connectionId: string | null, modelId: string | null) {
  const ws = scopeWs(ws0);
  const docId = `asg:${ws.id}:${task}`;
  if (!connectionId || !modelId) {
    const ex = get<any>("ai_assignment", docId, ws.id);
    if (ex) put("ai_assignment", ws.id, { ...ex, pinned: false });
    return autoAssign(ws);
  }
  put("ai_assignment", ws.id, { id: docId, task, connectionId, modelId, pinned: true, reason: "Pinned by an admin.", fallbacks: [] });
  audit(ws.id, "ai.pinned", `${task} → ${modelId}`);
  return autoAssign(ws);
}

// ---------- Gateway ----------

export function monthUsage(wsId: string) {
  const month = new Date().toISOString().slice(0, 7);
  return list<AiUsage>("ai_usage", wsId).filter((u) => u.at.startsWith(month)).reduce((t, u) => t + u.inputTokens + u.outputTokens, 0);
}

export class AiUnavailable extends Error {}

/** Run an AI task through the assigned model, falling back down the chain. */
export async function runTask(ws: Workspace, task: AiTask, system: string, user: string, opts: { json?: boolean; maxTokens?: number } = {}) {
  const asg = getAssignments(ws).find((a) => a.task === task);
  if (!asg?.connectionId || !asg.modelId) throw new AiUnavailable("No AI model assigned to this task.");
  const used = monthUsage(ws.id);
  if (ws.aiMonthlyTokenBudget > 0 && used >= ws.aiMonthlyTokenBudget) throw new AiUnavailable(`Monthly AI token budget reached (${used.toLocaleString()} / ${ws.aiMonthlyTokenBudget.toLocaleString()}).`);
  const sc = aiScope(ws);
  const chain = [{ connectionId: asg.connectionId, modelId: asg.modelId }, ...asg.fallbacks];
  const errors: string[] = [];
  for (const step of chain) {
    const conn = get<AiConnection>("ai_connection", step.connectionId, sc);
    if (!conn) continue;
    const p = providerDef(conn.providerId)!;
    const blob = getSecret(conn.id, sc);
    const key = blob ? decryptSecret(blob, `${sc}:${conn.id}`) : "";
    const t0 = Date.now();
    const r = await chatRaw(p, key, conn, step.modelId, system, user, opts.maxTokens || 1500, !!opts.json);
    put("ai_usage", ws.id, { id: newId("use"), workspaceId: ws.id, at: new Date().toISOString(), task, connectionId: conn.id, modelId: step.modelId, inputTokens: r.inputTokens, outputTokens: r.outputTokens, ok: r.ok, latencyMs: Date.now() - t0, error: r.error } satisfies AiUsage);
    if (r.ok) return { text: r.text, model: step.modelId, provider: conn.providerName };
    errors.push(`${conn.providerName}/${step.modelId}: ${r.error}`);
    if (/\(401\)|invalid/i.test(r.error || "")) {
      conn.status = "invalid";
      conn.lastTestMessage = r.error || "";
      put("ai_connection", sc, conn);
    }
  }
  throw new AiUnavailable(`All models in the fallback chain failed. ${errors.join(" | ")}`);
}

export function parseJsonLoose(text: string): any {
  const t = String(text ?? "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    try {
      return JSON.parse(repairJson(t));
    } catch {
      throw new Error("Model did not return valid JSON.");
    }
  }
}

/**
 * Turn almost-JSON from a model into JSON: strips markdown fences and prose around the outermost
 * object/array, drops comments, trailing and doubled commas, adds missing commas between adjacent
 * values, escapes raw newlines/control characters (and stray inner quotes) inside strings, and closes
 * a reply that was cut off at the token limit (backing off to the last complete element when needed).
 * Returns a string that JSON.parse accepts, or throws.
 */
export function repairJson(text: string): string {
  const t0 = String(text ?? "").replace(/```(?:json|JSON)?/g, "");
  const start = t0.search(/[[{]/);
  if (start < 0) throw new Error("No JSON object in the reply.");
  const t = t0.slice(start);
  let out = "";
  const stack: string[] = [];
  const cuts: { len: number; stack: string[] }[] = [];
  let inStr = false;
  let esc = false;
  let strIsKey = false;
  let afterKey = false;
  let done = false;
  const lastSig = () => {
    for (let i = out.length - 1; i >= 0; i--) if (!/\s/.test(out[i])) return out[i];
    return "";
  };
  for (let i = 0; i < t.length && !done; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) { out += c; esc = false; continue; }
      if (c === "\\") { out += c; esc = true; continue; }
      if (c === '"') {
        const nx = (t.slice(i + 1).match(/^\s*([\s\S])/) || [])[1] || "";
        // A quote that cannot end the string (followed by a letter etc.) is an unescaped inner quote.
        if (nx && !/[,:}\]"/]/.test(nx)) { out += '\\"'; continue; }
        out += c;
        inStr = false;
        if (strIsKey) afterKey = true;
        continue;
      }
      if (c === "\n") out += "\\n";
      else if (c === "\r") out += "\\r";
      else if (c === "\t") out += "\\t";
      else if (c < " ") out += " ";
      else out += c;
      continue;
    }
    if (/\s/.test(c)) { out += c; continue; }
    if (c === "/" && t[i + 1] === "/") { while (i < t.length && t[i] !== "\n") i++; continue; }
    if (c === "/" && t[i + 1] === "*") { const e = t.indexOf("*/", i + 2); i = e < 0 ? t.length : e + 1; continue; }
    if (c === "}" || c === "]") {
      if (!stack.length) break;
      out = out.replace(/[\s,]*$/, "");
      if (out.endsWith(":")) out += "null";
      out += stack.pop();
      afterKey = false;
      if (!stack.length) done = true;
      continue;
    }
    if (c === ",") {
      const ls = lastSig();
      if (ls === "," || ls === "{" || ls === "[" || ls === ":" || !stack.length) continue;
      cuts.push({ len: out.length, stack: [...stack] });
      out += c;
      continue;
    }
    if (c === ":") {
      if (afterKey) { out += c; afterKey = false; }
      continue;
    }
    // the start of a value (or a key)
    if (stack.length) {
      const ls = lastSig();
      if (afterKey) { out += ":"; afterKey = false; }
      else if (ls && !"{[,:".includes(ls)) { cuts.push({ len: out.length, stack: [...stack] }); out += ","; }
    }
    if (c === "{" || c === "[") { stack.push(c === "{" ? "}" : "]"); out += c; continue; }
    if (c === '"') {
      const ls = lastSig();
      strIsKey = stack[stack.length - 1] === "}" && (ls === "{" || ls === ",");
      inStr = true;
      out += c;
      continue;
    }
    if (c === "'") {
      // single-quoted string: rewrite as a double-quoted one
      const e = t.indexOf("'", i + 1);
      const body = t.slice(i + 1, e < 0 ? t.length : e);
      const ls = lastSig();
      strIsKey = stack[stack.length - 1] === "}" && (ls === "{" || ls === ",");
      out += JSON.stringify(body);
      if (strIsKey) afterKey = true;
      i = e < 0 ? t.length : e;
      continue;
    }
    const m = t.slice(i).match(/^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|NaN|Infinity|undefined)/);
    if (m) {
      out += /^(NaN|Infinity|undefined)$/.test(m[1]) ? "null" : m[1];
      i += m[1].length - 1;
      continue;
    }
    // bare word: a key or value the model forgot to quote
    const w = t.slice(i).match(/^[A-Za-z_$][\w$-]*/);
    if (w) {
      const ls = lastSig();
      const isKey = stack[stack.length - 1] === "}" && (ls === "{" || ls === ",");
      out += JSON.stringify(w[0]);
      if (isKey) afterKey = true;
      i += w[0].length - 1;
      continue;
    }
    // anything else outside a string is noise
  }
  if (inStr) { if (esc) out = out.slice(0, -1); out += '"'; }
  const close = (o: string, st: string[]) => {
    o = o.replace(/[\s,]*$/, "");
    if (o.endsWith(":")) o += "null";
    return o + [...st].reverse().join("");
  };
  const tryParse = (s: string) => { try { JSON.parse(s); return true; } catch { return false; } };
  const full = close(out, stack);
  if (tryParse(full)) return full;
  for (let k = cuts.length - 1, n = 0; k >= 0 && n < 200; k--, n++) {
    const s = close(out.slice(0, cuts[k].len), cuts[k].stack);
    if (tryParse(s)) return s;
  }
  throw new Error("The reply could not be repaired into JSON.");
}
