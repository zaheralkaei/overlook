// Shared helpers: polite fetching, concurrency, time maths.

// Wikimedia asks API clients to identify themselves with a contact.
// On Netlify, URL is the site's address; override with OVERLOOK_CONTACT.
const CONTACT = (typeof process !== "undefined" && (process.env.OVERLOOK_CONTACT || process.env.URL)) || "local development";
export const USER_AGENT = `Overlook/0.1 (open-source attention-gap monitor; ${CONTACT})`;

/** Problems a source recovered from on its own (e.g. used a backup), for health.json. */
export const runNotes = [];
export function note(source, message) {
  console.warn(`[${source}] ${message}`);
  runNotes.push({ source, message: String(message).slice(0, 300) });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with timeout, User-Agent and a couple of retries on 429/5xx. */
export async function fetchRaw(url, { timeout = 15000, retries = 2, headers = {} } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers },
      });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        lastErr.status = res.status;
        const wait = Math.min(10, +res.headers.get("retry-after") || 0) * 1000;
        await sleep(Math.max(wait, 1000 * 2 ** attempt));
        continue;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        err.status = res.status;
        err.final = true;
        throw err;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err.final) throw err;
      if (attempt < retries) await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

export async function fetchJSON(url, opts) {
  const res = await fetchRaw(url, opts);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from ${url}: ${text.slice(0, 120)}`);
  }
}

export async function fetchText(url, opts) {
  const res = await fetchRaw(url, { ...opts, headers: { Accept: "text/plain, */*" } });
  return res.text();
}

/** Run async fn over items with at most `limit` in flight. Errors become null. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (err) {
        out[idx] = null;
        console.warn("[pool]", err.message);
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** Returns a function that reports whether the time budget is used up. */
export function budget(ms) {
  const start = Date.now();
  return {
    left: () => ms - (Date.now() - start),
    over: () => Date.now() - start > ms,
  };
}

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** Attention is compared over the same window for every disaster: its first 3 days. */
export const FIRST_WINDOW = 3 * DAY;

/** Offset (ms) of a time zone from UTC at instant ts. */
function tzOffset(ts, tz) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUTC - ts;
}

/** Wall-clock time in US Eastern -> UTC epoch ms. */
export function easternToUtc(year, month, day, hour = 0, minute = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const off1 = tzOffset(guess, "America/New_York");
  const off2 = tzOffset(guess - off1, "America/New_York");
  return guess - off2;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
export const monthIndex = (name) => MONTHS.indexOf(String(name).toLowerCase()) + 1;

/** GDACS / EMM timestamps come without zone; they are UTC. */
export const parseUtc = (s) => (s ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z") : NaN);

export const ymd = (ts) => new Date(ts).toISOString().slice(0, 10);
export const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const median = (arr) => {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
