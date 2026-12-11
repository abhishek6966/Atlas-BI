import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSuggestions,
  ghostCompletion,
  rankSuggestions,
} from "../../shared/askSuggest.ts";
import { sparkRange, trimSpark } from "../../shared/spark.ts";

const meta = {
  metrics: [{ label: "Win rate" }],
  measures: [{ label: "Deal value" }, { label: "Probability", rate: true }],
  dims: [
    {
      label: "Stage",
      values: ["Lead", "Closed Won", "Closed Lost"],
      stageLike: true,
    },
    { label: "Owner", values: ["Zara", "Mark"] },
  ],
  hasTime: true,
};

test("suggestions cover metrics, measures, dimensions and real values, without duplicates", () => {
  const s = buildSuggestions(meta);
  for (const want of [
    "Win rate by Owner",
    "Total Deal value by Stage",
    "Top 10 Owner by Deal value",
    "How many Closed Won?",
    "Compare Lead vs Closed Won",
    "Deal value by month",
  ])
    assert.ok(s.includes(want), want);
  assert.equal(new Set(s.map((x) => x.toLowerCase())).size, s.length);
});

test("ranking puts prefix matches first, matches partial words, and gives a Tab ghost", () => {
  const s = buildSuggestions(meta);
  const r = rankSuggestions(s, "total deal value by st");
  assert.equal(r[0], "Total Deal value by Stage");
  assert.equal(ghostCompletion(r, "total deal value by st"), "age");
  assert.ok(rankSuggestions(s, "win own").includes("Win rate by Owner"));
  assert.equal(ghostCompletion(["Win rate"], ""), "");
  assert.deepEqual(rankSuggestions(s, "zzzz"), []);
});

test("sparklines: empty ends are trimmed so the line spans edge to edge", () => {
  const sp = [
    { value: null },
    { value: NaN },
    { value: 2 },
    { value: null },
    { value: 5 },
    { value: undefined },
  ];
  const t = trimSpark(sp as any);
  assert.equal(t.length, 3);
  assert.equal(t[0].value, 2);
  assert.equal(t[2].value, 5);
  assert.equal(t[1].value, null); // interior gap kept (connectNulls bridges it)
  const one = trimSpark([{ value: null }, { value: 7 }] as any);
  assert.equal(one.length, 2);
  assert.deepEqual(
    one.map((p) => p.value),
    [7, 7],
  );
  assert.deepEqual(trimSpark([{ value: null }] as any), []);
  assert.deepEqual(trimSpark(undefined), []);
  const [lo, hi] = sparkRange(t);
  assert.ok(lo < 2 && lo >= 0 && hi > 5);
  const [flo, fhi] = sparkRange([{ value: 4 }, { value: 4 }]);
  assert.ok(flo < 4 && fhi > 4);
});

test("desktop menu actions map to the right place in and outside a project", async () => {
  const { planMenuAction } =
    await import("../../client/src/lib/menuActions.ts");
  assert.deepEqual(planMenuAction("new-analysis", "/p/ws1/dashboards/d1"), {
    kind: "nav",
    to: "/new/ws1",
  });
  assert.deepEqual(planMenuAction("new-analysis", "/"), {
    kind: "nav",
    to: "/new",
  });
  assert.deepEqual(planMenuAction("export-pdf", "/p/ws1/dashboards/d1"), {
    kind: "export",
    format: "pdf",
    pid: "ws1",
    dashboardId: "d1",
  });
  assert.deepEqual(planMenuAction("ask", "/p/ws1"), {
    kind: "nav",
    to: "/p/ws1/ask",
    then: "focus-ask",
  });
  assert.deepEqual(planMenuAction("ask", "/p/ws1/ask"), {
    kind: "event",
    name: "atlas:focus-ask",
  });
  assert.equal(planMenuAction("project-folder", "/").kind, "none");
  assert.equal(planMenuAction("export-html", "/").kind, "none");
  assert.deepEqual(planMenuAction("settings", "/p/ws1/files"), {
    kind: "nav",
    to: "/p/ws1/settings",
  });
});
