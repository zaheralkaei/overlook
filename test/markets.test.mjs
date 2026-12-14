import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWindow, parseHistory, history } from "../lib/polymarket.mjs";
import { recordStartPrices, savedPrices } from "../lib/right.mjs";
import { mockFetch } from "./helpers.mjs";

const HOUR = 3600 * 1000;

test("weekly windows in ET (until Nov 2026) and UTC (from Nov 23, 2026)", () => {
  const et = parseWindow("between November 9, 2026, 12:00 AM ET and November 15, 2026, 11:59 PM ET.");
  assert.equal(new Date(et.start).toISOString(), "2026-11-09T05:00:00.000Z");
  assert.equal(new Date(et.end).toISOString(), "2026-11-16T05:00:00.000Z");
  const utc = parseWindow("anywhere on Earth between December 7, 2026, 12:00 AM UTC and December 13, 2026, 11:59 PM UTC.");
  assert.equal(new Date(utc.start).toISOString(), "2026-12-07T00:00:00.000Z");
  assert.equal(new Date(utc.end).toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(parseWindow("no dates here"), null);
});

test("price history drops the fake point stamped at the end", () => {
  const j = { data: [
    { timestamp: 100, price: 0.12, resolution_seconds: 300 },
    { timestamp: 400, price: 0.13, resolution_seconds: 300 },
    { timestamp: 500, price: 0, resolution_seconds: 0 },
  ] };
  assert.deepEqual(parseHistory(j, 500), [[100000, 0.12], [400000, 0.13]]);
});

test("price history uses the data API and falls back to 3-hour steps", async () => {
  const m = mockFetch([
    [/bucket_seconds=10800/, { data: [{ timestamp: 1000, price: 0.4, resolution_seconds: 10800 }], pagination: { has_more: false } }],
    ["data-api.polymarket.com/v2/prices-history", { data: [], pagination: { has_more: false } }],
  ]);
  try {
    const h = await history("123", 0, 2 * HOUR);
    assert.deepEqual(h, [[1000000, 0.4]]);
    assert.ok(m.calls.every((u) => u.includes("token_id=123")));
  } finally {
    m.restore();
  }
});

test("own copy of prices near a week's start", () => {
  const start = Date.UTC(2026, 11, 14);
  const market = { slug: "w", kind: "weekly", closed: false, window: { start, end: start + 7 * 24 * HOUR }, buckets: [{ label: "≤6", price: 0.3 }, { label: "7", price: 0.7 }] };
  // too early: nothing saved
  assert.deepEqual(recordStartPrices({}, [market], start - 3 * HOUR), {});
  let s = recordStartPrices({}, [market], start - HOUR);
  assert.equal(s.w.t, start - HOUR);
  // a copy closer to the start replaces it; a farther one does not
  s = recordStartPrices(s, [{ ...market, buckets: [{ label: "≤6", price: 0.25 }, { label: "7", price: 0.75 }] }], start + 10 * 60 * 1000);
  assert.deepEqual(s.w.prices, { "≤6": 0.25, "7": 0.75 });
  assert.equal(recordStartPrices(s, [market], start + 50 * 60 * 1000).w.prices["7"], 0.75);
  assert.deepEqual(savedPrices(s.w, market), [0.25, 0.75]);
  assert.equal(savedPrices({ ...s.w, t: start + 2 * HOUR }, market), null);
});
