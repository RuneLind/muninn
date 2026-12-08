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

// ── What an item holds decides its stop (class check, PR #962 fix round 3) ──
//
// Link kind × composition, rendered by the server and painted, every cell
// against the oracle below. The oracle reads only the cell's own parts (the text
// each part shows, its href, its relPath), never the painter:
//  - alone, alone + «, dd.mm», alone + «(denne siden)»: the link's own kind and
//    text; any other composition is a text stop whose label shows every part.
//  - a text stop keeps every anchor the server rendered in the item; a single
//    page, cross or external stop keeps its one link; nothing else links.
//  - `data-relpath` only where a page of this wiki is linked.
// Dropped: no link × {leading text, trailing text, two links, + an external}
// (an item with no link has nothing to lead or trail, and «+ an external» is the
// external × leading-text cell); https × «+ an external» (the same as «two
// https links»).
type Part = { md: string; text: string; href: string | null; rel: string | null };
type LinkKind = "page" | "missing" | "cross" | "https" | "http" | "anchor" | "js" | "none";
const PARTS: Record<LinkKind, [Part, Part]> = {
  page: [
    { md: "[[plans/a|Alfa]]", text: "Alfa", href: "/wiki?wiki=w&relPath=plans%2Fa.mdx", rel: "plans/a.mdx" },
    { md: "[[plans/b|Beta]]", text: "Beta", href: "/wiki?wiki=w&relPath=plans%2Fb.mdx", rel: "plans/b.mdx" },
  ],
  missing: [
    { md: "[[plans/nei|Nei]]", text: "Nei", href: null, rel: null },
    { md: "[[plans/borte|Borte]]", text: "Borte", href: null, rel: null },
  ],
  cross: [
    { md: "`wiki-b/plans/x.mdx`", text: "wiki-b/plans/x.mdx", href: "/wiki?wiki=b&relPath=plans%2Fx.mdx", rel: null },
    { md: "`wiki-b/plans/y.mdx`", text: "wiki-b/plans/y.mdx", href: "/wiki?wiki=b&relPath=plans%2Fy.mdx", rel: null },
  ],
  https: [
    { md: "[Spec](https://a.example/spec)", text: "Spec", href: "https://a.example/spec", rel: null },
    { md: "[Notat](https://b.example/notat)", text: "Notat", href: "https://b.example/notat", rel: null },
  ],
  http: [
    { md: "[Gammel](http://a.example/gammel)", text: "Gammel", href: "http://a.example/gammel", rel: null },
    { md: "[Arkiv](http://b.example/arkiv)", text: "Arkiv", href: "http://b.example/arkiv", rel: null },
  ],
  anchor: [
    { md: "[Her](#anker)", text: "Her", href: "#anker", rel: null },
    { md: "[Der](#der)", text: "Der", href: "#der", rel: null },
  ],
  // The server refuses the href and renders the label as text.
  js: [
    { md: "[Farlig](javascript:void)", text: "Farlig", href: null, rel: null },
    { md: "[Slem](javascript:void)", text: "Slem", href: null, rel: null },
  ],
  none: [
    { md: "Notatet", text: "Notatet", href: null, rel: null },
    { md: "Utkastet", text: "Utkastet", href: null, rel: null },
  ],
};
const EXTRA: Part = { md: "[Ekstra](https://c.example/ekstra)", text: "Ekstra", href: "https://c.example/ekstra", rel: null };
const TEXT: Part = { md: "", text: "", href: null, rel: null };
const lit = (s: string): Part => ({ ...TEXT, md: s, text: s });
type Comp = "alone" | "date" | "thisPage" | "lead" | "trail" | "two" | "plusExt";
const COMPS: Record<Comp, (k: LinkKind) => Part[]> = {
  alone: (k) => [PARTS[k][0]],
  date: (k) => [PARTS[k][0], lit(", 03.10")],
  thisPage: (k) => [PARTS[k][0], lit(" (denne siden)")],
  lead: (k) => [lit("Se "), PARTS[k][0]],
  trail: (k) => [PARTS[k][0], lit(" og notatet")],
  two: (k) => [PARTS[k][0], lit(" og "), PARTS[k][1]],
  plusExt: (k) => [PARTS[k][0], lit(" og "), EXTRA],
};
const SINGLE_KIND: Record<LinkKind, string> = {
  page: "page",
  missing: "missing",
  cross: "cross",
  https: "external",
  http: "external",
  anchor: "text",
  js: "text",
  none: "text",
};
const STOP_CLASS: Record<string, string> = { page: "pc-stop pc-s-none", missing: "pc-stop pc-s-none pc-missing", cross: "pc-stop pc-s-none pc-cross", external: "pc-stop pc-s-none pc-ext", text: "pc-stop pc-s-none pc-text" };
const dropped = (k: LinkKind, c: Comp) => (k === "none" && ["lead", "trail", "two", "plusExt"].includes(c)) || (k === "https" && c === "plusExt");
const CELLS = (Object.keys(PARTS) as LinkKind[]).flatMap((k) => (Object.keys(COMPS) as Comp[]).filter((c) => !dropped(k, c)).map((c) => ({ k, c, parts: COMPS[c](k) })));

function oracle(k: LinkKind, c: Comp, parts: Part[]) {
  const single = c === "alone" || c === "date" || c === "thisPage";
  const kind = single ? SINGLE_KIND[k] : "text";
  const shown = single ? parts[0]!.text : parts.map((p) => p.text).join("");
  return {
    cls: STOP_CLASS[kind]!,
    label: shown,
    date: c === "date" ? "03.10" : null,
    // A single link of a kind with no stop of its own (an in-page anchor) is a
    // text stop too, and keeps its anchor as every text stop does.
    hrefs: parts.flatMap((p) => (p.href ? [p.href] : [])).sort(),
    rels: parts.flatMap((p) => (p.rel ? [p.rel] : [])).sort(),
  };
}

describe("paintPageChains: what an item holds decides its stop", () => {
  const md = ['<PageChain title="Tabell">', "", ...CELLS.map((x, i) => `${i + 1}. ${x.parts.map((p) => p.md).join("")}`), "", "</PageChain>"].join("\n");
  const other: CrossWikiTarget = { wiki: "b", spellings: ["wiki-b"], page: (rel) => (rel.startsWith("plans/") ? { relPath: rel, title: "X" } : undefined) };
  const doc = new Window().document;
  doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, (t) => META[t.replace(/\.mdx?$/, "")], { wiki: "w", crossWiki: [other] })}</div>`;
  const el = doc.querySelector(".wiki-article") as unknown as HTMLElement;
  paintPageChains(el, { pages: [], currentRelPath: null, lang: "no" });
  const painted = Array.from(el.querySelectorAll(".pc-stop"));

  test(`the table holds ${CELLS.length} cells, one stop each`, () => {
    expect(CELLS.length).toBe(51);
    expect(painted).toHaveLength(CELLS.length);
  });
  for (const [i, cell] of CELLS.entries()) {
    test(`${cell.k} × ${cell.c}: ${cell.parts.map((p) => p.md).join("")}`, () => {
      const s = painted[i]!;
      const label = s.querySelector(".pc-label");
      expect({
        cls: s.className,
        label: (label?.textContent ?? "").replace(/\s+/g, " ").trim(),
        date: s.querySelector(".pc-date")?.textContent ?? null,
        hrefs: Array.from(s.querySelectorAll("a[href]"), (a) => a.getAttribute("href")!).sort(),
        rels: Array.from(s.querySelectorAll("[data-relpath]"), (a) => a.getAttribute("data-relpath")!).sort(),
      }).toEqual(oracle(cell.k, cell.c, cell.parts));
      // Every link sits inside the label, and the stop itself names no page.
      expect(s.hasAttribute("data-relpath")).toBe(false);
      expect(s.querySelectorAll("a[href]").length).toBe(label ? label.matches("a[href]") ? 1 : label.querySelectorAll("a[href]").length : 0);
    });
  }
});

test("a single link's label is its own text, not the item's: a dated link with a date tail after it", () => {
  // The one item where the link's text and the item's text split differently;
  // the tail after the link gives the date.
  const md = ['<PageChain title="To datoer">', "", "1. [[plans/a|Alfa, 22.09]], 03.10", "2. [Spec, 22.09](https://a.example/spec), 03.10", "", "</PageChain>"].join("\n");
  const doc = new Window().document;
  doc.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md, (t) => META[t.replace(/\.mdx?$/, "")], { wiki: "w" })}</div>`;
  const el = doc.querySelector(".wiki-article") as unknown as HTMLElement;
  paintPageChains(el, { pages: [], currentRelPath: null, lang: "no" });
  expect(Array.from(el.querySelectorAll(".pc-stop"), (s) => [s.className, s.querySelector(".pc-label")!.textContent, s.querySelector(".pc-date")?.textContent])).toEqual([
    ["pc-stop pc-s-none", "Alfa", "03.10"],
    ["pc-stop pc-s-none pc-ext", "Spec", "03.10"],
  ]);
});
