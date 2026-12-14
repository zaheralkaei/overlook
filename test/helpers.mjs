// Test helpers: read fixtures, and replace fetch with saved responses.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fixture = (name) => readFileSync(join(dir, name), "utf8");
export const fixtureJSON = (name) => JSON.parse(fixture(name));

/**
 * routes: [[substring or RegExp, body string | object | Error]].
 * Unmatched URLs fail, so a test never reaches the network.
 */
export function mockFetch(routes) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    const hit = routes.find(([m]) => (m instanceof RegExp ? m.test(u) : u.includes(m)));
    if (!hit) throw new Error(`unexpected fetch in test: ${u}`);
    const body = hit[1];
    if (body instanceof Error) throw body;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}

/** In-memory store with the same get/set as lib/filestore.mjs. */
export function memStore(init = {}) {
  const m = structuredClone(init);
  return { get: async (k) => m[k], set: async (k, v) => (m[k] = v), data: m };
}
