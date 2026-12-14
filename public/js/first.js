// FIRST section: how fast the world notices, with switchable reaction sources.
/* global d3 */
import { state, $, css, fmtLag, fmtDate, fmtDateTime, esc, showTip, hideTip, row, keyRow, pills, median, MIN_GROUP } from "./core.js";
import * as info from "./info.js";
import { openDetails } from "./seen.js";

/** Racers in the earthquake race. Shapes are a second cue besides colour. */
export const RACERS = {
  felt: { label: "People who felt it", long: "First “I felt it” report (EMSC)", color: "--s-felt", shape: d3.symbolTriangle },
  social: { label: "Social media", long: "First Bluesky post", color: "--s-social", shape: d3.symbolDiamond },
  market: { label: "Betting markets", long: "Bets moved", color: "--s-market", shape: d3.symbolSquare },
  news: { label: "News websites", long: "First news article", color: "--s-news", shape: d3.symbolCircle },
  wikipedia: { label: "Wikipedia", long: "Wikipedia page created", color: "--s-wiki", shape: d3.symbolCross },
};

/** Sources for "time until first noticed" per disaster type. */
const NOTICE = {
  news: { label: "News articles", field: "newsLagMin", hint: "First article linked by the EU's Europe Media Monitor" },
  gdelt: { label: "World news", field: "gdeltLagMin", hint: "First matching article in GDELT (100+ languages)" },
  outlets: { label: "Major outlets", field: "outletsLagMin", hint: "First headline from 20 international outlets" },
  gnews: { label: "Google News", field: "gnewsLagMin", hint: "Oldest article Google News finds" },
  social: { label: "Social media", field: "socialLagMin", hint: "First Bluesky post" },
  wiki: { label: "Wikipedia page", field: "wikiLagMin", hint: "When the event's Wikipedia page was created" },
};

const ui = { racers: null, notice: "news", showAll: false };
const PLURAL = Object.fromEntries(Object.entries(info.TYPES).map(([k, v]) => [k, v.plural]));

/* ---------------- notice speed by type ---------------- */
function renderNotice(notice) {
  const el = $("#notice");
  if (!notice?.events?.length) return (el.innerHTML = `<p class="empty">Not enough disasters recorded yet.</p>`);
  const src = NOTICE[ui.notice];
  const evs = notice.events.filter((e) => e[src.field] != null);
  const order = ["EQ", "TC", "VO", "WF", "FL", "DR"];
  const types = order
    .map((type) => {
      const l = evs.filter((e) => e.type === type);
      const total = notice.events.filter((e) => e.type === type).length;
      // A "usual" time from a handful of cases is mostly luck.
      return l.length ? { type, list: l, total, med: l.length >= MIN_GROUP ? median(l.map((e) => e[src.field])) : null } : null;
    })
    .filter(Boolean);
  if (!types.length) return (el.innerHTML = `<p class="empty">No data from this source yet. Try another one.</p>`);
  const W = el.clientWidth || 800;
  const narrow = W < 640;
  const labelW = narrow ? 0 : 180;
  const rowH = narrow ? 64 : 50;
  const top = 24;
  const H = top + types.length * rowH + 4;
  const x = d3.scaleLog([1, 30 * 1440], [labelW + 10, W - 16]).clamp(true);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Time until first noticed (${src.label}) for each type of disaster`);
  const ticks = [[1, "1 min"], [10, "10 min"], [60, "1 h"], [360, "6 h"], [1440, "1 day"], [10080, "1 week"], [43200, "1 month"]];
  for (const [v, l] of narrow ? ticks.filter(([v]) => ![10, 360, 43200].includes(v)) : ticks) {
    svg.append("line").attr("class", "gridline").attr("x1", x(v)).attr("x2", x(v)).attr("y1", top - 6).attr("y2", H);
    svg.append("text").attr("x", x(v)).attr("y", 12).attr("text-anchor", "middle").text(l);
  }
  types.forEach((t, i) => {
    const y0 = top + i * rowH;
    const cy = narrow ? y0 + 42 : y0 + rowH / 2;
    const usual = t.med != null ? `usually ${fmtLag(t.med)}` : "not enough data yet";
    if (narrow) {
      const tx = svg.append("text").attr("x", 0).attr("y", y0 + 16).attr("class", "label-strong").text(PLURAL[t.type]);
      tx.append("tspan").attr("class", "label-ink2").attr("dx", 6).style("font-weight", 400).text(usual);
    } else {
      svg.append("text").attr("x", 0).attr("y", cy - 3).attr("class", "label-strong").text(PLURAL[t.type]);
      svg.append("text").attr("x", 0).attr("y", cy + 13).attr("class", "label-ink2").text(`${usual} · ${t.list.length} of ${t.total}`);
    }
    svg.append("line").attr("class", "baseline").attr("x1", x(1)).attr("x2", x(30 * 1440)).attr("y1", cy).attr("y2", cy);
    t.list.forEach((e, k) => {
      const cx = x(Math.max(1, e[src.field]));
      const jy = ((k * 37) % 11) - 5;
      svg.append("circle").attr("cx", cx).attr("cy", cy + jy).attr("r", 5)
        .style("fill", css("--accent")).style("opacity", 0.6).style("stroke", css("--surface")).style("stroke-width", 1.5);
      svg.append("circle").attr("class", "hit").attr("cx", cx).attr("cy", cy + jy).attr("r", 9).attr("tabindex", 0).attr("role", "button")
        .attr("aria-label", `${e.label}: noticed ${fmtLag(e[src.field])} after it started`)
        .on("mousemove", (ev) => showTip(ev, `<div class="tt-title"><span class="badge ${e.alert}">${e.alert}</span>${esc(e.label)}</div>
          ${row("Started", fmtDate(e.start, { month: "short", day: "numeric", year: "numeric" }))}
          ${row(src.label, `${fmtLag(e[src.field])} later`)}
          ${e.newsSource && ui.notice === "news" ? `<div class="tt-note">First by: ${esc(e.newsSource)}</div>` : ""}
          <div class="tt-note">Click for details</div>`))
        .on("mouseleave", hideTip)
        .on("click", () => {
          hideTip();
          const full = state.snap.seen.events.find((s) => s.key === e.key);
          if (full) openDetails(full);
        });
    });
    if (t.med != null) {
      const mx = x(Math.max(1, t.med));
      svg.append("line").attr("x1", mx).attr("x2", mx).attr("y1", cy - 14).attr("y2", cy + 14)
        .style("stroke", css("--ink")).style("stroke-width", 3).style("stroke-linecap", "round");
    }
  });
  el.replaceChildren(svg.node());
}

/* ---------------- earthquake race ---------------- */
function activeRacers(races) {
  const present = Object.keys(RACERS).filter((k) => races.some((r) => r.signals?.[k]));
  if (!ui.racers) ui.racers = Object.fromEntries(present.map((k) => [k, true]));
  return present;
}

function leaderboard(races, on) {
  const out = {};
  for (const k of on) out[k] = { wins: 0, lags: [], present: 0 };
  for (const r of races) {
    const sig = on.filter((k) => r.signals[k]).map((k) => [k, r.signals[k].lagMin]);
    if (!sig.length) continue;
    sig.sort((a, b) => a[1] - b[1]);
    out[sig[0][0]].wins++;
    for (const [k, lag] of sig) { out[k].present++; out[k].lags.push(lag); }
  }
  for (const k of on) out[k].med = median(out[k].lags);
  return out;
}

function renderBoard(races, on) {
  const lb = leaderboard(races, on);
  const max = Math.max(...on.map((k) => lb[k].wins));
  $("#board").innerHTML = on.map((k) => {
    const b = lb[k];
    const s = RACERS[k];
    const win = b.wins === max && max > 0;
    return `<div class="tile ${win ? "winner" : ""}">
      <div class="t-label"><span class="dot" style="background:var(${s.color})"></span>${s.label}${win ? `<span class="crown">Fastest</span>` : ""}</div>
      <div class="t-value">${b.wins} <span class="t-of">of ${races.length} times first</span></div>
      <p class="t-note">${b.present >= MIN_GROUP ? `Usually ${fmtLag(b.med)} after the quake started` : b.present ? "Too few reactions for a usual time yet" : "No reactions recorded"} · reacted to ${b.present} of ${races.length}</p>
    </div>`;
  }).join("");
}

function racerSymbol(k, size) {
  return d3.symbol(RACERS[k].shape, size)();
}

function renderRaces(allRaces, on) {
  const el = $("#races");
  const btn = $("#races-more");
  const races = ui.showAll ? allRaces : allRaces.slice(0, 10);
  btn.hidden = allRaces.length <= 10;
  btn.textContent = ui.showAll ? "Show fewer" : `Show all ${allRaces.length} earthquakes`;
  btn.onclick = () => { ui.showAll = !ui.showAll; renderRaces(allRaces, on); };
  if (!races.length) return (el.innerHTML = `<p class="empty">No big earthquakes in this period.</p>`);

  const W = el.clientWidth || 800;
  const narrow = W < 640;
  const labelW = narrow ? 0 : 260;
  const rowH = narrow ? 50 : 34;
  const top = 26;
  const H = top + races.length * rowH + 6;
  const x = d3.scaleLog([0.5, 7 * 1440], [labelW + 10, W - 14]).clamp(true);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", "For each strong earthquake, how long until each source reacted");
  const ticks = [[1, "1 min"], [5, "5 min"], [15, "15 min"], [60, "1 h"], [360, "6 h"], [1440, "1 day"], [10080, "7 days"]];
  for (const [v, l] of narrow ? ticks.filter(([v]) => v !== 15 && v !== 360) : ticks) {
    svg.append("line").attr("class", "gridline").attr("x1", x(v)).attr("x2", x(v)).attr("y1", top - 6).attr("y2", H);
    svg.append("text").attr("x", x(v)).attr("y", 12).attr("text-anchor", "middle").text(l);
  }
  races.forEach((d, i) => {
    const g = svg.append("g").attr("class", "race-row").attr("transform", `translate(0,${top + i * rowH})`)
      .attr("tabindex", 0).attr("role", "button").attr("aria-label", `${d.title}. Open details`)
      .style("cursor", "pointer")
      .on("click", () => { hideTip(); openQuake(d, on); })
      .on("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openQuake(d, on); } });
    g.append("rect").attr("class", "row-bg").attr("width", W).attr("height", rowH).attr("rx", 6).style("fill", "transparent");
    const cy = narrow ? 36 : rowH / 2;
    const place = d.place.replace(/^\d+ km [NSEW]+ of /, "");
    const t = g.append("text").attr("x", 4).attr("y", narrow ? 15 : rowH / 2 + 4).attr("class", "label-strong")
      .text(`M${d.mag.toFixed(1)} ${place.length > 28 ? place.slice(0, 27) + "…" : place}`);
    t.append("tspan").attr("class", "label-ink2").attr("dx", 6).style("font-weight", 400).text(fmtDate(d.time));
    const sig = on.filter((k) => d.signals[k]).map((k) => [k, d.signals[k]]).sort((a, b) => b[1].lagMin - a[1].lagMin);
    if (sig.length) {
      g.append("line").attr("class", "baseline").attr("x1", x(0.5)).attr("x2", x(Math.max(0.5, sig[0][1].lagMin))).attr("y1", cy).attr("y2", cy);
    }
    const winner = sig.length ? sig[sig.length - 1][0] : null;
    for (const [k, s] of sig) {
      const cx = x(Math.max(0.5, s.lagMin));
      const isWin = k === winner;
      g.append("path").attr("d", racerSymbol(k, isWin ? 150 : 70)).attr("transform", `translate(${cx},${cy})`)
        .style("fill", css(RACERS[k].color)).style("stroke", css("--surface")).style("stroke-width", 1.5);
      g.append("circle").attr("class", "hit").attr("cx", cx).attr("cy", cy).attr("r", 11)
        .on("mousemove", (ev) => showTip(ev, raceTip(d, k, on)))
        .on("mouseleave", hideTip);
    }
  });
  el.replaceChildren(svg.node());
}

function raceTip(d, k, on) {
  const s = d.signals[k];
  const others = on.filter((kk) => d.signals[kk]).sort((a, b) => d.signals[a].lagMin - d.signals[b].lagMin)
    .map((kk) => keyRow(RACERS[kk].color, RACERS[kk].label, fmtLag(d.signals[kk].lagMin))).join("");
  return `<div class="tt-title">${esc(d.title)}</div>
    ${row("Quake started", fmtDateTime(d.time))}
    ${others}
    <div class="tt-note">${esc(RACERS[k].long)}: ${esc(s.detail || "")}</div>
    <div class="tt-note">Click the row for details</div>`;
}

function openQuake(d, on) {
  info.openQuake(d, {
    sources: Object.fromEntries(on.map((k) => [k, true])),
    labels: Object.fromEntries(Object.entries(RACERS).map(([k, v]) => [k, v.label])),
    colors: Object.fromEntries(Object.entries(RACERS).map(([k, v]) => [k, v.color])),
    fmtLag,
  });
}

export function renderFirst(snap) {
  const races = snap.first?.races || [];
  const present = activeRacers(races);
  const draw = () => {
    const on = present.filter((k) => ui.racers[k]);
    renderBoard(races, on);
    renderRaces(races, on);
    $("#race-legend").innerHTML = on.map((k) => `<span class="key"><svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true"><path d="${racerSymbol(k, 60)}" fill="var(${RACERS[k].color})"/></svg>${RACERS[k].long}</span>`).join("") + `<span class="key muted">Bigger mark = first</span>`;
  };
  pills($("#racers"), present.map((k) => ({ key: k, label: RACERS[k].label, color: RACERS[k].color, on: ui.racers[k] })), (next) => {
    ui.racers = next;
    draw();
  });
  const noticeSrc = Object.keys(NOTICE).filter((k) => (snap.notice?.events || []).some((e) => e[NOTICE[k].field] != null));
  if (!noticeSrc.includes(ui.notice)) ui.notice = noticeSrc[0] || "news";
  pills($("#notice-src"), noticeSrc.map((k) => ({ key: k, label: NOTICE[k].label, hint: NOTICE[k].hint, on: ui.notice === k })), (next) => {
    ui.notice = Object.keys(next).find((k) => next[k]);
    renderNotice(snap.notice);
  }, { single: true });
  renderNotice(snap.notice);
  draw();
}

/** For the hero tile. */
export function fastest(snap) {
  const races = snap.first?.races || [];
  const present = Object.keys(RACERS).filter((k) => races.some((r) => r.signals?.[k]));
  if (!present.length) return null;
  const lb = leaderboard(races, present);
  const k = present.sort((a, b) => lb[b].wins - lb[a].wins)[0];
  return { key: k, label: RACERS[k].label, wins: lb[k].wins, races: races.length, med: lb[k].med };
}
