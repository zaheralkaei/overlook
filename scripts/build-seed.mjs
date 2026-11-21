// Run a full collection locally (no time limit) and write the result to
// public/data/snapshot.json. That file ships with the site as a fallback and
// as the starting history for the live Netlify collector.
//
//   npm run seed
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../lib/build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(root, ".cache");

const store = {
  async get(key) {
    try {
      return JSON.parse(await readFile(join(cacheDir, `${key}.json`), "utf8"));
    } catch {
      return null;
    }
  },
  async set(key, value) {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, `${key}.json`), JSON.stringify(value));
  },
};

const t = Date.now();
const { snapshot: snap, caches } = await build({
  store,
  maxNewRaces: 200,
  maxNewScored: 500,
  maxNewBets: 400,
  maxSocial: 60,
  withWikiWorld: true,
  seedMarkets: true,
  maxGnews: 60,
  gdeltSeedHours: +(process.env.GDELT_SEED_HOURS || 24),
  maxWiki: 200,
  closedPages: 6,
});
const out = join(root, "public", "data", "snapshot.json");
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(snap));
// Lets the live collector start with this history instead of rebuilding it.
await writeFile(join(root, "public", "data", "seed-caches.json"), JSON.stringify(caches));
console.log(
  `Wrote ${out} in ${((Date.now() - t) / 1000).toFixed(1)}s —`,
  `${snap.seen.events.length} events, ${snap.first.races.length} races,`,
  `${snap.right.live.length} live markets, ${snap.right.scorecard.markets.length} scored`,
);
