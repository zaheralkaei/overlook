// One collection run, from the command line. GitHub Actions runs this every
// 30 minutes (see .github/workflows/collect.yml); it also works locally.
//
//   node scripts/collect.mjs            regular run
//   node scripts/collect.mjs --daily    also refresh "what each country reads"
//
// DATA_DIR (default .data) holds the state between runs and the published files:
//   snapshot.json   what the site shows
//   health.json     how this run went, per section
//   history/YYYY-MM-DD.json   last snapshot of each day (UTC)
//   caches, headlines, gdelt-state, ...   working state for the next run
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, refreshWikiWorld, runLog } from "../lib/build.mjs";
import { fileStore } from "../lib/filestore.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const store = fileStore(resolve(process.env.DATA_DIR || join(root, ".data")));
const daily = process.argv.includes("--daily");
const started = Date.now();

// First run with an empty folder: start from the history bundled with the site.
const seedCaches = async () => JSON.parse(await readFile(join(root, "public", "data", "seed-caches.json"), "utf8"));

let wikiWorld = null;
if (daily) {
  const t = Date.now();
  try {
    wikiWorld = await refreshWikiWorld(store);
    runLog.push({ name: "wikiworld", ok: !!wikiWorld, ms: Date.now() - t });
  } catch (err) {
    runLog.push({ name: "wikiworld", ok: false, ms: Date.now() - t, error: String(err?.message || err).slice(0, 300) });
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
await store.set(`history/${day}`, snapshot);

const health = {
  at: snapshot.generatedAt,
  mode: daily ? "daily" : "regular",
  durationMs: Date.now() - started,
  sections: runLog,
  counts: {
    events: snapshot.seen?.events?.length || 0,
    races: snapshot.first?.races?.length || 0,
    scored: snapshot.right?.scorecard?.markets?.length || 0,
    headlines: snapshot.headlines?.latest?.length || 0,
    wikiWorldDate: snapshot.wikiWorld?.date || null,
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
