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

// ---------------------------------------------------------------- page planning
import { planPages } from "../../client/src/lib/paginate.ts";

type Cell = {
  id: string;
  dash: string;
  pack: "head" | "chart";
  full: boolean;
  split?: boolean;
  h: number;
};
const grid = (cells: Cell[]) => ({
  querySelectorAll: () =>
    cells.map((c) => ({
      dataset: {
        id: c.id,
        dash: c.dash,
        pack: c.pack,
        full: c.full ? "1" : "0",
        split: c.split ? "1" : undefined,
      },
      offsetHeight: c.h,
    })) as any,
});
const PAGE = 1000;

test("half-width cards are paired and a page only breaks when nothing else fits", () => {
  const cells: Cell[] = [
    { id: "h1", dash: "d1", pack: "head", full: true, h: 200 },
    { id: "a", dash: "d1", pack: "chart", full: false, h: 300 },
    { id: "b", dash: "d1", pack: "chart", full: false, h: 300 },
    { id: "c", dash: "d1", pack: "chart", full: true, h: 600 },
    { id: "d", dash: "d1", pack: "chart", full: false, h: 200 },
    { id: "e", dash: "d1", pack: "chart", full: false, h: 200 },
  ];
  const plan = planPages(grid(cells), PAGE);
  // head 200 + row 300 = 512; the 600px card does not fit, the small pair (d, e) is pulled forward.
  assert.deepEqual(plan.order, ["h1", "a", "b", "d", "e", "c"]);
  assert.ok(plan.breaks.has("c"));
  assert.equal(plan.pages, 2);
});

test("a new dashboard starts on the same page only when 40% of it is free", () => {
  const mk = (heights: number[]): Cell[] => [
    { id: "h1", dash: "d1", pack: "head", full: true, h: 150 },
    { id: "a", dash: "d1", pack: "chart", full: true, h: heights[0] },
    { id: "h2", dash: "d2", pack: "head", full: true, h: 150 },
    { id: "b", dash: "d2", pack: "chart", full: true, h: 200 },
  ];
  const roomy = planPages(grid(mk([300])), PAGE); // 462 used, 536 free
  assert.equal(roomy.breaks.has("h2"), false);
  const tight = planPages(grid(mk([600])), PAGE); // 762 used, 236 free
  assert.equal(tight.breaks.has("h2"), true);
  assert.equal(tight.pages, 2);
});

test("a table taller than a page continues over pages; the next card follows it", () => {
  const cells: Cell[] = [
    { id: "h1", dash: "d1", pack: "head", full: true, h: 150 },
    { id: "t", dash: "d1", pack: "chart", full: true, split: true, h: 1800 },
    { id: "x", dash: "d1", pack: "chart", full: true, h: 200 },
  ];
  const plan = planPages(grid(cells), PAGE);
  assert.equal(plan.breaks.has("t"), false);
  assert.ok(plan.pages >= 3);
  assert.deepEqual(plan.order, ["h1", "t", "x"]);
});
