import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRss, recentEvents } from "../lib/gdacs.mjs";
import { fixture, fixtureJSON, memStore, mockFetch } from "./helpers.mjs";

const TYPES = ["EQ", "TC", "FL", "VO", "DR", "WF"];

function assertEvent(e) {
  assert.match(e.key, /^[A-Z]{2}-\d+$/);
  assert.ok(TYPES.includes(e.type), `type ${e.type}`);
  assert.ok(["Green", "Orange", "Red"].includes(e.alert), `alert ${e.alert}`);
  assert.ok(Number.isFinite(e.start), "start is a time");
  assert.equal(typeof e.name, "string");
  assert.equal(typeof e.current, "boolean");
  assert.ok(e.lat == null || Math.abs(e.lat) <= 90);
  assert.ok(e.lon == null || Math.abs(e.lon) <= 180);
}

test("RSS feed parses into events", () => {
  const evs = parseRss(fixture("gdacs-rss.xml"));
  assert.ok(evs.length >= 5, `got ${evs.length}`);
  evs.forEach(assertEvent);
  const eq = evs.find((e) => e.type === "EQ");
  assert.ok(eq, "has an earthquake");
  assert.ok(eq.severityValue > 4 && eq.severityValue < 10, "magnitude as severity");
  assert.match(eq.report, /^https:\/\/www\.gdacs\.org\/report\.aspx/);
});

test("search API response normalises into events", async () => {
  const m = mockFetch([
    ["gdacsapi/api/events/geteventlist", fixtureJSON("gdacs-search.json")],
    ["xml/rss_7d.xml", fixture("gdacs-rss.xml")],
  ]);
  try {
    const store = memStore();
    const evs = await recentEvents({ store });
    assert.ok(evs.length > 0);
    evs.forEach(assertEvent);
    assert.ok(evs.every((e) => e.via !== "rss"), "API worked, so no RSS events");
    assert.ok(store.data["gdacs-lists"].serious.value.length > 0, "keeps a copy for next time");
  } finally {
    m.restore();
  }
});

test("API down, no saved copy: falls back to RSS", async () => {
  const m = mockFetch([
    ["gdacsapi", new Error("simulated outage")],
    ["xml/rss_7d.xml", fixture("gdacs-rss.xml")],
  ]);
  try {
    const evs = await recentEvents({ store: memStore(), days: 3650 });
    assert.ok(evs.length > 0);
    assert.ok(evs.every((e) => e.via === "rss"));
  } finally {
    m.restore();
  }
});

test("API and RSS both down, no copy: throws so the old data is kept", async () => {
  const m = mockFetch([["gdacs.org", new Error("simulated outage")]]);
  try {
    await assert.rejects(recentEvents({ store: memStore() }));
  } finally {
    m.restore();
  }
});
