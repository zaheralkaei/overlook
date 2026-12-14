// HISTORY — a small summary of each day, and a rolling rollup the site reads.
//
// history/YYYY-MM-DD.json  the day's last snapshot, boiled down to each
//                          disaster's scores and attention counts plus the races
// history.json             the last 26 weeks merged from those files: one record
//                          per disaster (latest values) and per race
//
// Disaster records keep the snapshot's field names (news.count, wiki.views,
// ...first3d), so the page scores them with the same code as the live view.
import { regionOf } from "./regions.mjs";
import { DAY, FIRST_WINDOW } from "./util.mjs";

export const VERSION = 1;
const pick = (o, keys) => (o ? Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, o[k]])) : null);

/** One disaster from a snapshot, without samples, summaries or links. */
function disaster(e) {
  return {
    key: e.key,
    type: e.type,
    label: e.label,
    country: e.country,
    iso3: e.iso3 || "",
    region: regionOf(e.iso3),
    alert: e.alert,
    start: e.start,
    end: e.end ?? null,
    lat: e.lat,
    lon: e.lon,
    severity: e.severity,
    impact: e.impact || null,
    news: pick(e.news, ["count", "first3d", "missing"]),
    gdelt: pick(e.gdelt, ["articles", "first3d"]),
    outlets: pick(e.outlets, ["count", "first3d", "outlets"]),
    gnews: pick(e.gnews, ["count", "first3d", "capped", "first3dCapped", "sources"]),
    wiki: pick(e.wiki, ["title", "url", "views", "first3d"]),
    social: pick(e.social, ["count", "first3d", "estimated", "capped"]),
  };
}

function race(r) {
  const signals = Object.fromEntries(
    Object.entries(r.signals || {}).filter(([, s]) => s?.t).map(([k, s]) => [k, Math.round((s.t - r.time) / 60000)]),
  );
  return { id: r.id, title: r.title, mag: r.mag, place: r.place, country: r.country, time: r.time, winner: r.winner, signals };
}

/** Boil a full snapshot down to the day's summary (also converts old full-size files). */
export function summarise(snapshot) {
  if (snapshot?.v === VERSION) return snapshot;
  const at = snapshot.generatedAt;
  return {
    v: VERSION,
    day: new Date(at).toISOString().slice(0, 10),
    at,
    disasters: (snapshot.seen?.events || []).map(disaster),
    races: (snapshot.first?.races || []).map(race),
    // how long each source took to notice each disaster (minutes)
    notice: (snapshot.notice?.events || []).map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !/Source$/.test(k)))),
  };
}

const SOURCES = ["news", "gdelt", "outlets", "gnews", "wiki", "social"];

/** Newer values win, but a first-3-days count is never replaced by "unknown". */
function merge(old, cur) {
  if (!old) return { ...cur };
  const out = { ...cur };
  for (const k of SOURCES) {
    if (old[k]?.first3d != null && cur[k] && cur[k].first3d == null) out[k] = { ...cur[k], first3d: old[k].first3d };
    if (old[k] && !cur[k]) out[k] = old[k]; // a source that dropped out keeps its last numbers
  }
  return out;
}

/**
 * Merge daily summaries (oldest first) into the rollup the page reads.
 * Each disaster's window is judged against when we first saw it: one that
 * started over 30 days before that is "too old" to compare over its first days.
 */
export function rollup(days, { now = Date.now(), weeks = 26 } = {}) {
  const from = now - weeks * 7 * DAY;
  const disasters = new Map();
  const races = new Map();
  const notice = new Map();
  for (const d of days) {
    for (const e of d.disasters || []) {
      const old = disasters.get(e.key);
      disasters.set(e.key, { ...merge(old, e), firstSeen: old?.firstSeen ?? d.at, lastSeen: d.at });
    }
    for (const r of d.races || []) races.set(r.id, r);
    for (const n of d.notice || []) notice.set(n.key, { ...notice.get(n.key), ...n });
  }
  const list = [...disasters.values()]
    .filter((e) => e.start >= from || (e.end ?? e.lastSeen) >= from)
    .map((e) => ({ ...e, window: { open: now < e.start + FIRST_WINDOW, tooOld: e.start < e.firstSeen - 30 * DAY } }))
    .sort((a, b) => b.start - a.start);
  return {
    v: VERSION,
    at: now,
    firstDay: days[0]?.day ?? null,
    lastDay: days.at(-1)?.day ?? null,
    days: days.length,
    disasters: list,
    races: [...races.values()].filter((r) => r.time >= from).sort((a, b) => b.time - a.time),
    notice: [...notice.values()].filter((n) => n.start >= from).sort((a, b) => b.start - a.start),
  };
}
