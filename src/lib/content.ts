// Converts feed HTML (RSS/Atom `content:encoded`/description) into a small,
// safe React tree for the "Full text" card block — no
// dangerouslySetInnerHTML, no attributes carried over from the source feed.
//
// Only a whitelist of structural/inline tags keeps its semantics (see
// ALLOWED_TAGS). Dangerous/interactive tags (script, style, iframe, object,
// embed, form) are dropped along with their content. Everything else
// (div, span, a, ul, li, img, ...) is unwrapped: its own tag disappears but
// its children still render, so text isn't lost.
import { createElement, Fragment, type ReactNode } from "react";

const ALLOWED_TAGS: Record<string, string> = {
  p: "p",
  strong: "strong",
  b: "strong",
  em: "em",
  i: "em",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  br: "br",
};

const DROPPED_TAGS = new Set(["script", "style", "iframe", "object", "embed", "form"]);

function renderNode(node: ChildNode, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const tag = (node as Element).tagName.toLowerCase();
  if (DROPPED_TAGS.has(tag)) return null;

  if (tag === "br") return createElement("br", { key });

  const children = Array.from(node.childNodes).map((child, i) => renderNode(child, `${key}-${i}`));
  const mapped = ALLOWED_TAGS[tag];
  return createElement(mapped ?? Fragment, { key }, children);
}

// Parses `html` and returns a safe React node containing only the
// whitelisted structural/inline tags; everything else is unwrapped to plain
// text (or dropped, for script/style/iframe/object/embed/form).
export function renderFullTextHtml(html: string): ReactNode {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const nodes = Array.from(doc.body.childNodes).map((child, i) => renderNode(child, `n-${i}`));
  return createElement(Fragment, null, nodes);
}
