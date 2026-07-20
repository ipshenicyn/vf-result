// Standalone proxy server: `node server/proxy.mjs` (or `npm run proxy`).
//
// Needed for production, where GitHub Pages only serves static files and
// there's no dev server to attach a middleware to (see vite.config.ts for
// the dev-time equivalent). Point the built frontend at it via the
// VITE_PROXY_URL env var at build time (see src/lib/rss.ts).
//
// Plain node:http, no framework: this is a single route, a framework would
// be overkill and is explicitly out of scope (see the task's constraints).
//
// Importing this module has no side effects — the server only starts
// listening when the file is run directly (`node server/proxy.mjs`), not
// when imported (e.g. from tests).

import { createServer } from "node:http";
import { handleProxyRequest } from "./proxy-handler.mjs";

// Overridable via env PORT (e.g. `PORT=3000 npm run proxy`).
export const PROXY_PORT = Number(process.env.PORT) || 8787;

export function createProxyServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "", `http://${req.headers.host ?? "localhost"}`);

      if (url.pathname !== "/proxy") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }

      if (req.method !== "GET") {
        res.writeHead(405, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "method not allowed" }));
        return;
      }

      const { status, headers, body } = await handleProxyRequest(url.search.slice(1));
      res.writeHead(status, headers);
      res.end(body);
    } catch {
      // An unexpected throw here (e.g. a bug in the handler) must not crash
      // the whole process — respond 500 and move on.
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "internal error" }));
    }
  });
}

// Only start listening when this file is the entry point, so importing it
// (e.g. from a test) has no side effects.
if (import.meta.url === `file://${process.argv[1]}`) {
  createProxyServer().listen(PROXY_PORT, () => {
    console.log(`Feed proxy listening on http://localhost:${PROXY_PORT}`);
  });
}
