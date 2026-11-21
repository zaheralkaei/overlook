// "History says" models: plain empirical base rates from the USGS catalog.
// No fitting, no tuning: "in all comparable time windows of the past
// 20 years, how often did this many quakes happen?"
import { DAY } from "./util.mjs";

/**
 * Histogram of event counts in rolling windows of `length` ms.
 * rows: sorted [time, mag]. Windows start every `step` ms in [from, to - length].
 */
export function windowHistogram(rows, minmag, length, { from, to, step = DAY }) {
  const times = rows.filter((r) => r[1] >= minmag).map((r) => r[0]);
  const hist = new Map();
  let lo = 0;
  let hi = 0;
  let n = 0;
  for (let s = from; s + length <= to; s += step) {
    const e = s + length;
    while (lo < times.length && times[lo] < s) lo++;
    if (hi < lo) hi = lo;
    while (hi < times.length && times[hi] < e) hi++;
    const c = hi - lo;
    hist.set(c, (hist.get(c) || 0) + 1);
    n++;
  }
  return { hist, n };
}

/** P(final count in each bucket) where final = alreadyObserved + remaining. */
export function bucketProbs({ hist, n }, buckets, alreadyObserved = 0) {
  return buckets.map(({ range: [lo, hi] }) => {
    let s = 0;
    for (const [c, f] of hist) {
      const total = c + alreadyObserved;
      if (total >= lo && total <= hi) s += f;
    }
    return n ? s / n : 0;
  });
}

/** Probability of at least one event, given a yearly rate and a span. */
export const poissonAtLeastOne = (ratePerYear, years) => 1 - Math.exp(-ratePerYear * years);

/** Multi-category Brier score (0 = perfect, 2 = worst). */
export function brier(probs, outcomeIdx) {
  return probs.reduce((s, p, i) => s + (p - (i === outcomeIdx ? 1 : 0)) ** 2, 0);
}

/** Normalise prices that should sum to 1 (they drift slightly in practice). */
export function normalise(ps) {
  const s = ps.reduce((a, b) => a + (b || 0), 0);
  return s > 0 ? ps.map((p) => (p || 0) / s) : ps.map(() => 1 / ps.length);
}

/** Observed count of quakes >= minmag in [start, end). */
export function observed(rows, minmag, start, end) {
  let c = 0;
  for (const [t, m] of rows) if (t >= start && t < end && m >= minmag) c++;
  return c;
}
