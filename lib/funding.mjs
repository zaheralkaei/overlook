// UN OCHA Financial Tracking Service (FTS): how much each humanitarian
// response plan asked for this year, and how much it has received.
// Public API, no key: https://api.hpc.tools/docs/v1/
//
// Two HTTP calls in total (run in parallel):
//   1. /v1/public/plan/year/{year}              plans + revised requirements + countries
//   2. /v1/public/fts/flow?year={year}&groupby=plan   funding per destination plan
// "funding" is report3 (incoming funding to the plan, paid + committed, no
// pledges) - the same figure fts.unocha.org shows as "Funding" on a plan page.
// The data moves slowly (a few updates a day): refreshing every 6-12 h is plenty.
import { fetchJSON } from "./util.mjs";

const API = "https://api.hpc.tools/v1/public";
const FTS = "https://fts.unocha.org";

// FTS planType category -> short type. Plans covering several countries are
// "regional" whatever their category says.
const TYPES = {
  "humanitarian needs and response plan": "country",
  "humanitarian response plan": "country",
  "flash appeal": "flash",
  "regional response plan": "regional",
  other: "other",
};

/** Some FTS strings arrive UTF-8-decoded-as-Latin-1 ("RÃ©publique"); undo that. */
function fixMojibake(s) {
  if (!s || !/[ÃÂ][\u0080-ÿ]/.test(s)) return s;
  try {
    const fixed = Buffer.from(s, "latin1").toString("utf8");
    return fixed.includes("�") ? s : fixed;
  } catch {
    return s;
  }
}

const pct = (funding, requirements) =>
  requirements > 0 ? Math.round((funding / requirements) * 1000) / 10 : null;

/** Funding received per plan id, from the flow report grouped by plan. */
function fundingByPlan(flow) {
  const out = new Map();
  const objects = flow?.data?.report3?.fundingTotals?.objects || [];
  for (const group of objects) {
    for (const o of group.objectsBreakdown || []) {
      if (o.id == null) continue; // "Not specified"
      out.set(String(o.id), (out.get(String(o.id)) || 0) + (Number(o.totalFunding) || 0));
    }
  }
  return out;
}

/**
 * @param {{year?: number}} [opts]
 * @returns {Promise<{year:number, updated:string, plans:Array<{id:number, name:string, shortName:string, code:string, type:string, regional:boolean, countries:string[], requirements:number, funding:number, percentFunded:number|null, url:string}>, byIso3:Object<string,{plans:number[], requirements:number, funding:number, percentFunded:number|null, sharedPlans:number[]}>, totals:{requirements:number, funding:number, percentFunded:number|null}}>}
 *
 * percentFunded is 0-100 with one decimal (null when nothing was requested).
 * byIso3: requirements/funding sum only the plans whose whole appeal is in that
 * country (single-country plans). Multi-country (regional) plans cannot be
 * split per country from these totals; they are listed in `sharedPlans` and
 * also in `plans`.
 */
export async function buildFunding({ year = new Date().getUTCFullYear() } = {}) {
  const [planRes, flowRes] = await Promise.all([
    fetchJSON(`${API}/plan/year/${year}`, { timeout: 20000 }),
    fetchJSON(`${API}/fts/flow?year=${year}&groupby=plan`, { timeout: 20000 }),
  ]);
  const funded = fundingByPlan(flowRes);

  const plans = [];
  for (const p of planRes?.data || []) {
    const v = p.planVersion || {};
    const requirements = Number(p.revisedRequirements ?? p.origRequirements) || 0;
    const countries = [
      ...new Set((p.locations || []).filter((l) => l.adminLevel === 0 && l.iso3).map((l) => l.iso3)),
    ];
    // Skip placeholders such as "Global Humanitarian Overview (Plan not yet defined)".
    if (!requirements && !countries.length) continue;
    const typeLabel = (p.categories || []).find((c) => c.group === "planType")?.name || "Other";
    let type = TYPES[typeLabel.toLowerCase()] || "other";
    if (countries.length > 1) type = "regional";
    const funding = funded.get(String(p.id)) || 0;
    plans.push({
      id: p.id,
      name: fixMojibake(v.name || ""),
      shortName: fixMojibake(v.shortName || ""),
      code: v.code || null,
      type,
      regional: type === "regional" || countries.length > 1,
      countries,
      requirements,
      funding,
      percentFunded: pct(funding, requirements),
      url: `${FTS}/plans/${p.id}/summary`,
    });
  }
  plans.sort((a, b) => b.requirements - a.requirements);

  const byIso3 = {};
  for (const p of plans) {
    for (const iso of p.countries) {
      const c = (byIso3[iso] ||= { plans: [], requirements: 0, funding: 0, percentFunded: null, sharedPlans: [] });
      c.plans.push(p.id);
      if (p.countries.length === 1) {
        c.requirements += p.requirements;
        c.funding += p.funding;
      } else {
        c.sharedPlans.push(p.id);
      }
    }
  }
  for (const c of Object.values(byIso3)) c.percentFunded = pct(c.funding, c.requirements);

  const req = plans.reduce((s, p) => s + p.requirements, 0);
  const fun = plans.reduce((s, p) => s + p.funding, 0);
  return {
    year,
    updated: new Date().toISOString(),
    plans,
    byIso3,
    totals: { requirements: req, funding: fun, percentFunded: pct(fun, req) },
  };
}
