import { test } from "node:test";
import assert from "node:assert/strict";
import { sendaiTotals } from "../lib/gdacs.mjs";
import { firstDays } from "../lib/wikipedia.mjs";
import { severityScore, attentionScore } from "../lib/seen.mjs";
import { aboutEvent } from "../lib/outlets.mjs";

const DAY = 864e5;

test("flood reports: summed by kind, duplicates counted once", () => {
  const r = (sendainame, sendaivalue, region) => ({ sendainame, sendaivalue: String(sendaivalue), region, onset_date: "2026-11-18" });
  const t = sendaiTotals([r("deaths", 3, "A"), r("deaths", 3, "A"), r("dead", 2, "B"), r("missing", 1, "A"), r("displaced", 50, "C"), r("rescued", 70, "D"), r("houses damaged", 160, "E")]);
  assert.deepEqual(t, { deaths: 5, missing: 1, displaced: 50, affected: 0, reports: 6 });
  assert.equal(sendaiTotals(undefined).reports, 0);
});

test("Wikipedia readers in the first 3 days", () => {
  const start = Date.UTC(2026, 10, 16, 18);
  const daily = [["20261115", 5], ["20261116", 100], ["20261117", 400], ["20261118", 300], ["20261119", 50]];
  assert.equal(firstDays(daily, start), 800);
});

test("severity: people in cyclone winds and reported deaths count", () => {
  const base = severityScore({ type: "TC", alert: "Green" });
  assert.equal(base, 15);
  assert.ok(severityScore({ type: "TC", alert: "Green", people: 11_669_784 }) > base);
  // gales weigh less than strong shaking for the same number of people
  assert.ok(severityScore({ type: "TC", alert: "Green", people: 1e6 }) < severityScore({ type: "EQ", alert: "Green", people: 1e6 }));
  assert.equal(severityScore({ type: "FL", alert: "Green", deaths: 1000 }), 35);
  assert.ok(severityScore({ type: "FL", alert: "Green", deaths: 10 }) > 15);
});

test("attention over 3 days uses lower caps", () => {
  assert.ok(attentionScore(100, 1000, { first3d: true }) > attentionScore(100, 1000));
  assert.equal(attentionScore(1500, 250000, { first3d: true }), 100);
});

test("outlet headlines in the first 3 days", () => {
  const start = Date.UTC(2026, 11, 1);
  const h = (title, t) => ({ title, t, link: title, outlet: "bbc" });
  const items = [h("Floods hit Mexico", start + DAY), h("Mexico floods: death toll rises", start + 2 * DAY), h("Mexico flood clean-up", start + 5 * DAY)];
  const r = aboutEvent(items, { words: ["Mexico"], typeRe: /flood/i, since: start - 3600e3, windowEnd: start + 3 * DAY });
  assert.equal(r.count, 3);
  assert.equal(r.first3d, 2);
  assert.equal(aboutEvent(items, { words: ["Mexico"], typeRe: /flood/i, since: 0 }).first3d, null);
});
