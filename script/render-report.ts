// Render the print report for a project and save it as a PDF, then check it.
//
//   npx tsx script/render-report.ts [--base http://localhost:5000] [--ws <id>] [--dashboard <id>]
//        [--size a4|letter] [--out report.pdf]
//
// Needs a running Atlas server and a Chromium: set CHROME=/path/to/chrome, or let
// playwright-core find its own (npm i --no-save playwright-core). Exits non-zero
// when a check fails: report not ready, a page error, a chart missing or empty,
// or a page count that does not make sense.
import path from "node:path";

const arg = (k: string, d = "") => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const base = arg("base", process.env.ATLAS_URL || "http://localhost:5000").replace(/\/$/, "");
const size = arg("size", "a4") === "letter" ? "letter" : "a4";
const out = path.resolve(arg("out", "atlas-report.pdf"));

let pw: any;
try {
  pw = await import("playwright-core");
} catch {
  console.log("SKIP: playwright-core is not installed (npm i --no-save playwright-core).");
  process.exit(0);
}

const fail: string[] = [];
const check = (ok: boolean, msg: string) => {
  if (!ok) fail.push(msg);
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
};

const workspaces = await (await fetch(`${base}/api/workspaces`)).json();
const wsId = arg("ws") || workspaces[0]?.id;
if (!wsId) throw new Error("No project on this server.");
const dash = arg("dashboard");
const dashboards = await (await fetch(`${base}/api/ws/${wsId}/dashboards`)).json();
const expected = dashboards.filter((d: any) => !dash || d.id === dash).filter((d: any) => d.widgets.length);
const expectedCharts = expected.flatMap((d: any) => d.widgets.filter((w: any) => w.type !== "kpi" && w.type !== "gauge"));

const browser = await pw.chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(e.message));
const started = Date.now();
await page.goto(`${base}/?size=${size}#/report/${wsId}${dash ? `/${dash}` : ""}`);
await page.waitForFunction(() => (window as any).__atlasReportReady === true, null, { timeout: 180000 });
console.log(`report ready in ${((Date.now() - started) / 1000).toFixed(1)} s`);
check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);

const info = await page.evaluate(() => {
  const figs = Array.from(document.querySelectorAll("[data-testid^=report-widget-]")) as HTMLElement[];
  return {
    pulses: document.querySelectorAll(".report-root .animate-pulse").length,
    // Anything wider than the printable width makes the browser shrink every page.
    overflow: (() => {
      const root = document.querySelector(".report-root") as HTMLElement;
      const r = root.getBoundingClientRect();
      const cs = getComputedStyle(root);
      const right = r.right - parseFloat(cs.paddingRight) + 1;
      return Array.from(root.querySelectorAll("figure, table, svg"))
        .filter((e) => e.getBoundingClientRect().right > right)
        .map((e) => (e.closest("figure") as HTMLElement | null)?.dataset.testid || e.tagName)
        .slice(0, 5);
    })(),
    figures: figs.map((f) => ({
      id: f.dataset.testid,
      type: f.dataset.type,
      svg: f.querySelectorAll("svg path, svg rect, svg circle, svg line").length,
      cells: f.querySelectorAll("td, [data-testid=funnel] button").length,
      hint: !!f.querySelector("[data-testid=widget-hint]"),
      empty: /No data for these filters/.test(f.textContent || ""),
      height: f.getBoundingClientRect().height,
    })),
  };
});
check(info.pulses === 0, "no loading placeholders left");
check(info.overflow.length === 0, `everything fits the page width${info.overflow.length ? `: ${info.overflow.join(", ")}` : ""}`);
check(info.figures.length === expectedCharts.length, `every chart rendered (${info.figures.length}/${expectedCharts.length})`);
const types = new Set(info.figures.map((f: any) => f.type));
console.log(`chart types: ${Array.from(types).sort().join(", ")}`);
for (const f of info.figures) {
  const drawn = f.svg > 2 || f.cells > 0;
  if (!drawn || f.hint) check(false, `${f.type} ${f.id} is drawn (${f.svg} shapes, ${f.cells} cells${f.hint ? ", shows a data hint" : ""})`);
}
check(info.figures.every((f: any) => f.svg > 2 || f.cells > 0 || f.empty), "every chart has vector content");

await page.emulateMedia({ media: "print" });
const pdf = await page.pdf({ path: out, preferCSSPageSize: true, printBackground: true });
await browser.close();

const text = pdf.toString("latin1");
const pages = (text.match(/\/Type\s*\/Page[^s]/g) || []).length;
const minPages = 3 + expected.length; // cover, summary, dashboards, findings, appendix
check(pages >= minPages, `PDF has ${pages} pages (at least ${minPages})`);
check(pdf.length > 50_000, `PDF size ${(pdf.length / 1024).toFixed(0)} KB`);
console.log(`saved ${out}`);
if (fail.length) {
  console.error(`${fail.length} check(s) failed`);
  process.exit(1);
}
