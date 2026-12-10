// Per-browser workspace isolation. A signed cookie is the only identity the
// public app needs, so the in-app screens stay the same. Desktop and local
// dev use one stable owner and skip the gate.
import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { Workspace } from "@shared/schema";
import { limits, LOCAL_OWNER } from "../config";

function secret(): string {
  return (
    process.env.ATLAS_SESSION_SECRET ||
    process.env.ATLAS_MASTER_KEY ||
    "atlas-dev-session"
  );
}

function sign(id: string): string {
  const mac = crypto
    .createHmac("sha256", secret())
    .update(id)
    .digest("base64url");
  return `${id}.${mac}`;
}

export function verifySession(token: string): string | null {
  const i = token.lastIndexOf(".");
  if (i <= 0) return null;
  const id = token.slice(0, i);
  const mac = token.slice(i + 1);
  const expect = crypto
    .createHmac("sha256", secret())
    .update(id)
    .digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (id !== LOCAL_OWNER && !/^own_[a-z0-9]{8,32}$/.test(id)) return null;
  return id;
}

function readCookie(req: Request): string | undefined {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === "atlas_sid") return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function setCookie(req: Request, res: Response, id: string) {
  const secure =
    process.env.ATLAS_COOKIE_SECURE === "1" ||
    req.headers["x-forwarded-proto"] === "https";
  res.appendHeader(
    "Set-Cookie",
    `atlas_sid=${encodeURIComponent(sign(id))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? "; Secure" : ""}`,
  );
}

export function ownerFrom(req: Request, res?: Response): string {
  if (limits().singleUser) {
    if (res && !verifySession(readCookie(req) || ""))
      setCookie(req, res, LOCAL_OWNER);
    return LOCAL_OWNER;
  }
  const current = verifySession(readCookie(req) || "");
  if (current) return current;
  const id = `own_${crypto.randomBytes(9).toString("hex")}`;
  if (res) setCookie(req, res, id);
  return id;
}

export function sessionMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  (req as Request & { ownerId?: string }).ownerId = ownerFrom(req, res);
  next();
}

export function ownerOf(ws: Workspace): string {
  return (ws as Workspace & { ownerId?: string }).ownerId || "";
}

export function canSee(ws: Workspace, ownerId: string): boolean {
  const owner = ownerOf(ws);
  if (limits().singleUser)
    return !owner || owner === LOCAL_OWNER || owner === ownerId;
  return owner === ownerId;
}
