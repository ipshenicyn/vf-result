import { describe, it, expect, vi } from "vitest";
import {
  ALLOWED_HOSTS,
  MAX_RESPONSE_BYTES,
  parseAllowedUrl,
  handleProxyRequest,
} from "./proxy-handler.mjs";

describe("parseAllowedUrl", () => {
  it("accepts a valid https URL for an allowlisted host", () => {
    const url = parseAllowedUrl("https://lobste.rs/rss");
    expect(url).toBeInstanceOf(URL);
    expect(url.hostname).toBe("lobste.rs");
  });

  it("accepts every host in ALLOWED_HOSTS", () => {
    for (const host of ALLOWED_HOSTS) {
      expect(parseAllowedUrl(`https://${host}/feed`)).toBeInstanceOf(URL);
    }
  });

  it("rejects http (non-https)", () => {
    expect(parseAllowedUrl("http://lobste.rs/rss")).toBeNull();
  });

  it("rejects a foreign host", () => {
    expect(parseAllowedUrl("https://example.com/")).toBeNull();
  });

  it("rejects a subdomain of an allowed host", () => {
    expect(parseAllowedUrl("https://evil.lobste.rs/rss")).toBeNull();
  });

  it("rejects a non-default port", () => {
    expect(parseAllowedUrl("https://lobste.rs:8443/rss")).toBeNull();
  });

  it("rejects a garbage string that isn't a URL", () => {
    expect(parseAllowedUrl("not a url")).toBeNull();
  });

  it("rejects file: scheme", () => {
    expect(parseAllowedUrl("file:///etc/passwd")).toBeNull();
  });

  it("rejects javascript: scheme", () => {
    expect(parseAllowedUrl("javascript:alert(1)")).toBeNull();
  });
});

function jsonHeaders(res) {
  return res.headers["Content-Type"];
}

describe("handleProxyRequest", () => {
  it("returns 403 when the url param is missing", async () => {
    const fetchImpl = vi.fn();
    const res = await handleProxyRequest("", fetchImpl);
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: "url not allowed" });
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns 403 when the url param is disallowed", async () => {
    const fetchImpl = vi.fn();
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://example.com/")}`,
      fetchImpl
    );
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: "url not allowed" });
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns 200 with the upstream body, CORS header, and upstream content-type", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("<rss><channel/></rss>", {
        status: 200,
        headers: { "Content-Type": "application/rss+xml" },
      })
    );
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://lobste.rs/rss")}`,
      fetchImpl
    );
    expect(res.status).toBe(200);
    expect(res.body).toBe("<rss><channel/></rss>");
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(jsonHeaders(res)).toBe("application/rss+xml");

    // Redirects disallowed, timeout enforced, correct target passed through.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [calledUrl, opts] = fetchImpl.mock.calls[0];
    expect(String(calledUrl)).toBe("https://lobste.rs/rss");
    expect(opts.redirect).toBe("error");
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });

  it("falls back to the default content type when upstream sends none", async () => {
    // A plain fake response object (not the real Response constructor): the
    // latter auto-fills Content-Type for string bodies, which would defeat
    // the point of this test (upstream sending no Content-Type at all).
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => "<feed/>",
    });
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://lobste.rs/rss")}`,
      fetchImpl
    );
    expect(res.status).toBe(200);
    expect(jsonHeaders(res)).toBe("application/xml; charset=utf-8");
  });

  it("returns 502 when upstream responds with a non-2xx status", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("oops", { status: 500 }));
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://lobste.rs/rss")}`,
      fetchImpl
    );
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toEqual({ error: "upstream failed" });
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
  });

  it("returns 502 when the fetch rejects (network error, timeout, or redirect)", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("network error"));
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://lobste.rs/rss")}`,
      fetchImpl
    );
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toEqual({ error: "upstream failed" });
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
  });

  it("returns 502 when the body exceeds MAX_RESPONSE_BYTES", async () => {
    const oversized = "x".repeat(MAX_RESPONSE_BYTES + 1);
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(oversized, { status: 200 })
    );
    const res = await handleProxyRequest(
      `url=${encodeURIComponent("https://lobste.rs/rss")}`,
      fetchImpl
    );
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toEqual({ error: "upstream failed" });
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
  });
});
