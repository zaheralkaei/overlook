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

async function searchTitles(q) {
  const url = `${API}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=6&format=json&formatversion=2`;
  const j = await fetchJSON(url);
  return (j.query?.search || []).map((s) => s.title);
}

/**
 * Find the article about an event.
 * @param {{type:string, year:number, place:string, name?:string}} ev
 * place = country/region; name = storm or volcano name when relevant.
 */
export async function findArticle(ev) {
  const kw = KEYWORDS[ev.type] || /./;
  const year = String(ev.year);
  const place = clean(ev.place).split(/[,;]/)[0].trim();
  const name = clean(ev.name);
  const queries = [];
  if (ev.type === "TC" && name) queries.push(`${name} ${year} cyclone typhoon hurricane`);
  else if (ev.type === "VO" && name) queries.push(`${year} eruption ${name}`);
  else queries.push(`${year} ${place} ${{ EQ: "earthquake", FL: "floods", DR: "drought", WF: "wildfires" }[ev.type] || ""}`);

  for (const q of queries) {
    const titles = await searchTitles(q);
    for (const t of titles) {
      const ct = clean(t);
      if (!kw.test(t)) continue;
      if (/^list of|^timeline of|season$/i.test(t)) continue;
      if (ev.type === "TC") {
        if (name && ct.includes(name)) return t;
        continue;
      }
      if (!ct.includes(year)) continue;
      if (name && ct.includes(name)) return t;
      if (place && place.length > 2 && ct.includes(place)) return t;
    }
  }
  return null;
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

export const articleUrl = (title) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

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
