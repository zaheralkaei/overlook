// NEWS section extras: world news mood map, what each country reads, social trends.
/* global d3, topojson */
import { state, $, css, fmtN, esc, showTip, hideTip, row, pills } from "./core.js";
import * as info from "./info.js";

const ui = { country: null, moodView: "mood" };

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
  const W = el.clientWidth || 700;
  const H = Math.round(W * 0.5);
  const proj = d3.geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" });
  const path = d3.geoPath(proj);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", "Map of how much news there is about each place in the last 24 hours, and its mood");
  svg.append("path").attr("class", "sphere").attr("d", path({ type: "Sphere" }));
  svg.append("path").attr("class", "graticule").attr("d", path(d3.geoGraticule10()));
  if (state.world) {
    svg.append("path").attr("class", "land").attr("d", path(topojson.feature(state.world, state.world.objects.countries)));
    svg.append("path").attr("class", "borders").attr("d", path(topojson.mesh(state.world, state.world.objects.countries, (a, b) => a !== b)));
  }
  const max = d3.max(mood.cells, (c) => c.articles);
  const r = d3.scaleSqrt([0, max], [0, Math.max(10, W / 45)]);
  const color = toneColor();
  const cells = [...mood.cells].sort((a, b) => b.articles - a.articles);
  svg.append("g").selectAll("circle").data(cells).join("circle")
    .attr("cx", (c) => proj([c.lon, c.lat])[0])
    .attr("cy", (c) => proj([c.lon, c.lat])[1])
    .attr("r", (c) => Math.max(1.5, r(c.articles)))
    .style("fill", (c) => (ui.moodView === "mood" ? color(c.tone) : css("--accent")))
    .style("fill-opacity", 0.82)
    .style("stroke", css("--surface"))
    .style("stroke-width", 1)
    .on("mousemove", (ev, c) => showTip(ev, `<div class="tt-title">${esc(c.name || `Around ${Math.round(c.lat)}°, ${Math.round(c.lon)}°`)}</div>
      ${row("News articles (24 h)", fmtN(c.articles))}${row("Mood of the coverage", `${toneWord(c.tone)} (${c.tone.toFixed(1)})`)}`))
    .on("mouseleave", hideTip);
  el.replaceChildren(svg.node());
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
export function renderWorldReads(ww) {
  const box = $("#world-reads");
  if (!box) return;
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

/* ---------------- social media trends ---------------- */
export function renderSocial(trends) {
  const ol = $("#social-trends");
  if (!ol) return;
  ol.innerHTML = trends?.length
    ? trends.slice(0, 8).map((t) => `<li><span class="r-name"><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.title || t.topic)}</a>
        ${t.description ? `<span class="r-meta">${esc(t.description)}</span>` : ""}</span></li>`).join("")
    : `<li class="empty">Social media trends will appear after the next update.</li>`;
}
