// GDACS (UN/EU Global Disaster Alert and Coordination System).
// Gives each disaster an alert level, exposure, and the news articles
// (Europe Media Monitor) written about it.
import { fetchJSON, parseUtc, ymd, DAY, HOUR } from "./util.mjs";

const API = "https://www.gdacs.org/gdacsapi/api";

export const TYPE_LABEL = {
  EQ: "Earthquake",
  TC: "Tropical cyclone",
  FL: "Flood",
  VO: "Volcano",
  DR: "Drought",
  WF: "Wildfire",
};

async function search({ types, alert, from, to, timeout = 25000, retries = 2 }) {
  const qs = `eventlist=${types}&fromDate=${from}&toDate=${to}&alertlevel=${alert}`;
  const j = await fetchJSON(`${API}/events/geteventlist/SEARCH?${qs}`, { timeout, retries });
  return (j.features || []).map(normalize);
}

function normalize(f) {
  const p = f.properties;
  const [lon, lat] = f.geometry?.coordinates || [null, null];
  return {
    key: `${p.eventtype}-${p.eventid}`,
    type: p.eventtype,
    eventid: p.eventid,
    name: p.name,
    eventname: p.eventname || "",
    country: p.country || "",
    iso3: p.iso3 || "",
    alert: p.alertlevel,
    alertscore: p.alertscore,
    start: parseUtc(p.fromdate),
    end: parseUtc(p.todate),
    current: String(p.iscurrent) === "true",
    severityText: p.severitydata?.severitytext || "",
    severityValue: p.severitydata?.severity ?? null,
    sourceid: p.sourceid || "",
    lat,
    lon,
    report: p.url?.report || null,
  };
}

/** Recent notable disasters: every orange/red event, plus the bigger greens.
 *  GDACS is erratic (the same request takes 2 s or over 60 s), so with a
 *  `store` each list's last good copy is kept and used when a request fails. */
export async function recentEvents({ days = 30, store } = {}) {
  const to = ymd(Date.now() + DAY);
  const from = ymd(Date.now() - days * DAY);
  const LISTS = {
    serious: { types: "EQ;TC;FL;VO;DR;WF", alert: "orange;red" },
    greenEQ: { types: "EQ", alert: "green" }, // the slow one
    greenTCVO: { types: "TC;VO", alert: "green" },
    greenFL: { types: "FL", alert: "green" },
  };
  const saved = (store && (await store.get("gdacs-lists"))) || {};
  const names = Object.keys(LISTS);
  const results = await Promise.allSettled(names.map((n) => search({ ...LISTS[n], from, to, timeout: 45000, retries: 1 })));
  const lists = {};
  names.forEach((n, i) => {
    const r = results[i];
    if (r.status === "fulfilled") {
      lists[n] = r.value;
      saved[n] = { at: Date.now(), value: r.value };
    } else if (saved[n] && Date.now() - saved[n].at < 2 * DAY) {
      console.warn(`[gdacs] ${n} list failed (${r.reason?.message || r.reason}); using the copy from ${new Date(saved[n].at).toISOString()}`);
      lists[n] = saved[n].value;
    } else {
      console.warn(`[gdacs] ${n} list failed (${r.reason?.message || r.reason}); no recent copy`);
      lists[n] = null;
    }
  });
  if (store) await store.set("gdacs-lists", saved);
  // Without the main list the run keeps the previous data instead.
  if (!lists.serious) throw results[0].reason;
  const serious = lists.serious;
  const greensA = [...(lists.greenEQ || []), ...(lists.greenTCVO || [])];
  const greensB = lists.greenFL || [];
  const greens = [...greensA, ...greensB].filter((e) => {
    if (e.type === "EQ") return (e.severityValue ?? 0) >= 5.8;
    return true;
  });
  const seen = new Map();
  for (const e of [...serious, ...greens]) {
    // Long-running droughts/floods: keep if still current.
    if (e.start < Date.now() - days * DAY && !e.current) continue;
    if (!seen.has(e.key)) seen.set(e.key, e);
  }
  return [...seen.values()];
}

/** Earthquake events on a given UTC day (used to match a USGS quake). */
export async function quakesOnDay(ts) {
  return search({
    types: "EQ",
    alert: "green;orange;red",
    from: ymd(ts - DAY),
    to: ymd(ts + DAY),
  });
}

/** People exposed (earthquakes only: people in MMI >= VII shaking). */
export async function exposure(e) {
  if (e.type !== "EQ") return null;
  const j = await fetchJSON(
    `${API}/events/geteventdata?eventtype=${e.type}&eventid=${e.eventid}`,
    { timeout: 20000 },
  );
  const d = j.properties?.earthquakedetails;
  if (!d) return null;
  const pop = Math.max(+d.shakepop || 0, +d.rapidpop || 0);
  return { people: pop, label: d.shakepopdescription || d.rapidpopdescription || "" };
}

/** News articles about the event (multilingual, from Europe Media Monitor). */
export async function news(e, { since } = {}) {
  let j = [];
  let missing = false;
  try {
    j = await fetchJSON(`${API}/emm/getemmnewsbykey?eventtype=${e.type}&eventid=${e.eventid}`, { timeout: 25000 });
  } catch (err) {
    if (err.status !== 404) throw err;
    missing = true; // GDACS has no news record for this event (unknown, not "zero")
  }
  const arts = Array.isArray(j) ? j : [];
  const floor = since ?? e.start - 2 * HOUR;
  const items = arts
    .map((a) => ({ t: parseUtc(a.pubdate), source: a.source, title: a.title, link: a.link }))
    .filter((a) => Number.isFinite(a.t) && a.t >= floor)
    .sort((a, b) => a.t - b.t);
  const sources = new Set(items.map((a) => a.source));
  const last7 = items.filter((a) => a.t > Date.now() - 7 * DAY).length;
  return {
    missing,
    count: items.length,
    sources: sources.size,
    last7,
    first: items[0] || null,
    // first article written after the event officially started
    firstAfterStart: items.find((a) => a.t >= e.start) || null,
    // newest headlines, skipping exact duplicates (syndicated copies)
    sample: [...new Map(items.slice().reverse().map((a) => [a.title, a])).values()]
      .slice(0, 5)
      .map(({ t, source, title, link }) => ({ t, source, title, link })),
  };
}
