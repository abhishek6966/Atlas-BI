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
const base = arg(
  "base",
  process.env.ATLAS_URL || "http://localhost:5000",
).replace(/\/$/, "");
const size = arg("size", "a4") === "letter" ? "letter" : "a4";
const out = path.resolve(arg("out", "atlas-report.pdf"));

let pw: any;
try {
  pw = await import("playwright-core");
} catch {
  console.log(
    "SKIP: playwright-core is not installed (npm i --no-save playwright-core).",
  );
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
const dashboards = await (
  await fetch(`${base}/api/ws/${wsId}/dashboards`)
).json();
const expected = dashboards
  .filter((d: any) => !dash || d.id === dash)
  .filter((d: any) => d.widgets.length);
const expectedCharts = expected.flatMap((d: any) =>
  d.widgets.filter((w: any) => w.type !== "kpi" && w.type !== "gauge"),
);

const browser = await pw.chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(e.message));
// tsx keeps function names with a helper that does not exist inside the page.
await page.addInitScript("window.__name = (f) => f;");
const started = Date.now();
await page.goto(
  `${base}/?size=${size}#/report/${wsId}${dash ? `/${dash}` : ""}`,
);
await page.waitForFunction(
  () => (window as any).__atlasReportReady === true,
  null,
  { timeout: 180000 },
);
console.log(`report ready in ${((Date.now() - started) / 1000).toFixed(1)} s`);
check(
  errors.length === 0,
  `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`,
);

const info = await page.evaluate(() => {
  const figs = Array.from(
    document.querySelectorAll("[data-testid^=report-widget-]"),
  ) as HTMLElement[];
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
        .map(
          (e) =>
            (e.closest("figure") as HTMLElement | null)?.dataset.testid ||
            e.tagName,
        )
        .slice(0, 5);
    })(),
    figures: figs.map((f) => ({
      id: f.dataset.testid,
      type: f.dataset.type,
      svg: f.querySelectorAll("svg path, svg rect, svg circle, svg line")
        .length,
      cells: f.querySelectorAll("td, [data-testid=funnel] button").length,
      hint: !!f.querySelector("[data-testid=widget-hint]"),
      empty: /No data for these filters/.test(f.textContent || ""),
      height: f.getBoundingClientRect().height,
    })),
  };
});
check(info.pulses === 0, "no loading placeholders left");

// Every chart and sparkline sits inside its card (nothing clipped or overflowing).
await page.emulateMedia({ media: "print" });
const fit = await page.evaluate(() => {
  const tol = 1;
  const outside = (inner: DOMRect, outer: DOMRect) =>
    inner.left < outer.left - tol ||
    inner.right > outer.right + tol ||
    inner.top < outer.top - tol ||
    inner.bottom > outer.bottom + tol;
  const bad: string[] = [];
  for (const card of Array.from(
    document.querySelectorAll(".report-chart, .report-card"),
  ) as HTMLElement[]) {
    const c = card.getBoundingClientRect();
    const name =
      card.dataset.testid || card.textContent?.slice(0, 24) || "card";
    for (const el of Array.from(
      card.querySelectorAll(
        "svg.recharts-surface, [data-testid=funnel], table, [data-testid=gauge]",
      ),
    ) as HTMLElement[]) {
      // A card that continues over pages (a long table) is as tall as its content, not the page.
      if (outside(el.getBoundingClientRect(), c))
        bad.push(`${name}: ${el.tagName.toLowerCase()} outside the card`);
    }
    const spark = card.querySelector(
      "[data-testid^=kpi-spark-]",
    ) as HTMLElement | null;
    if (spark && c.bottom - spark.getBoundingClientRect().bottom < 3)
      bad.push(`${name}: sparkline touches the card edge`);
    // Content taller than the card (clipped by its rounded corners).
    if (card.scrollHeight > card.clientHeight + 1 && !card.dataset.split)
      bad.push(
        `${name}: content clipped (${card.scrollHeight} > ${card.clientHeight})`,
      );
    // Legend and axis text must be inside the chart's own box.
    for (const t of Array.from(
      card.querySelectorAll("svg.recharts-surface text"),
    ) as SVGTextElement[]) {
      const svg = t.ownerSVGElement!.getBoundingClientRect();
      const r = t.getBoundingClientRect();
      if (r.width && (r.left < svg.left - 2 || r.right > svg.right + 2)) {
        bad.push(`${name}: label "${t.textContent}" outside the chart`);
        break;
      }
    }
  }
  return Array.from(new Set(bad)).slice(0, 8);
});
check(
  fit.length === 0,
  `every chart, label and sparkline sits inside its card${fit.length ? `: ${fit.join(" | ")}` : ""}`,
);

// Forecast charts of measures that cannot be negative show no negative axis values.
const negForecast = await page.evaluate(() =>
  (
    Array.from(
      document.querySelectorAll("figure.report-chart"),
    ) as HTMLElement[]
  )
    .filter((f) => /Forecast/.test(f.textContent || ""))
    .filter((f) =>
      Array.from(
        f.querySelectorAll(
          ".recharts-yAxis .recharts-cartesian-axis-tick-value",
        ),
      ).some((t) => /^[-−(]/.test((t.textContent || "").trim())),
    )
    .map((f) => f.dataset.testid),
);
check(
  negForecast.length === 0,
  `no forecast axis goes below zero${negForecast.length ? `: ${negForecast.join(", ")}` : ""}`,
);

// KPIs on rates and percentages are averaged, never summed.
const metricList: any[] = await (
  await fetch(`${base}/api/ws/${wsId}/metrics`)
).json();
const rateKpis = expected
  .flatMap((d: any) => d.widgets.filter((w: any) => w.type === "kpi"))
  .map((w: any) => metricList.find((m) => m.id === w.metrics[0]))
  .filter(
    (m: any) =>
      m &&
      m.agg === "sum" &&
      /\b(rate|ratio|pct|percent|retention|retained|margin %|%)\b|retain|share/i.test(
        `${m.label} ${m.field || ""}`,
      ),
  );
check(
  rateKpis.length === 0,
  `no KPI adds up a rate${rateKpis.length ? `: ${rateKpis.map((m: any) => m.label).join(", ")}` : ""}`,
);
check(
  info.overflow.length === 0,
  `everything fits the page width${info.overflow.length ? `: ${info.overflow.join(", ")}` : ""}`,
);
check(
  info.figures.length === expectedCharts.length,
  `every chart rendered (${info.figures.length}/${expectedCharts.length})`,
);
const types = new Set(info.figures.map((f: any) => f.type));
console.log(`chart types: ${Array.from(types).sort().join(", ")}`);
for (const f of info.figures) {
  const drawn = f.svg > 2 || f.cells > 0;
  if (!drawn || f.hint)
    check(
      false,
      `${f.type} ${f.id} is drawn (${f.svg} shapes, ${f.cells} cells${f.hint ? ", shows a data hint" : ""})`,
    );
}
check(
  info.figures.every((f: any) => f.svg > 2 || f.cells > 0 || f.empty),
  "every chart has vector content",
);

const pdf = await page.pdf({
  path: out,
  preferCSSPageSize: true,
  printBackground: true,
});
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
