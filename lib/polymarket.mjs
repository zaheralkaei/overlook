// Polymarket: what the betting crowd expects. Public read-only endpoints.
import { fetchJSON, note, easternToUtc, monthIndex, DAY } from "./util.mjs";

const GAMMA = "https://gamma-api.polymarket.com";
const DATA = "https://data-api.polymarket.com";

const parseJSONField = (v) => {
  if (Array.isArray(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return [];
  }
};

/** Parse a bucket label like "≤6", "7", "more than 13", "<5", "5–7", "20+". */
export function parseBucket(label) {
  const s = String(label).trim().replace(/[–—]/g, "-").toLowerCase();
  let m;
  if ((m = s.match(/^(?:≤|<=)\s*(\d+)$/))) return [0, +m[1]];
  if ((m = s.match(/^<\s*(\d+)$/))) return [0, +m[1] - 1];
  if ((m = s.match(/^(?:more than|>)\s*(\d+)$/))) return [+m[1] + 1, Infinity];
  if ((m = s.match(/^(\d+)\s*\+$/))) return [+m[1], Infinity];
  if ((m = s.match(/^(\d+)\s*-\s*(\d+)$/))) return [+m[1], +m[2]];
  if ((m = s.match(/^(\d+)$/))) return [+m[1], +m[1]];
  return null;
}

/**
 * "between November 9, 2026, 12:00 AM ET and November 15, 2026, 11:59 PM ET".
 * From the week of November 23, 2026 Polymarket writes the times in UTC instead.
 */
export function parseWindow(desc) {
  const re = /between\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*(ET|UTC|GMT),?\s+and\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*(ET|UTC|GMT)/i;
  const m = String(desc).match(re);
  if (!m) return null;
  const to24 = (h, ap) => (+h % 12) + (/pm/i.test(ap) ? 12 : 0);
  const at = (y, mon, d, h, min, zone) =>
    /^ET$/i.test(zone) ? easternToUtc(y, mon, d, h, min) : Date.UTC(y, mon - 1, d, h, min);
  const start = at(+m[3], monthIndex(m[1]), +m[2], to24(m[4], m[6]), +m[5], m[7]);
  const endMin = at(+m[10], monthIndex(m[8]), +m[9], to24(m[11], m[13]), +m[12], m[14]);
  if (!start || !endMin) return null;
  return { start, end: endMin + 60 * 1000 };
}

/** Classify an earthquake market event and normalise its buckets. */
export function parseQuakeEvent(ev) {
  const title = ev.title || "";
  let kind = null;
  let minmag = null;
  let window = null;
  let m;
  if ((m = title.match(/How many (\d\.\d) or above earthquakes (?:worldwide )?/i)) && !/in \d{4}\?/.test(title)) {
    kind = "weekly";
    minmag = +m[1];
    window = parseWindow(ev.description);
  } else if ((m = title.match(/How many (\d\.\d) or above earthquakes in (\d{4})/i))) {
    kind = "yearly";
    minmag = +m[1];
    const y = +m[2];
    window = { start: easternToUtc(y, 1, 1, 0, 0), end: easternToUtc(y + 1, 1, 1, 0, 0) };
  } else if ((m = title.match(/^(\d+\.\d) or above earthquake before (\d{4})/i))) {
    kind = "binary-global";
    minmag = +m[1];
    window = parseWindow(ev.description) || { start: Date.parse(ev.startDate), end: easternToUtc(+m[2], 1, 1, 0, 0) };
  } else if ((m = title.match(/Magnitude (\d\.\d)\+ earthquake in LA before (\d{4})/i))) {
    kind = "binary-la";
    minmag = +m[1];
    window = { start: Date.parse(ev.startDate), end: easternToUtc(+m[2], 1, 1, 0, 0) };
  }
  if (!kind || !window) return null;

  const buckets = [];
  for (const mk of ev.markets || []) {
    const tokens = parseJSONField(mk.clobTokenIds);
    const prices = parseJSONField(mk.outcomePrices).map(Number);
    const label = kind.startsWith("binary") ? "Yes" : mk.groupItemTitle;
    const range = kind.startsWith("binary") ? null : parseBucket(label);
    if (!kind.startsWith("binary") && !range) continue;
    buckets.push({
      label,
      range,
      token: tokens[0],
      price: prices[0],
      won: mk.closed ? prices[0] === 1 : null,
    });
  }
  if (!buckets.length) return null;
  if (!kind.startsWith("binary")) buckets.sort((a, b) => a.range[0] - b.range[0]);
  return {
    slug: ev.slug,
    title,
    kind,
    minmag,
    window,
    closed: !!ev.closed,
    volume: Math.round(ev.volume || 0),
    url: `https://polymarket.com/event/${ev.slug}`,
    buckets,
  };
}

/** All earthquake markets (open + recently closed), parsed. */
export async function quakeMarkets({ closedPages = 3 } = {}) {
  const open = await fetchJSON(`${GAMMA}/events?tag_slug=earthquakes&closed=false&active=true&limit=100`);
  const closed = [];
  for (let page = 0; page < closedPages; page++) {
    const batch = await fetchJSON(
      `${GAMMA}/events?tag_slug=earthquakes&closed=true&limit=100&offset=${page * 100}&order=endDate&ascending=false`,
    );
    closed.push(...batch);
    if (batch.length < 100) break;
  }
  return [...open, ...closed].map(parseQuakeEvent).filter(Boolean);
}

/** Parse a v2 prices-history page into [ms, price] pairs before `endSec`. */
export function parseHistory(j, endSec = Infinity) {
  // The API adds a point stamped exactly at `end` (price 0, resolution 0): not a real price.
  return (j?.data || [])
    .filter((p) => p.timestamp < endSec && Number.isFinite(Number(p.price)))
    .map((p) => [p.timestamp * (p.timestamp > 1e12 ? 1 : 1000), Number(p.price)]);
}

/**
 * Price history for a token between two timestamps (ms), at the finest detail kept.
 * (The CLOB /prices-history endpoint was retired in late 2026 with HTTP 410.)
 * Recent data comes in 5-minute steps; older than ~60 days only 3-hour steps are kept.
 */
let historyNoted = false;
export async function history(token, fromMs, toMs) {
  try {
    return await historyPages(token, fromMs, toMs);
  } catch (err) {
    // Callers skip a market whose history fails; record it once so health.json shows it.
    if (!historyNoted) note("polymarket", `price history failed: ${err.message}`);
    historyNoted = true;
    throw err;
  }
}
async function historyPages(token, fromMs, toMs) {
  const out = [];
  const MAX = 15 * DAY; // the API's longest start/end span
  for (let a = fromMs; a < toMs; a += MAX) {
    const s = Math.floor(a / 1000);
    const e = Math.floor(Math.min(toMs, a + MAX) / 1000);
    const url = `${DATA}/v2/prices-history?token_id=${token}&start=${s}&end=${e}`;
    let pts = parseHistory(await fetchJSON(url), e);
    if (!pts.length) pts = parseHistory(await fetchJSON(`${url}&bucket_seconds=10800`), e);
    out.push(...pts);
  }
  return out;
}

/** Price of a token at (or just before) time ts. */
export async function priceAt(token, ts) {
  const h = await history(token, ts - 6 * 3600 * 1000, ts + 2 * 3600 * 1000);
  let best = null;
  for (const [t, p] of h) if (t <= ts) best = p;
  if (best === null && h.length) best = h[0][1];
  return best;
}

export const isOpen = (m) => !m.closed && m.window.end > Date.now() - DAY;
