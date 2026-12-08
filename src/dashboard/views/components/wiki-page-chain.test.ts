/**
 * The `<PageChain>` painter (D5 in mimir plan
 * muninn-wiki-effort-line-and-page-chain) on the server's own render, in a
 * happy-dom `Window` of the test's own (no globals). Synthetic pages.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderWikiHtml } from "../../../wiki/render.ts";
import type { WikiPageMeta } from "../../../wiki/store.ts";
import type { CrossWikiTarget } from "../../../wiki/cross-wiki.ts";
import { paintPageChains } from "./wiki-page-chain.ts";

const META: Record<string, WikiPageMeta> = Object.fromEntries(
  ["a", "b", "c", "d"].map((n) => [`plans/${n}`, { name: n, relPath: `plans/${n}.mdx`, title: n.toUpperCase() } as WikiPageMeta]),
);
const LISTING = [
  { relPath: "plans/a.mdx", plan_status: "shipped" },
  { relPath: "plans/b.mdx", plan_status: "blocked" },
  { relPath: "plans/c.mdx", plan_status: "in-flight" },
  { relPath: "plans/d.mdx" },
];
const MD = [
  '<PageChain title="Kjeden">',
  "",
  "1. [[plans/a|Alfa, 22.09]]",
  "2. [[plans/b|Beta, 23.09]]",
  "3. [Gamma, 29.09](plans/c.mdx)",
  "4. [[plans/borte|Borte, 01.10]]",
  "5. [[plans/d|Delta, 13.10]]",
  "",
  "</PageChain>",
].join("\n");

function article(): HTMLElement {
  const doc = new Window().document;
  doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(MD, (t) => META[t.replace(/\.mdx?$/, "")], { wiki: "w" })}</div>`;
  return doc.querySelector(".wiki-article") as unknown as HTMLElement;
}
const stops = (el: HTMLElement) =>
  Array.from(el.querySelectorAll(".pc-stop"), (s) => ({
    cls: s.className,
    label: s.querySelector(".pc-label")?.textContent,
    link: s.querySelector("a.pc-label")?.getAttribute("data-relpath") ?? null,
    date: s.querySelector(".pc-date")?.textContent ?? null,
  }));

describe("paintPageChains", () => {
  test("a path after the title: one stop per page by plan_status, the open page marked, a missing page grey and unlinked", () => {
    const el = article();
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/c.mdx", lang: "no" });
    const section = el.querySelector("section.page-chain")!;
    expect(section.classList.contains("pc-painted")).toBe(true);
    expect(section.children[1]!.className).toBe("pc-path");
    expect(el.querySelector(".pc-head")!.textContent).toBe("siden er nr. 3 av 5 · neste: Borte");
    expect(stops(el)).toEqual([
      { cls: "pc-stop pc-s-shipped", label: "Alfa", link: "plans/a.mdx", date: "22.09" },
      { cls: "pc-stop pc-s-blocked", label: "Beta", link: "plans/b.mdx", date: "23.09" },
      { cls: "pc-stop pc-s-in-flight here", label: "Gamma", link: null, date: "29.09" },
      { cls: "pc-stop pc-s-none pc-missing", label: "Borte", link: null, date: "01.10" },
      { cls: "pc-stop pc-s-none", label: "Delta", link: "plans/d.mdx", date: "13.10" },
    ]);
    expect(el.querySelector(".pc-stop.here .pc-here")!.textContent).toBe("denne siden");
    // The list it read is left as rendered.
    expect(el.querySelectorAll("ol.pc-list > li.pc-item")).toHaveLength(5);
  });

  test("the last page, and a page outside the chain", () => {
    const el = article();
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/d.mdx", lang: "en" });
    expect(el.querySelector(".pc-head")!.textContent).toBe("page 5 of 5");
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/x.mdx", lang: "no" });
    expect(el.querySelector(".pc-head")!.textContent).toBe("5 sider");
    expect(el.querySelectorAll(".pc-stop.here")).toHaveLength(0);
  });

  test("a repaint replaces the path from a fresher listing, never adding a second", () => {
    const el = article();
    paintPageChains(el, { pages: [], currentRelPath: "plans/a.mdx", lang: "no" });
    expect(stops(el)[1]!.cls).toBe("pc-stop pc-s-none");
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/a.mdx", lang: "no" });
    expect(el.querySelectorAll(".pc-path")).toHaveLength(1);
    expect(stops(el)[1]!.cls).toBe("pc-stop pc-s-blocked");
  });

  test("a chain in a peek card is left as it is", () => {
    const el = article();
    const peek = el.ownerDocument.createElement("div");
    peek.className = "wiki-ref-peek";
    peek.append(el.querySelector("section.page-chain")!.cloneNode(true));
    el.append(peek);
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/a.mdx", lang: "no" });
    expect(el.querySelectorAll(".pc-path")).toHaveLength(1);
    expect(peek.querySelector(".pc-path")).toBeNull();
  });

  test("only the missing-link span reads «ingen side»: a cross-wiki link keeps its link, other text is a neutral stop", () => {
    const md = [
      '<PageChain title="Blandet">',
      "",
      "1. [[plans/a|Alfa, 22.09]]",
      "2. `wiki-b/plans/x.mdx`, 25.09",
      "3. **Beta, 23.09**",
      "4. Gamma, 29.09 (denne siden)",
      "5. **Delta** (this page)",
      "6. [[plans/borte|Borte, 01.10]]",
      "",
      "</PageChain>",
    ].join("\n");
    const other: CrossWikiTarget = { wiki: "b", spellings: ["wiki-b"], page: (rel) => (rel === "plans/x.mdx" ? { relPath: rel, title: "X" } : undefined) };
    const doc = new Window().document;
    doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, (t) => META[t.replace(/\.mdx?$/, "")], { wiki: "w", crossWiki: [other] })}</div>`;
    const el = doc.querySelector(".wiki-article") as unknown as HTMLElement;
    paintPageChains(el, { pages: LISTING, currentRelPath: "plans/b.mdx", lang: "no" });
    const got = Array.from(el.querySelectorAll(".pc-stop"), (s) => ({
      cls: s.className,
      label: s.querySelector(".pc-label")?.textContent,
      href: s.querySelector("a.pc-label")?.getAttribute("href") ?? null,
      date: s.querySelector(".pc-date")?.textContent ?? null,
      dot: s.querySelector(".pc-dot")?.getAttribute("aria-label"),
    }));
    expect(got).toEqual([
      { cls: "pc-stop pc-s-shipped", label: "Alfa", href: "/wiki?wiki=w&relPath=plans%2Fa.mdx", date: "22.09", dot: "Levert" },
      { cls: "pc-stop pc-s-none pc-cross", label: "wiki-b/plans/x.mdx", href: "/wiki?wiki=b&relPath=plans%2Fx.mdx", date: "25.09", dot: "ingen status" },
      { cls: "pc-stop pc-s-none pc-text", label: "Beta", href: null, date: "23.09", dot: "ingen status" },
      { cls: "pc-stop pc-s-none pc-text", label: "Gamma", href: null, date: "29.09", dot: "ingen status" },
      { cls: "pc-stop pc-s-none pc-text", label: "Delta", href: null, date: null, dot: "ingen status" },
      { cls: "pc-stop pc-s-none pc-missing", label: "Borte", href: null, date: "01.10", dot: "ingen side" },
    ]);
    // The cross-wiki stop links out as the item did: no `wiki-link`, no `data-relpath`.
    const x = el.querySelector(".pc-cross a.pc-label")!;
    expect(x.classList.contains("wiki-xlink")).toBe(true);
    expect(x.classList.contains("wiki-link")).toBe(false);
    expect(x.hasAttribute("data-relpath")).toBe(false);
    expect(x.getAttribute("data-xwiki")).toBe("b");
    // «ingen side» is the missing span's word alone.
    expect((el.querySelector(".pc-path")!.innerHTML.match(/ingen side/g) ?? []).length).toBe(2);
  });

  test("an external link item keeps its link out: a neutral stop whose label opens the href in a new tab", () => {
    const md = ['<PageChain title="Ut">', "", "1. [[plans/a|Alfa, 22.09]]", "2. [Spec, 02.10](https://example.com/spec)", "3. [Her](#anker)", "", "</PageChain>"].join("\n");
    const doc = new Window().document;
    doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, (t) => META[t.replace(/\.mdx?$/, "")], { wiki: "w" })}</div>`;
    const el = doc.querySelector(".wiki-article") as unknown as HTMLElement;
    // Before painting, the server's list already holds the link as the reader's other external links.
    expect(el.querySelector("ol.pc-list a[href^='https:']")!.outerHTML).toBe('<a href="https://example.com/spec" target="_blank" rel="noopener">Spec, 02.10</a>');
    paintPageChains(el, { pages: LISTING, currentRelPath: null, lang: "no" });
    const stop = el.querySelectorAll(".pc-stop")[1]!;
    expect(stop.className).toBe("pc-stop pc-s-none pc-ext");
    expect(stop.querySelector(".pc-dot")!.getAttribute("aria-label")).toBe("ingen status");
    expect(stop.querySelector(".pc-date")?.textContent).toBe("02.10");
    const a = stop.querySelector("a.pc-label")!;
    expect({ text: a.textContent, href: a.getAttribute("href"), target: a.getAttribute("target"), rel: a.getAttribute("rel") }).toEqual({
      text: "Spec",
      href: "https://example.com/spec",
      target: "_blank",
      rel: "noopener",
    });
    // Out of the wiki, never read as one of its pages.
    expect(a.classList.contains("wiki-link")).toBe(false);
    expect(a.hasAttribute("data-relpath")).toBe(false);
    // An in-page anchor is no page and no link out: a text stop, as before.
    expect(el.querySelectorAll(".pc-stop")[2]!.className).toBe("pc-stop pc-s-none pc-text");
  });
});
