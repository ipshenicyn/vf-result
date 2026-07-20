// Proxy logic for CORS-less RSS/Atom sources (Hacker News, Lobsters, The
// Verge — see the comment in src/lib/feeds.ts). Some feeds don't send
// Access-Control-Allow-Origin, so a direct browser fetch fails; this module
// fetches them server-side and re-serves them with a permissive CORS header.
//
// Deliberately dependency-free ESM (.mjs), no build step: imported as-is by
// server/proxy.mjs (standalone) and vite.config.ts (dev middleware). Uses
// only node:http (in the callers) and the global fetch (Node >= 18).
//
// SSRF protection: only https URLs whose hostname exactly matches
// ALLOWED_HOSTS (no subdomains, no ports) may be fetched, and redirects are
// rejected outright (a redirecting response could otherwise be used to reach
// an disallowed host). If a source starts redirecting, update its URL in
// feeds.ts instead of loosening this check.

// Keep in sync with the `viaProxy` sources in src/lib/feeds.ts — this
// allowlist is maintained by hand, there's no automated link between the two.
export const ALLOWED_HOSTS = [
  "news.ycombinator.com",
  "lobste.rs",
  "www.theverge.com",
];

// Upstream fetch must finish within this budget, or we treat it as failed.
export const FETCH_TIMEOUT_MS = 10_000;

// Upper bound on the bytes we'll relay back to the browser. Checked after
// reading the full body (no streaming size accounting) — good enough for
// small RSS/Atom documents, not meant to defend against a hostile upstream.
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

// Fallback Content-Type when the upstream response doesn't send one.
const DEFAULT_CONTENT_TYPE = "application/xml; charset=utf-8";

// Shared shape for 403/502 error responses. ACAO is set here too (not just on
// 200): in a cross-origin standalone deployment, a response without it is
// blocked by the browser before the frontend can read its status, making an
// allowlist/upstream failure indistinguishable from a plain network error.
function errorResponse(status, message) {
  return {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
    body: JSON.stringify({ error: message }),
  };
}

/**
 * Validates and parses a proxy target URL.
 * Returns the parsed URL on success, or null if it fails any check:
 * must be a well-formed URL, https only, hostname exactly on the allowlist
 * (no subdomains), and default port only.
 * @param {string} raw
 * @returns {URL | null}
 */
export function parseAllowedUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!ALLOWED_HOSTS.includes(url.hostname)) return null;
  if (url.port !== "") return null; // only the default port (443) is allowed
  return url;
}

/**
 * Handles one `?url=...` proxy request. Transport-agnostic: doesn't know
 * about node:http or Vite — callers adapt `{ status, headers, body }` to
 * their own response API.
 * @param {string} query - the request's query string (without the leading "?")
 * @param {typeof fetch} fetchImpl - injectable for tests; defaults to global fetch
 * @returns {Promise<{ status: number, headers: Record<string, string>, body: string }>}
 */
export async function handleProxyRequest(query, fetchImpl = fetch) {
  const raw = new URLSearchParams(query).get("url");
  const target = raw ? parseAllowedUrl(raw) : null;

  if (!target) {
    return errorResponse(403, "url not allowed");
  }

  let res;
  try {
    res = await fetchImpl(target, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    // Network error, timeout, or a rejected redirect all land here.
    return errorResponse(502, "upstream failed");
  }

  if (!res.ok) {
    return errorResponse(502, "upstream failed");
  }

  const body = await res.text();
  if (Buffer.byteLength(body, "utf-8") > MAX_RESPONSE_BYTES) {
    return errorResponse(502, "upstream failed");
  }

  return {
    status: 200,
    headers: {
      // Only these two headers are forwarded — never upstream cookies or
      // any other upstream header, and no credentials in either direction.
      "Content-Type": res.headers.get("content-type") ?? DEFAULT_CONTENT_TYPE,
      "Access-Control-Allow-Origin": "*",
    },
    body,
  };
}
