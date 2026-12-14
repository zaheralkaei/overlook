// Orchestrates one collection run. `store` is any {get(key), set(key, value)}:
// JSON files on disk (lib/filestore.mjs), both on GitHub Actions and locally.
import { buildSeen } from "./seen.mjs";
import { buildFirst } from "./first.mjs";
import { buildRight } from "./right.mjs";
import { quakeMarkets } from "./polymarket.mjs";
import { setDeadline } from "./wikipedia.mjs";
import { buildNews } from "./news.mjs";
import { buildCalibration } from "./calibration.mjs";
import { buildFunding } from "./funding.mjs";
import { buildWikiWorld } from "./wikiworld.mjs";
import { trending } from "./social.mjs";
import { updateGdelt } from "./gdelt.mjs";
import { updateHeadlines, topStories, latest as latestHeadlines, aboutEvent, eventWords, OUTLET_TYPE_RE, googleNews, searchTrends, mastodonLinks, FEEDS } from "./outlets.mjs";
import { TYPE_RE, cleanCountry } from "./seen.mjs";
import { buildManifoldScores, buildKalshiScores, kalshiOpen, matchWithPolymarket } from "./othermarkets.mjs";

const WW_COUNTRIES = ["US", "GB", "IN", "DE", "FR", "BR", "JP", "MX", "KR", "ID"];

/** Re-use a cached value until it is older than maxAgeMs; otherwise rebuild (falling back to the old value). */
async function cached(store, key, maxAgeMs, fn, { fresh = () => true } = {}) {
  const prev = await store.get(key);
  if (prev && Date.now() - prev.at < maxAgeMs && fresh(prev.value)) return prev.value;
  try {
    const value = await fn();
    await store.set(key, { at: Date.now(), value });
    return value;
  } catch (err) {
    console.warn(`[build] ${key} failed, keeping previous:`, err.message);
    return prev?.value ?? null;
  }
}
const yesterdayUtc = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);

/** Refresh "what each country reads" once per day (after the date changes). */
export async function refreshWikiWorld(store) {
  return cached(store, "wikiworld", 26 * 3600 * 1000, () => buildWikiWorld({ countries: WW_COUNTRIES }), {
    fresh: (v) => v?.date >= new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10) && v?.countries?.some((c) => c.articles?.length),
  });
}

/** Only what the page needs from the funding data. */
function slimFunding(f) {
  return {
    year: f.year,
    totals: f.totals,
    plans: f.plans.map(({ id, name, shortName, type, countries, requirements, funding, percentFunded, url }) => ({ id, name, shortName, type, countries, requirements, funding, percentFunded, url })),
    byIso3: f.byIso3,
  };
}
import { median, ymd, FIRST_WINDOW } from "./util.mjs";

const MINUTE = 60 * 1000;
const TYPE_ORDER = ["EQ", "TC", "FL", "VO", "WF", "DR"];

/** Keep a record of how long each disaster took to be noticed, per source. */
function updateNotice(cache = {}, events = []) {
  const next = { ...cache };
  const lag = (t, start) => (t && t >= start - 10 * MINUTE ? Math.max(0, (t - start) / MINUTE) : null);
  for (const e of events) {
    const prev = next[e.key] || {};
    const n = e.news?.firstAfterStart;
    next[e.key] = {
      key: e.key,
      type: e.type,
      typeLabel: e.typeLabel,
      label: e.label,
      alert: e.alert,
      start: e.start,
      newsLagMin: n ? (n.t - e.start) / MINUTE : prev.newsLagMin ?? null,
      newsSource: n ? n.source : prev.newsSource ?? null,
      wikiLagMin: lag(e.wiki?.created, e.start) ?? prev.wikiLagMin ?? null,
      gdeltLagMin: lag(e.gdelt?.first, e.start) ?? prev.gdeltLagMin ?? null,
      socialLagMin: lag(e.social?.first, e.start) ?? prev.socialLagMin ?? null,
      outletsLagMin: lag(e.outlets?.first, e.start) ?? prev.outletsLagMin ?? null,
      gnewsLagMin: (e.gnews && !e.gnews.capped ? lag(e.gnews.first, e.start) : null) ?? prev.gnewsLagMin ?? null,
    };
  }
  for (const [k, v] of Object.entries(next)) if (v.start < Date.now() - 120 * 24 * 60 * MINUTE) delete next[k];
  return next;
}

function noticeSummary(notice) {
  const list = Object.values(notice);
  const events = list.filter((r) => ["newsLagMin", "wikiLagMin", "gdeltLagMin", "socialLagMin", "outletsLagMin", "gnewsLagMin"].some((f) => r[f] != null));
  return { events };
}

/** What happened to each section in the last run, for health.json. */
export const runLog = [];

// How many items each section produced, for health.json (a section that
// "works" but returns nothing is a sign a source has gone quiet).
const COUNT = {
  markets: (o) => o.length,
  news: (o) => o.stories?.length,
  calibration: (o) => o.n,
  seen: (o) => o.events?.length,
  first: (o) => o.races?.length,
  right: (o) => o.scorecard?.markets?.length,
  funding: (o) => o.plans?.length,
  manifold: (o) => o.n,
  "kalshi scores": (o) => o.n,
  outlets: (o) => o.outletsOk?.length,
  gdelt: (o) => o.mood?.cells?.length,
};
function countItems(name, out) {
  if (out == null) return null;
  if (COUNT[name]) return COUNT[name](out) ?? null;
  if (typeof out === "number") return out;
  if (Array.isArray(out)) return out.length;
  if (Array.isArray(out.events)) return out.events.length;
  return null;
}

async function section(name, fn, fallback) {
  const t = Date.now();
  try {
    const out = await fn();
    console.log(`[build] ${name} ok in ${Date.now() - t} ms`);
    runLog.push({ name, ok: true, ms: Date.now() - t, items: countItems(name, out) });
    return out;
  } catch (err) {
    console.error(`[build] ${name} failed:`, err);
    runLog.push({ name, ok: false, ms: Date.now() - t, error: String(err?.message || err).slice(0, 300) });
    return fallback;
  }
}

/**
 * @param {object} opts
 * @param {{get:Function,set:Function}} opts.store
 * @param {number} [opts.maxNewRaces]  earthquakes to (re)compute this run
 * @param {number} [opts.maxNewScored] resolved markets to score this run
 */
export async function build({ store, maxNewRaces = 3, maxNewScored = 4, maxWiki = 10, maxNewBets = 6, maxSocial = 12, closedPages = 3, seedCaches, wikiBudgetMs, withWikiWorld = false, gdeltSeedHours = 0, gdeltBudgetMs = 8000, seedMarkets = false, maxGnews = 8 }) {
  if (wikiBudgetMs) setDeadline(Date.now() + wikiBudgetMs);
  const prev = (await store.get("snapshot")) || {};
  let caches = await store.get("caches");
  if (!caches && seedCaches) caches = await seedCaches().catch(() => null);
  caches = caches || {};
  // Sections added after the first deploy: start them from the bundled history.
  const outdatedRaces = Object.values(caches.first || {}).some((r) => r.version !== 2);
  const seenWithoutSocial = Object.keys(caches.seen || {}).length && !Object.values(caches.seen).some((e) => "socialAt" in e);
  if (seedCaches && (!caches.calib || !caches.notice || !caches.manifold || !caches.kalshi || outdatedRaces || seenWithoutSocial)) {
    const seed = await seedCaches().catch(() => null);
    if (seed) {
      // Data shape changed in an update: take the freshly collected bundled history instead.
      if (outdatedRaces && seed.first) caches.first = seed.first;
      if (seenWithoutSocial && seed.seen) caches.seen = seed.seen;
      caches.calib = caches.calib || seed.calib;
      caches.notice = caches.notice || seed.notice;
      caches.manifold = caches.manifold || seed.manifold;
      caches.kalshi = caches.kalshi || seed.kalshi;
    }
  }

  const markets = await section("markets", () => quakeMarkets({ closedPages }), []);

  const [news, calib, seen, first, right, funding, socialTrends, manifold, kalshi, kOpen] = await Promise.all([
    section("news", () => buildNews(), null),
    section("calibration", () => buildCalibration({ cache: caches.calib, maxNew: maxNewBets }), null),
    section("seen", () => buildSeen({ cache: caches.seen, maxWiki, maxSocial, store }), null),
    section("first", () => buildFirst({ cache: caches.first, markets, maxNew: maxNewRaces }), null),
    section("right", () => buildRight({ store, markets, cache: caches.right, maxNew: maxNewScored }), null),
    section("funding", () => cached(store, "funding", 6 * 3600 * 1000, () => buildFunding()), null),
    section("social trends", () => trending(), null),
    section("manifold", () => buildManifoldScores(seedMarkets ? { cache: caches.manifold, maxNew: 120, maxFeeds: 7, feedLimit: 250, feedPages: 4 } : { cache: caches.manifold, maxNew: 6 }), null),
    section("kalshi scores", () => buildKalshiScores(seedMarkets ? { cache: caches.kalshi, maxNew: 60, maxFeeds: 7, maxPages: 3 } : { cache: caches.kalshi, maxNew: 4 }), null),
    section("kalshi open", async () => {
      const prevOpen = (await store.get("kalshi-open")) || undefined;
      const k = await kalshiOpen({ cache: prevOpen });
      if (k !== prevOpen) await store.set("kalshi-open", k);
      return k;
    }, null),
  ]);
  // What each country reads: ~20 slow Wikipedia calls, so it runs in the daily job (or the seed).
  const wikiWorld = withWikiWorld
    ? await section("wiki world", () => refreshWikiWorld(store), null)
    : (await store.get("wikiworld"))?.value || null;

  // Same question on Polymarket and Kalshi
  if (news && kOpen) {
    try {
      const pairs = matchWithPolymarket(news.betOptions || [], kOpen);
      const perEvent = {};
      news.agreement = pairs
        .filter((p) => (perEvent[p.polymarket.url] = (perEvent[p.polymarket.url] || 0) + 1) <= 2)
        .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference))
        .slice(0, 10);
    } catch (err) {
      console.warn("[build] agreement", err.message);
    }
  }
  if (news) delete news.betOptions;

  // News outlets (RSS), Google News per disaster, search trends, Mastodon
  const outlets = await section("outlets", async () => {
    const { state: hs, outletsOk } = await updateHeadlines(await store.get("headlines"));
    await store.set("headlines", hs);
    return { items: hs.items, outletsOk };
  }, null);
  const [trends, mastodon] = await Promise.all([
    section("search trends", () => cached(store, "search-trends", 3600 * 1000, () => searchTrends(WW_COUNTRIES)), null),
    section("mastodon", () => mastodonLinks(12), null),
  ]);
  if (seen) {
    await section("google news", async () => {
      const gcache = (await store.get("gnews")) || {};
      const TYPE_WORD = { EQ: "earthquake", TC: "cyclone", FL: "flood", VO: "volcano", DR: "drought", WF: "wildfire" };
      let budget = maxGnews;
      const todo = seen.events.filter((e) => !gcache[e.key] || Date.now() - gcache[e.key].at > 6 * 3600 * 1000)
        .sort((a, b) => b.severity - a.severity);
      await Promise.all(todo.map(async (e) => {
        if (budget-- <= 0) return;
        const name = e.type === "TC" || e.type === "VO" ? e.label.replace(/^Cyclone\s+|\s+eruption$/gi, "") : "";
        const q = name ? `${name} ${TYPE_WORD[e.type]}` : `${TYPE_WORD[e.type]} ${cleanCountry(e.country)}`;
        try {
          const days = Math.min(30, Math.max(1, Math.ceil((Date.now() - e.start) / 864e5) + 1));
          const prevG = gcache[e.key];
          const g = { ...(await googleNews(q, { days })), query: q, at: Date.now() };
          // Same window for every disaster: articles in its first 3 days. While
          // they run that is the whole count; afterwards one dated search, kept.
          if (Date.now() < e.start + FIRST_WINDOW) Object.assign(g, { first3d: g.count, first3dCapped: g.capped });
          else if (prevG?.first3dFinal) Object.assign(g, { first3d: prevG.first3d, first3dCapped: prevG.first3dCapped, first3dFinal: true });
          else if (!e.window?.tooOld) {
            const w = await googleNews(q, { after: ymd(e.start), before: ymd(e.start + FIRST_WINDOW) });
            Object.assign(g, { first3d: w.count, first3dCapped: w.capped, first3dFinal: true });
          }
          gcache[e.key] = g;
        } catch (err) {
          console.warn("[gnews]", err.message);
        }
      }));
      for (const k of Object.keys(gcache)) if (!seen.events.some((e) => e.key === k)) delete gcache[k];
      await store.set("gnews", gcache);
      for (const e of seen.events) {
        if (gcache[e.key]) { const { at, ...g } = gcache[e.key]; e.gnews = g; }
        // Only count outlet headlines for disasters that started after our archive began.
        const archiveStart = outlets?.items?.length ? Math.min(...outlets.items.map((i) => i.t)) : Infinity;
        if (outlets && e.start >= archiveStart) {
          e.outlets = aboutEvent(outlets.items, { words: eventWords(e, { cleanCountry }), typeRe: OUTLET_TYPE_RE[e.type] || TYPE_RE[e.type], since: e.start - 3600 * 1000, windowEnd: e.start + FIRST_WINDOW });
        }
      }
      return seen.events.filter((e) => e.gnews?.count > 0).length; // disasters with Google News results
    }, null);
  }

  // World news (GDELT): mood map + articles about each current disaster.
  const gdelt = await section("gdelt", async () => {
    let st = await store.get("gdelt-state");
    if (!st && seedCaches) st = (await seedCaches().catch(() => null))?.gdeltState || null; // start from the bundled 24 h
    const evs = (seen?.events || prev.seen?.events || []).filter((e) => e.lat != null).map(({ key, type, lat, lon, start }) => ({ key, type, lat, lon, start }));
    const out = await updateGdelt(st, { events: evs, seedHours: gdeltSeedHours, budgetMs: gdeltSeedHours ? 10 * 60 * 1000 : gdeltBudgetMs });
    await store.set("gdelt-state", out.state);
    return out;
  }, null);
  if (seen && gdelt?.perEvent) {
    for (const e of seen.events) if (gdelt.perEvent[e.key]) e.gdelt = gdelt.perEvent[e.key];
  }

  const notice = updateNotice(caches.notice, seen?.events);
  const snapshot = {
    generatedAt: Date.now(),
    news: news || prev.news || null,
    seen: seen ? { events: seen.events } : prev.seen || { events: [] },
    first: first ? { races: first.races, leaderboard: first.leaderboard, pending: first.pending } : prev.first || { races: [] },
    notice: noticeSummary(notice),
    predictions: calib ? (({ cache, ...rest }) => rest)(calib) : prev.predictions || null,
    predictionsManifold: manifold ? (({ cache, ...rest }) => rest)(manifold) : prev.predictionsManifold || null,
    predictionsKalshi: kalshi ? (({ cache, ...rest }) => rest)(kalshi) : prev.predictionsKalshi || null,
    right: right ? { live: right.live, scorecard: right.scorecard } : prev.right || { live: [], scorecard: { markets: [] } },
    funding: funding ? slimFunding(funding) : prev.funding || null,
    gdelt: gdelt?.mood?.cells?.length ? { mood: gdelt.mood } : prev.gdelt || null,
    wikiWorld: wikiWorld || prev.wikiWorld || null,
    socialTrends: socialTrends?.length ? socialTrends : prev.socialTrends || null,
    headlines: outlets ? { top: topStories(outlets.items), latest: latestHeadlines(outlets.items, 60), outlets: FEEDS.map(({ id, name, region, country }) => ({ id, name, region, country, ok: outlets.outletsOk.includes(id) })) } : prev.headlines || null,
    searchTrends: trends?.length ? trends : prev.searchTrends || null,
    mastodon: mastodon?.length ? mastodon : prev.mastodon || null,
  };
  await store.set("caches", {
    seen: seen?.cache || caches.seen || {},
    first: first?.cache || caches.first || {},
    right: right?.cache || caches.right || {},
    calib: calib?.cache || caches.calib || {},
    manifold: manifold?.cache || caches.manifold || {},
    kalshi: kalshi?.cache || caches.kalshi || {},
    notice,
  });
  await store.set("snapshot", snapshot);
  return { snapshot, caches: { ...(await store.get("caches")), gdeltState: await store.get("gdelt-state") } };
}
