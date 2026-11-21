/* Overlook front end. Plain ES module; d3 + topojson are loaded globally. */
/* global d3, topojson */

const SOURCES = {
  news: { label: "News", varName: "--s-news", long: "First news article" },
  wikipedia: { label: "Wikipedia", varName: "--s-wiki", long: "First Wikipedia article" },
  market: { label: "Betting market", varName: "--s-market", long: "First real market move" },
};

const state = { snap: null, world: null, fromFallback: false };
const $ = (sel) => document.querySelector(sel);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---------- formatting ---------- */
const nf = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const fmtN = (n) => (n == null ? "–" : n < 1000 ? String(Math.round(n)) : nf.format(n));
const fmtPct = (p) => {
  if (p == null || Number.isNaN(p)) return "–";
  if (p === 0) return "0%";
  if (p < 0.001) return "<0.1%";
  if (p < 0.095) return `${(p * 100).toFixed(1)}%`;
  return `${Math.round(p * 100)}%`;
};
function fmtLag(min) {
  if (min == null) return "–";
  if (min < 1) return "<1 min";
  if (min < 60) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 24) return h < 10 ? `${Math.floor(h)} h ${Math.round(min % 60)} min` : `${Math.round(h)} h`;
  const d = h / 24;
  return d < 10 ? `${d.toFixed(1)} days` : `${Math.round(d)} days`;
}
const fmtDate = (ts, opts = { month: "short", day: "numeric" }) => new Date(ts).toLocaleDateString("en", opts);
const fmtDateTime = (ts) =>
  new Date(ts).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }) + " UTC";
function ago(ts) {
  const m = (Date.now() - ts) / 60000;
  if (m < 2) return "just now";
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ---------- tooltip ---------- */
const tip = $("#tooltip");
function showTip(event, html) {
  tip.innerHTML = html;
  tip.hidden = false;
  const pad = 14;
  const { innerWidth: W, innerHeight: H } = window;
  const r = tip.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + r.width > W - 8) x = event.clientX - r.width - pad;
  if (y + r.height > H - 8) y = event.clientY - r.height - pad;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}
const hideTip = () => (tip.hidden = true);
const row = (k, v) => `<div class="tt-row"><span>${k}</span><b>${v}</b></div>`;
const keyRow = (varName, k, v) => `<div class="tt-row"><span class="tt-key"><i style="background:var(${varName})"></i>${k}</span><b>${v}</b></div>`;

/* ---------- data ---------- */
async function load() {
  try {
    const r = await fetch("/api/snapshot", { cache: "no-cache" });
    if (r.ok) return { snap: await r.json(), fallback: false };
  } catch {}
  const r = await fetch("data/snapshot.json");
  return { snap: await r.json(), fallback: true };
}

/* ---------- hero tiles ---------- */
function renderTiles(snap) {
  const top = snap.seen.events.find((e) => e.gap != null);
  const lb = snap.first.leaderboard;
  const fastest = lb && Object.entries(lb.sources).sort((a, b) => b[1].wins - a[1].wins)[0];
  const t = snap.right.scorecard.totals;
  const leader = t && t.n ? (t.modelBrier < t.crowdBrier ? "History" : "The crowd") : null;
  $("#tiles").innerHTML = [
    top
      ? `<a class="tile" href="#seen"><div class="t-label">Most overlooked now</div>
         <div class="t-value">${esc(top.label)}</div>
         <p class="t-note">Severity ${top.severity} of 100, attention ${top.attention}. ${top.news ? `${fmtN(top.news.count)} news articles` : ""}${top.wiki ? `, ${fmtN(top.wiki.views)} Wikipedia readers` : ", no Wikipedia article"}.</p></a>`
      : `<div class="tile"><div class="t-label">Most overlooked now</div><p class="t-note">No current events.</p></div>`,
    fastest
      ? `<a class="tile" href="#first"><div class="t-label">Noticed first</div>
         <div class="t-value">${SOURCES[fastest[0]].label}</div>
         <p class="t-note">First in ${fastest[1].wins} of ${lb.races} strong earthquakes, typically ${fmtLag(fastest[1].medianLagMin)} after the ground moved.</p></a>`
      : "",
    leader
      ? `<a class="tile" href="#right"><div class="t-label">Better at predicting</div>
         <div class="t-value">${leader}</div>
         <p class="t-note">Over ${t.n} resolved weekly earthquake bets: history ${t.modelBrier.toFixed(3)} vs crowd ${t.crowdBrier.toFixed(3)} (Brier, lower is better).</p></a>`
      : "",
  ].join("");
}

/* ---------- SEEN ---------- */
function gapColor() {
  return d3
    .scaleLinear()
    .domain([-40, 0, 40])
    .range([css("--div-neg"), css("--div-mid"), css("--div-pos")])
    .interpolate(d3.interpolateLab)
    .clamp(true);
}
const radius = (sev) => 3.5 + Math.sqrt(Math.max(sev, 1)) * 1.05;

function eventTip(e) {
  const gapTxt = e.gap == null ? "unknown" : e.gap > 0 ? `+${e.gap} (overlooked)` : `${e.gap} (well covered)`;
  return `<div class="tt-title"><span class="badge ${e.alert}">${e.alert}</span>${esc(e.label)}</div>
    ${row("Started", fmtDate(e.start, { month: "short", day: "numeric", year: "numeric" }))}
    ${row("Severity", `${e.severity} / 100`)}
    ${row("Attention", e.attention == null ? "no coverage data" : `${e.attention} / 100`)}
    ${row("Gap", gapTxt)}
    ${e.people ? row("People in strong shaking", fmtN(e.people)) : ""}
    ${row("News articles", e.news && !e.news.missing ? fmtN(e.news.count) : "no record")}
    ${row("Wikipedia readers", e.wiki ? fmtN(e.wiki.views) : "no article")}
    <div class="tt-note">${esc(e.severityText)}</div>`;
}

function renderMap(events) {
  const el = $("#map");
  const W = el.clientWidth || 600;
  const H = Math.round(W * 0.52);
  const proj = d3.geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" });
  const path = d3.geoPath(proj);
  const color = gapColor();
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", "World map of current disasters, sized by severity and coloured by attention gap");
  svg.append("path").attr("class", "sphere").attr("d", path({ type: "Sphere" }));
  if (state.world) {
    svg.append("path").attr("class", "land").attr("d", path(topojson.feature(state.world, state.world.objects.countries)));
  }
  const pts = events.filter((e) => e.lat != null && e.lon != null).sort((a, b) => b.severity - a.severity);
  const g = svg.append("g");
  g.selectAll("circle.ev")
    .data(pts)
    .join("circle")
    .attr("class", "ev")
    .attr("cx", (d) => proj([d.lon, d.lat])[0])
    .attr("cy", (d) => proj([d.lon, d.lat])[1])
    .attr("r", (d) => radius(d.severity))
    .style("fill", (d) => (d.gap == null ? "transparent" : color(d.gap)))
    .style("stroke", (d) => (d.gap == null ? css("--unknown") : css("--surface")))
    .style("stroke-width", 2)
    .style("cursor", "pointer")
    .on("mousemove", (ev, d) => showTip(ev, eventTip(d)))
    .on("mouseleave", hideTip)
    .on("click", (ev, d) => d.report && window.open(d.report, "_blank", "noopener"));
  el.replaceChildren(svg.node());

  $("#gap-legend").innerHTML = `
    <span class="key">Well covered</span>
    <span class="ramp" style="background:linear-gradient(90deg,${css("--div-neg")},${css("--div-mid")},${css("--div-pos")})"></span>
    <span class="key">Overlooked</span>
    <span class="key"><span class="hollow"></span>No coverage data</span>`;
}

function renderScatter(events) {
  const el = $("#scatter");
  const W = el.clientWidth || 480;
  const H = Math.min(380, Math.max(280, W * 0.72));
  const m = { t: 12, r: 14, b: 40, l: 40 };
  const x = d3.scaleLinear([0, 100], [m.l, W - m.r]);
  const y = d3.scaleLinear([0, 100], [H - m.b, m.t]);
  const color = gapColor();
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", "Scatter plot of severity against attention for current disasters");

  // overlooked zone (below diagonal) as a faint wash
  svg.append("path")
    .attr("d", `M${x(0)},${y(0)} L${x(100)},${y(0)} L${x(100)},${y(100)} Z`)
    .style("fill", css("--div-pos")).style("opacity", 0.07);
  for (const v of [0, 25, 50, 75, 100]) {
    svg.append("line").attr("class", "gridline").attr("x1", x(0)).attr("x2", x(100)).attr("y1", y(v)).attr("y2", y(v));
    svg.append("text").attr("x", m.l - 8).attr("y", y(v) + 4).attr("text-anchor", "end").text(v);
    svg.append("text").attr("x", x(v)).attr("y", H - m.b + 18).attr("text-anchor", "middle").text(v);
  }
  svg.append("line").attr("class", "baseline").attr("x1", x(0)).attr("x2", x(100)).attr("y1", y(0)).attr("y2", y(0));
  svg.append("line").attr("x1", x(0)).attr("y1", y(0)).attr("x2", x(100)).attr("y2", y(100))
    .style("stroke", css("--axis")).style("stroke-width", 1.5);
  svg.append("text").attr("x", x(98)).attr("y", y(6)).attr("text-anchor", "end").attr("class", "label-ink2").text("Overlooked zone");
  svg.append("text").attr("x", x(3)).attr("y", y(94)).attr("class", "label-ink2").text("More attention than severity");
  svg.append("text").attr("x", (m.l + W - m.r) / 2).attr("y", H - 4).attr("text-anchor", "middle").text("Severity →");
  svg.append("text").attr("transform", `translate(11,${(m.t + H - m.b) / 2}) rotate(-90)`).attr("text-anchor", "middle").text("Attention →");

  const pts = events.filter((e) => e.attention != null).sort((a, b) => b.severity - a.severity);
  svg.append("g").selectAll("circle")
    .data(pts)
    .join("circle")
    .attr("cx", (d) => x(d.severity))
    .attr("cy", (d) => y(d.attention))
    .attr("r", 6)
    .style("fill", (d) => color(d.gap))
    .style("stroke", css("--surface"))
    .style("stroke-width", 2)
    .style("cursor", "pointer")
    .on("mousemove", (ev, d) => showTip(ev, eventTip(d)))
    .on("mouseleave", hideTip);

  // direct-label only the three most overlooked
  const top = [...pts].filter((e) => e.gap > 10).sort((a, b) => b.gap - a.gap).slice(0, 3);
  svg.append("g").selectAll("text")
    .data(top)
    .join("text")
    .attr("class", "label-strong")
    .attr("x", (d) => x(d.severity) + (x(d.severity) > W * 0.7 ? -10 : 10))
    .attr("y", (d) => y(d.attention) + 4)
    .attr("text-anchor", (d) => (x(d.severity) > W * 0.7 ? "end" : "start"))
    .text((d) => d.label);

  const unknown = events.length - pts.length;
  const note = unknown ? `<p class="card-sub">${unknown} events have no coverage record and are left out here.</p>` : "";
  el.replaceChildren(svg.node());
  el.insertAdjacentHTML("beforeend", note);
}

function listItem(e) {
  const meta = [
    e.typeLabel,
    fmtDate(e.start),
    e.news && !e.news.missing ? `${fmtN(e.news.count)} articles` : "no news record",
    e.wiki ? `${fmtN(e.wiki.views)} Wikipedia readers` : "no Wikipedia article",
  ].join(" · ");
  const link = e.report ? `<a href="${esc(e.report)}" target="_blank" rel="noopener">${esc(e.label)}</a>` : esc(e.label);
  return `<li><span class="r-name"><span class="badge ${e.alert}">${e.alert}</span>${link}<span class="r-meta">${esc(meta)}</span></span>
    <span class="r-score"><b>${e.gap > 0 ? "+" : ""}${e.gap}</b>gap</span></li>`;
}

function renderLists(events) {
  const known = events.filter((e) => e.gap != null);
  const over = known.filter((e) => e.gap > 5).sort((a, b) => b.gap - a.gap).slice(0, 6);
  const noticed = [...known].sort((a, b) => b.attention - a.attention).slice(0, 6);
  $("#list-overlooked").innerHTML = over.length ? over.map(listItem).join("") : `<li class="empty">Nothing stands out as overlooked right now.</li>`;
  $("#list-noticed").innerHTML = noticed.map(listItem).join("") || `<li class="empty">No data.</li>`;
}

/* ---------- FIRST ---------- */
function renderBoard(lb) {
  if (!lb) return;
  const max = Math.max(...Object.values(lb.sources).map((s) => s.wins));
  $("#board").innerHTML = Object.entries(SOURCES)
    .map(([k, s]) => {
      const b = lb.sources[k];
      const win = b.wins === max && max > 0;
      return `<div class="tile ${win ? "winner" : ""}">
        <div class="t-label"><span class="dot" style="background:var(${s.varName})"></span>${s.label}${win ? `<span class="crown">Fastest</span>` : ""}</div>
        <div class="t-value">${b.wins} <span style="font-size:16px;color:var(--muted);font-weight:500">of ${lb.races} won</span></div>
        <p class="t-note">Typical delay ${fmtLag(b.medianLagMin)} · reacted to ${b.present} of ${lb.races} quakes</p>
      </div>`;
    })
    .join("");
  $("#race-legend").innerHTML =
    Object.values(SOURCES).map((s) => `<span class="key"><span class="dot" style="background:var(${s.varName})"></span>${s.long}</span>`).join("") +
    `<span class="key">Larger dot = winner</span>`;
}

function renderRaces(races) {
  const el = $("#races");
  if (!races.length) return el.replaceChildren(Object.assign(document.createElement("p"), { className: "empty", textContent: "No strong earthquakes in the window." }));
  const W = el.clientWidth || 800;
  const narrow = W < 640;
  const labelW = narrow ? 0 : 250;
  const rowH = narrow ? 46 : 32;
  const top = 26;
  const H = top + races.length * rowH + 6;
  const x = d3.scaleLog([0.5, 7 * 1440], [labelW + 10, W - 12]).clamp(true);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", "For each strong earthquake, how long until news, Wikipedia and betting markets reacted");

  const ticks = [[1, "1 min"], [5, "5 min"], [15, "15 min"], [60, "1 h"], [360, "6 h"], [1440, "1 day"], [10080, "7 days"]];
  for (const [v, l] of narrow ? ticks.filter(([v]) => v !== 15 && v !== 360) : ticks) {
    svg.append("line").attr("class", "gridline").attr("x1", x(v)).attr("x2", x(v)).attr("y1", top - 6).attr("y2", H);
    svg.append("text").attr("x", x(v)).attr("y", 12).attr("text-anchor", "middle").text(l);
  }
  const rows = svg.append("g").selectAll("g").data(races).join("g")
    .attr("class", "race-row")
    .attr("transform", (d, i) => `translate(0,${top + i * rowH})`);
  rows.append("rect").attr("class", "row-bg").attr("x", 0).attr("y", 0).attr("width", W).attr("height", rowH).style("fill", "transparent");
  const cy = narrow ? 32 : rowH / 2;
  rows.append("text")
    .attr("x", 0)
    .attr("y", narrow ? 14 : rowH / 2 + 4)
    .attr("class", "label-strong")
    .text((d) => `M${d.mag.toFixed(1)} ${shortPlace(d)}`)
    .append("tspan").attr("class", "label-ink2").attr("dx", 6).style("font-weight", 400).text((d) => fmtDate(d.time));
  rows.append("line").attr("class", "baseline")
    .attr("x1", x(0.5)).attr("x2", (d) => x(Math.max(0.5, ...Object.values(d.signals).map((s) => s.lagMin))))
    .attr("y1", cy).attr("y2", cy);

  const offsets = { market: -4, news: 0, wikipedia: 4 };
  rows.each(function (d) {
    const g = d3.select(this);
    const sig = Object.entries(d.signals).sort((a, b) => (a[0] === d.winner) - (b[0] === d.winner));
    for (const [k, s] of sig) {
      const cx = x(Math.max(0.5, s.lagMin));
      const isWin = k === d.winner;
      g.append("circle").attr("cx", cx).attr("cy", cy + offsets[k]).attr("r", isWin ? 6.5 : 4.5)
        .style("fill", css(SOURCES[k].varName)).style("stroke", css("--surface")).style("stroke-width", 2);
      g.append("circle").attr("class", "hit").attr("cx", cx).attr("cy", cy).attr("r", 11)
        .on("mousemove", (ev) => showTip(ev, raceTip(d, k)))
        .on("mouseleave", hideTip)
        .on("click", () => s.link && window.open(s.link, "_blank", "noopener"));
    }
  });
  el.replaceChildren(svg.node());
}
const shortPlace = (d) => {
  const p = d.place.replace(/^\d+ km [NSEW]+ of /, "");
  return p.length > 30 ? p.slice(0, 29) + "…" : p;
};
function raceTip(d, k) {
  const s = d.signals[k];
  const others = Object.entries(d.signals).sort((a, b) => a[1].lagMin - b[1].lagMin)
    .map(([kk, ss]) => keyRow(SOURCES[kk].varName, SOURCES[kk].label, fmtLag(ss.lagMin))).join("");
  return `<div class="tt-title">${esc(d.title)}</div>
    ${row("Quake at", fmtDateTime(d.time))}
    ${others}
    <div class="tt-note">${esc(SOURCES[k].long)}: ${esc(s.detail || "")}</div>`;
}

/* ---------- RIGHT ---------- */
function renderScoreline(totals) {
  const el = $("#scoreline");
  const data = totals?.series || [];
  if (data.length < 2) return el.replaceChildren(Object.assign(document.createElement("p"), { className: "empty", textContent: "Not enough resolved markets yet." }));
  const W = el.clientWidth || 640;
  const H = 260;
  const m = { t: 14, r: 96, b: 28, l: 44 };
  const x = d3.scaleTime(d3.extent(data, (d) => d.end), [m.l, W - m.r]);
  const lo = d3.min(data, (d) => Math.min(d.crowd, d.model));
  const hi = d3.max(data, (d) => Math.max(d.crowd, d.model));
  const y = d3.scaleLinear([Math.max(0, lo - 0.05), hi + 0.05], [H - m.b, m.t]).nice();
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", "Running average Brier score of the betting crowd and of history");
  for (const v of y.ticks(4)) {
    svg.append("line").attr("class", "gridline").attr("x1", m.l).attr("x2", W - m.r).attr("y1", y(v)).attr("y2", y(v));
    svg.append("text").attr("x", m.l - 8).attr("y", y(v) + 4).attr("text-anchor", "end").text(v.toFixed(2));
  }
  for (const v of x.ticks(Math.max(2, Math.floor(W / 140)))) {
    svg.append("text").attr("x", x(v)).attr("y", H - 8).attr("text-anchor", "middle").text(d3.timeFormat("%b %-d")(v));
  }
  const series = [
    { key: "crowd", label: "Crowd", varName: "--s-crowd" },
    { key: "model", label: "History", varName: "--s-model" },
  ];
  const ends = series.map((s) => ({ ...s, y: y(data[data.length - 1][s.key]), v: data[data.length - 1][s.key] }));
  if (Math.abs(ends[0].y - ends[1].y) < 14) {
    const mid = (ends[0].y + ends[1].y) / 2;
    const up = ends[0].y <= ends[1].y ? 0 : 1;
    ends[up].y = mid - 8;
    ends[1 - up].y = mid + 8;
  }
  for (const s of series) {
    svg.append("path").datum(data)
      .attr("d", d3.line().x((d) => x(d.end)).y((d) => y(d[s.key])))
      .style("fill", "none").style("stroke", css(s.varName)).style("stroke-width", 2)
      .style("stroke-linejoin", "round").style("stroke-linecap", "round");
    const last = data[data.length - 1];
    svg.append("circle").attr("cx", x(last.end)).attr("cy", y(last[s.key])).attr("r", 4)
      .style("fill", css(s.varName)).style("stroke", css("--surface")).style("stroke-width", 2);
  }
  for (const e of ends) {
    svg.append("text").attr("x", W - m.r + 10).attr("y", e.y + 4).attr("class", "label-strong").text(`${e.label} ${e.v.toFixed(3)}`);
  }
  // crosshair
  const cross = svg.append("line").attr("class", "baseline").attr("y1", m.t).attr("y2", H - m.b).style("opacity", 0);
  svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b).style("fill", "transparent")
    .on("mousemove", (ev) => {
      const [px] = d3.pointer(ev);
      const t = x.invert(px);
      const i = Math.min(data.length - 1, Math.max(0, d3.bisector((d) => d.end).center(data, t)));
      const d = data[i];
      cross.attr("x1", x(d.end)).attr("x2", x(d.end)).style("opacity", 1);
      showTip(ev, `<div class="tt-title">After ${i + 1} markets (to ${fmtDate(d.end)})</div>
        ${keyRow("--s-crowd", "Crowd", d.crowd.toFixed(3))}${keyRow("--s-model", "History", d.model.toFixed(3))}
        <div class="tt-note">Lower is better.</div>`);
    })
    .on("mouseleave", () => { cross.style("opacity", 0); hideTip(); });
  el.replaceChildren(svg.node());
  $("#score-legend").innerHTML = series.map((s) => `<span class="key"><span class="dot" style="background:var(${s.varName})"></span>${s.label}</span>`).join("");
}

function renderVerdict(sc) {
  const t = sc.totals;
  if (!t || !t.n) return ($("#verdict").innerHTML = `<p class="empty">No resolved markets yet.</p>`);
  const histBetter = t.modelBrier < t.crowdBrier;
  const diff = Math.abs(t.modelBrier - t.crowdBrier);
  const recent = sc.markets.slice(0, 8);
  const recentHist = recent.filter((m) => m.modelBrier < m.crowdBrier).length;
  $("#verdict").innerHTML = `
    <h3>The verdict so far</h3>
    <div class="big">${histBetter ? "History" : "The crowd"} is ahead</div>
    <div class="split">
      <div><span><i class="dot" style="background:var(--s-crowd);width:8px;height:8px;border-radius:50%;display:inline-block"></i>Crowd</span><b>${t.crowdBrier.toFixed(3)}</b><span>better in ${t.crowdWins} weeks</span></div>
      <div><span><i class="dot" style="background:var(--s-model);width:8px;height:8px;border-radius:50%;display:inline-block"></i>History</span><b>${t.modelBrier.toFixed(3)}</b><span>better in ${t.modelWins} weeks</span></div>
    </div>
    <p>Across ${t.n} weekly earthquake markets, ${histBetter ? "simply counting past weeks" : "the bettors"} beat ${histBetter ? "the bettors" : "simple history"} by ${diff.toFixed(3)} Brier points.
    ${diff < 0.03 ? "That is close: the crowd is roughly as good as the base rate, not better." : ""}</p>
    <p>Last 8 weeks: history closer ${recentHist} times, crowd ${recent.length - recentHist}.</p>`;
}

function renderMarkets(live) {
  const box = $("#markets");
  if (!live.length) return (box.innerHTML = `<p class="empty">No open earthquake markets right now.</p>`);
  box.innerHTML = "";
  for (const mk of live) {
    const card = document.createElement("div");
    card.className = "card market";
    const binary = mk.kind.startsWith("binary");
    const ends = `Closes ${fmtDate(mk.end, { month: "short", day: "numeric", year: "numeric" })}`;
    card.innerHTML = `<h4><a href="${esc(mk.url)}" target="_blank" rel="noopener">${esc(mk.title)}</a></h4>
      <p class="m-note">${esc(ends)} · ${esc(mk.note)}</p>`;
    const chart = document.createElement("div");
    chart.className = "chart";
    card.appendChild(chart);
    const call = document.createElement("p");
    call.className = "m-call";
    card.appendChild(call);
    box.appendChild(card);
    drawBuckets(chart, mk, binary);
    call.textContent = disagreement(mk, binary);
  }
}

function disagreement(mk, binary) {
  if (binary) {
    const { crowd, model } = mk.buckets[0];
    if (crowd > model * 2 && crowd > 0.005) return `The crowd prices this ${model > 0 ? `${Math.round(crowd / Math.max(model, 1e-4))}×` : "far"} higher than history suggests.`;
    return "Crowd and history broadly agree.";
  }
  const d = mk.buckets.map((b) => ({ ...b, diff: b.crowd - b.model })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
  if (!d || Math.abs(d.diff) < 0.05) return "Crowd and history broadly agree.";
  return `Biggest disagreement: "${d.label}" — crowd ${fmtPct(d.crowd)}, history ${fmtPct(d.model)}.`;
}

function drawBuckets(el, mk, binary) {
  const W = el.clientWidth || 320;
  const rows = binary
    ? [{ label: "Yes", crowd: mk.buckets[0].crowd, model: mk.buckets[0].model }]
    : mk.buckets;
  const labelW = 64;
  const bar = 9;
  const gap = 2;
  const rowH = bar * 2 + gap + 10;
  const H = rows.length * rowH + 4;
  const valueW = 46;
  const x = d3.scaleLinear([0, 1], [labelW, W - valueW]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Crowd vs history probabilities for ${mk.title}`);
  svg.append("line").attr("class", "baseline").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", H);
  const roundBar = (x0, y0, w, h) => {
    const r = Math.min(4, w, h / 2);
    if (w <= 0.5) return "";
    return `M${x0},${y0} H${x0 + w - r} Q${x0 + w},${y0} ${x0 + w},${y0 + r} V${y0 + h - r} Q${x0 + w},${y0 + h} ${x0 + w - r},${y0 + h} H${x0} Z`;
  };
  rows.forEach((r, i) => {
    const y0 = i * rowH + 4;
    const lab = binary ? "Chance" : String(r.label).replace(/^more than (\d+)$/i, (m, n) => `${+n + 1}+`);
    svg.append("text").attr("x", labelW - 10).attr("y", y0 + bar + 4).attr("text-anchor", "end").attr("class", "label-ink2").text(lab);
    [["crowd", "--s-crowd"], ["model", "--s-model"]].forEach(([k, v], j) => {
      const yy = y0 + j * (bar + gap);
      const w = x(r[k]) - x(0);
      svg.append("path").attr("d", roundBar(x(0), yy, w, bar)).style("fill", css(v));
      svg.append("text").attr("x", x(0) + Math.max(w, 0) + 6).attr("y", yy + bar - 1).text(fmtPct(r[k]));
      svg.append("rect").attr("x", x(0)).attr("y", yy - 1).attr("width", x(1) - x(0)).attr("height", bar + 2).style("fill", "transparent")
        .on("mousemove", (ev) => showTip(ev, `<div class="tt-title">${esc(binary ? mk.title : `Outcome "${r.label}"`)}</div>
          ${keyRow("--s-crowd", "Crowd", fmtPct(r.crowd))}${keyRow("--s-model", "History", fmtPct(r.model))}`))
        .on("mouseleave", hideTip);
    });
  });
  el.replaceChildren(svg.node());
  if (!el.nextElementSibling?.classList.contains("legend")) {
    el.insertAdjacentHTML("afterend", `<div class="legend"><span class="key"><span class="dot" style="background:var(--s-crowd)"></span>Crowd (Polymarket)</span><span class="key"><span class="dot" style="background:var(--s-model)"></span>History says</span></div>`);
  }
}

function renderTable(markets) {
  const tb = $("#score-table tbody");
  tb.innerHTML = markets
    .map((m) => {
      const crowdP = m.crowd[m.outcome];
      const modelP = m.model[m.outcome];
      const closer = m.modelBrier < m.crowdBrier ? "History" : m.crowdBrier < m.modelBrier ? "Crowd" : "Tie";
      return `<tr><td>${fmtDate(m.start)}–${fmtDate(m.end - 1)}</td>
        <td><a href="${esc(m.url)}" target="_blank" rel="noopener">M${m.minmag}+ count</a></td>
        <td>${m.actual} quakes ("${esc(m.outcomeLabel)}")</td>
        <td class="n">${fmtPct(crowdP)}</td><td class="n">${fmtPct(modelP)}</td><td>${closer}</td></tr>`;
    })
    .join("");
}

/* ---------- orchestration ---------- */
function renderAll() {
  const s = state.snap;
  if (!s) return;
  renderTiles(s);
  renderMap(s.seen.events);
  renderScatter(s.seen.events);
  renderLists(s.seen.events);
  renderBoard(s.first.leaderboard);
  renderRaces(s.first.races || []);
  renderScoreline(s.right.scorecard.totals);
  renderVerdict(s.right.scorecard);
  renderMarkets(s.right.live || []);
  renderTable(s.right.scorecard.markets || []);
  $("#updated").textContent = `Updated ${ago(s.generatedAt)}${state.fromFallback ? " · bundled copy" : ""}`;
}

async function main() {
  try {
    const [{ snap, fallback }, world] = await Promise.all([
      load(),
      fetch("https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json").then((r) => r.json()).catch(() => null),
    ]);
    state.snap = snap;
    state.fromFallback = fallback;
    state.world = world;
    renderAll();
  } catch (err) {
    console.error(err);
    $("#updated").textContent = "Could not load data";
  }
  let t;
  let lastW = window.innerWidth;
  window.addEventListener("resize", () => {
    if (Math.abs(window.innerWidth - lastW) < 20) return;
    lastW = window.innerWidth;
    clearTimeout(t);
    t = setTimeout(renderAll, 150);
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderAll);
  setInterval(() => state.snap && ($("#updated").textContent = `Updated ${ago(state.snap.generatedAt)}${state.fromFallback ? " · bundled copy" : ""}`), 60000);
}
main();
