// Personalization layer: takes the raw aggregated feed and a model of what the
// user is interested in, and returns the feed to actually show.
//
// Deterministic ranking per §9 of the personalization spec: explicit topics,
// phrase bonuses, implicit weights and a recency factor combine into a score;
// items are sorted by score, descending, with a stable tie-break on the
// original index.
//
// `rankFeed()` is the single source of truth for that score: it returns, per
// item, the exact number used to sort plus a full breakdown of what produced
// it. `personalize()` delegates to it and returns just the ranked items, so
// the UI can never show an explanation that disagrees with the actual order.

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

/** True when there is nothing to personalize against yet (cold start). */
export function isEmptyProfile(interests: UserInterests): boolean {
  return interests.topics.length === 0 && Object.keys(interests.implicitWeights).length === 0;
}

/** f = 1 − ageDays/RECENCY_DECAY_DAYS, clamped to [0, 1]; publishedAt = 0 → 0. */
function recencyFactor(publishedAt: number, now: number): number {
  if (publishedAt === 0) return 0;
  const ageDays = (now - publishedAt) / MS_PER_DAY;
  const f = 1 - ageDays / RECENCY_DECAY_DAYS;
  return Math.max(0, Math.min(1, f));
}

// --- Explainable ranking -----------------------------------------------------
// Types describing exactly which signals produced an item's score, for the
// "why this article" popover. Every number here is an unrounded contribution
// to `RankedItem.score`; the UI formats for display, it never re-derives.

export type MatchField = "title" | "body";

export interface ExplicitTokenContribution {
  /** User-entered topic(s) that tokenize to this token (may differ from it). */
  topics: string[];
  token: string;
  field: MatchField;
  /** Capped frequency (MAX_TOKEN_FREQ) of the token in this field. */
  frequency: number;
  fieldWeight: number;
  rarity: number;
  baseWeight: number;
  contribution: number;
}

export interface PhraseContribution {
  /** Original user topic text (the phrase, before normalization). */
  topic: string;
  /** Normalized phrase actually matched against the field. */
  phrase: string;
  field: MatchField;
  bonus: number;
  contribution: number;
}

export interface ImplicitTokenContribution {
  token: string;
  /** Raw stored implicit weight (sign determines positive/negative bucket). */
  weight: number;
  field: MatchField;
  frequency: number;
  fieldWeight: number;
  rarity: number;
  contribution: number;
}

export interface RecencyBreakdown {
  publishedAt: number;
  hasDate: boolean;
  /** Age in days at the time of ranking; null when publishedAt is unknown. */
  ageDays: number | null;
  recencyFactor: number;
  maxBonus: number;
  contribution: number;
}

export interface ScoreBreakdown {
  explicit: ExplicitTokenContribution[];
  phrases: PhraseContribution[];
  implicitPositive: ImplicitTokenContribution[];
  implicitNegative: ImplicitTokenContribution[];
  recency: RecencyBreakdown;
}

export interface RankedItem {
  item: FeedItem;
  originalIndex: number;
  /** Exactly the number items are sorted by: relevanceScore + recencyScore. */
  score: number;
  relevanceScore: number;
  recencyScore: number;
  breakdown: ScoreBreakdown;
}

function emptyRecencyBreakdown(publishedAt: number): RecencyBreakdown {
  return {
    publishedAt,
    hasDate: publishedAt !== 0,
    ageDays: null,
    recencyFactor: 0,
    maxBonus: RECENCY_MAX_BONUS,
    contribution: 0,
  };
}

interface FieldHit {
  frequency: number;
  rarity: number;
  contribution: number;
}

/**
 * Ranks the feed for the given interests and returns, per item, both the
 * score used to sort and a full breakdown of what produced it. Pure and
 * synchronous: no network, no storage access, no mutation of `items`.
 *
 * `now` (unix ms, defaults to `Date.now()`) is used only for the recency
 * factor; pass it explicitly for deterministic tests/snapshots.
 */
export function rankFeed(
  items: FeedItem[],
  interests: UserInterests,
  now: number = Date.now()
): RankedItem[] {
  // Empty profile: original order, no recency, no contributions to explain.
  if (isEmptyProfile(interests)) {
    return items.map((item, originalIndex) => ({
      item,
      originalIndex,
      score: 0,
      relevanceScore: 0,
      recencyScore: 0,
      breakdown: {
        explicit: [],
        phrases: [],
        implicitPositive: [],
        implicitNegative: [],
        recency: emptyRecencyBreakdown(item.publishedAt),
      },
    }));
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

  // Unique explicit topic tokens, each mapped to the user topic(s) it came
  // from (duplicate tokens across/within topics still count once).
  const explicitTokenTopics = new Map<string, Set<string>>();
  for (const topic of interests.topics) {
    for (const tok of tokenize(topic)) {
      let topics = explicitTokenTopics.get(tok);
      if (!topics) {
        topics = new Set();
        explicitTokenTopics.set(tok, topics);
      }
      topics.add(topic);
    }
  }

  // Multi-word topics, normalized + deduped, with one original topic string
  // kept for display — for the exact-phrase bonus.
  const phraseTopics = new Map<string, string>();
  for (const topic of interests.topics) {
    const normalized = normalizeText(topic);
    if (normalized.includes(" ") && !phraseTopics.has(normalized)) {
      phraseTopics.set(normalized, topic);
    }
  }

  const implicitEntries = Object.entries(interests.implicitWeights);

  function fieldHit(freqMap: Map<string, number>, token: string, weight: number, fieldWeight: number): FieldHit | null {
    const freq = freqMap.get(token);
    if (!freq) return null;
    const r = rarity(token);
    return { frequency: freq, rarity: r, contribution: weight * fieldWeight * r * freq };
  }

  function rankOne(item: FeedItem, originalIndex: number, p: PreparedItem): RankedItem {
    const explicit: ExplicitTokenContribution[] = [];
    const phrases: PhraseContribution[] = [];
    const implicitPositive: ImplicitTokenContribution[] = [];
    const implicitNegative: ImplicitTokenContribution[] = [];
    let relevanceScore = 0;

    for (const [tok, topicSet] of explicitTokenTopics) {
      const fields: [Map<string, number>, MatchField, number][] = [
        [p.titleFreq, "title", TITLE_MATCH_WEIGHT],
        [p.bodyFreq, "body", BODY_MATCH_WEIGHT],
      ];
      for (const [freqMap, field, fieldWeight] of fields) {
        const hit = fieldHit(freqMap, tok, EXPLICIT_TOPIC_WEIGHT, fieldWeight);
        if (!hit) continue;
        relevanceScore += hit.contribution;
        if (hit.contribution === 0) continue;
        explicit.push({
          topics: [...topicSet],
          token: tok,
          field,
          frequency: hit.frequency,
          fieldWeight,
          rarity: hit.rarity,
          baseWeight: EXPLICIT_TOPIC_WEIGHT,
          contribution: hit.contribution,
        });
      }
    }

    for (const [phrase, topic] of phraseTopics) {
      if (p.normTitle.includes(phrase)) {
        phrases.push({ topic, phrase, field: "title", bonus: PHRASE_TITLE_BONUS, contribution: PHRASE_TITLE_BONUS });
        relevanceScore += PHRASE_TITLE_BONUS;
      }
      if (p.normBody.includes(phrase)) {
        phrases.push({ topic, phrase, field: "body", bonus: PHRASE_BODY_BONUS, contribution: PHRASE_BODY_BONUS });
        relevanceScore += PHRASE_BODY_BONUS;
      }
    }

    for (const [tok, weight] of implicitEntries) {
      const fields: [Map<string, number>, MatchField, number][] = [
        [p.titleFreq, "title", TITLE_MATCH_WEIGHT],
        [p.bodyFreq, "body", BODY_MATCH_WEIGHT],
      ];
      for (const [freqMap, field, fieldWeight] of fields) {
        const hit = fieldHit(freqMap, tok, weight, fieldWeight);
        if (!hit) continue;
        relevanceScore += hit.contribution;
        if (hit.contribution === 0) continue;
        const entry: ImplicitTokenContribution = {
          token: tok,
          weight,
          field,
          frequency: hit.frequency,
          fieldWeight,
          rarity: hit.rarity,
          contribution: hit.contribution,
        };
        (hit.contribution > 0 ? implicitPositive : implicitNegative).push(entry);
      }
    }

    const factor = recencyFactor(item.publishedAt, now);
    const recencyScore = RECENCY_MAX_BONUS * factor;

    return {
      item,
      originalIndex,
      score: relevanceScore + recencyScore,
      relevanceScore,
      recencyScore,
      breakdown: {
        explicit,
        phrases,
        implicitPositive,
        implicitNegative,
        recency: {
          publishedAt: item.publishedAt,
          hasDate: item.publishedAt !== 0,
          ageDays: item.publishedAt === 0 ? null : (now - item.publishedAt) / MS_PER_DAY,
          recencyFactor: factor,
          maxBonus: RECENCY_MAX_BONUS,
          contribution: recencyScore,
        },
      },
    };
  }

  const ranked = items.map((item, index) => rankOne(item, index, prepared[index]));

  ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.originalIndex - b.originalIndex));

  return ranked;
}

/**
 * Ranks the feed for the given interests. Pure and synchronous: no network,
 * no storage access, no mutation of `items`. Returns a new array containing
 * the same item objects, sorted by descending score with a stable tie-break
 * on the original index. Thin wrapper over `rankFeed()` — see it for the
 * full per-item score breakdown.
 */
export function personalize(
  items: FeedItem[],
  interests: UserInterests,
  now: number = Date.now()
): FeedItem[] {
  return rankFeed(items, interests, now).map((r) => r.item);
}
