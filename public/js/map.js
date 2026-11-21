// Zoomable world map shared by the disaster map and the news-mood map.
/* global d3, topojson */
import { state, css, esc, showTip, hideTip } from "./core.js";

/**
 * Build (or reuse) a zoomable world map inside `el`.
 * Returns { svg, layer, proj, k(), fresh } — draw dots into `layer`; they are
 * kept the same size on screen while zooming (call `onZoom` hooks to resize).
 *
 * opts.countryTip(name) -> extra HTML for the country tooltip (optional)
 */
export function zoomMap(el, { aspect = 0.5, countryTip, label = "World map" } = {}) {
  const W = el.clientWidth || 640;
  const H = Math.round(W * aspect);
  const existing = el.__map;
  if (existing && existing.W === W) return { ...existing, fresh: false };

  el.innerHTML = "";
  el.classList.add("zoom-map");
  const proj = d3.geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" });
  const path = d3.geoPath(proj);
  const svg = d3.select(el).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img").attr("aria-label", label);
  const defs = svg.append("defs");
  const clipId = `clip-${Math.random().toString(36).slice(2, 8)}`;
  defs.append("clipPath").attr("id", clipId).append("path").attr("d", path({ type: "Sphere" }));
  const root = svg.append("g").attr("clip-path", `url(#${clipId})`);
  const layer = root.append("g").attr("class", "zoom-layer");
  layer.append("path").attr("class", "sphere-fill").attr("d", path({ type: "Sphere" }));
  layer.append("path").attr("class", "graticule").attr("d", path(d3.geoGraticule10()));

  const countries = state.world ? topojson.feature(state.world, state.world.objects.countries).features : [];
  const land = layer.append("g").attr("class", "countries");
  land.selectAll("path").data(countries).join("path")
    .attr("class", "country")
    .attr("d", path)
    .on("mousemove", (ev, f) => {
      if (ev.target !== ev.currentTarget) return;
      showTip(ev, `<div class="tt-title">${esc(f.properties.name)}</div>${countryTip ? countryTip(f.properties.name) || "" : ""}`);
    })
    .on("mouseleave", hideTip);
  if (state.world) {
    layer.append("path").attr("class", "borders").attr("d", path(topojson.mesh(state.world, state.world.objects.countries, (a, b) => a !== b)));
  }
  // Country names, shown only when zoomed in enough to read them.
  const names = layer.append("g").attr("class", "country-names");
  const named = countries
    .map((f) => ({ name: f.properties.name, c: path.centroid(f), area: path.area(f) }))
    .filter((d) => Number.isFinite(d.c[0]) && d.area > 2);
  names.selectAll("text").data(named).join("text")
    .attr("x", (d) => d.c[0]).attr("y", (d) => d.c[1])
    .attr("text-anchor", "middle")
    .text((d) => d.name);
  svg.append("path").attr("class", "sphere").attr("d", path({ type: "Sphere" })).style("pointer-events", "none");

  const hooks = [];
  let k = 1;
  const zoom = d3.zoom()
    .scaleExtent([1, 14])
    .translateExtent([[0, 0], [W, H]])
    // Page scrolling stays normal: zoom with Ctrl/⌘ + wheel, pinch, buttons or double-click.
    .filter((ev) => (ev.type === "wheel" ? ev.ctrlKey || ev.metaKey : !ev.button))
    .on("zoom", (ev) => {
      k = ev.transform.k;
      layer.attr("transform", ev.transform);
      // Show a country's name once it is big enough on screen to hold it.
      names.selectAll("text")
        .style("font-size", `${11 / k}px`)
        .style("display", (d) => (d.area * k * k > 1400 && k >= 1.8 ? null : "none"));
      for (const h of hooks) h(k);
      el.classList.toggle("zoomed", k > 1.01);
    });
  svg.call(zoom).on("dblclick.zoom", null);
  svg.on("dblclick", (ev) => {
    const [x, y] = d3.pointer(ev, svg.node());
    svg.transition().duration(450).call(zoom.scaleBy, 2.2, [x, y]);
  });

  const ui = document.createElement("div");
  ui.className = "map-ui";
  ui.innerHTML = `<button type="button" data-z="in" aria-label="Zoom in">+</button>
    <button type="button" data-z="out" aria-label="Zoom out">−</button>
    <button type="button" data-z="reset" aria-label="Show whole world" class="reset">World</button>`;
  ui.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const t = svg.transition().duration(400);
    if (b.dataset.z === "in") t.call(zoom.scaleBy, 1.8);
    else if (b.dataset.z === "out") t.call(zoom.scaleBy, 1 / 1.8);
    else t.call(zoom.transform, d3.zoomIdentity);
  };
  el.appendChild(ui);
  const hint = document.createElement("p");
  hint.className = "map-hint";
  hint.textContent = "Drag to move · double-click, pinch or Ctrl + scroll to zoom · hover a country for its name";
  el.appendChild(hint);

  const api = {
    W, H, svg, layer, proj, path,
    k: () => k,
    onZoom: (fn) => hooks.push(fn),
    /** Zoom to a point (e.g. when a list item is opened). */
    focus: (lon, lat, scale = 4) => {
      const [x, y] = proj([lon, lat]);
      svg.transition().duration(600).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(scale).translate(-x, -y));
    },
  };
  el.__map = api;
  return { ...api, fresh: true };
}
