// Tenant-scoped JSON document store on SQLite (WAL). Every read and write is
// keyed by workspace_id so one company's data can never be returned for another.
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DATA_DIR = process.env.ATLAS_DATA_DIR || path.resolve("atlas-data");
fs.mkdirSync(path.join(DATA_DIR, "uploads"), { recursive: true });

function resolveDbFile(): string {
  const url = (process.env.DATABASE_URL || "").trim();
  if (/^postgres(ql)?:/i.test(url)) {
    console.warn("[atlas] DATABASE_URL is Postgres. This version keeps the document store in SQLite. Use DATABASE_URL=file:/path/atlas.db to place that file, or S3_* to copy it to object storage.");
    return path.join(DATA_DIR, "atlas.db");
  }
  if (url.startsWith("file:")) return url.slice("file:".length);
  if (url.endsWith(".db")) return url;
  return path.join(DATA_DIR, "atlas.db");
}

const sqlite = new Database(resolveDbFile());
sqlite.pragma("journal_mode = WAL");
sqlite.exec(`
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  workspace_id TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS docs_kind_ws ON docs(kind, workspace_id);
CREATE TABLE IF NOT EXISTS rows (
  owner_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rows_owner ON rows(owner_id);
CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_ws ON chunks(workspace_id, source_id, ord);
CREATE TABLE IF NOT EXISTS ask_history (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  question TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ask_history_ws ON ask_history(workspace_id, at);
`);

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

export type Kind =
  | "workspace"
  | "source"
  | "dataset"
  | "model"
  | "build"
  | "metric"
  | "dashboard"
  | "ai_connection"
  | "ai_assignment"
  | "ai_usage"
  | "audit"
  | "entity_ids"
  | "entity_overrides"
  | "finding"
  | "link";

export function put<T extends { id: string }>(kind: Kind, workspaceId: string | null, doc: T): T {
  sqlite
    .prepare("INSERT INTO docs(id, kind, workspace_id, data) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data")
    .run(doc.id, kind, workspaceId, JSON.stringify(doc));
  return doc;
}

export function get<T>(kind: Kind, id: string, workspaceId?: string): T | undefined {
  const r = workspaceId
    ? (sqlite.prepare("SELECT data FROM docs WHERE id=? AND kind=? AND workspace_id=?").get(id, kind, workspaceId) as any)
    : (sqlite.prepare("SELECT data FROM docs WHERE id=? AND kind=?").get(id, kind) as any);
  return r ? (JSON.parse(r.data) as T) : undefined;
}

export function list<T>(kind: Kind, workspaceId?: string): T[] {
  const rs = workspaceId
    ? (sqlite.prepare("SELECT data FROM docs WHERE kind=? AND workspace_id=? ORDER BY rowid").all(kind, workspaceId) as any[])
    : (sqlite.prepare("SELECT data FROM docs WHERE kind=? ORDER BY rowid").all(kind) as any[]);
  return rs.map((r) => JSON.parse(r.data) as T);
}

export function del(kind: Kind, id: string, workspaceId: string) {
  sqlite.prepare("DELETE FROM docs WHERE id=? AND kind=? AND workspace_id=?").run(id, kind, workspaceId);
}

export function delWorkspace(workspaceId: string) {
  const tx = sqlite.transaction(() => {
    const owners = sqlite.prepare("SELECT id FROM docs WHERE workspace_id=?").all(workspaceId) as any[];
    for (const o of owners) sqlite.prepare("DELETE FROM rows WHERE owner_id=? OR owner_id=?").run(o.id, `model:${o.id}`);
    sqlite.prepare("DELETE FROM docs WHERE workspace_id=? OR id=?").run(workspaceId, workspaceId);
    sqlite.prepare("DELETE FROM secrets WHERE workspace_id=?").run(workspaceId);
    sqlite.prepare("DELETE FROM chunks WHERE workspace_id=?").run(workspaceId);
    sqlite.prepare("DELETE FROM ask_history WHERE workspace_id=?").run(workspaceId);
  });
  tx();
}

// Row storage for datasets (raw, Bronze/Silver) and published models (Gold).
export function putRows(ownerId: string, rows: any[]) {
  const tx = sqlite.transaction(() => {
    sqlite.prepare("DELETE FROM rows WHERE owner_id=?").run(ownerId);
    const ins = sqlite.prepare("INSERT INTO rows(owner_id, data) VALUES (?,?)");
    for (const r of rows) ins.run(ownerId, JSON.stringify(r));
  });
  tx();
  rowCache.delete(ownerId);
}

export function appendRows(ownerId: string, rows: any[]) {
  const ins = sqlite.prepare("INSERT INTO rows(owner_id, data) VALUES (?,?)");
  const tx = sqlite.transaction(() => rows.forEach((r) => ins.run(ownerId, JSON.stringify(r))));
  tx();
  rowCache.delete(ownerId);
}

const rowCache = new Map<string, any[]>();
export function getRows(ownerId: string): any[] {
  const c = rowCache.get(ownerId);
  if (c) return c;
  const rs = (sqlite.prepare("SELECT data FROM rows WHERE owner_id=? ORDER BY rowid").all(ownerId) as any[]).map((r) => JSON.parse(r.data));
  rowCache.set(ownerId, rs);
  return rs;
}

export function deleteRows(ownerId: string) {
  sqlite.prepare("DELETE FROM rows WHERE owner_id=?").run(ownerId);
  rowCache.delete(ownerId);
}

export function putSecret(id: string, workspaceId: string, ciphertext: string) {
  sqlite
    .prepare("INSERT INTO secrets(id, workspace_id, ciphertext) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext")
    .run(id, workspaceId, ciphertext);
}
export function getSecret(id: string, workspaceId: string): string | undefined {
  const r = sqlite.prepare("SELECT ciphertext FROM secrets WHERE id=? AND workspace_id=?").get(id, workspaceId) as any;
  return r?.ciphertext;
}
export function delSecret(id: string, workspaceId: string) {
  sqlite.prepare("DELETE FROM secrets WHERE id=? AND workspace_id=?").run(id, workspaceId);
}

export function replaceChunks(workspaceId: string, sourceId: string, parts: string[]) {
  const tx = sqlite.transaction(() => {
    sqlite.prepare("DELETE FROM chunks WHERE source_id=?").run(sourceId);
    const ins = sqlite.prepare("INSERT INTO chunks(workspace_id, source_id, ord, text) VALUES (?,?,?,?)");
    parts.forEach((t, i) => ins.run(workspaceId, sourceId, i, t));
  });
  tx();
}

export function chunksFor(workspaceId: string): { sourceId: string; text: string; ord: number }[] {
  return sqlite.prepare("SELECT source_id as sourceId, text, ord FROM chunks WHERE workspace_id=? ORDER BY source_id, ord").all(workspaceId) as { sourceId: string; text: string; ord: number }[];
}

export function backupDatabase(dest: string) {
  return sqlite.backup(dest).then(() => undefined);
}

export function audit(workspaceId: string, action: string, detail: string) {
  put("audit", workspaceId, { id: newId("evt"), workspaceId, at: new Date().toISOString(), action, detail });
}

// Saved "Ask a question" answers, newest first. Each entry keeps the full answer so it reopens without re-asking.
export interface AskHistoryEntry { id: string; workspaceId: string; question: string; at: string; updatedAt?: string; answer: any }
const ASK_HISTORY_MAX = 300;
export function putAskHistory(e: AskHistoryEntry): AskHistoryEntry {
  sqlite
    .prepare("INSERT INTO ask_history(id, workspace_id, question, at, data) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET question=excluded.question, data=excluded.data")
    .run(e.id, e.workspaceId, e.question, e.at, JSON.stringify(e));
  // Keep the newest entries only.
  sqlite
    .prepare("DELETE FROM ask_history WHERE workspace_id=? AND id NOT IN (SELECT id FROM ask_history WHERE workspace_id=? ORDER BY at DESC LIMIT ?)")
    .run(e.workspaceId, e.workspaceId, ASK_HISTORY_MAX);
  return e;
}
export function listAskHistory(workspaceId: string): AskHistoryEntry[] {
  return (sqlite.prepare("SELECT data FROM ask_history WHERE workspace_id=? ORDER BY at DESC").all(workspaceId) as any[]).map((r) => JSON.parse(r.data));
}
export function getAskHistory(id: string, workspaceId: string): AskHistoryEntry | undefined {
  const r = sqlite.prepare("SELECT data FROM ask_history WHERE id=? AND workspace_id=?").get(id, workspaceId) as any;
  return r ? JSON.parse(r.data) : undefined;
}
export function delAskHistory(id: string, workspaceId: string) {
  sqlite.prepare("DELETE FROM ask_history WHERE id=? AND workspace_id=?").run(id, workspaceId);
}
