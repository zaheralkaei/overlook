// A {get, set} store that keeps each key as one JSON file in a folder.
// On GitHub Actions the folder is a checkout of the `data` branch, so whatever
// the collector saves here is published when the workflow commits it.
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function fileStore(dir) {
  const file = (key) => join(dir, `${key}.json`);
  return {
    dir,
    async get(key) {
      try {
        return JSON.parse(await readFile(file(key), "utf8"));
      } catch {
        return null;
      }
    },
    /** Keys in a sub-folder, sorted ("history" -> ["history/2026-12-13", ...]). */
    async list(prefix) {
      const names = await readdir(join(dir, prefix)).catch(() => []);
      return names.filter((n) => n.endsWith(".json")).sort().map((n) => `${prefix}/${n.slice(0, -5)}`);
    },
    async set(key, value) {
      const f = file(key);
      await mkdir(join(f, ".."), { recursive: true });
      // Write then rename, so a crash never leaves half a file behind.
      await writeFile(`${f}.tmp`, JSON.stringify(value));
      await rename(`${f}.tmp`, f);
    },
  };
}
