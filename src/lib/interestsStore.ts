// Interest profile persistence: explicit topics + implicit keyword weights,
// stored in localStorage; plus a session-scoped registry of processed
// implicit signals (per item.id), stored in sessionStorage.
//
// Everything here is defensive: a missing/broken storage must never throw
// out of this module and must never break the feed. See §4 of the
// personalization spec for the full rules this file implements.

import { EMPTY_INTERESTS, type UserInterests } from "./personalize";
import { normalizeText, tokenize, STOP_WORDS } from "./text";

// --- Constants (store group, §14) -----------------------------------------

export const MAX_TOPICS = 20;
export const MAX_TOPIC_LENGTH = 40;
export const MAX_IMPLICIT_KEYWORDS = 200;
export const IMPLICIT_WEIGHT_MIN = -30;
export const IMPLICIT_WEIGHT_MAX = 30;
export const OPEN_FULLTEXT_DELTA = 3;
export const NOT_INTERESTED_DELTA = -4;
export const STORAGE_KEY = "vibe-feed:interests:v1";
export const SIGNALS_STORAGE_KEY = "vibe-feed:signals:v1";

// --- Shared helpers ---------------------------------------------------------

function clampWeight(value: number): number {
  return Math.min(IMPLICIT_WEIGHT_MAX, Math.max(IMPLICIT_WEIGHT_MIN, value));
}

/**
 * Enforces the implicit-dictionary size limit deterministically: entries
 * with the smallest absolute weight are evicted first; ties are broken by
 * ascending lexicographic key order (§4.3).
 */
function enforceKeywordLimit(
  weights: Record<string, number>
): Record<string, number> {
  const entries = Object.entries(weights);
  if (entries.length <= MAX_IMPLICIT_KEYWORDS) return weights;

  const sorted = [...entries].sort((a, b) => {
    const byMagnitude = Math.abs(a[1]) - Math.abs(b[1]);
    if (byMagnitude !== 0) return byMagnitude;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });

  const excess = sorted.length - MAX_IMPLICIT_KEYWORDS;
  const evicted = new Set(sorted.slice(0, excess).map(([key]) => key));

  const result: Record<string, number> = {};
  for (const [key, value] of entries) {
    if (!evicted.has(key)) result[key] = value;
  }
  return result;
}

function sanitizeTopics(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const normalized = normalizeText(entry);
    if (normalized.length === 0) continue;
    if (normalized.length > MAX_TOPIC_LENGTH) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= MAX_TOPICS) break;
  }
  return result;
}

function sanitizeImplicitWeights(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }

  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length === 0) continue;
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    const clamped = clampWeight(Math.round(raw));
    if (clamped === 0) continue;
    result[key] = clamped;
  }
  return enforceKeywordLimit(result);
}

// --- Profile persistence (§4.4) --------------------------------------------

/**
 * Loads the persisted interest profile with full validation. Any invalid
 * part is discarded independently; missing storage, broken JSON, or a
 * foreign structure all silently fall back to `EMPTY_INTERESTS`. Never
 * throws.
 */
export function loadInterests(): UserInterests {
  try {
    if (typeof localStorage === "undefined") return EMPTY_INTERESTS;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return EMPTY_INTERESTS;

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_INTERESTS;

    const candidate = parsed as Record<string, unknown>;
    return {
      topics: sanitizeTopics(candidate.topics),
      implicitWeights: sanitizeImplicitWeights(candidate.implicitWeights),
    };
  } catch {
    return EMPTY_INTERESTS;
  }
}

/** Persists the interest profile. Swallows all storage errors silently. */
export function saveInterests(interests: UserInterests): void {
  try {
    if (typeof localStorage === "undefined") return;
    const payload = JSON.stringify({
      version: 1,
      topics: interests.topics,
      implicitWeights: interests.implicitWeights,
    });
    localStorage.setItem(STORAGE_KEY, payload);
  } catch {
    // In-memory operation continues even if persistence is unavailable.
  }
}

// --- Explicit topics (§4.2) -------------------------------------------------

/**
 * Attempts to add a normalized topic. Returns `null` (no mutation, no
 * storage access) if the input is empty after normalization, too long,
 * a duplicate of an existing topic, made up entirely of stop words, or
 * would exceed the topic limit. Pure — returns a new object on success.
 */
export function addTopic(
  interests: UserInterests,
  raw: string
): UserInterests | null {
  const normalized = normalizeText(raw);
  if (normalized.length === 0) return null;
  if (normalized.length > MAX_TOPIC_LENGTH) return null;

  const tokens = tokenize(normalized);
  if (tokens.length === 0) return null;
  if (tokens.every((token) => STOP_WORDS.has(token))) return null;

  const isDuplicate = interests.topics.some(
    (topic) => normalizeText(topic) === normalized
  );
  if (isDuplicate) return null;

  if (interests.topics.length >= MAX_TOPICS) return null;

  return {
    topics: [...interests.topics, normalized],
    implicitWeights: interests.implicitWeights,
  };
}

/** Removes a topic (compared after normalization). Pure. */
export function removeTopic(
  interests: UserInterests,
  topic: string
): UserInterests {
  const normalized = normalizeText(topic);
  return {
    topics: interests.topics.filter((t) => normalizeText(t) !== normalized),
    implicitWeights: interests.implicitWeights,
  };
}

// --- Implicit signals (§4.3, §6) -------------------------------------------

/**
 * Applies a delta to each of the given keywords' implicit weight: clamp to
 * `[IMPLICIT_WEIGHT_MIN, IMPLICIT_WEIGHT_MAX]`, drop keys whose weight
 * becomes exactly 0, and evict the smallest-magnitude entries if the
 * dictionary exceeds `MAX_IMPLICIT_KEYWORDS`. Pure — no storage access, no
 * mutation of the input. An empty keyword list is a no-op.
 */
export function applySignal(
  interests: UserInterests,
  keywords: string[],
  delta: number
): UserInterests {
  if (keywords.length === 0) return interests;

  const uniqueKeywords = new Set(keywords);
  const weights: Record<string, number> = { ...interests.implicitWeights };

  for (const keyword of uniqueKeywords) {
    const current = weights[keyword] ?? 0;
    const updated = clampWeight(current + delta);
    if (updated === 0) {
      delete weights[keyword];
    } else {
      weights[keyword] = updated;
    }
  }

  return {
    topics: interests.topics,
    implicitWeights: enforceKeywordLimit(weights),
  };
}

// --- Session signal registry (§4.5) -----------------------------------------

export type SignalKind = "positive" | "negative";

export interface ProcessedSignals {
  positive: string[];
  negative: string[];
}

const EMPTY_SIGNALS: ProcessedSignals = { positive: [], negative: [] };

function sanitizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

/**
 * Loads the session registry of already-processed signal item ids.
 * Validated; falls back to an empty registry on corruption or unavailable
 * `sessionStorage`. Never throws.
 */
export function loadSignals(): ProcessedSignals {
  try {
    if (typeof sessionStorage === "undefined") return EMPTY_SIGNALS;
    const raw = sessionStorage.getItem(SIGNALS_STORAGE_KEY);
    if (raw == null) return EMPTY_SIGNALS;

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_SIGNALS;

    const candidate = parsed as Record<string, unknown>;
    return {
      positive: sanitizeIdList(candidate.positive),
      negative: sanitizeIdList(candidate.negative),
    };
  } catch {
    return EMPTY_SIGNALS;
  }
}

/** Persists the session signal registry. Swallows all storage errors silently. */
export function saveSignals(signals: ProcessedSignals): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    sessionStorage.setItem(SIGNALS_STORAGE_KEY, JSON.stringify(signals));
  } catch {
    // Ignore — the registry is a best-effort idempotency guard.
  }
}

/** Whether `itemId` has already been recorded for the given signal kind. */
export function hasSignal(
  signals: ProcessedSignals,
  kind: SignalKind,
  itemId: string
): boolean {
  return signals[kind].includes(itemId);
}

/**
 * Marks `itemId` as processed for the given signal kind. Pure; a no-op
 * (returns the same object) if already marked.
 */
export function markSignal(
  signals: ProcessedSignals,
  kind: SignalKind,
  itemId: string
): ProcessedSignals {
  if (hasSignal(signals, kind, itemId)) return signals;
  return {
    ...signals,
    [kind]: [...signals[kind], itemId],
  };
}
