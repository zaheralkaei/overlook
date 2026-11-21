// SEEN — did the world notice? Severity vs attention for current disasters.
import * as gdacs from "./gdacs.mjs";
import * as wiki from "./wikipedia.mjs";
import { pool, clamp, DAY } from "./util.mjs";

const ALERT_BASE = { Green: 15, Orange: 50, Red: 75 };
const SORT_RANK = { Green: 1, Orange: 2, Red: 3 };

/**
 * Severity 0-100: GDACS alert level (which already folds in population and
 * vulnerability) plus, for earthquakes, the number of people in strong shaking.
 */
export function severityScore(e) {
  let s = ALERT_BASE[e.alert] ?? 15;
  // A quake where GDACS counts nobody in strong shaking is far from people.
  if (e.type === "EQ" && e.people === 0) s -= 10;
  if (e.people) s += 25 * clamp(Math.log10(1 + e.people) / 8);
  else if (e.alert === "Red") s += 15;
  else if (e.alert === "Orange") s += 8;
  return Math.round(clamp(s, 0, 100));
}

/** Attention 0-100: news articles (60%) and Wikipedia readers (40%), log scaled. */
export function attentionScore(newsCount, wikiViews) {
  const n = clamp(Math.log10(1 + newsCount) / Math.log10(1 + 3000));
  const w = clamp(Math.log10(1 + wikiViews) / Math.log10(1 + 500000));
  return Math.round(100 * (0.6 * n + 0.4 * w));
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

export async function buildSeen({ cache = {}, maxWiki = 40 } = {}) {
  const events = await gdacs.recentEvents({ days: 30 });
  // Prioritise: serious first, then most recent; cap the work.
  events.sort((a, b) => (SORT_RANK[b.alert] || 0) - (SORT_RANK[a.alert] || 0) || b.start - a.start);
  const picked = events.slice(0, 40);
  let wikiBudget = maxWiki; // Wikipedia lookups are slow (rate-limited); spread them over runs

  const enriched = await pool(picked, 6, async (e) => {
    const prev = cache[e.key];
    const stale = !prev || Date.now() - prev.checkedAt > 6 * 3600 * 1000;
    const fresh = stale && wikiBudget-- > 0;
    const since = Math.max(e.start - 2 * 3600 * 1000, Date.now() - 60 * DAY);
    const [newsInfo, expo] = await Promise.all([
      gdacs.news(e, { since }).catch(() => prev?.news || null),
      prev?.exposure !== undefined ? prev.exposure : gdacs.exposure(e).catch(() => null),
    ]);
    const { label, name } = displayName(e);
    let article = prev?.wiki?.title ?? null;
    let wikiInfo = prev?.wiki || null;
    let refreshed = false;
    if (fresh) {
      // Any Wikipedia failure (rate limit, time budget) keeps the previous values
      // and leaves the event marked stale so a later run retries it.
      try {
        const year = new Date(e.start).getUTCFullYear();
        article = await wiki.findArticle({ type: e.type, year, place: e.country, name });
        if (article) {
          const [createdAt, v] = await Promise.all([
            wiki.created(article),
            wiki.views(article, Math.max(e.start, Date.now() - 60 * DAY)),
          ]);
          wikiInfo = { title: article, url: wiki.articleUrl(article), created: createdAt, views: v.total };
        } else wikiInfo = null;
        refreshed = true;
      } catch (err) {
        console.warn("[seen] wikipedia", err.message);
      }
    }
    const people = expo?.people || 0;
    const ev = {
      key: e.key,
      type: e.type,
      typeLabel: gdacs.TYPE_LABEL[e.type],
      label,
      country: e.country,
      lat: e.lat,
      lon: e.lon,
      start: e.start,
      alert: e.alert,
      severityText: e.severityText,
      people,
      peopleLabel: expo?.label || "",
      news: newsInfo,
      wiki: wikiInfo,
      report: e.report,
    };
    ev.severity = severityScore({ ...e, people });
    // No news record and no article: we can't measure attention, so don't guess.
    const unknown = (!newsInfo || newsInfo.missing) && !wikiInfo;
    ev.attention = unknown ? null : attentionScore(newsInfo?.count || 0, wikiInfo?.views || 0);
    ev.gap = unknown ? null : ev.severity - ev.attention;
    ev.checkedAt = refreshed ? Date.now() : prev?.checkedAt ?? 0;
    ev.exposure = expo;
    return ev;
  });

  const list = enriched.filter(Boolean);
  const nextCache = Object.fromEntries(list.map((e) => [e.key, e]));
  const out = list.map(({ exposure, checkedAt, ...rest }) => rest);
  out.sort((a, b) => (b.gap ?? -999) - (a.gap ?? -999));
  return { events: out, cache: nextCache };
}
