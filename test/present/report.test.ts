import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { reportHash, reportFileName } from "../../client/src/lib/report.ts";

test("report links put options in the query and the route in the hash", () => {
  assert.equal(
    reportHash("ws_1", undefined, "a4", "print"),
    "?size=a4&print=1#/report/ws_1",
  );
  assert.equal(
    reportHash("ws_1", "dsh_2", "letter", "pdf"),
    "?size=letter&pdf=1#/report/ws_1/dsh_2",
  );
});

test("the desktop app only prints the app's own report route", () => {
  // The same pattern guards the IPC handler in desktop/main.cjs.
  const src = fs.readFileSync("desktop/main.cjs", "utf8");
  const m = src.match(/const REPORT_HASH = (\/\^.*\$\/);/);
  assert.ok(m, "guard found in main.cjs");
  const re = new Function(`return ${m![1]}`)() as RegExp;
  assert.ok(re.test(reportHash("ws_abc", "dsh_1", "a4", "pdf")));
  assert.ok(re.test(reportHash("ws_abc", undefined, "letter", "pdf")));
  assert.ok(!re.test("?size=a4&pdf=1#/report/ws_1/../../etc"));
  assert.ok(!re.test("https://example.com/#/report/ws_1"));
});

test("report file names are safe on Windows and macOS", () => {
  assert.equal(
    reportFileName('Q3: "Sales" / Cash?'),
    "Q3 Sales Cash .pdf".replace(" .pdf", ".pdf"),
  );
  assert.equal(reportFileName(""), "Atlas BI report.pdf");
});
