// Text processing: normalization, tokenization, stop words, keyword extraction.
//
// Shared by explicit interests, titles, article bodies and profile keywords
// (spec §7–§8). No React/DOM — pure string logic, safe to unit-test directly.

export const MIN_TOKEN_LENGTH = 3;
export const ANALYSIS_CHAR_LIMIT = 12_000;
export const MAX_TOKEN_FREQ = 3;
export const MAX_ITEM_KEYWORDS = 10;
export const KEYWORD_TITLE_BOOST = 2;
export const COMMON_TOKEN_DF_RATIO = 0.7;

// --- Stop words (§7.3) -----------------------------------------------------
// Russian + English: prepositions, conjunctions, particles, pronouns,
// auxiliary verbs, frequent adverbs/filler words. Stored normalized (ё→е).
// Static, local, no network; extend the arrays below without touching the
// algorithm.

const RU_STOP_WORDS = [
  "и", "в", "во", "не", "что", "он", "на", "я", "с", "со", "как", "а", "то",
  "все", "она", "так", "его", "но", "да", "ты", "к", "у", "же", "вы", "за",
  "бы", "по", "только", "ее", "её", "мне", "было", "вот", "от", "меня",
  "еще", "ещё", "нет", "о", "из", "ему", "теперь", "когда", "даже", "ну",
  "вдруг", "ли", "если", "уже", "или", "ни", "быть", "был", "была", "было",
  "были", "него", "до", "вас", "нибудь", "опять", "уж", "вам", "ведь",
  "там", "потом", "себя", "ничего", "ей", "может", "они", "тут", "где",
  "есть", "надо", "ней", "для", "мы", "тебя", "их", "чем", "сам", "чтоб",
  "без", "будто", "чего", "раз", "тоже", "себе", "под", "будет", "ж",
  "тогда", "кто", "этот", "того", "потому", "этого", "какой", "совсем",
  "ним", "здесь", "этом", "один", "почти", "мой", "тем", "чтобы", "нее",
  "сейчас", "куда", "зачем", "всех", "никогда", "можно", "при", "наконец",
  "два", "об", "другой", "хоть", "после", "над", "больше", "тот", "через",
  "эти", "нас", "про", "всего", "них", "какая", "много", "разве", "три",
  "эту", "моя", "впрочем", "хорошо", "свою", "этой", "перед", "иногда",
  "лучше", "чуть", "том", "нельзя", "такой", "им", "более", "всегда",
  "конечно", "всю", "между", "это", "эта", "та", "те", "который",
  "которая", "которое", "которые", "самый", "самая", "самое", "самим",
  "самих", "весь", "вся", "всё", "свой", "своя", "своё", "свои", "мои",
  "твой", "твоя", "твое", "твои", "наш", "наша", "наше", "наши", "ваш",
  "ваша", "ваше", "ваши", "кроме", "либо", "также", "очень", "являться",
  "являются", "является", "будем", "буду", "будешь", "будете", "будут",
  "стать", "стал", "стала", "стало", "стали", "становится", "иметь",
  "имеет", "имеют", "имел", "имела", "могут", "мочь", "нужно", "нужен",
  "нужна", "нужны", "каждый", "каждая", "каждое", "каждые", "любой",
  "любая", "любое", "любые", "никакой", "некоторый", "некоторые",
  "несколько", "несмотря", "вообще", "вроде", "около", "среди", "внутри",
  "снаружи", "наружу", "вокруг", "вместо", "благодаря", "согласно",
  "вопреки", "ввиду", "вследствие", "насчет", "пожалуйста", "спасибо",
  "наверное", "действительно", "обычно", "обязательно", "возможно",
  "вероятно", "соответственно", "например", "итак", "образом", "однако",
  "кстати", "значит", "следовательно", "поэтому", "оттого", "отчего",
  "затем", "ныне", "впредь", "доныне", "доселе", "отныне", "хотя",
  "именно", "всякий", "всякая", "всякое", "всякие", "иной", "иная",
  "иное", "иные", "прочий", "прочая", "прочее", "прочие",
];

const EN_STOP_WORDS = [
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "when",
  "while", "as", "of", "at", "by", "for", "with", "about", "against",
  "between", "into", "through", "during", "before", "after", "above",
  "below", "to", "from", "up", "down", "in", "out", "on", "off", "over",
  "under", "again", "further", "once", "here", "there", "all", "any",
  "both", "each", "few", "more", "most", "other", "some", "such", "no",
  "nor", "not", "only", "own", "same", "so", "than", "too", "very", "can",
  "will", "just", "should", "now", "and", "you", "your", "yours",
  "yourself", "yourselves", "he", "him", "his", "himself", "she", "her",
  "hers", "herself", "it", "its", "itself", "they", "them", "their",
  "theirs", "themselves", "what", "which", "who", "whom", "this", "that",
  "these", "those", "am", "is", "are", "was", "were", "be", "been",
  "being", "have", "has", "had", "having", "do", "does", "did", "doing",
  "would", "could", "ought", "might", "must", "shall", "need", "dare",
  "used", "let", "get", "got", "one", "also", "may", "however", "thus",
  "therefore", "upon", "among", "within", "without", "per", "via", "etc",
  "plus", "minus", "new", "old", "many", "much", "still", "yet", "even",
  "ever", "never", "always", "often", "sometimes", "well", "back", "way",
  "because", "since", "until", "unless", "though", "although", "whether",
  "either", "neither", "whatever", "whichever", "whoever", "someone",
  "something", "somewhere", "anyone", "anything", "anywhere", "everyone",
  "everything", "everywhere", "nobody", "nothing", "nowhere",
];

/** RU + EN stop words, normalized (ё→е). Extend the arrays above to grow it. */
export const STOP_WORDS: Set<string> = new Set(
  [...RU_STOP_WORDS, ...EN_STOP_WORDS].map((w) => w.replace(/ё/g, "е"))
);

// --- Normalization (§7.1) ---------------------------------------------------

// A "word" is a run of letters/digits, optionally glued to further
// letter/digit runs by an internal `.`/`-` (e.g. "node.js", "web-dev"), plus
// an optional trailing run of `+`/`#` (e.g. "c++", "c#"). Trailing `.`/`-`
// are never part of a match, so they get dropped by the surrounding
// replace/extraction; trailing `+`/`#` are always kept.
const TOKEN_RE = /[\p{L}\p{N}]+(?:[.+#-]+[\p{L}\p{N}]+|[+#]+)*/gu;

const HTML_TAG_RE = /<[^>]*>/g;
const HTML_ENTITY_RE = /&[#a-z0-9]+;/gi;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;

/**
 * Unicode NFC, lowercase, strips HTML tags/entities and URLs, ё→е, collapses
 * punctuation/whitespace to single spaces while keeping technical terms
 * (`c++`, `c#`, `node.js`, `web-dev`) as single tokens (§7.1).
 */
export function normalizeText(input: string): string {
  let text = input.normalize("NFC").toLowerCase();
  text = text.replace(HTML_TAG_RE, " ");
  text = text.replace(HTML_ENTITY_RE, " ");
  text = text.replace(URL_RE, " ");
  text = text.replace(/ё/g, "е");
  const tokens = text.match(TOKEN_RE) ?? [];
  console.log(tokens);
  return tokens.join(" ").trim();
}

// --- Analysis limit (§7.4) --------------------------------------------------

/**
 * Truncates article body text to `ANALYSIS_CHAR_LIMIT` plain-text characters
 * before any tokenization/keyword/ranking work. Callers own applying this:
 * `extractKeywords` applies it to `content` here; `personalize.ts` applies it
 * to article bodies for ranking. It does not affect displaying the full text
 * in the UI, and it is intentionally *not* baked into `tokenize`/
 * `tokenFrequencies`, since those are also used on short strings (titles,
 * topics) where truncation is meaningless.
 */
export function truncateForAnalysis(input: string): string {
  return input.length > ANALYSIS_CHAR_LIMIT ? input.slice(0, ANALYSIS_CHAR_LIMIT) : input;
}

// --- Tokenization (§7.2) ----------------------------------------------------

const HAS_LETTER_RE = /\p{L}/u;

/**
 * Normalizes then splits on spaces. Drops tokens shorter than
 * `MIN_TOKEN_LENGTH`, tokens with no letters at all (digits/signs only), and
 * stop words. Latin and Cyrillic are both first-class; mixed text is fine.
 */
export function tokenize(input: string): string[] {
  const normalized = normalizeText(input);
  if (!normalized) return [];
  return normalized
    .split(" ")
    .filter((t) => t.length >= MIN_TOKEN_LENGTH)
    .filter((t) => HAS_LETTER_RE.test(t))
    .filter((t) => !STOP_WORDS.has(t));
}

/** Token -> frequency within `input`, capped at `MAX_TOKEN_FREQ`. */
export function tokenFrequencies(input: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokenize(input)) {
    map.set(t, Math.min((map.get(t) ?? 0) + 1, MAX_TOKEN_FREQ));
  }
  return map;
}

// --- Item keywords (§8) -----------------------------------------------------

interface KeywordCandidate {
  token: string;
  score: number;
  order: number;
}

/**
 * Extracts up to `MAX_ITEM_KEYWORDS` normalized keyword tokens for an item.
 *
 * - Source: title tokens + tokens of the body truncated to
 *   `ANALYSIS_CHAR_LIMIT` (§7.4).
 * - Per-token score = capped frequency across title+body (`MAX_TOKEN_FREQ`)
 *   times `KEYWORD_TITLE_BOOST` when the token also appears in the title.
 * - Ties are broken by first-appearance order in the text (title first, then
 *   body) for determinism.
 * - When `allItems` is given, tokens whose document frequency across it
 *   exceeds `COMMON_TOKEN_DF_RATIO` of the items are dropped as too common.
 *   When omitted, the document-frequency filter is skipped entirely.
 */
export function extractKeywords(
  item: { title: string; content: string },
  allItems?: { title: string; content: string }[]
): string[] {
  const titleTokens = tokenize(item.title);
  const bodyTokens = tokenize(truncateForAnalysis(item.content));
  const titleSet = new Set(titleTokens);

  const freq = new Map<string, number>();
  const firstSeenOrder: string[] = [];
  for (const t of [...titleTokens, ...bodyTokens]) {
    if (!freq.has(t)) {
      freq.set(t, 0);
      firstSeenOrder.push(t);
    }
    freq.set(t, Math.min((freq.get(t) ?? 0) + 1, MAX_TOKEN_FREQ));
  }

  let candidates: KeywordCandidate[] = firstSeenOrder.map((token, order) => ({
    token,
    score: (freq.get(token) ?? 0) * (titleSet.has(token) ? KEYWORD_TITLE_BOOST : 1),
    order,
  }));

  if (allItems && allItems.length > 0) {
    const n = allItems.length;
    const threshold = COMMON_TOKEN_DF_RATIO * n;
    const df = new Map<string, number>();
    for (const other of allItems) {
      const otherTokens = new Set([
        ...tokenize(other.title),
        ...tokenize(truncateForAnalysis(other.content)),
      ]);
      for (const t of otherTokens) {
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }
    candidates = candidates.filter((c) => (df.get(c.token) ?? 0) <= threshold);
  }

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);

  return candidates.slice(0, MAX_ITEM_KEYWORDS).map((c) => c.token);
}
