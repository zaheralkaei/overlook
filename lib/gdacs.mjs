// GDACS (UN/EU Global Disaster Alert and Coordination System).
// Gives each disaster an alert level, exposure, and the news articles
// (Europe Media Monitor) written about it.
import { fetchJSON, fetchText, note, parseUtc, ymd, DAY, HOUR, FIRST_WINDOW } from "./util.mjs";

const API = "https://www.gdacs.org/gdacsapi/api";
const RSS_7D = "https://www.gdacs.org/xml/rss_7d.xml";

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

// ---- RSS backup -------------------------------------------------------
// The 7-day RSS feed is a static file that stays fast when the search API
// is overloaded. It holds every event GDACS added or changed in the last
// week (plus ongoing ones), in the same shape the API gives.
const ALERT_SCORE = { Green: 1, Orange: 2, Red: 3 };
const unxml = (s) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, "&").trim();

export function parseRss(xml) {
  const out = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const tag = (name) => {
      const m = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
      return m ? unxml(m[1]) : "";
    };
    const attr = (name, a) => item.match(new RegExp(`<${name}\\s[^>]*\\b${a}="([^"]*)"`))?.[1] ?? null;
    const type = tag("gdacs:eventtype");
    const eventid = Number(tag("gdacs:eventid"));
    if (!type || !Number.isFinite(eventid) || tag("gdacs:temporary") === "true") continue;
    const alert = tag("gdacs:alertlevel") || tag("gdacs:episodealertlevel");
    const country = tag("gdacs:country");
    const sev = attr("gdacs:severity", "value");
    const lat = Number(tag("geo:lat"));
    const lon = Number(tag("geo:long"));
    const eventname = tag("gdacs:eventname");
    out.push({
      key: `${type}-${eventid}`,
      type,
      eventid,
      name: type === "TC" && eventname ? `Tropical Cyclone ${eventname}` : `${TYPE_LABEL[type] || type} in ${country}`,
      eventname,
      country,
      iso3: tag("gdacs:iso3"),
      alert,
      alertscore: ALERT_SCORE[alert] ?? null,
      start: Date.parse(tag("gdacs:fromdate")),
      end: Date.parse(tag("gdacs:todate")),
      current: tag("gdacs:iscurrent") === "true",
      severityText: tag("gdacs:severity"),
      severityValue: sev == null || sev === "" ? null : Number(sev),
      sourceid: "",
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      report: tag("link").replace(/^http:/, "https:") || null,
      via: "rss",
    });
  }
  return out;
}

async function rssEvents() {
  return parseRss(await fetchText(RSS_7D, { timeout: 30000, retries: 1 }));
}

/** Does an event belong to an API list ("EQ;TC" + "orange;red")? */
const inList = (e, { types, alert }) =>
  types.split(";").includes(e.type) && alert.split(";").includes(String(e.alert).toLowerCase());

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
  const rssP = rssEvents().catch((err) => {
    note("gdacs", `RSS backup failed (${err.message || err})`);
    return null;
  });
  const results = await Promise.allSettled(names.map((n) => search({ ...LISTS[n], from, to, timeout: 45000, retries: 1 })));
  const lists = {};
  let rss;
  for (const [i, n] of names.entries()) {
    const r = results[i];
    if (r.status === "fulfilled") {
      lists[n] = r.value;
      saved[n] = { at: Date.now(), value: r.value };
      continue;
    }
    // The search failed: use the last good copy and add what the RSS feed
    // has for this list, so new events still show up while the API is down.
    if (rss === undefined) rss = await rssP;
    const fromRss = rss ? rss.filter((e) => inList(e, LISTS[n])) : null;
    const copy = saved[n] && Date.now() - saved[n].at < 2 * DAY ? saved[n] : null;
    const why = r.reason?.message || r.reason;
    if (!copy && !fromRss) {
      note("gdacs", `${n} list failed (${why}); no recent copy, no RSS`);
      lists[n] = null;
      continue;
    }
    // RSS entries are newer, so they replace the saved copy's version.
    const merged = new Map((copy?.value || []).map((e) => [e.key, e]));
    for (const e of fromRss || []) merged.set(e.key, e);
    lists[n] = [...merged.values()];
    const parts = [copy && `copy from ${new Date(copy.at).toISOString()}`, fromRss && `${fromRss.length} from RSS`];
    note("gdacs", `${n} list failed (${why}); using ${parts.filter(Boolean).join(" + ")}`);
  }
  if (store) await store.set("gdacs-lists", saved);
  // Without the main list (API, saved copy and RSS all failed) the run
  // keeps the previous data instead.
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

/** Sum flood impact reports ("sendai") by kind; the same report can appear twice. */
export function sendaiTotals(list = []) {
  const seen = new Set();
  const out = { deaths: 0, missing: 0, displaced: 0, affected: 0, reports: 0 };
  for (const s of list) {
    const n = Number(s.sendaivalue);
    if (!Number.isFinite(n) || n <= 0) continue;
    const id = [s.sendainame, s.region, s.sendaivalue, s.onset_date].join("|");
    if (seen.has(id)) continue;
    seen.add(id);
    out.reports++;
    const kind = String(s.sendainame || "").toLowerCase();
    if (/dead|death|kill|fatal/.test(kind)) out.deaths += n;
    else if (/missing/.test(kind)) out.missing += n;
    else if (/displac|evacuat|homeless/.test(kind)) out.displaced += n;
    else if (/affect/.test(kind)) out.affected += n;
  }
  return out;
}

/** Population inside a cyclone's tropical-storm-force wind zone (GDACS impact file). */
async function cyclonePeople(p) {
  const res = (p.impacts || []).map((i) => i.resource?.buffer39).filter(Boolean);
  if (!res.length) return null;
  const j = await fetchJSON(res.at(-1), { timeout: 20000, retries: 1 });
  for (const d of j.datums || []) {
    for (const dd of d.datum || []) {
      const s = (dd.scalars?.scalar || []).find((x) => /^SUMPOP/i.test(x.name));
      if (s && Number.isFinite(+s.value)) return +s.value;
    }
  }
  return null;
}

/**
 * How many people a disaster reaches, from GDACS event data:
 * earthquakes: people in strong shaking (MMI VII+); cyclones: people in
 * tropical-storm-force winds; floods: reported deaths, missing and displaced;
 * droughts: affected area. kind says which "people" means.
 */
export async function exposure(e) {
  if (!["EQ", "TC", "FL", "DR"].includes(e.type)) return null;
  const j = await fetchJSON(`${API}/events/geteventdata?eventtype=${e.type}&eventid=${e.eventid}`, { timeout: 20000 });
  const p = j.properties || {};
  if (e.type === "EQ") {
    const d = p.earthquakedetails;
    if (!d) return null;
    const pop = Math.max(+d.shakepop || 0, +d.rapidpop || 0);
    return { kind: "shaking", people: pop, label: d.shakepopdescription || d.rapidpopdescription || "" };
  }
  if (e.type === "TC") {
    const people = await cyclonePeople(p).catch(() => null);
    return people == null ? null : { kind: "wind", people, label: "" };
  }
  if (e.type === "FL") {
    const t = sendaiTotals(p.sendai);
    return { kind: "reports", people: 0, deaths: t.deaths, missing: t.missing, displaced: t.displaced, affected: t.affected, reports: t.reports, label: "" };
  }
  const area = Number(p.severitydata?.severity);
  return { kind: "area", people: 0, areaKm2: Number.isFinite(area) ? area : null, countries: (p.affectedcountries || []).length, label: "" };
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
    // Same window for every disaster: articles in its first 3 days (unknown if
    // the event is older than the look-back, which then starts after it).
    first3d: floor <= e.start ? items.filter((a) => a.t < e.start + FIRST_WINDOW).length : null,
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
