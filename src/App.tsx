import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchAllFeeds } from "./lib/rss";
import {
  rankFeed,
  isEmptyProfile,
  RECENCY_MAX_BONUS,
  type UserInterests,
  type RankedItem,
} from "./lib/personalize";
import {
  loadInterests,
  saveInterests,
  addTopic,
  removeTopic,
  applySignal,
  loadSignals,
  saveSignals,
  hasSignal,
  markSignal,
  MAX_TOPICS,
  OPEN_FULLTEXT_DELTA,
  NOT_INTERESTED_DELTA,
  type ProcessedSignals,
  type SignalKind,
} from "./lib/interestsStore";
import { extractKeywords } from "./lib/text";
import { renderFullTextHtml } from "./lib/content";
import { mockSummarizer, isWebGPUAvailable, getMemoryInfo, type Summarizer } from "./lib/summarizer";
import type { FeedItem } from "./lib/types";

// Formats a signed contribution/score with at most one decimal, "+"/"−"
// prefixes and no "-0.0" (spec §6.2).
function formatSigned(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  if (rounded === 0) return "0";
  return rounded > 0 ? `+${rounded.toFixed(1)}` : `−${Math.abs(rounded).toFixed(1)}`;
}

function formatAge(ageDays: number): string {
  if (ageDays < 1) {
    const hours = Math.max(1, Math.round(ageDays * 24));
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const rounded = Math.round(ageDays * 10) / 10;
  return `${rounded} ${rounded === 1 ? "day" : "days"}`;
}

// Two update modes (spec §10): explicit topic add/remove recompute the feed
// order immediately; implicit signals (Full text open, Not interested) update
// and persist the profile but must NOT reorder cards mid-session. This is
// implemented with a "snapshot" of interests that `personalize()` ranks
// against, updated only on explicit events (+ initial load, + fresh feed
// fetch); implicit signals write to the live `profile` state and save it,
// without touching the snapshot.

// Strip HTML to plain text for display/summarization.
function toPlainText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// Human-readable publication date; empty string when the feed had no
// parseable date (publishedAt === 0).
function formatDate(publishedAt: number): string {
  if (!publishedAt) return "";
  return new Date(publishedAt).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// Score badge + explanation popover. Score and breakdown are computed once
// per ranking pass (`rankFeed`, in `App`); this component only formats and
// displays them, plus lazily extracts the item's keywords on first open.
function ScoreIndicator({
  ranked,
  items,
  profileEmpty,
  profileDiffers,
}: {
  ranked: RankedItem;
  items: FeedItem[];
  profileEmpty: boolean;
  profileDiffers: boolean;
}) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const popoverId = useId();

  const keywords = useMemo(
    () => (open ? extractKeywords(ranked.item, items) : undefined),
    [open, ranked.item, items]
  );

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  function cancelClose() {
    window.clearTimeout(closeTimer.current);
  }
  function scheduleClose() {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  }

  const scoreLabel = formatSigned(ranked.score);
  const ariaLabel = profileEmpty
    ? "Personalization score: 0. Personalization is not active."
    : `Personalization score: ${scoreLabel}. Show explanation.`;
  const tone = ranked.score > 0 ? "score__badge--positive" : ranked.score < 0 ? "score__badge--negative" : "";

  const { explicit, phrases, implicitPositive, implicitNegative, recency } = ranked.breakdown;
  const hasInterestSignal = explicit.length > 0 || phrases.length > 0;

  return (
    <div
      className="score"
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        className={`score__badge ${tone}`}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
        onFocus={() => {
          cancelClose();
          setOpen(true);
        }}
        onBlur={scheduleClose}
      >
        {scoreLabel}
      </button>

      {open && (
        <div id={popoverId} role="dialog" className="score__popover">
          <div className="score__popover-header">
            Personalization score: <strong>{scoreLabel}</strong>
          </div>

          {profileEmpty ? (
            <p className="score__note">Add interests or interact with articles to personalize the feed.</p>
          ) : (
            <>
              <div className="score__popover-sub">
                Interest relevance: {formatSigned(ranked.relevanceScore)} · Freshness:{" "}
                {formatSigned(ranked.recencyScore)}
              </div>

              {hasInterestSignal ? (
                <section className="score__section">
                  <h4 className="score__section-title">Explicit interests</h4>
                  {explicit.map((e, i) => (
                    <div className="score__row" key={`ex-${i}`}>
                      <div className="score__row-label">
                        {e.topics.length && !(e.topics.length === 1 && e.topics[0] === e.token)
                          ? `Topic "${e.topics.join('", "')}" → token "${e.token}" · ${e.field}`
                          : `${e.token} · ${e.field}`}
                      </div>
                      <div className={`score__contribution ${e.contribution >= 0 ? "score__contribution--positive" : "score__contribution--negative"}`}>
                        {formatSigned(e.contribution)}
                      </div>
                      <div className="score__row-detail">
                        {e.baseWeight} base × {e.fieldWeight} {e.field} weight × {e.frequency} frequency ×{" "}
                        {e.rarity.toFixed(2)} rarity
                      </div>
                    </div>
                  ))}
                  {phrases.map((p, i) => (
                    <div className="score__row" key={`ph-${i}`}>
                      <div className="score__row-label">
                        “{p.topic}” · exact {p.field} phrase
                      </div>
                      <div className="score__contribution score__contribution--positive">
                        {formatSigned(p.contribution)}
                      </div>
                    </div>
                  ))}
                </section>
              ) : (
                <p className="score__note">No current interests matched this article.</p>
              )}

              {implicitPositive.length > 0 && (
                <section className="score__section">
                  <h4 className="score__section-title">Positive implicit signals</h4>
                  {implicitPositive.map((e, i) => (
                    <div className="score__row" key={`ip-${i}`}>
                      <div className="score__row-label">
                        {e.token} · {e.field}
                      </div>
                      <div className="score__contribution score__contribution--positive">
                        {formatSigned(e.contribution)}
                      </div>
                      <div className="score__row-detail">
                        weight {formatSigned(e.weight)} × {e.fieldWeight} {e.field} weight × {e.frequency} frequency ×{" "}
                        {e.rarity.toFixed(2)} rarity
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {implicitNegative.length > 0 && (
                <section className="score__section">
                  <h4 className="score__section-title">Negative implicit signals</h4>
                  {implicitNegative.map((e, i) => (
                    <div className="score__row" key={`in-${i}`}>
                      <div className="score__row-label">
                        {e.token} · {e.field}
                      </div>
                      <div className="score__contribution score__contribution--negative">
                        {formatSigned(e.contribution)}
                      </div>
                      <div className="score__row-detail">
                        weight {formatSigned(e.weight)} × {e.fieldWeight} {e.field} weight × {e.frequency} frequency ×{" "}
                        {e.rarity.toFixed(2)} rarity
                      </div>
                    </div>
                  ))}
                </section>
              )}

              <section className="score__section">
                <h4 className="score__section-title">Publication freshness</h4>
                {recency.hasDate ? (
                  <>
                    <div className="score__row-detail">
                      Published {formatDate(recency.publishedAt)} · Age: {formatAge(recency.ageDays ?? 0)}
                    </div>
                    {recency.publishedAt > Date.now() && (
                      <div className="score__row-detail">Freshness factor clamped to 1 (future-dated article).</div>
                    )}
                    <div className="score__row-detail">Freshness factor: {recency.recencyFactor.toFixed(2)}</div>
                    <div className="score__contribution score__contribution--positive">
                      {formatSigned(recency.contribution)} of maximum +{RECENCY_MAX_BONUS.toFixed(1)}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="score__row-detail">Publication date unavailable</div>
                    <div className="score__row-detail">Freshness contribution: 0</div>
                  </>
                )}
              </section>

              {profileDiffers && (
                <p className="score__note">Recent feedback will affect ranking after the next refresh.</p>
              )}
            </>
          )}

          <section className="score__section">
            <h4 className="score__section-title">Article keywords</h4>
            {keywords && keywords.length > 0 ? (
              <div className="score__keywords">{keywords.join(" · ")}</div>
            ) : (
              <p className="score__note">No usable keywords extracted</p>
            )}
            <p className="score__note">These keywords are used when you open Full text or choose Not interested.</p>
          </section>
        </div>
      )}
    </div>
  );
}

function Card({
  ranked,
  items,
  summarizer,
  notInterestedMarked,
  profileEmpty,
  profileDiffers,
  onOpenFullText,
  onNotInterested,
}: {
  ranked: RankedItem;
  items: FeedItem[];
  summarizer: Summarizer;
  notInterestedMarked: boolean;
  profileEmpty: boolean;
  profileDiffers: boolean;
  onOpenFullText: (item: FeedItem) => void;
  onNotInterested: (item: FeedItem) => void;
}) {
  const item = ranked.item;
  const fullText = useMemo(() => toPlainText(item.content), [item.content]);
  const formattedFullText = useMemo(() => renderFullTextHtml(item.content), [item.content]);
  // null = still summarizing; "" = summarizer produced nothing (block hidden).
  const [summary, setSummary] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    summarizer.summarize(fullText).then((s) => {
      if (alive) setSummary(s);
    });
    return () => {
      alive = false;
    };
  }, [fullText, summarizer]);

  function handleToggle(e: React.SyntheticEvent<HTMLDetailsElement>) {
    if (e.currentTarget.open) onOpenFullText(item);
  }

  const date = formatDate(item.publishedAt);
  const title = item.title.trim() || "(untitled)";

  return (
    <li className={notInterestedMarked ? "card card--muted" : "card"}>
      <ScoreIndicator
        ranked={ranked}
        items={items}
        profileEmpty={profileEmpty}
        profileDiffers={profileDiffers}
      />

      <div className="card__meta">
        <span className="card__source">{item.sourceTitle}</span>
        {date && (
          <time className="card__date" dateTime={new Date(item.publishedAt).toISOString()}>
            {date}
          </time>
        )}
      </div>

      {item.link ? (
        <a className="card__title" href={item.link} target="_blank" rel="noreferrer">
          {title}
        </a>
      ) : (
        <span className="card__title">{title}</span>
      )}

      {summary !== "" && (
        <div className="card__summary">
          <span className="card__summary-label">Summary</span>
          {summary ?? <span className="card__summary-pending">Summarizing…</span>}
        </div>
      )}

      {/* The "Not interested" button is a sibling of <details>, not nested
          inside <summary>, so clicking it can never trigger the details
          toggle. */}
      <div className="card__full-row">
        {fullText ? (
          <details className="card__full" onToggle={handleToggle}>
            <summary>Full text</summary>
            <div className="card__full-content">{formattedFullText}</div>
          </details>
        ) : (
          <span className="card__full card__full--empty">No full text in this feed</span>
        )}
        {item.link && (
          <a className="card__original" href={item.link} target="_blank" rel="noreferrer">
            Read original ↗
          </a>
        )}
        <button
          type="button"
          className="card__not-interested"
          disabled={notInterestedMarked}
          onClick={() => onNotInterested(item)}
        >
          {notInterestedMarked ? "Not interested ✓" : "Not interested"}
        </button>
      </div>
    </li>
  );
}

export function App() {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Live profile: reflects every change (explicit + implicit), always saved
  // to localStorage right away. Loaded once on startup.
  const [profile, setProfile] = useState<UserInterests>(() => loadInterests());
  // Ranking snapshot: only what personalize() actually sees. Updated on
  // explicit topic add/remove, on initial load, and when a fresh feed fetch
  // completes — never by implicit signals.
  const [snapshot, setSnapshot] = useState<UserInterests>(() => loadInterests());

  // Session-scoped registry of already-processed implicit signals, so
  // reopening an already-open article (or reloading the page in the same
  // tab) never double-applies a delta. Loaded once on startup.
  const [signals, setSignals] = useState<ProcessedSignals>(() => loadSignals());

  const [topicInput, setTopicInput] = useState("");
  const [isAddingInterest, setIsAddingInterest] = useState(false);

  // Keeps the latest live profile available to the (once-only) fetch effect
  // without making it re-run on every profile change.
  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    fetchAllFeeds()
      .then((fetched) => {
        setItems(fetched);
        // A fresh feed fetch is an explicit recompute point too (§10): pick
        // up whatever implicit weights have accumulated so far.
        setSnapshot(profileRef.current);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  // Score + breakdown are computed against the ranking snapshot, never the
  // live profile — otherwise the popover would explain a score that no
  // longer matches the currently-rendered card order (spec §7).
  const rankedFeed = useMemo(() => rankFeed(items, snapshot), [items, snapshot]);
  const profileEmpty = isEmptyProfile(snapshot);
  const profileDiffers = JSON.stringify(profile) !== JSON.stringify(snapshot);

  const atTopicLimit = profile.topics.length >= MAX_TOPICS;

  function handleAddTopic() {
    const next = addTopic(profile, topicInput);
    if (next === null) return; // rejected: unobtrusive no-op, input kept as-is
    saveInterests(next);
    setProfile(next);
    setSnapshot(next); // explicit event: recompute immediately
    setTopicInput("");
    setIsAddingInterest(false);
  }

  function handleRemoveTopic(topic: string) {
    const next = removeTopic(profile, topic);
    saveInterests(next);
    setProfile(next);
    setSnapshot(next); // explicit event: recompute immediately
  }

  // Shared implicit-signal handler for both card actions. Idempotent per
  // item.id + kind for the tab session; updates + saves the live profile
  // only (never the ranking snapshot).
  function applyImplicitSignal(item: FeedItem, kind: SignalKind, delta: number) {
    if (hasSignal(signals, kind, item.id)) return;

    const keywords = extractKeywords(item, items);
    const updatedProfile = applySignal(profile, keywords, delta);
    saveInterests(updatedProfile);
    setProfile(updatedProfile);

    const updatedSignals = markSignal(signals, kind, item.id);
    saveSignals(updatedSignals);
    setSignals(updatedSignals);
  }

  function handleOpenFullText(item: FeedItem) {
    applyImplicitSignal(item, "positive", OPEN_FULLTEXT_DELTA);
  }

  function handleNotInterested(item: FeedItem) {
    applyImplicitSignal(item, "negative", NOT_INTERESTED_DELTA);
  }

  return (
    <main className="app">
      <header className="app__header">
        <h1>Vibe Feed</h1>
        <span className="app__hint">
          WebGPU: {isWebGPUAvailable() ? "available" : "not available (mock LLM)"}
          {(() => {
            const { deviceMemoryGb, usedJsHeapMb } = getMemoryInfo();
            const parts: string[] = [];
            if (deviceMemoryGb !== undefined) parts.push(`~${deviceMemoryGb} GB RAM`);
            if (usedJsHeapMb !== undefined) parts.push(`${usedJsHeapMb} MB used`);
            return parts.length ? ` · ${parts.join(" · ")}` : "";
          })()}
        </span>
      </header>

      <section className="interests">
        <span className="interests__label">
          Interests{profile.topics.length ? ` (${profile.topics.length})` : ""}
        </span>

        <div className="interests__tags">
          {profile.topics.map((topic) => (
            <span key={topic} className="interests__tag">
              {topic}
              <button
                type="button"
                className="interests__tag-remove"
                aria-label={`Remove interest: ${topic}`}
                onClick={() => handleRemoveTopic(topic)}
              >
                ×
              </button>
            </span>
          ))}

          {!profile.topics.length && !isAddingInterest && (
            <span className="interests__value">none yet — cold start</span>
          )}

          {!atTopicLimit && !isAddingInterest && (
            <button
              type="button"
              className="interests__add"
              onClick={() => setIsAddingInterest(true)}
            >
              + Add
            </button>
          )}

          {isAddingInterest && (
            <input
              type="text"
              className="interests__input"
              autoFocus
              placeholder="Add an interest…"
              value={topicInput}
              onChange={(e) => setTopicInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddTopic();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setTopicInput("");
                  setIsAddingInterest(false);
                }
              }}
              onBlur={() => {
                if (!topicInput.trim()) setIsAddingInterest(false);
              }}
            />
          )}
        </div>
      </section>

      {loading && <p className="app__state">Loading feeds…</p>}
      {error && <p className="app__state app__state--error">{error}</p>}

      <ul className="feed">
        {rankedFeed.map((ranked) => (
          <Card
            key={ranked.item.id}
            ranked={ranked}
            items={items}
            summarizer={mockSummarizer}
            notInterestedMarked={hasSignal(signals, "negative", ranked.item.id)}
            profileEmpty={profileEmpty}
            profileDiffers={profileDiffers}
            onOpenFullText={handleOpenFullText}
            onNotInterested={handleNotInterested}
          />
        ))}
      </ul>
    </main>
  );
}
