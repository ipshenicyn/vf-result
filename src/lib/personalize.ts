// Personalization layer: takes the raw aggregated feed and a model of what the
// user is interested in, and returns the feed to actually show.
//
// Deterministic ranking per §9 of the personalization spec: explicit topics,
// phrase bonuses, implicit weights and a recency factor combine into a score;
// items are sorted by score, descending, with a stable tie-break on the
// original index.

import type { FeedItem } from "./types";
import { ANALYSIS_CHAR_LIMIT, normalizeText, tokenFrequencies, tokenize } from "./text";

// A minimal interest model. Shape it however the design needs.
export interface UserInterests {
  topics: string[]; // explicit interests (cold start: empty)
  implicitWeights: Record<string, number>; // normalized token -> accumulated weight
}

export const EMPTY_INTERESTS: UserInterests = { topics: [], implicitWeights: {} };

// --- Ranking constants (§14, "personalize" group) --------------------------
// All numeric ranking parameters live here as named constants; no magic
// numbers in the scoring logic below.

/** Field weight applied to matches found in the title. */
export const TITLE_MATCH_WEIGHT = 2;
/** Field weight applied to matches found in the (truncated) body. */
export const BODY_MATCH_WEIGHT = 1;
/** Base per-token contribution of an explicit interest ("My interests" topic). */
export const EXPLICIT_TOPIC_WEIGHT = 5;
/** Bonus for an exact multi-word topic phrase found verbatim in the title. */
export const PHRASE_TITLE_BONUS = 8;
/** Bonus for an exact multi-word topic phrase found verbatim in the body. */
export const PHRASE_BODY_BONUS = 4;
/** Horizon (in days) of the linear recency decay; older articles get f = 0. */
export const RECENCY_DECAY_DAYS = 10;
/** Maximum additive bonus for a brand-new (today's) article. */
export const RECENCY_MAX_BONUS = 3;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface PreparedItem {
  titleFreq: Map<string, number>;
  bodyFreq: Map<string, number>;
  normTitle: string;
  normBody: string;
}

/**
 * Truncates raw article content to ANALYSIS_CHAR_LIMIT characters before any
 * analysis, per §7.4. Note: the current `text.ts` contract does not expose a
 * separate "plain text" extraction step ahead of normalization/tokenization,
 * so — pragmatically — the truncation is applied to the raw (HTML-ish)
 * content string here, before it is handed to normalizeText/tokenFrequencies.
 * This keeps the "at most ANALYSIS_CHAR_LIMIT chars analyzed" guarantee; it
 * may occasionally cut a few characters of markup that would otherwise be
 * stripped, which does not change the analyzed token set in practice.
 */
function truncateForAnalysis(content: string): string {
  return content.slice(0, ANALYSIS_CHAR_LIMIT);
}

function prepareItem(item: FeedItem): PreparedItem {
  const body = truncateForAnalysis(item.content);
  return {
    titleFreq: tokenFrequencies(item.title),
    bodyFreq: tokenFrequencies(body),
    normTitle: normalizeText(item.title),
    normBody: normalizeText(body),
  };
}

function isEmptyProfile(interests: UserInterests): boolean {
  return interests.topics.length === 0 && Object.keys(interests.implicitWeights).length === 0;
}

/** f = 1 − ageDays/RECENCY_DECAY_DAYS, clamped to [0, 1]; publishedAt = 0 → 0. */
function recencyFactor(publishedAt: number, now: number): number {
  if (publishedAt === 0) return 0;
  const ageDays = (now - publishedAt) / MS_PER_DAY;
  const f = 1 - ageDays / RECENCY_DECAY_DAYS;
  return Math.max(0, Math.min(1, f));
}

/**
 * Ranks the feed for the given interests. Pure and synchronous: no network,
 * no storage access, no mutation of `items`. Returns a new array containing
 * the same item objects, sorted by descending score with a stable tie-break
 * on the original index.
 *
 * `now` (unix ms, defaults to `Date.now()`) is used only for the recency
 * factor; pass it explicitly for deterministic tests.
 */
export function personalize(
  items: FeedItem[],
  interests: UserInterests,
  now: number = Date.now()
): FeedItem[] {
  // Empty profile: original order, recency not applied.
  if (isEmptyProfile(interests)) {
    return items.slice();
  }

  const n = items.length;
  const prepared = items.map(prepareItem);

  // df(t): number of items (title or body) containing token t, over the
  // current item set. Computed on the fly, memoized per call — no
  // full-feed index is kept around.
  const dfCache = new Map<string, number>();
  function df(token: string): number {
    let cached = dfCache.get(token);
    if (cached === undefined) {
      cached = 0;
      for (const p of prepared) {
        if (p.titleFreq.has(token) || p.bodyFreq.has(token)) cached++;
      }
      dfCache.set(token, cached);
    }
    return cached;
  }
  function rarity(token: string): number {
    const d = df(token);
    return d === 0 ? 0 : Math.log(1 + n / d);
  }

  // Unique explicit topic tokens (duplicate tokens across/within topics count once).
  const explicitTokens = new Set<string>();
  for (const topic of interests.topics) {
    for (const tok of tokenize(topic)) explicitTokens.add(tok);
  }

  // Multi-word topics, normalized, deduped — for the exact-phrase bonus.
  const phraseTopics = new Set(
    interests.topics.map((t) => normalizeText(t)).filter((t) => t.includes(" "))
  );

  const implicitEntries = Object.entries(interests.implicitWeights);

  function fieldContribution(freqMap: Map<string, number>, token: string, weight: number, fieldWeight: number): number {
    const freq = freqMap.get(token);
    if (!freq) return 0;
    return weight * fieldWeight * freq * rarity(token);
  }

  function scoreRelevance(p: PreparedItem): number {
    let score = 0;

    for (const tok of explicitTokens) {
      score += fieldContribution(p.titleFreq, tok, EXPLICIT_TOPIC_WEIGHT, TITLE_MATCH_WEIGHT);
      score += fieldContribution(p.bodyFreq, tok, EXPLICIT_TOPIC_WEIGHT, BODY_MATCH_WEIGHT);
    }

    for (const phrase of phraseTopics) {
      if (p.normTitle.includes(phrase)) score += PHRASE_TITLE_BONUS;
      if (p.normBody.includes(phrase)) score += PHRASE_BODY_BONUS;
    }

    for (const [tok, w] of implicitEntries) {
      score += fieldContribution(p.titleFreq, tok, w, TITLE_MATCH_WEIGHT);
      score += fieldContribution(p.bodyFreq, tok, w, BODY_MATCH_WEIGHT);
    }

    return score;
  }

  const ranked = items.map((item, index) => ({
    item,
    index,
    score: scoreRelevance(prepared[index]) + RECENCY_MAX_BONUS * recencyFactor(item.publishedAt, now),
  }));

  ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));

  return ranked.map((r) => r.item);
}
