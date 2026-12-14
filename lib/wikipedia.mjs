// English Wikipedia: does an article about the event exist, when was it
// created, and how many people read it.
import { fetchJSON as rawFetchJSON, sleep, DAY } from "./util.mjs";

// Wikimedia rate-limits bursts: send one request at a time, spaced out.
let queue = Promise.resolve();
const GAP_MS = 350;
let deadline = Infinity;
/** Stop starting Wikipedia requests after this time (keeps serverless runs short). */
export const setDeadline = (ts) => (deadline = ts);
/** Throttled JSON fetch for any Wikimedia endpoint (shared queue). */
export function wikiFetchJSON(url, opts) {
  return fetchJSON(url, opts);
}
function fetchJSON(url, opts) {
  const run = queue.then(async () => {
    if (Date.now() > deadline) throw new Error("wikipedia: time budget used up");
    try {
      return await rawFetchJSON(url, { retries: 3, ...opts });
    } finally {
      await sleep(GAP_MS);
    }
  });
  queue = run.catch(() => {});
  return run;
}

const API = "https://en.wikipedia.org/w/api.php";
const PV = "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user";

const KEYWORDS = {
  EQ: /earthquake|quake/i,
  TC: /cyclone|typhoon|hurricane|storm|depression/i,
  FL: /flood/i,
  VO: /eruption|volcan/i,
  DR: /drought/i,
  WF: /fire/i,
};

const clean = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

// Storm articles of every basin say "tropical cyclone" somewhere.
const TYPE_WORD = { EQ: "earthquake", FL: "flood", DR: "drought", WF: "wildfire", VO: "eruption", TC: "cyclone" };

/** Search results with each article's intro text (one request, up to 10 results). */
async function search(q) {
  const url = `${API}?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=10&prop=extracts&exintro=1&explaintext=1&exlimit=max&exchars=1200&format=json&formatversion=2`;
  const j = await fetchJSON(url);
  return (j.query?.pages || []).sort((a, b) => a.index - b.index).map((p) => ({ title: p.title, intro: p.extract || "" }));
}

/** Search words for an event, most specific first. Exported for tests. */
export function articleQueries(ev) {
  const name = namedEvent(ev);
  const word = TYPE_WORD[ev.type] || "";
  const place = places(ev)[0] || "";
  if (name) return [`intitle:"${name}" ${word} ${ev.year}`.replace(/\s+/g, " ")];
  if (!place) return [];
  // Search needs every word, so keep queries short; the intro check does the rest.
  return [`${ev.year} ${place} ${word}`, `intitle:${word} ${place} ${ev.year}`];
}

const namedEvent = (ev) => {
  const n = clean(ev.name).trim();
  return (ev.type === "TC" || ev.type === "VO") && /^[a-z][a-z' -]+$/.test(n) ? n : "";
};
const places = (ev) => (ev.places || String(ev.place || "").split(/[,;]/)).map((p) => clean(p).trim()).filter((p) => p.length > 2);

/**
 * Is a search result plausibly the article about this event? Exported for tests.
 * Named storms/eruptions: the name in the title. Others: the year in the title
 * and one of the event's countries in the title or the intro (so "2026 Bangkok
 * floods" matches a Thailand flood).
 */
export function plausible(c, ev) {
  const kw = KEYWORDS[ev.type] || /./;
  if (!kw.test(c.title) || /^(list|timeline|lists) of|season$|^tropical cyclones in/i.test(c.title)) return false;
  const t = clean(c.title);
  const name = namedEvent(ev);
  if (name) return new RegExp(`(^|[^a-z])${name}([^a-z]|$)`).test(t);
  const y = Number(ev.year);
  const yearRe = new RegExp(`(^|\\D)(${y}|${y - 1}[–-](${y}|${String(y).slice(2)}))(\\D|$)`);
  if (!yearRe.test(c.title)) return false;
  const text = `${t} ${clean(c.intro)}`;
  return places(ev).some((p) => text.includes(p));
}

/**
 * Find the article about an event and when it was created.
 * @param {{type:string, year:number, place?:string, places?:string[], name?:string, start?:number}} ev
 * With `start`, an article created more than 10 days before the event is about
 * something else (an older storm with the same name, a general topic) and is skipped.
 * @returns {Promise<{title:string, created:number|null}|null>}
 */
export async function matchArticle(ev) {
  const seen = new Set();
  let checks = 0;
  for (const q of articleQueries(ev)) {
    for (const c of await search(q)) {
      if (seen.has(c.title) || !plausible(c, ev)) continue;
      seen.add(c.title);
      if (!ev.start) return { title: c.title, created: null };
      if (checks++ >= 3) return null;
      const createdAt = await created(c.title);
      if (createdAt && createdAt >= ev.start - 10 * DAY) return { title: c.title, created: createdAt };
    }
  }
  return null;
}

/** Title of the article about an event, or null (see matchArticle). */
export async function findArticle(ev) {
  return (await matchArticle(ev))?.title ?? null;
}

/** Timestamp of the article's first revision (= when Wikipedia "noticed"). */
export async function created(title) {
  const url = `${API}?action=query&prop=revisions&titles=${encodeURIComponent(title)}&rvlimit=1&rvdir=newer&rvprop=timestamp&format=json&formatversion=2&redirects=1`;
  const j = await fetchJSON(url);
  const page = j.query?.pages?.[0];
  const ts = page?.revisions?.[0]?.timestamp;
  return ts ? Date.parse(ts) : null;
}

const pvDate = (ts) => new Date(ts).toISOString().slice(0, 10).replace(/-/g, "");

/** Daily views since `from` (up to yesterday). */
export async function views(title, from) {
  const end = Date.now() - DAY;
  if (from > end) return { total: 0, daily: [] };
  const url = `${PV}/${encodeURIComponent(title.replace(/ /g, "_"))}/daily/${pvDate(from)}/${pvDate(end)}`;
  try {
    const j = await fetchJSON(url, { retries: 1 });
    const daily = (j.items || []).map((i) => [i.timestamp.slice(0, 8), i.views]);
    return { total: daily.reduce((s, d) => s + d[1], 0), daily };
  } catch (err) {
    if (err.status === 404) return { total: 0, daily: [] }; // brand-new articles have no pageview rows yet
    throw err;
  }
}

/** Readers on the first `days` UTC days from `start` (daily = [["YYYYMMDD", views]]). */
export function firstDays(daily, start, days = 3) {
  const from = pvDate(start);
  const to = pvDate(start + (days - 1) * DAY);
  return (daily || []).filter(([d]) => d >= from && d <= to).reduce((s, [, v]) => s + v, 0);
}

export const articleUrl =(title) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

/** Short plain-text summary of an article (first sentences), or null. */
export async function summary(title) {
  try {
    const j = await fetchJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`);
    return j.extract ? { text: j.extract, image: j.thumbnail?.source || null } : null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}
