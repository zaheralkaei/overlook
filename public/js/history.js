// HISTORY section: one month at a glance, and attention week by week.
// Reads /api/history (the collector's rollup of daily summaries). Disasters
// are scored with the same code as the live "Ignored" view, over each
// disaster's first 3 days with every source, so months and weeks compare fairly.
/* global d3 */
import { state, $, css, fmtLag, fmtDate, esc, showTip, hideTip, row, keyRow, pills, median, MIN_GROUP } from "./core.js";
import * as info from "./info.js";
import { ATT, attention, openDetails } from "./seen.js";

const ALL = Object.fromEntries(Object.keys(ATT).map((k) => [k, true]));
const score = (e) => attention(e, ALL, "first3d");

/** Who noticed each disaster, in the order of the "How fast" chart. */
const NOTICE = [
  ["news", "News articles", "newsLagMin"],
  ["gdelt", "World news", "gdeltLagMin"],
  ["outlets", "Major outlets", "outletsLagMin"],
  ["gnews", "Google News", "gnewsLagMin"],
  ["social", "Social media", "socialLagMin"],
  ["wiki", "Wikipedia page", "wikiLagMin"],
];
const RACE_NAMES = { news: "News websites", felt: "People who felt it", social: "Social media", market: "Betting markets", wikipedia: "Wikipedia" };

const GROUPS = {
  type: { label: "Type of disaster", of: (e) => e.type, name: (k) => info.TYPES[k]?.name || k },
  region: { label: "Region", of: (e) => e.region || "At sea", name: (k) => k },
};
const COLORS = ["--s-news", "--s-market", "--s-social", "--s-felt", "--s-wiki", "--s-crowd", "--s-model"];

const ui = { month: null, group: "type" };
const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
const monthName = (k) => new Date(`${k}-15T00:00:00Z`).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" });

export async function loadHistory() {
  try {
    const r = await fetch("/api/history", { cache: "no-cache" });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** History records, with live events (richer: headlines, links) where we still have them. */
function disasters(h) {
  const live = new Map((state.snap?.seen?.events || []).map((e) => [e.key, e]));
  return h.disasters.map((d) => {
    const e = live.get(d.key) || d;
    const att = score(e);
    return { ...e, region: d.region, att, g: att == null ? null : e.severity - att, counting: !!e.window?.open };
  });
}

export function renderHistory(h) {
  const sec = $("#history");
  if (!sec) return;
  if (!h?.disasters?.length) {
    $("#hist-body").hidden = true;
    $("#hist-empty").hidden = false;
    return;
  }
  const all = disasters(h);
  const months = [...new Set(all.filter((e) => e.start >= h.at - 183 * 864e5).map((e) => monthKey(e.start)))].sort().reverse().slice(0, 6);
  if (!ui.month || !months.includes(ui.month)) ui.month = months[0];
  const chosen = (next) => Object.keys(next).find((k) => next[k]);
  pills($("#hist-month"), months.map((k) => ({ key: k, label: monthName(k), on: k === ui.month })), (next) => {
    ui.month = chosen(next);
    renderMonth(h, all);
  }, { single: true });
  pills($("#hist-group"), Object.entries(GROUPS).map(([k, g]) => ({ key: k, label: g.label, on: k === ui.group })), (next) => {
    ui.group = chosen(next);
    renderWeeks(all);
  }, { single: true });
  $("#hist-range").textContent = `Collected daily since ${fmtDate(Date.parse(h.firstDay), { month: "long", day: "numeric", year: "numeric" })}; disasters that were still being tracked then reach further back.`;
  renderMonth(h, all);
  renderWeeks(all);
}

/* ---------- one month ---------- */
function renderMonth(h, all) {
  const m = ui.month;
  const inMonth = all.filter((e) => monthKey(e.start) === m);
  $("#hist-month-title").textContent = `Most ignored disasters that started in ${monthName(m)}`;
  const known = inMonth.filter((e) => e.g != null && !e.counting);
  const ignored = known.filter((e) => e.g > 5).sort((a, b) => b.g - a.g).slice(0, 6);
  const noData = inMonth.length - known.length;
  const list = $("#hist-ignored");
  list.innerHTML = ignored.length
    ? ignored.map((e) => item(e)).join("")
    : `<li class="empty">${inMonth.length ? "None stood out as ignored this month." : "No disasters recorded this month."}</li>`;
  list.onclick = (ev) => {
    const b = ev.target.closest(".r-btn");
    const e = b && inMonth.find((x) => x.key === b.dataset.key);
    if (e) openDetails(e);
  };
  $("#hist-month-note").textContent = `${inMonth.length} disaster${inMonth.length === 1 ? "" : "s"} started this month${noData ? `; ${noData} could not be scored over their first 3 days (too little data, or still running)` : ""}. Scores use every source.`;
  renderSpeed(h, m);
}

function item(e) {
  const T = info.TYPES[e.type];
  const bits = [T ? T.name : e.type, `started ${fmtDate(e.start)}`];
  return `<li><button type="button" class="r-btn" data-key="${esc(e.key)}">
      <span class="r-name"><span class="badge ${e.alert}">${e.alert}</span>${esc(e.label)}<span class="r-meta">${esc(bits.join(" · "))}</span></span>
      <span class="r-score"><b>${e.severity} · ${e.att}</b>bad · attention</span></button></li>`;
}

/** Fastest and slowest sources to notice the month's disasters, plus the earthquake races. */
function renderSpeed(h, m) {
  const notice = (h.notice || []).filter((n) => monthKey(n.start) === m);
  const rows = NOTICE.map(([k, label, f]) => {
    const lags = notice.map((n) => n[f]).filter((v) => v != null);
    return { k, label, n: lags.length, med: lags.length >= MIN_GROUP ? median(lags) : null };
  }).filter((r) => r.n);
  const scored = rows.filter((r) => r.med != null).sort((a, b) => a.med - b.med);
  const few = rows.filter((r) => r.med == null);
  const races = (h.races || []).filter((r) => monthKey(r.time) === m);
  const wins = {};
  for (const r of races) if (r.winner) wins[r.winner] = (wins[r.winner] || 0) + 1;
  const winTxt = Object.entries(wins).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${RACE_NAMES[k] || k} ${n}`).join(" · ");

  $("#hist-speed").innerHTML = `
    ${scored.length ? `<ol class="speed">${scored.map((r, i) => `<li><span class="sp-name">${esc(r.label)}${i === 0 && scored.length > 1 ? `<span class="crown">Fastest</span>` : ""}${i === scored.length - 1 && scored.length > 1 ? `<span class="crown slow">Slowest</span>` : ""}</span><span class="sp-val">usually <b>${fmtLag(r.med)}</b><span class="muted"> · ${r.n} disasters</span></span></li>`).join("")}</ol>` : `<p class="muted">Not enough data yet: a source needs at least ${MIN_GROUP} disasters in a month for a usual time.</p>`}
    ${few.length ? `<p class="muted small">Too few to tell: ${few.map((r) => `${esc(r.label)} (${r.n})`).join(", ")}.</p>` : ""}
    <p class="small"><b>Earthquake races this month:</b> ${races.length ? `${races.length} big earthquake${races.length === 1 ? "" : "s"}${winTxt ? `, first to react: ${esc(winTxt)}` : ""}.` : "none."}</p>`;
}

/* ---------- week by week ---------- */
const WEEK = 7 * 864e5;
// Weeks start on Monday (UTC).
const weekStart = (t) => {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5;
};

function renderWeeks(all) {
  const el = $("#hist-weeks");
  const G = GROUPS[ui.group];
  const scored = all.filter((e) => e.att != null && !e.counting);
  if (!scored.length) {
    el.innerHTML = `<p class="muted">Not enough data yet.</p>`;
    return;
  }
  const first = weekStart(d3.min(scored, (e) => e.start));
  const last = weekStart(Date.now());
  const weeks = d3.range(first, last + 1, WEEK);
  const keys = [...new Set(scored.map(G.of))].sort((a, b) => scored.filter((e) => G.of(e) === b).length - scored.filter((e) => G.of(e) === a).length);
  const series = keys.map((k, i) => ({
    k,
    name: G.name(k),
    color: css(COLORS[i % COLORS.length]),
    points: weeks.map((w) => {
      const l = scored.filter((e) => G.of(e) === k && weekStart(e.start) === w);
      return l.length ? { w, k, n: l.length, att: median(l.map((e) => e.att)), sev: median(l.map((e) => e.severity)), list: l } : null;
    }).filter(Boolean),
  }));

  $("#hist-legend").innerHTML = series.map((s) => `<span class="key"><span class="dot" style="background:${s.color}"></span>${esc(s.name)}</span>`).join("");

  const W = el.clientWidth || 640;
  const H = 280;
  const M = { t: 14, r: 14, b: 30, l: 40 };
  const x = d3.scaleTime().domain([first, last + WEEK]).range([M.l, W - M.r]);
  const y = d3.scaleLinear().domain([0, 100]).range([H - M.b, M.t]);
  const r = d3.scaleSqrt().domain([1, d3.max(series.flatMap((s) => s.points), (p) => p.n) || 1]).range([3.5, 9]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("width", "100%").attr("role", "img")
    .attr("aria-label", `Median attention each week by ${G.label.toLowerCase()}`);
  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(4)).join("line")
    .attr("x1", M.l).attr("x2", W - M.r).attr("y1", y).attr("y2", y).style("stroke", css("--grid"));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${M.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(0)).call((g) => g.select(".domain").remove());
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - M.b})`)
    .call(d3.axisBottom(x).ticks(Math.min(8, weeks.length)).tickFormat((d) => fmtDate(d)).tickSize(0)).call((g) => g.select(".domain").remove());
  svg.append("text").attr("class", "muted-text").attr("x", M.l + 4).attr("y", M.t + 4).text("Attention (median, 0–100)");

  const line = d3.line().x((p) => x(p.w + WEEK / 2)).y((p) => y(p.att));
  for (const s of series) {
    // Join weeks next to each other only; a week with none breaks the line.
    const runs = [];
    for (const p of s.points) {
      const prev = runs.at(-1);
      if (prev && p.w - prev.at(-1).w === WEEK) prev.push(p);
      else runs.push([p]);
    }
    for (const run of runs) {
      if (run.length > 1) svg.append("path").attr("d", line(run)).style("fill", "none").style("stroke", s.color).style("stroke-width", 2).style("opacity", 0.7);
    }
    svg.append("g").selectAll("circle").data(s.points).join("circle")
      .attr("cx", (p) => x(p.w + WEEK / 2)).attr("cy", (p) => y(p.att)).attr("r", (p) => r(p.n))
      .style("fill", s.color).style("stroke", css("--surface")).style("stroke-width", 1.5)
      .attr("tabindex", 0)
      .on("mouseenter focus", (ev, p) => showTip(ev, `<div class="tt-title">${esc(s.name)} · week of ${fmtDate(p.w)}</div>
        ${keyRow(COLORS[keys.indexOf(s.k) % COLORS.length], "Disasters", p.n)}
        ${row("Attention (median)", `${p.att} / 100`)}${row("How bad (median)", `${p.sev} / 100`)}
        <div class="tt-note">${p.list.slice(0, 4).map((e) => esc(e.label)).join("<br>")}${p.list.length > 4 ? "<br>…" : ""}</div>`))
      .on("mouseleave blur", hideTip);
  }
  el.replaceChildren(svg.node());
  const n = scored.length;
  $("#hist-weeks-note").textContent = `${n} disasters, each counted over its first 3 days with every source. Bigger dot = more disasters that week; with only one or two, a single disaster decides the dot.`;
}
