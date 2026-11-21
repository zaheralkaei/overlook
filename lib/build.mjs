// Orchestrates one collection run. `store` is any {get(key), set(key, value)}:
// Netlify Blobs in production, the local filesystem in development.
import { buildSeen } from "./seen.mjs";
import { buildFirst } from "./first.mjs";
import { buildRight } from "./right.mjs";
import { quakeMarkets } from "./polymarket.mjs";
import { setDeadline } from "./wikipedia.mjs";
import { buildNews } from "./news.mjs";

async function section(name, fn, fallback) {
  const t = Date.now();
  try {
    const out = await fn();
    console.log(`[build] ${name} ok in ${Date.now() - t} ms`);
    return out;
  } catch (err) {
    console.error(`[build] ${name} failed:`, err);
    return fallback;
  }
}

/**
 * @param {object} opts
 * @param {{get:Function,set:Function}} opts.store
 * @param {number} [opts.maxNewRaces]  earthquakes to (re)compute this run
 * @param {number} [opts.maxNewScored] resolved markets to score this run
 */
export async function build({ store, maxNewRaces = 3, maxNewScored = 4, maxWiki = 10, closedPages = 3, seedCaches, wikiBudgetMs }) {
  if (wikiBudgetMs) setDeadline(Date.now() + wikiBudgetMs);
  const prev = (await store.get("snapshot")) || {};
  let caches = await store.get("caches");
  if (!caches && seedCaches) caches = await seedCaches().catch(() => null);
  caches = caches || {};

  const markets = await section("markets", () => quakeMarkets({ closedPages }), []);

  const [news, seen, first, right] = await Promise.all([
    section("news", () => buildNews(), null),
    section("seen", () => buildSeen({ cache: caches.seen, maxWiki }), null),
    section("first", () => buildFirst({ cache: caches.first, markets, maxNew: maxNewRaces }), null),
    section("right", () => buildRight({ store, markets, cache: caches.right, maxNew: maxNewScored }), null),
  ]);

  const snapshot = {
    generatedAt: Date.now(),
    news: news || prev.news || null,
    seen: seen ? { events: seen.events } : prev.seen || { events: [] },
    first: first ? { races: first.races, leaderboard: first.leaderboard, pending: first.pending } : prev.first || { races: [] },
    right: right ? { live: right.live, scorecard: right.scorecard } : prev.right || { live: [], scorecard: { markets: [] } },
  };
  await store.set("caches", {
    seen: seen?.cache || caches.seen || {},
    first: first?.cache || caches.first || {},
    right: right?.cache || caches.right || {},
  });
  await store.set("snapshot", snapshot);
  return { snapshot, caches: await store.get("caches") };
}
