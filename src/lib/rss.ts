// Fetch and parse RSS/Atom directly in the browser.
//
// THIS IS DELIBERATELY NAIVE. Sharp edges left for you:
//   1. Error handling. fetchAllFeeds below uses Promise.all — one failing feed
//      takes the whole load down (a flaky network source is enough). Consider
//      isolating failures per source.
//   2. Formats. RSS 2.0 (<item>) and Atom (<entry>) are both handled, but:
//        - <content type="xhtml"> loses its nested markup — we only read
//          textContent, not the serialized XHTML.
//        - Relative hrefs / xml:base are not resolved.
//        - RDF/RSS 1.0 feeds are out of scope and parse as empty.
//
// Most sources (see feeds.ts) load with a plain fetch — local mocks are
// served by the dev server, the network ones send CORS headers. Sources
// without CORS headers (HN, Lobsters, The Verge) are marked `viaProxy` and
// routed through server/proxy-handler.mjs instead (see PROXY_BASE below).
//
// Change it freely. This is a starting point, not a reference.

import { FEEDS, type FeedSource } from "./feeds";
import type { FeedItem } from "./types";

// Base URL for the CORS proxy (see server/proxy-handler.mjs). Defaults to the
// same-origin dev/preview middleware (vite.config.ts); override at build time
// via VITE_PROXY_URL to point at the standalone server/proxy.mjs deployment.
const PROXY_BASE = import.meta.env.VITE_PROXY_URL ?? "/proxy";

// Min meaningful words required outside <a> links (after HTML-decoding) for
// an item to be worth keeping. Filters stub items like Lobsters' description,
// which is just an <a>Comments</a> link and nothing else.
const MIN_CONTENT_WORDS = 10;

// Counts words outside <a> tags, after decoding entities. Parses `html` as
// HTML (not XML) so bare entities and unescaped markup don't throw.
function countWordsOutsideLinks(html: string): number {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("a").forEach((a) => a.remove());
  const text = doc.body.textContent ?? "";
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length;
}

// RSS 2.0: <rss><channel><item>...
export function parseRss(doc: Document, source: FeedSource): FeedItem[] {
  const items = Array.from(doc.querySelectorAll("item"));
  const result: FeedItem[] = [];
  for (const item of items) {
    const link = item.querySelector("link")?.textContent ?? "";
    // Full text: prefer content:encoded, fall back to description.
    // (getElementsByTagName handles the namespaced tag across browsers.)
    const encoded =
      item.getElementsByTagName("content:encoded")[0]?.textContent ?? "";
    const description = item.querySelector("description")?.textContent ?? "";
    const content = encoded || description;
    if (countWordsOutsideLinks(content) < MIN_CONTENT_WORDS) continue;
    result.push({
      id: link,
      title: item.querySelector("title")?.textContent ?? "(no title)",
      link,
      content,
      publishedAt: Date.parse(
        item.querySelector("pubDate")?.textContent ?? ""
      ) || 0,
      sourceId: source.id,
      sourceTitle: source.title,
    });
  }
  return result;
}

// Elements matching `name` by local name, ignoring any namespace prefix.
// Uses getElementsByTagName("*") + a filter — not querySelectorAll: CSS
// tag-name selectors are unreliable against XML documents with a (possibly
// prefixed) namespace, and a plain getElementsByTagName(name) would miss
// elements written with an explicit prefix (e.g. <a:entry> under <a:feed
// xmlns:a="...">).
function byLocalName(root: Element | Document, name: string): Element[] {
  return Array.from(root.getElementsByTagName("*")).filter(
    (el) => el.localName === name
  );
}

// Atom: <feed><entry>... (namespace http://www.w3.org/2005/Atom).
export function parseAtom(doc: Document, source: FeedSource): FeedItem[] {
  const entries = byLocalName(doc, "entry");
  const items: FeedItem[] = [];
  for (const entry of entries) {
    const title = byLocalName(entry, "title")[0]?.textContent ?? "";
    if (!title) continue; // no title → skip (nothing sane to show)

    const links = byLocalName(entry, "link");
    const linkEl =
      links.find((l) => l.getAttribute("rel") === "alternate") ??
      links.find((l) => !l.getAttribute("rel")) ??
      links[0];
    const link = linkEl?.getAttribute("href") ?? "";

    const id = byLocalName(entry, "id")[0]?.textContent ?? link;

    const content = byLocalName(entry, "content")[0]?.textContent ?? "";
    const summary = byLocalName(entry, "summary")[0]?.textContent ?? "";
    const body = content || summary;
    if (countWordsOutsideLinks(body) < MIN_CONTENT_WORDS) continue;

    const published = byLocalName(entry, "published")[0]?.textContent ?? "";
    const updated = byLocalName(entry, "updated")[0]?.textContent ?? "";

    items.push({
      id,
      title,
      link,
      content: body,
      publishedAt: Date.parse(published || updated) || 0,
      sourceId: source.id,
      sourceTitle: source.title,
    });
  }
  return items;
}

async function fetchFeed(source: FeedSource): Promise<FeedItem[]> {
  const url = source.viaProxy
    ? `${PROXY_BASE}?url=${encodeURIComponent(source.url)}`
    : source.url;
  const res = await fetch(url);
  const text = await res.text();
  const doc = new DOMParser().parseFromString(text, "text/xml");

  // Dispatch by root element. Use localName (not tagName): an Atom root can
  // carry a namespace prefix (e.g. <a:feed xmlns:a="...">).
  return doc.documentElement.localName === "feed"
    ? parseAtom(doc, source)
    : parseRss(doc, source);
}

// Loads all feeds. NAIVE: Promise.all — any failing feed takes everything down.
export async function fetchAllFeeds(): Promise<FeedItem[]> {
  const perFeed = await Promise.all(FEEDS.map(fetchFeed));
  return perFeed.flat();
}
