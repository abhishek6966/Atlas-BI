import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATLAS_DATA_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "atlas-cat-"),
);
process.env.ATLAS_SEED_DEMO = "0";
process.env.NODE_ENV = "test";

const { loadProfiles, resetProfiles } =
  await import("../../server/classify/profiles.ts");
const { allDomains } = await import("../../server/domains.ts");

test("every shipped profile defines a full approach", () => {
  resetProfiles();
  const profiles = loadProfiles();
  assert.ok(profiles.length >= 20);
  for (const p of profiles) {
    assert.ok(
      p.detection?.cues?.length || p.detection?.keywords?.length,
      p.key,
    );
    assert.ok(p.cleaning, p.key);
    assert.ok(p.extraction?.schema?.length, p.key);
    assert.ok(p.model?.keys && p.model.relationships, p.key);
    assert.ok(p.analyses?.length, p.key);
    assert.ok(p.visuals?.length, p.key);
  }
  const doc = fs.readFileSync(
    new URL("../../docs/categories.md", import.meta.url),
    "utf8",
  );
  for (const p of profiles)
    assert.ok(doc.toLowerCase().includes(p.label.toLowerCase()), p.label);
  const domains = allDomains();
  assert.ok(domains.some((d) => d.key === "attendance"));
  assert.ok(
    domains
      .find((d) => d.key === "attendance")!
      .entityFields.includes("student"),
  );
});
