import { describe, expect, test } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import type { WikiPageMeta } from "../wiki/store.ts";
import { pageChainHead, pageChainLinkSpans, pageChainPathHtml, splitChainLabel, type ChainStop } from "./page-chain.ts";

// D5 (mimir plan muninn-wiki-effort-line-and-page-chain). Synthetic pages only.

describe("splitChainLabel", () => {
  test("a trailing «, dd.mm» becomes the date", () => {
    expect(splitChainLabel("Oppgavene, 29.09")).toEqual({ label: "Oppgavene", date: "29.09" });
    expect(splitChainLabel("  Rotårsak ,  2.10 ")).toEqual({ label: "Rotårsak", date: "2.10" });
    expect(splitChainLabel("Datafiks, 13.10.2026")).toEqual({ label: "Datafiks", date: "13.10.2026" });
  });
  test("no tail, or nothing before it: the whole text and no date", () => {
    expect(splitChainLabel("Oppgavene")).toEqual({ label: "Oppgavene", date: null });
    expect(splitChainLabel("Steg 1, 2 og 3")).toEqual({ label: "Steg 1, 2 og 3", date: null });
    expect(splitChainLabel(", 29.09")).toEqual({ label: ", 29.09", date: null });
  });
});

const stop = (label: string, over: Partial<ChainStop> = {}): ChainStop => ({
  kind: "page",
  label,
  date: null,
  link: { href: `/wiki?relPath=${label}`, page: label, relPath: `plans/${label}.mdx` },
  status: null,
  here: false,
  ...over,
});

describe("pageChainHead", () => {
  const four = (here: number) => ["A", "B", "C", "D"].map((l, i) => stop(l, { here: i === here }));
  test("«siden er nr. K av N · neste: <label>», the next label without its date", () => {
    expect(pageChainHead(four(1), "no")).toBe("siden er nr. 2 av 4 · neste: C");
    expect(pageChainHead(four(0), "en")).toBe("page 1 of 4 · next: B");
  });
  test("the last page reads «nr. N av N»; a page outside the chain «N sider»", () => {
    expect(pageChainHead(four(3), "no")).toBe("nr. 4 av 4");
    expect(pageChainHead(four(3), "en")).toBe("page 4 of 4");
    expect(pageChainHead(four(-1), "no")).toBe("4 sider");
    expect(pageChainHead([stop("A")], "en")).toBe("1 page");
  });
});

describe("pageChainPathHtml", () => {
  test("one stop per page: the state class, the open page marked and unlinked, a missing page grey with no link", () => {
    const html = pageChainPathHtml(
      [
        stop("A", { status: "shipped", date: "22.09" }),
        stop("B", { status: "in-flight", here: true }),
        stop("C", { status: "blocked" }),
        stop("D", { kind: "missing", link: null }),
      ],
      "no",
    );
    expect(html).toContain('<div class="pc-head">siden er nr. 2 av 4 · neste: C</div>');
    expect(html).toContain('<li class="pc-stop pc-s-shipped">');
    expect(html).toContain('<li class="pc-stop pc-s-in-flight here">');
    expect(html).toContain('<span class="pc-label" aria-current="page">B</span><span class="pc-here">denne siden</span>');
    expect(html).toContain('<a class="wiki-link pc-label" href="/wiki?relPath=A" data-wiki-page="A" data-relpath="plans/A.mdx">A</a><span class="pc-date">22.09</span>');
    expect(html).toContain('<li class="pc-stop pc-s-none pc-missing">');
    expect(html).toContain('<span class="pc-label wiki-link-missing">D</span>');
    expect(html).toContain('title="A — Levert"');
    expect(html).toContain('title="D — ingen side"');
  });
  test("an external stop links only an http(s) href: any other scheme draws its label unlinked", () => {
    const ext = (href: string) => stop("Ut", { kind: "external", link: { href, page: "", relPath: "" } });
    expect(pageChainPathHtml([ext("https://a.example/x")], "en")).toContain('<a class="pc-label" href="https://a.example/x" target="_blank" rel="noopener">Ut</a>');
    for (const href of ["javascript:alert(1)", "data:text/html,x", "/wiki?relPath=x", "#anker"]) {
      const html = pageChainPathHtml([ext(href)], "en");
      expect({ href, anchors: html.includes("<a"), label: html.includes('<span class="pc-label">Ut</span>') }).toEqual({ href, anchors: false, label: true });
    }
  });
  test("a text stop draws its rendered inline content; without it, the escaped label", () => {
    const text = (over: Partial<ChainStop>) => stop("Se Spec", { kind: "text", link: null, ...over });
    expect(pageChainPathHtml([text({ labelHtml: 'Se <a href="https://a.example/s">Spec</a>' })], "en")).toContain('<span class="pc-label">Se <a href="https://a.example/s">Spec</a></span>');
    expect(pageChainPathHtml([text({})], "en")).toContain('<span class="pc-label">Se Spec</span>');
    // Only a text stop carries rendered content: a page stop's label is escaped.
    expect(pageChainPathHtml([stop("<b>x</b>", { labelHtml: "<b>x</b>" })], "en")).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
  test("a label is escaped", () => {
    expect(pageChainPathHtml([stop('<b>"x"</b>')], "en")).toContain("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
  });
});

describe("pageChainLinkSpans", () => {
  const spans = (md: string) => pageChainLinkSpans(md).map((x) => `${md.slice(x.start, x.end)} → ${x.label} | ${x.href}`);
  test("the path links of a real block's lines only: not outside it, not in code, not in a fenced example", () => {
    const md = [
      "[Ute](plans/ute.mdx) and `<PageChain>` in prose, then [Mellom](plans/m.mdx).",
      "<PageChain> written bare in prose is no block either: [Prosa](plans/p.mdx).",
      "Nor is the line after it: [Etter](plans/e.mdx).",
      '<PageChain title="T">',
      "1. [Alfa, 22.09](./plans/a.mdx)",
      "2. `[Kode](plans/k.mdx)`",
      "3. [Web](https://example.test/x)",
      "4. ![Bilde](plans/i.png)",
      "</PageChain>",
      "",
      "```mdx",
      '<PageChain title="Eksempel">',
      "1. [Eks](plans/e.mdx)",
      "</PageChain>",
      "```",
    ].join("\n");
    expect(spans(md)).toEqual(["[Alfa, 22.09](./plans/a.mdx) → Alfa, 22.09 | ./plans/a.mdx", "[Web](https://example.test/x) → Web | https://example.test/x"]);
  });
});

const PAGES: Record<string, WikiPageMeta> = {
  "plans/a": { name: "a", relPath: "plans/a.mdx", title: "A" } as WikiPageMeta,
  "plans/b": { name: "b", relPath: "plans/b.mdx", title: "B" } as WikiPageMeta,
};
const resolve = (t: string) => PAGES[t.replace(/\.mdx?$/, "")];

describe("the server render", () => {
  const md = ['<PageChain title="Kjeden">', "", "1. [[plans/a|Alfa, 22.09]]", "2. [Beta, 23.09](plans/b.mdx)", "3. [[plans/borte|Borte]]", "", "</PageChain>"].join("\n");
  test("the reader gets a titled ordered list of resolved links; one that does not resolve is the missing-link span", () => {
    const html = renderWikiHtml(md, resolve, { wiki: "w" });
    expect(html).toContain('<section class="page-chain"><div class="pc-title">Kjeden</div><ol class="pc-list">');
    expect(html).toContain('<li class="pc-item"><a href="/wiki?wiki=w&relPath=plans%2Fa.mdx" class="wiki-link" data-wiki-page="a" data-relpath="plans/a.mdx">Alfa, 22.09</a></li>');
    expect(html).toContain('data-relpath="plans/b.mdx">Beta, 23.09</a>');
    expect(html).toContain('<span class="wiki-link-missing" title="No page named plans/borte">Borte</span>');
  });
  // Fix round 1 (PR #962): code shows the bytes on disk, and prose is no block.
  test("a fenced and an inline-code <PageChain> example keep their bytes; prose after an inline-code mention is not rewritten", () => {
    const fenced = ["Eksempel:", "", "```mdx", '<PageChain title="T">', "1. [Beta](plans/b.mdx)", "</PageChain>", "```"].join("\n");
    const html = renderWikiHtml(fenced, resolve, { relPath: "x.mdx" });
    expect(html).toContain("1. [Beta](plans/b.mdx)");
    expect(html).not.toContain("[[plans/b.mdx|Beta]]");
    const inline = 'Skriv `<PageChain title="T">1. [Beta](plans/b.mdx)</PageChain>` slik.';
    const h2 = renderWikiHtml(inline, resolve, { relPath: "x.mdx" });
    expect(h2).toContain("1. [Beta](plans/b.mdx)&lt;/PageChain&gt;");
    expect(h2).not.toContain("[[");
    const prose = ["Bruk `<PageChain>` slik: se [Beta](plans/b.mdx) først.", "", '<PageChain title="T">', "", "1. [[plans/a|A]]", "", "</PageChain>"].join("\n");
    const h3 = renderWikiHtml(prose, resolve, { relPath: "x.mdx" });
    expect(h3).toContain("se Beta først.");
    expect(h3).not.toMatch(/data-relpath="plans\/b\.mdx">Beta</);
  });

  test("an unordered list is drawn ordered too; chat's render gets the same titled list", () => {
    const html = formatWebHtml('<PageChain title="T">\n\n- [[plans/a|A]]\n- [[plans/b|B]]\n\n</PageChain>');
    expect(html).toMatch(/^<section class="page-chain"><div class="pc-title">T<\/div><ol class="pc-list"><li class="pc-item">/);
  });
});
