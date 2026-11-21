// "Same day, different worlds": what people in different countries read on
// Wikipedia yesterday (any language edition), with English titles.
//
// Calls (all through the shared, throttled Wikimedia queue):
//   - 1 per country: pageviews top-per-country for yesterday (UTC), falling
//     back to the day before if yesterday is not published yet (+1 call then).
//   - 1 per non-English wiki that appears in the candidates: action=query with
//     prop=langlinks|description + meta=siteinfo (main page name), batched.
//   - 1 (rarely 2) on en.wikipedia for English descriptions/canonical titles.
// About 17-20 calls for the default 10 countries. The data changes once a day
// (published a few hours after 00:00 UTC), so refresh every ~6 h at most.
import { wikiFetchJSON } from "./wikipedia.mjs";
import { DAY } from "./util.mjs";

export const DEFAULT_COUNTRIES = ["US", "GB", "IN", "DE", "FR", "BR", "JP", "NG", "EG", "ID"];

const TOP = "https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country";
const CANDIDATES = 9; // checked per country before keeping the top `perCountry`

// Main pages (lower case, underscores). Each wiki's real main page is also
// read from siteinfo; this list just avoids wasting candidate slots.
const MAIN_PAGES = new Set([
  "main_page", "hauptseite", "wikipedia:hauptseite", "página_principal", "wikipédia:página_principal",
  "メインページ", "wikipédia:accueil_principal", "accueil_principal", "accueil", "halaman_utama",
  "الصفحة_الرئيسية", "मुखपृष्ठ", "pagina_principale", "strona_główna", "заглавная_страница",
  "hoofdpagina", "대문", "wikipedia:首页", "首页", "trang_chính", "anasayfa", "portada",
  "প্রধান_পাতা", "babban_shafi", "wikipedia:portada",
]);
const JUNK = new Set(["-", "search", "undefined", "null", "index.html", "favicon.ico"]);
const ADULT = /porn|xxx|sex[_ ]?video|xvideos|xnxx|hentai/i;
// "Spezial:Suche", "Wikipedia:Hauptseite", "Benutzer_Diskussion:X", "特別:検索"...
// Article subtitles have "_" after the colon ("Mission:_Impossible"), namespaces don't.
const NAMESPACE = /^[^:_]+(?:_[^:_]+)?:(?!_)./;

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (cc) => {
  try {
    return regionNames.of(cc) || cc;
  } catch {
    return cc;
  }
};

const pvPath = (ts) => new Date(ts).toISOString().slice(0, 10).replace(/-/g, "/");
const wikiUrl = (lang, title) =>
  `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_")).replace(/%2F/g, "/").replace(/%3A/g, ":")}`;

function looksLikeArticle(a) {
  if (!/\.wikipedia$/.test(a.project || "")) return false;
  const t = String(a.article || "");
  const lc = t.toLowerCase();
  if (!t || JUNK.has(lc) || MAIN_PAGES.has(lc)) return false;
  if (NAMESPACE.test(t)) return false;
  if (ADULT.test(t)) return false;
  return true;
}

async function topFor(cc, ts) {
  try {
    const j = await wikiFetchJSON(`${TOP}/${cc}/all-access/${pvPath(ts)}`, { retries: 2 });
    return j.items?.[0]?.articles || [];
  } catch (err) {
    if (err.status === 404) return null; // not published (yet) for this day
    throw err;
  }
}

/** Split titles into API batches (max 40 titles, URL kept well under 8 KB). */
function batches(titles, max = 40, maxChars = 5500) {
  const out = [];
  let cur = [];
  let len = 0;
  for (const t of titles) {
    const l = encodeURIComponent(t).length + 3;
    if (cur.length && (cur.length >= max || len + l > maxChars)) {
      out.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(t);
    len += l;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Look titles up on one wiki. Returns { mainpage, get(title) -> page|undefined },
 * page = { title, ns, missing, enTitle, description }.
 */
async function lookup(lang, titles, counter) {
  const pages = new Map();
  const alias = new Map(); // requested/normalized title -> final title
  let mainpage = null;
  for (const group of batches(titles)) {
    const params = new URLSearchParams({
      action: "query",
      prop: lang === "en" ? "description" : "langlinks|description",
      titles: group.join("|"),
      redirects: "1",
      meta: "siteinfo",
      siprop: "general",
      format: "json",
      formatversion: "2",
    });
    if (lang !== "en") {
      params.set("lllang", "en");
      params.set("lllimit", "max");
    }
    counter.calls++;
    const j = await wikiFetchJSON(`https://${lang}.wikipedia.org/w/api.php?${params}`);
    const q = j.query || {};
    mainpage = q.general?.mainpage || mainpage;
    for (const n of q.normalized || []) alias.set(n.from, n.to);
    for (const r of q.redirects || []) alias.set(r.from, r.to);
    for (const p of q.pages || []) {
      pages.set(p.title, {
        title: p.title,
        ns: p.ns,
        missing: !!p.missing || !!p.invalid,
        enTitle: lang === "en" ? p.title : p.langlinks?.find((l) => l.lang === "en")?.title || null,
        description: p.description || null,
      });
    }
  }
  const get = (t) => {
    let cur = t;
    for (let i = 0; i < 3 && alias.has(cur); i++) cur = alias.get(cur);
    return pages.get(cur);
  };
  return { mainpage, get };
}

/**
 * @param {{countries?: string[], perCountry?: number, date?: string}} [opts]
 *   date: "YYYY-MM-DD" to force a day (default: yesterday UTC, else the day before).
 * @returns {Promise<{date:string, calls:number, countries:Array<{code:string, name:string,
 *   articles:Array<{title:string, project:string, lang:string, views:number, rank:number, url:string,
 *   enTitle:string|null, enUrl:string|null, description:string|null}>}>}>}
 */
export async function buildWikiWorld({ countries = DEFAULT_COUNTRIES, perCountry = 5, date } = {}) {
  const counter = { calls: 0 };
  const codes = countries.map((c) => String(c).toUpperCase());
  if (!codes.length) return { date: date || null, calls: 0, countries: [] };

  // 1. Pick the day using the first country, then fetch the rest.
  let ts = date ? Date.parse(date + "T00:00:00Z") : Date.now() - DAY;
  const firstTop = (t) => {
    counter.calls++;
    return topFor(codes[0], t).catch((err) => {
      console.warn(`[wikiworld] ${codes[0]}:`, err.message);
      return undefined; // a failure, not "not published"
    });
  };
  let first = await firstTop(ts);
  if (first === null && !date) {
    ts -= DAY;
    first = await firstTop(ts);
  }
  const rest = await Promise.all(
    codes.slice(1).map((cc) => {
      counter.calls++;
      return topFor(cc, ts).catch((err) => {
        console.warn(`[wikiworld] ${cc}:`, err.message);
        return null;
      });
    }),
  );
  const raw = [first, ...rest];

  // 2. Cheap filter, keep a few spare candidates per country.
  const cands = codes.map((cc, i) =>
    (raw[i] || [])
      .filter(looksLikeArticle)
      .slice(0, CANDIDATES)
      .map((a) => ({
        project: a.project,
        lang: a.project.split(".")[0],
        title: String(a.article).replace(/_/g, " "),
        views: a.views_ceil,
        rank: a.rank,
      })),
  );

  // 3. One batched lookup per non-English wiki: namespace, main page, English title.
  const byLang = new Map();
  for (const list of cands) for (const c of list) {
    if (!byLang.has(c.lang)) byLang.set(c.lang, new Set());
    byLang.get(c.lang).add(c.title);
  }
  const info = new Map(); // lang -> lookup result
  for (const [lang, set] of byLang) {
    if (lang === "en") continue;
    try {
      info.set(lang, await lookup(lang, [...set], counter));
    } catch (err) {
      console.warn(`[wikiworld] ${lang}.wikipedia lookup:`, err.message);
    }
  }
  for (const list of cands) for (const c of list) {
    if (c.lang === "en") continue;
    const p = info.get(c.lang)?.get(c.title);
    c.page = p;
    c.enTitle = p?.enTitle || null;
  }

  // 4. English wiki: English-language candidates plus all English counterparts.
  const enTitles = new Set();
  for (const list of cands) for (const c of list) {
    if (c.lang === "en") enTitles.add(c.title);
    else if (c.enTitle) enTitles.add(c.enTitle);
  }
  let en = null;
  if (enTitles.size) {
    try {
      en = await lookup("en", [...enTitles], counter);
    } catch (err) {
      console.warn("[wikiworld] en.wikipedia lookup:", err.message);
    }
  }

  // 5. Final filter and shape.
  const out = codes.map((code, i) => {
    const articles = [];
    for (const c of cands[i]) {
      if (articles.length >= perCountry) break;
      const local = c.lang === "en" ? en?.get(c.title) : c.page;
      const mainpage = c.lang === "en" ? en?.mainpage : info.get(c.lang)?.mainpage;
      if (local) {
        if (local.missing || local.ns !== 0) continue;
        if (mainpage && local.title === mainpage) continue;
      }
      const title = local?.title || c.title;
      const enPage = c.lang === "en" ? local : c.enTitle ? en?.get(c.enTitle) : null;
      const enTitle = c.lang === "en" ? title : enPage?.title || c.enTitle || null;
      if (enTitle && en?.mainpage && enTitle === en.mainpage) continue;
      articles.push({
        title,
        project: c.project,
        lang: c.lang,
        views: c.views,
        rank: c.rank,
        url: wikiUrl(c.lang, title),
        enTitle,
        enUrl: enTitle ? wikiUrl("en", enTitle) : null,
        description: enPage?.description || local?.description || null,
      });
    }
    return { code, name: countryName(code), articles };
  });

  return { date: new Date(ts).toISOString().slice(0, 10), calls: counter.calls, countries: out };
}
