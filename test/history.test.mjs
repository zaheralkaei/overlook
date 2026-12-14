import { test } from "node:test";
import assert from "node:assert/strict";
import { summarise, rollup, VERSION } from "../lib/history.mjs";
import { regionOf } from "../lib/regions.mjs";

const DAY = 864e5;
const t0 = Date.UTC(2026, 11, 1);

const event = (over = {}) => ({
  key: "FL-1", type: "FL", label: "Flood in Libya", country: "Libya", iso3: "LBY", alert: "Green",
  start: t0, severity: 20, lat: 30, lon: 20,
  news: { count: 3, first3d: 1, sample: [{ title: "x" }] },
  wiki: null,
  social: { count: 5, first3d: 2, query: "flood libya" },
  ...over,
});
const snap = (at, events, races = []) => ({ generatedAt: at, seen: { events }, first: { races }, notice: { events: [] } });

test("regions from country codes", () => {
  assert.equal(regionOf("LBY"), "Africa");
  assert.equal(regionOf("phl"), "Asia");
  assert.equal(regionOf(""), "At sea");
});

test("daily summary keeps scores, drops samples, turns race signals into minutes", () => {
  const race = { id: "q1", title: "M7", mag: 7, time: t0, winner: "felt", signals: { felt: { t: t0 + 120000, detail: "..." }, news: { t: t0 + 600000 } } };
  const s = summarise(snap(t0 + DAY, [event()], [race]));
  assert.equal(s.v, VERSION);
  assert.equal(s.day, "2026-12-02");
  const d = s.disasters[0];
  assert.equal(d.region, "Africa");
  assert.deepEqual(d.news, { count: 3, first3d: 1 });
  assert.equal(d.social.query, undefined);
  assert.deepEqual(s.races[0].signals, { felt: 2, news: 10 });
  assert.equal(summarise(s), s); // already a summary
});

test("rollup: latest values win, a known first-3-days count is kept", () => {
  const d1 = summarise(snap(t0 + DAY, [event()]));
  const d2 = summarise(snap(t0 + 5 * DAY, [event({ news: { count: 9 }, severity: 22 })]));
  const h = rollup([d1, d2], { now: t0 + 6 * DAY });
  assert.equal(h.disasters.length, 1);
  const e = h.disasters[0];
  assert.equal(e.severity, 22);
  assert.deepEqual(e.news, { count: 9, first3d: 1 });
  assert.equal(e.firstSeen, t0 + DAY);
  assert.equal(e.window.tooOld, false);
  assert.equal(h.days, 2);
});

test("rollup: disasters first seen long after they started can't be compared over their first days", () => {
  const old = summarise(snap(t0, [event({ key: "DR-1", type: "DR", start: t0 - 90 * DAY })]));
  const h = rollup([old], { now: t0 + DAY });
  assert.equal(h.disasters[0].window.tooOld, true);
});

test("rollup: a disaster that dropped out of the live list stays in history", () => {
  const d1 = summarise(snap(t0 + DAY, [event(), event({ key: "TC-2", type: "TC", label: "Cyclone X", iso3: "" })]));
  const d2 = summarise(snap(t0 + 2 * DAY, [event()]));
  const h = rollup([d1, d2], { now: t0 + 3 * DAY });
  assert.deepEqual(h.disasters.map((e) => e.key).sort(), ["FL-1", "TC-2"]);
  assert.equal(h.disasters.find((e) => e.key === "TC-2").region, "At sea");
});
