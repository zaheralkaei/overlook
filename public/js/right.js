// RIGHT section (all topics): how good are prediction platforms, side by side.
/* global d3 */
import { $, css, fmtPct, fmtDate, esc, showTip, hideTip, row, keyRow, pills, roundBar, wilson, MIN_GROUP } from "./core.js";
import * as info from "./info.js";

export const PLATFORMS = {
  polymarket: { label: "Polymarket", sub: "real money", color: "--p-1", key: "predictions" },
  manifold: { label: "Manifold", sub: "play money", color: "--p-2", key: "predictionsManifold" },
  kalshi: { label: "Kalshi", sub: "real money, US-regulated", color: "--p-3", key: "predictionsKalshi" },
};
const ui = { on: null };

function available(snap) {
  return Object.keys(PLATFORMS).filter((k) => snap[PLATFORMS[k].key]?.n > 0);
}

function renderTopics(snap, on) {
  const el = $("#topics");
  const sets = on.map((k) => ({ k, data: snap[PLATFORMS[k].key] }));
  const topicKeys = [...new Set(sets.flatMap((s) => s.data.topics.map((t) => t.key)))];
  if (!topicKeys.length) return (el.innerHTML = `<p class="empty">No settled bets yet.</p>`);
  const label = (key) => sets.flatMap((s) => s.data.topics).find((t) => t.key === key)?.label || key;
  const avg = (key) => {
    // topics without enough bets anywhere go last
    const vals = sets.map((s) => s.data.topics.find((t) => t.key === key)).filter((t) => t && t.n >= MIN_GROUP).map((t) => t.rate);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : -1;
  };
  topicKeys.sort((a, b) => avg(b) - avg(a));
  const W = el.clientWidth || 480;
  const labelW = Math.min(170, W * 0.4);
  const bar = on.length > 1 ? 10 : 14;
  const gap = 2;
  const rowH = on.length * (bar + gap) + 22;
  const H = topicKeys.length * rowH + 26;
  const x = d3.scaleLinear([0, 1], [labelW, W - 64]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", "How often the favourite won, by topic and platform");
  for (const v of [0, 0.5, 1]) {
    svg.append("line").attr("class", "gridline").attr("x1", x(v)).attr("x2", x(v)).attr("y1", 0).attr("y2", H - 22);
    svg.append("text").attr("x", x(v)).attr("y", H - 6).attr("text-anchor", "middle").text(`${v * 100}%`);
  }
  topicKeys.forEach((tk, i) => {
    const y0 = i * rowH + 6;
    svg.append("text").attr("x", labelW - 10).attr("y", y0 + bar).attr("text-anchor", "end").attr("class", "label-strong").text(label(tk));
    const ns = sets.map((s) => s.data.topics.find((t) => t.key === tk)?.n || 0);
    svg.append("text").attr("x", labelW - 10).attr("y", y0 + bar + 14).attr("text-anchor", "end").text(`${ns.join(" / ")} bets`);
    sets.forEach((s, j) => {
      const t = s.data.topics.find((tt) => tt.key === tk);
      const yy = y0 + j * (bar + gap);
      if (!t) {
        svg.append("text").attr("x", x(0) + 6).attr("y", yy + bar - 1).attr("class", "muted-text").text("no data");
        return;
      }
      if (t.n < MIN_GROUP) {
        svg.append("text").attr("x", x(0) + 6).attr("y", yy + bar - 1).attr("class", "muted-text").text(`not enough data yet (${t.n} bet${t.n === 1 ? "" : "s"})`);
        return;
      }
      const [lo, hi] = wilson(t.favouriteWon, t.n);
      svg.append("path").attr("d", roundBar(x(0), yy, x(t.rate) - x(0), bar)).style("fill", css(PLATFORMS[s.k].color));
      // likely range (95%) as a thin line over the bar
      svg.append("line").attr("x1", x(lo)).attr("x2", x(hi)).attr("y1", yy + bar / 2).attr("y2", yy + bar / 2).style("stroke", css("--ink")).style("stroke-width", 1.5).style("opacity", 0.55);
      svg.append("text").attr("x", Math.max(x(t.rate), x(hi)) + 6).attr("y", yy + bar - 1).attr("class", "label-ink2").text(`${Math.round(t.rate * 100)}%`);
    });
    svg.append("rect").attr("x", 0).attr("y", y0 - 4).attr("width", W).attr("height", rowH - 4).style("fill", "transparent")
      .on("mousemove", (ev) => showTip(ev, `<div class="tt-title">${esc(label(tk))}</div>${sets.map((s) => {
        const t = s.data.topics.find((tt) => tt.key === tk);
        if (!t) return keyRow(PLATFORMS[s.k].color, PLATFORMS[s.k].label, "no data");
        const [lo, hi] = wilson(t.favouriteWon, t.n);
        return keyRow(PLATFORMS[s.k].color, PLATFORMS[s.k].label, `${t.favouriteWon} of ${t.n} (${Math.round(t.rate * 100)}%${t.n >= MIN_GROUP ? `, likely ${Math.round(lo * 100)}–${Math.round(hi * 100)}%` : ", too few to tell"})`);
      }).join("")}<div class="tt-note">How often the option the bettors liked most, a week before, turned out right. The range is where the true rate likely lies (95%), given how few bets there are.</div>`))
      .on("mouseleave", hideTip);
  });
  svg.append("line").attr("class", "baseline").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", H - 22);
  el.replaceChildren(svg.node());
  el.insertAdjacentHTML("beforeend", `<p class="card-sub">${sets.map((s) => `${PLATFORMS[s.k].label}: favourite won ${s.data.favouriteWon} of ${s.data.n} (${Math.round(s.data.rate * 100)}%)`).join(" · ")}. Lines over the bars show the likely range; topics with fewer than ${MIN_GROUP} bets are not scored.</p>`);
}

/** Only call odds dishonest when the likely range misses what bettors said. */
function calibVerdict(d) {
  if (d.n < MIN_GROUP) return `Only ${d.n} predictions here: not enough data yet to judge.`;
  const [lo, hi] = wilson(d.happened * d.n, d.n);
  if (d.predicted >= lo && d.predicted <= hi) return "Honest odds here (within the likely range).";
  return d.happened > d.predicted ? "Happened more often than they said: too cautious." : "Happened less often than they said: overconfident.";
}

function renderCalib(snap, on) {
  const el = $("#calib");
  const W = el.clientWidth || 480;
  const H = Math.min(370, Math.max(270, W * 0.74));
  const m = { t: 12, r: 14, b: 42, l: 46 };
  const x = d3.scaleLinear([0, 1], [m.l, W - m.r]);
  const y = d3.scaleLinear([0, 1], [H - m.b, m.t]);
  const maxN = d3.max(on.flatMap((k) => snap[PLATFORMS[k].key].calibration.map((d) => d.n))) || 1;
  const r = d3.scaleSqrt([0, maxN], [3.5, 13]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", "How often predictions came true, by predicted chance");
  svg.append("path").attr("d", `M${x(0)},${y(0)} L${x(1)},${y(1)} L${x(1)},${y(0)} Z`).style("fill", css("--div-neg")).style("opacity", 0.04);
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append("line").attr("class", "gridline").attr("x1", x(0)).attr("x2", x(1)).attr("y1", y(v)).attr("y2", y(v));
    svg.append("text").attr("x", m.l - 8).attr("y", y(v) + 4).attr("text-anchor", "end").text(`${v * 100}%`);
    svg.append("text").attr("x", x(v)).attr("y", H - m.b + 18).attr("text-anchor", "middle").text(`${v * 100}%`);
  }
  svg.append("line").attr("x1", x(0)).attr("y1", y(0)).attr("x2", x(1)).attr("y2", y(1)).style("stroke", css("--axis")).style("stroke-width", 1.5);
  svg.append("text").attr("x", x(0.97)).attr("y", y(0.9)).attr("text-anchor", "end").attr("class", "zone-label").text("PERFECTLY HONEST ODDS");
  svg.append("text").attr("x", (m.l + W - m.r) / 2).attr("y", H - 4).attr("text-anchor", "middle").text("What bettors said →");
  svg.append("text").attr("transform", `translate(12,${(m.t + H - m.b) / 2}) rotate(-90)`).attr("text-anchor", "middle").text("How often it happened →");
  for (const k of on) {
    const data = snap[PLATFORMS[k].key].calibration;
    const col = css(PLATFORMS[k].color);
    svg.append("path").datum(data).attr("d", d3.line().x((d) => x(d.predicted)).y((d) => y(d.happened)))
      .style("fill", "none").style("stroke", col).style("stroke-width", 2).style("opacity", 0.75);
    // likely range (95%) for how often it happened, given the number of predictions
    svg.append("g").selectAll("line").data(data).join("line")
      .attr("x1", (d) => x(d.predicted)).attr("x2", (d) => x(d.predicted))
      .attr("y1", (d) => y(wilson(d.happened * d.n, d.n)[0])).attr("y2", (d) => y(wilson(d.happened * d.n, d.n)[1]))
      .style("stroke", col).style("stroke-width", 2).style("opacity", 0.45).style("stroke-linecap", "round");
    svg.append("g").selectAll("circle").data(data).join("circle")
      .attr("cx", (d) => x(d.predicted)).attr("cy", (d) => y(d.happened)).attr("r", (d) => r(d.n))
      // hollow: fewer than MIN_GROUP predictions, mostly luck
      .style("fill", (d) => (d.n < MIN_GROUP ? css("--surface") : col)).style("stroke", (d) => (d.n < MIN_GROUP ? col : css("--surface"))).style("stroke-width", 2)
      .on("mousemove", (ev, d) => showTip(ev, `<div class="tt-title">${PLATFORMS[k].label}: bettors said ${Math.round(d.lo * 100)}–${Math.round(d.hi * 100)}%</div>
        ${row("Average they said", fmtPct(d.predicted))}${row("It actually happened", fmtPct(d.happened))}${row("Likely range", (([lo, hi]) => `${fmtPct(lo)} – ${fmtPct(hi)}`)(wilson(d.happened * d.n, d.n)))}${row("Predictions", d.n)}
        <div class="tt-note">${calibVerdict(d)}</div>`))
      .on("mouseleave", hideTip);
  }
  el.replaceChildren(svg.node());
}

function renderUpsets(snap, on) {
  const ol = $("#upsets");
  const list = on.flatMap((k) => (snap[PLATFORMS[k].key].upsets || []).map((u) => ({ ...u, platform: k })))
    .sort((a, b) => b.favouriteChance - a.favouriteChance)
    .slice(0, 8);
  ol.innerHTML = list.length
    ? list.map((u, i) => `<li><button type="button" class="r-btn" data-i="${i}">
        <span class="r-name"><span class="badge plat"><i style="background:var(${PLATFORMS[u.platform].color})"></i>${PLATFORMS[u.platform].label}</span>${esc(u.title)}
        <span class="r-meta">Bettors said ${esc(u.favourite)} (${fmtPct(u.favouriteChance)}) · it was ${esc(u.winner)} · settled ${fmtDate(u.closed)}</span></span>
        <span class="r-score"><b>${fmtPct(u.favouriteChance)}</b>sure</span></button></li>`).join("")
    : `<li class="empty">No big surprises in this period.</li>`;
  ol.onclick = (ev) => {
    const b = ev.target.closest(".r-btn");
    if (!b) return;
    const u = list[+b.dataset.i];
    info.openGeneric({
      kicker: `<span class="badge plat"><i style="background:var(${PLATFORMS[u.platform].color})"></i>${PLATFORMS[u.platform].label}</span>A surprise`,
      title: u.title,
      sub: `Settled ${fmtDate(u.closed, { month: "long", day: "numeric", year: "numeric" })}`,
      sections: [
        ["What the bettors thought", `<p>One week before the answer was known, the favourite was <b>${esc(u.favourite)}</b> at <b>${fmtPct(u.favouriteChance)}</b>.</p>`],
        ["What happened", `<p>The answer was <b>${esc(u.winner)}</b>. Something the bettors thought had only a ${fmtPct(1 - u.favouriteChance)} chance came true.</p>`],
        ["Why this matters", `<p>Even confident markets are wrong sometimes. If the odds are honest, a 90% favourite should still lose about 1 time in 10 — the calibration chart shows whether that happens as often as it should.</p>`],
      ],
      links: u.url ? `<a href="${esc(u.url)}" target="_blank" rel="noopener">See the bet on ${PLATFORMS[u.platform].label} →</a>` : "",
    });
  };
}

export function renderPredictions(snap) {
  const avail = available(snap);
  if (!avail.length) {
    $("#topics").innerHTML = `<p class="empty">No settled bets yet.</p>`;
    return;
  }
  if (!ui.on) ui.on = Object.fromEntries(avail.map((k) => [k, k === "polymarket" || avail.length === 1]));
  const draw = () => {
    const on = avail.filter((k) => ui.on[k]);
    renderTopics(snap, on);
    renderCalib(snap, on);
    renderUpsets(snap, on);
    $("#calib-legend").innerHTML = on.map((k) => `<span class="key"><span class="dot" style="background:var(${PLATFORMS[k].color})"></span>${PLATFORMS[k].label} (${PLATFORMS[k].sub})</span>`).join("");
  };
  pills($("#platforms"), avail.map((k) => ({ key: k, label: `${PLATFORMS[k].label} · ${PLATFORMS[k].sub}`, color: PLATFORMS[k].color, on: ui.on[k] })), (next) => {
    ui.on = next;
    draw();
  });
  draw();
}

/* ---------- "Do the betting sites agree?" (News section) ---------- */
export function renderAgreement(pairs) {
  const el = $("#agree");
  if (!el) return;
  if (!pairs?.length) {
    el.innerHTML = `<p class="empty">No questions found on both Polymarket and Kalshi right now.</p>`;
    return;
  }
  const list = pairs.slice(0, 8);
  const W = el.clientWidth || 600;
  const narrow = W < 600;
  const labelW = narrow ? 0 : Math.min(380, W * 0.5);
  const rowH = narrow ? 52 : 36;
  const H = list.length * rowH + 30;
  const x = d3.scaleLinear([0, 1], [labelW + 8, W - 16]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", "Polymarket and Kalshi odds for the same questions");
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append("line").attr("class", "gridline").attr("x1", x(v)).attr("x2", x(v)).attr("y1", 0).attr("y2", H - 24);
    svg.append("text").attr("x", x(v)).attr("y", H - 8).attr("text-anchor", "middle").text(`${v * 100}%`);
  }
  list.forEach((p, i) => {
    const y0 = i * rowH + (narrow ? 30 : 18);
    const full = p.polymarket.leader ? `${p.question.replace(/\?$/, "")}: ${p.polymarket.leader}` : p.question;
    const q = full.length > 60 ? full.slice(0, 59) + "…" : full;
    svg.append("text").attr("x", narrow ? 0 : labelW - 8).attr("y", narrow ? y0 - 12 : y0 + 4).attr("text-anchor", narrow ? "start" : "end").attr("class", "label-strong").text(q);
    const a = p.polymarket.chance;
    const b = p.kalshi.chance;
    svg.append("line").attr("x1", x(Math.min(a, b))).attr("x2", x(Math.max(a, b))).attr("y1", y0).attr("y2", y0).style("stroke", css("--axis")).style("stroke-width", 3).style("stroke-linecap", "round");
    svg.append("circle").attr("cx", x(a)).attr("cy", y0).attr("r", 6).style("fill", css("--p-1")).style("stroke", css("--surface")).style("stroke-width", 2);
    svg.append("path").attr("d", d3.symbol(d3.symbolSquare, 90)()).attr("transform", `translate(${x(b)},${y0})`).style("fill", css("--p-3")).style("stroke", css("--surface")).style("stroke-width", 2);
    svg.append("rect").attr("x", 0).attr("y", y0 - rowH / 2).attr("width", W).attr("height", rowH).style("fill", "transparent").style("cursor", "pointer")
      .on("mousemove", (ev) => showTip(ev, `<div class="tt-title">${esc(full)}</div>
        ${keyRow("--p-1", "Polymarket", fmtPct(a))}${keyRow("--p-3", "Kalshi", fmtPct(b))}
        ${row("Difference", `${Math.round(Math.abs(a - b) * 100)} points`)}<div class="tt-note">Click to open both</div>`))
      .on("mouseleave", hideTip)
      .on("click", () => info.openGeneric({
        kicker: "Same question, two betting sites",
        title: full,
        sections: [["The odds", `<dl class="facts"><dt>Polymarket</dt><dd>${fmtPct(a)}${p.polymarket.leader ? ` — ${esc(p.polymarket.leader)}` : ""}</dd><dt>Kalshi</dt><dd>${fmtPct(b)}${p.kalshi.leader ? ` — ${esc(p.kalshi.leader)}` : ""}</dd><dt>Difference</dt><dd>${Math.round(Math.abs(a - b) * 100)} percentage points</dd></dl>`],
          ["Why they can differ", "<p>Different people bet on each site, with different rules and fees. Kalshi is regulated in the US; Polymarket is used worldwide. Big gaps can mean one crowd knows something the other doesn't — or that a market is thin.</p>"]],
        links: `<a href="${esc(p.polymarket.url)}" target="_blank" rel="noopener">Polymarket →</a><a href="${esc(p.kalshi.url)}" target="_blank" rel="noopener">Kalshi →</a>`,
      }));
  });
  el.replaceChildren(svg.node());
  el.insertAdjacentHTML("beforeend", `<div class="legend"><span class="key"><span class="dot" style="background:var(--p-1)"></span>Polymarket</span><span class="key"><span class="sq" style="background:var(--p-3)"></span>Kalshi</span><span class="key muted">Longer line = bigger disagreement</span></div>`);
}
