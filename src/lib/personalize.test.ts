import { describe, it, expect } from "vitest";
import { personalize, EMPTY_INTERESTS } from "./personalize";
import type { UserInterests } from "./personalize";
import type { FeedItem } from "./types";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 6, 20); // 2026-07-20, fixed for deterministic recency tests

let counter = 0;

/** FeedItem factory: sensible defaults, override what a test cares about. */
function makeItem(overrides: Partial<FeedItem> = {}): FeedItem {
  counter += 1;
  const id = overrides.id ?? `item-${counter}`;
  return {
    id,
    title: "",
    link: `https://example.com/${id}`,
    content: "",
    publishedAt: 0,
    sourceId: "s",
    sourceTitle: "S",
    ...overrides,
  };
}

function interests(overrides: Partial<UserInterests> = {}): UserInterests {
  return { topics: [], implicitWeights: {}, ...overrides };
}

describe("personalize", () => {
  it("13. empty profile returns items in original order, recency not applied", () => {
    const stale = makeItem({ title: "old news", publishedAt: NOW - 100 * MS_PER_DAY });
    const fresh = makeItem({ title: "brand new but irrelevant", publishedAt: NOW });
    const items = [stale, fresh];

    const result = personalize(items, EMPTY_INTERESTS, NOW);

    expect(result).toEqual(items);
    expect(result[0]).toBe(stale);
    expect(result[1]).toBe(fresh);
  });

  it("14. explicit interest lifts a relevant article above an irrelevant one", () => {
    const relevant = makeItem({
      title: "Rust adoption grows",
      content: "The rust programming language rust rust community keeps growing.",
    });
    const irrelevant = makeItem({
      title: "Local weather report",
      content: "Sunny skies expected across the region this weekend weekend weekend.",
    });
    const items = [irrelevant, relevant];

    const result = personalize(items, interests({ topics: ["rust"] }), NOW);

    expect(result[0]).toBe(relevant);
    expect(result[1]).toBe(irrelevant);
  });

  it("15. a title match outranks an otherwise identical body-only match", () => {
    const titleMatch = makeItem({ title: "webassembly is here", content: "filler filler filler" });
    const bodyMatch = makeItem({ title: "announcement", content: "webassembly is here filler" });
    const items = [titleMatch, bodyMatch];

    const result = personalize(items, interests({ implicitWeights: { webassembly: 5 } }), NOW);

    expect(result[0]).toBe(titleMatch);
    expect(result[1]).toBe(bodyMatch);
  });

  it("16. positive implicit weight raises an article, negative lowers it", () => {
    const liked = makeItem({ title: "rust news", content: "rust rust rust" });
    const disliked = makeItem({ title: "webassembly news", content: "webassembly webassembly webassembly" });
    const items = [disliked, liked];

    const result = personalize(
      items,
      interests({ implicitWeights: { rust: 6, webassembly: -6 } }),
      NOW
    );

    expect(result[0]).toBe(liked);
    expect(result[1]).toBe(disliked);
  });

  it("17. a multi-word topic gets a phrase bonus on an exact substring match", () => {
    // Same tokens ("rust", "programming") in the title of both items, so the
    // token-level explicit contribution is equal; only the exact phrase
    // "rust programming" (adjacent, as typed) differs.
    const phraseMatch = makeItem({ title: "Rust programming basics" });
    const tokensOnly = makeItem({ title: "Programming with rust today" });
    const items = [tokensOnly, phraseMatch];

    const result = personalize(items, interests({ topics: ["rust programming"] }), NOW);

    expect(result[0]).toBe(phraseMatch);
    expect(result[1]).toBe(tokensOnly);
  });

  it("18. repeated term contribution is capped by MAX_TOKEN_FREQ", () => {
    const threeTimes = makeItem({ title: "a", content: "rust rust rust" });
    const fiveTimes = makeItem({ title: "b", content: "rust rust rust rust rust" });
    const items = [threeTimes, fiveTimes];

    const withThree = personalize(items, interests({ implicitWeights: { rust: 4 } }), NOW);
    const withFive = personalize([fiveTimes, threeTimes], interests({ implicitWeights: { rust: 4 } }), NOW);

    // Beyond MAX_TOKEN_FREQ, extra repeats contribute nothing: original order
    // (a stable tie-break) is preserved in both calls, i.e. scores are equal.
    expect(withThree.map((i) => i.id)).toEqual([threeTimes.id, fiveTimes.id]);
    expect(withFive.map((i) => i.id)).toEqual([fiveTimes.id, threeTimes.id]);
  });

  it("19. equal scores keep the original order (stable sort)", () => {
    const a = makeItem({ title: "quantum computing news", publishedAt: NOW - 2 * MS_PER_DAY });
    const b = makeItem({ title: "quantum computing news", publishedAt: NOW - 2 * MS_PER_DAY });
    const items = [a, b];

    const result = personalize(items, interests({ topics: ["quantum"] }), NOW);

    expect(result).toEqual([a, b]);
  });

  it("20. duplicate explicit topics don't double-count", () => {
    // "rust" appears only in `viaRust`'s title, "webassembly" only in
    // `viaImplicit`'s title, so both tokens get the same rarity multiplier
    // (df = 1 out of N = 2 items in each call). With EXPLICIT_TOPIC_WEIGHT=5,
    // TITLE_MATCH_WEIGHT=2, a correct (deduped) explicit score is
    // 5*2*1*rarity = 10*rarity, while a buggy double-count would be
    // 20*rarity. An implicit weight of 7 on "webassembly" yields
    // 7*2*1*rarity = 14*rarity, strictly between 10*rarity and 20*rarity —
    // so it only outranks the rust article if topics are *not* double-counted.
    const viaRust = makeItem({ title: "rust language update" });
    const viaImplicit = makeItem({ title: "webassembly release" });
    const items = [viaRust, viaImplicit];

    const result = personalize(
      items,
      interests({ topics: ["rust", "rust"], implicitWeights: { webassembly: 7 } }),
      NOW
    );

    expect(result[0]).toBe(viaImplicit);
    expect(result[1]).toBe(viaRust);
  });

  it("21. input array is not mutated; a negative total score sorts fine", () => {
    const disliked = makeItem({ title: "rust rust rust" });
    const neutral = makeItem({ title: "" });
    const items = [disliked, neutral];
    const snapshot = items.slice();

    const result = personalize(items, interests({ implicitWeights: { rust: -30 } }), NOW);

    expect(items).toEqual(snapshot);
    expect(items[0]).toBe(disliked);
    expect(items[1]).toBe(neutral);
    expect(result[0]).toBe(neutral);
    expect(result[1]).toBe(disliked);
  });

  it("22a. equal relevance: the fresher article ranks higher", () => {
    const older = makeItem({ title: "квантовый компьютер", publishedAt: NOW - 5 * MS_PER_DAY });
    const fresher = makeItem({ title: "квантовый компьютер", publishedAt: NOW - 1 * MS_PER_DAY });
    const items = [older, fresher];

    const result = personalize(items, interests({ topics: ["квантовый"] }), NOW);

    expect(result[0]).toBe(fresher);
    expect(result[1]).toBe(older);
  });

  it("22b. recency decays linearly up to RECENCY_DECAY_DAYS", () => {
    const day0 = makeItem({ publishedAt: NOW });
    const day5 = makeItem({ publishedAt: NOW - 5 * MS_PER_DAY });
    const day9 = makeItem({ publishedAt: NOW - 9 * MS_PER_DAY });
    // Both at/beyond the RECENCY_DECAY_DAYS horizon: f = 0 for both, so they
    // tie and the tie-break falls back to original order.
    const day10 = makeItem({ publishedAt: NOW - 10 * MS_PER_DAY });
    const day20 = makeItem({ publishedAt: NOW - 20 * MS_PER_DAY });

    // No topics/implicit weights matter here beyond having a non-empty
    // profile so recency is applied; use an implicit weight on a token that
    // appears nowhere, so relevance score is 0 for every item.
    const profile = interests({ implicitWeights: { nomatch: 5 } });

    const decay = personalize([day5, day0, day9], profile, NOW);
    expect(decay).toEqual([day0, day5, day9]);

    const boundaryTie = personalize([day20, day10], profile, NOW);
    expect(boundaryTie).toEqual([day20, day10]);
  });

  it("22c. a clearly stronger interest match stays above a fresh article without matches", () => {
    const strongMatchOld = makeItem({
      title: "rust rust rust",
      content: "rust rust rust rust rust",
      publishedAt: NOW - 9 * MS_PER_DAY,
    });
    const freshNoMatch = makeItem({ title: "unrelated fresh article", publishedAt: NOW });
    const items = [freshNoMatch, strongMatchOld];

    const result = personalize(items, interests({ implicitWeights: { rust: 10 } }), NOW);

    expect(result[0]).toBe(strongMatchOld);
    expect(result[1]).toBe(freshNoMatch);
  });

  it("23. publishedAt = 0 and future dates don't break scoring (factors 0 and 1)", () => {
    const unparsed = makeItem({ title: "rust", publishedAt: 0 });
    const future = makeItem({ title: "rust", publishedAt: NOW + 5 * MS_PER_DAY });
    const items = [unparsed, future];

    const result = personalize(items, interests({ topics: ["rust"] }), NOW);

    // Same relevance score for both (identical title); future article gets
    // the full recency bonus (f = 1), unparsed gets none (f = 0).
    expect(result[0]).toBe(future);
    expect(result[1]).toBe(unparsed);
  });
});
