import { useEffect, useMemo, useRef, useState } from "react";
import { fetchAllFeeds } from "./lib/rss";
import { personalize, type UserInterests } from "./lib/personalize";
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
import { mockSummarizer, isWebGPUAvailable, getMemoryInfo, type Summarizer } from "./lib/summarizer";
import type { FeedItem } from "./lib/types";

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

function Card({
  item,
  summarizer,
  notInterestedMarked,
  onOpenFullText,
  onNotInterested,
}: {
  item: FeedItem;
  summarizer: Summarizer;
  notInterestedMarked: boolean;
  onOpenFullText: (item: FeedItem) => void;
  onNotInterested: (item: FeedItem) => void;
}) {
  const fullText = useMemo(() => toPlainText(item.content), [item.content]);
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
            <p>{fullText}</p>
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

  const feed = useMemo(() => personalize(items, snapshot), [items, snapshot]);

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
        {feed.map((item) => (
          <Card
            key={item.id}
            item={item}
            summarizer={mockSummarizer}
            notInterestedMarked={hasSignal(signals, "negative", item.id)}
            onOpenFullText={handleOpenFullText}
            onNotInterested={handleNotInterested}
          />
        ))}
      </ul>
    </main>
  );
}
