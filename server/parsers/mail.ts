import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { simpleParser } from "mailparser";
import { htmlTables } from "./tables";
import { htmlToText } from "./markup";
import type { IngestResult } from "./types";

function safeName(name: string): string {
  return name.replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "attachment";
}

export async function parseEmail(
  filePath: string,
  fileName: string,
  method: "eml" | "msg" | "mhtml",
): Promise<IngestResult> {
  const warnings: string[] = [];
  const base = path.basename(fileName, path.extname(fileName));
  if (method === "msg") return parseMsg(filePath, fileName);
  const buf = fs.readFileSync(filePath);
  let mail: Awaited<ReturnType<typeof simpleParser>>;
  try {
    mail = await simpleParser(buf);
  } catch (e: any) {
    throw new Error(
      `Could not read this ${method.toUpperCase()} file: ${e?.message || e}`,
    );
  }
  const from = mail.from?.text || "";
  const to = Array.isArray(mail.to)
    ? mail.to.map((a) => a.text).join(", ")
    : mail.to?.text || "";
  const html = typeof mail.html === "string" ? mail.html : "";
  const body = mail.text || (html ? htmlToText(html) : "");
  const text = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${mail.subject || ""}`,
    `Date: ${mail.date ? mail.date.toISOString().slice(0, 10) : ""}`,
    "",
    body,
  ].join("\n");
  const tables = html
    ? htmlTables(html)
        .map((rows, i) => ({ name: `${base} · table ${i + 1}`, rows }))
        .filter((t) => t.rows.length)
    : [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-mail-"));
  const sidecars: { path: string; name: string }[] = [];
  for (const a of mail.attachments || []) {
    if (!a.content || !a.filename) continue;
    const dest = path.join(dir, safeName(a.filename));
    fs.writeFileSync(dest, a.content);
    sidecars.push({ path: dest, name: a.filename });
  }
  if (sidecars.length)
    warnings.push(
      `${sidecars.length} attachment${sidecars.length === 1 ? "" : "s"} will be read as separate documents.`,
    );
  return { kind: "document", method, tables, text, warnings, sidecars };
}

async function parseMsg(
  filePath: string,
  fileName: string,
): Promise<IngestResult> {
  const warnings: string[] = [];
  const base = path.basename(fileName, path.extname(fileName));
  const mod = await import("@kenjiuno/msgreader");
  const MsgReader = (mod as any).default || mod;
  let data: any;
  try {
    const reader = new MsgReader(fs.readFileSync(filePath));
    data = reader.getFileData();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-msg-"));
    const sidecars: { path: string; name: string }[] = [];
    for (const a of data.attachments || []) {
      try {
        const file = reader.getAttachment(a);
        const name = file.fileName || a.fileName || "attachment";
        const dest = path.join(
          dir,
          name.replace(/[^\w.\- ()]+/g, "_").slice(0, 120),
        );
        fs.writeFileSync(dest, Buffer.from(file.content));
        sidecars.push({ path: dest, name });
      } catch {
        warnings.push("One Outlook attachment could not be extracted.");
      }
    }
    const text = [
      `From: ${data.senderName || ""} ${data.senderEmail || ""}`.trim(),
      `To: ${data.recipients?.map((r: any) => r.name || r.email).join(", ") || ""}`,
      `Subject: ${data.subject || ""}`,
      "",
      data.body || "",
    ].join("\n");
    const tables = /<table/i.test(data.bodyHtml || "")
      ? htmlTables(data.bodyHtml)
          .map((rows, i) => ({ name: `${base} · table ${i + 1}`, rows }))
          .filter((t) => t.rows.length)
      : [];
    if (sidecars.length)
      warnings.push(
        `${sidecars.length} attachment${sidecars.length === 1 ? "" : "s"} will be read as separate documents.`,
      );
    return {
      kind: "document",
      method: "msg",
      tables,
      text,
      warnings,
      sidecars,
    };
  } catch (e: any) {
    throw new Error(
      `Could not read this Outlook .msg file: ${e?.message || e}`,
    );
  }
}
