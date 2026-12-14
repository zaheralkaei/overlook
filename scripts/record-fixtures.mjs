// Saves small real responses from the sources into test/fixtures, for the
// offline tests (npm test). Rerun when a source changes its format on
// purpose, then check the diff:
//   node scripts/record-fixtures.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchJSON, fetchText, ymd, DAY } from "../lib/util.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
await mkdir(dir, { recursive: true });
const save = async (name, body) => {
  await writeFile(join(dir, name), typeof body === "string" ? body : JSON.stringify(body, null, 1) + "\n");
  console.log("saved", name);
};

/** Keep the first `n` items of an RSS/Atom feed, plus the header and footer. */
function trimFeed(xml, n, pick = () => true) {
  const items = [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const first = xml.search(/<(item|entry)[\s>]/i);
  const last = xml.lastIndexOf(items.at(-1)) + items.at(-1).length;
  return xml.slice(0, first) + items.filter(pick).slice(0, n).join("\n") + xml.slice(last);
}

async function step(name, fn) {
  try {
    await fn();
  } catch (err) {
    console.warn(`!! ${name}: ${err.message}`);
  }
}

// GDACS 7-day RSS: a mix of types and alert levels.
await step("gdacs rss", async () => {
  const xml = await fetchText("https://www.gdacs.org/xml/rss_7d.xml", { timeout: 60000 });
  const seen = {};
  await save("gdacs-rss.xml", trimFeed(xml, 12, (it) => {
    const k = `${it.match(/<gdacs:eventtype>(\w+)/)?.[1]}-${it.match(/<gdacs:alertlevel>(\w+)/)?.[1]}`;
    seen[k] = (seen[k] || 0) + 1;
    return seen[k] <= 2;
  }));
});

// GDACS search API: the orange/red list (small).
await step("gdacs search", async () => {
  const qs = `eventlist=EQ;TC;FL;VO;DR;WF&fromDate=${ymd(Date.now() - 30 * DAY)}&toDate=${ymd(Date.now() + DAY)}&alertlevel=orange;red`;
  const j = await fetchJSON(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?${qs}`, { timeout: 90000, retries: 1 });
  await save("gdacs-search.json", { ...j, features: j.features.slice(0, 5) });
});

// USGS: big recent quakes.
await step("usgs", async () => {
  const j = await fetchJSON(`https://earthquake.usgs.gov/fdsnws/event/1/query?starttime=${ymd(Date.now() - 60 * DAY)}&minmagnitude=6.5&format=geojson&orderby=time`, { timeout: 30000 });
  await save("usgs-quakes.json", { ...j, features: j.features.slice(0, 5) });
});

// Polymarket: earthquake events (open and closed).
await step("polymarket", async () => {
  const open = await fetchJSON("https://gamma-api.polymarket.com/events?tag_slug=earthquakes&closed=false&active=true&limit=100");
  const closed = await fetchJSON("https://gamma-api.polymarket.com/events?tag_slug=earthquakes&closed=true&limit=20&order=endDate&ascending=false");
  const slim = (e) => ({
    slug: e.slug, title: e.title, description: e.description, startDate: e.startDate, endDate: e.endDate,
    closed: e.closed, volume: e.volume,
    markets: (e.markets || []).map(({ groupItemTitle, clobTokenIds, outcomePrices, closed }) => ({ groupItemTitle, clobTokenIds, outcomePrices, closed })),
  });
  await save("polymarket-quakes.json", [...open.slice(0, 4), ...closed.slice(0, 4)].map(slim));
});

// News outlet feeds: plain RSS, RDF, and Atom-style.
for (const [name, url] of [
  ["feed-bbc.xml", "https://feeds.bbci.co.uk/news/world/rss.xml"],
  ["feed-dw.xml", "https://rss.dw.com/rdf/rss-en-world"],
  ["feed-allafrica.xml", "https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf"],
]) {
  await step(name, async () => save(name, trimFeed(await fetchText(url, { timeout: 30000 }), 5)));
}
