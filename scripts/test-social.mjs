// Smoke test for lib/social.mjs (Bluesky + EMSC felt reports). Live network calls.
//   node scripts/test-social.mjs
import * as social from "../lib/social.mjs";
import { regionOf } from "../lib/usgs.mjs";
import { fetchJSON, MIN } from "../lib/util.mjs";

const fmt = (t) => (t ? new Date(t).toISOString().replace(".000Z", "Z") : "—");
const lag = (t, t0) => (t ? `${((t - t0) / MIN).toFixed(1)} min after` : "");
const short = (s, n = 110) => String(s || "").replace(/\s+/g, " ").slice(0, n);

async function step(label, fn) {
  social.resetCallCount();
  const t = Date.now();
  try {
    const out = await fn();
    const c = social.callCount();
    console.log(`  [${label}: ${Date.now() - t} ms, ${c.total} HTTP call(s) — bsky ${c.bsky}, emsc ${c.emsc}]\n`);
    return out;
  } catch (err) {
    console.log(`  !! ${label} failed after ${Date.now() - t} ms: ${err.message}\n`);
    return null;
  }
}

function showPost(label, p, t0) {
  if (!p) return console.log(`  ${label}: none`);
  console.log(`  ${label}: ${fmt(p.t)} ${t0 ? `(${lag(p.t, t0)})` : ""} @${p.author}`);
  console.log(`      "${short(p.text)}"`);
  console.log(`      ${p.url}`);
}

function showFelt(f, t0) {
  if (!f) return console.log("  EMSC: no matching event");
  console.log(`  EMSC ${f.emscId} M${f.mag} ${f.region}  (origin Δ ${((f.emscTime - t0) / 1000).toFixed(1)} s vs USGS)`);
  console.log(`  testimonies: ${f.testimonies}; first felt report: ${fmt(f.firstTestimony)} ${f.firstTestimony ? `(${lag(f.firstTestimony, t0)})` : ""}`);
  console.log(`  ${f.url}`);
}

const total = Date.now();

console.log("== Bluesky trending");
const topics = await step("trending", () => social.trending());
for (const x of (topics || []).slice(0, 8)) {
  console.log(`  • ${x.title}${x.postCount != null ? ` (${x.postCount} posts)` : ""} — ${short(x.description, 80)}`);
  console.log(`    ${x.url}`);
}

// ---- The M7.7 Panama earthquake, ~6 weeks ago ----
const PANAMA = { time: Date.parse("2026-10-09T17:56:05Z"), lat: 7.58, lon: -80.77, mag: 7.7, place: "Panama" };

console.log("\n== countPosts('earthquake Panama') — first 2 h after the Panama M7.7");
const c1 = await step("countPosts 2h", () =>
  social.countPosts("earthquake Panama", { since: PANAMA.time, until: PANAMA.time + 120 * MIN }),
);
if (c1) {
  console.log(`  count ${c1.count} (capped ${c1.capped}), relevant ${c1.relevant}${c1.estimated ? " (estimated)" : ""}`);
  showPost("first ", c1.first, PANAMA.time);
  showPost("latest", c1.latest, PANAMA.time);
}

console.log("\n== countPosts('earthquake Panama') — whole day 2026-10-09 and the day before");
for (const [a, b] of [["2026-10-08", "2026-10-09"], ["2026-10-09", "2026-10-10"]]) {
  const c = await step(`countPosts ${a}`, () =>
    social.countPosts("earthquake Panama", { since: `${a}T00:00:00Z`, until: `${b}T00:00:00Z` }),
  );
  if (c) console.log(`  ${a}: count ${c.count}, relevant ≈${c.relevant}, first ${fmt(c.first?.t)}`);
}

console.log("\n== firstPostAfter — Panama M7.7");
const f1 = await step("firstPostAfter Panama", () => social.firstPostAfter("earthquake Panama", PANAMA.time));
showPost("first post", f1, PANAMA.time);
const f1es = await step("firstPostAfter Panama (es)", () => social.firstPostAfter("sismo Panamá", PANAMA.time));
showPost("first post (sismo Panamá)", f1es, PANAMA.time);

console.log("\n== feltReports — Panama M7.7");
const e1 = await step("feltReports Panama", () => social.feltReports(PANAMA));
showFelt(e1, PANAMA.time);

// ---- A recent M5.5+ quake from the USGS weekly feed (largest one) ----
const feed = await fetchJSON("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson");
const recent = feed.features
  .filter((f) => f.properties.mag >= 5.5)
  .sort((a, b) => b.properties.mag - a.properties.mag)[0];
if (recent) {
  const q = {
    time: recent.properties.time,
    lat: recent.geometry.coordinates[1],
    lon: recent.geometry.coordinates[0],
    mag: recent.properties.mag,
    place: recent.properties.place,
  };
  const country = regionOf(q.place);
  console.log(`\n== Recent: M${q.mag} ${q.place} at ${fmt(q.time)} (USGS ${recent.id})`);
  const f2 = await step("firstPostAfter recent", () => social.firstPostAfter(`earthquake ${country}`, q.time));
  showPost(`first post ("earthquake ${country}")`, f2, q.time);
  const c2 = await step("countPosts recent 6h", () =>
    social.countPosts(`earthquake ${country}`, { since: q.time, until: q.time + 6 * 60 * MIN }),
  );
  if (c2) console.log(`  posts in first 6 h: ${c2.count}, relevant ${c2.relevant}${c2.estimated ? " (estimated)" : ""}`);
  const e2 = await step("feltReports recent", () => social.feltReports(q));
  showFelt(e2, q.time);
}

console.log(`\nTotal ${((Date.now() - total) / 1000).toFixed(1)} s`);
