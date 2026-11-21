// GET /api/snapshot — the latest collected data, served from Netlify Blobs.
// Returns 404 until the collector has run once; the page then falls back to
// the bundled /data/snapshot.json.
import { getStore } from "@netlify/blobs";

export default async () => {
  const snap = await getStore("overlook").get("snapshot", { type: "json" });
  if (!snap) return new Response("not collected yet", { status: 404 });
  return Response.json(snap, {
    headers: {
      // Browsers re-check every 5 min; Netlify's CDN shares one copy.
      "Cache-Control": "public, max-age=300",
      "Netlify-CDN-Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
};

export const config = { path: "/api/snapshot" };
