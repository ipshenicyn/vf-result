import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { Connect, ViteDevServer, PreviewServer } from "vite";
import { handleProxyRequest } from "./server/proxy-handler.mjs";

// Dev/preview middleware for CORS-less sources (HN, Lobsters, The Verge —
// see src/lib/feeds.ts). Reuses the same handler as the standalone
// server/proxy.mjs, so `npm run dev` works out of the box with no second
// process; the standalone server is only needed for production (GitHub
// Pages serves static files only) and isn't available under `vite preview`.
const feedProxyPlugin = {
  name: "feed-proxy",
  configureServer(server: ViteDevServer) {
    server.middlewares.use("/proxy", proxyMiddleware);
  },
  configurePreviewServer(server: PreviewServer) {
    server.middlewares.use("/proxy", proxyMiddleware);
  },
};

const proxyMiddleware: Connect.SimpleHandleFunction = (req, res) => {
  void (async () => {
    try {
      const { search } = new URL(req.url ?? "", "http://localhost");
      const { status, headers, body } = await handleProxyRequest(search.slice(1));
      res.writeHead(status, headers);
      res.end(body);
    } catch {
      // A throw here must not take down the vite dev/preview process.
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "internal error" }));
    }
  })();
};

// Minimal config. Dev server on :5173.
// base is set for GitHub Pages (served under /vibe-feed/). Local dev is unaffected.
export default defineConfig({
  base: "/vibe-feed/",
  plugins: [react(), feedProxyPlugin],
});