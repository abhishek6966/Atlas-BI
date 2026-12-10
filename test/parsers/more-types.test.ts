import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CFB } from "xlsx";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-more-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";
process.env.ATLAS_OCR_MAX_PAGES = "4";

const { parseFile } = await import("../../server/parsers/index.ts");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-more-files-"));

function pdfWithTable(): string {
  const stream = [
    "BT /F1 12 Tf",
    "72 700 Td (Region) Tj",
    "180 0 Td (Amount) Tj",
    "-180 -24 Td (North) Tj",
    "180 0 Td (100) Tj",
    "-180 -24 Td (South) Tj",
    "180 0 Td (80) Tj",
    "ET",
  ].join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let offset = "%PDF-1.4\n".length;
  const xref = [0];
  const chunks = ["%PDF-1.4\n"];
  for (const obj of objects) {
    xref.push(offset);
    chunks.push(obj);
    offset += obj.length;
  }
  let table = `xref\n0 ${xref.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < xref.length; i++)
    table += `${String(xref[i]).padStart(10, "0")} 00000 n \n`;
  chunks.push(
    table,
    `trailer << /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`,
  );
  return chunks.join("");
}

test("parquet, mhtml, msg, images, and a real PDF table", async () => {
  fs.copyFileSync(
    new URL("../fixtures/rows.parquet", import.meta.url),
    path.join(dir, "rows.parquet"),
  );
  const parquet = await parseFile(
    path.join(dir, "rows.parquet"),
    "rows.parquet",
  );
  assert.equal(parquet.tables[0].rows.length, 2);
  assert.equal(
    String(parquet.tables[0].rows[0].sku || parquet.tables[0].rows[0].SKU),
    "A",
  );

  const mhtml = [
    "MIME-Version: 1.0",
    'Content-Type: multipart/related; boundary="BOUND"',
    "",
    "--BOUND",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<html><body><p>Quarterly note for the board</p><table><tr><th>Item</th><th>Qty</th></tr><tr><td>A</td><td>2</td></tr><tr><td>B</td><td>3</td></tr></table></body></html>",
    "--BOUND--",
    "",
  ].join("\r\n");
  fs.writeFileSync(path.join(dir, "note.mht"), mhtml);
  const mht = await parseFile(path.join(dir, "note.mht"), "note.mht");
  assert.match(mht.text || "", /Quarterly note/);
  assert.ok(mht.tables.length >= 1, "mhtml table");

  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, "/__properties_version1.0", Buffer.alloc(32));
  CFB.utils.cfb_add(
    cfb,
    "/__substg1.0_0037001F",
    Buffer.from("Board minutes\u0000", "utf16le"),
  );
  CFB.utils.cfb_add(
    cfb,
    "/__substg1.0_1000001F",
    Buffer.from("Resolved that the budget is approved.\u0000", "utf16le"),
  );
  fs.writeFileSync(
    path.join(dir, "note.msg"),
    CFB.write(cfb, { type: "buffer" }),
  );
  const msg = await parseFile(path.join(dir, "note.msg"), "note.msg");
  assert.match(msg.text || "", /budget is approved/);
  assert.match(msg.text || "", /Board minutes/);

  fs.writeFileSync(path.join(dir, "grid.pdf"), pdfWithTable());
  const grid = await parseFile(path.join(dir, "grid.pdf"), "grid.pdf");
  assert.match(grid.text || "", /North/);
  assert.match(grid.text || "", /South/);
  assert.ok(
    grid.tables.length >= 1,
    `expected a table, warnings=${grid.warnings.join(";")}`,
  );

  const page = (file: string, label: string) => {
    execFileSync("convert", [
      "-size",
      "900x220",
      "xc:white",
      "-fill",
      "black",
      "-pointsize",
      "32",
      "-annotate",
      "+40+120",
      label,
      file,
    ]);
  };
  page(path.join(dir, "p1.png"), "INVOICE PAGE ONE TOTAL 10");
  page(path.join(dir, "p2.png"), "INVOICE PAGE TWO TOTAL 20");
  execFileSync("convert", [
    path.join(dir, "p1.png"),
    path.join(dir, "p2.png"),
    path.join(dir, "scan.pdf"),
  ]);
  execFileSync("convert", [
    path.join(dir, "p1.png"),
    path.join(dir, "p2.png"),
    path.join(dir, "multi.tiff"),
  ]);
  execFileSync("heif-enc", [
    path.join(dir, "p1.png"),
    "-o",
    path.join(dir, "scan.heic"),
  ]);
  execFileSync("convert", [
    "-size",
    "1000x500",
    "xc:white",
    "-fill",
    "black",
    "-stroke",
    "black",
    "-strokewidth",
    "2",
    "-draw",
    "line 40,50 960,50",
    "-draw",
    "line 40,160 960,160",
    "-draw",
    "line 40,280 960,280",
    "-draw",
    "line 40,420 960,420",
    "-draw",
    "line 40,50 40,420",
    "-draw",
    "line 380,50 380,420",
    "-draw",
    "line 960,50 960,420",
    "-stroke",
    "none",
    "-fill",
    "black",
    "-font",
    "DejaVu-Sans-Bold",
    "-pointsize",
    "48",
    "-annotate",
    "+70+120",
    "Region",
    "-annotate",
    "+450+120",
    "Amount",
    "-annotate",
    "+70+240",
    "North",
    "-annotate",
    "+450+240",
    "100",
    "-annotate",
    "+70+360",
    "South",
    "-annotate",
    "+450+360",
    "80",
    "-depth",
    "8",
    path.join(dir, "photo.png"),
  ]);

  const scan = await parseFile(path.join(dir, "scan.pdf"), "scan.pdf");
  assert.match(scan.text || "", /PAGE ONE/i);
  assert.match(scan.text || "", /PAGE TWO/i);
  assert.ok((scan.pageCount || 0) >= 2);

  const tiff = await parseFile(path.join(dir, "multi.tiff"), "multi.tiff");
  assert.match(tiff.text || "", /PAGE ONE/i);
  assert.match(tiff.text || "", /PAGE TWO/i);

  const heic = await parseFile(path.join(dir, "scan.heic"), "scan.heic");
  assert.match(heic.text || "", /PAGE ONE/i);

  const photo = await parseFile(path.join(dir, "photo.png"), "photo.png");
  assert.match(photo.text || "", /North/i);
  assert.match(photo.text || "", /South/i);
  assert.ok(photo.tables.length >= 1, `photo table missing: ${photo.text}`);
});
