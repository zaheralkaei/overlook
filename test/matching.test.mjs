import { test } from "node:test";
import assert from "node:assert/strict";
import { articleQueries, plausible } from "../lib/wikipedia.mjs";
import { aboutEvent, eventWords, OUTLET_TYPE_RE } from "../lib/outlets.mjs";
import { TYPE_RE, cleanCountry } from "../lib/seen.mjs";

test("Wikipedia: storm searches use the name, not every storm word", () => {
  assert.deepEqual(articleQueries({ type: "TC", year: 2026, name: "Akvan", places: ["India"] }), ['intitle:"akvan" cyclone 2026']);
  // numbered systems have no article name to search for
  assert.deepEqual(articleQueries({ type: "TC", year: 2026, name: "03-20262027", places: ["Fiji"] }), ["2026 fiji cyclone", "intitle:cyclone fiji 2026"]);
  assert.equal(articleQueries({ type: "FL", year: 2026, places: ["Thailand"] })[0], "2026 thailand flood");
});

test("Wikipedia: which search results are about the event", () => {
  const thai = { type: "FL", year: 2026, places: ["Thailand"] };
  assert.ok(plausible({ title: "2026 Bangkok floods", intro: "Floods hit Bangkok, Thailand, in ..." }, thai), "country in the intro");
  assert.ok(!plausible({ title: "Floods in Thailand", intro: "" }, thai), "general article, no year");
  assert.ok(!plausible({ title: "2026 in Thailand", intro: "" }, thai), "not a flood article");
  assert.ok(!plausible({ title: "2026 Bangkok floods", intro: "Floods hit Bangkok." }, { ...thai, places: ["Vietnam"] }));
  assert.ok(plausible({ title: "2025–26 Central American drought", intro: "Costa Rica" }, { type: "DR", year: 2026, places: ["Costa Rica"] }));
  const akvan = { type: "TC", year: 2026, name: "Akvan" };
  assert.ok(plausible({ title: "Cyclone Akvan", intro: "" }, akvan));
  assert.ok(!plausible({ title: "2026 North Indian Ocean cyclone season", intro: "Akvan" }, akvan));
});

test("Outlets: words for a disaster", () => {
  assert.deepEqual(eventWords({ type: "TC", label: "Cyclone Kaani", country: "" }, { cleanCountry }), ["Kaani"]);
  assert.deepEqual(eventWords({ type: "DR", label: "Drought", country: "Belize, Costa Rica, , Cuba" }, { cleanCountry }), ["Belize", "Costa Rica", "Cuba"]);
  assert.deepEqual(eventWords({ type: "FL", label: "Flood", country: "Islamic Republic of Iran" }, { cleanCountry }), ["Iran"]);
});

test("Outlets: headline matching avoids look-alikes", () => {
  const h = (title) => ({ title, t: 10, link: title, outlet: "bbc" });
  const items = [
    h("Mexico: Deadly floods hit Baja California"),
    h("Thousands flood Mexico streets in protest over election rules"),
    h("Woman rescued as storm hits coast"),
    h("Omani coast braces for storm"),
    h("Tropical cyclone in Indian Ocean makes history"),
    h("Indian monsoon floods kill 12"),
  ];
  const fl = (words) => aboutEvent(items, { words, typeRe: OUTLET_TYPE_RE.FL, since: 0 }).count;
  const tc = (words) => aboutEvent(items, { words, typeRe: TYPE_RE.TC, since: 0 }).count;
  assert.equal(fl(["Mexico"]), 1, "protest headline is not a flood");
  assert.equal(tc(["Oman"]), 1, "'woman' is not Oman, 'Omani' is");
  assert.equal(tc(["India"]), 0, "'Indian Ocean' is not India");
  assert.equal(fl(["India"]), 1, "'Indian monsoon' is");
});
