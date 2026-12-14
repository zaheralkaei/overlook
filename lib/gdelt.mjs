// GDELT 2.0 raw 15-minute export files (no search API, so no rate limits).
//
//  - EVENTS export  -> "world news mood": 24 h of NumArticles / AvgTone on a 5° grid,
//                      plus the most covered named places.
//  - GKG file       -> news articles about each disaster we track (theme + distance match).
//
// Files: https://data.gdeltproject.org/gdeltv2/YYYYMMDDHHMMSS.export.CSV.zip and .gkg.csv.zip,
// one per 15 minutes (minutes 00/15/30/45, UTC). Each zip holds a single tab-separated file.
import { inflateRawSync } from "node:zlib";
import { fetchRaw, fetchText, pool, budget, MIN, HOUR, DAY, FIRST_WINDOW } from "./util.mjs";

// data.gdeltproject.org is a front for a Google Cloud Storage bucket; it intermittently answers
// 404 for files that exist (seen for ~half the requests on recent slots), while the bucket's
// direct URL answers reliably. Try the direct URL first, the official host second.
const BASES = ["https://storage.googleapis.com/data.gdeltproject.org/gdeltv2", "https://data.gdeltproject.org/gdeltv2"];
const SLOT = 15 * MIN;
const MOOD_WINDOW = DAY;
const CELL = 5; // degrees
const COLS = 360 / CELL; // 72
const ROWS = 180 / CELL; // 36
const MIN_CELL_ARTICLES = 10; // over the 24 h window
const TOP_PLACES = 15;
const PLACES_PER_HOUR = 80; // kept in state per hour bucket
const SAMPLE = 3;
const SEEN_CAP = 3000; // URL hashes kept per event for de-duplication
const EVENT_TTL = 14 * DAY;
const MISS_RETRY_AGE = 3 * HOUR; // a 404 newer than this may still appear later
const MISS_RETRIES = 4;

// GDELT 2.0 event table (61 tab-separated columns, 0-based).
const E = { NUM_ARTICLES: 33, AVG_TONE: 34, GEO_TYPE: 51, GEO_NAME: 52, GEO_CC: 53, GEO_LAT: 56, GEO_LON: 57, MIN_COLS: 58 };
// GDELT 2.1 GKG (27 columns, 0-based).
const G = { SRC_COLLECTION: 2, SOURCE: 3, URL: 4, V1_THEMES: 7, V2_THEMES: 8, V1_LOCS: 9, V2_LOCS: 10, EXTRAS: 26 };

// Natural-disaster themes per event type (GKG names, checked against real files).
const THEMES = {
  EQ: /^NATURAL_DISASTER_(EARTHQUAKES?|AFTERSHOCKS?|TREMORS?|SEISMIC\w*|TSUNAMIS?|TIDAL_WAVES?)$/,
  TC: /^NATURAL_DISASTER_(HURRICANES?|TYPHOONS?|CYCLONES?|TROPICAL_STORMS?|TROPICAL_CYCLONES?|TROPICAL_DEPRESSIONS?|SUPER_TYPHOONS?|STORM_SURGES?)$/,
  FL: /^NATURAL_DISASTER_(FLOODS?|FLOODING|FLOODED(_\w+)?|FLASH_FLOODS?|FLASH_FLOODING|FLOODWATERS?|FLOOD_WATERS?|FLOOD_WARNINGS?|HIGH_WATERS?)$/,
  VO: /^NATURAL_DISASTER_(VOLCANO(ES|S)?|VOLCANIC|ERUPTIONS?|ERUPTED|LAVA|MAGMA|ASH_CLOUDS?)$/,
  WF: /^NATURAL_DISASTER_(WILDFIRES?|WILD_FIRES?|FOREST_FIRES?|BUSHFIRES?|BUSH_FIRES?|BRUSH_FIRES?|GRASS_FIRES?)$/,
  DR: /^NATURAL_DISASTER_(DROUGHTS?)$/,
};
const RADIUS_KM = { EQ: 400, TC: 900, FL: 500, VO: 250, WF: 350, DR: 1500 };

// ---------------------------------------------------------------- small helpers

const pad = (n) => String(n).padStart(2, "0");
const slotId = (ts) => {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00`;
};
const slotTs = (id) => Date.UTC(+id.slice(0, 4), +id.slice(4, 6) - 1, +id.slice(6, 8), +id.slice(8, 10), +id.slice(10, 12), +id.slice(12, 14) || 0);
const floorSlot = (ts) => Math.floor(ts / SLOT) * SLOT;
const hourKey = (id) => id.slice(0, 10); // YYYYMMDDHH

function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** 32-bit FNV-1a, base36: compact URL fingerprint for de-duplication. */
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1);
    return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
  });

/** Extract the single file of a .zip (central directory -> local header -> raw deflate). */
export function unzipSingle(buf) {
  const min = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("zip: no end-of-central-directory record");
  const cd = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error("zip: bad central directory");
  const method = buf.readUInt16LE(cd + 10);
  const csize = buf.readUInt32LE(cd + 20);
  const usize = buf.readUInt32LE(cd + 24);
  const local = buf.readUInt32LE(cd + 42);
  if (csize === 0xffffffff || local === 0xffffffff) throw new Error("zip: zip64 not supported");
  if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("zip: bad local header");
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + csize);
  if (method === 0) return data;
  if (method !== 8) throw new Error(`zip: unsupported method ${method}`);
  const out = inflateRawSync(data);
  if (usize && out.length !== usize) throw new Error(`zip: size mismatch ${out.length} != ${usize}`);
  return out;
}

/** Download + unzip one GDELT file. Returns text, or null if every source says 404. */
async function getFile(id, kind, timeout) {
  const name = `${id}.${kind === "e" ? "export.CSV" : "gkg.csv"}.zip`;
  let lastErr = null;
  for (const base of BASES) {
    try {
      const res = await fetchRaw(`${base}/${name}`, { timeout, retries: 1, headers: { Accept: "*/*" } });
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) continue;
      return unzipSingle(buf).toString("utf8");
    } catch (err) {
      if (err.status !== 404 && err.status !== 403) lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

/** Newest available slot per lastupdate.txt, else estimated from the clock. */
async function latestSlot() {
  for (const base of BASES) {
    try {
      const txt = await fetchText(`${base}/lastupdate.txt`, { timeout: 5000, retries: 1 });
      const m = txt.match(/(\d{14})\.export\.CSV\.zip/);
      if (m) return slotTs(m[1]);
    } catch (err) {
      console.warn("[gdelt] lastupdate.txt:", err.message);
    }
  }
  return floorSlot(Date.now() - 20 * MIN);
}

// ---------------------------------------------------------------- mood (EVENTS export)

/** Hour bucket in memory: cells Map<idx,[articles,toneSum]>, places Map<name,[cc,type,lat,lon,articles,toneSum]>. */
function loadHour(h) {
  const cells = new Map();
  const c = h?.c || [];
  for (let i = 0; i + 2 < c.length; i += 3) cells.set(c[i], [c[i + 1], c[i + 2]]);
  const places = new Map();
  for (const p of h?.p || []) places.set(p[0], p.slice(1));
  return { cells, places, n: h?.n || 0 };
}

function saveHour(b) {
  const c = [];
  for (const [idx, [a, t]] of [...b.cells].sort((x, y) => x[0] - y[0])) c.push(idx, a, Math.round(t));
  const p = [...b.places]
    .sort((x, y) => y[1][4] - x[1][4])
    .slice(0, PLACES_PER_HOUR)
    .map(([name, v]) => [name, v[0], v[1], v[2], v[3], v[4], Math.round(v[5])]);
  return { n: b.n, c, p };
}

function addEvents(text, b) {
  let rows = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    if (f.length < E.MIN_COLS) continue;
    const lat = parseFloat(f[E.GEO_LAT]);
    const lon = parseFloat(f[E.GEO_LON]);
    const n = parseInt(f[E.NUM_ARTICLES], 10);
    const tone = parseFloat(f[E.AVG_TONE]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !(n > 0) || !Number.isFinite(tone)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const row = Math.min(ROWS - 1, Math.floor((lat + 90) / CELL));
    const col = Math.floor((((lon + 180) % 360) + 360) % 360 / CELL) % COLS;
    const idx = row * COLS + col;
    const cell = b.cells.get(idx);
    if (cell) { cell[0] += n; cell[1] += tone * n; } else b.cells.set(idx, [n, tone * n]);
    const name = f[E.GEO_NAME];
    if (name) {
      const p = b.places.get(name);
      if (p) { p[4] += n; p[5] += tone * n; } else b.places.set(name, [f[E.GEO_CC] || "", +f[E.GEO_TYPE] || 0, +lat.toFixed(3), +lon.toFixed(3), n, tone * n]);
    }
    rows++;
  }
  return rows;
}

function buildMood(state, latest) {
  const fromTs = latest + SLOT - MOOD_WINDOW;
  const cells = new Map();
  const places = new Map();
  let slots = 0;
  let first = Infinity;
  for (const [hk, h] of Object.entries(state.hours)) {
    const hts = slotTs(hk + "0000");
    if (hts + HOUR <= fromTs) continue;
    first = Math.min(first, hts);
    slots += h.n || 0;
    const c = h.c || [];
    for (let i = 0; i + 2 < c.length; i += 3) {
      const cur = cells.get(c[i]);
      if (cur) { cur[0] += c[i + 1]; cur[1] += c[i + 2]; } else cells.set(c[i], [c[i + 1], c[i + 2]]);
    }
    for (const [name, cc, type, lat, lon, a, t] of h.p || []) {
      const cur = places.get(name);
      if (cur) { cur.articles += a; cur.t += t; } else places.set(name, { name, cc, type, lat, lon, articles: a, t });
    }
  }
  const round1 = (x) => Math.round(x * 100) / 100;
  return {
    from: Number.isFinite(first) ? new Date(Math.max(first, fromTs)).toISOString() : null,
    to: new Date(latest + SLOT).toISOString(),
    slots,
    cells: [...cells]
      .filter(([, [a]]) => a >= MIN_CELL_ARTICLES)
      .map(([idx, [a, t]]) => ({
        lat: Math.floor(idx / COLS) * CELL - 90 + CELL / 2,
        lon: (idx % COLS) * CELL - 180 + CELL / 2,
        articles: a,
        tone: round1(t / a),
      })),
    places: [...places.values()]
      .sort((x, y) => y.articles - x.articles)
      .slice(0, TOP_PLACES)
      .map((p) => ({ name: p.name, country: p.cc, type: p.type, lat: p.lat, lon: p.lon, articles: p.articles, tone: round1(p.t / p.articles) })),
  };
}

// ---------------------------------------------------------------- disasters (GKG)

function parseLocs(f) {
  const out = [];
  const v1 = f[G.V1_LOCS];
  if (v1) {
    for (const loc of v1.split(";")) {
      const p = loc.split("#"); // type#name#cc#adm1#lat#long#featureid
      const lat = parseFloat(p[4]);
      const lon = parseFloat(p[5]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lat, lon]);
    }
  } else if (f[G.V2_LOCS]) {
    for (const loc of f[G.V2_LOCS].split(";")) {
      const p = loc.split("#"); // type#name#cc#adm1#adm2#lat#long#featureid#offset
      const lat = parseFloat(p[5]);
      const lon = parseFloat(p[6]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lat, lon]);
    }
  }
  return out;
}

function themeTypes(f, types) {
  const found = new Set();
  const check = (t) => {
    if (!t.startsWith("NATURAL_DISASTER_")) return;
    for (const type of types) if (!found.has(type) && THEMES[type].test(t)) found.add(type);
  };
  for (const t of (f[G.V1_THEMES] || "").split(";")) check(t);
  for (const t of (f[G.V2_THEMES] || "").split(";")) check(t.split(",")[0]);
  return found;
}

/** Scan one GKG file; record matches into evState. Returns number of matched (record, event) pairs. */
function addGkg(text, t, byType, evState) {
  const types = [...byType.keys()];
  let matches = 0;
  for (const line of text.split("\n")) {
    if (!line.includes("NATURAL_DISASTER_")) continue;
    const f = line.split("\t");
    if (f.length < 11) continue;
    const found = themeTypes(f, types);
    if (!found.size) continue;
    const locs = parseLocs(f);
    if (!locs.length) continue;
    const url = f[G.URL] || "";
    const h = hash(url);
    for (const type of found) {
      const r = RADIUS_KM[type];
      for (const ev of byType.get(type)) {
        if (t < ev.start - HOUR) continue;
        if (!locs.some(([la, lo]) => km(la, lo, ev.lat, ev.lon) <= r)) continue;
        const s = evState[ev.key];
        if (s.h.includes(h)) continue;
        s.h.push(h);
        if (s.h.length > SEEN_CAP) s.h.splice(0, s.h.length - SEEN_CAP);
        s.a++;
        if (t < ev.start + FIRST_WINDOW) s.a3 = (s.a3 || 0) + 1;
        if (!s.f || t < s.f) s.f = t;
        if (/^https?:\/\//.test(url)) {
          const title = (f[G.EXTRAS] || "").match(/<PAGE_TITLE>(.*?)<\/PAGE_TITLE>/)?.[1];
          s.s.push([url, f[G.SOURCE] || "", t, title ? decodeEntities(title).slice(0, 160) : ""]);
          s.s.sort((x, y) => y[2] - x[2]);
          if (s.s.length > SAMPLE) s.s.length = SAMPLE;
        }
        matches++;
      }
    }
  }
  return matches;
}

// ---------------------------------------------------------------- main entry

/**
 * Process new GDELT 15-minute slots and update rolling aggregates.
 * @param {object|null} state  persisted by the caller between runs
 * @param {object} opts
 *   events    [{ key, type: EQ|TC|FL|VO|WF|DR, lat, lon, start (ms or ISO) }]
 *   maxSlots  max slots to download this run (default 2; default seedHours*4 in seed mode)
 *   seedHours look back this many hours for unprocessed slots (0 = normal 24 h window)
 *   budgetMs  stop starting new slots after this long (default 8 s, 10 min in seed mode)
 *   concurrency parallel slot downloads (default 2, 6 in seed mode)
 * @returns {{ state, mood, perEvent }}
 */
export async function updateGdelt(state, { events = [], maxSlots, seedHours = 0, budgetMs, concurrency } = {}) {
  const seed = seedHours > 0;
  const limit = maxSlots ?? (seed ? Math.ceil(seedHours * 4) : 2);
  const clock = budget(budgetMs ?? (seed ? 10 * MIN : 8000));
  const timeout = seed ? 30000 : 6000;
  const now = Date.now();

  state = state && typeof state === "object" ? state : {};
  state.v = 1;
  state.done ||= {}; // slotId -> bitmask: 1 export handled, 2 gkg handled
  state.miss ||= {}; // "slotId.e|g" -> 404 count
  state.hours ||= {}; // YYYYMMDDHH -> { n, c: [idx, articles, toneSum, ...], p: [[name, cc, type, lat, lon, articles, toneSum]] }
  state.ev ||= {}; // key -> { a, f, s: [[url, source, t, title]], h: [hash], p: lastSeenMs }

  // Disaster events passed in this run.
  const byType = new Map();
  for (const ev of events) {
    if (!ev || !ev.key || !THEMES[ev.type] || !Number.isFinite(+ev.lat) || !Number.isFinite(+ev.lon)) continue;
    const start = typeof ev.start === "number" ? ev.start : Date.parse(ev.start);
    const e = { key: String(ev.key), type: ev.type, lat: +ev.lat, lon: +ev.lon, start: Number.isFinite(start) ? start : 0 };
    if (!byType.has(e.type)) byType.set(e.type, []);
    byType.get(e.type).push(e);
    const s = (state.ev[e.key] ||= { a: 0, f: null, s: [], h: [] });
    s.p = now;
    s.t0 ||= now; // watching since (older entries: from this version on)
  }

  // Which slots still need work, newest first.
  const latest = await latestSlot();
  const windowMs = Math.max(MOOD_WINDOW, seedHours * HOUR);
  const moodFrom = latest + SLOT - MOOD_WINDOW;
  const todo = [];
  for (let t = latest; t > latest - windowMs; t -= SLOT) {
    const id = slotId(t);
    const need = (t >= moodFrom ? 1 : 0) | 2;
    const missing = need & ~(state.done[id] || 0);
    if (missing) todo.push({ id, t, need: missing });
  }

  const hourCache = new Map();
  const hourOf = (id) => {
    const k = hourKey(id);
    if (!hourCache.has(k)) hourCache.set(k, loadHour(state.hours[k]));
    return hourCache.get(k);
  };
  const markMissing = (slot, kind, bit) => {
    const mk = `${slot.id}.${kind}`;
    state.miss[mk] = (state.miss[mk] || 0) + 1;
    if (now - slot.t > MISS_RETRY_AGE || state.miss[mk] >= MISS_RETRIES) {
      state.done[slot.id] = (state.done[slot.id] || 0) | bit;
      delete state.miss[mk];
    }
  };

  let started = 0; // slots that had real data to process
  let attempted = 0;
  const stats = { slots: 0, missing: 0, failed: 0, eventRows: 0, gkgMatches: 0 };
  await pool(todo, concurrency ?? (seed ? 6 : 2), async (slot) => {
    if (started >= limit || attempted >= limit + 4 || clock.over()) return;
    attempted++;
    started++;
    const [ex, gk] = await Promise.allSettled([
      slot.need & 1 ? getFile(slot.id, "e", timeout) : Promise.resolve(undefined),
      slot.need & 2 && byType.size ? getFile(slot.id, "g", timeout) : Promise.resolve(undefined),
    ]);
    let gotData = false;
    let failed = false;
    // EVENTS export -> mood
    if (slot.need & 1) {
      if (ex.status === "rejected") {
        stats.failed++;
        failed = true;
        console.warn(`[gdelt] export ${slot.id}: ${ex.reason?.message}`);
      } else if (ex.value === null) {
        stats.missing++;
        markMissing(slot, "e", 1);
      } else {
        try {
          const b = hourOf(slot.id);
          stats.eventRows += addEvents(ex.value, b);
          b.n++;
          state.done[slot.id] = (state.done[slot.id] || 0) | 1;
          gotData = true;
        } catch (err) {
          stats.failed++;
          console.warn(`[gdelt] export ${slot.id} parse: ${err.message}`);
        }
      }
    }
    // GKG -> disasters
    if (slot.need & 2) {
      if (!byType.size) {
        state.done[slot.id] = (state.done[slot.id] || 0) | 2; // nothing to look for
      } else if (gk.status === "rejected") {
        stats.failed++;
        failed = true;
        console.warn(`[gdelt] gkg ${slot.id}: ${gk.reason?.message}`);
      } else if (gk.value === null) {
        stats.missing++;
        markMissing(slot, "g", 2);
      } else {
        try {
          stats.gkgMatches += addGkg(gk.value, slot.t, byType, state.ev);
          state.done[slot.id] = (state.done[slot.id] || 0) | 2;
          gotData = true;
        } catch (err) {
          stats.failed++;
          console.warn(`[gdelt] gkg ${slot.id} parse: ${err.message}`);
        }
      }
    }
    if (gotData) stats.slots++;
    else if (!failed) started--; // a pure 404 is cheap; don't let it use up the slot budget
  });

  // Write back hour buckets and prune old state.
  for (const [k, b] of hourCache) state.hours[k] = saveHour(b);
  for (const k of Object.keys(state.hours)) if (slotTs(k + "0000") + HOUR <= moodFrom) delete state.hours[k];
  const keepFrom = latest - windowMs;
  for (const id of Object.keys(state.done)) if (slotTs(id) <= keepFrom) delete state.done[id];
  for (const k of Object.keys(state.miss)) if (slotTs(k.slice(0, 14)) <= keepFrom) delete state.miss[k];
  for (const [k, s] of Object.entries(state.ev)) if (!(now - (s.p || 0) < EVENT_TTL)) delete state.ev[k];

  const perEvent = {};
  for (const list of byType.values()) {
    for (const ev of list) {
      const s = state.ev[ev.key];
      perEvent[ev.key] = {
        articles: s.a,
        // GDELT is read for the last 24 h only, so the first 3 days are complete
        // only if we were already watching when the disaster started.
        first3d: s.t0 - MOOD_WINDOW <= ev.start ? s.a3 || 0 : null,
        first: s.f || null,
        sample: s.s.map(([url, source, t, title]) => ({ url, source, t, ...(title ? { title } : {}) })),
      };
    }
  }

  const left = todo.length - stats.slots;
  console.log(`[gdelt] ${stats.slots} slot(s) processed, ${stats.missing} missing file(s), ${stats.failed} failure(s), ${stats.eventRows} event rows, ${stats.gkgMatches} disaster matches, ~${Math.max(0, left)} slot(s) still pending`);
  return { state, mood: buildMood(state, latest), perEvent };
}
