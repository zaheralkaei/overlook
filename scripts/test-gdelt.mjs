// Manual check of lib/gdelt.mjs: seed run (last ~6 h) then one incremental run.
//   node scripts/test-gdelt.mjs [seedHours]
import { updateGdelt } from "../lib/gdelt.mjs";
import { fetchJSON, DAY, parseUtc } from "../lib/util.mjs";

const seedHours = +process.argv[2] || 6;

async function pickEvents() {
  const events = [];
  try {
    const usgs = await fetchJSON("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson");
    const recent = usgs.features.filter((f) => Date.now() - f.properties.time < 3 * DAY);
    const q = (recent.length ? recent : usgs.features).sort((a, b) => b.properties.mag - a.properties.mag)[0];
    if (q) {
      const [lon, lat] = q.geometry.coordinates;
      events.push({ key: `usgs:${q.id}`, type: "EQ", lat, lon, start: q.properties.time, label: `M${q.properties.mag} ${q.properties.place}` });
    }
  } catch (err) {
    console.warn("USGS failed:", err.message);
  }
  try {
    const g = await fetchJSON("https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP");
    const feats = g.features.filter((f) => f.geometry?.type === "Point");
    for (const type of ["TC", "FL"]) {
      const f = feats
        .filter((x) => x.properties.eventtype === type)
        .sort((a, b) => parseUtc(b.properties.todate) - parseUtc(a.properties.todate))[0];
      if (!f) continue;
      const [lon, lat] = f.geometry.coordinates;
      events.push({ key: `gdacs:${type}${f.properties.eventid}`, type, lat, lon, start: parseUtc(f.properties.fromdate), label: f.properties.name });
    }
  } catch (err) {
    console.warn("GDACS failed:", err.message);
  }
  if (!events.some((e) => e.type === "FL")) events.push({ key: "fake:FL", type: "FL", lat: 4.37, lon: 97.03, start: Date.now() - 30 * DAY, label: "fallback flood, Aceh" });
  return events;
}

function report(label, ms, res) {
  const size = JSON.stringify(res.state).length;
  console.log(`\n=== ${label}: ${ms} ms, state ${(size / 1024).toFixed(1)} KB ===`);
  console.log(`mood ${res.mood.from} -> ${res.mood.to}, ${res.mood.slots} slots, ${res.mood.cells.length} cells`);
  const hot = [...res.mood.cells].sort((a, b) => b.articles - a.articles).slice(0, 3);
  console.log("busiest cells:", hot.map((c) => `(${c.lat},${c.lon}) ${c.articles} art tone ${c.tone}`).join("; "));
  console.log("top 5 places:");
  for (const p of res.mood.places.slice(0, 5)) console.log(`  ${p.name} [${p.country}/${p.type}] ${p.articles} articles, tone ${p.tone}`);
}

const events = await pickEvents();
console.log("events:");
for (const e of events) console.log(`  ${e.key} ${e.type} (${e.lat.toFixed(2)},${e.lon.toFixed(2)}) since ${new Date(e.start).toISOString()} - ${e.label}`);

let t0 = Date.now();
const seed = await updateGdelt(null, { events, seedHours });
const seedMs = Date.now() - t0;
report(`seed ${seedHours} h`, seedMs, seed);

// Pretend the 2 newest slots were never processed so the incremental run has real work to
// time (this copy double-counts those 2 slots in mood; perEvent de-duplicates by URL).
const state = JSON.parse(JSON.stringify(seed.state));
const ids = Object.keys(state.done).sort().reverse();
for (const id of ids.slice(0, 2)) delete state.done[id];

t0 = Date.now();
const inc = await updateGdelt(state, { events, maxSlots: 2 });
const incMs = Date.now() - t0;
report("incremental (maxSlots 2)", incMs, inc);

console.log("\nperEvent:");
for (const e of events) {
  const r = inc.perEvent[e.key];
  console.log(`  ${e.key} (${e.label}): ${r.articles} articles, first ${r.first ? new Date(r.first).toISOString() : "-"}`);
  for (const s of r.sample) console.log(`     ${new Date(s.t).toISOString()} ${s.source} ${s.title || ""}\n       ${s.url}`);
}

console.log(`
summary: seed ${seedHours} h ${seedMs} ms (${(JSON.stringify(seed.state).length / 1024).toFixed(1)} KB state), incremental ${incMs} ms (${(JSON.stringify(inc.state).length / 1024).toFixed(1)} KB state)`);
