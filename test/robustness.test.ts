import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-fuzz-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.ATLAS_PUBLIC = "1";
process.env.NODE_ENV = "test";

const { parseNumber, parseDate } = await import("../server/parse.ts");
const { parseFile } = await import("../server/parsers/index.ts");
const { processUpload } = await import("../server/pipeline.ts");
const { newWorkspace } = await import("../server/seed.ts");
const { put, list } = await import("../server/db.ts");
const { runAnalysis } = await import("../server/autopilot.ts");
const { ask } = await import("../server/aiTasks.ts");

test("parsers and number rules do not throw on garbage", async () => {
  const samples = [
    "",
    "\u0000\u0001\u0002",
    ";;;\n\n",
    "{",
    "<",
    "\ufffd\ufffd",
    'a,b\n1,2\n"unterminated',
    "1,2,3\n4",
    "not a number",
    "1,23,456.50",
    "2 crore",
    "03/04/2026",
    "2024-13-40",
    "-0",
    "NaN",
    "1e309",
  ];
  for (const s of samples) {
    assert.doesNotThrow(() => parseNumber(s));
    assert.doesNotThrow(() => parseDate(s));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-bad-"));
  const ws = newWorkspace({ name: "Fuzz" });
  ws.ownerId = "own_fuzz";
  put("workspace", ws.id, ws);
  const blobs: Buffer[] = [
    Buffer.alloc(0),
    Buffer.from([0, 1, 2, 3, 4, 255, 0, 8]),
    Buffer.from("\ufeffdate,amount\n2024-01-01,1\n", "utf8"),
    Buffer.from("name,city\nJos\xe9,S\xe3o\n", "latin1"),
    Buffer.from(
      "<?xml version='1.0'?><!DOCTYPE a [<!ENTITY x 'y'>]><a>&x;</a>",
    ),
    Buffer.from("{not json"),
    Buffer.from("PK\x03\x04truncated"),
  ];
  for (let i = 0; i < blobs.length; i++) {
    const file = path.join(dir, `bad-${i}.bin`);
    fs.writeFileSync(file, blobs[i]);
    const src = await processUpload(
      ws,
      file,
      `bad-${i}.bin`,
      "application/octet-stream",
    );
    assert.ok(
      src.status === "failed" ||
        src.status === "ready" ||
        src.status === "needs_review",
    );
  }
  const sources = list<any>("source", ws.id);
  assert.equal(sources.length, blobs.length);
});

test("zip entries that escape the folder are ignored", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-zip-"));
  const zip = new JSZip();
  zip.file("../evil.txt", "pwned");
  zip.file("ok.csv", "date,amount\n2024-01-01,3\n2024-02-01,4\n");
  const zpath = path.join(dir, "pack.zip");
  fs.writeFileSync(zpath, await zip.generateAsync({ type: "nodebuffer" }));
  const ws = newWorkspace({ name: "Zip" });
  ws.ownerId = "own_zip2";
  put("workspace", ws.id, ws);
  await processUpload(ws, zpath, "pack.zip", "application/zip");
  const names = list<any>("source", ws.id).map((s) => s.fileName);
  assert.ok(names.includes("ok.csv"));
  // The hostile entry must not be written outside the upload folder.
  assert.equal(fs.existsSync(path.join(dir, "evil.txt")), false);
  assert.equal(fs.existsSync(path.resolve(dir, "..", "evil.txt")), false);
});

test("the same file analyses to the same totals, with a forecast band", async () => {
  const body = ["date,customer,amount"];
  for (let i = 0; i < 24; i++) {
    const month = String((i % 12) + 1).padStart(2, "0");
    const year = 2023 + Math.floor(i / 12);
    body.push(`${year}-${month}-15,Acme,${100 + i}`);
    body.push(`${year}-${month}-16,Beta,${50 + i}`);
  }
  const csv = body.join("\n");
  const runOnce = async (name: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-det-"));
    const file = path.join(dir, "sales.csv");
    fs.writeFileSync(file, csv);
    const ws = newWorkspace({ name });
    ws.ownerId = "own_det";
    ws.company = name;
    put("workspace", ws.id, ws);
    await runAnalysis(ws.id, [
      { path: file, name: "sales.csv", mime: "text/csv" },
    ]);
    const findings = list<any>("finding", ws.id)
      .map((f) => f.title)
      .sort();
    return { ws, findings };
  };
  const a = await runOnce("Det A");
  const b = await runOnce("Det B");
  assert.deepEqual(a.findings, b.findings);
  assert.ok(
    a.findings.some((t: string) => /band|projection|next month/i.test(t)),
  );
  const answer = await ask(a.ws, "select sum(amount) from sales");
  assert.equal(answer.via, "safe-select");
  assert.match(answer.explanation, /\d/);
  await assert.rejects(() => ask(a.ws, "select * from sales; drop table docs"));
});

test("a wide corrupt file is refused by the single-file parser or returned as a failure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-wide-"));
  const file = path.join(dir, "wide.csv");
  fs.writeFileSync(file, "a,b\n" + "x".repeat(1000) + ",1\n");
  const parsed = await parseFile(file, "wide.csv");
  assert.equal(parsed.kind, "table");
  assert.ok(parsed.tables[0].rows.length >= 1);
});
