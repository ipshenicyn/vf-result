import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { EMPTY_INTERESTS, type UserInterests } from "./personalize";
import { STOP_WORDS } from "./text";
import {
  MAX_TOPICS,
  MAX_TOPIC_LENGTH,
  MAX_IMPLICIT_KEYWORDS,
  IMPLICIT_WEIGHT_MIN,
  IMPLICIT_WEIGHT_MAX,
  OPEN_FULLTEXT_DELTA,
  NOT_INTERESTED_DELTA,
  STORAGE_KEY,
  SIGNALS_STORAGE_KEY,
  loadInterests,
  saveInterests,
  addTopic,
  removeTopic,
  applySignal,
  loadSignals,
  saveSignals,
  hasSignal,
  markSignal,
  type ProcessedSignals,
} from "./interestsStore";

// --- Minimal in-memory Storage stub (vitest runs in a Node environment with
// no localStorage/sessionStorage). Good enough for getItem/setItem/removeItem,
// which is all this module touches.
class MemoryStorage implements Storage {
  private data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  clear(): void {
    this.data.clear();
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }

  get length(): number {
    return this.data.size;
  }
}

function installStorageStubs() {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
}

function uninstallStorageStubs() {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
}

beforeEach(() => {
  installStorageStubs();
});

afterEach(() => {
  uninstallStorageStubs();
});

// A word guaranteed to be treated as a stop word by whatever STOP_WORDS
// currently contains, regardless of the exact final wordlist.
const A_STOP_WORD = [...STOP_WORDS][0];

describe("test 7 — corrupted / foreign persisted data -> safe profile", () => {
  it("broken JSON falls back to EMPTY_INTERESTS", () => {
    localStorage.setItem(STORAGE_KEY, "{not valid json");
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });

  it("null payload falls back to EMPTY_INTERESTS", () => {
    localStorage.setItem(STORAGE_KEY, "null");
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });

  it("foreign object structure falls back to EMPTY_INTERESTS", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ foo: "bar", baz: 42 }));
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });

  it("foreign array structure falls back to EMPTY_INTERESTS", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(["not", "an", "object"]));
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });

  it("partially valid data keeps the valid part and discards the rest", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        topics: ["rust", 42, null, "webassembly"],
        implicitWeights: "not-an-object",
      })
    );
    const loaded = loadInterests();
    expect(loaded.topics).toEqual(["rust", "webassembly"]);
    expect(loaded.implicitWeights).toEqual({});
  });

  it("missing localStorage never throws and returns EMPTY_INTERESTS", () => {
    uninstallStorageStubs();
    expect(() => loadInterests()).not.toThrow();
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });
});

describe("test 8 — limits: topic count, topic length, implicit dict eviction", () => {
  it("rejects the 21st topic once MAX_TOPICS is reached", () => {
    let interests = EMPTY_INTERESTS;
    for (let i = 0; i < MAX_TOPICS; i++) {
      const next = addTopic(interests, `topic${i}`);
      expect(next).not.toBeNull();
      interests = next!;
    }
    expect(interests.topics).toHaveLength(MAX_TOPICS);
    expect(addTopic(interests, "onemore")).toBeNull();
    expect(interests.topics).toHaveLength(MAX_TOPICS);
  });

  it("accepts a topic exactly at MAX_TOPIC_LENGTH and rejects longer", () => {
    const exact = "a".repeat(MAX_TOPIC_LENGTH);
    const tooLong = "a".repeat(MAX_TOPIC_LENGTH + 1);
    expect(addTopic(EMPTY_INTERESTS, exact)).not.toBeNull();
    expect(addTopic(EMPTY_INTERESTS, tooLong)).toBeNull();
  });

  it("evicts the smallest |weight| entry deterministically once over MAX_IMPLICIT_KEYWORDS", () => {
    const implicitWeights: Record<string, number> = {};
    for (let i = 0; i < MAX_IMPLICIT_KEYWORDS; i++) {
      implicitWeights[`k${String(i).padStart(3, "0")}`] = 2;
    }
    const interests: UserInterests = { topics: [], implicitWeights };

    const updated = applySignal(interests, ["k200"], 5);

    expect(Object.keys(updated.implicitWeights)).toHaveLength(
      MAX_IMPLICIT_KEYWORDS
    );
    // k000 has the smallest |weight| tied with all the k0xx entries; ties
    // are broken lexicographically, so the smallest key is evicted first.
    expect(updated.implicitWeights["k000"]).toBeUndefined();
    expect(updated.implicitWeights["k001"]).toBe(2);
    expect(updated.implicitWeights["k200"]).toBe(5);
  });

  it("loadInterests enforces the implicit dict size limit too", () => {
    const implicitWeights: Record<string, number> = {};
    for (let i = 0; i < MAX_IMPLICIT_KEYWORDS + 1; i++) {
      implicitWeights[`k${String(i).padStart(3, "0")}`] = i === 0 ? 1 : 2;
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, topics: [], implicitWeights })
    );
    const loaded = loadInterests();
    expect(Object.keys(loaded.implicitWeights)).toHaveLength(
      MAX_IMPLICIT_KEYWORDS
    );
    expect(loaded.implicitWeights["k000"]).toBeUndefined();
  });
});

describe("test 9 — rejects empty / duplicate / stop-word-only topics", () => {
  it("rejects an empty string", () => {
    expect(addTopic(EMPTY_INTERESTS, "")).toBeNull();
  });

  it("rejects a whitespace-only string", () => {
    expect(addTopic(EMPTY_INTERESTS, "   ")).toBeNull();
  });

  it("rejects a duplicate (case/whitespace-insensitive)", () => {
    const withTopic = addTopic(EMPTY_INTERESTS, "Rust")!;
    expect(withTopic).not.toBeNull();
    expect(addTopic(withTopic, "  rust  ")).toBeNull();
    expect(addTopic(withTopic, "RUST")).toBeNull();
  });

  it("rejects a topic made up only of stop words", () => {
    expect(addTopic(EMPTY_INTERESTS, A_STOP_WORD)).toBeNull();
  });

  it("accepts a legitimate topic with clearly non-stop-word tokens", () => {
    const result = addTopic(EMPTY_INTERESTS, "webassembly");
    expect(result).not.toBeNull();
    expect(result!.topics).toContain("webassembly");
  });
});

describe("test 10 — weight clamping, exact-zero deletion, negative persistence", () => {
  it("clamps weight to IMPLICIT_WEIGHT_MAX / MIN", () => {
    const positive = applySignal(EMPTY_INTERESTS, ["rust"], IMPLICIT_WEIGHT_MAX + 100);
    expect(positive.implicitWeights["rust"]).toBe(IMPLICIT_WEIGHT_MAX);

    const negative = applySignal(EMPTY_INTERESTS, ["rust"], IMPLICIT_WEIGHT_MIN - 100);
    expect(negative.implicitWeights["rust"]).toBe(IMPLICIT_WEIGHT_MIN);
  });

  it("deletes a key only when its weight becomes exactly 0", () => {
    const withWeight = applySignal(EMPTY_INTERESTS, ["rust"], 3);
    expect(withWeight.implicitWeights["rust"]).toBe(3);

    const almostZero = applySignal(withWeight, ["rust"], -2);
    expect(almostZero.implicitWeights["rust"]).toBe(1);

    const exactlyZero = applySignal(almostZero, ["rust"], -1);
    expect(exactlyZero.implicitWeights["rust"]).toBeUndefined();
    expect("rust" in exactlyZero.implicitWeights).toBe(false);
  });

  it("keeps negative weights as a full part of the profile", () => {
    const negative = applySignal(EMPTY_INTERESTS, ["webassembly"], -4);
    expect(negative.implicitWeights["webassembly"]).toBe(-4);
  });

  it("persists negative weights through save/load", () => {
    const negative = applySignal(EMPTY_INTERESTS, ["webassembly"], -4);
    saveInterests(negative);
    const loaded = loadInterests();
    expect(loaded.implicitWeights["webassembly"]).toBe(-4);
  });
});

describe("test 11 — +3/-4 deltas, missing localStorage doesn't crash", () => {
  it("applies OPEN_FULLTEXT_DELTA (+3) to given keywords", () => {
    const result = applySignal(EMPTY_INTERESTS, ["rust", "webassembly"], OPEN_FULLTEXT_DELTA);
    expect(result.implicitWeights["rust"]).toBe(3);
    expect(result.implicitWeights["webassembly"]).toBe(3);
  });

  it("applies NOT_INTERESTED_DELTA (-4) to given keywords", () => {
    const result = applySignal(EMPTY_INTERESTS, ["rust", "webassembly"], NOT_INTERESTED_DELTA);
    expect(result.implicitWeights["rust"]).toBe(-4);
    expect(result.implicitWeights["webassembly"]).toBe(-4);
  });

  it("empty keyword list is a no-op and raises no errors", () => {
    const result = applySignal(EMPTY_INTERESTS, [], OPEN_FULLTEXT_DELTA);
    expect(result).toEqual(EMPTY_INTERESTS);
  });

  it("does not mutate its input", () => {
    const before: UserInterests = { topics: ["rust"], implicitWeights: { a: 1 } };
    const snapshot = JSON.parse(JSON.stringify(before));
    applySignal(before, ["rust", "webassembly"], OPEN_FULLTEXT_DELTA);
    expect(before).toEqual(snapshot);
  });

  it("loadInterests does not crash without localStorage and returns EMPTY_INTERESTS", () => {
    uninstallStorageStubs();
    expect(() => loadInterests()).not.toThrow();
    expect(loadInterests()).toEqual(EMPTY_INTERESTS);
  });

  it("saveInterests does not crash without localStorage", () => {
    uninstallStorageStubs();
    expect(() =>
      saveInterests({ topics: ["rust"], implicitWeights: { rust: 3 } })
    ).not.toThrow();
  });

  it("saveInterests swallows storage exceptions silently", () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota exceeded");
        },
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      } satisfies Storage,
      configurable: true,
      writable: true,
    });
    expect(() =>
      saveInterests({ topics: ["rust"], implicitWeights: {} })
    ).not.toThrow();
  });
});

describe("test 12 — signal registry (§4.5)", () => {
  it("re-marking the same item.id for the same kind is a no-op", () => {
    const marked = markSignal(loadSignals(), "positive", "item-1");
    expect(marked.positive).toEqual(["item-1"]);
    const remarked = markSignal(marked, "positive", "item-1");
    expect(remarked).toBe(marked); // same reference: true no-op
    expect(remarked.positive).toEqual(["item-1"]);
  });

  it("the same item.id can be marked independently for positive and negative", () => {
    let signals = loadSignals();
    signals = markSignal(signals, "positive", "item-1");
    signals = markSignal(signals, "negative", "item-1");
    expect(hasSignal(signals, "positive", "item-1")).toBe(true);
    expect(hasSignal(signals, "negative", "item-1")).toBe(true);
  });

  it("registry survives a simulated page reload (re-read of sessionStorage)", () => {
    let signals = loadSignals();
    signals = markSignal(signals, "positive", "item-1");
    saveSignals(signals);

    // Simulate reload: a brand-new in-memory reference to the same
    // sessionStorage-backed data, re-read from scratch.
    const reloaded = loadSignals();
    expect(hasSignal(reloaded, "positive", "item-1")).toBe(true);
    expect(hasSignal(reloaded, "negative", "item-1")).toBe(false);
  });

  it("corrupted sessionStorage falls back to an empty registry, no errors", () => {
    sessionStorage.setItem(SIGNALS_STORAGE_KEY, "{not valid json");
    expect(() => loadSignals()).not.toThrow();
    const signals = loadSignals();
    expect(signals).toEqual({ positive: [], negative: [] } satisfies ProcessedSignals);
  });

  it("foreign sessionStorage structure falls back to an empty registry", () => {
    sessionStorage.setItem(SIGNALS_STORAGE_KEY, JSON.stringify({ foo: "bar" }));
    const signals = loadSignals();
    expect(signals).toEqual({ positive: [], negative: [] });
  });

  it("unavailable sessionStorage -> empty registry, no errors, signals still usable in memory", () => {
    uninstallStorageStubs();
    expect(() => loadSignals()).not.toThrow();
    const signals = loadSignals();
    expect(signals).toEqual({ positive: [], negative: [] });

    const marked = markSignal(signals, "positive", "item-1");
    expect(hasSignal(marked, "positive", "item-1")).toBe(true);
    expect(() => saveSignals(marked)).not.toThrow();
  });
});
