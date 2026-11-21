// SOCIAL — what people say (Bluesky) and who felt it (EMSC LastQuake).
//
// Bluesky: public AppView, no auth. Search lives on api.bsky.app (public.api.bsky.app
// answers 403 for search). Anonymous search has two hard limits that shape this code:
//   * `cursor` paging is refused (403 "administrative rules"), so one call = at most
//     100 posts; to see more we narrow the since/until window instead.
//   * `hitsTotal` is returned and is exact (additive across windows) up to 10,000.
// since/until filter and sort on the post's "sortAt" = min(createdAt, indexedAt).
// We report t = indexedAt (when the network saw the post): some bots backdate
// createdAt to the quake's origin time and post minutes or days later.
//
// EMSC: testimonies-ws (LastQuake felt reports) lists events with testimony counts;
// `includeTestimonies=true` returns a zip whose FIRST entry is a CSV with one row per
// testimony (lon, lat, time, source, intensity). The zip also carries a ~0.9 MB PDF,
// so we stream only the first entry and stop reading.
import { inflateRawSync, constants as zc } from "node:zlib";
import { fetchJSON, fetchRaw, MIN } from "./util.mjs";

const BSKY_SEARCH = "https://api.bsky.app/xrpc/app.bsky.feed.searchPosts";
const BSKY_PUBLIC = "https://public.api.bsky.app/xrpc";
const EMSC_TESTIMONIES = "https://www.seismicportal.eu/testimonies-ws/api/search";
const EMSC_FDSN = "https://www.seismicportal.eu/fdsnws/event/1/query";
const PAGE = 100; // searchPosts max limit
const HITS_CEILING = 10000; // hitsTotal stops counting here
const NET = { timeout: 8000, retries: 1 }; // keep inside the 30 s function budget

// ---- HTTP call accounting (for budgeting / the test script) ----
const calls = { bsky: 0, emsc: 0 };
export const callCount = () => ({ ...calls, total: calls.bsky + calls.emsc });
export const resetCallCount = () => { calls.bsky = 0; calls.emsc = 0; };

/** GET JSON, treating EMSC's "204 No Content" (empty body) as `empty`. */
async function emscJSON(url, empty) {
  calls.emsc++;
  const res = await fetchRaw(url, NET);
  if (res.status === 204) return empty;
  const text = await res.text();
  return text.trim() ? JSON.parse(text) : empty;
}

const iso = (t) => new Date(typeof t === "number" ? t : Date.parse(t)).toISOString();
const ms = (t) => (typeof t === "number" ? t : Date.parse(t));

// ---------------------------------------------------------------------------
// Bluesky
// ---------------------------------------------------------------------------

/** Words that make a post "about an earthquake" in the languages that matter most. */
export const QUAKE_RE =
  /quake|sismo|s[ée]isme|terremoto|temblor|gempa|lindol|deprem|erdbeben|aardbeving|trz[ęe]sienie|σεισμ|землетрясени|زلزال|زلزله|भूकंप|地震|지진|แผ่นดินไหว/i;

/** Build the default relevance filter for a query: quake queries must mention a quake word. */
function matcherFor(query, match) {
  if (match instanceof RegExp) return (p) => match.test(p.haystack);
  if (typeof match === "function") return match;
  if (match === false) return () => true;
  if (QUAKE_RE.test(query)) return (p) => QUAKE_RE.test(p.haystack);
  return () => true;
}

/** at://did/app.bsky.feed.post/rkey -> https://bsky.app/profile/{handle|did}/post/{rkey} */
export function postUrl(uri, handle) {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri || "");
  if (!m) return null;
  const who = handle && handle !== "handle.invalid" ? handle : m[1];
  return `https://bsky.app/profile/${who}/post/${m[2]}`;
}

function normPost(p) {
  const rec = p.record || {};
  const indexed = Date.parse(p.indexedAt);
  const created = Date.parse(rec.createdAt);
  const ext = p.embed?.external || rec.embed?.external || {};
  const text = rec.text || ext.title || "";
  return {
    t: Number.isFinite(indexed) ? indexed : created,
    createdAt: Number.isFinite(created) ? created : null,
    sortAt: Math.min(...[indexed, created].filter(Number.isFinite)),
    text,
    url: postUrl(p.uri, p.author?.handle),
    author: p.author?.handle || p.author?.did || null,
    haystack: [text, ext.title, ext.description].filter(Boolean).join(" \n "),
  };
}
const publicPost = (p) => (p ? { t: p.t, text: p.text, url: p.url, author: p.author } : null);

/** One searchPosts call over [since, until). Returns { posts, hitsTotal, complete }. 1 HTTP call. */
async function searchWindow(query, since, until) {
  const qs = new URLSearchParams({ q: query, limit: String(PAGE), sort: "latest", since: iso(since), until: iso(until) });
  calls.bsky++;
  const d = await fetchJSON(`${BSKY_SEARCH}?${qs}`, NET);
  const posts = (d.posts || []).map(normPost);
  const hitsTotal = Number.isFinite(d.hitsTotal) ? d.hitsTotal : posts.length;
  // Fewer posts than hitsTotal can also mean moderation removed a few; only the
  // total tells us whether one page covered the whole window.
  return { posts, hitsTotal, complete: hitsTotal <= PAGE };
}

/**
 * Bluesky trending topics. 1 HTTP call (2 if the richer endpoint fails).
 * -> [{ topic, title, description, url, postCount?, startedAt?, category?, status? }]
 */
export async function trending() {
  const link = (l) => (l ? (l.startsWith("http") ? l : `https://bsky.app${l}`) : null);
  try {
    calls.bsky++;
    const d = await fetchJSON(`${BSKY_PUBLIC}/app.bsky.unspecced.getTrends`, NET);
    if (Array.isArray(d.trends) && d.trends.length) {
      return d.trends.map((x) => ({
        topic: x.topic,
        title: x.displayName || x.topic,
        description: x.description || "",
        url: link(x.link),
        postCount: x.postCount ?? null,
        startedAt: x.startedAt ? Date.parse(x.startedAt) : null,
        category: x.category || null,
        status: x.status || null,
      }));
    }
  } catch (err) {
    console.warn("[social] getTrends", err.message);
  }
  calls.bsky++;
  const d = await fetchJSON(`${BSKY_PUBLIC}/app.bsky.unspecced.getTrendingTopics`, NET);
  return (d.topics || []).map((x) => ({
    topic: x.topic,
    title: x.displayName || x.topic,
    description: x.description || "",
    url: link(x.link),
  }));
}

/**
 * Earliest matching post visible at/after t0 (ms) and before t0 + windowMin. Scans
 * since/until windows forward from t0 (first window `initialMin`, default 2 min, grown
 * after quiet windows), shrinking any window that holds more than 100 hits, so the answer
 * is exact even under heavy traffic. Stops as soon as no later window can hold an earlier
 * post (sortAt <= indexedAt). Typically 1–3 HTTP calls; never more than `maxCalls`.
 * -> { t, text, url, author, createdAt } | null
 */
export async function firstPostAfter(query, t0, { windowMin = 180, initialMin = 2, maxCalls = 8, match } = {}) {
  t0 = ms(t0);
  const ok = matcherFor(query, match);
  const end = t0 + windowMin * MIN;
  let a = t0;
  let w = Math.max(1000, initialMin * MIN);
  let best = null;
  let n = 0;
  while (a < end && n < maxCalls) {
    if (best && a > best.t) break; // nothing sorted later can have been seen earlier
    const b = Math.min(a + w, end);
    const r = await searchWindow(query, a, b);
    n++;
    if (!r.complete && b - a > 1000) {
      // Too many hits to see them all: narrow the window (aim for ~60 hits).
      w = Math.max(1000, Math.floor((b - a) * Math.min(0.5, Math.max(0.1, 60 / r.hitsTotal))));
      continue;
    }
    for (const p of r.posts) {
      // t is indexedAt; a post indexed after the window is a late/backdated one.
      if (p.t < t0 || p.t > end || !ok(p)) continue;
      if (!best || p.t < best.t) best = p;
    }
    a = b;
    if (r.hitsTotal === 0) w *= 4;
    else if (r.hitsTotal < 30) w *= 2;
  }
  return best ? { ...publicPost(best), createdAt: best.createdAt } : null;
}

/**
 * How much Bluesky talked about `query` between since and until (ms or ISO; until
 * defaults to now).
 *   count    = Bluesky's own hit total for the window: exact (it is additive across
 *              windows) up to 10,000; `capped` = that ceiling was hit.
 *   relevant = posts that also pass the relevance filter: exact when count <= 100,
 *              otherwise estimated from the newest 100 (`estimated: true`).
 *   first/latest = earliest / newest relevant post by the time Bluesky indexed it.
 * HTTP calls: 1 when count <= 100; otherwise 1 + up to `firstCalls` (default 4) to
 * pin down `first` exactly (null if that budget runs out). `cap` is accepted for
 * compatibility but not needed: anonymous search cannot page, and hitsTotal is exact.
 * -> { count, capped, relevant, estimated, first, latest, calls }
 */
export async function countPosts(query, { since, until, firstCalls = 4, match } = {}) {
  const t1 = ms(since);
  const t2 = until == null ? Date.now() : ms(until);
  const ok = matcherFor(query, match);
  const before = calls.bsky;
  const r = await searchWindow(query, t1, t2);
  // Drop posts indexed long after the window (backdated createdAt).
  const good = r.posts.filter((p) => ok(p) && p.t <= t2 + 2 * MIN);
  const byT = [...good].sort((x, y) => x.t - y.t);
  let first = byT[0] || null;
  const latest = byT[byT.length - 1] || null;
  let relevant = good.length;
  if (!r.complete) {
    relevant = r.posts.length ? Math.round((r.hitsTotal * good.length) / r.posts.length) : 0;
    first = firstCalls > 0
      ? await firstPostAfter(query, t1, {
          windowMin: (t2 - t1) / MIN,
          initialMin: (t2 - t1) / MIN / 2,
          maxCalls: firstCalls,
          match: ok,
        })
      : null;
  }
  return {
    count: r.hitsTotal,
    capped: r.hitsTotal >= HITS_CEILING,
    relevant,
    estimated: !r.complete,
    first: publicPost(first),
    latest: publicPost(latest),
    calls: calls.bsky - before,
  };
}

// ---------------------------------------------------------------------------
// EMSC — felt reports
// ---------------------------------------------------------------------------

const emscTime = (s) => (s ? Date.parse(String(s).replace(" UTC", "Z").replace(/Z?$/, "Z")) : NaN);
const fdsnTime = (t) => new Date(t).toISOString().slice(0, 19);

function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function bestMatch(cands, { time, lat, lon, mag }) {
  return cands
    .filter((c) => Math.abs(c.time - time) <= 2 * MIN)
    .filter((c) => lat == null || km(lat, lon, c.lat, c.lon) < 150)
    .filter((c) => mag == null || c.mag == null || Math.abs(c.mag - mag) < 0.7)
    .sort((x, y) => Math.abs(x.time - time) - Math.abs(y.time - time))[0] || null;
}

const emscPage = (evid, unid) =>
  `https://www.emsc-csem.org/Earthquake_information/earthquake.php?id=${evid || unid}`;

/**
 * Read only the first entry of a zip over HTTP (the server ignores Range, so we stream
 * and cancel once the entry is in). Returns the entry as text, or null. 1 HTTP call.
 */
async function firstZipEntry(url, { maxBytes = 4e6, timeout = 10000 } = {}) {
  calls.emsc++;
  const res = await fetchRaw(url, { ...NET, timeout, headers: { Accept: "application/zip, */*" } });
  const reader = res.body.getReader();
  const chunks = [];
  let len = 0;
  let need = Infinity;
  let hdr = null;
  const timer = setTimeout(() => reader.cancel().catch(() => {}), timeout);
  try {
    while (len < Math.min(need, maxBytes)) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      len += value.length;
      if (!hdr && len >= 30) {
        const b = Buffer.concat(chunks);
        if (b.readUInt32LE(0) !== 0x04034b50) throw new Error("not a zip");
        hdr = {
          flag: b.readUInt16LE(6),
          method: b.readUInt16LE(8),
          csize: b.readUInt32LE(18),
          nameLen: b.readUInt16LE(26),
          extraLen: b.readUInt16LE(28),
        };
        hdr.start = 30 + hdr.nameLen + hdr.extraLen;
        if (!(hdr.flag & 8)) need = hdr.start + hdr.csize; // sizes known up front
      }
    }
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
  }
  if (!hdr) return null;
  const buf = Buffer.concat(chunks);
  const name = buf.subarray(30, 30 + hdr.nameLen).toString();
  if (!/\.csv$/i.test(name)) return null;
  const body = buf.subarray(hdr.start, hdr.flag & 8 ? buf.length : hdr.start + hdr.csize);
  if (hdr.method === 0) return body.toString("utf8");
  return inflateRawSync(body, { finishFlush: zc.Z_SYNC_FLUSH }).toString("utf8");
}

/** Testimony times (ms) from the EMSC thumbnails CSV. */
function testimonyTimes(csv) {
  const lines = csv.split(/\r?\n/);
  const head = lines.find((l) => /^#.*time/i.test(l));
  const col = head ? head.replace(/^#/, "").split(",").map((s) => s.trim().toLowerCase()).indexOf("time") : 2;
  const out = [];
  for (const l of lines) {
    if (!l || l.startsWith("#")) continue;
    const t = emscTime(l.split(",")[col]);
    if (Number.isFinite(t)) out.push(t);
  }
  return out;
}

/**
 * Match the EMSC event for a USGS quake (origin within 2 min, < 150 km, |Δmag| < 0.7)
 * and report LastQuake felt testimonies, including when the first one arrived.
 * HTTP calls: 1 (testimony index) + 1 (testimony CSV, only if testimonies > 0);
 * or 1 + 1 (FDSN event lookup) when EMSC has no testimonies for the event.
 * -> { emscId, url, testimonies, firstTestimony, region, emscTime, mag } | null
 */
export async function feltReports({ time, lat, lon, mag }, { firstTime = true } = {}) {
  const T = ms(time);
  const q = new URLSearchParams({ format: "json", starttime: fdsnTime(T - 2 * MIN), endtime: fdsnTime(T + 2 * MIN + 1000) });
  const rows = await emscJSON(`${EMSC_TESTIMONIES}?${q}`, []);
  const cands = (Array.isArray(rows) ? rows : []).map((e) => ({
    unid: e.ev_unid,
    evid: e.ev_evid,
    time: emscTime(e.ev_event_time),
    lat: e.ev_latitude,
    lon: e.ev_longitude,
    mag: e.ev_mag_value,
    region: e.ev_region,
    n: e.ev_nbtestimonies || 0,
  }));
  const hit = bestMatch(cands, { time: T, lat, lon, mag });

  if (hit) {
    let firstTestimony = null;
    if (firstTime && hit.n > 0) {
      try {
        const zq = new URLSearchParams({ eventid: hit.unid, format: "json", includeTestimonies: "true" });
        const csv = await firstZipEntry(`${EMSC_TESTIMONIES}?${zq}`);
        // A phone clock can be off; ignore anything claiming to precede the quake.
        const ts = csv ? testimonyTimes(csv).filter((t) => t >= hit.time - MIN) : [];
        if (ts.length) firstTestimony = Math.min(...ts);
      } catch (err) {
        console.warn("[social] EMSC testimonies", err.message);
      }
    }
    return {
      emscId: hit.unid,
      url: emscPage(hit.evid, hit.unid),
      testimonies: hit.n,
      firstTestimony,
      region: hit.region,
      emscTime: hit.time,
      mag: hit.mag,
    };
  }

  // No felt reports indexed: still identify the EMSC event so the UI can link to it.
  const f = new URLSearchParams({ format: "json", start: fdsnTime(T - 2 * MIN), end: fdsnTime(T + 2 * MIN + 1000) });
  if (mag != null) f.set("minmag", String(Math.max(0, mag - 0.7)));
  const fd = await emscJSON(`${EMSC_FDSN}?${f}`, { features: [] });
  const ev = bestMatch(
    (fd?.features || []).map((x) => ({
      unid: x.properties.unid || x.id,
      evid: x.properties.source_id,
      time: Date.parse(x.properties.time),
      lat: x.properties.lat,
      lon: x.properties.lon,
      mag: x.properties.mag,
      region: x.properties.flynn_region,
    })),
    { time: T, lat, lon, mag },
  );
  if (!ev) return null;
  return {
    emscId: ev.unid,
    url: emscPage(ev.evid, ev.unid),
    testimonies: 0,
    firstTestimony: null,
    region: ev.region,
    emscTime: ev.time,
    mag: ev.mag,
  };
}
