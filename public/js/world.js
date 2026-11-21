// NEWS section extras: world news mood map, what each country reads, social trends.
/* global d3, topojson */
import { state, $, css, fmtN, esc, showTip, hideTip, row, pills } from "./core.js";
import * as info from "./info.js";
import { zoomMap } from "./map.js";

const ui = { country: null, moodView: "mood", countryMode: "wiki", social: "bluesky", region: "all" };

/* ---------------- world news mood (GDELT) ---------------- */
function toneColor() {
  // negative tone = red, neutral = grey, positive = blue
  return d3.scaleLinear().domain([-6, 0, 3]).range([css("--div-pos"), css("--div-mid"), css("--div-neg")]).interpolate(d3.interpolateLab).clamp(true);
}
const toneWord = (t) => (t <= -4 ? "very negative" : t <= -1.5 ? "negative" : t < 1 ? "neutral" : "positive");

export function renderMood(mood) {
  const el = $("#mood-map");
  if (!el) return;
  if (!mood?.cells?.length) {
    el.innerHTML = `<p class="empty">The world news mood map will appear after the next data update.</p>`;
    return;
  }
  const m = zoomMap(el, { label: "Map of how much news there is about each place in the last 24 hours, and its mood" });
  const max = d3.max(mood.cells, (c) => c.articles);
  const r = d3.scaleSqrt([0, max], [0, Math.max(10, m.W / 45)]);
  const radiusOf = (c, k) => Math.max(1.5, r(c.articles)) / Math.pow(k, 0.75);
  if (m.fresh) {
    m.layer.append("g").attr("class", "mood-dots");
    m.onZoom((k) => m.layer.selectAll("g.mood-dots circle").attr("r", (c) => radiusOf(c, k)));
  }
  const color = toneColor();
  const cells = [...mood.cells].sort((a, b) => b.articles - a.articles);
  m.layer.select("g.mood-dots").selectAll("circle").data(cells, (c) => `${c.lat},${c.lon}`).join("circle")
    .attr("cx", (c) => m.proj([c.lon, c.lat])[0])
    .attr("cy", (c) => m.proj([c.lon, c.lat])[1])
    .attr("r", (c) => radiusOf(c, m.k()))
    .attr("vector-effect", "non-scaling-stroke")
    .style("fill", (c) => (ui.moodView === "mood" ? color(c.tone) : css("--accent")))
    .style("fill-opacity", 0.82)
    .style("stroke", css("--surface"))
    .style("stroke-width", 1)
    .on("mousemove", (ev, c) => {
      ev.stopPropagation();
      const near = (mood.places || []).filter((p) => Math.abs(p.lat - c.lat) <= 2.5 && Math.abs(p.lon - c.lon) <= 2.5).map((p) => p.name);
      showTip(ev, `<div class="tt-title">${esc(near[0] || `Around ${Math.round(c.lat)}°, ${Math.round(c.lon)}°`)}</div>
        ${row("News articles (24 h)", fmtN(c.articles))}${row("Mood of the coverage", `${toneWord(c.tone)} (${c.tone.toFixed(1)})`)}`);
    })
    .on("mouseleave", hideTip);
  $("#mood-legend").innerHTML = ui.moodView === "mood"
    ? `<span class="key">Negative news</span><span class="ramp" style="background:linear-gradient(90deg,${css("--div-pos")},${css("--div-mid")},${css("--div-neg")})"></span><span class="key">Positive news</span><span class="key muted">Bigger circle = more articles</span>`
    : `<span class="key"><span class="dot" style="background:var(--accent)"></span>Bigger circle = more articles in the last 24 hours</span>`;

  const places = mood.places || [];
  $("#places").innerHTML = places.slice(0, 8).map((p) => `<li><span class="r-name">${esc(p.name)}<span class="r-meta">${toneWord(p.tone)} coverage</span></span>
      <span class="r-score"><b>${fmtN(p.articles)}</b>articles</span></li>`).join("") || `<li class="empty">No data yet.</li>`;
}

export function moodControls(mood) {
  const c = $("#mood-view");
  if (!c) return;
  pills(c, [{ key: "mood", label: "Mood of the news", on: ui.moodView === "mood" }, { key: "amount", label: "Amount of news", on: ui.moodView === "amount" }], (next) => {
    ui.moodView = next.mood ? "mood" : "amount";
    renderMood(mood);
  }, { single: true });
}

/* ---------------- same day, different worlds ---------------- */
export function renderWorldReads(ww, trends) {
  const box = $("#world-reads");
  if (!box) return;
  const modes = [{ key: "wiki", label: "Read on Wikipedia", on: ui.countryMode === "wiki" }];
  if (trends?.length) modes.push({ key: "google", label: "Searched on Google", on: ui.countryMode === "google" });
  pills($("#country-mode"), modes, (next) => {
    ui.countryMode = next.wiki ? "wiki" : "google";
    renderWorldReads(ww, trends);
  }, { single: true });
  if (ui.countryMode === "google" && trends?.length) return renderSearches(ww, trends);
  if (!ww?.countries?.length) {
    box.innerHTML = `<p class="empty">Country data will appear after the next update.</p>`;
    return;
  }
  const countries = ww.countries.filter((c) => c.articles?.length);
  if (!ui.country || !countries.some((c) => c.code === ui.country)) ui.country = countries[0].code;
  // which (English) topics appear in more than one country?
  const seenIn = {};
  for (const c of countries) for (const a of c.articles) {
    const k = (a.enTitle || a.title).toLowerCase();
    (seenIn[k] ||= new Set()).add(c.name);
  }
  pills($("#country-pills"), countries.map((c) => ({ key: c.code, label: c.name, on: c.code === ui.country })), (next) => {
    ui.country = Object.keys(next).find((k) => next[k]);
    draw();
  }, { single: true });
  const draw = () => {
    const c = countries.find((x) => x.code === ui.country);
    const max = Math.max(...c.articles.map((a) => a.views));
    box.innerHTML = `<ol class="rank reads country">${c.articles.map((a) => {
      const title = a.enTitle || a.title.replace(/_/g, " ");
      const orig = a.enTitle && a.enTitle !== a.title.replace(/_/g, " ") ? ` <span class="muted">(${esc(a.title.replace(/_/g, " "))})</span>` : "";
      const shared = [...(seenIn[(a.enTitle || a.title).toLowerCase()] || [])].filter((n) => n !== c.name);
      return `<li><span class="r-name"><a href="${esc(a.enUrl || a.url)}" target="_blank" rel="noopener">${esc(title)}</a>${orig}
          <span class="r-meta">${esc(a.description || "")}${a.lang && a.lang !== "en" ? ` · read on ${esc(a.lang.toUpperCase())} Wikipedia` : ""}</span>
          ${shared.length ? `<span class="jump">Also top in ${esc(shared.slice(0, 3).join(", "))}</span>` : ""}
          <span class="bar-inline"><i style="width:${Math.round((a.views / max) * 100)}%"></i></span></span>
        <span class="r-score"><b>${fmtN(a.views)}</b>views</span></li>`;
    }).join("")}</ol>`;
  };
  draw();
  $("#ww-date").textContent = ww.date ? `Wikipedia readers in each country on ${new Date(ww.date + "T00:00:00Z").toLocaleDateString("en", { month: "long", day: "numeric" })}` : "";
}

function renderSearches(ww, trends) {
  const box = $("#world-reads");
  const names = Object.fromEntries((ww?.countries || []).map((c) => [c.code, c.name]));
  const list = trends.filter((t) => t.items?.length);
  if (!list.length) return (box.innerHTML = `<p class="empty">No search data right now.</p>`);
  if (!ui.country || !list.some((c) => c.code === ui.country)) ui.country = list[0].code;
  pills($("#country-pills"), list.map((c) => ({ key: c.code, label: names[c.code] || c.code, on: c.code === ui.country })), (next) => {
    ui.country = Object.keys(next).find((k) => next[k]);
    renderSearches(ww, trends);
  }, { single: true });
  const c = list.find((x) => x.code === ui.country);
  box.innerHTML = `<ol class="rank reads country">${c.items.slice(0, 6).map((it) => `<li><span class="r-name">${esc(it.query)}
      ${it.news ? `<span class="r-meta">${it.newsUrl ? `<a href="${esc(it.newsUrl)}" target="_blank" rel="noopener">${esc(it.news)}</a>` : esc(it.news)}${it.source ? ` · ${esc(it.source)}` : ""}</span>` : ""}</span>
      <span class="r-score"><b>${esc(it.traffic || "")}</b>searches</span></li>`).join("")}</ol>`;
  $("#ww-date").textContent = "What people are searching for on Google right now";
}

/* ---------------- social media trends ---------------- */
export function renderSocial(trends, mastodon) {
  const ol = $("#social-trends");
  if (!ol) return;
  const modes = [{ key: "bluesky", label: "Bluesky topics", on: ui.social === "bluesky" }];
  if (mastodon?.length) modes.push({ key: "mastodon", label: "Most shared on Mastodon", on: ui.social === "mastodon" });
  pills($("#social-mode"), modes, (next) => {
    ui.social = next.bluesky ? "bluesky" : "mastodon";
    renderSocial(trends, mastodon);
  }, { single: true });
  if (ui.social === "mastodon" && mastodon?.length) {
    $("#social-sub").textContent = "News links people share most on Mastodon right now";
    ol.innerHTML = mastodon.slice(0, 8).map((l) => `<li><span class="r-name"><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>
        <span class="r-meta">${esc(l.source)}</span></span><span class="r-score"><b>${fmtN(l.shares)}</b>shares</span></li>`).join("");
    return;
  }
  $("#social-sub").textContent = "What people are talking about right now on Bluesky";
  ol.innerHTML = trends?.length
    ? trends.slice(0, 8).map((t) => `<li><span class="r-name"><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.title || t.topic)}</a>
        ${t.description ? `<span class="r-meta">${esc(t.description)}</span>` : ""}</span></li>`).join("")
    : `<li class="empty">Social media trends will appear after the next update.</li>`;
}

/* ---------------- headlines around the world ---------------- */
const REGION_COLORS = { Europe: "--p-1", Americas: "--p-2", "Middle East & Africa": "--p-3", "Asia & Pacific": "--s-felt" };
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${Math.max(1, m)} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

export function renderHeadlines(h) {
  const box = $("#top-stories");
  if (!box) return;
  if (!h?.top?.stories?.length) {
    box.innerHTML = `<li class="empty">Headlines will appear after the next data update.</li>`;
    return;
  }
  $("#outlet-count").textContent = `${h.top.totalHeadlines} headlines from ${h.top.totalOutlets} outlets in the last 24 hours. Click a story to compare how each outlet put it.`;
  box.innerHTML = h.top.stories.slice(0, 8).map((st, i) => `<li><button type="button" class="r-btn" data-i="${i}">
      <span class="r-name">${esc(st.label)}
        <span class="r-meta">${esc(st.headlines.slice(0, 4).map((x) => x.outlet).join(", "))}${st.outlets > 4 ? ` and ${st.outlets - 4} more` : ""}</span>
        <span class="region-dots">${(st.regions || []).map((r) => `<span class="rdot" title="${esc(r)}" style="background:var(${REGION_COLORS[r]})"></span>`).join("")}<span class="muted small">${st.regions.length} of 4 world regions</span></span></span>
      <span class="r-score"><b>${st.outlets}</b>outlets</span></button></li>`).join("");
  box.onclick = (ev) => {
    const b = ev.target.closest(".r-btn");
    if (!b) return;
    const st = h.top.stories[+b.dataset.i];
    const byRegion = {};
    for (const x of st.headlines) (byRegion[x.region || "Other"] ||= []).push(x);
    info.openGeneric({
      kicker: `Covered by ${st.outlets} outlets`,
      title: st.label,
      sub: `How ${st.outlets} news outlets from ${st.regions.length} world regions headlined this story`,
      sections: Object.entries(byRegion).map(([r, list]) => [r, `<ul class="headlines">${list.map((x) => `<li><a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.title)}</a><span>${esc(x.outlet)} · ${ago(x.t)}</span></li>`).join("")}</ul>`]),
    });
  };

  const regions = ["all", ...Object.keys(REGION_COLORS)];
  const drawLatest = () => {
    const list = (h.latest || []).filter((x) => ui.region === "all" || x.region === ui.region).slice(0, 10);
    $("#latest-heads").innerHTML = list.map((x) => `<li><span class="r-name"><a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.title)}</a>
        <span class="r-meta"><span class="rdot" style="background:var(${REGION_COLORS[x.region] || "--muted"})"></span>${esc(x.outlet)} (${esc(x.country)}) · ${ago(x.t)}</span></span></li>`).join("") || `<li class="empty">No headlines.</li>`;
  };
  pills($("#region-pills"), regions.map((r) => ({ key: r, label: r === "all" ? "All regions" : r, color: REGION_COLORS[r], on: ui.region === r })), (next) => {
    ui.region = Object.keys(next).find((k) => next[k]);
    drawLatest();
  }, { single: true });
  drawLatest();
}
