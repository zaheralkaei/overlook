// News outlets from every region (public RSS feeds), Google News per topic,
// Google search trends per country, and links shared on Mastodon.
import { fetchText, fetchJSON, pool, DAY, HOUR } from "./util.mjs";

export const FEEDS = [
  { id: "bbc", name: "BBC", region: "Europe", country: "UK", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { id: "guardian", name: "The Guardian", region: "Europe", country: "UK", url: "https://www.theguardian.com/world/rss" },
  { id: "dw", name: "DW", region: "Europe", country: "Germany", url: "https://rss.dw.com/rdf/rss-en-world" },
  { id: "france24", name: "France 24", region: "Europe", country: "France", url: "https://www.france24.com/en/rss" },
  { id: "euronews", name: "Euronews", region: "Europe", country: "EU", url: "https://www.euronews.com/rss?level=theme&name=news" },
  { id: "elpais", name: "El País", region: "Europe", country: "Spain", url: "https://feeds.elpais.com/mrss-s/pages/ep/site/english.elpais.com/portada" },
  { id: "moscowtimes", name: "The Moscow Times", region: "Europe", country: "Russia", url: "https://www.themoscowtimes.com/rss/news" },
  { id: "nyt", name: "New York Times", region: "Americas", country: "US", url: "https://rss.nytimes.com/services/xml/rss/nyt/World.xml" },
  { id: "npr", name: "NPR", region: "Americas", country: "US", url: "https://feeds.npr.org/1004/rss.xml" },
  { id: "mercopress", name: "MercoPress", region: "Americas", country: "Uruguay", url: "https://en.mercopress.com/rss/" },
  { id: "aljazeera", name: "Al Jazeera", region: "Middle East & Africa", country: "Qatar", url: "https://www.aljazeera.com/xml/rss/all.xml" },
  { id: "africanews", name: "Africanews", region: "Middle East & Africa", country: "Africa", url: "https://www.africanews.com/feed/rss" },
  { id: "allafrica", name: "AllAfrica", region: "Middle East & Africa", country: "Africa", url: "https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf" },
  { id: "dawn", name: "Dawn", region: "Asia & Pacific", country: "Pakistan", url: "https://www.dawn.com/feeds/home" },
  { id: "toi", name: "Times of India", region: "Asia & Pacific", country: "India", url: "https://timesofindia.indiatimes.com/rssfeeds/296589292.cms" },
  { id: "scmp", name: "South China Morning Post", region: "Asia & Pacific", country: "Hong Kong", url: "https://www.scmp.com/rss/91/feed" },
  { id: "straitstimes", name: "The Straits Times", region: "Asia & Pacific", country: "Singapore", url: "https://www.straitstimes.com/news/world/rss.xml" },
  { id: "japantimes", name: "The Japan Times", region: "Asia & Pacific", country: "Japan", url: "https://www.japantimes.co.jp/feed/" },
  { id: "rappler", name: "Rappler", region: "Asia & Pacific", country: "Philippines", url: "https://www.rappler.com/feed/" },
  { id: "abc", name: "ABC Australia", region: "Asia & Pacific", country: "Australia", url: "https://www.abc.net.au/news/feed/2942460/rss.xml" },
];
export const REGIONS = ["Europe", "Americas", "Middle East & Africa", "Asia & Pacific"];
const BY_ID = Object.fromEntries(FEEDS.map((f) => [f.id, f]));

/* ---------------- tiny RSS / Atom / RDF reader ---------------- */
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : null;
};
export function parseFeed(xml) {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  return blocks.map((b) => {
    const title = decode(tag(b, "title"));
    let link = decode(tag(b, "link"));
    if (!link) link = (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || "";
    const when = decode(tag(b, "pubDate") || tag(b, "dc:date") || tag(b, "published") || tag(b, "updated"));
    const t = Date.parse(when);
    const source = decode(tag(b, "source"));
    return { title, link, t: Number.isFinite(t) ? t : null, source };
  }).filter((i) => i.title && i.link);
}

/* ---------------- headlines store ---------------- */
/**
 * Fetch every outlet once and merge into a rolling 30-day store.
 * state = { items: [{ outlet, title, link, t }] }. ~20 HTTP calls, 2-5 s.
 */
export async function updateHeadlines(state) {
  const items = state?.items || [];
  const known = new Set(items.map((i) => i.link));
  const now = Date.now();
  const results = await pool(FEEDS, 8, async (f) => {
    const xml = await fetchText(f.url, { timeout: 12000, retries: 1 });
    return parseFeed(xml).map((i) => ({ outlet: f.id, title: i.title, link: i.link, t: Math.min(i.t || now, now) }));
  });
  let added = 0;
  const ok = [];
  results.forEach((list, idx) => {
    if (!list) return;
    ok.push(FEEDS[idx].id);
    for (const i of list) {
      if (known.has(i.link)) continue;
      known.add(i.link);
      items.push(i);
      added++;
    }
  });
  // 30 days is ~18,000 headlines; the old cap of 9,000 kept only ~15 days.
  const kept = items.filter((i) => i.t > now - 30 * DAY).sort((a, b) => b.t - a.t).slice(0, 25000);
  return { state: { items: kept, at: now }, added, outletsOk: ok };
}

/* ---------------- most covered stories ---------------- */
const STOP = new Set(`a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your
says say said new news live latest update updates video watch photos year years day days week weeks time first last top amid over after report reports could may might one two three four five six man woman people world global first after against back how what why who when where more than us vs after call calls make makes take takes set get gets got still just like want wants need needs help amid among during under despite`.split(/\s+/));

const tokens = (title) =>
  [...new Set(title.toLowerCase().replace(/[’']s\b/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)))];

/**
 * Group the last 24 h of headlines into the stories covered by the most outlets.
 * Two headlines are about the same story when they share at least two words that
 * are not common across all headlines. Each story is labelled by its most
 * typical headline.
 */
export function topStories(items, { hours = 24, limit = 10 } = {}) {
  const since = Date.now() - hours * HOUR;
  const recent = items.filter((i) => i.t >= since);
  const toks = recent.map((h) => tokens(h.title));
  const df = new Map();
  for (const ts of toks) for (const w of ts) df.set(w, (df.get(w) || 0) + 1);
  const common = Math.max(12, recent.length * 0.04); // words in more than ~4% of headlines link too much
  const strong = toks.map((ts) => new Set(ts.filter((w) => df.get(w) <= common && df.get(w) >= 2)));
  const allWords = toks.map((ts) => new Set(ts));
  const neighbours = recent.map(() => []);
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      let s = 0;
      for (const w of strong[i]) if (strong[j].has(w)) s++;
      if (s < 2) {
        // one rare shared word plus one common shared word is also enough
        if (s === 1) for (const w of allWords[i]) if (!strong[i].has(w) && allWords[j].has(w) && df.get(w) > 1) { s++; break; }
      }
      if (s >= 2) {
        neighbours[i].push(j);
        neighbours[j].push(i);
      }
    }
  }
  const used = new Set();
  const stories = [];
  const order = recent.map((_, i) => i).sort((a, b) => new Set(neighbours[b].map((k) => recent[k].outlet)).size - new Set(neighbours[a].map((k) => recent[k].outlet)).size);
  for (const seed of order) {
    if (used.has(seed)) continue;
    const members = [seed, ...neighbours[seed].filter((k) => !used.has(k))];
    const outlets = new Set(members.map((k) => recent[k].outlet));
    if (outlets.size < 3) continue;
    members.forEach((k) => used.add(k));
    const heads = members.map((k) => recent[k]).sort((a, b) => b.t - a.t);
    const perOutlet = [];
    const seenOutlet = new Set();
    for (const h of heads) if (!seenOutlet.has(h.outlet)) { seenOutlet.add(h.outlet); perOutlet.push(h); }
    const shared = new Map();
    for (const k of members) for (const w of strong[k]) shared.set(w, (shared.get(w) || 0) + 1);
    const keywords = [...shared.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => w);
    stories.push({
      key: `${seed}-${keywords.join("-")}`,
      label: recent[seed].title,
      keywords,
      outlets: outlets.size,
      articles: members.length,
      regions: [...new Set(perOutlet.map((h) => BY_ID[h.outlet]?.region).filter(Boolean))],
      headlines: perOutlet.map((h) => ({ title: h.title, link: h.link, t: h.t, outlet: BY_ID[h.outlet]?.name || h.outlet, region: BY_ID[h.outlet]?.region })),
    });
    if (stories.length >= limit) break;
  }
  stories.sort((a, b) => b.outlets - a.outlets || b.articles - a.articles);
  return { hours, totalOutlets: new Set(recent.map((i) => i.outlet)).size, totalHeadlines: recent.length, stories };
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

/** Latest headlines for the page (with outlet info). */
export function latest(items, n = 60) {
  const seenTitles = new Set();
  const unique = items.filter((h) => !seenTitles.has(h.title) && seenTitles.add(h.title)); // syndicated copies
  return unique.slice(0, n).map((h) => ({ title: h.title, link: h.link, t: h.t, outlet: BY_ID[h.outlet]?.name || h.outlet, region: BY_ID[h.outlet]?.region, country: BY_ID[h.outlet]?.country }));
}

/**
 * Stricter type words for headlines than for social posts: headlines use
 * "flood" and "landslide" for protests and elections too.
 */
export const OUTLET_TYPE_RE = {
  FL: /\bflood(s|ing|ed|waters?)?\b|flash.flood|inundat|mudslide|torrential|heavy rains|monsoon/i,
  DR: /drought|dry spell|water shortage|water crisis|famine/i,
};
/** Headlines that use disaster words for something else. */
const NOT_DISASTER = /\b(protest(er)?s?|election|votes?|voters|flood of|flooded with|landslide (win|victory))\b/i;

/**
 * What to look for in headlines about one disaster: the storm or volcano name,
 * plus every country it affects (droughts and storms often span several).
 */
export function eventWords(e, { cleanCountry = (c) => c } = {}) {
  const name = e.type === "TC" || e.type === "VO" ? String(e.label || "").replace(/^Cyclone\s+|\s+eruption$/gi, "").trim() : "";
  const countries = String(e.country || "").split(",").map((c) => cleanCountry(c.trim())).filter((c) => c.length > 2);
  const words = [...(name && /^[A-Za-z][A-Za-z' -]+$/.test(name) ? [name] : []), ...countries];
  return [...new Set(words)];
}

/**
 * Headlines from our outlets about one disaster (place/name + a type word).
 * With windowEnd, first3d counts the headlines before it.
 */
export function aboutEvent(items, { words, typeRe, since, windowEnd }) {
  // Match at the start of a word: "Indonesian" counts for Indonesia, "woman" not for Oman.
  // ("Indian Ocean" is not India.)
  const res = words.filter(Boolean).map((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!n ocean)`, "iu"));
  const hits = items.filter((h) => h.t >= since && res.some((re) => re.test(h.title)) && (!typeRe || typeRe.test(h.title)) && !NOT_DISASTER.test(h.title));
  const outlets = new Set(hits.map((h) => h.outlet));
  const first = hits.reduce((m, h) => (!m || h.t < m.t ? h : m), null);
  return {
    count: hits.length,
    first3d: windowEnd ? hits.filter((h) => h.t < windowEnd).length : null,
    outlets: outlets.size,
    outletNames: [...outlets].map((o) => BY_ID[o]?.name || o),
    first: first ? first.t : null,
    sample: hits.slice(0, 4).map((h) => ({ title: h.title, link: h.link, t: h.t, source: BY_ID[h.outlet]?.name || h.outlet })),
  };
}

/* ---------------- Google News search ---------------- */
/**
 * Up to 100 Google News articles for a query, from the last `days` days or
 * between two dates ("YYYY-MM-DD", day precision). 1 HTTP call.
 */
export async function googleNews(query, { days = 30, after, before } = {}) {
  const q = encodeURIComponent(after ? `${query} after:${after} before:${before}` : `${query} when:${days}d`);
  const xml = await fetchText(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, { timeout: 12000, retries: 1 });
  const items = parseFeed(xml);
  const sources = new Set(items.map((i) => i.source).filter(Boolean));
  const first = items.reduce((m, i) => (i.t && (!m || i.t < m.t) ? i : m), null);
  return {
    count: items.length,
    capped: items.length >= 100,
    sources: sources.size,
    first: first?.t || null,
    sample: items.sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 4).map((i) => ({ title: i.title.replace(/\s+-\s+[^-]+$/, ""), link: i.link, t: i.t, source: i.source })),
  };
}

/* ---------------- Google search trends ---------------- */
/** What people search for on Google right now, per country. 1 call per country. */
export async function searchTrends(countries) {
  const out = await pool(countries, 5, async (geo) => {
    const xml = await fetchText(`https://trends.google.com/trending/rss?geo=${geo}`, { timeout: 12000, retries: 1 });
    const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
    const items = blocks.slice(0, 8).map((b) => ({
      query: decode(tag(b, "title")),
      traffic: decode(tag(b, "ht:approx_traffic")),
      news: decode(tag(b, "ht:news_item_title")) || null,
      newsUrl: decode(tag(b, "ht:news_item_url")) || null,
      source: decode(tag(b, "ht:news_item_source")) || null,
    }));
    return { code: geo, items };
  });
  return out.filter(Boolean);
}

/* ---------------- Mastodon ---------------- */
/** News links shared most on Mastodon (mastodon.social trends). 1 call. */
export async function mastodonLinks(limit = 12) {
  const j = await fetchJSON(`https://mastodon.social/api/v1/trends/links?limit=${limit}`, { timeout: 12000 });
  return (j || []).map((l) => {
    const h = l.history || [];
    const shares = h.slice(0, 2).reduce((s, d) => s + (+d.uses || 0), 0);
    const people = h.slice(0, 2).reduce((s, d) => s + (+d.accounts || 0), 0);
    return { title: decode(l.title), url: l.url, source: l.provider_name || new URL(l.url).hostname.replace(/^www\./, ""), description: decode(l.description), shares, people };
  }).filter((l) => l.title);
}
