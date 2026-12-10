import { test } from "node:test";
import assert from "node:assert/strict";
import { NavTracker, parentPath } from "../../client/src/lib/backNav";

test("logical parent: dashboard → project overview → all projects", () => {
  assert.equal(parentPath("/p/ws_1/dashboards/d_9"), "/p/ws_1");
  assert.equal(parentPath("/p/ws_1/ask"), "/p/ws_1");
  assert.equal(parentPath("/p/ws_1/settings"), "/p/ws_1");
  assert.equal(parentPath("/p/ws_1/sources/s_2"), "/p/ws_1/sources");
  assert.equal(parentPath("/p/ws_1"), "/");
  assert.equal(parentPath("/p/ws_1/"), "/");
  assert.equal(parentPath("/new/ws_1"), "/");
  assert.equal(parentPath("/ai"), "/");
  assert.equal(parentPath("/report/ws_1/d_9"), "/p/ws_1");
  assert.equal(parentPath("#/p/ws_1/dashboards/d_9?x=1"), "/p/ws_1");
  assert.equal(parentPath("/"), null, "the projects home page has no parent");
});

test("history depth follows pushes, back and reload", () => {
  const t = new NavTracker();
  // first load: no entry stamped yet
  let r = t.observe(null);
  assert.deepEqual(r, { idx: 0, stamp: true });
  assert.equal(t.canGoBack, false, "nothing to go back to on the first page");
  // follow two links: new entries have no state
  r = t.observe(null);
  assert.equal(r.idx, 1);
  r = t.observe(null);
  assert.equal(r.idx, 2);
  assert.equal(t.canGoBack, true);
  // browser back / Alt+Left / mouse back land on a stamped entry
  r = t.observe({ atlasIdx: 1 });
  assert.deepEqual(r, { idx: 1, stamp: false });
  r = t.observe({ atlasIdx: 0 });
  assert.equal(t.canGoBack, false);
  // forward again
  t.observe({ atlasIdx: 1 });
  assert.equal(t.canGoBack, true);
  // reload in the middle of a session keeps the stamped index
  const reloaded = new NavTracker();
  reloaded.observe({ atlasIdx: 3 });
  assert.equal(reloaded.canGoBack, true);
});
