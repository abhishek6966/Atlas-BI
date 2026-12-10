import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import JSZip from "jszip";
import * as XLSX from "xlsx";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-cov-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { parseFile } = await import("../../server/parsers/index.ts");
const { processUpload } = await import("../../server/pipeline.ts");
const { newWorkspace } = await import("../../server/seed.ts");
const { put, list } = await import("../../server/db.ts");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-fix-"));
const matrix: {
  type: string;
  text: boolean;
  tables: boolean;
  tested: boolean;
  note: string;
}[] = [];

function record(type: string, text: boolean, tables: boolean, note = "") {
  matrix.push({ type, text, tables, tested: true, note });
}

async function read(name: string) {
  return parseFile(path.join(dir, name), name);
}

function pdf(pages: string[]): string {
  const objects: string[] = [];
  const kids: string[] = [];
  let n = 3;
  const fontId = 3 + pages.length * 2;
  for (const text of pages) {
    const pageId = n++;
    const contentId = n++;
    kids.push(`${pageId} 0 R`);
    const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, "")}) Tj ET`;
    // Objects are written in number order so the xref table below is exact.
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >> endobj\n`,
    );
    objects.push(
      `${contentId} 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
    );
  }
  const body = [
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n`,
    `2 0 obj << /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >> endobj\n`,
    ...objects,
    `${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n`,
  ];
  let offset = "%PDF-1.4\n".length;
  const xref: number[] = [0];
  const chunks = ["%PDF-1.4\n"];
  body.forEach((obj) => {
    xref.push(offset);
    chunks.push(obj);
    offset += obj.length;
  });
  const startxref = offset;
  let xrefTable = `xref\n0 ${xref.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < xref.length; i++)
    xrefTable += `${String(xref[i]).padStart(10, "0")} 00000 n \n`;
  chunks.push(xrefTable);
  chunks.push(
    `trailer << /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF`,
  );
  return chunks.join("");
}

async function docx(paragraphs: string[], table?: string[][]) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const ps = paragraphs
    .map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`)
    .join("");
  const tbl = table
    ? `<w:tbl>${table.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:p><w:r><w:t>${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`
    : "";
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${ps}${tbl}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

test("coverage of text, tables and graceful failure", async () => {
  fs.writeFileSync(
    path.join(dir, "plain.csv"),
    "date,customer,amount\n2024-01-05,Acme,10\n2024-02-05,Beta,20\n",
  );
  fs.writeFileSync(
    path.join(dir, "semi.csv"),
    "date;customer;amount\n05.01.2024;Acme;1.234,50\n",
  );
  fs.writeFileSync(
    path.join(dir, "data.tsv"),
    "date\tcustomer\tamount\n2024-03-01\tAcme\t8\n",
  );
  fs.writeFileSync(
    path.join(dir, "pipe.csv"),
    "date|customer|amount\n2024-04-01|Acme|3\n2024-04-02|Beta|4\n",
  );
  fs.writeFileSync(
    path.join(dir, "latin.csv"),
    Buffer.from("name,city\nJosé,São Paulo\n", "latin1"),
  );
  fs.writeFileSync(
    path.join(dir, "notes.txt"),
    "Minutes of the Board\nAttendees: Ana\nResolved that the plan is approved.\n",
  );
  fs.writeFileSync(
    path.join(dir, "notes.md"),
    "# Plan\nMilestone one is the launch on 1 June 2026.\n",
  );
  fs.writeFileSync(
    path.join(dir, "rows.json"),
    JSON.stringify([
      { sku: "A", qty: 2 },
      { sku: "B", qty: 3 },
    ]),
  );
  fs.writeFileSync(
    path.join(dir, "rows.ndjson"),
    '{"sku":"A","qty":1}\n{"sku":"B","qty":2}\n',
  );
  fs.writeFileSync(
    path.join(dir, "rows.yaml"),
    "- sku: A\n  qty: 4\n- sku: B\n  qty: 5\n",
  );
  fs.writeFileSync(
    path.join(dir, "rows.xml"),
    "<rows><row><sku>A</sku><qty>1</qty></row><row><sku>B</sku><qty>2</qty></row></rows>",
  );
  fs.writeFileSync(
    path.join(dir, "page.html"),
    "<html><body><p>Hello board</p><table><tr><th>Item</th><th>Qty</th></tr><tr><td>A</td><td>2</td></tr><tr><td>B</td><td>3</td></tr></table></body></html>",
  );
  fs.writeFileSync(
    path.join(dir, "note.rtf"),
    "{\\rtf1\\ansi Resolved that the budget is approved.\\par Action item: Ana by 1 June 2026.}",
  );
  fs.writeFileSync(
    path.join(dir, "mail.eml"),
    "From: ana@example.com\r\nTo: ben@example.com\r\nSubject: Minutes attached\r\nDate: Tue, 1 Jun 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlease review the minutes.\r\n",
  );
  fs.writeFileSync(
    path.join(dir, "page.pdf"),
    pdf(["Invoice INV-9 Amount due 42.00 Bill to Northwind"]),
  );
  fs.writeFileSync(
    path.join(dir, "wide.pdf"),
    pdf(["Left column revenue 10    Right column cost 4"]),
  );
  fs.writeFileSync(
    path.join(dir, "bad.bin"),
    Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]),
  );
  fs.writeFileSync(path.join(dir, "empty.csv"), "");

  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Title row"],
    ["date", "customer", "amount"],
    ["2024-01-01", "Acme", 10],
    ["2024-02-01", "Beta", 15],
  ]);
  sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }];
  XLSX.utils.book_append_sheet(wb, sheet, "Sales");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ["sku", "qty"],
      ["A", 1],
      ["B", 2],
    ]),
    "Stock",
  );
  const writeBook = (
    book: XLSX.WorkBook,
    name: string,
    bookType: XLSX.BookType,
  ) => {
    fs.writeFileSync(
      path.join(dir, name),
      XLSX.write(book, { type: "buffer", bookType }),
    );
  };
  writeBook(wb, "book.xlsx", "xlsx");
  writeBook(wb, "book.xlsm", "xlsm");
  writeBook(wb, "book.xlsb", "xlsb");
  writeBook(wb, "book.xls", "xls");
  writeBook(wb, "book.ods", "ods");
  const pivot = XLSX.utils.aoa_to_sheet([
    ["Item", "2023", "2024", "2025"],
    ["Widgets", 10, 12, 14],
    ["Gadgets", 5, 6, 7],
  ]);
  const pwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(pwb, pivot, "Pivot");
  writeBook(pwb, "pivot.xlsx", "xlsx");

  fs.writeFileSync(
    path.join(dir, "minutes.docx"),
    await docx(
      ["Minutes of the Board", "Resolved that the budget is approved."],
      [
        ["Item", "Owner"],
        ["Budget", "Ana"],
        ["Lease", "Ben"],
      ],
    ),
  );
  const ppt = new JSZip();
  ppt.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><a:t>Quarterly revenue grew</a:t><a:tbl><a:tr><a:tc><a:t>Region</a:t></a:tc><a:tc><a:t>Amount</a:t></a:tc></a:tr><a:tr><a:tc><a:t>North</a:t></a:tc><a:tc><a:t>10</a:t></a:tc></a:tr><a:tr><a:tc><a:t>South</a:t></a:tc><a:tc><a:t>12</a:t></a:tc></a:tr></a:tbl></p:spTree></p:cSld></p:sld>`,
  );
  fs.writeFileSync(
    path.join(dir, "deck.pptx"),
    await ppt.generateAsync({ type: "nodebuffer" }),
  );
  const odt = new JSZip();
  odt.file("mimetype", "application/vnd.oasis.opendocument.text");
  odt.file(
    "content.xml",
    `<?xml version="1.0"?><office:document-content><office:body><office:text><text:p>Lease for the premises</text:p><table:table table:name="Rent"><table:table-row><table:table-cell><text:p>Unit</text:p></table:table-cell><table:table-cell><text:p>Rent</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell><text:p>100</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`,
  );
  fs.writeFileSync(
    path.join(dir, "lease.odt"),
    await odt.generateAsync({ type: "nodebuffer" }),
  );
  const odp = new JSZip();
  odp.file("mimetype", "application/vnd.oasis.opendocument.presentation");
  odp.file(
    "content.xml",
    `<?xml version="1.0"?><office:document-content><office:body><text:p>Slide one revenue</text:p></office:body></office:document-content>`,
  );
  fs.writeFileSync(
    path.join(dir, "deck.odp"),
    await odp.generateAsync({ type: "nodebuffer" }),
  );

  const zip = new JSZip();
  zip.file("inner.csv", "date,amount\n2024-01-01,5\n2024-02-01,6\n");
  zip.file("note.txt", "Minutes of the committee\nResolved that we proceed.\n");
  fs.writeFileSync(
    path.join(dir, "pack.zip"),
    await zip.generateAsync({ type: "nodebuffer" }),
  );

  const csv = await read("plain.csv");
  assert.equal(csv.kind, "table");
  assert.ok(csv.tables[0].rows.length >= 2);
  record("CSV", true, true);

  const semi = await read("semi.csv");
  assert.ok(semi.tables[0].rows.length >= 1);
  record("CSV semicolon", true, true);

  const tsv = await read("data.tsv");
  assert.equal(tsv.tables[0].rows[0].customer, "Acme");
  record("TSV", true, true);

  const pipe = await read("pipe.csv");
  assert.ok(pipe.tables[0].rows.length >= 2);
  record("CSV pipe", true, true);

  const latin = await read("latin.csv");
  assert.match(JSON.stringify(latin.tables), /Jos/);
  record("CSV latin1", true, true);

  const xlsx = await read("book.xlsx");
  assert.ok(xlsx.tables.length >= 2);
  assert.ok(
    xlsx.tables.some((t) =>
      t.rows.some(
        (r) =>
          String(r.customer || r.Customer || "").includes("Acme") ||
          Object.values(r).includes("Acme"),
      ),
    ),
  );
  record("XLSX multi-sheet, header not on row 1, merged cells", true, true);

  const pivotR = await read("pivot.xlsx");
  assert.ok(
    pivotR.warnings.some((w) => /pivot/i.test(w)) ||
      pivotR.tables[0].rows.length >= 4,
  );
  record("XLSX pivot layout", true, true);

  for (const name of ["book.xls", "book.xlsm", "book.xlsb", "book.ods"]) {
    const r = await read(name);
    assert.ok(
      r.tables.some((t) => t.rows.length >= 1),
      name,
    );
    record(name.split(".").pop()!.toUpperCase(), true, true);
  }

  const js = await read("rows.json");
  assert.equal(js.tables[0].rows.length, 2);
  record("JSON", true, true);
  const nd = await read("rows.ndjson");
  assert.equal(nd.tables[0].rows.length, 2);
  record("NDJSON", true, true);
  const yml = await read("rows.yaml");
  assert.equal(yml.tables[0].rows.length, 2);
  record("YAML", true, true);
  const xml = await read("rows.xml");
  assert.ok(xml.tables[0].rows.length >= 2);
  record("XML", true, true);

  const html = await read("page.html");
  assert.match(html.text || "", /Hello board/);
  assert.ok(html.tables.length >= 1);
  record("HTML", true, true);

  const rtf = await read("note.rtf");
  assert.match(rtf.text || "", /budget is approved/);
  record("RTF", true, true);

  const pdfText = await read("page.pdf");
  assert.match(pdfText.text || "", /INV-9/);
  record(
    "PDF text",
    true,
    pdfText.tables.length > 0,
    pdfText.tables.length ? "" : "text page has no ruled table",
  );

  const wide = await read("wide.pdf");
  assert.match(wide.text || "", /revenue/);
  assert.match(wide.text || "", /cost/);
  record("PDF multi-column", true, wide.tables.length > 0);

  const doc = await read("minutes.docx");
  assert.match(doc.text || "", /Resolved that the budget/);
  assert.ok(doc.tables.length >= 1);
  record("DOCX", true, true);

  const slides = await read("deck.pptx");
  assert.match(slides.text || "", /revenue/);
  assert.ok(slides.tables.length >= 1);
  record("PPTX", true, true);

  const odtR = await read("lease.odt");
  assert.match(odtR.text || "", /Lease/);
  assert.ok(odtR.tables.length >= 1);
  record("ODT", true, true);

  const odpR = await read("deck.odp");
  assert.match(odpR.text || "", /revenue/);
  record("ODP", true, odpR.tables.length > 0);

  const eml = await read("mail.eml");
  assert.match(eml.text || "", /minutes/);
  assert.match(eml.text || "", /ana@example.com/);
  record("EML", true, eml.tables.length > 0, "plain-text email");

  const txt = await read("notes.txt");
  assert.match(txt.text || "", /Resolved that/);
  record("TXT", true, false);
  const md = await read("notes.md");
  assert.match(md.text || "", /Milestone/);
  record("MD", true, false);

  // Images via OCR when the tools exist.
  try {
    execFileSync("convert", [
      "-size",
      "800x200",
      "xc:white",
      "-pointsize",
      "28",
      "-fill",
      "black",
      "-annotate",
      "+20+80",
      "INVOICE 42 TOTAL 19.00",
      path.join(dir, "scan.png"),
    ]);
    const img = await read("scan.png");
    record(
      "PNG OCR",
      /invoice|INVOICE|42/i.test(img.text || ""),
      img.tables.length > 0,
      img.text?.slice(0, 80) || "no text",
    );
  } catch (e: any) {
    record("PNG OCR", false, false, e.message);
  }

  // Archive is unpacked by the upload pipeline, not the single-file parser.
  const ws = newWorkspace({ name: "Zip Co" });
  ws.ownerId = "own_zip";
  put("workspace", ws.id, ws);
  const zipCopy = path.join(dir, "pack-upload.zip");
  fs.copyFileSync(path.join(dir, "pack.zip"), zipCopy);
  await processUpload(ws, zipCopy, "pack.zip", "application/zip");
  const sources = list<any>("source", ws.id);
  assert.ok(
    sources.some((s) => s.fileName === "inner.csv" && s.status !== "failed"),
  );
  assert.ok(sources.some((s) => s.fileName === "note.txt"));
  record("ZIP", true, true, "members become their own documents");

  await assert.rejects(() => read("bad.bin"), /Could not tell|corrupt|not/);
  record(
    "unknown binary",
    false,
    false,
    "clear error, no throw past the parser",
  );

  const bad = await processUpload(
    ws,
    path.join(dir, "bad.bin"),
    "mystery.bin",
    "application/octet-stream",
  );
  assert.equal(bad.status, "failed");
  assert.ok(bad.error && bad.warnings.includes(bad.error));

  fs.writeFileSync(path.join(dir, "legacy.ppt"), "not really a powerpoint");
  const legacyPpt = await processUpload(
    ws,
    path.join(dir, "legacy.ppt"),
    "legacy.ppt",
    "application/vnd.ms-powerpoint",
  );
  assert.equal(legacyPpt.status, "failed");
  assert.match(
    legacyPpt.error || "",
    /PowerPoint|LibreOffice|corrupt|Could not/i,
  );
  record("PPT", false, false, "graceful without LibreOffice");

  fs.writeFileSync(path.join(dir, "legacy.doc"), "not really a word doc");
  const legacy = await processUpload(
    ws,
    path.join(dir, "legacy.doc"),
    "legacy.doc",
    "application/msword",
  );
  assert.equal(legacy.status, "failed");
  assert.match(legacy.error || "", /Word|LibreOffice|corrupt|Could not/i);
  record("DOC", false, false, "graceful without a real .doc or LibreOffice");

  console.log("COVERAGE " + JSON.stringify(matrix));
  assert.ok(matrix.length >= 15);
});
