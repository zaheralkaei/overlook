import { test } from "node:test";
import assert from "node:assert/strict";
import { recentQuakes, regionOf } from "../lib/usgs.mjs";
import { parseBucket, parseQuakeEvent } from "../lib/polymarket.mjs";
import { parseFeed, decode } from "../lib/outlets.mjs";
import { fixture, fixtureJSON, mockFetch } from "./helpers.mjs";

test("USGS quakes parse", async () => {
  const m = mockFetch([["earthquake.usgs.gov", fixtureJSON("usgs-quakes.json")]]);
  try {
    const qs = await recentQuakes({ days: 60 });
    assert.ok(qs.length > 0);
    for (const q of qs) {
      assert.ok(q.mag >= 6.5 && q.mag < 10, `mag ${q.mag}`);
      assert.ok(Number.isFinite(q.time));
      assert.ok(Math.abs(q.lat) <= 90 && Math.abs(q.lon) <= 180);
      assert.match(q.url, /^https:\/\/earthquake\.usgs\.gov\//);
    }
  } finally {
    m.restore();
  }
});

test("USGS place to region", () => {
  assert.equal(regionOf("10 km WSW of Tobelo, Indonesia"), "Indonesia");
  assert.equal(regionOf("Kermadec Islands region"), "Kermadec Islands");
});

test("Polymarket bucket labels", () => {
  assert.deepEqual(parseBucket("≤6"), [0, 6]);
  assert.deepEqual(parseBucket("<5"), [0, 4]);
  assert.deepEqual(parseBucket("7"), [7, 7]);
  assert.deepEqual(parseBucket("5–7"), [5, 7]);
  assert.deepEqual(parseBucket("more than 13"), [14, Infinity]);
  assert.deepEqual(parseBucket("20+"), [20, Infinity]);
  assert.equal(parseBucket("Japan"), null);
});

test("Polymarket earthquake events parse", () => {
  const evs = fixtureJSON("polymarket-quakes.json");
  const parsed = evs.map(parseQuakeEvent).filter(Boolean);
  assert.ok(parsed.length >= 3, `parsed ${parsed.length} of ${evs.length}`);
  for (const p of parsed) {
    assert.ok(["weekly", "yearly", "binary-global", "binary-la"].includes(p.kind));
    assert.ok(p.window.end > p.window.start, "window has a start and end");
    assert.ok(p.buckets.length > 0);
    for (const b of p.buckets) assert.ok(b.price >= 0 && b.price <= 1, `price ${b.price}`);
  }
  const weekly = parsed.find((p) => p.kind === "weekly");
  if (weekly) assert.ok(weekly.buckets.every((b, i, a) => i === 0 || a[i - 1].range[0] <= b.range[0]), "buckets sorted");
});

for (const name of ["feed-bbc.xml", "feed-dw.xml", "feed-allafrica.xml"]) {
  test(`news feed parses: ${name}`, () => {
    const items = parseFeed(fixture(name));
    assert.ok(items.length >= 3, `got ${items.length}`);
    for (const i of items) {
      assert.ok(i.title.length > 5);
      assert.doesNotMatch(i.title, /<|&amp;|CDATA/);
      assert.match(i.link, /^https?:\/\//);
      assert.ok(i.t == null || Number.isFinite(i.t));
    }
    assert.ok(items.some((i) => i.t), "has dates");
  });
}

test("HTML entities decode", () => {
  assert.equal(decode("Tom &amp; Jerry &#8217;s"), "Tom & Jerry ’s");
});
