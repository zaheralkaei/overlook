// USGS Earthquake Hazards Program: live quakes + historical catalog.
import { fetchJSON, fetchText, DAY, ymd } from "./util.mjs";

const BASE = "https://earthquake.usgs.gov/fdsnws/event/1";

/** Recent quakes as compact objects. */
export async function recentQuakes({ days = 120, minmag = 6.5 } = {}) {
  const start = ymd(Date.now() - days * DAY);
  const url = `${BASE}/query?starttime=${start}&minmagnitude=${minmag}&format=geojson&orderby=time`;
  const j = await fetchJSON(url, { timeout: 20000 });
  return j.features.map((f) => ({
    id: f.id,
    time: f.properties.time,
    mag: f.properties.mag,
    place: f.properties.place || "",
    url: f.properties.url,
    alert: f.properties.alert,
    felt: f.properties.felt,
    tsunami: f.properties.tsunami,
    lon: f.geometry.coordinates[0],
    lat: f.geometry.coordinates[1],
    depth: f.geometry.coordinates[2],
  }));
}

/** Count of events matching a query (cheap). */
export async function count(params) {
  const qs = new URLSearchParams({ format: "geojson", ...params });
  const j = await fetchJSON(`${BASE}/count?${qs}`, { timeout: 20000 });
  return j.count;
}

/**
 * Historical catalog as sorted [time, mag] pairs (compact for caching).
 * Cached by the caller; refreshes by appending the last few weeks.
 */
export async function catalog({ start, minmag }) {
  const url = `${BASE}/query?starttime=${start}&minmagnitude=${minmag}&format=csv&orderby=time-asc`;
  const csv = await fetchText(url, { timeout: 45000 });
  const rows = [];
  const lines = csv.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    // time,latitude,longitude,depth,mag,...  (first 5 fields never contain commas)
    const parts = line.split(",", 5);
    const t = Date.parse(parts[0]);
    const mag = parseFloat(parts[4]);
    if (Number.isFinite(t) && Number.isFinite(mag)) rows.push([t, mag]);
  }
  return rows;
}

/** Load a catalog from cache, refreshing it at most once a day. */
export async function cachedCatalog(store, key, { start, minmag }) {
  const cached = await store.get(key);
  if (cached && Date.now() - cached.fetchedAt < DAY && cached.rows?.length) return cached.rows;
  let rows;
  if (cached?.rows?.length) {
    // Append: re-fetch the last 45 days to pick up revisions.
    const from = cached.rows[cached.rows.length - 1][0] - 45 * DAY;
    const fresh = await catalog({ start: ymd(from), minmag });
    rows = cached.rows.filter((r) => r[0] < from).concat(fresh);
  } else {
    rows = await catalog({ start, minmag });
  }
  await store.set(key, { fetchedAt: Date.now(), minmag, rows });
  return rows;
}

/** Country-ish label from a USGS place string ("10 km WSW of X, Panama" -> "Panama"). */
export function regionOf(place) {
  const parts = String(place).split(",");
  return parts[parts.length - 1].trim().replace(/ region$/i, "");
}
