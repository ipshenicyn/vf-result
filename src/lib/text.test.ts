import { describe, it, expect } from "vitest";
import {
  normalizeText,
  tokenize,
  tokenFrequencies,
  extractKeywords,
  truncateForAnalysis,
  STOP_WORDS,
  MIN_TOKEN_LENGTH,
  ANALYSIS_CHAR_LIMIT,
  MAX_TOKEN_FREQ,
  MAX_ITEM_KEYWORDS,
  KEYWORD_TITLE_BOOST,
  COMMON_TOKEN_DF_RATIO,
} from "./text";

describe("normalizeText (§7.1)", () => {
  // 1. case / extra spaces / ё-vs-е don't break matching
  it("makes case, extra whitespace and ё/е differences irrelevant", () => {
    const a = normalizeText("  Ёлка   и   ЗВЁЗДЫ  светят  ");
    const b = normalizeText("елка и звезды светят");
    expect(a).toBe(b);
    expect(a).toBe("елка и звезды светят");
  });

  it("collapses whitespace and trims", () => {
    expect(normalizeText("   Hello    World  \n\t ")).toBe("hello world");
  });

  // 2. HTML and entities stripped; empty/HTML-only input doesn't throw
  it("strips HTML tags and entities", () => {
    const html = "<p>Hello&nbsp;<b>World</b> &amp; friends</p>";
    expect(normalizeText(html)).toBe("hello world friends");
  });

  it("does not throw on empty or HTML-only input, and returns empty string", () => {
    expect(() => normalizeText("")).not.toThrow();
    expect(normalizeText("")).toBe("");
    expect(() => normalizeText("<div><span></span></div>")).not.toThrow();
    expect(normalizeText("<div><span></span></div>")).toBe("");
    expect(() => normalizeText("<p>&nbsp;&amp;</p>")).not.toThrow();
    expect(normalizeText("<p>&nbsp;&amp;</p>")).toBe("");
  });

  it("removes URLs entirely", () => {
    expect(normalizeText("see https://example.com/path?q=1 for details")).toBe(
      "see for details"
    );
    expect(normalizeText("visit www.example.com now")).toBe("visit now");
  });

  // 3. technical terms survive as single tokens
  it("keeps technical terms glued as a single token", () => {
    expect(normalizeText("C++ is great")).toContain("c++");
    expect(normalizeText("C++ is great").split(" ")).toContain("c++");
    expect(normalizeText("Learn C# today").split(" ")).toContain("c#");
    expect(normalizeText("I love Node.js and web-dev tools").split(" ")).toEqual(
      expect.arrayContaining(["node.js", "web-dev"])
    );
  });

  it("drops trailing . and - but keeps trailing + and #", () => {
    expect(normalizeText("end of sentence.")).toBe("end of sentence");
    expect(normalizeText("wait--")).toBe("wait");
    expect(normalizeText("C#")).toBe("c#");
    expect(normalizeText("C++")).toBe("c++");
  });

  it("replaces stray punctuation with spaces", () => {
    expect(normalizeText("hello, world! (foo) [bar]")).toBe("hello world foo bar");
  });
});

describe("tokenize (§7.2)", () => {
  // 3. technical terms survive tokenize as a single token (long enough ones)
  it("keeps multi-char technical terms as single tokens", () => {
    const tokens = tokenize("I love node.js and web-dev tools");
    expect(tokens).toContain("node.js");
    expect(tokens).toContain("web-dev");
  });

  // 4. RU and EN stop words filtered; short/digit-only tokens dropped
  it("filters Russian stop words", () => {
    const tokens = tokenize("я и он это который очень важный проект");
    expect(tokens).not.toContain("я");
    expect(tokens).not.toContain("и");
    expect(tokens).not.toContain("он");
    expect(tokens).not.toContain("это");
    expect(tokens).not.toContain("который");
    expect(tokens).not.toContain("очень");
    expect(tokens).toContain("важный");
    expect(tokens).toContain("проект");
  });

  it("filters English stop words", () => {
    const tokens = tokenize("this is only a new and other simple test");
    expect(tokens).not.toContain("this");
    expect(tokens).not.toContain("is");
    expect(tokens).not.toContain("only");
    expect(tokens).not.toContain("new");
    expect(tokens).not.toContain("other");
    expect(tokens).toContain("simple");
    expect(tokens).toContain("test");
  });

  it("drops tokens shorter than MIN_TOKEN_LENGTH", () => {
    const tokens = tokenize("go ab an it cat elephant");
    for (const t of tokens) {
      expect(t.length).toBeGreaterThanOrEqual(MIN_TOKEN_LENGTH);
    }
    expect(tokens).toContain("cat");
    expect(tokens).toContain("elephant");
    expect(tokens).not.toContain("go");
    expect(tokens).not.toContain("ab");
  });

  it("drops tokens with no letters (digits/signs only)", () => {
    const tokens = tokenize("2024 123 456 alpha beta");
    expect(tokens).not.toContain("2024");
    expect(tokens).not.toContain("123");
    expect(tokens).not.toContain("456");
    expect(tokens).toContain("alpha");
    expect(tokens).toContain("beta");
  });

  it("supports mixed Russian + English text", () => {
    const tokens = tokenize("Привет world это тест testing текст");
    expect(tokens).toContain("привет");
    expect(tokens).toContain("world");
    expect(tokens).toContain("тест");
    expect(tokens).toContain("testing");
    expect(tokens).toContain("текст");
  });

  it("STOP_WORDS is a reasonably large set covering both languages", () => {
    expect(STOP_WORDS.size).toBeGreaterThan(150);
    expect(STOP_WORDS.has("и")).toBe(true);
    expect(STOP_WORDS.has("the")).toBe(true);
  });
});

describe("truncateForAnalysis / ANALYSIS_CHAR_LIMIT (§7.4)", () => {
  it("truncates to ANALYSIS_CHAR_LIMIT characters", () => {
    const long = "a".repeat(ANALYSIS_CHAR_LIMIT + 500);
    const truncated = truncateForAnalysis(long);
    expect(truncated.length).toBe(ANALYSIS_CHAR_LIMIT);
  });

  it("leaves shorter text untouched", () => {
    expect(truncateForAnalysis("short text")).toBe("short text");
  });

  // 5. text truncated before tokenization: a marker word placed after the
  // limit must not survive tokenization/keyword extraction.
  it("keeps tokenization from seeing content past the limit", () => {
    const padding = "filler ".repeat(Math.ceil((ANALYSIS_CHAR_LIMIT + 50) / "filler ".length));
    const content = padding.slice(0, ANALYSIS_CHAR_LIMIT + 20) + " uniquemarkertoken";
    const tokens = tokenize(truncateForAnalysis(content));
    expect(tokens).not.toContain("uniquemarkertoken");
  });

  it("extractKeywords never returns a keyword that only appears past the analysis limit", () => {
    const padding = "filler ".repeat(Math.ceil(ANALYSIS_CHAR_LIMIT / "filler ".length) + 10);
    const content = padding.slice(0, ANALYSIS_CHAR_LIMIT + 100) + " distincttailword";
    const keywords = extractKeywords({ title: "", content });
    expect(keywords).not.toContain("distincttailword");
  });
});

describe("extractKeywords (§8)", () => {
  it("returns at most MAX_ITEM_KEYWORDS tokens", () => {
    const words = Array.from({ length: 30 }, (_, i) => `wordnumber${i}`);
    const keywords = extractKeywords({ title: "", content: words.join(" ") });
    expect(keywords.length).toBeLessThanOrEqual(MAX_ITEM_KEYWORDS);
  });

  it("boosts tokens that appear in the title", () => {
    // "alpha" appears once in title + once in body; "beta" appears twice in
    // body only. Raw frequency: alpha=2 (boosted x2 => 4), beta=2 (=>2).
    const keywords = extractKeywords({
      title: "alpha article",
      content: "alpha technology beta beta technology technology",
    });
    expect(keywords.indexOf("alpha")).toBeLessThan(keywords.indexOf("beta"));
  });

  it("caps frequency contribution at MAX_TOKEN_FREQ", () => {
    // "spam" repeats far more than MAX_TOKEN_FREQ; "unique" appears once.
    // Without a cap, spam would always outrank a rare co-occurring term with
    // higher natural frequency; with the cap, both should be selectable and
    // spam should not multiply its score beyond the cap.
    const repeated = Array.from({ length: 20 }, () => "spam").join(" ");
    const keywords = extractKeywords({
      title: "",
      content: `${repeated} unique relevant content words here today`,
    });
    // spam's effective score is capped, i.e. equivalent to exactly
    // MAX_TOKEN_FREQ occurrences, not 20.
    expect(MAX_TOKEN_FREQ).toBeLessThan(20);
    expect(keywords).toContain("spam");
    expect(keywords).toContain("unique");
  });

  it("filters out tokens that are too common across the current item set", () => {
    const items = [
      { title: "", content: "shared topic alpha detail" },
      { title: "", content: "shared topic beta detail" },
      { title: "", content: "shared topic gamma detail" },
      { title: "", content: "delta epsilon zeta" },
    ];
    // "shared" and "topic" appear in 3/4 items (0.75 > COMMON_TOKEN_DF_RATIO)
    expect(3 / items.length).toBeGreaterThan(COMMON_TOKEN_DF_RATIO);
    const keywords = extractKeywords(items[0], items);
    expect(keywords).not.toContain("shared");
    expect(keywords).not.toContain("topic");
    expect(keywords).toContain("alpha");
  });

  it("skips the document-frequency filter when allItems is omitted", () => {
    const item = { title: "", content: "shared topic alpha detail" };
    const keywords = extractKeywords(item);
    expect(keywords).toContain("shared");
    expect(keywords).toContain("topic");
  });

  it("breaks ties deterministically by first appearance order (title first, then body)", () => {
    // All single-occurrence, non-title tokens: equal score, order by
    // appearance in the body text.
    const content = "zeta yotta omega delta charlie bravo alfa golf hotel india juliet";
    const keywords = extractKeywords({ title: "", content });
    const order = content.split(" ");
    const filtered = order.filter((w) => keywords.includes(w));
    expect(keywords).toEqual(filtered.slice(0, MAX_ITEM_KEYWORDS));
  });

  it("is deterministic across repeated calls on the same input", () => {
    const item = {
      title: "breaking news today",
      content: "today the market moved and analysts reacted to breaking news",
    };
    const first = extractKeywords(item);
    const second = extractKeywords(item);
    expect(second).toEqual(first);
  });

  it("returns no keywords for an item with only stop words / digits", () => {
    const keywords = extractKeywords({ title: "и", content: "123 456 the a an" });
    expect(keywords).toEqual([]);
  });
});

describe("tokenFrequencies", () => {
  it("caps counted frequency at MAX_TOKEN_FREQ", () => {
    const freq = tokenFrequencies("apple apple apple apple apple banana");
    expect(freq.get("apple")).toBe(MAX_TOKEN_FREQ);
    expect(freq.get("banana")).toBe(1);
  });
});
