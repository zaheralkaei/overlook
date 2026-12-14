// GET /api/snapshot (and /api/health, /api/history): the latest collected data.
// The GitHub Actions collector publishes it to the repo's `data` branch; this
// function passes it on, and Netlify's CDN keeps a copy for 5 minutes.
// If the file can't be fetched, it answers 404 and the page falls back to the
// bundled /data/snapshot.json.
const REPO = process.env.DATA_REPO || "zaheralkaei/overlook";
const BRANCH = process.env.DATA_BRANCH || "data";
const FILES = { snapshot: "snapshot.json", health: "health.json", history: "history.json" };

export default async (req) => {
  const name = new URL(req.url).pathname.split("/").pop();
  const file = FILES[name];
  if (!file) return new Response("not found", { status: 404 });

  // While the repo is private, a read-only token (DATA_TOKEN) is needed.
  const token = process.env.DATA_TOKEN;
  const url = token
    ? `https://api.github.com/repos/${REPO}/contents/${file}?ref=${BRANCH}`
    : `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${file}`;
  const headers = token ? { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" } : {};

  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  } catch {
    return new Response("data not reachable", { status: 404 });
  }
  if (!res.ok) return new Response("not collected yet", { status: 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Browsers re-check every 5 min; Netlify's CDN shares one copy.
      "Cache-Control": "public, max-age=300",
      "Netlify-CDN-Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
};

export const config = { path: ["/api/snapshot", "/api/health", "/api/history"] };
