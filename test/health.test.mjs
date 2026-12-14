import { test } from "node:test";
import assert from "node:assert/strict";
import { findProblems } from "../scripts/health-check.mjs";

const now = Date.parse("2026-12-14T12:00:00Z");
const fresh = { at: now - 20 * 60000, sources: { seen: { ok: true, failStreak: 0 } } };

test("healthy data: no problems", () => {
  assert.deepEqual(findProblems(fresh, now), []);
});

test("data older than 2 hours is stale", () => {
  const p = findProblems({ ...fresh, at: now - 3 * 3600000 }, now);
  assert.deepEqual(p.map((x) => x.id), ["stale"]);
});

test("a source failing 3 runs in a row is reported, 2 is not", () => {
  const h = (n) => ({ ...fresh, sources: { gdelt: { ok: false, failStreak: n, error: "HTTP 503", lastOkAt: now - 3600000 } } });
  assert.deepEqual(findProblems(h(2), now), []);
  const p = findProblems(h(3), now);
  assert.deepEqual(p.map((x) => x.id), ["fail:gdelt"]);
  assert.match(p[0].text, /HTTP 503/);
});

test("missing health file is a problem", () => {
  assert.deepEqual(findProblems({ error: "HTTP 404" }, now).map((x) => x.id), ["no-health"]);
});
