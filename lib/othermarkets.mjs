// OTHER MARKETS — the same questions on other betting sites.
//  * Manifold (play money): are play-money bettors as right as real-money ones?
//    Scored exactly like lib/calibration.mjs: odds one week before the answer was
//    known, and whether the favourite won.
//  * Kalshi (regulated US exchange): do the real-money sites agree on the same
//    open questions?
import { fetchJSON, pool, DAY, HOUR } from "./util.mjs";
import { summarise, TOPICS } from "./calibration.mjs";

const LOOKBACK_DAYS = 180;
const HORIZON = 7 * DAY;
const MIN_LIFETIME = 14 * DAY;

/* ------------------------------------------------------------------ */
/* Manifold                                                            */
/* ------------------------------------------------------------------ */

const MANIFOLD = "https://api.manifold.markets/v0";
const FEED_TTL = 3 * HOUR; // re-read a topic's newest resolutions at most this often

// Manifold topics ("groups"). `feed` is the broad topic we page through to find
// resolved questions; `strong` are specific topics that decide where a question
// belongs. Manifold tags generously (an Epstein-files question sits in politics,
// world, culture and economy), so specific topics win over the broad ones.
const M_TOPICS = {
  politics: {
    feed: "politics-default",
    strong: ["us-politics", "elections", "elections-world", "uk-politics", "donald-trump", "trump", "us-elections", "2026-us-congressional-elections", "2028-us-presidential-election", "2024-us-presidential-election", "magaland", "israeli-politics", "scotus", "supreme-court", "european-politics"],
  },
  world: {
    feed: "world-default",
    strong: ["geopolitics", "wars", "ukraine", "russia", "middle-east", "israel", "iran", "arabisraeli-conflict", "china", "taiwan", "nato", "nuclear-risk", "india", "europe"],
  },
  sports: {
    feed: "sports-default",
    strong: ["sports-betting", "soccer", "football", "nfl", "nba", "basketball", "baseball", "mlb", "formula-1", "tennis", "chess", "esports", "competitive-gaming", "premiere-league", "road-bicycle-racing", "olympics", "cricket", "golf", "boxing", "ufc", "hockey", "nhl"],
  },
  economy: {
    feed: "economics-default",
    strong: ["finance", "stocks", "interest-rates", "global-macro", "gas-prices", "inflation", "fed", "recession", "economics", "housing-markets", "wall-street-bets", "oil"],
  },
  tech: {
    feed: "technology-default",
    strong: ["ai", "technical-ai-timelines", "ai-model-releases", "big-tech", "programming", "openai", "anthropic", "apple", "tesla", "spacex", "selfdriving-vehicles", "internet", "twitter", "ai-safety", "ai-impacts"],
  },
  science: {
    feed: "science-default",
    strong: ["space", "climate", "weather", "physics", "medicine", "health", "biotech", "mathematics", "covid-d7a9361d772d", "energy", "longevity"],
  },
  culture: {
    feed: "culture-default",
    strong: ["movies", "music-f213cbf1eab5", "celebrities", "entertainment", "gaming", "video-game", "anime", "books", "awards", "academic-awards", "youtube", "time-person-of-the-year", "television", "upcoming-releases"],
  },
};
// Order in which specific topics are checked; then the broad ones in TOPICS order.
const STRONG_ORDER = ["politics", "world", "sports", "economy", "tech", "science", "culture"];
// Questions about Manifold itself, personal goals, jokes and self-resolving games.
const SKIP_SLUGS = new Set([
  "fun", "personal", "personal-goals", "selfresolving", "self-resolving", "nonpredictive", "free-money",
  "whale-watching", "manifold-6748e065087e", "predictions-on-predictions", "manifold-features-25bad7c7792e",
  "manifold-user-retention", "destinygg", "sex-and-love", "dating", "nsfw", "glowfic", "change-my-mind",
  "derivative-markets", "experimental", "meta-markets", "manifold", "manifold-markets", "gambling",
]);

function manifoldTopic(slugs) {
  if (slugs.some((s) => SKIP_SLUGS.has(s))) return null;
  for (const k of STRONG_ORDER) if (slugs.some((s) => M_TOPICS[k].strong.includes(s))) return k;
  for (const t of TOPICS) if (slugs.includes(M_TOPICS[t.key].feed)) return t.key;
  return null;
}

/** A resolved Manifold question we could score, or null. */
function candidate(m, feedTopic, now) {
  if (m.outcomeType !== "BINARY" || !m.isResolved) return null;
  if (m.resolution !== "YES" && m.resolution !== "NO") return null; // skip N/A, MKT (resolved to a %)
  if (m.token && m.token !== "MANA") return null; // sweepcash twins duplicate the mana question
  // the answer is known when the question closes or is resolved, whichever is first
  const closed = Math.min(m.closeTime || Infinity, m.resolutionTime || Infinity);
  if (!Number.isFinite(closed) || closed > now || closed < now - LOOKBACK_DAYS * DAY) return null;
  if (!(closed - m.createdTime >= MIN_LIFETIME)) return null;
  const bettors = m.uniqueBettorCount || 0;
  const volume = m.volume || 0;
  if (!(bettors >= 25 || (bettors >= 10 && volume >= 25000))) return null;
  return {
    id: m.id,
    title: m.question,
    url: m.url,
    closed,
    volume: Math.round(volume),
    bettors,
    won: m.resolution === "YES",
    feed: feedTopic,
  };
}

/** Newest resolved yes/no questions in one broad topic. */
async function manifoldFeed(topicKey, { limit, pages }) {
  const now = Date.now();
  const out = [];
  for (let page = 0; page < pages; page++) {
    const list = await fetchJSON(
      `${MANIFOLD}/search-markets?term=&filter=resolved&contractType=BINARY&sort=resolve-date` +
        `&topicSlug=${M_TOPICS[topicKey].feed}&limit=${limit}&offset=${page * limit}`,
      { timeout: 20000, retries: 1 },
    );
    if (!Array.isArray(list)) break;
    for (const m of list) {
      const c = candidate(m, topicKey, now);
      if (c) out.push(c);
    }
    const oldest = list.length ? list[list.length - 1].resolutionTime : 0;
    if (list.length < limit || oldest < now - LOOKBACK_DAYS * DAY || (page + 1) * limit >= 1000) break;
  }
  return out;
}

/** Chance of Yes one week before the answer was known, and whether it came true. */
async function manifoldScore(c) {
  const at = c.closed - HORIZON;
  const [market, bets] = await Promise.all([
    fetchJSON(`${MANIFOLD}/market/${c.id}`, { timeout: 15000, retries: 1 }),
    fetchJSON(`${MANIFOLD}/bets?contractId=${c.id}&beforeTime=${at}&limit=1`, { timeout: 15000, retries: 1 }),
  ]);
  const topic = manifoldTopic(market.groupSlugs || []);
  const bet = Array.isArray(bets) ? bets[0] : null;
  const p = Number(bet?.probAfter);
  if (!topic || !Number.isFinite(p)) return { skip: true, id: c.id, closed: c.closed };
  const yes = p >= 0.5;
  return {
    id: c.id,
    title: c.title,
    url: c.url,
    topic,
    closed: c.closed,
    volume: c.volume, // in mana (play money)
    bettors: c.bettors,
    favourite: yes ? "Yes" : "No",
    favouriteChance: +Math.max(p, 1 - p).toFixed(3),
    winner: c.won ? "Yes" : "No",
    favouriteWon: yes === c.won,
    points: [[+p.toFixed(3), c.won ? 1 : 0]],
  };
}

/** Pick up to n candidates, spread across topics, busiest first. */
function pickSpread(cands, n, taken = new Set()) {
  const byTopic = {};
  for (const c of cands) if (!taken.has(c.id)) (byTopic[c.feed] ||= []).push(c);
  for (const list of Object.values(byTopic)) list.sort((a, b) => b.bettors - a.bettors || b.volume - a.volume);
  const picked = [];
  const order = TOPICS.map((t) => t.key).filter((k) => byTopic[k]?.length);
  while (picked.length < n && order.some((k) => byTopic[k].length)) {
    for (const k of order) {
      if (picked.length >= n) break;
      const c = byTopic[k].shift();
      if (c) picked.push(c);
    }
  }
  return picked;
}

/**
 * Manifold (play money) scored like Polymarket in lib/calibration.mjs.
 *
 * The cache is this module's own object (persist it between runs):
 *   { scored: {id: item}, skipped: {id: closed}, cands: {id: candidate}, feeds: {topic: lastReadMs} }
 * Per run: re-read at most `maxFeeds` topics (stalest first, at most every 3 h)
 * and score at most `maxNew` questions (2 HTTP calls each). With the defaults
 * that is ~1 + 16 calls, done in parallel, a few seconds. A seed run can pass
 * e.g. { maxNew: 80, maxFeeds: 7, feedPages: 4 }.
 */
export async function buildManifoldScores({ cache = {}, maxNew = 8, maxFeeds = 1, feedLimit = 150, feedPages = 1, concurrency = 4 } = {}) {
  const now = Date.now();
  const scored = { ...(cache.scored || {}) };
  const skipped = { ...(cache.skipped || {}) };
  const cands = { ...(cache.cands || {}) };
  const feeds = { ...(cache.feeds || {}) };
  const done = (id) => scored[id] || skipped[id];
  const open = () => Object.values(cands).filter((c) => !done(c.id));

  // 1) refresh the stalest topic feeds
  const stale = TOPICS.map((t) => t.key)
    .filter((k) => !(feeds[k] > now - FEED_TTL))
    .sort((a, b) => (feeds[a] || 0) - (feeds[b] || 0))
    .slice(0, maxFeeds);
  const discover = pool(stale, 3, async (k) => {
    const found = await manifoldFeed(k, { limit: feedLimit, pages: feedPages });
    feeds[k] = Date.now();
    return found;
  });

  // 2) meanwhile score questions we already know about
  const first = pickSpread(open(), maxNew);
  const scoreAll = (list) => pool(list, concurrency, manifoldScore);
  const [found, fresh1] = await Promise.all([discover, scoreAll(first)]);
  for (const list of found) for (const c of list || []) cands[c.id] ||= c;

  // 3) if there was room left (e.g. first run), score newly found ones too
  const taken = new Set(first.map((c) => c.id));
  const second = pickSpread(open(), maxNew - first.length, taken);
  const fresh2 = second.length ? await scoreAll(second) : [];
  for (const s of [...fresh1, ...fresh2]) {
    if (!s) continue; // network error: retry next run
    if (s.skip) skipped[s.id] = s.closed;
    else scored[s.id] = s;
  }

  // forget anything older than the look-back window
  const cutoff = now - (LOOKBACK_DAYS + 30) * DAY;
  for (const [k, v] of Object.entries(scored)) if (v.closed < cutoff) delete scored[k];
  for (const [k, v] of Object.entries(skipped)) if (v < cutoff) delete skipped[k];
  for (const [k, v] of Object.entries(cands)) if (v.closed < now - LOOKBACK_DAYS * DAY || done(k)) delete cands[k];

  const list = Object.values(scored).sort((a, b) => b.closed - a.closed);
  return {
    ...summarise(list),
    recent: list.slice(0, 12),
    pending: Object.keys(cands).length,
    cache: { scored, skipped, cands, feeds },
  };
}

/* ------------------------------------------------------------------ */
/* Kalshi                                                              */
/* ------------------------------------------------------------------ */

const KALSHI = "https://api.elections.kalshi.com";
const KALSHI_TTL = 6 * HOUR;
// Games and coin prices are not world events (same idea as news.mjs SKIP_TAGS).
const KALSHI_SKIP_CATEGORIES = ["Sports", "Crypto"];

const deaccent = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "");
const slugify = (s) =>
  deaccent(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "market";

// kalshi.com/markets/{series}/{any-slug}/{event} opens that event's page
// (checked in a browser; /markets/{series} alone redirects to the current event).
const kalshiUrl = (series, slugText, event) =>
  `https://kalshi.com/markets/${String(series).toLowerCase()}/${slugify(slugText)}/${String(event).toLowerCase()}`;

/** Chance of Yes, 0-1: the bid/ask midpoint when the spread is tight, else the last trade (Polymarket's rule). */
function kalshiChance(bid, ask, last) {
  const b = Number(bid);
  const a = Number(ask);
  const l = Number(last);
  if (b >= 0 && a > 0 && a < 1 && a - b <= 0.1) return +((a + b) / 2).toFixed(4);
  if (Number.isFinite(l) && l > 0) return l;
  return b > 0 && a > 0 ? +((a + b) / 2).toFixed(4) : 0;
}

function slimMarkets(list) {
  // the busiest/likeliest options carry the question; long shots bloat the cache
  return list
    .sort((a, b) => b.chance - a.chance || b.volume - a.volume)
    .slice(0, 40);
}

/** v1 search (what kalshi.com itself uses): events ordered by "trending", one-ish per series, prices included. */
function fromSearch(s) {
  const markets = slimMarkets(
    (s.markets || []).map((m) => ({
      ticker: m.ticker,
      label: m.yes_subtitle || m.title,
      title: m.title || "",
      chance: kalshiChance(m.yes_bid_dollars, m.yes_ask_dollars, m.last_price_dollars),
      volume: Math.round(Number(m.volume) || 0),
      closes: m.close_ts || null,
    })),
  );
  return {
    ticker: s.event_ticker,
    series: s.series_ticker,
    title: s.event_title,
    subtitle: s.event_subtitle || "",
    category: s.category,
    volume: Math.round(Number(s.total_volume) || 0),
    url: kalshiUrl(s.series_ticker, s.series_title || s.event_title, s.event_ticker),
    markets,
  };
}

/** Documented trade API (/trade-api/v2/events), used if the search endpoint fails. */
function fromTradeApi(e) {
  const markets = slimMarkets(
    (e.markets || [])
      .filter((m) => m.status === "active" || m.status === "open" || !m.status)
      .map((m) => ({
        ticker: m.ticker,
        label: m.yes_sub_title || m.title,
        title: m.title || "",
        chance: kalshiChance(m.yes_bid_dollars, m.yes_ask_dollars, m.last_price_dollars),
        volume: Math.round(Number(m.volume_fp) || 0),
        closes: m.close_time || null,
      })),
  );
  return {
    ticker: e.event_ticker,
    series: e.series_ticker,
    title: e.title,
    subtitle: e.sub_title || "",
    category: e.category,
    volume: markets.reduce((a, m) => a + m.volume, 0),
    url: kalshiUrl(e.series_ticker, e.title, e.event_ticker),
    markets,
  };
}

/**
 * Open Kalshi events with their markets (chance 0-1, volume in contracts ≈ $).
 * Pass the previous return value as `cache`: while it is younger than 6 h it is
 * returned as is (no HTTP calls). Otherwise at most `maxCalls` pages are read.
 * Returns { at, source, calls, events: [{ ticker, series, title, subtitle,
 * category, volume, url, markets: [{ ticker, label, title, chance, volume, closes }] }] }.
 */
export async function kalshiOpen({ cache, maxCalls = 4, pageSize = 100, ttl = KALSHI_TTL } = {}) {
  if (cache?.events?.length && cache.at > Date.now() - ttl) return { ...cache, calls: 0 };
  const seen = new Map();
  let calls = 0;
  let source = "search";
  try {
    let cursor = "";
    for (let i = 0; i < maxCalls; i++) {
      const q = `order_by=trending&status=open&page_size=${pageSize}&excluded_categories=${KALSHI_SKIP_CATEGORIES.join(",")}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      calls++;
      const j = await fetchJSON(`${KALSHI}/v1/search/series?${q}`, { timeout: 15000, retries: 1 });
      for (const s of j.current_page || []) {
        if (KALSHI_SKIP_CATEGORIES.includes(s.category) || !s.event_ticker) continue;
        if (!seen.has(s.event_ticker)) seen.set(s.event_ticker, fromSearch(s));
      }
      cursor = j.next_cursor;
      if (!cursor || !(j.current_page || []).length) break;
    }
    if (!seen.size) throw new Error("empty search result");
  } catch (err) {
    console.warn("[kalshi] search failed:", err.message);
  }
  if (!seen.size) {
    source = "trade-api";
    let cursor = "";
    for (let i = 0; i < maxCalls && calls < maxCalls * 2; i++) {
      calls++;
      const j = await fetchJSON(
        `${KALSHI}/trade-api/v2/events?limit=200&status=open&with_nested_markets=true` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""),
        { timeout: 20000, retries: 1 },
      );
      for (const e of j.events || []) {
        if (KALSHI_SKIP_CATEGORIES.includes(e.category)) continue;
        const ev = fromTradeApi(e);
        if (ev.markets.length && ev.volume >= 10000) seen.set(ev.ticker, ev);
      }
      cursor = j.cursor;
      if (!cursor) break;
    }
  }
  const events = [...seen.values()].filter((e) => e.markets.length);
  return { at: Date.now(), source, calls, events };
}

/* ------------------------- Kalshi: settled ------------------------- */

// Kalshi categories we page through, and the topic each belongs to.
// Sports is left out (thousands of single games), as is Crypto.
const KALSHI_FEEDS = [
  { category: "Politics", topic: "politics" },
  { category: "Elections", topic: "politics" },
  { category: "World", topic: "world" },
  { category: "Economics", topic: "economy" },
  { category: "Companies", topic: "economy" },
  { category: "Science and Technology", topic: "tech" },
  { category: "Entertainment", topic: "culture" },
  { category: "Climate and Weather", topic: "science" },
];
// "Above 3.80", "Before July", "At least 3 million": a ladder of thresholds, not
// options that exclude each other.
const LADDER_LABEL = /^(above|below|over|under|at least|at most|more than|less than|fewer than|before|by|after|between|\$?[\d.,]+\s*(or (above|more|below|less)|\+))/i;

/** Quick filter on a search hit (which may list only some of the options). */
function kalshiCandidate(s, topic, now) {
  // date ladders ("Hegseth out before April / before June …") show up as settled
  // while later dates are still open; like Polymarket's, they are skipped
  if (s.active_market_count > 0) return null;
  const ms = (s.markets || []).filter((m) => m.result === "yes" || m.result === "no");
  if (!ms.length || ms.length !== (s.markets || []).length) return null;
  if (ms.length > 1 && ms.some((m) => LADDER_LABEL.test(m.yes_subtitle || ""))) return null;
  const closed = Math.max(...ms.map((m) => Date.parse(m.close_ts)));
  const opened = Math.min(...ms.map((m) => Date.parse(m.open_ts)));
  if (!(closed <= now && closed >= now - LOOKBACK_DAYS * DAY && closed - opened >= MIN_LIFETIME)) return null;
  const volume = Math.round(Number(s.total_volume) || 0);
  if (volume < 20000) return null;
  return {
    id: s.event_ticker,
    series: s.series_ticker,
    title: s.event_title,
    url: kalshiUrl(s.series_ticker, s.series_title || s.event_title, s.event_ticker),
    feed: topic,
    closed,
    volume,
    bettors: volume, // only used to order the work
  };
}

/** Kalshi price of Yes at time `at` (ms) for several markets, from hourly candlesticks (one call). */
async function kalshiPricesAt(tickers, at) {
  const end = Math.floor(at / 1000);
  const j = await fetchJSON(
    `${KALSHI}/trade-api/v2/markets/candlesticks?market_tickers=${tickers.join(",")}&start_ts=${end - 24 * 3600}&end_ts=${end}&period_interval=60`,
    { timeout: 15000, retries: 2 },
  );
  const out = {};
  for (const m of j.markets || []) {
    const candles = m.candlesticks || [];
    for (let i = candles.length - 1; i >= 0; i--) {
      const c = candles[i];
      const bid = Number(c.yes_bid?.close_dollars);
      const ask = Number(c.yes_ask?.close_dollars);
      const last = Number(c.price?.close_dollars ?? c.price?.previous_dollars);
      if (!(ask > 0) && !(last > 0)) continue; // no quote and no trade in this hour
      out[m.market_ticker] = kalshiChance(bid, ask, last);
      break;
    }
  }
  return out;
}

async function kalshiScore(c) {
  const skip = { skip: true, id: c.id, closed: c.closed };
  // the full event: every option, its result, and whether options exclude each other
  const { event } = await fetchJSON(`${KALSHI}/trade-api/v2/events/${c.id}?with_nested_markets=true`, { timeout: 15000, retries: 1 });
  const all = event?.markets || [];
  if (!all.length || all.some((m) => m.result !== "yes" && m.result !== "no")) return skip; // voided or open options
  const closed = Math.max(...all.map((m) => Date.parse(m.close_time)));
  const single = all.length === 1;
  if (!single) {
    if (!event.mutually_exclusive || all.filter((m) => m.result === "yes").length !== 1) return skip;
    if (all.some((m) => LADDER_LABEL.test(m.yes_sub_title || ""))) return skip;
  }
  const markets = all
    .map((m) => ({ ticker: m.ticker, label: m.yes_sub_title || m.title, won: m.result === "yes", volume: Number(m.volume_fp) || 0 }))
    .sort((a, b) => b.volume - a.volume);
  const at = closed - HORIZON;
  const busiest = markets.slice(0, 6);
  const prices = await kalshiPricesAt(busiest.map((m) => m.ticker), at);
  const ms = busiest.filter((m) => prices[m.ticker] != null).map((m) => ({ label: m.label, p: prices[m.ticker], won: m.won }));
  if (!ms.length || (!single && ms.reduce((a, m) => a + m.p, 0) < 0.6)) return skip;
  let favourite;
  let favWon;
  let winner;
  if (single) {
    const m = ms[0];
    favourite = m.p >= 0.5 ? "Yes" : "No";
    favWon = (m.p >= 0.5) === m.won;
    winner = m.won ? "Yes" : "No";
  } else {
    const fav = [...ms].sort((a, b) => b.p - a.p)[0];
    favourite = fav.label;
    favWon = fav.won;
    winner = markets.find((m) => m.won)?.label || "another option";
  }
  return {
    id: c.id,
    title: c.title,
    url: c.url,
    topic: c.feed,
    closed,
    volume: c.volume, // contracts traded (about $1 each)
    favourite,
    favouriteChance: +Math.max(...ms.map((m) => (single ? Math.max(m.p, 1 - m.p) : m.p))).toFixed(3),
    winner,
    favouriteWon: favWon,
    points: ms.map((m) => [+m.p.toFixed(3), m.won ? 1 : 0]),
  };
}

/**
 * Kalshi (real money, regulated) settled questions scored like Polymarket in
 * lib/calibration.mjs. Same cache idea as buildManifoldScores:
 * { scored, skipped, cands, feeds: {category: lastReadMs} }.
 * Per run: re-read at most `maxFeeds` categories (stalest, at most every 3 h,
 * `maxPages` search pages each) and score at most `maxNew` questions
 * (2 calls each: the full event, and one batch price-history call for its
 * busiest ≤ 6 options). Defaults: ~1 + 12 calls, well under a second.
 */
export async function buildKalshiScores({ cache = {}, maxNew = 6, maxFeeds = 1, maxPages = 1, pageSize = 100, concurrency = 3 } = {}) {
  const now = Date.now();
  const scored = { ...(cache.scored || {}) };
  const skipped = { ...(cache.skipped || {}) };
  const cands = { ...(cache.cands || {}) };
  const feeds = { ...(cache.feeds || {}) };
  const done = (id) => scored[id] || skipped[id];
  const open = () => Object.values(cands).filter((c) => !done(c.id));

  const stale = KALSHI_FEEDS.filter((f) => !(feeds[f.category] > now - FEED_TTL))
    .sort((a, b) => (feeds[a.category] || 0) - (feeds[b.category] || 0))
    .slice(0, maxFeeds);
  const discover = pool(stale, 3, async (f) => {
    const found = [];
    let cursor = "";
    for (let i = 0; i < maxPages; i++) {
      const j = await fetchJSON(
        `${KALSHI}/v1/search/series?order_by=trending&status=settled&page_size=${pageSize}&category=${encodeURIComponent(f.category)}` +
          (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""),
        { timeout: 15000, retries: 1 },
      );
      for (const s of j.current_page || []) {
        const c = kalshiCandidate(s, f.topic, now);
        if (c) found.push(c);
      }
      cursor = j.next_cursor;
      if (!cursor || !(j.current_page || []).length) break;
    }
    feeds[f.category] = Date.now();
    return found;
  });
  const first = pickSpread(open(), maxNew);
  const scoreAll = (list) => pool(list, concurrency, kalshiScore);
  const [found, fresh1] = await Promise.all([discover, scoreAll(first)]);
  for (const list of found) for (const c of list || []) cands[c.id] ||= c;
  const taken = new Set(first.map((c) => c.id));
  const second = pickSpread(open(), maxNew - first.length, taken);
  const fresh2 = second.length ? await scoreAll(second) : [];
  for (const s of [...fresh1, ...fresh2]) {
    if (!s) continue; // network error: retry next run
    if (s.skip) skipped[s.id] = s.closed;
    else scored[s.id] = s;
  }
  const cutoff = now - (LOOKBACK_DAYS + 30) * DAY;
  for (const [k, v] of Object.entries(scored)) if (v.closed < cutoff) delete scored[k];
  for (const [k, v] of Object.entries(skipped)) if (v < cutoff) delete skipped[k];
  for (const [k, v] of Object.entries(cands)) if (v.closed < now - LOOKBACK_DAYS * DAY || done(k)) delete cands[k];

  const list = Object.values(scored).sort((a, b) => b.closed - a.closed);
  return {
    ...summarise(list),
    recent: list.slice(0, 12),
    pending: Object.keys(cands).length,
    cache: { scored, skipped, cands, feeds },
  };
}

/* ---------------------------- matching ---------------------------- */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MON3 = MONTHS.map((m) => m.slice(0, 3));
// Words that carry no meaning for "is this the same question?".
const IGNORE = new Set([
  "will", "the", "a", "an", "of", "in", "on", "at", "by", "to", "for", "be", "is", "who", "what", "which", "when",
  "next", "u", "s", "win", "winner", "wins", "won", "elect", "end", "this", "year", "and", "or",
  "become", "after", "it", "its", "their", "there", "any", "x",
]);
const SYN = [
  [/^nominat|^nomine/, "nomin"],
  [/^presiden/, "presid"],
  [/^election|^elected/, "elect"],
  [/^democrat/, "dem"],
  [/^republican$|^gop$/, "rep"],
  [/^invad|^invasion/, "invad"],
  [/^ceasefire$|^truce$/, "ceasefire"],
  [/^federal$|^fed$|^fomc$/, "fed"],
  [/^vp$|^vice$/, "vp"],
  [/^mayor/, "mayor"],
  [/^governor|^gubernator/, "governor"],
];

const MAX_GAP = 0.3;

/** Content words of a question, normalised so different wordings of one question compare equal. */
function tokens(text) {
  let s = deaccent(text).toLowerCase().replace(/\bu\.s\.(a\.)?/g, "us").replace(/(\d),(\d)/g, "$1$2");
  // "before 2027" and "by end of 2026" are the same deadline
  s = s.replace(/\bbefore (?:jan(?:uary)? 1,? )?(20\d\d)\b/g, (_, y) => String(+y - 1));
  const out = new Set();
  for (let w of s.split(/[^a-z0-9]+/)) {
    if (!w || IGNORE.has(w)) continue;
    const i = MON3.indexOf(w.slice(0, 3));
    if (i >= 0 && (w.length === 3 || w === MONTHS[i] || w === "sept")) w = MONTHS[i];
    for (const [re, to] of SYN) if (re.test(w)) { w = to; break; }
    if (w.length > 4 && w.endsWith("s") && !/\d/.test(w)) w = w.slice(0, -1);
    if (IGNORE.has(w)) continue;
    out.add(w === "usa" ? "us" : w);
  }
  // "U.S." matters ("Top artist on Spotify U.S." is not the global chart), except
  // next to "presidential", where the US is implied.
  if (out.has("presid")) out.delete("us");
  return out;
}

const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * Candidate / outcome names: equal after normalising ("J.D. Vance" = "JD Vance"),
 * or a person's name with/without a middle part ("Donald J. Trump" = "Donald Trump").
 */
function sameName(a, b) {
  const n = (s) => deaccent(s).toLowerCase().replace(/['\p{Pf}]/gu, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const x = n(a);
  const y = n(b);
  if (!x || !y) return false;
  if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return true;
  const px = x.split(" ");
  const py = y.split(" ");
  if (px.length < 2 || py.length < 2 || px.length > 4 || py.length > 4 || Math.abs(px.length - py.length) > 1) return false;
  if (["the", "a", "an"].includes(px[0])) return false;
  return px[0] === py[0] && px.at(-1) === py.at(-1) && px.at(-1).length > 2;
}

/** Fed outcome in canonical form: hold / cut25 / cut50+ / hike25 / hike50+. */
function fedOutcome(label) {
  const s = String(label).toLowerCase();
  if (/no change|maintain|hold|unchanged|pause/.test(s)) return "hold";
  const dir = /cut|decreas|lower/.test(s) ? "cut" : /hike|increas|raise/.test(s) ? "hike" : null;
  if (!dir) return null;
  if (/50\s*\+|>\s*25|more than 25|50 ?bps or more|≥\s*50|50\+/.test(s)) return dir + "50+";
  if (/25/.test(s)) return dir + "25";
  return null;
}

const monthOf = (text) => MONTHS.find((m) => new RegExp(`\\b${m}\\b`, "i").test(text)) || null;
// Kalshi often keeps a market open long after the expected answer (e.g. a 2028
// election market closes in late 2029), so allow `after` days of slack that way.
const closesNear = (polyEnd, kalshiClose, before, after = before) => {
  const p = Date.parse(polyEnd);
  const k = Date.parse(kalshiClose);
  if (!Number.isFinite(p) || !Number.isFinite(k)) return true;
  return k >= p - before * DAY && k <= p + after * DAY;
};
const r3 = (x) => +Number(x).toFixed(3);

function fedMatch(bet, kalshi) {
  if (!/\bfed(eral reserve)?\b|\bfomc\b/i.test(bet.event || bet.question) || !/decision|rates?\b/i.test(bet.event || bet.question)) return null;
  const month = monthOf(bet.event || bet.question);
  if (!month) return null;
  const want = bet.type === "options" ? fedOutcome(bet.leader) : null;
  if (!want) return null;
  const evs = kalshi
    .filter((e) => e.series === "KXFEDDECISION")
    .filter((e) => e.markets.some((m) => m.closes && MONTHS[new Date(m.closes).getUTCMonth()] === month))
    .filter((e) => closesNear(bet.endDate, e.markets[0]?.closes, 10, 10))
    .sort((a, b) => Date.parse(a.markets[0]?.closes) - Date.parse(b.markets[0]?.closes));
  const ev = evs[0];
  const m = ev?.markets.find((x) => fedOutcome(x.label) === want);
  return m ? { ev, m } : null;
}

/** Same question: identical content words (after normalising), plus same option / outcome. */
function genericMatch(bet, kalshi) {
  const qt = tokens(bet.type === "options" ? bet.event || bet.question : bet.question);
  if (qt.size < 2) return null;
  const hits = [];
  for (const ev of kalshi) {
    if (bet.type === "options") {
      if (ev.markets.length < 2) continue;
      if (!sameSet(qt, tokens(ev.title)) && !sameSet(qt, tokens(`${ev.title} ${ev.subtitle}`))) continue;
      const m = ev.markets.find((x) => sameName(x.label, bet.leader));
      if (m && closesNear(bet.endDate, m.closes, 60, 550)) hits.push({ ev, m });
    } else {
      // yes/no: the whole Kalshi question, or one dated option inside a Kalshi event
      for (const m of ev.markets) {
        const texts = ev.markets.length === 1 ? [ev.title, `${ev.title} ${ev.subtitle}`, m.title] : [m.title];
        if (texts.some((t) => sameSet(qt, tokens(t))) && closesNear(bet.endDate, m.closes, 10, 60)) hits.push({ ev, m });
      }
    }
  }
  // ambiguous (several different Kalshi questions fit) -> no match
  const distinct = new Set(hits.map((h) => h.m.ticker));
  if (distinct.size !== 1) return null;
  return hits[0];
}

/**
 * Pair the same questions across Polymarket and Kalshi.
 * polyBets: news.mjs summarise() objects ({ type, question, leader?, chance, url, event }),
 * optionally with `endDate` (ISO) which makes date checks stricter.
 * kalshiEvents: kalshiOpen() result (object or its `events` array).
 * -> [{ question, polymarket: { chance, url, leader? }, kalshi: { chance, url, title, leader? }, difference }]
 *    difference = kalshi.chance - polymarket.chance (same option), in 0-1 units.
 */
export function matchWithPolymarket(polyBets, kalshiEvents) {
  const kalshi = Array.isArray(kalshiEvents) ? kalshiEvents : kalshiEvents?.events || [];
  const out = [];
  const used = new Set();
  for (const bet of polyBets || []) {
    if (!bet || !Number.isFinite(bet.chance)) continue;
    const hit = fedMatch(bet, kalshi) || genericMatch(bet, kalshi);
    if (!hit || used.has(hit.m.ticker)) continue;
    used.add(hit.m.ticker);
    const { ev, m } = hit;
    // Two real-money markets on the same question rarely sit 30+ points apart
    // (traders would arbitrage it); a gap that big means the questions differ.
    if (Math.abs(m.chance - bet.chance) > MAX_GAP) continue;
    const options = bet.type === "options";
    out.push({
      question: bet.question,
      polymarket: { chance: r3(bet.chance), url: bet.url, ...(options ? { leader: bet.leader } : {}) },
      kalshi: {
        chance: r3(m.chance),
        url: ev.url,
        title: options || ev.markets.length === 1 ? ev.title : m.title,
        ...(options ? { leader: m.label } : {}),
      },
      difference: r3(m.chance - bet.chance),
    });
  }
  return out;
}
