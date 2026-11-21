// Scheduled collector: every 30 minutes, refresh the snapshot in Netlify Blobs.
// Each run does a bounded amount of new work (Wikipedia/market lookups are
// spread over runs) so it finishes well inside the 30-second limit.
import { getStore } from "@netlify/blobs";
import { build } from "../../lib/build.mjs";

export default async () => {
  const blobs = getStore("overlook");
  const store = {
    get: (key) => blobs.get(key, { type: "json" }),
    set: (key, value) => blobs.setJSON(key, value),
  };
  const site = process.env.URL;
  const seedCaches = async () => {
    // First run: start from the history shipped with the site.
    const res = await fetch(`${site}/data/seed-caches.json`);
    return res.ok ? res.json() : null;
  };
  const t = Date.now();
  const { snapshot } = await build({
    store,
    seedCaches,
    maxNewRaces: 3,
    maxNewScored: 4,
    maxNewBets: 6,
    maxSocial: 10,
    gdeltBudgetMs: 7000,
    maxWiki: 10,
    wikiBudgetMs: 18000, // stop new Wikipedia lookups after 18 s; they resume next run
  });
  console.log(
    `collect done in ${Date.now() - t} ms: ${snapshot.seen.events.length} events,`,
    `${snapshot.first.races.length} races, ${snapshot.right.scorecard.markets.length} scored`,
  );
};

export const config = {
  schedule: "*/30 * * * *",
};
