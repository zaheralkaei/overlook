// NOW — what is the world talking about? Today's top stories (Wikipedia
// "In the news"), what people read most, and what bettors expect next.
import { fetchJSON, pool, median, DAY } from "./util.mjs";
import { summary as wikiSummary } from "./wikipedia.mjs";

const FEED = "https://en.wikipedia.org/api/rest_v1/feed/featured";
const GAMMA = "https://gamma-api.polymarket.com";

// Bets that are about games or prices, not about world events.
const SKIP_TAGS = new Set(["sports", "esports", "games", "crypto-prices", "hit-price", "up-or-down", "nba", "nfl", "soccer", "tennis", "mlb", "nhl"]);
const STOP = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "will", "2026", "2027", "film", "season", "list", "deaths", "united", "states"]);

const strip = (html) =>
  String(html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s*\([^)]*(pictured|shown)[^)]*\)/gi, "") // image captions like "(pictured)"
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .trim();
const wikiUrl = (t) => `https://en.wikipedia.org/wiki/${encodeURIComponent(String(t).replace(/ /g, "_"))}`;
const words = (s) => new Set(String(s).toLowerCase().replace(/\(.*?\)/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)));
const parse = (v) => (Array.isArray(v) ? v : (() => { try { return JSON.parse(v); } catch { return []; } })());

async function feed() {
  // Today's feed in UTC; early in the day it can be missing parts, so fall back.
  for (const back of [0, 1]) {
    const d = new Date(Date.now() - back * DAY);
    const path = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
    try {
      const f = await fetchJSON(`${FEED}/${path}`, { retries: 2 });
      if (f.news?.length || f.mostread?.articles?.length) return f;
    } catch (err) {
      console.warn("[news] feed", err.message);
    }
  }
  return {};
}

/**
 * Summarise a Polymarket event in plain terms.
 * One question -> the chance of "Yes". Several options (candidates, dates,
 * ranges) -> the option bettors think is most likely.
 */
function summarise(ev) {
  const markets = (ev.markets || []).filter((m) => m.active !== false && !m.closed);
  if (!markets.length) return null;
  const yes = (m) => Number(parse(m.outcomePrices)[0]);
  const base = { event: ev.title, volume24h: Math.round(ev.volume24hr || 0), url: `https://polymarket.com/event/${ev.slug}`, endDate: ev.endDate };
  if (markets.length === 1) {
    const m = markets[0];
    const outcomes = parse(m.outcomes);
    if (!/^yes$/i.test(outcomes[0] || "")) return null;
    return { ...base, type: "yesno", question: m.question || ev.title, chance: yes(m), change24h: m.oneDayPriceChange ?? null };
  }
  const pool = [...markets].filter((m) => Number.isFinite(yes(m)));
  // "...by <date>?" ladders: one question per date. Show the date the bettors
  // are most unsure about (closest to 50%) as a plain yes/no question.
  const ladder = /(\.\.\.|_{2,}|…)/;
  if (ladder.test(ev.title) && pool.length) {
    const m = [...pool].sort((a, b) => Math.abs(yes(a) - 0.5) - Math.abs(yes(b) - 0.5))[0];
    const q = ev.title.replace(ladder, ` ${m.groupItemTitle || ""}`).replace(/\s+\?/, "?").replace(/\s+/g, " ").trim();
    return { ...base, type: "yesno", question: q, chance: yes(m), change24h: m.oneDayPriceChange ?? null };
  }
  const fav = pool.sort((a, b) => yes(b) - yes(a))[0];
  if (!fav) return null;
  return {
    ...base,
    type: "options",
    question: ev.title,
    leader: fav.groupItemTitle || fav.question,
    chance: yes(fav),
    change24h: fav.oneDayPriceChange ?? null,
    options: markets.length,
  };
}

/** Find an open bet about a topic; only accept clear word overlap. */
async function betAbout(topic) {
  const q = String(topic).replace(/\(.*?\)/g, "").trim();
  if (!q) return null;
  const j = await fetchJSON(`${GAMMA}/public-search?q=${encodeURIComponent(q)}&limit_per_type=5&events_status=active`);
  const want = words(q);
  for (const ev of j.events || []) {
    if (ev.closed || (ev.volume || 0) < 5000) continue;
    const tags = (ev.tags || []).map((t) => t.slug);
    if (tags.some((t) => SKIP_TAGS.has(t))) continue;
    const have = words(ev.title);
    const overlap = [...want].filter((w) => have.has(w)).length;
    if (overlap < Math.min(2, want.size)) continue;
    const s = summarise(ev);
    if (s) return s;
  }
  return null;
}

/** Every option of a Polymarket event as its own row (used to find the same question on Kalshi). */
function allOptions(ev) {
  const markets = (ev.markets || []).filter((m) => m.active !== false && !m.closed);
  const base = { event: ev.title, url: `https://polymarket.com/event/${ev.slug}`, endDate: ev.endDate, volume24h: Math.round(ev.volume24hr || 0) };
  if (markets.length === 1) {
    const s = summarise(ev);
    return s ? [s] : [];
  }
  return markets
    .map((m) => ({ ...base, type: "options", question: ev.title, leader: m.groupItemTitle || m.question, chance: Number(parse(m.outcomePrices)[0]) }))
    .filter((o) => Number.isFinite(o.chance) && o.chance >= 0.03);
}

async function biggestBets() {
  const evs = await fetchJSON(`${GAMMA}/events?active=true&closed=false&order=volume24hr&ascending=false&limit=150`, { timeout: 25000 });
  const out = [];
  const options = [];
  for (const ev of evs) {
    const tags = (ev.tags || []).map((t) => t.slug);
    if (tags.some((t) => SKIP_TAGS.has(t))) continue;
    if (/\b(vs\.?|up or down|price of)\b/i.test(ev.title)) continue;
    options.push(...allOptions(ev));
    if (out.length < 8) {
      const s = summarise(ev);
      if (s) out.push({ ...s, tags: tags.slice(0, 3) });
    }
  }
  out.options = options;
  return out;
}

export async function buildNews() {
  const [f, bets] = await Promise.all([feed(), biggestBets().catch((err) => (console.warn("[news] bets", err.message), []))]);

  const readByTitle = new Map((f.mostread?.articles || []).map((a) => [a.normalizedtitle, a.views]));
  const stories = (f.news || []).slice(0, 6).map((n) => {
    const links = (n.links || []).map((l) => ({ title: l.normalizedtitle || l.title, url: wikiUrl(l.normalizedtitle || l.title), readers: readByTitle.get(l.normalizedtitle || l.title) ?? null }));
    return { text: strip(n.story), links, main: links[0]?.title || null };
  });

  const mostRead = (f.mostread?.articles || [])
    .filter((a) => !/^(Main Page|Special:|Deaths in|Wikipedia:)/.test(a.normalizedtitle))
    .slice(0, 10)
    .map((a) => {
      const hist = (a.view_history || []).map((v) => v.views);
      const before = median(hist.slice(0, -1));
      return {
        title: a.normalizedtitle,
        description: a.description || "",
        url: wikiUrl(a.normalizedtitle),
        readers: a.views,
        history: hist,
        jump: before ? +(a.views / before).toFixed(1) : null,
      };
    });

  // Match bets to the top stories and to the biggest reading spikes.
  const topics = [
    ...stories.map((s, i) => ({ kind: "story", i, q: s.main })),
    ...mostRead.filter((a) => (a.jump ?? 0) >= 3).slice(0, 4).map((a) => ({ kind: "read", title: a.title, q: a.title })),
  ];
  const found = await pool(topics, 3, (t) => betAbout(t.q).catch(() => null));
  topics.forEach((t, k) => {
    if (!found[k]) return;
    if (t.kind === "story") stories[t.i].bet = found[k];
    else {
      const a = mostRead.find((x) => x.title === t.title);
      if (a) a.bet = found[k];
    }
  });

  // A few sentences of background for each story's main article.
  await pool(stories, 2, async (st) => {
    const main = st.links.find((l) => !/^(\d{4}|List of)/.test(l.title)) || st.links[0];
    if (!main) return;
    const sum = await wikiSummary(main.title).catch(() => null);
    if (sum) { st.summary = sum.text; st.image = sum.image; st.summaryOf = main.title; }
  });

  return { date: f.mostread?.date?.slice(0, 10) || null, stories, mostRead, bets, betOptions: bets.options || [] };
}
