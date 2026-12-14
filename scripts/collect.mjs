// One collection run, from the command line. GitHub Actions runs this every
// 30 minutes (see .github/workflows/collect.yml); it also works locally.
//
//   node scripts/collect.mjs            regular run
//   node scripts/collect.mjs --daily    also refresh "what each country reads"
//
// DATA_DIR (default .data) holds the state between runs and the published files:
//   snapshot.json   what the site shows
//   health.json     how this run went, per section, with failure streaks
//                   (scripts/health-check.mjs turns those into GitHub issues)
//   history/YYYY-MM-DD.json   each day's summary (UTC), overwritten until the day ends
//   history.json    the last 26 weeks merged, for the history views
//   caches, headlines, gdelt-state, ...   working state for the next run
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, refreshWikiWorld, runLog } from "../lib/build.mjs";
import { runNotes } from "../lib/util.mjs";
import { fileStore } from "../lib/filestore.mjs";
import { rollup, summarise } from "../lib/history.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const store = fileStore(resolve(process.env.DATA_DIR || join(root, ".data")));
const daily = process.argv.includes("--daily");
const started = Date.now();
const prevHealth = await store.get("health").catch(() => null);

// First run with an empty folder: start from the history bundled with the site.
const seedCaches = async () => JSON.parse(await readFile(join(root, "public", "data", "seed-caches.json"), "utf8"));

let wikiWorld = null;
if (daily) {
  const t = Date.now();
  try {
    wikiWorld = await refreshWikiWorld(store);
    runLog.push({ name: "wiki world", ok: !!wikiWorld, ms: Date.now() - t, items: wikiWorld?.countries?.length ?? null });
  } catch (err) {
    runLog.push({ name: "wiki world", ok: false, ms: Date.now() - t, error: String(err?.message || err).slice(0, 300) });
  }
}

// No 15-second limit here, but keep each run to a few minutes: slow lookups
// (Wikipedia, market history) are spread over runs and resume where they stopped.
const { snapshot } = await build({
  store,
  seedCaches,
  maxNewRaces: 10,
  maxNewScored: 20,
  maxNewBets: 25,
  maxSocial: 30,
  maxWiki: 40,
  wikiBudgetMs: 120_000,
  gdeltBudgetMs: 90_000,
  maxGnews: 30,
});

const day = new Date(snapshot.generatedAt).toISOString().slice(0, 10);
await store.set(`history/${day}`, summarise(snapshot));
{
  const t = Date.now();
  try {
    const days = [];
    for (const key of await store.list("history")) {
      const raw = await store.get(key);
      if (!raw) continue;
      const sum = summarise(raw);
      if (sum !== raw) await store.set(key, sum); // older days were full snapshots
      days.push(sum);
    }
    const h = rollup(days);
    await store.set("history", h);
    runLog.push({ name: "history", ok: true, ms: Date.now() - t, items: h.disasters.length });
  } catch (err) {
    runLog.push({ name: "history", ok: false, ms: Date.now() - t, error: String(err?.message || err).slice(0, 300) });
  }
}

// Per source: this run's result plus streaks across runs. Sources that didn't
// run this time (the daily ones, or ones skipped because another failed)
// keep their last entry.
const sources = { ...(prevHealth?.sources || {}) };
for (const r of runLog) {
  const p = sources[r.name] || {};
  sources[r.name] = {
    ok: r.ok,
    ms: r.ms,
    items: r.items ?? null,
    ...(r.error ? { error: r.error } : {}),
    at: snapshot.generatedAt,
    lastOkAt: r.ok ? snapshot.generatedAt : p.lastOkAt ?? null,
    failStreak: r.ok ? 0 : (p.failStreak || 0) + 1,
    emptyStreak: r.ok && r.items === 0 ? (p.emptyStreak || 0) + 1 : 0,
  };
}

const events = snapshot.seen?.events || [];
const matched = (f) => events.filter(f).length;
const health = {
  at: snapshot.generatedAt,
  mode: daily ? "daily" : "regular",
  durationMs: Date.now() - started,
  sources,
  notes: runNotes,
  counts: {
    events: events.length,
    races: snapshot.first?.races?.length || 0,
    scored: snapshot.right?.scorecard?.markets?.length || 0,
    headlines: snapshot.headlines?.latest?.length || 0,
    wikiWorldDate: snapshot.wikiWorld?.date || null,
  },
  // How many of the current disasters each attention source found anything for.
  matched: {
    newsArticles: matched((e) => e.news?.count > 0),
    worldNews: matched((e) => e.gdelt?.articles > 0),
    outlets: matched((e) => e.outlets?.count > 0),
    googleNews: matched((e) => e.gnews?.count > 0),
    wikipedia: matched((e) => !!e.wiki),
    social: matched((e) => e.social?.count > 0),
  },
};
await store.set("health", health);

const failed = runLog.filter((s) => !s.ok).map((s) => s.name);
console.log(
  `collect (${health.mode}) done in ${(health.durationMs / 1000).toFixed(1)} s:`,
  `${health.counts.events} events, ${health.counts.races} races, ${health.counts.scored} scored`,
  failed.length ? `— failed: ${failed.join(", ")}` : "— all sections ok",
);
// Some lookups leave sockets open; don't wait for them.
process.exit(0);
