// Minimal static server for local preview (no Netlify CLI needed).
// /api/snapshot and /api/health serve .data/ (or $DATA_DIR), written by `npm run collect`;
// without it they return 404 and the page uses public/data/snapshot.json.
//   npm run dev   ->  http://localhost:8888
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const port = +process.env.PORT || 8888;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    const name = { "/api/snapshot": "snapshot.json", "/api/health": "health.json", "/api/history": "history.json" }[url.pathname];
    try {
      const body = await readFile(join(root, "..", process.env.DATA_DIR || ".data", name));
      res.writeHead(200, { "Content-Type": "application/json" }).end(body);
    } catch {
      res.writeHead(404).end("not available locally");
    }
    return;
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "") || "index.html";
  const file = join(root, rel.endsWith("/") || rel === "" ? "index.html" : rel);
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`Overlook preview on http://localhost:${port}`));
