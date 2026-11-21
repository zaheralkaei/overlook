// Smoke test for lib/funding.mjs and lib/wikiworld.mjs.
//   node scripts/test-funding-wikiworld.mjs [funding|wiki] [US,DE,JP]
// Wikimedia gives clients without contact info in their User-Agent only
// ~10 requests/minute: set OVERLOOK_CONTACT (site or repo URL, or an email)
// locally, as on Netlify where URL is set automatically.
import { buildFunding } from "../lib/funding.mjs";
import { buildWikiWorld } from "../lib/wikiworld.mjs";

// Count outgoing HTTP calls per host.
const calls = {};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const host = new URL(String(url)).host;
  calls[host] = (calls[host] || 0) + 1;
  return realFetch(url, opts);
};
const resetCalls = () => Object.keys(calls).forEach((k) => delete calls[k]);
const callSummary = () => {
  const total = Object.values(calls).reduce((s, n) => s + n, 0);
  return `${total} HTTP calls (${Object.entries(calls).map(([h, n]) => `${h}: ${n}`).join(", ")})`;
};

const usd = (n) =>
  n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n).toLocaleString("en-US")}`;
const pad = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s).padEnd(n));

const only = process.argv[2] && process.argv[2] !== "all" ? process.argv[2] : null;
const countries = process.argv[3] ? process.argv[3].split(",") : undefined;
if (!process.env.OVERLOOK_CONTACT && !process.env.URL)
  console.warn("note: OVERLOOK_CONTACT not set - Wikimedia treats this client as unidentified (~10 req/min), expect 429s");
let failed = false;

if (!only || only === "funding") {
  resetCalls();
  const t0 = Date.now();
  try {
    const f = await buildFunding();
    const ms = Date.now() - t0;
    console.log(`\n=== FTS funding ${f.year}: ${f.plans.length} plans, ${Object.keys(f.byIso3).length} countries — ${ms} ms, ${callSummary()}`);
    console.log(`Total: ${usd(f.totals.funding)} of ${usd(f.totals.requirements)} (${f.totals.percentFunded}%)\n`);
    console.log("Top 10 plans by requirements:");
    for (const p of f.plans.slice(0, 10)) {
      console.log(
        `  ${pad(p.name, 58)} ${pad(p.type, 8)} ${pad(p.countries.join(","), 12)} ${usd(p.requirements).padStart(8)} ` +
          `funded ${usd(p.funding).padStart(8)} ${String(p.percentFunded ?? "–").padStart(5)}%`,
      );
    }
    const regional = f.plans.filter((p) => p.regional);
    console.log(`\nRegional / multi-country plans (${regional.length}): ${regional.map((p) => p.shortName || p.name).join("; ")}`);
    for (const iso of ["SDN", "UKR", "COL", "LBN"]) console.log(`  byIso3.${iso}:`, JSON.stringify(f.byIso3[iso]));
    console.log("  example url:", f.plans[0]?.url);
    if (!f.plans.length) throw new Error("no plans");
  } catch (err) {
    failed = true;
    console.error("FUNDING FAILED:", err);
  }
}

if (!only || only === "wiki") {
  resetCalls();
  const t0 = Date.now();
  try {
    const w = await buildWikiWorld(countries ? { countries } : {});
    const ms = Date.now() - t0;
    console.log(`\n=== Wikipedia, same day different worlds: ${w.date} — ${ms} ms, ${callSummary()} (module counted ${w.calls})`);
    for (const c of w.countries) {
      console.log(`\n${c.name} (${c.code})`);
      if (!c.articles.length) console.log("  (no data)");
      c.articles.forEach((a, i) => {
        const en = a.lang === "en" ? "" : `  -> ${a.enTitle ?? "(no English article)"}`;
        console.log(`  ${i + 1}. [${a.lang}] ${a.title}${en}  — ${a.views.toLocaleString("en-US")} views`);
        if (a.description) console.log(`       ${a.description}`);
      });
    }
    if (!w.countries.some((c) => c.articles.length)) throw new Error("no articles");
  } catch (err) {
    failed = true;
    console.error("WIKIWORLD FAILED:", err);
  }
}

process.exitCode = failed ? 1 : 0;
