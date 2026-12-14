// SEEN — did the world notice? Severity vs attention for current disasters.
import * as gdacs from "./gdacs.mjs";
import * as wiki from "./wikipedia.mjs";
import { pool, clamp, DAY, FIRST_WINDOW } from "./util.mjs";
import { countPosts, QUAKE_RE } from "./social.mjs";

/** Words that show a post is really about this kind of disaster (several languages). */
export const TYPE_RE = {
  EQ: QUAKE_RE,
  TC: /cyclone|typhoon|hurricane|tropical storm|storm|tormenta|cicl[oó]n|tif[oó]n|siklon|taifun/i,
  FL: /flood|inundaci|banjir|überschwemm|hochwasser|inondation|enchente|alluvion|lũ|baha/i,
  VO: /volcan|vulkan|erupt|gunung/i,
  DR: /drought|sequ[ií]a|kekeringan|dürre|s[ée]cheresse|famine|hunger/i,
  WF: /wildfire|bushfire|forest fire|incendio|feux|kebakaran|waldbrand|fire/i,
};

/** Short, searchable country name ("Islamic Republic of Iran" -> "Iran"). */
export function cleanCountry(c) {
  const first = String(c || "").split(",")[0].split("(")[0].trim();
  const map = {
    "Russian Federation": "Russia", "Viet Nam": "Vietnam", "Syrian Arab Republic": "Syria", "Türkiye": "Turkey",
    "United Republic of Tanzania": "Tanzania", "Democratic Republic of Congo": "Congo", "Democratic Republic of the Congo": "Congo",
    "Lao People's Democratic Republic": "Laos", "Republic of Korea": "Korea", "United States of America": "United States",
  };
  return map[first] || first.replace(/^(Islamic Republic of|Republic of|Kingdom of|State of)\s+/i, "");
}

/** Search words for an event: the storm/volcano name, or the country. */
function socialQuery(e, name) {
  if ((e.type === "TC" || e.type === "VO") && name) return name;
  return cleanCountry(e.country);
}

const ALERT_BASE = { Green: 15, Orange: 50, Red: 75 };
const SORT_RANK = { Green: 1, Orange: 2, Red: 3 };

/**
 * Severity 0-100: GDACS alert level (which already folds in population and
 * vulnerability), plus the people it reached and reported deaths:
 * earthquakes: people in strong shaking (up to +25); cyclones: people in
 * tropical-storm-force winds (up to +15: gales hurt less than strong shaking);
 * reported deaths (floods): up to +20 (1,000 deaths = +20, 10 deaths = +7).
 */
export function severityScore(e) {
  let s = ALERT_BASE[e.alert] ?? 15;
  // A quake where GDACS counts nobody in strong shaking is far from people.
  if (e.type === "EQ" && e.people === 0) s -= 10;
  const weight = e.type === "TC" ? 15 : 25;
  if (e.people) s += weight * clamp(Math.log10(1 + e.people) / 8);
  else if (e.alert === "Red") s += 15;
  else if (e.alert === "Orange") s += 8;
  if (e.deaths) s += 20 * clamp(Math.log10(1 + e.deaths) / 3);
  return Math.round(clamp(s, 0, 100));
}

/**
 * Attention 0-100: news articles (60%) and Wikipedia readers (40%), log scaled.
 * Counts from the first 3 days use caps half as high as all-time counts.
 */
export function attentionScore(newsCount, wikiViews, { first3d = false } = {}) {
  const n = clamp(Math.log10(1 + newsCount) / Math.log10(1 + (first3d ? 1500 : 3000)));
  const w = clamp(Math.log10(1 + wikiViews) / Math.log10(1 + (first3d ? 250000 : 500000)));
  return Math.round(100 * (0.6 * n + 0.4 * w));
}

/** The parts of GDACS exposure the page shows (no labels/ids it does not use). */
function publicImpact(x) {
  if (!x) return null;
  const out = { kind: x.kind };
  for (const k of ["people", "deaths", "missing", "displaced", "affected", "areaKm2", "countries"]) if (x[k]) out[k] = x[k];
  return out;
}

function displayName(e) {
  if (e.type === "TC") {
    const n = (e.eventname || e.name.replace(/^Tropical Cyclone\s+/i, "")).replace(/-\d+$/, "");
    return { label: `Cyclone ${titleCase(n)}`, name: titleCase(n) };
  }
  if (e.type === "VO") {
    const n = e.name.replace(/^Eruption\s+/i, "").trim();
    return { label: `${n} eruption`, name: n };
  }
  const where = e.country.split(",").slice(0, 2).join(",").trim() || "Unknown area";
  const more = e.country.split(",").length > 2 ? " +" : "";
  return { label: `${gdacs.TYPE_LABEL[e.type]} in ${where}${more}`, name: "" };
}
const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export async function buildSeen({ cache = {}, maxWiki = 40, maxSocial = 12, store } = {}) {
  const events = await gdacs.recentEvents({ days: 30, store });
  // Prioritise: serious first, then most recent; cap the work.
  events.sort((a, b) => (SORT_RANK[b.alert] || 0) - (SORT_RANK[a.alert] || 0) || b.start - a.start);
  const picked = events.slice(0, 40);
  let wikiBudget = maxWiki; // Wikipedia lookups are slow (rate-limited); spread them over runs
  let socialBudget = maxSocial;

  const enriched = await pool(picked, 6, async (e) => {
    const prev = cache[e.key];
    const stale = !prev || Date.now() - prev.checkedAt > 6 * 3600 * 1000;
    const fresh = stale && wikiBudget-- > 0;
    const since = Math.max(e.start - 2 * 3600 * 1000, Date.now() - 60 * DAY);
    // Exposure: once for earthquakes; every 6 h while a storm or flood is
    // current (tracks and casualty reports grow). Old caches have no exposureAt.
    const ongoing = e.current || Date.now() < (e.end || e.start) + 3 * DAY;
    const expoDue = !prev?.exposureAt || (e.type !== "EQ" && ongoing && Date.now() - prev.exposureAt > 6 * 3600 * 1000);
    const [newsInfo, expoNew] = await Promise.all([
      gdacs.news(e, { since }).catch(() => prev?.news || null),
      expoDue ? gdacs.exposure(e).then((x) => ({ x }), () => null) : null,
    ]);
    const expo = expoNew ? expoNew.x : prev?.exposure ?? null;
    const exposureAt = expoNew ? Date.now() : prev?.exposureAt ?? null;
    const { label, name } = displayName(e);
    let wikiInfo = prev?.wiki || null;
    let refreshed = false;
    if (fresh) {
      // Any Wikipedia failure (rate limit, time budget) keeps the previous values
      // and leaves the event marked stale so a later run retries it.
      try {
        const viewsSince = Math.max(e.start, Date.now() - 60 * DAY);
        // Only known when the daily counts reach back to the start.
        const first3dViews = (v) => (viewsSince === e.start ? wiki.firstDays(v.daily, e.start) : null);
        if (prev?.wiki?.title) {
          // Matched before: the article stays; only its reader count changes.
          const v = await wiki.views(prev.wiki.title, viewsSince);
          wikiInfo = { ...prev.wiki, views: v.total, first3d: first3dViews(v) };
        } else {
          const year = new Date(e.start).getUTCFullYear();
          const places = e.country.split(",").map(cleanCountry).filter(Boolean);
          const match = await wiki.matchArticle({ type: e.type, year, places, name, start: e.start });
          const article = match?.title ?? null;
          if (article) {
            const [v, sum] = await Promise.all([wiki.views(article, viewsSince), wiki.summary(article).catch(() => null)]);
            wikiInfo = { title: article, url: wiki.articleUrl(article), created: match.created, views: v.total, first3d: first3dViews(v), summary: sum?.text || null, image: sum?.image || null };
          } else wikiInfo = null;
        }
        refreshed = true;
      } catch (err) {
        console.warn("[seen] wikipedia", err.message);
      }
    }
    // Social media posts (Bluesky) since the event started; refreshed every 6 h.
    let social = prev?.social || null;
    if ((!prev?.socialAt || Date.now() - prev.socialAt > 6 * 3600 * 1000) && socialBudget-- > 0) {
      const q = socialQuery(e, name);
      if (q && q.length > 2) {
        try {
          const r = await countPosts(q, { since: Math.max(e.start - 3600 * 1000, Date.now() - 60 * DAY), until: Date.now(), match: (p) => TYPE_RE[e.type]?.test(p.haystack), firstCalls: 1 });
          const count = r.relevant ?? r.count;
          const open = Date.now() < e.start + FIRST_WINDOW;
          social = { query: q, count, estimated: !!r.estimated, capped: !!r.capped, first: r.first?.t || null, at: Date.now(),
            first3d: open ? count : prev?.social?.first3d ?? null, first3dFinal: !!prev?.social?.first3dFinal };
        } catch (err) {
          console.warn("[seen] social", err.message);
        }
      }
    }
    // After the first 3 days: count that window once, then keep it.
    if (social && !social.first3dFinal && Date.now() >= e.start + FIRST_WINDOW && e.start > Date.now() - 60 * DAY && socialBudget-- > 0) {
      try {
        const r = await countPosts(social.query, { since: e.start - 3600 * 1000, until: e.start + FIRST_WINDOW, match: (p) => TYPE_RE[e.type]?.test(p.haystack), firstCalls: 1 });
        social = { ...social, first3d: r.relevant ?? r.count, first3dFinal: true };
      } catch (err) {
        console.warn("[seen] social 3 days", err.message);
      }
    }
    // Both counts are estimates from a sample of the newest posts; over a long
    // window that sample is mostly off-topic. "Since it started" includes the
    // first 3 days, so it is at least that.
    if (social?.first3d != null && social.count < social.first3d) social = { ...social, count: social.first3d };
    const people = expo?.people || 0;
    const windowEnd = e.start + FIRST_WINDOW;
    const ev = {
      key: e.key,
      type: e.type,
      typeLabel: gdacs.TYPE_LABEL[e.type],
      label,
      country: e.country,
      iso3: e.iso3,
      current: e.current,
      end: e.end,
      severityValue: e.severityValue,
      lat: e.lat,
      lon: e.lon,
      start: e.start,
      alert: e.alert,
      severityText: e.severityText,
      people,
      peopleLabel: expo?.label || "",
      impact: publicImpact(expo),
      // Attention is compared over each disaster's first 3 days. Events older
      // than our sources' reach (30 days) cannot be compared that way.
      window: { end: windowEnd, open: Date.now() < windowEnd, tooOld: e.start < Date.now() - 30 * DAY },
      news: newsInfo,
      wiki: wikiInfo,
      social,
      socialAt: social?.at ?? prev?.socialAt ?? null,
      report: e.report,
    };
    ev.severity = severityScore({ ...e, people, deaths: expo?.deaths || 0 });
    // No news record and no article: we can't measure attention, so don't guess.
    const fair = !ev.window.tooOld && newsInfo?.first3d != null;
    const unknown = (!newsInfo || newsInfo.missing) && !wikiInfo;
    ev.attention = unknown ? null : fair
      ? attentionScore(newsInfo.first3d, wikiInfo?.first3d || 0, { first3d: true })
      : attentionScore(newsInfo?.count || 0, wikiInfo?.views || 0);
    ev.gap = unknown ? null : ev.severity - ev.attention;
    ev.checkedAt = refreshed ? Date.now() : prev?.checkedAt ?? 0;
    ev.exposure = expo;
    ev.exposureAt = exposureAt;
    return ev;
  });

  const list = enriched.filter(Boolean);
  const nextCache = Object.fromEntries(list.map((e) => [e.key, e]));
  const out = list.map(({ exposure, exposureAt, checkedAt, ...rest }) => rest);
  out.sort((a, b) => (b.gap ?? -999) - (a.gap ?? -999));
  return { events: out, cache: nextCache };
}
