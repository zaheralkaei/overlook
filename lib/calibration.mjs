// RIGHT (all topics) — do bettors' predictions come true?
// For settled Polymarket bets we look at the odds one week before the answer
// was known and check what actually happened.
import { fetchJSON, pool, ymd, DAY } from "./util.mjs";
import { history } from "./polymarket.mjs";

const GAMMA = "https://gamma-api.polymarket.com";
const LOOKBACK_DAYS = 180;
const HORIZON = 7 * DAY;

// Topic -> Polymarket tags that belong to it (first match wins, in this order).
export const TOPICS = [
  { key: "politics", label: "Politics & elections", tags: ["politics", "elections", "global-elections", "us-presidential-election"] },
  { key: "world", label: "World affairs", tags: ["geopolitics", "world", "middle-east", "ukraine"] },
  { key: "economy", label: "Economy", tags: ["economy", "fed", "finance", "business", "fed-rates"] },
  { key: "tech", label: "Tech & AI", tags: ["tech", "ai", "big-tech"] },
  { key: "culture", label: "Culture & entertainment", tags: ["pop-culture", "movies", "music", "awards", "culture"] },
  { key: "sports", label: "Sports", tags: ["sports"] },
  { key: "science", label: "Weather & science", tags: ["weather", "climate-science", "science", "space"] },
];

const parse = (v) => (Array.isArray(v) ? v : (() => { try { return JSON.parse(v); } catch { return []; } })());

function topicOf(tags) {
  for (const t of TOPICS) if (tags.some((s) => t.tags.includes(s))) return t.key;
  return null;
}

/** Candidate settled events for one topic. */
async function candidates(topic) {
  const from = ymd(Date.now() - LOOKBACK_DAYS * DAY);
  const to = ymd(Date.now());
  const tag = topic.tags[0];
  const evs = await fetchJSON(
    `${GAMMA}/events?tag_slug=${tag}&closed=true&end_date_min=${from}&end_date_max=${to}&limit=60&order=volume&ascending=false`,
    { timeout: 30000 },
  );
  const out = [];
  for (const ev of evs) {
    // "...by <date>" ladders are not one either/or question; skip them.
    if (/(\.\.\.|_{2,}|…)/.test(ev.title)) continue;
    const tags = (ev.tags || []).map((t) => t.slug);
    if (topicOf(tags) !== topic.key) continue;
    const markets = (ev.markets || [])
      .map((m) => {
        const prices = parse(m.outcomePrices).map(Number);
        const tokens = parse(m.clobTokenIds);
        const closed = Date.parse(m.closedTime || m.endDate);
        return {
          label: m.groupItemTitle || m.question,
          question: m.question,
          token: tokens[0],
          won: prices[0] === 1 ? true : prices[0] === 0 ? false : null,
          closed,
          created: Date.parse(m.createdAt || m.startDate),
          volume: Number(m.volumeNum || m.volume || 0),
        };
      })
      .filter((m) => m.won !== null && m.token && m.volume >= 5000);
    if (!markets.length) continue;
    if (markets.length > 1 && !ev.negRisk) continue; // options must exclude each other
    if (markets.length > 1 && !markets.some((m) => m.won)) continue;
    const closed = Math.max(...markets.map((m) => m.closed));
    const created = Math.min(...markets.map((m) => m.created));
    if (!(closed - created >= 2 * HORIZON)) continue; // needs a week of history before the answer
    out.push({
      id: ev.slug,
      title: ev.title,
      url: `https://polymarket.com/event/${ev.slug}`,
      topic: topic.key,
      closed,
      volume: Math.round(ev.volume || 0),
      // the busiest options carry the event; long shots add little but cost calls
      markets: markets.sort((a, b) => b.volume - a.volume).slice(0, 6),
    });
  }
  return out;
}

/** Odds one week before the answer was known, and whether the favourite won. */
async function score(ev) {
  const at = ev.closed - HORIZON;
  const priced = await pool(ev.markets, 3, async (m) => {
    const h = await history(m.token, at - 12 * 3600 * 1000, at + 12 * 3600 * 1000);
    if (!h.length) return null;
    let p = h[0][1];
    for (const [t, v] of h) if (t <= at) p = v;
    return { label: m.label, p, won: m.won };
  });
  const ms = priced.filter(Boolean);
  if (!ms.length) return null;
  // Options that exclude each other should add up to ~100%; if the busiest ones
  // cover too little, the snapshot is unreliable — skip the event.
  if (ms.length > 1 && ms.reduce((a, m) => a + m.p, 0) < 0.6) return null;
  let favourite;
  let favWon;
  if (ms.length === 1) {
    const m = ms[0];
    favourite = m.p >= 0.5 ? "Yes" : "No";
    favWon = (m.p >= 0.5) === m.won;
  } else {
    const fav = [...ms].sort((a, b) => b.p - a.p)[0];
    favourite = fav.label;
    favWon = fav.won;
  }
  const winner = ms.length === 1 ? (ms[0].won ? "Yes" : "No") : ms.find((m) => m.won)?.label || "another option";
  return {
    id: ev.id,
    title: ev.title,
    url: ev.url,
    topic: ev.topic,
    closed: ev.closed,
    volume: ev.volume,
    favourite,
    favouriteChance: +Math.max(...ms.map((m) => (ms.length === 1 ? Math.max(m.p, 1 - m.p) : m.p))).toFixed(3),
    winner,
    favouriteWon: favWon,
    points: ms.map((m) => [+m.p.toFixed(3), m.won ? 1 : 0]),
  };
}

export function summarise(scored) {
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, sumP: 0, hits: 0 }));
  for (const s of scored) {
    for (const [p, y] of s.points) {
      const b = bins[Math.min(9, Math.floor(p * 10))];
      b.n++;
      b.sumP += p;
      b.hits += y;
    }
  }
  const calibration = bins
    .filter((b) => b.n >= 3)
    .map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, predicted: +(b.sumP / b.n).toFixed(3), happened: +(b.hits / b.n).toFixed(3) }));
  const topics = TOPICS.map((t) => {
    const list = scored.filter((s) => s.topic === t.key);
    const wins = list.filter((s) => s.favouriteWon).length;
    return { key: t.key, label: t.label, n: list.length, favouriteWon: wins, rate: list.length ? +(wins / list.length).toFixed(3) : null };
  }).filter((t) => t.n > 0);
  const all = scored.length;
  const won = scored.filter((s) => s.favouriteWon).length;
  const upsets = scored
    .filter((s) => !s.favouriteWon && s.favouriteChance >= 0.7)
    .sort((a, b) => b.favouriteChance - a.favouriteChance || b.volume - a.volume)
    .slice(0, 6);
  return { n: all, favouriteWon: won, rate: all ? +(won / all).toFixed(3) : null, calibration, topics, upsets };
}

export async function buildCalibration({ cache = {}, maxNew = 8 } = {}) {
  const lists = await pool(TOPICS, 3, (t) => candidates(t));
  const cands = lists.flat().filter(Boolean);
  const todo = cands.filter((e) => !cache[e.id]).sort((a, b) => b.volume - a.volume);
  // spread new work across topics so every topic fills up
  const picked = [];
  const perTopic = {};
  for (const e of todo) {
    if (picked.length >= maxNew) break;
    if ((perTopic[e.topic] || 0) >= Math.ceil(maxNew / TOPICS.length) + 1) continue;
    perTopic[e.topic] = (perTopic[e.topic] || 0) + 1;
    picked.push(e);
  }
  const fresh = await pool(picked, 3, score);
  const next = { ...cache };
  for (const s of fresh) if (s) next[s.id] = s;
  // forget anything older than the look-back window
  for (const [k, v] of Object.entries(next)) if (v.closed < Date.now() - (LOOKBACK_DAYS + 30) * DAY) delete next[k];
  const scored = Object.values(next).sort((a, b) => b.closed - a.closed);
  return { ...summarise(scored), recent: scored.slice(0, 12), pending: todo.length - picked.length, cache: next };
}
