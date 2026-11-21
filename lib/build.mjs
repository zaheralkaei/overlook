// Orchestrates one collection run. `store` is any {get(key), set(key, value)}:
// Netlify Blobs in production, the local filesystem in development.
import { buildSeen } from "./seen.mjs";
import { buildFirst } from "./first.mjs";
import { buildRight } from "./right.mjs";
import { quakeMarkets } from "./polymarket.mjs";
import { setDeadline } from "./wikipedia.mjs";
import { buildNews } from "./news.mjs";
import { buildCalibration } from "./calibration.mjs";
import { median } from "./util.mjs";

const MINUTE = 60 * 1000;
const TYPE_ORDER = ["EQ", "TC", "FL", "VO", "WF", "DR"];

/** Keep a record of how long each disaster took to be noticed. */
function updateNotice(cache = {}, events = []) {
  const next = { ...cache };
  for (const e of events) {
    const n = e.news?.firstAfterStart;
    const w = e.wiki?.created;
    const prev = next[e.key] || {};
    next[e.key] = {
      key: e.key,
      type: e.type,
      typeLabel: e.typeLabel,
      label: e.label,
      alert: e.alert,
      start: e.start,
      newsLagMin: n ? (n.t - e.start) / MINUTE : prev.newsLagMin ?? null,
      newsSource: n ? n.source : prev.newsSource ?? null,
      wikiLagMin: w && w >= e.start - 10 * MINUTE ? Math.max(0, (w - e.start) / MINUTE) : prev.wikiLagMin ?? null,
    };
  }
  for (const [k, v] of Object.entries(next)) if (v.start < Date.now() - 120 * 24 * 60 * MINUTE) delete next[k];
  return next;
}

function noticeSummary(notice) {
  const list = Object.values(notice);
  const byType = TYPE_ORDER.map((type) => {
    const l = list.filter((r) => r.type === type);
    if (!l.length) return null;
    const withNews = l.filter((r) => r.newsLagMin != null);
    return {
      type,
      label: l[0].typeLabel,
      n: l.length,
      withNews: withNews.length,
      medianNewsMin: median(withNews.map((r) => r.newsLagMin)),
      withWiki: l.filter((r) => r.wikiLagMin != null).length,
    };
  }).filter(Boolean);
  const events = list
    .filter((r) => r.newsLagMin != null)
    .map(({ key, type, typeLabel, label, alert, start, newsLagMin, newsSource }) => ({ key, type, typeLabel, label, alert, start, newsLagMin, newsSource }));
  return { byType, events };
}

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
export async function build({ store, maxNewRaces = 3, maxNewScored = 4, maxWiki = 10, maxNewBets = 6, closedPages = 3, seedCaches, wikiBudgetMs }) {
  if (wikiBudgetMs) setDeadline(Date.now() + wikiBudgetMs);
  const prev = (await store.get("snapshot")) || {};
  let caches = await store.get("caches");
  if (!caches && seedCaches) caches = await seedCaches().catch(() => null);
  caches = caches || {};
  // Sections added after the first deploy: start them from the bundled history.
  if (seedCaches && (!caches.calib || !caches.notice)) {
    const seed = await seedCaches().catch(() => null);
    if (seed) {
      caches.calib = caches.calib || seed.calib;
      caches.notice = caches.notice || seed.notice;
    }
  }

  const markets = await section("markets", () => quakeMarkets({ closedPages }), []);

  const [news, calib, seen, first, right] = await Promise.all([
    section("news", () => buildNews(), null),
    section("calibration", () => buildCalibration({ cache: caches.calib, maxNew: maxNewBets }), null),
    section("seen", () => buildSeen({ cache: caches.seen, maxWiki }), null),
    section("first", () => buildFirst({ cache: caches.first, markets, maxNew: maxNewRaces }), null),
    section("right", () => buildRight({ store, markets, cache: caches.right, maxNew: maxNewScored }), null),
  ]);

  const notice = updateNotice(caches.notice, seen?.events);
  const snapshot = {
    generatedAt: Date.now(),
    news: news || prev.news || null,
    seen: seen ? { events: seen.events } : prev.seen || { events: [] },
    first: first ? { races: first.races, leaderboard: first.leaderboard, pending: first.pending } : prev.first || { races: [] },
    notice: noticeSummary(notice),
    predictions: calib ? (({ cache, ...rest }) => rest)(calib) : prev.predictions || null,
    right: right ? { live: right.live, scorecard: right.scorecard } : prev.right || { live: [], scorecard: { markets: [] } },
  };
  await store.set("caches", {
    seen: seen?.cache || caches.seen || {},
    first: first?.cache || caches.first || {},
    right: right?.cache || caches.right || {},
    calib: calib?.cache || caches.calib || {},
    notice,
  });
  await store.set("snapshot", snapshot);
  return { snapshot, caches: await store.get("caches") };
}
