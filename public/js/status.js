/* Source status table (How it works), built from /api/health. */
import { $, ago, esc } from "./core.js";

// Section names from the collector, in plain words.
const SOURCES = {
  seen: ["GDACS + Europe Media Monitor + Wikipedia + Bluesky", "Ignored: disasters and their attention"],
  gdelt: ["GDELT Project", "News mood map, world news per disaster"],
  outlets: ["20 news outlets (RSS)", "Headlines, top stories"],
  "google news": ["Google News", "News per disaster"],
  news: ["Wikipedia \"In the news\" + Polymarket", "Top stories and their bets"],
  "wiki world": ["Wikipedia page views", "What each country reads (daily)"],
  "search trends": ["Google Trends", "Search trends"],
  "social trends": ["Bluesky", "Social media trends"],
  mastodon: ["Mastodon", "Shared links"],
  first: ["USGS + EMSC + Bluesky + Wikipedia + Polymarket", "First: who reports first"],
  markets: ["Polymarket", "Earthquake bets"],
  right: ["USGS + Polymarket", "Right: earthquake test"],
  calibration: ["Polymarket", "How often the favourite wins"],
  manifold: ["Manifold", "How often the favourite wins"],
  "kalshi scores": ["Kalshi", "How often the favourite wins"],
  "kalshi open": ["Kalshi", "Polymarket vs Kalshi"],
  funding: ["OCHA FTS", "Aid money"],
};
const ORDER = Object.keys(SOURCES);

function status(s) {
  if (!s.ok) {
    const since = s.lastOkAt ? `last worked ${ago(s.lastOkAt)}` : "no data yet";
    const runs = s.failStreak > 1 ? `failed ${s.failStreak} runs` : "failed";
    return `<span class="st st-bad">${runs}</span><span class="st-err">${esc(since)}${s.error ? ` · ${esc(s.error.slice(0, 120))}` : ""}</span>`;
  }
  if (s.items === 0) return `<span class="st st-warn">no items</span>`;
  return `<span class="st st-ok">ok</span>`;
}

export async function renderStatus() {
  const card = $("#status-card");
  if (!card) return;
  let h;
  try {
    const r = await fetch("/api/health", { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    h = await r.json();
  } catch {
    card.hidden = true;
    return;
  }
  const entries = Object.entries(h.sources || {}).sort(
    ([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99),
  );
  if (!entries.length) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const bad = entries.filter(([, s]) => !s.ok).length;
  const quiet = entries.filter(([, s]) => s.ok && s.items === 0).length;
  $("#status-summary").textContent = `· checked ${ago(h.at)} · ` + (bad ? `${bad} failing` : quiet ? `${quiet} with no items` : "all working");
  $("#status-table tbody").innerHTML = entries
    .map(([name, s]) => {
      const [src, use] = SOURCES[name] || [name, ""];
      const took = s.ms >= 1000 ? `${(s.ms / 1000).toFixed(1)} s` : `${s.ms} ms`;
      return `<tr><td>${esc(src)}</td><td>${esc(use)}</td><td>${status(s)}</td><td class="n">${s.items ?? "–"}</td><td class="n">${took}</td></tr>`;
    })
    .join("");
}
