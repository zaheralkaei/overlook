// Daily job: "what each country reads on Wikipedia" (about 20 rate-limited
// Wikipedia calls, too slow to share the 30-second run with everything else).
import { getStore } from "@netlify/blobs";
import { refreshWikiWorld } from "../../lib/build.mjs";

export default async () => {
  const blobs = getStore("overlook");
  const store = {
    get: (key) => blobs.get(key, { type: "json" }),
    set: (key, value) => blobs.setJSON(key, value),
  };
  const t = Date.now();
  const ww = await refreshWikiWorld(store);
  // Put it into the current snapshot right away instead of waiting for the next run.
  const snap = await store.get("snapshot");
  if (snap && ww) {
    snap.wikiWorld = ww;
    await store.set("snapshot", snap);
  }
  console.log(`collect-daily done in ${Date.now() - t} ms: ${ww?.countries?.length || 0} countries for ${ww?.date}`);
};

// 02:40 UTC, after Wikimedia publishes the previous day's numbers.
export const config = { schedule: "40 2 * * *" };
