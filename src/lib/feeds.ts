// Public RSS/Atom sources for the feed.
//
// NOTE (this is part of the task, not a bug): the sources are intentionally
// heterogeneous — feeds come in different formats (RSS 2.0 and Atom). The
// parser in rss.ts handles both, but is still naive in other ways (see its
// header comment).
//
// The default sources all load with a plain browser fetch (local mock is
// served by the dev server; the network ones send CORS headers). Add more if
// you like.

export interface FeedSource {
  id: string;
  title: string;
  url: string;
  // Set for sources that don't send CORS headers (see rss.ts): fetched
  // through server/proxy-handler.mjs instead of a direct browser fetch.
  // Its host MUST be in ALLOWED_HOSTS in server/proxy-handler.mjs — that
  // allowlist is maintained by hand, keep the two in sync manually.
  viaProxy?: true;
}

export const FEEDS: FeedSource[] = [
  {
    // Local mock, served by the dev server. Works offline, no network needed —
    // so the feed is alive out of the box on any machine.
    id: "local",
    title: "Local mock feed",
    url: "/vibe-feed/mock-feed.xml",
  },
  {
    // Local Atom mock, same rationale as above — also exercises the Atom
    // branch of the parser (see rss.ts) without depending on the network.
    id: "local-atom",
    title: "Local mock feed (Atom)",
    url: "/vibe-feed/mock-atom.xml",
  },
  {
    id: "github",
    title: "The GitHub Blog",
    url: "https://github.blog/feed/",
  },
  {
    id: "devto",
    title: "DEV Community",
    url: "https://dev.to/feed",
  },
  // These don't serve CORS headers, so a direct browser fetch fails — routed
  // through the proxy instead (see server/proxy-handler.mjs and rss.ts).
  {
    id: "hn",
    title: "Hacker News",
    url: "https://news.ycombinator.com/rss",
    viaProxy: true,
  },
  {
    id: "lobsters",
    title: "Lobsters",
    url: "https://lobste.rs/rss",
    viaProxy: true,
  },
  {
    id: "theverge",
    title: "The Verge",
    url: "https://www.theverge.com/rss/index.xml", // Atom, not RSS 2.0
    viaProxy: true,
  },
];
