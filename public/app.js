/* Overlook front end. Plain ES module; d3 + topojson are loaded globally. */
/* global d3, topojson */



import { state, $, css, nf, fmtN, fmtPct, fmtLag, fmtDate, fmtDateTime, ago, esc, showTip, hideTip, row, keyRow, roundBar, pills } from "./js/core.js";
import * as info from "./js/info.js";
import { renderSeen, topIgnored } from "./js/seen.js";
import { renderFirst, fastest } from "./js/first.js";
import { renderPredictions, renderAgreement } from "./js/right.js";
import { renderMood, moodControls, renderWorldReads, renderSocial, renderHeadlines } from "./js/world.js";
import { renderStatus } from "./js/status.js";
import { loadHistory, renderHistory } from "./js/history.js";

/* ---------- data ---------- */
async function load() {
  try {
    const r = await fetch("/api/snapshot", { cache: "no-cache" });
    if (r.ok) {
      const snap = await r.json();
      // A section the live collector hasn't produced yet: borrow it from the bundled copy.
      const missing = ["news", "notice", "predictions", "predictionsManifold", "predictionsKalshi", "gdelt", "funding", "wikiWorld", "socialTrends", "headlines", "searchTrends", "mastodon"].filter((k) => !snap[k]);
      if (missing.length) {
        const b = await fetch("data/snapshot.json").then((x) => x.json()).catch(() => ({}));
        for (const k of missing) snap[k] = b[k] || null;
      }
      return { snap, fallback: false };
    }
  } catch {}
  const r = await fetch("data/snapshot.json");
  return { snap: await r.json(), fallback: true };
}

/* ---------- hero tiles ---------- */
function renderTiles(snap) {
  const story = snap.news?.stories?.[0];
  const top = topIgnored(snap);
  const fast = fastest(snap);
  const t = snap.right.scorecard.totals;
  const histBetter = t && t.modelBrier < t.crowdBrier;
  const tiles = [];
  if (story) {
    tiles.push(`<a class="tile" href="#now"><div class="t-label">Top story today</div>
      <div class="t-value t-small">${esc(shorten(story.text, 110))}</div></a>`);
  }
  if (top) {
    tiles.push(`<a class="tile" href="#seen"><div class="t-label">Most ignored disaster</div>
      <div class="t-value">${esc(top.label)}</div>
      <p class="t-note">Very serious (${top.severity}/100), but little attention (${top.att}/100).</p></a>`);
  }
  if (fast) {
    tiles.push(`<a class="tile" href="#first"><div class="t-label">Hears about it first</div>
      <div class="t-value">${fast.label}</div>
      <p class="t-note">First in ${fast.wins} of ${fast.races} big earthquakes, usually ${fmtLag(fast.med)} after it started.</p></a>`);
  }
  const pr = snap.predictions;
  if (pr && pr.n) {
    tiles.push(`<a class="tile" href="#right"><div class="t-label">Bettors' favourite won</div>
      <div class="t-value">${Math.round(pr.rate * 100)}% of the time</div>
      <p class="t-note">Across ${pr.n} settled bets on politics, the economy, tech, sports and more, a week before the answer was known.</p></a>`);
  } else if (t && t.n) {
    tiles.push(`<a class="tile" href="#right"><div class="t-label">Guesses best</div>
      <div class="t-value">${histBetter ? "History" : "The bettors"}</div>
      <p class="t-note">Closer than ${histBetter ? "the bettors" : "history"} in ${histBetter ? t.modelWins : t.crowdWins} of ${t.n} weeks of earthquake bets.</p></a>`);
  }
  $("#tiles").innerHTML = tiles.join("");
}
const shorten = (txt, n) => (txt.length > n ? txt.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : txt);

/* ---------- NEWS ---------- */
function betHtml(b, { compact = false } = {}) {
  const what = b.type === "options" ? `Most likely: <b>${esc(b.leader)}</b>` : "Chance it happens";
  const ch = b.change24h && Math.abs(b.change24h) >= 0.005
    ? `<span class="delta">${b.change24h > 0 ? "▲ up" : "▼ down"} ${Math.abs(Math.round(b.change24h * 100))} ${Math.abs(Math.round(b.change24h * 100)) === 1 ? "point" : "points"} today</span>` : "";
  return `<a class="bet ${compact ? "compact" : ""}" href="${esc(b.url)}" target="_blank" rel="noopener">
    <span class="bet-q">${esc(b.question)}</span>
    <span class="bet-row"><span class="bet-what">${what}</span><span class="bet-pct">${fmtPct(b.chance)}</span></span>
    <span class="meter" aria-hidden="true"><i style="width:${Math.max(1, Math.round(b.chance * 100))}%"></i></span>
    ${compact ? "" : `<span class="bet-foot">${ch}${b.volume24h ? `<span>$${fmtN(b.volume24h)} bet today</span>` : ""}</span>`}
  </a>`;
}

function sparkline(values) {
  if (!values || values.length < 2) return "";
  const w = 84, h = 26, p = 3;
  const max = Math.max(...values), min = Math.min(...values);
  const x = (i) => p + (i * (w - 2 * p)) / (values.length - 1);
  const y = (v) => h - p - ((v - min) / (max - min || 1)) * (h - 2 * p);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values.length - 1;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(last)}" cy="${y(values[last])}" r="3.5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/></svg>`;
}

function renderNews(news) {
  if (!news) {
    $("#stories").innerHTML = `<p class="empty">News is not available yet.</p>`;
    return;
  }
  $("#stories").innerHTML = news.stories.length
    ? news.stories.map((st) => {
        const links = st.links.slice(0, 3).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>${l.readers ? ` <span class="muted">(${fmtN(l.readers)} readers)</span>` : ""}`).join(" · ");
        return `<article class="story"><button type="button" class="story-btn" data-i="${news.stories.indexOf(st)}">${esc(st.text)}<span class="more-link">What is this about? →</span></button>
          <p class="story-links">Read more: ${links}</p>
          ${st.bet ? `<p class="story-bet-label">What bettors expect next</p>${betHtml(st.bet, { compact: true })}` : ""}
        </article>`;
      }).join("")
    : `<p class="empty">No top stories listed today.</p>`;

  $("#stories").onclick = (ev) => {
    const b = ev.target.closest(".story-btn");
    if (b) info.openStory(news.stories[+b.dataset.i], { betHtml });
  };

  $("#mostread").innerHTML = news.mostRead.slice(0, 8).map((a) => {
    const jump = a.jump && a.jump >= 3 ? `<span class="jump">${a.jump >= 10 ? Math.round(a.jump) : a.jump}× more than usual</span>` : "";
    const betTxt = a.bet ? (a.bet.type === "options" ? `${a.bet.question} → ${a.bet.leader}` : a.bet.question) : "";
    return `<li><span class="r-name"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>
        <span class="r-meta">${esc(a.description)}</span>${jump}
        ${a.bet ? `<a class="r-bet" href="${esc(a.bet.url)}" target="_blank" rel="noopener">Bet: ${esc(betTxt)} <b>${fmtPct(a.bet.chance)}</b></a>` : ""}</span>
      <span class="r-score"><b>${fmtN(a.readers)}</b>readers${sparkline(a.history)}</span></li>`;
  }).join("");

  $("#bets").innerHTML = news.bets.length ? news.bets.map((b) => betHtml(b)).join("") : `<p class="empty">No bets found.</p>`;
}

/* ---------- RIGHT ---------- */
function renderScoreline(totals) {
  const el = $("#scoreline");
  const data = totals?.series || [];
  if (data.length < 2) return el.replaceChildren(Object.assign(document.createElement("p"), { className: "empty", textContent: "Not enough finished weeks yet." }));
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
    { key: "crowd", label: "Bettors", varName: "--s-crowd" },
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
    svg.append("text").attr("x", W - m.r + 10).attr("y", e.y + 4).attr("class", "label-strong").text(`${e.label} ${e.v.toFixed(2)}`);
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
      showTip(ev, `<div class="tt-title">After ${i + 1} weeks (to ${fmtDate(d.end)})</div>
        ${keyRow("--s-crowd", "Bettors' average miss", d.crowd.toFixed(2))}${keyRow("--s-model", "History's average miss", d.model.toFixed(2))}
        <div class="tt-note">Lower = better guesses.</div>`);
    })
    .on("mouseleave", () => { cross.style("opacity", 0); hideTip(); });
  el.replaceChildren(svg.node());
  $("#score-legend").innerHTML = series.map((s) => `<span class="key"><span class="dot" style="background:var(${s.varName})"></span>${s.label}</span>`).join("");
}

function renderVerdict(sc) {
  const t = sc.totals;
  if (!t || !t.n) return ($("#verdict").innerHTML = `<p class="empty">No finished weeks yet.</p>`);
  const histBetter = t.modelBrier < t.crowdBrier;
  const diff = Math.abs(t.modelBrier - t.crowdBrier);
  const recent = sc.markets.slice(0, 8);
  const recentHist = recent.filter((m) => m.modelBrier < m.crowdBrier).length;
  const dot = (v) => `<i style="background:var(${v});width:8px;height:8px;border-radius:50%;display:inline-block"></i>`;
  $("#verdict").innerHTML = `
    <h3>Who is winning</h3>
    <div class="big">${histBetter ? "History" : "The bettors"}</div>
    <div class="split">
      <div><span>${dot("--s-crowd")}Bettors</span><b>${t.crowdWins}</b><span>weeks closer</span></div>
      <div><span>${dot("--s-model")}History</span><b>${t.modelWins}</b><span>weeks closer</span></div>
    </div>
    <p>Over ${t.n} weeks, ${histBetter ? "simply looking at past earthquakes guessed better than the people betting money" : "the people betting money guessed better than simply looking at past earthquakes"}.
    ${diff < 0.03 ? "The difference is small: the bettors are about as good as history, not better." : ""}</p>
    <p>Last 8 weeks: history was closer ${recentHist} times, the bettors ${recent.length - recentHist} times.</p>`;
}

function renderMarkets(live) {
  const box = $("#markets");
  if (!live.length) return (box.innerHTML = `<p class="empty">No earthquake bets open right now.</p>`);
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
    if (crowd > model * 2 && crowd > 0.005) return `The bettors think this is ${model > 0 ? `${Math.round(crowd / Math.max(model, 1e-4))} times` : "much"} more likely than history does.`;
    return "The bettors and history mostly agree.";
  }
  const d = mk.buckets.map((b) => ({ ...b, diff: b.crowd - b.model })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
  if (!d || Math.abs(d.diff) < 0.05) return "The bettors and history mostly agree.";
  return `Biggest difference: ${d.label} earthquakes — bettors say ${fmtPct(d.crowd)}, history says ${fmtPct(d.model)}.`;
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
        .on("mousemove", (ev) => showTip(ev, `<div class="tt-title">${esc(binary ? mk.title : `${r.label} earthquakes`)}</div>
          ${keyRow("--s-crowd", "Bettors", fmtPct(r.crowd))}${keyRow("--s-model", "History", fmtPct(r.model))}`))
        .on("mouseleave", hideTip);
    });
  });
  el.replaceChildren(svg.node());
  if (!el.nextElementSibling?.classList.contains("legend")) {
    el.insertAdjacentHTML("afterend", `<div class="legend"><span class="key"><span class="dot" style="background:var(--s-crowd)"></span>Bettors (Polymarket)</span><span class="key"><span class="dot" style="background:var(--s-model)"></span>History</span></div>`);
  }
}

function renderTable(markets) {
  const tb = $("#score-table tbody");
  tb.innerHTML = markets
    .map((m) => {
      const crowdP = m.crowd[m.outcome];
      const modelP = m.model[m.outcome];
      const closer = m.modelBrier < m.crowdBrier ? "History" : m.crowdBrier < m.modelBrier ? "Bettors" : "Tie";
      return `<tr><td>${fmtDate(m.start)}–${fmtDate(m.end - 1)}</td>
        <td><a href="${esc(m.url)}" target="_blank" rel="noopener">How many of magnitude ${m.minmag}+</a></td>
        <td>${m.actual} earthquakes</td>
        <td class="n">${fmtPct(crowdP)}</td><td class="n">${fmtPct(modelP)}</td><td>${closer}</td></tr>`;
    })
    .join("");
}

/* ---------- orchestration ---------- */
function renderAll() {
  const s = state.snap;
  if (!s) return;
  renderTiles(s);
  renderNews(s.news);
  moodControls(s.gdelt?.mood);
  renderMood(s.gdelt?.mood);
  renderHeadlines(s.headlines);
  renderWorldReads(s.wikiWorld, s.searchTrends);
  renderSocial(s.socialTrends, s.mastodon);
  renderSeen(s);
  renderFirst(s);
  renderPredictions(s);
  renderAgreement(s.news?.agreement);

  renderScoreline(s.right.scorecard.totals);
  renderVerdict(s.right.scorecard);
  renderMarkets(s.right.live || []);
  renderTable(s.right.scorecard.markets || []);
  if (state.history) renderHistory(state.history);
  showUpdated();
}

/* ---------- freshness ---------- */
// New data normally arrives every 30-45 min (GitHub starts scheduled runs a little late).
const STALE_MIN = 90;
function showUpdated() {
  const s = state.snap;
  if (!s) return;
  $("#updated").textContent = `Updated ${ago(s.generatedAt)}${state.fromFallback ? " · stored copy" : ""}`;
  const el = $("#stale");
  const old = (Date.now() - s.generatedAt) / 60000 > STALE_MIN;
  if (state.fromFallback) {
    el.textContent = `Live data couldn't be loaded, so this is a stored copy from ${fmtDate(s.generatedAt)}. Try again in a few minutes.`;
  } else if (old) {
    el.textContent = `Live updates are delayed: this data was collected ${ago(s.generatedAt)}. The page will show newer data as soon as updates resume.`;
  }
  el.hidden = !(state.fromFallback || old);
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
    renderStatus();
    // History is a separate, smaller file: draw it when it arrives.
    loadHistory().then((h) => {
      state.history = h;
      renderHistory(h);
    });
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
  setInterval(showUpdated, 60000);
  // Pick up new data while the page stays open.
  setInterval(async () => {
    if (document.hidden) return;
    const { snap, fallback } = await load().catch(() => ({}));
    if (snap && snap.generatedAt > (state.snap?.generatedAt || 0)) {
      state.snap = snap;
      state.fromFallback = fallback;
      renderAll();
      renderStatus();
    }
  }, 10 * 60000);
}
main();
