// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { parseRss, parseAtom, fetchAllFeeds } from "./rss";
import { FEEDS, type FeedSource } from "./feeds";

const source: FeedSource = {
  id: "test-source",
  title: "Test Source",
  url: "https://example.com/feed",
};

function parse(xml: string): Document {
  return new DOMParser().parseFromString(xml, "text/xml");
}

describe("parseAtom", () => {
  it("maps a basic entry to a FeedItem", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Hello Atom</title>
          <id>urn:uuid:1</id>
          <link rel="alternate" href="https://example.com/hello-atom"/>
          <published>2026-06-16T09:00:00Z</published>
          <content>Full content here</content>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: "urn:uuid:1",
      title: "Hello Atom",
      link: "https://example.com/hello-atom",
      content: "Full content here",
      publishedAt: Date.parse("2026-06-16T09:00:00Z"),
      sourceId: "test-source",
      sourceTitle: "Test Source",
    });
  });

  it("falls back to summary when there is no content", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Summary only</title>
          <id>urn:uuid:2</id>
          <link href="https://example.com/summary-only"/>
          <published>2026-06-16T08:00:00Z</published>
          <summary>Just a summary</summary>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items).toHaveLength(1);
    expect(items[0].content).toBe("Just a summary");
  });

  it("picks the rel=alternate link among several", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Multi link</title>
          <id>urn:uuid:3</id>
          <link rel="self" href="https://example.com/feed/multi-link"/>
          <link rel="edit" href="https://example.com/edit/multi-link"/>
          <link rel="alternate" href="https://example.com/multi-link"/>
          <published>2026-06-16T07:00:00Z</published>
          <content>Body</content>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items[0].link).toBe("https://example.com/multi-link");
  });

  it("falls back to updated when there is no published date", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Updated only</title>
          <id>urn:uuid:4</id>
          <link rel="alternate" href="https://example.com/updated-only"/>
          <updated>2026-06-15T22:10:00Z</updated>
          <content>Body</content>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items[0].publishedAt).toBe(Date.parse("2026-06-15T22:10:00Z"));
  });

  it("uses 0 for publishedAt when the date is invalid or missing", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>No date</title>
          <id>urn:uuid:5</id>
          <link rel="alternate" href="https://example.com/no-date"/>
          <content>Body</content>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items[0].publishedAt).toBe(0);
  });

  it("returns an empty array for a feed with no entries", () => {
    const doc = parse(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
    expect(parseAtom(doc, source)).toEqual([]);
  });

  it("parses a feed whose root element carries a namespace prefix", () => {
    const doc = parse(`
      <a:feed xmlns:a="http://www.w3.org/2005/Atom">
        <a:entry>
          <a:title>Prefixed feed</a:title>
          <a:id>urn:uuid:6</a:id>
          <a:link rel="alternate" href="https://example.com/prefixed"/>
          <a:published>2026-06-16T06:00:00Z</a:published>
          <a:content>Body</a:content>
        </a:entry>
      </a:feed>
    `);
    expect(doc.documentElement.localName).toBe("feed");
    const items = parseAtom(doc, source);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Prefixed feed");
    expect(items[0].link).toBe("https://example.com/prefixed");
  });

  it("skips entries with an empty title", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title></title>
          <id>urn:uuid:7</id>
          <link rel="alternate" href="https://example.com/no-title"/>
          <published>2026-06-16T05:00:00Z</published>
          <content>Body</content>
        </entry>
        <entry>
          <title>Has a title</title>
          <id>urn:uuid:8</id>
          <link rel="alternate" href="https://example.com/has-title"/>
          <published>2026-06-16T04:00:00Z</published>
          <content>Body</content>
        </entry>
      </feed>
    `);
    const items = parseAtom(doc, source);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Has a title");
  });
});

describe("parseRss (regression)", () => {
  // Note: content:encoded uses plain (entity-escaped) text here rather than a
  // CDATA section — happy-dom's XML parser (used only in this test
  // environment; see docblock at top of file) does not handle CDATA sections
  // correctly. Real browsers do; this is a test-environment limitation, not a
  // parseRss behavior difference.
  const rssXml = `
    <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
      <channel>
        <title>Test Channel</title>
        <item>
          <title>RSS Item</title>
          <link>https://example.com/rss-item</link>
          <description>A short description</description>
          <content:encoded>&lt;p&gt;Full content&lt;/p&gt;</content:encoded>
          <pubDate>Mon, 16 Jun 2026 09:00:00 GMT</pubDate>
        </item>
      </channel>
    </rss>
  `;

  it("maps an RSS 2.0 item to a FeedItem as before", () => {
    const doc = parse(rssXml);
    const items = parseRss(doc, source);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: "https://example.com/rss-item",
      title: "RSS Item",
      link: "https://example.com/rss-item",
      content: "<p>Full content</p>",
      publishedAt: Date.parse("Mon, 16 Jun 2026 09:00:00 GMT"),
      sourceId: "test-source",
      sourceTitle: "Test Source",
    });
  });
});

describe("format dispatch", () => {
  it("an RSS document yields no Atom entries", () => {
    const doc = parse(`
      <rss version="2.0">
        <channel>
          <item><title>x</title><link>https://example.com/x</link></item>
        </channel>
      </rss>
    `);
    expect(doc.documentElement.localName).not.toBe("feed");
    expect(parseAtom(doc, source)).toEqual([]);
  });

  it("an Atom document yields no RSS items", () => {
    const doc = parse(`
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Atom only</title>
          <id>urn:uuid:9</id>
          <link rel="alternate" href="https://example.com/atom-only"/>
          <content>Body</content>
        </entry>
      </feed>
    `);
    expect(doc.documentElement.localName).toBe("feed");
    expect(parseRss(doc, source)).toEqual([]);
  });
});

describe("fetchAllFeeds (viaProxy URL construction)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("routes viaProxy sources through /proxy?url=<encoded source url>, others directly", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      text: async () => `<rss version="2.0"><channel></channel></rss>`,
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchAllFeeds();

    const calledUrls = fetchMock.mock.calls.map((call) => call[0]);
    for (const feedSource of FEEDS) {
      const expected = feedSource.viaProxy
        ? `/proxy?url=${encodeURIComponent(feedSource.url)}`
        : feedSource.url;
      expect(calledUrls).toContain(expected);
    }
  });
});
