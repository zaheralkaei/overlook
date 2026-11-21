// IGNORED section: how bad vs how much attention, with switchable sources.
/* global d3, topojson */
import { state, $, css, fmtN, fmtDate, esc, showTip, hideTip, row, pills, roundBar } from "./core.js";
import * as info from "./info.js";
import { zoomMap } from "./map.js";

/** Attention sources. Each is turned into a 0-100 score on a log scale (cap = 100). */
export const ATT = {
  news: {
    label: "News articles",
    hint: "Articles about this disaster, counted by the EU's Europe Media Monitor",
    cap: 3000,
    get: (e) => (e.news && !e.news.missing ? e.news.count : null),
    unit: "articles",
  },
  gdelt: {
    label: "World news",
    hint: "News in 100+ languages that mentions this kind of disaster near this place (GDELT Project)",
    cap: 5000,
    get: (e) => (e.gdelt ? e.gdelt.articles : null),
    unit: "articles",
  },
  outlets: {
    label: "Major outlets",
    hint: "Headlines about it from 20 international news outlets (BBC, Al Jazeera, NYT, DW, Times of India, SCMP…)",
    cap: 40,
    get: (e) => (e.outlets ? e.outlets.count : null),
    unit: "headlines",
    display: (e) => (e.outlets ? `${e.outlets.count} headlines, ${e.outlets.outlets} outlets` : "no data"),
  },
  gnews: {
    label: "Google News",
    hint: "Articles found by Google News since the disaster started",
    cap: 100,
    get: (e) => (e.gnews ? e.gnews.count : null),
    unit: "articles",
    display: (e) => (e.gnews ? `${e.gnews.count}${e.gnews.capped ? "+" : ""} articles, ${e.gnews.sources} sources` : "no data"),
  },
  wiki: {
    label: "Wikipedia readers",
    hint: "Readers of the event's English Wikipedia page (0 if there is no page)",
    cap: 500000,
    get: (e) => (e.wiki ? e.wiki.views : 0),
    unit: "readers",
  },
  social: {
    label: "Social media",
    hint: "Posts on Bluesky about this disaster",
    cap: 2000,
    get: (e) => (e.social ? e.social.count : null),
    unit: "posts",
    display: (e) => (e.social ? `${e.social.estimated ? "about " : ""}${fmtN(e.social.count)}${e.social.capped ? "+" : ""} posts` : "no data"),
  },
};

const TYPE_FILTER = [
  ["all", "All disasters"], ["EQ", "Earthquakes"], ["TC", "Cyclones"], ["FL", "Floods"], ["VO", "Volcanoes"], ["WF", "Wildfires"], ["DR", "Droughts"],
];

const ui = { sources: { news: true, gdelt: true, outlets: true, gnews: true, wiki: true, social: true }, type: "all", first: true };

export function sourceScore(key, e) {
  const v = ATT[key].get(e);
  if (v == null) return null;
  return Math.round(Math.min(100, (100 * Math.log10(1 + v)) / Math.log10(1 + ATT[key].cap)));
}

/** Combined attention from the selected sources that have data (null = unknown). */
export function attention(e, sources = ui.sources) {
  const scores = Object.keys(ATT).filter((k) => sources[k]).map((k) => sourceScore(k, e)).filter((s) => s != null);
  // Wikipedia alone (always 0 when no page) is not enough evidence of attention.
  const informative = Object.keys(ATT).filter((k) => sources[k] && k !== "wiki").some((k) => ATT[k].get(e) != null) || (sources.wiki && e.wiki);
  if (!scores.length || !informative) return null;
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

function derive(events) {
  return events.map((e) => {
    const att = attention(e);
    return { ...e, att, g: att == null ? null : e.severity - att };
  });
}

function gapColor() {
  return d3.scaleLinear().domain([-40, 0, 40]).range([css("--div-neg"), css("--div-mid"), css("--div-pos")]).interpolate(d3.interpolateLab).clamp(true);
}
const radius = (sev) => 4 + Math.sqrt(Math.max(sev, 1)) * 1.05;
const verdict = (g) => (g == null ? "no data" : g > 10 ? "ignored" : g < -10 ? "lots of attention" : "about right");
const jitter = (key, n = 7) => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (Math.abs(h) % n) - (n - 1) / 2;
};

function tipHtml(e) {
  const T = info.TYPES[e.type];
  return `<div class="tt-title"><span class="badge ${e.alert}">${e.alert}</span>${esc(e.label)}</div>
    <div class="tt-note" style="margin:0 0 6px">${esc(T ? T.name : e.typeLabel)} · started ${fmtDate(e.start)}</div>
    ${row("How bad", `${e.severity} / 100`)}
    ${row("Attention", e.att == null ? "no data" : `${e.att} / 100`)}
    ${row("Verdict", verdict(e.g))}
    <div class="tt-note">Click for details</div>`;
}

export function openDetails(e) {
  const scores = Object.entries(ATT).map(([k, s]) => {
    const v = s.get(e);
    return {
      key: k,
      label: s.label,
      on: ui.sources[k],
      score: sourceScore(k, e),
      display: s.display ? s.display(e) : v == null ? "no data" : `${fmtN(v)} ${s.unit}`,
    };
  });
  const funding = state.snap?.funding?.byIso3?.[e.iso3] || null;
  info.openEvent(e, { scores, attention: attention(e), funding });
}

/* ---------------- map ---------------- */
function renderMap(events) {
  const el = $("#map");
  const color = gapColor();
  const m = zoomMap(el, {
    label: "World map of current disasters, sized by how bad they are and coloured by attention",
    countryTip: (name) => {
      const here = events.filter((e) => e.country.toLowerCase().includes(name.toLowerCase()));
      return here.length ? `<div class="tt-note">${here.length} current disaster${here.length > 1 ? "s" : ""}: ${esc(here.slice(0, 3).map((e) => e.label).join(", "))}</div>` : `<div class="tt-note">No current disasters tracked</div>`;
    },
  });
  if (m.fresh) {
    m.layer.append("g").attr("class", "dots");
    m.layer.append("g").attr("class", "map-labels");
    m.onZoom((k) => {
      m.layer.selectAll("g.dots circle").attr("r", (d) => radius(d.severity) / Math.pow(k, 0.75));
      m.layer.selectAll("g.map-labels text").style("font-size", `${11.5 / k}px`)
        .attr("x", (d) => m.proj([d.lon, d.lat])[0] + (radius(d.severity) / Math.pow(k, 0.75) + 4 / k) * (d.anchorEnd ? -1 : 1))
        .attr("y", (d) => m.proj([d.lon, d.lat])[1] + 4 / k);
    });
  }
  const k = m.k();
  const W = m.W;
  const pts = events.filter((e) => e.lat != null).sort((a, b) => b.severity - a.severity);
  m.layer.select("g.dots").selectAll("circle")
    .data(pts, (d) => d.key)
    .join(
      (enter) => enter.append("circle").attr("r", 0).attr("cx", (d) => m.proj([d.lon, d.lat])[0]).attr("cy", (d) => m.proj([d.lon, d.lat])[1]),
      (update) => update,
      (exit) => exit.transition().duration(250).attr("r", 0).remove(),
    )
    .attr("tabindex", 0)
    .attr("role", "button")
    .attr("aria-label", (d) => `${d.label}, ${verdict(d.g)}`)
    .attr("vector-effect", "non-scaling-stroke")
    .style("cursor", "pointer")
    .style("stroke-width", 2)
    .on("mousemove", (ev, d) => { ev.stopPropagation(); showTip(ev, tipHtml(d)); })
    .on("mouseleave", hideTip)
    .on("click", (ev, d) => { hideTip(); openDetails(d); })
    .on("keydown", (ev, d) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openDetails(d); } })
    .style("fill", (d) => (d.g == null ? "transparent" : color(d.g)))
    .style("stroke", (d) => (d.g == null ? css("--unknown") : css("--surface")))
    .transition().duration(450)
    .attr("r", (d) => radius(d.severity) / Math.pow(k, 0.75));

  // Label the most ignored, skipping labels that would overlap one already placed.
  const placed = [];
  const top = pts.filter((e) => e.g > 10).sort((a, b) => b.g - a.g).filter((d) => {
    const [px, py] = m.proj([d.lon, d.lat]);
    if (placed.some(([x, y]) => Math.abs(x - px) < 120 && Math.abs(y - py) < 16)) return false;
    placed.push([px, py]);
    d.anchorEnd = px > W * 0.62;
    return true;
  }).slice(0, 3);
  m.layer.select("g.map-labels").selectAll("text").data(top, (d) => d.key).join("text")
    .attr("class", "map-label")
    .attr("text-anchor", (d) => (d.anchorEnd ? "end" : "start"))
    .style("font-size", `${11.5 / k}px`)
    .attr("x", (d) => m.proj([d.lon, d.lat])[0] + (radius(d.severity) / Math.pow(k, 0.75) + 4 / k) * (d.anchorEnd ? -1 : 1))
    .attr("y", (d) => m.proj([d.lon, d.lat])[1] + 4 / k)
    .text((d) => d.label);

  $("#gap-legend").innerHTML = `
    <span class="key">Lots of attention</span>
    <span class="ramp" style="background:linear-gradient(90deg,${css("--div-neg")},${css("--div-mid")},${css("--div-pos")})"></span>
    <span class="key">Ignored</span>
    <span class="key"><span class="hollow"></span>No data</span>
    <span class="key muted">Bigger dot = worse disaster</span>`;
}

/* ---------------- scatter ---------------- */
function renderScatter(events) {
  const el = $("#scatter");
  const W = el.clientWidth || 480;
  const H = Math.min(400, Math.max(290, W * 0.74));
  const m = { t: 14, r: 16, b: 42, l: 42 };
  const x = d3.scaleLinear([0, 100], [m.l, W - m.r]);
  const y = d3.scaleLinear([0, 100], [H - m.b, m.t]);
  const color = gapColor();
  let svg = d3.select(el).select("svg");
  if (svg.empty() || +svg.attr("data-w") !== W) {
    el.querySelector("svg")?.remove();
    svg = d3.select(el).insert("svg", ":first-child").attr("viewBox", `0 0 ${W} ${H}`).attr("data-w", W).attr("role", "img")
      .attr("aria-label", "How bad each disaster is against how much attention it got");
    svg.append("path").attr("d", `M${x(0)},${y(0)} L${x(100)},${y(0)} L${x(100)},${y(100)} Z`).style("fill", css("--div-pos")).style("opacity", 0.07);
    svg.append("path").attr("d", `M${x(0)},${y(0)} L${x(0)},${y(100)} L${x(100)},${y(100)} Z`).style("fill", css("--div-neg")).style("opacity", 0.05);
    for (const v of [0, 25, 50, 75, 100]) {
      svg.append("line").attr("class", "gridline").attr("x1", x(0)).attr("x2", x(100)).attr("y1", y(v)).attr("y2", y(v));
      svg.append("text").attr("x", m.l - 8).attr("y", y(v) + 4).attr("text-anchor", "end").text(v);
      svg.append("text").attr("x", x(v)).attr("y", H - m.b + 18).attr("text-anchor", "middle").text(v);
    }
    svg.append("line").attr("x1", x(0)).attr("y1", y(0)).attr("x2", x(100)).attr("y2", y(100)).style("stroke", css("--axis")).style("stroke-width", 1.5).style("stroke-dasharray", "0");
    svg.append("text").attr("x", x(97)).attr("y", y(5)).attr("text-anchor", "end").attr("class", "zone-label").text("IGNORED");
    svg.append("text").attr("x", x(3)).attr("y", y(93)).attr("class", "zone-label").text("LOTS OF ATTENTION");
    svg.append("text").attr("x", (m.l + W - m.r) / 2).attr("y", H - 4).attr("text-anchor", "middle").text("How bad it is →");
    svg.append("text").attr("transform", `translate(11,${(m.t + H - m.b) / 2}) rotate(-90)`).attr("text-anchor", "middle").text("How much attention →");
    svg.append("g").attr("class", "dots");
    svg.append("g").attr("class", "labels");
  }
  const pts = events.filter((e) => e.att != null).sort((a, b) => b.severity - a.severity);
  svg.select("g.dots").selectAll("circle")
    .data(pts, (d) => d.key)
    .join((enter) => enter.append("circle").attr("r", 0).attr("cx", (d) => x(d.severity) + jitter(d.key)).attr("cy", y(0)))
    .attr("tabindex", 0)
    .attr("role", "button")
    .attr("aria-label", (d) => `${d.label}: how bad ${d.severity}, attention ${d.att}`)
    .style("cursor", "pointer")
    .style("stroke", css("--surface"))
    .style("stroke-width", 2)
    .on("mousemove", (ev, d) => showTip(ev, tipHtml(d)))
    .on("mouseleave", hideTip)
    .on("click", (ev, d) => { hideTip(); openDetails(d); })
    .on("keydown", (ev, d) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openDetails(d); } })
    .style("fill", (d) => color(d.g))
    .transition().duration(500)
    .attr("r", 6)
    .attr("cx", (d) => x(d.severity) + jitter(d.key))
    .attr("cy", (d) => y(d.att));

  const top = pts.filter((e) => e.g > 10).sort((a, b) => b.g - a.g).slice(0, 3);
  svg.select("g.labels").selectAll("text").data(top, (d) => d.key).join("text")
    .attr("class", "label-strong")
    .attr("text-anchor", (d) => (x(d.severity) > W * 0.62 ? "end" : "start"))
    .transition().duration(500)
    .attr("x", (d) => x(d.severity) + (x(d.severity) > W * 0.62 ? -10 : 10))
    .attr("y", (d) => y(d.att) + 4)
    .text((d) => d.label);

  const unknown = events.length - pts.length;
  const note = el.querySelector(".card-sub") || el.appendChild(Object.assign(document.createElement("p"), { className: "card-sub" }));
  note.textContent = unknown ? `${unknown} disaster${unknown > 1 ? "s have" : " has"} no data from the selected sources, so ${unknown > 1 ? "they are" : "it is"} not shown here.` : "";
}

/* ---------------- lists ---------------- */
function listItem(e) {
  const T = info.TYPES[e.type];
  const bits = [T ? T.name : e.typeLabel, `started ${fmtDate(e.start)}`];
  return `<li><button type="button" class="r-btn" data-key="${esc(e.key)}">
      <span class="r-name"><span class="badge ${e.alert}">${e.alert}</span>${esc(e.label)}<span class="r-meta">${esc(bits.join(" · "))}</span></span>
      <span class="r-score"><b>${e.severity} · ${e.att}</b>bad · attention</span></button></li>`;
}

function renderLists(events) {
  const known = events.filter((e) => e.g != null);
  const over = known.filter((e) => e.g > 5).sort((a, b) => b.g - a.g).slice(0, 6);
  const noticed = [...known].sort((a, b) => b.att - a.att).slice(0, 6);
  $("#list-overlooked").innerHTML = over.length ? over.map(listItem).join("") : `<li class="empty">Nothing stands out as ignored with these sources.</li>`;
  $("#list-noticed").innerHTML = noticed.map(listItem).join("") || `<li class="empty">No data.</li>`;
  for (const ol of [$("#list-overlooked"), $("#list-noticed")]) {
    ol.onclick = (ev) => {
      const b = ev.target.closest(".r-btn");
      if (!b) return;
      const e = events.find((x) => x.key === b.dataset.key);
      if (!e) return;
      if (e.lat != null) $("#map").__map?.focus(e.lon, e.lat, 4); // show it on the map too
      openDetails(e);
    };
  }
}

/* ---------------- aid funding ---------------- */
function renderFunding(funding) {
  const el = $("#funding");
  if (!el) return;
  const plans = (funding?.plans || []).filter((p) => p.requirements > 0);
  if (!plans.length) {
    el.innerHTML = `<p class="empty">Aid funding data is not available yet.</p>`;
    return;
  }
  const sortKey = ui.fundSort || "least";
  const list = [...plans]
    .sort((a, b) => (sortKey === "least" ? a.percentFunded - b.percentFunded : b.requirements - a.requirements))
    .filter((p) => sortKey !== "least" || p.requirements >= 50e6)
    .slice(0, 12);
  const W = el.clientWidth || 600;
  const narrow = W < 560;
  const labelW = narrow ? 0 : Math.min(230, W * 0.36);
  const rowH = narrow ? 46 : 30;
  const bar = 12;
  const H = list.length * rowH + 6;
  const x = d3.scaleLinear([0, 100], [labelW, W - 120]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", "Share of requested aid money received per crisis");
  list.forEach((p, i) => {
    const y0 = i * rowH + (narrow ? 22 : 8);
    const name = p.name.replace(/\s*(Humanitarian (Response|Needs and Response) Plan|Flash Appeal|Regional Refugee.*Plan)\s*\d{4}.*$/i, "").trim() || p.name;
    svg.append("text").attr("x", narrow ? 0 : labelW - 10).attr("y", narrow ? y0 - 6 : y0 + bar - 2).attr("text-anchor", narrow ? "start" : "end").attr("class", "label-strong").text(name.length > 34 ? name.slice(0, 33) + "…" : name);
    svg.append("rect").attr("x", x(0)).attr("y", y0).attr("width", x(100) - x(0)).attr("height", bar).attr("rx", 4).style("fill", css("--track"));
    svg.append("path").attr("d", roundBar(x(0), y0, x(Math.min(100, p.percentFunded)) - x(0), bar)).style("fill", css("--accent"));
    svg.append("text").attr("x", x(100) + 8).attr("y", y0 + bar - 2).attr("class", "label-ink2").text(`${Math.round(p.percentFunded)}% of $${d3.format(".2~s")(p.requirements).replace("G", "B")}`);
    svg.append("rect").attr("x", 0).attr("y", y0 - (narrow ? 20 : 6)).attr("width", W).attr("height", rowH).style("fill", "transparent").style("cursor", "pointer")
      .on("mousemove", (ev) => showTip(ev, `<div class="tt-title">${esc(p.name)}</div>${row("Asked for", `$${d3.format(",.0f")(p.requirements)}`)}${row("Received", `$${d3.format(",.0f")(p.funding)}`)}${row("Funded", `${Math.round(p.percentFunded)}%`)}<div class="tt-note">Click to open on the UN's tracking site</div>`))
      .on("mouseleave", hideTip)
      .on("click", () => p.url && window.open(p.url, "_blank", "noopener"));
  });
  el.replaceChildren(svg.node());
}

/* ---------------- controls + render ---------------- */
function controls(rerender) {
  pills($("#att-sources"), Object.entries(ATT).map(([k, s]) => ({ key: k, label: s.label, hint: s.hint, on: ui.sources[k] })), (next) => {
    ui.sources = next;
    rerender();
  });
  pills($("#type-filter"), TYPE_FILTER.map(([k, l]) => ({ key: k, label: l, on: ui.type === k })), (next) => {
    ui.type = Object.keys(next).find((k) => next[k]);
    rerender();
  }, { single: true });
  const fs = $("#fund-sort");
  if (fs) pills(fs, [{ key: "least", label: "Least funded", on: (ui.fundSort || "least") === "least" }, { key: "biggest", label: "Biggest appeals", on: ui.fundSort === "biggest" }], (next) => {
    ui.fundSort = next.least ? "least" : "biggest";
    renderFunding(state.snap.funding);
  }, { single: true });
}

function describeSelection() {
  const on = Object.keys(ATT).filter((k) => ui.sources[k]).map((k) => ATT[k].label.replace(/^(News|World|Social|Major)/, (w) => w.toLowerCase()));
  const txt = on.length === 1 ? `Attention = ${on[0]} only.` : `Attention = average of ${on.slice(0, -1).join(", ")} and ${on.at(-1)}.`;
  $("#att-note").textContent = `${txt} Each source is scored 0–100 on a log scale, so going from 10 to 100 articles counts as much as from 100 to 1,000.`;
}

export function renderSeen(snap) {
  const all = snap.seen.events;
  const rerender = () => {
    const evs = derive(all).filter((e) => ui.type === "all" || e.type === ui.type);
    describeSelection();
    renderMap(evs);
    renderScatter(evs);
    renderLists(evs);
  };
  if (ui.first) {
    // hide type pills that have no events
    const present = new Set(all.map((e) => e.type));
    TYPE_FILTER.splice(0, TYPE_FILTER.length, ...TYPE_FILTER.filter(([k]) => k === "all" || present.has(k)));
    ui.first = false;
  }
  controls(rerender);
  rerender();
  renderFunding(snap.funding);
}

/** Current attention for tiles etc. */
export function topIgnored(snap) {
  return derive(snap.seen.events).filter((e) => e.g != null && e.g > 0).sort((a, b) => b.g - a.g)[0] || null;
}
