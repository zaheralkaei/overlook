// Shared helpers for every section of the page.
/* global d3 */
export const state = { snap: null, world: null, fromFallback: false, history: null };
export const $ = (sel) => document.querySelector(sel);
export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---------- formatting ---------- */
export const nf = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const fmtN = (n) => (n == null ? "–" : n < 1000 ? String(Math.round(n)) : nf.format(n));
export const fmtPct = (p) => {
  if (p == null || Number.isNaN(p)) return "–";
  if (p === 0) return "0%";
  if (p < 0.001) return "<0.1%";
  if (p < 0.095) return `${(p * 100).toFixed(1)}%`;
  return `${Math.round(p * 100)}%`;
};
export function fmtLag(min) {
  if (min == null) return "–";
  if (min < 1) return "<1 min";
  if (min < 60) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 24) return h < 10 ? `${Math.floor(h)} h ${Math.round(min % 60)} min` : `${Math.round(h)} h`;
  const d = h / 24;
  return d < 10 ? `${d.toFixed(1)} days` : `${Math.round(d)} days`;
}
export const fmtDate = (ts, opts = { month: "short", day: "numeric" }) => new Date(ts).toLocaleDateString("en", opts);
export const fmtDateTime = (ts) =>
  new Date(ts).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }) + " UTC";
export function ago(ts) {
  const m = (Date.now() - ts) / 60000;
  if (m < 2) return "just now";
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ---------- tooltip ---------- */
const tip = $("#tooltip");
export function showTip(event, html) {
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
export const hideTip = () => (tip.hidden = true);
export const row = (k, v) => `<div class="tt-row"><span>${k}</span><b>${v}</b></div>`;
export const keyRow = (varName, k, v) => `<div class="tt-row"><span class="tt-key"><i style="background:var(${varName})"></i>${k}</span><b>${v}</b></div>`;

/** Rounded-end horizontal bar path (square at the baseline, 4px round at the data end). */
export function roundBar(x0, y0, w, h) {
  const r = Math.min(4, w, h / 2);
  if (w <= 0.5) return "";
  return `M${x0},${y0} H${x0 + w - r} Q${x0 + w},${y0} ${x0 + w},${y0 + r} V${y0 + h - r} Q${x0 + w},${y0 + h} ${x0 + w - r},${y0 + h} H${x0} Z`;
}

/** A row of toggle pills. options: [{key,label,on,hint,color}] ; onChange(nextMap) */
export function pills(container, options, onChange, { single = false } = {}) {
  container.innerHTML = options
    .map((o) => `<button type="button" class="pill ${o.on ? "on" : ""}" data-key="${o.key}" aria-pressed="${o.on}" title="${esc(o.hint || "")}">
      ${o.color ? `<span class="dot" style="background:var(${o.color})"></span>` : ""}${esc(o.label)}</button>`)
    .join("");
  container.onclick = (ev) => {
    const b = ev.target.closest(".pill");
    if (!b) return;
    const key = b.dataset.key;
    const next = Object.fromEntries(options.map((o) => [o.key, single ? o.key === key : o.key === key ? !o.on : o.on]));
    if (!single && !Object.values(next).some(Boolean)) return; // keep at least one
    options.forEach((o) => (o.on = next[o.key]));
    container.querySelectorAll(".pill").forEach((p) => {
      const on = next[p.dataset.key];
      p.classList.toggle("on", on);
      p.setAttribute("aria-pressed", on);
    });
    onChange(next);
  };
}

export function median(arr) {
  const a = arr.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Fewer cases than this and a group's average is mostly luck: say "not enough data yet". */
export const MIN_GROUP = 10;

/**
 * 95% range for a share (k of n) — Wilson score interval. With 6 of 10 the
 * true rate could easily be anywhere from about 31% to 83%.
 */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
