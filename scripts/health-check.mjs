// Turns health.json into one GitHub issue labelled "health".
//
//   - data older than 2 hours, or a source that failed 3 runs in a row
//     -> open the issue (or update it when the list of problems changes)
//   - everything fine again -> comment and close it
//
// GitHub emails new issues and comments to the repository's watchers, so
// this is the alert. Runs after every collection (collect.yml) and on its
// own every hour (health.yml), which catches the collector not running.
//
//   HEALTH_FILE=data-out/health.json node scripts/health-check.mjs
//   node scripts/health-check.mjs                 (reads the published copy)
//
// Without GITHUB_TOKEN it only prints what it would do.
import { readFile } from "node:fs/promises";

const REPO = process.env.GITHUB_REPOSITORY || "zaheralkaei/overlook";
const TOKEN = process.env.GITHUB_TOKEN || "";
const LABEL = "health";
const STALE_MIN = 120;
const FAIL_RUNS = 3;
const SITE = "https://overlook-world.netlify.app";

async function loadHealth() {
  if (process.env.HEALTH_FILE) {
    try {
      return JSON.parse(await readFile(process.env.HEALTH_FILE, "utf8"));
    } catch (err) {
      return { error: `could not read ${process.env.HEALTH_FILE}: ${err.message}` };
    }
  }
  const url = `https://raw.githubusercontent.com/${REPO}/data/health.json`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return { error: `${url} answered HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    return { error: `could not fetch ${url}: ${err.message}` };
  }
}

const ago = (ms) => {
  const m = Math.round(ms / 60000);
  return m < 90 ? `${m} min` : `${(m / 60).toFixed(1)} h`;
};

/** A list of problems; `id` is stable so repeat runs don't re-alert. */
export function findProblems(health, now = Date.now()) {
  if (!health || health.error) return [{ id: "no-health", text: `Health file missing: ${health?.error || "empty"}` }];
  const out = [];
  const age = now - health.at;
  if (!(age < STALE_MIN * 60000)) {
    out.push({ id: "stale", text: `Data is ${ago(age)} old (last update ${new Date(health.at).toISOString()}). The collector hasn't published since.` });
  }
  for (const [name, s] of Object.entries(health.sources || {})) {
    if (s.failStreak >= FAIL_RUNS) {
      const since = s.lastOkAt ? `last worked ${ago(now - s.lastOkAt)} ago` : "hasn't worked yet";
      out.push({ id: `fail:${name}`, text: `**${name}** failed ${s.failStreak} runs in a row (${since}): \`${String(s.error || "no error text").replace(/`/g, "'")}\`` });
    }
  }
  return out;
}

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "overlook-health-check",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && !(method === "POST" && path === "/labels" && res.status === 422)) {
    throw new Error(`GitHub ${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  return res.status === 204 ? null : res.json();
}

const signature = (problems) => problems.map((p) => p.id).sort().join(",");
const SIG_RE = /<!-- problems: (.*?) -->/;

function issueBody(problems, health) {
  const lines = problems.map((p) => `- ${p.text}`);
  const notes = (health?.notes || []).map((n) => `- ${n.source}: ${n.message}`);
  return [
    "The Overlook collector found a problem.",
    "",
    ...lines,
    "",
    ...(notes.length ? ["Recovered on its own in the latest run:", "", ...notes, ""] : []),
    `Site: ${SITE} · [Runs](https://github.com/${REPO}/actions/workflows/collect.yml) · [health.json](https://github.com/${REPO}/blob/data/health.json)`,
    "",
    "This issue is opened and closed automatically by scripts/health-check.mjs.",
    `<!-- problems: ${signature(problems)} -->`,
  ].join("\n");
}

async function main() {
  const health = await loadHealth();
  const problems = findProblems(health);
  console.log(problems.length ? `Problems:\n${problems.map((p) => `  - ${p.text}`).join("\n")}` : "All healthy.");
  if (!TOKEN) return console.log("(no GITHUB_TOKEN: not touching issues)");

  const open = await gh("GET", `/issues?labels=${LABEL}&state=open&per_page=10`);
  const issue = open.find((i) => !i.pull_request);

  if (problems.length && !issue) {
    await gh("POST", "/labels", { name: LABEL, color: "d93f0b", description: "Opened by the data health check" });
    const created = await gh("POST", "/issues", {
      title: problems.length === 1 ? `Data problem: ${problems[0].id.replace(/^fail:/, "")}` : `Data problems (${problems.length})`,
      body: issueBody(problems, health),
      labels: [LABEL],
    });
    console.log(`Opened issue #${created.number}`);
  } else if (problems.length && issue) {
    if (issue.body?.match(SIG_RE)?.[1] === signature(problems)) return console.log(`Issue #${issue.number} already lists these problems.`);
    await gh("PATCH", `/issues/${issue.number}`, { body: issueBody(problems, health) });
    await gh("POST", `/issues/${issue.number}/comments`, { body: `The problems changed:\n\n${problems.map((p) => `- ${p.text}`).join("\n")}` });
    console.log(`Updated issue #${issue.number}`);
  } else if (!problems.length && issue) {
    await gh("POST", `/issues/${issue.number}/comments`, { body: `Recovered: everything worked in the run at ${new Date(health.at).toISOString()}. Closing.` });
    await gh("PATCH", `/issues/${issue.number}`, { state: "closed", state_reason: "completed" });
    console.log(`Closed issue #${issue.number}`);
  }
}

// Run only when started directly (tests import findProblems).
if (process.argv[1]?.endsWith("health-check.mjs")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
