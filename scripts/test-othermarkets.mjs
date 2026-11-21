// Live test for lib/othermarkets.mjs: Manifold scoring (seed + incremental run)
// and Kalshi vs Polymarket matching. Usage: node scripts/test-othermarkets.mjs [maxNew]
import { buildManifoldScores, buildKalshiScores, kalshiOpen, matchWithPolymarket } from "../lib/othermarkets.mjs";

// Count HTTP calls per host.
const calls = {};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const host = new URL(String(url)).host;
  calls[host] = (calls[host] || 0) + 1;
  return realFetch(url, opts);
};
const resetCalls = () => { for (const k of Object.keys(calls)) delete calls[k]; };
const pct = (x) => (x == null ? "-" : `${Math.round(x * 100)}%`);
async function timed(label, fn) {
  resetCalls();
  const t = Date.now();
  const out = await fn();
  console.log(`\n[${label}] ${((Date.now() - t) / 1000).toFixed(1)} s, HTTP calls: ${JSON.stringify(calls)}`);
  return out;
}

/* ---------------- Manifold ---------------- */
const seedN = Number(process.argv[2]) || 80;
const seed = await timed(`manifold seed maxNew=${seedN}`, () =>
  buildManifoldScores({ maxNew: seedN, maxFeeds: 7, feedLimit: 250, feedPages: 4, concurrency: 6 }),
);
console.log(`n=${seed.n} favouriteWon=${seed.favouriteWon} rate=${pct(seed.rate)} pending=${seed.pending} skipped=${Object.keys(seed.cache.skipped).length}`);
console.log("topics:", seed.topics.map((t) => `${t.key} ${t.favouriteWon}/${t.n} (${pct(t.rate)})`).join(", "));
console.log("calibration:");
for (const b of seed.calibration) console.log(`  ${b.lo.toFixed(1)}-${b.hi.toFixed(1)}  n=${String(b.n).padStart(3)}  predicted ${pct(b.predicted)}  happened ${pct(b.happened)}`);
console.log("upsets:");
for (const u of seed.upsets) console.log(`  ${pct(u.favouriteChance)} ${u.favourite} -> ${u.winner} [${u.topic}] ${u.title}`);
console.log("recent:");
for (const r of seed.recent.slice(0, 5)) console.log(`  ${new Date(r.closed).toISOString().slice(0, 10)} [${r.topic}] ${r.favourite} ${pct(r.favouriteChance)} won=${r.favouriteWon} ${r.title}`);

const inc = await timed("manifold incremental maxNew=8", () => buildManifoldScores({ cache: seed.cache, maxNew: 8 }));
console.log(`n=${inc.n} (+${inc.n - seed.n}) rate=${pct(inc.rate)} pending=${inc.pending} cache size=${(JSON.stringify(inc.cache).length / 1024).toFixed(0)} kB`);
// force a feed refresh too, to time the worst case of a normal run
const staleFeeds = Object.fromEntries(Object.keys(inc.cache.feeds).map((k) => [k, 0]));
const inc2 = await timed("manifold incremental maxNew=8 + 1 feed refresh", () =>
  buildManifoldScores({ cache: { ...inc.cache, feeds: staleFeeds }, maxNew: 8 }),
);
console.log(`n=${inc2.n} (+${inc2.n - inc.n}) pending=${inc2.pending}`);

/* ---------------- Kalshi settled (optional scoring) ---------------- */
const ks = await timed("kalshi scores seed maxNew=40", () => buildKalshiScores({ maxNew: 40, maxFeeds: 8, maxPages: 3, concurrency: 3 }));
console.log(`n=${ks.n} favouriteWon=${ks.favouriteWon} rate=${pct(ks.rate)} pending=${ks.pending} skipped=${Object.keys(ks.cache.skipped).length}`);
console.log("topics:", ks.topics.map((t) => `${t.key} ${t.favouriteWon}/${t.n} (${pct(t.rate)})`).join(", "));
console.log("calibration:", ks.calibration.map((b) => `${b.lo.toFixed(1)}: ${pct(b.predicted)}->${pct(b.happened)} (n=${b.n})`).join(" | "));
for (const r of ks.recent.slice(0, 6)) console.log(`  ${new Date(r.closed).toISOString().slice(0, 10)} [${r.topic}] fav ${r.favourite} ${pct(r.favouriteChance)} -> ${r.winner} ${r.title}`);
for (const u of ks.upsets) console.log(`  upset: ${pct(u.favouriteChance)} ${u.favourite} -> ${u.winner} [${u.topic}] ${u.title}`);
const ks2 = await timed("kalshi scores incremental maxNew=6", () => buildKalshiScores({ cache: ks.cache, maxNew: 6 }));
console.log(`n=${ks2.n} (+${ks2.n - ks.n}) pending=${ks2.pending}`);

/* ---------------- Kalshi vs Polymarket ---------------- */
// Minimal copy of news.mjs summarise() (not exported there), plus endDate.
const parse = (v) => (Array.isArray(v) ? v : (() => { try { return JSON.parse(v); } catch { return []; } })());
const SKIP_TAGS = new Set(["sports", "esports", "games", "crypto-prices", "hit-price", "up-or-down", "nba", "nfl", "soccer", "tennis", "mlb", "nhl"]);
function summarise(ev) {
  const markets = (ev.markets || []).filter((m) => m.active !== false && !m.closed);
  if (!markets.length) return null;
  const yes = (m) => Number(parse(m.outcomePrices)[0]);
  const base = { event: ev.title, endDate: ev.endDate, volume24h: Math.round(ev.volume24hr || 0), url: `https://polymarket.com/event/${ev.slug}` };
  if (markets.length === 1) {
    const m = markets[0];
    if (!/^yes$/i.test(parse(m.outcomes)[0] || "")) return null;
    return { ...base, type: "yesno", question: m.question || ev.title, chance: yes(m) };
  }
  const list = markets.filter((m) => Number.isFinite(yes(m)));
  const ladder = /(\.\.\.|_{2,}|…)/;
  if (ladder.test(ev.title) && list.length) {
    const m = [...list].sort((a, b) => Math.abs(yes(a) - 0.5) - Math.abs(yes(b) - 0.5))[0];
    const q = ev.title.replace(ladder, ` ${m.groupItemTitle || ""}`).replace(/\s+\?/, "?").replace(/\s+/g, " ").trim();
    return { ...base, endDate: m.endDate || ev.endDate, type: "yesno", question: q, chance: yes(m) };
  }
  const fav = list.sort((a, b) => yes(b) - yes(a))[0];
  if (!fav) return null;
  return { ...base, type: "options", question: ev.title, leader: fav.groupItemTitle || fav.question, chance: yes(fav) };
}

const polyBets = await timed("polymarket top 60", async () => {
  const evs = await (await fetch("https://gamma-api.polymarket.com/events?active=true&closed=false&order=volume24hr&ascending=false&limit=60")).json();
  const out = [];
  for (const ev of evs) {
    const tags = (ev.tags || []).map((t) => t.slug);
    if (tags.some((t) => SKIP_TAGS.has(t))) continue;
    if (/\b(vs\.?|up or down|price of)\b/i.test(ev.title)) continue;
    const s = summarise(ev);
    if (s) out.push(s);
  }
  return out;
});
console.log(`${polyBets.length} world-event bets:`, polyBets.map((b) => b.question).join(" | "));

const kalshi = await timed("kalshiOpen", () => kalshiOpen());
console.log(`${kalshi.events.length} Kalshi events via ${kalshi.source} (${kalshi.calls} calls), cache size ${(JSON.stringify(kalshi).length / 1024).toFixed(0)} kB`);
const again = await timed("kalshiOpen (cached)", () => kalshiOpen({ cache: kalshi }));
console.log(`cached: ${again.events.length} events, ${again.calls} calls`);

const t = Date.now();
const pairs = matchWithPolymarket(polyBets, kalshi);
console.log(`\n[match] ${Date.now() - t} ms, ${pairs.length} pairs`);
for (const p of pairs) {
  const opt = p.polymarket.leader ? ` — option "${p.polymarket.leader}" / "${p.kalshi.leader}"` : "";
  console.log(`  ${p.question}${opt}\n    Polymarket ${pct(p.polymarket.chance)}  Kalshi ${pct(p.kalshi.chance)}  diff ${(p.difference * 100).toFixed(1)} pts  (${p.kalshi.title})\n    ${p.kalshi.url}`);
}
