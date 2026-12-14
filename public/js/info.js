// Event facts in plain words + the side panel that opens when you click an event.

export const TYPES = {
  EQ: {
    name: "Earthquake",
    plural: "Earthquakes",
  },
  TC: {
    name: "Tropical cyclone",
    plural: "Cyclones",
  },
  FL: {
    name: "Flood",
    plural: "Floods",
  },
  VO: {
    name: "Volcanic eruption",
    plural: "Volcanic eruptions",
  },
  DR: {
    name: "Drought",
    plural: "Droughts",
  },
  WF: {
    name: "Wildfire",
    plural: "Wildfires",
  },
};

export const ALERTS = {
  Green: "Green alert: limited impact expected. Local authorities can usually cope.",
  Orange: "Orange alert: serious impact possible. National or some international help may be needed.",
  Red: "Red alert: severe impact expected. International help is likely to be needed.",
};

export function magnitudeText(m) {
  if (m == null) return null;
  const x = +m;
  const band =
    x >= 8 ? "great: can destroy communities near the centre"
    : x >= 7 ? "major: can cause serious damage over large areas"
    : x >= 6 ? "strong: can be destructive where people live"
    : x >= 5 ? "moderate: can damage weaker buildings"
    : x >= 4 ? "light: felt by many, little damage"
    : "minor: rarely causes damage";
  return `Magnitude ${x.toFixed(1)} — ${band}. Each step up the scale releases about 32 times more energy.`;
}

export function depthText(km) {
  if (km == null) return null;
  const d = Math.round(+km);
  if (d < 70) return `${d} km deep — shallow, so shaking at the surface is stronger.`;
  if (d < 300) return `${d} km deep — intermediate depth; shaking spreads wider but weaker.`;
  return `${d} km deep — very deep; often felt far away but rarely destructive.`;
}

/** Wind speed (km/h) to a plain storm-strength label. */
export function windText(kmh) {
  if (!kmh) return null;
  const v = Math.round(+kmh);
  const cat =
    v >= 252 ? "Category 5 (the strongest class)"
    : v >= 209 ? "Category 4"
    : v >= 178 ? "Category 3 (a major storm)"
    : v >= 154 ? "Category 2"
    : v >= 119 ? "Category 1"
    : v >= 63 ? "tropical storm strength"
    : "tropical depression (weak)";
  return `Winds up to ${v} km/h — ${cat}.`;
}

/* ---------------- side panel ---------------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const nf = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const fmtN = (n) => (n == null ? "–" : n < 1000 ? String(Math.round(n)) : nf.format(n));
const fmtDate = (ts) => new Date(ts).toLocaleDateString("en", { month: "long", day: "numeric", year: "numeric" });
const daysAgo = (ts) => {
  const d = Math.floor((Date.now() - ts) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};
const money = (n) => (n == null ? "–" : `$${nf.format(n)}`);

let lastFocus = null;
function drawer() {
  let el = document.getElementById("drawer");
  if (el) return el;
  el = document.createElement("div");
  el.id = "drawer";
  el.className = "drawer-wrap";
  el.hidden = true;
  el.innerHTML = `<div class="drawer-backdrop" data-close></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <button class="drawer-close" type="button" data-close aria-label="Close">×</button>
      <div class="drawer-body"></div>
    </aside>`;
  document.body.appendChild(el);
  el.addEventListener("click", (ev) => { if (ev.target.closest("[data-close]")) closeDrawer(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !el.hidden) closeDrawer(); });
  return el;
}
export function closeDrawer() {
  const el = drawer();
  el.hidden = true;
  document.body.classList.remove("no-scroll");
  lastFocus?.focus?.();
}
function open(html) {
  const el = drawer();
  lastFocus = document.activeElement;
  el.querySelector(".drawer-body").innerHTML = html;
  el.hidden = false;
  document.body.classList.add("no-scroll");
  el.querySelector(".drawer-close").focus();
  el.querySelector(".drawer").scrollTop = 0;
}

const section = (title, body) => (body ? `<section class="d-sec"><h3>${title}</h3>${body}</section>` : "");
const facts = (rows) => `<dl class="facts">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
function headlines(list) {
  if (!list?.length) return "";
  return `<ul class="headlines">${list.map((h) => `<li><a href="${esc(h.link || h.url)}" target="_blank" rel="noopener">${esc(h.title || h.url)}</a>
    <span>${esc(h.source || "")}${h.t ? ` · ${daysAgo(h.t)}` : ""}</span></li>`).join("")}</ul>`;
}
function meter(p) {
  const pc = Math.max(0, Math.min(100, Math.round(p * 100)));
  return `<span class="meter big" aria-hidden="true"><i style="width:${pc}%"></i></span>`;
}

/**
 * Disaster event panel.
 * @param e event from snapshot.seen.events
 * @param ctx { scores: [{ key,label,value,display,score }], attention, funding }
 */
export function openEvent(e, ctx = {}) {
  const T = TYPES[e.type] || { name: e.typeLabel, what: "" };
  const sev = [];
  if (e.type === "EQ") {
    sev.push(["Strength", esc(magnitudeText(e.severityValue))]);
    const depth = /Depth:\s*([\d.]+)/i.exec(e.severityText || "")?.[1];
    if (depth) sev.push(["Depth", esc(depthText(depth))]);
  } else if (e.type === "TC") {
    sev.push(["Strength", esc(windText(e.severityValue) || e.severityText)]);
  } else if (e.severityText && !/^Magnitude 0/.test(e.severityText)) {
    sev.push(["Size", esc(e.severityText)]);
  }
  const im = e.impact || {};
  if (e.type === "EQ" && e.people) sev.push(["People affected", `${fmtN(e.people)} people in strong shaking${e.peopleLabel ? ` <span class="muted">(${esc(e.peopleLabel)})</span>` : ""}`]);
  if (im.kind === "wind" && im.people) sev.push(["People in its path", `${fmtN(im.people)} people inside the zone of tropical-storm-force winds (63 km/h or more)`]);
  if (im.kind === "reports") {
    const bits = [im.deaths && `${fmtN(im.deaths)} dead`, im.missing && `${fmtN(im.missing)} missing`, im.displaced && `${fmtN(im.displaced)} displaced`, im.affected && `${fmtN(im.affected)} affected`].filter(Boolean);
    if (bits.length) sev.push(["Reported so far", `${bits.join(", ")} <span class="muted">(local reports collected by GDACS; often incomplete)</span>`]);
  }
  if (im.kind === "area" && im.areaKm2) sev.push(["Area", `${fmtN(Math.round(im.areaKm2))} km² of farmland under drought${im.countries > 1 ? ` across ${im.countries} countries` : ""}`]);

  const att = ctx.scores?.length
    ? `<div class="att-bars">${ctx.scores.map((s) => `<div class="att-row ${s.on ? "" : "off"}">
        <span class="att-name">${esc(s.label)}</span>
        <span class="att-bar"><i style="width:${s.score == null ? 0 : s.score}%"></i></span>
        <span class="att-val">${s.display}</span></div>`).join("")}</div>
      <p class="muted small">${ctx.windowLabel ? `Counted <b>${esc(ctx.windowLabel.toLowerCase())}</b>${ctx.window === "first3d" && e.window?.open ? " (still running, so these can still grow)" : ""}. ` : ""}Bars show each source on a 0–100 scale. ${ctx.window === "first3d" && e.window?.tooOld ? "This disaster started over 30 days ago, before our sources could see its first days; switch to “Since it started” to compare it." : ctx.attention == null ? "There is not enough data to score attention." : `Combined attention from the sources you selected: <b>${ctx.attention}</b> / 100, against how bad it is: <b>${e.severity}</b> / 100.`}</p>`
    : "";

  const f = ctx.funding;
  const fund = f
    ? `<p>The UN's ${f.plans?.length > 1 ? "aid appeals" : "aid appeal"} for ${esc(e.country.split(",")[0])} this year asked for <b>${money(f.requirements)}</b> and has received <b>${money(f.funding)}</b> — <b>${Math.round((f.percentFunded ?? 0))}% funded</b>.</p>${meter((f.percentFunded ?? 0) / 100)}`
    : "";

  const wikiBlock = e.wiki
    ? `${e.wiki.summary ? `<p>${esc(e.wiki.summary)}</p>` : ""}<p><a href="${esc(e.wiki.url)}" target="_blank" rel="noopener">Read "${esc(e.wiki.title)}" on Wikipedia →</a></p>`
    : "";

  // Newest first, one per title, from every source we have.
  const pool = [...(e.outlets?.sample || []), ...(e.gnews?.sample || []), ...(e.news?.sample || []), ...(e.gdelt?.sample || [])]
    .filter((h) => h.title);
  const seenTitles = new Set();
  const heads = pool.sort((a, b) => (b.t || 0) - (a.t || 0)).filter((h) => !seenTitles.has(h.title) && seenTitles.add(h.title)).slice(0, 8);

  open(`
    <p class="d-kicker"><span class="badge ${e.alert}">${e.alert} alert</span>${esc(T.name)}</p>
    <h2 id="drawer-title">${esc(e.label)}</h2>
    <p class="d-sub">${esc(e.country)} · started ${fmtDate(e.start)} (${daysAgo(e.start)})${e.current ? " · still ongoing" : ""}</p>
    ${section("What is happening", facts([["Alert level", esc(ALERTS[e.alert] || e.alert)], ...sev]))}
    ${section("From Wikipedia", wikiBlock)}
    ${section("How much attention it got", att)}
    ${section("Aid money", fund)}
    ${section("Latest headlines", headlines(heads))}
    <p class="d-links">${e.report ? `<a href="${esc(e.report)}" target="_blank" rel="noopener">Official GDACS report →</a>` : ""}</p>
  `);
}

/** Earthquake race panel. */
export function openQuake(r, ctx = {}) {
  const order = Object.entries(r.signals || {}).filter(([k]) => !ctx.sources || ctx.sources[k]).sort((a, b) => a[1].lagMin - b[1].lagMin);
  const rows = order.map(([k, s], i) => `<li><span class="dot" style="background:var(${ctx.colors?.[k] || "--accent"})"></span>
      <b>${i === 0 ? "First: " : ""}${esc(ctx.labels?.[k] || k)}</b> — ${esc(ctx.fmtLag ? ctx.fmtLag(s.lagMin) : Math.round(s.lagMin) + " min")} after the quake started
      ${s.detail ? `<br><span class="muted">${s.link ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.detail)}</a>` : esc(s.detail)}</span>` : ""}</li>`).join("");
  open(`
    <p class="d-kicker"><span class="badge">Earthquake</span>Magnitude ${r.mag.toFixed(1)}</p>
    <h2 id="drawer-title">${esc(r.place)}</h2>
    <p class="d-sub">${new Date(r.time).toUTCString().replace("GMT", "UTC")} (${daysAgo(r.time)})</p>
    ${section("What happened", facts([
      ["Strength", esc(magnitudeText(r.mag))],
      r.depth != null ? ["Depth", esc(depthText(r.depth))] : null,
      r.tsunami ? ["Tsunami", "A tsunami warning or message was issued for this quake."] : null,
      r.felt ? ["Felt reports (USGS)", `${fmtN(r.felt)} people told the US Geological Survey they felt it`] : null,
    ]))}
    ${section("Who reacted, and when", rows ? `<ol class="race-list">${rows}</ol>` : "<p>No reactions recorded.</p>")}
    <p class="d-links"><a href="${esc(r.usgs)}" target="_blank" rel="noopener">USGS event page →</a></p>
  `);
}

/** News story panel. */
export function openStory(st, ctx = {}) {
  const links = (st.links || []).map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>${l.readers ? ` <span class="muted">· ${fmtN(l.readers)} readers yesterday</span>` : ""}</li>`).join("");
  open(`
    <p class="d-kicker"><span class="badge">Top story</span>From Wikipedia's "In the news"</p>
    <h2 id="drawer-title">${esc(st.text)}</h2>
    ${section("Background", st.summary ? `<p>${esc(st.summary)}</p>` : "")}
    ${section("Read more", links ? `<ul class="plain">${links}</ul>` : "")}
    ${section("What bettors expect next", st.bet && ctx.betHtml ? ctx.betHtml(st.bet) : "")}
  `);
}

/** Generic panel for anything else (bets, places, pages). */
export function openGeneric({ kicker, title, sub, sections = [], links = "" }) {
  open(`
    ${kicker ? `<p class="d-kicker">${kicker}</p>` : ""}
    <h2 id="drawer-title">${esc(title)}</h2>
    ${sub ? `<p class="d-sub">${esc(sub)}</p>` : ""}
    ${sections.map(([t, b]) => section(esc(t), b)).join("")}
    ${links ? `<p class="d-links">${links}</p>` : ""}
  `);
}
