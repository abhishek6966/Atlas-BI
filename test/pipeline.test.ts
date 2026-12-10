import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-pipe-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.ATLAS_PUBLIC = "1";
process.env.NODE_ENV = "test";

const { classifyText } = await import("../server/classify/text.ts");
const { parseNumber } = await import("../server/parse.ts");
const { ipBlocked, assertPublicHttpUrl } =
  await import("../server/security/ssrf.ts");
const { newWorkspace } = await import("../server/seed.ts");
const { put, get } = await import("../server/db.ts");
const { runAnalysis } = await import("../server/autopilot.ts");
const { canSee } = await import("../server/security/session.ts");

test("board minutes are not classified as a contract or an invoice", () => {
  const text = `Minutes of the Board meeting
Attendees: Ana Shah, Ben Ortiz
Apologies: none. Quorum present.
Agenda
1. Budget
Resolved that the annual budget is approved.
Action item: Ana will send the draft contract by 1 June.
The word agreement appears once in passing.`;
  const c = classifyText({ text, fileName: "board-minutes.txt" });
  assert.equal(c.key, "minutes");
  assert.notEqual(c.domain, "expenses");
});

test("an invoice is still an invoice", () => {
  const text = `TAX INVOICE
Invoice number INV-100
Bill to: Northwind
Amount due $50.00
Subtotal 45.00
VAT 5.00`;
  const c = classifyText({ text, fileName: "inv.txt" });
  assert.equal(c.key, "invoice");
  assert.equal(c.domain, "expenses");
});

test("Indian number formats", () => {
  assert.equal(parseNumber("1,23,456.50"), 123456.5);
  assert.equal(parseNumber("1,50,000"), 150000);
  assert.equal(parseNumber("1.5 lakh"), 150000);
  assert.equal(parseNumber("2 crore"), 20000000);
  assert.equal(parseNumber("₹1,23,456"), 123456);
  assert.equal(parseNumber("1,234.50"), 1234.5);
});

test("private addresses are blocked", async () => {
  assert.equal(ipBlocked("127.0.0.1"), true);
  assert.equal(ipBlocked("10.1.2.3"), true);
  assert.equal(ipBlocked("169.254.169.254"), true);
  assert.equal(ipBlocked("8.8.8.8"), false);
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1:11434/v1"));
  await assert.rejects(() =>
    assertPublicHttpUrl("http://169.254.169.254/latest/meta-data"),
  );
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"));
});

test("duplicate files in one upload do not rename the original", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-dup-"));
  const body = "date,customer,amount\n2024-01-02,Acme,10\n2024-02-02,Acme,12\n";
  const a = path.join(dir, "original.csv");
  const b = path.join(dir, "copy.csv");
  fs.writeFileSync(a, body);
  fs.writeFileSync(b, body);
  const ws = newWorkspace({ name: "Dup Co" });
  ws.ownerId = "own_test";
  ws.company = "Dup Co";
  put("workspace", ws.id, ws);
  await runAnalysis(ws.id, [
    { path: a, name: "original.csv", mime: "text/csv" },
    { path: b, name: "copy.csv", mime: "text/csv" },
  ]);
  const saved = get<any>("workspace", ws.id);
  assert.equal(saved.status, "ready");
  const { list } = await import("../server/db.ts");
  const sources = list<any>("source", ws.id);
  const tables = sources.filter(
    (s: any) => s.kind === "table" && s.status !== "failed",
  );
  assert.equal(tables.length, 1);
  assert.equal(tables[0].fileName, "original.csv");
  assert.ok(
    !String(tables[0].label || "")
      .toLowerCase()
      .includes("copy"),
  );
  assert.ok(
    tables[0].warnings.some(
      (w: string) => w.includes("copy.csv") && w.includes("original.csv"),
    ),
  );
});

test("owners cannot see each other's workspaces", () => {
  const a = newWorkspace({ name: "A" });
  a.ownerId = "own_a";
  const b = newWorkspace({ name: "B" });
  b.ownerId = "own_b";
  put("workspace", a.id, a);
  put("workspace", b.id, b);
  assert.equal(canSee(a, "own_a"), true);
  assert.equal(canSee(a, "own_b"), false);
  assert.equal(canSee(b, "own_a"), false);
});
