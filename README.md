# Overlook

**What the world sees, misses, and sees coming.**

Overlook is a live website that measures attention. It answers four questions:

| Section | Question | How |
|---|---|---|
| **News** | What is the world talking about? | Today's top stories (Wikipedia "In the news"), yesterday's most-read Wikipedia pages with 5-day trend, and the world-event bets with the most money on Polymarket, matched to the stories where possible. |
| **Seen** | Did the world notice? | Every current disaster from GDACS gets a severity score (alert level, people exposed) and an attention score (news articles + Wikipedia readers). The gap between them shows what is being overlooked. |
| **First** | Who noticed first? | For every M6.5+ earthquake (exact start time from USGS) we time the first news article, the first Wikipedia article and the first real move in a Polymarket earthquake market. |
| **Right** | Who called it? | Polymarket's weekly "how many earthquakes" bets vs. a plain history model (how often each count happened in the past 20 years), both scored with the Brier score on what actually happened. |

All data comes from free, keyless public APIs: GDACS, Europe Media Monitor (via GDACS), USGS, Wikipedia / Wikimedia pageviews and Polymarket.

## How it works

```
public/                  static site (HTML/CSS/JS, d3 from a CDN), no build step
  data/snapshot.json     bundled copy of the data (fallback + first paint)
  data/seed-caches.json  history the live collector starts from
netlify/functions/
  collect.mjs            scheduled every 30 min: collects data, saves to Netlify Blobs
  snapshot.mjs           GET /api/snapshot: serves the latest data
lib/                     data sources (usgs, gdacs, wikipedia, polymarket) + the four sections
scripts/
  build-seed.mjs         full collection without time limits -> public/data/
  serve.mjs              local preview server
```

The page asks `/api/snapshot` first and falls back to `data/snapshot.json`, so it always shows something.
Each scheduled run does a bounded amount of new work (a few Wikipedia lookups, a few new earthquakes and
markets) so it stays inside Netlify's 30-second limit; caches in Netlify Blobs carry the rest between runs.

## Run locally

Requires Node 20+.

```bash
npm install
npm run seed   # collects fresh data into public/data (takes a few minutes)
npm run dev    # http://localhost:8888
```

## Deploy on Netlify

1. Push this folder to a GitHub repository.
2. In Netlify: **Add new site → Import an existing project →** pick the repo.
   The settings come from `netlify.toml` (publish `public`, functions in `netlify/functions`, no build command).
3. Deploy. The scheduled collector starts running every 30 minutes on the published site; until its first
   run finishes, the page shows the bundled snapshot.
4. Optional: set the environment variable `OVERLOOK_CONTACT` (for example your site URL or repo URL). It is
   sent in the User-Agent header, as Wikimedia asks of API clients. If unset, the Netlify site URL is used.

Run `npm run seed` and commit `public/data/` now and then to refresh the bundled fallback.

## Caveats

- Attention is measured in English Wikipedia and in the news sources the Europe Media Monitor tracks; it is not
  every conversation on Earth.
- Some events have no news record in GDACS. They are shown as "no coverage data", never as zero attention.
- "Market reacted" means a move of 5+ percentage points in a related market that still holds 30 minutes later.
- Not betting or financial advice. Not affiliated with any data provider.
