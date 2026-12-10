import { createContext, useContext } from "react";
import { apiRequest, queryClient, API_BASE } from "./queryClient";
import type { Workspace } from "@shared/schema";

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  try {
    const res = await apiRequest(method, url, body);
    return (await res.json()) as T;
  } catch (e: any) {
    // apiRequest throws "status: body"; surface the server's message.
    const m = String(e?.message || e);
    const i = m.indexOf(": ");
    const raw = i > 0 ? m.slice(i + 2) : m;
    let msg = raw;
    try { msg = JSON.parse(raw).message || raw; } catch { /* plain text */ }
    throw new Error(msg);
  }
}

/** Multipart upload (FormData cannot go through the JSON helper). */
export async function uploadFiles(wsId: string, files: File[]) {
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  const res = await fetch(`${API_BASE}/api/ws/${wsId}/sources`, { method: "POST", body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.message || res.statusText);
  return j;
}

export const apiUrl = (p: string) => `${API_BASE}${p}`;

export const WsContext = createContext<{ ws: Workspace | null; setWsId: (id: string) => void; workspaces: Workspace[] }>({ ws: null, setWsId: () => {}, workspaces: [] });
export const useWs = () => {
  const c = useContext(WsContext);
  return { ...c, wsId: c.ws?.id || "" };
};
/** Query key under the current workspace: ["/api/ws", id, ...parts] → GET /api/ws/:id/parts */
export const wk = (wsId: string, ...parts: string[]) => ["/api/ws", wsId, ...parts];
export const invalidateWs = (wsId: string) => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "/api/ws" && q.queryKey[1] === wsId });
export { queryClient };

/** Multipart POST with files + JSON fields (new project, add documents). */
export async function postFiles<T = any>(url: string, files: File[], fields: Record<string, any> = {}) {
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== "") fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
  const res = await fetch(`${API_BASE}${url}`, { method: "POST", body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.message || res.statusText);
  return j as T;
}

export type ProjectCard = {
  id: string; name: string; title?: string; company?: string; goal?: string; status?: string; summary?: string;
  areas?: string[]; period?: { from: string; to: string }; createdAt: string; updatedAt?: string; progress?: number;
  counts: { documents: number; dashboards: number; risks: number; watch: number };
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (iso?: string) => (iso ? `${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : "");
export const periodLabel = (p?: { from: string; to: string }) => (p ? `${monthLabel(p.from)} – ${monthLabel(p.to)}` : "");
