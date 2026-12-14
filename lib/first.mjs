// FIRST — who noticed first? For every strong earthquake (exact start time
// from seismometers), when did the news, Wikipedia and the betting market react?
import * as usgs from "./usgs.mjs";
import * as gdacs from "./gdacs.mjs";
import * as wiki from "./wikipedia.mjs";
import * as pm from "./polymarket.mjs";
import { firstPostAfter, feltReports, QUAKE_RE } from "./social.mjs";

const RACE_VERSION = 2; // bump to recompute cached races when signals change
// Automated earthquake accounts post within seconds; we want people.
const BOT_RE = /quake|seism|emsc|usgs|bot|alert|tsunami|geofon|volcan|feed|sismo/i;
const humanQuakePost = (p) => QUAKE_RE.test(p.haystack) && !BOT_RE.test(p.author || "");
import { pool, median, MIN, HOUR, DAY } from "./util.mjs";

const SOURCES = ["felt", "social", "news", "wikipedia", "market"];
const MOVE = 0.05; // a 5-point price move counts as "the market reacted"

async function marketReaction(quake, markets) {
  const T0 = quake.time;
  const relevant = markets
    .filter((m) => m.window.start <= T0 && T0 < m.window.end)
    .filter((m) => (m.kind === "weekly" || m.kind === "yearly") && quake.mag >= m.minmag)
    .sort((a, b) => b.minmag - a.minmag)
    .slice(0, 2);
  let best = null;
  let failed = 0;
  for (const m of relevant) {
    const results = await pool(m.buckets, 4, async (b) => {
      const h = await pm.history(b.token, T0 - 2 * HOUR, T0 + 12 * HOUR).catch((err) => {
        failed++;
        throw err;
      });
      if (!h.length) return null;
      let base = h[0][1];
      for (const [t, p] of h) if (t <= T0) base = p;
      // First 5-point move that still holds 30 minutes later (filters noise trades).
      for (const [t, p] of h) {
        if (t <= T0 || Math.abs(p - base) < MOVE) continue;
        const later = h.find(([t2]) => t2 >= t + 30 * MIN);
        if (later && Math.sign(later[1] - base) === Math.sign(p - base) && Math.abs(later[1] - base) >= MOVE / 2) {
          return { t, bucket: b.label, from: base, to: p };
        }
      }
      return null;
    });
    for (const r of results) {
      if (r && (!best || r.t < best.t)) best = { ...r, market: m.title, url: m.url };
    }
  }
  // A missing price history must not read as "the market never moved".
  if (failed && !best) throw new Error(`price history failed for ${failed} options`);
  return { checked: relevant.map((m) => m.title), reaction: best };
}

async function race(quake, markets) {
  const T0 = quake.time;
  const year = new Date(T0).getUTCFullYear();
  const signals = {};
  let errors = 0;

  // News (Europe Media Monitor articles linked to the GDACS event)
  let country = usgs.regionOf(quake.place);
  try {
    const cands = await gdacs.quakesOnDay(T0);
    const match = cands
      .filter((e) => Math.abs(e.start - T0) < 6 * MIN && Math.abs((e.severityValue ?? quake.mag) - quake.mag) <= 0.6)
      .sort((a, b) => Math.abs(a.start - T0) - Math.abs(b.start - T0))[0];
    if (match) {
      if (match.country) country = match.country.split(",")[0].trim();
      // +1 min floor: an article "before" the quake is a mismatched story.
      const n = await gdacs.news(match, { since: T0 + MIN });
      if (n.first) signals.news = { t: n.first.t, detail: `${n.first.source}: ${n.first.title}`, link: n.first.link, total: n.count };
    }
  } catch (err) {
    errors++;
    console.warn("[first] news", err.message);
  }

  // Wikipedia: the dedicated article's creation time
  try {
    const title = await wiki.findArticle({ type: "EQ", year, place: country });
    if (title) {
      const c = await wiki.created(title);
      // Created within a week of the quake, otherwise it is about another event.
      if (c && c >= T0 - 10 * MIN && c <= T0 + 7 * DAY) signals.wikipedia = { t: c, detail: title, link: wiki.articleUrl(title) };
    }
  } catch (err) {
    errors++;
    console.warn("[first] wiki", err.message);
  }

  // Market: first 5-point move in a related Polymarket quake market
  let marketsChecked = [];
  try {
    const { checked, reaction } = await marketReaction(quake, markets);
    marketsChecked = checked;
    if (reaction) {
      signals.market = {
        t: reaction.t,
        detail: `${reaction.market} — "${reaction.bucket}" ${Math.round(reaction.from * 100)}% → ${Math.round(reaction.to * 100)}%`,
        link: reaction.url,
      };
    }
  } catch (err) {
    errors++;
    console.warn("[first] market", err.message);
  }

  // People who felt it (EMSC LastQuake app)
  try {
    const f = await feltReports({ time: T0, lat: quake.lat, lon: quake.lon, mag: quake.mag });
    if (f?.firstTestimony && f.firstTestimony >= T0 - MIN) {
      signals.felt = { t: Math.max(T0, f.firstTestimony), detail: `${f.testimonies} people reported feeling it in the LastQuake app`, link: f.url, total: f.testimonies };
    }
  } catch (err) {
    errors++;
    console.warn("[first] felt", err.message);
  }

  // Social media: first post by a person (not a bot) mentioning the place and an earthquake word
  try {
    const place = country.replace(/\s+region$/i, "").split(/[,(]/)[0].trim();
    const p = place && place.length > 2 ? await firstPostAfter(place, T0, { windowMin: 360, match: humanQuakePost }) : null;
    if (p) signals.social = { t: p.t, detail: `@${p.author}: ${p.text.slice(0, 140)}`, link: p.url };
  } catch (err) {
    errors++;
    console.warn("[first] social", err.message);
  }

  for (const k of Object.keys(signals)) signals[k].lagMin = Math.max(0, (signals[k].t - T0) / MIN);
  const ranked = Object.entries(signals).sort((a, b) => a[1].t - b[1].t);
  return {
    id: quake.id,
    title: `M${quake.mag.toFixed(1)} — ${quake.place}`,
    mag: quake.mag,
    place: quake.place,
    country,
    time: T0,
    lat: quake.lat,
    lon: quake.lon,
    depth: quake.depth,
    tsunami: quake.tsunami,
    felt: quake.felt,
    usgs: quake.url,
    signals,
    marketsChecked,
    marketRechecked: true, // computed with the UTC-aware parser
    winner: ranked[0]?.[0] || null,
    final: errors === 0 && Date.now() - T0 > 3 * DAY,
    version: RACE_VERSION,
    computedAt: Date.now(),
  };
}

export function leaderboard(races) {
  const board = {};
  for (const s of SOURCES) {
    const lags = races.map((r) => r.signals[s]?.lagMin).filter((x) => x !== undefined);
    board[s] = {
      wins: races.filter((r) => r.winner === s).length,
      present: lags.length,
      medianLagMin: median(lags),
    };
  }
  return { races: races.length, sources: board };
}

// From this week on Polymarket wrote weekly windows in UTC, which the parser
// missed until Dec 2026, so races after it were checked without weekly markets.
const UTC_WEEKS_FROM = Date.UTC(2026, 10, 23);

/** Redo only the market check of those races (others keep their signals). */
async function recheckMarkets(races, markets, max = 4) {
  const todo = races.filter((r) => r.final && r.time >= UTC_WEEKS_FROM && !r.marketRechecked).slice(0, max);
  for (const r of todo) {
    try {
      const { checked, reaction } = await marketReaction({ time: r.time, mag: r.mag }, markets);
      r.marketsChecked = checked;
      if (reaction && (!r.signals.market || reaction.t < r.signals.market.t)) {
        r.signals.market = {
          t: reaction.t,
          detail: `${reaction.market} — "${reaction.bucket}" ${Math.round(reaction.from * 100)}% → ${Math.round(reaction.to * 100)}%`,
          link: reaction.url,
          lagMin: Math.max(0, (reaction.t - r.time) / MIN),
        };
        r.winner = Object.entries(r.signals).sort((a, b) => a[1].t - b[1].t)[0]?.[0] || null;
      }
      r.marketRechecked = true;
    } catch (err) {
      console.warn("[first] market recheck", err.message);
    }
  }
}

export async function buildFirst({ cache = {}, markets, maxNew = 6, days = 150 }) {
  const quakes = await usgs.recentQuakes({ days, minmag: 6.5 });
  const todo = [];
  const races = [];
  for (const q of quakes) {
    const c = cache[q.id];
    if (c && c.version === RACE_VERSION && (c.final || Date.now() - c.computedAt < 3 * HOUR)) races.push(c);
    else todo.push(q);
  }
  const fresh = await pool(todo.slice(0, maxNew), 2, (q) => race(q, markets));
  await recheckMarkets(races, markets);
  for (const r of fresh) if (r) races.push(r);
  // keep stale cached entries for quakes we did not get to this run
  for (const q of todo.slice(maxNew)) if (cache[q.id]) races.push(cache[q.id]);
  races.sort((a, b) => b.time - a.time);
  const nextCache = Object.fromEntries(races.map((r) => [r.id, r]));
  return { races, leaderboard: leaderboard(races), pending: Math.max(0, todo.length - maxNew), cache: nextCache };
}
