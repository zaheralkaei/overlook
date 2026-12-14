// RIGHT — who called it? Betting crowd vs plain history, scored on what
// actually happened.
import * as usgs from "./usgs.mjs";
import * as pm from "./polymarket.mjs";
import { windowHistogram, bucketProbs, poissonAtLeastOne, brier, normalise, observed } from "./models.mjs";
import { pool, ymd, HOUR, DAY } from "./util.mjs";

const YEAR = 365.25 * DAY;
const LOOKBACK = 20 * YEAR;

async function catalogs(store) {
  const [c55, c7] = await Promise.all([
    usgs.cachedCatalog(store, "catalog-5.5", { start: "2004-01-01", minmag: 5.5 }),
    usgs.cachedCatalog(store, "catalog-7.0", { start: "1976-01-01", minmag: 7 }),
  ]);
  // Always overlay the last two weeks fresh, so "so far this week" is current.
  const fresh = await usgs.catalog({ start: ymd(Date.now() - 14 * DAY), minmag: 5.5 });
  const cut = fresh.length ? fresh[0][0] : Date.now();
  const live55 = c55.filter((r) => r[0] < cut).concat(fresh);
  const live7 = c7.filter((r) => r[0] < cut).concat(fresh.filter((r) => r[1] >= 7));
  return { c55: live55, c7: live7 };
}

async function rates(store) {
  const cached = await store.get("rates");
  if (cached && Date.now() - cached.at < 7 * DAY) return cached;
  const years = (Date.now() - Date.parse("1900-01-01")) / YEAR;
  const [m9, m10, la] = await Promise.all([
    usgs.count({ starttime: "1900-01-01", minmagnitude: 9 }),
    usgs.count({ starttime: "1900-01-01", minmagnitude: 10 }),
    usgs.count({ starttime: "1900-01-01", minmagnitude: 6.5, latitude: 34.0522, longitude: -118.2437, maxradiuskm: 80.47 }),
  ]);
  const r = { at: Date.now(), years, counts: { m9, m10, la } };
  await store.set("rates", r);
  return r;
}

function liveModel(m, cats, rate) {
  const now = Date.now();
  const from = Math.max(now, m.window.start);
  const remaining = m.window.end - from;
  if (m.kind === "weekly" || m.kind === "yearly") {
    const rows = m.kind === "yearly" ? cats.c7 : cats.c55;
    const sofar = observed(rows, m.minmag, m.window.start, now);
    const lookback = m.kind === "yearly" ? 50 * YEAR : LOOKBACK;
    const hist = windowHistogram(rows, m.minmag, Math.max(remaining, 0), {
      from: now - lookback,
      to: now,
      step: m.kind === "yearly" ? 3 * DAY : 0.25 * DAY,
    });
    const model = bucketProbs(hist, m.buckets, sofar);
    const left = remaining < 2 * DAY ? `${Math.max(1, Math.round(remaining / 3600000))} h` : `${Math.round(remaining / DAY)} days`;
    return { sofar, model, note: `${sofar} so far, ${left} left` };
  }
  const yrs = remaining / YEAR;
  if (m.kind === "binary-global") {
    const n = m.minmag >= 10 ? rate.counts.m10 : rate.counts.m9;
    const r = n / rate.years;
    return { model: [poissonAtLeastOne(r, yrs)], note: `History: ${n === 0 ? "it has never happened" : `${n} times`} since 1900` };
  }
  if (m.kind === "binary-la") {
    const r = rate.counts.la / rate.years;
    return { model: [poissonAtLeastOne(r, yrs)], note: `History: ${rate.counts.la} times near Los Angeles since 1900` };
  }
  return null;
}

/**
 * Our own copy of each weekly market's prices when its week starts, so scoring
 * does not depend on Polymarket keeping (or still serving) its price history.
 * The collector runs every 30 min, so the copy is within ~15 min of the start.
 */
export function recordStartPrices(starts, markets, now = Date.now()) {
  const next = { ...starts };
  for (const m of markets) {
    if (m.closed || m.kind !== "weekly") continue;
    const d = now - m.window.start;
    if (d < -2 * HOUR || d > HOUR) continue;
    const rec = next[m.slug];
    if (rec && Math.abs(rec.t - m.window.start) <= Math.abs(d)) continue;
    next[m.slug] = { t: now, start: m.window.start, prices: Object.fromEntries(m.buckets.map((b) => [b.label, b.price])) };
  }
  for (const [k, v] of Object.entries(next)) if (v.start < now - 400 * DAY) delete next[k];
  return next;
}

/** Saved start prices for a market, if close enough to the start and complete. */
export function savedPrices(rec, m) {
  if (!rec || Math.abs(rec.t - m.window.start) > HOUR) return null;
  const raw = m.buckets.map((b) => rec.prices?.[b.label]);
  return raw.every((p) => Number.isFinite(p)) ? raw : null;
}

async function scoreClosed(m, cats, saved) {
  const outcome = m.buckets.findIndex((b) => b.won === true);
  if (outcome < 0) return null;
  const raw = saved || (await pool(m.buckets, 4, (b) => pm.priceAt(b.token, m.window.start)));
  if (raw.every((p) => p === null)) return null;
  const crowd = normalise(raw);
  const hist = windowHistogram(cats.c55, m.minmag, m.window.end - m.window.start, {
    from: m.window.start - LOOKBACK,
    to: m.window.start,
    step: 0.25 * DAY,
  });
  const model = bucketProbs(hist, m.buckets, 0);
  const actual = observed(cats.c55, m.minmag, m.window.start, m.window.end);
  return {
    slug: m.slug,
    title: m.title,
    url: m.url,
    minmag: m.minmag,
    start: m.window.start,
    end: m.window.end,
    volume: m.volume,
    labels: m.buckets.map((b) => b.label),
    outcome,
    outcomeLabel: m.buckets[outcome].label,
    actual,
    crowd: crowd.map((p) => +p.toFixed(4)),
    model: model.map((p) => +p.toFixed(4)),
    crowdBrier: +brier(crowd, outcome).toFixed(4),
    pricesFrom: saved ? "own copy" : "polymarket history",
    modelBrier: +brier(model, outcome).toFixed(4),
  };
}

export function totals(scored) {
  const list = [...scored].sort((a, b) => a.end - b.end);
  let c = 0;
  let m = 0;
  const series = list.map((s, i) => {
    c += s.crowdBrier;
    m += s.modelBrier;
    return { end: s.end, crowd: +(c / (i + 1)).toFixed(4), model: +(m / (i + 1)).toFixed(4) };
  });
  const n = list.length || 1;
  return {
    n: list.length,
    crowdBrier: +(c / n).toFixed(4),
    modelBrier: +(m / n).toFixed(4),
    crowdWins: list.filter((s) => s.crowdBrier < s.modelBrier).length,
    modelWins: list.filter((s) => s.modelBrier < s.crowdBrier).length,
    series,
  };
}

export async function buildRight({ store, markets, cache = {}, maxNew = 4 }) {
  const cats = await catalogs(store);
  const rate = await rates(store);
  const starts = recordStartPrices((await store.get("price-starts")) || {}, markets);
  await store.set("price-starts", starts);

  const live = markets
    .filter(pm.isOpen)
    .filter((m) => m.window.end > Date.now())
    .map((m) => {
      const lm = liveModel(m, cats, rate);
      if (!lm) return null;
      const crowd = m.kind.startsWith("binary") ? [m.buckets[0].price] : normalise(m.buckets.map((b) => b.price));
      return {
        slug: m.slug,
        title: m.title,
        url: m.url,
        kind: m.kind,
        minmag: m.minmag,
        start: m.window.start,
        end: m.window.end,
        volume: m.volume,
        sofar: lm.sofar ?? null,
        note: lm.note,
        buckets: m.buckets.map((b, i) => ({ label: b.label, crowd: +crowd[i].toFixed(4), model: +lm.model[i].toFixed(4) })),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.end - b.end);

  const closedWeekly = markets.filter((m) => m.closed && m.kind === "weekly" && m.buckets.some((b) => b.won));
  const scored = [];
  const todo = [];
  for (const m of closedWeekly) {
    if (cache[m.slug]) scored.push(cache[m.slug]);
    else if (m.window.start > Date.now() - (LOOKBACK - 1)) todo.push(m);
  }
  todo.sort((a, b) => b.window.end - a.window.end);
  const fresh = await pool(todo.slice(0, maxNew), 2, (m) => scoreClosed(m, cats, savedPrices(starts[m.slug], m)));
  for (const s of fresh) if (s) scored.push(s);
  scored.sort((a, b) => b.end - a.end);
  return {
    live,
    scorecard: { markets: scored, totals: totals(scored), pending: Math.max(0, todo.length - maxNew) },
    cache: Object.fromEntries(scored.map((s) => [s.slug, s])),
  };
}
