// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { renderFullTextHtml } from "./content";

function render(html: string): string {
  return renderToStaticMarkup(renderFullTextHtml(html));
}

describe("renderFullTextHtml", () => {
  it("turns <p> into separate paragraphs", () => {
    expect(render("<p>First</p><p>Second</p>")).toBe("<p>First</p><p>Second</p>");
  });

  it("keeps <strong>/<b> as bold", () => {
    expect(render("<strong>bold</strong>")).toBe("<strong>bold</strong>");
    expect(render("<b>bold</b>")).toBe("<strong>bold</strong>");
  });

  it("keeps <em>/<i> as italic", () => {
    expect(render("<em>ital</em>")).toBe("<em>ital</em>");
    expect(render("<i>ital</i>")).toBe("<em>ital</em>");
  });

  it("maps headings to their compact heading tags", () => {
    expect(render("<h1>Title</h1>")).toBe("<h1>Title</h1>");
    expect(render("<h3>Sub</h3>")).toBe("<h3>Sub</h3>");
  });

  it("preserves nested allowed markup", () => {
    expect(render("<p><strong>Important</strong> text</p>")).toBe(
      "<p><strong>Important</strong> text</p>"
    );
  });

  it("renders <br> as a line break", () => {
    expect(render("Line one<br>Line two")).toBe("Line one<br/>Line two");
  });

  it("displays plain text with no HTML without losing content", () => {
    expect(render("Just plain text.")).toBe("Just plain text.");
  });

  it("unwraps unsupported containers but keeps their safe text", () => {
    expect(render("<div><span>hello</span> <section>world</section></div>")).toBe("hello world");
  });

  it("drops script/style/iframe and their content entirely", () => {
    expect(render("<script>alert(1)</script>Text")).toBe("Text");
    expect(render("<style>body{color:red}</style>Text")).toBe("Text");
    expect(render("<iframe></iframe>Text")).toBe("Text");
  });

  it("never carries over attributes, including style/onclick/href", () => {
    const html = '<p style="color:red" onclick="alert(1)" class="x">Text <a href="https://evil">link</a></p>';
    const out = render(html);
    expect(out).not.toContain("style=");
    expect(out).not.toContain("onclick=");
    expect(out).not.toContain("class=");
    expect(out).not.toContain("href=");
    expect(out).toBe("<p>Text link</p>");
  });
});
