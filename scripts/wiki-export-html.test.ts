/**
 * The exporter's privacy and active-content guards, without a browser: what the
 * cleanup removes, which links stay live, what the self-check rejects, and what
 * the written head `<style>` may hold. The same guards in Chromium are in
 * `wiki-export-html.browser.test.ts` (run by hand).
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { articleHeadHtml } from "../src/dashboard/views/components/wiki-browser.ts";
import type { WikiListing } from "../src/wiki/core/wiki-filter.ts";
import * as lib from "./wiki-export-html-lib.ts";
import { buildStandaloneHtml, cleanExport, linkFate, selfCheck, sheetSources, type SheetLike } from "./wiki-export-html-lib.ts";

// A mermaid SVG as the reader renders one: a scoped <style> with a child combinator.
// happy-dom 21.0.4 drops everything after such a <style> when it parses it in place.
const mermaid = (id: string, fill = "red") =>
  `<svg id="${id}" class="flowchart"><style>#${id} .node>rect{fill:${fill}}</style>` +
  `<marker id="${id}_flowchart-v2-pointEnd"><path d="M0,0"/></marker>` +
  `<path marker-end="url(#${id}_flowchart-v2-pointEnd)"/></svg>`;

/**
 * The head as the reader draws it (its real builder, `articleHeadHtml`), then
 * what the reader adds at runtime: a stale pill and the cost strip.
 */
function quietHead(): string {
  const listing = { name: "lykt", title: "T", type: "plan", plan_status: "in-flight", tags: ["lykt"], aliases: [], relPath: "plans/lykt.mdx", linkCount: 0, backlinkCount: 0, created: "2026-02-01", updated: "2026-03-14" } as unknown as WikiListing;
  return articleHeadHtml(listing, false, "no")
    .replace('<span id="wikiStalePill" class="wiki-stale-pill-slot"></span>', '<span id="wikiStalePill" class="wiki-stale-pill-slot"><button class="wiki-stale-pill">0 stale</button></span>')
    .replace("</div></div></div>", '</div><div class="wiki-prov-strip">the 1 session that wrote this page cost $6.53</div></div></div>');
}

const head = quietHead();

const article =
  `<div class="wiki-article lens-all">` +
  `<h3 id="brief">Brief<button type="button" class="wiki-wt-btn" data-walkthrough-btn="">walk</button></h3>` +
  `<div class="diagram"><div class="diagram-body">${mermaid("wm-1")}</div></div>` +
  `<p><a href="https://docs.flowcase.com/cvs">ext</a> <a href="http://localhost:3010/wiki?x=1">local</a> ` +
  `<a href="/wiki?wiki=mimir">rel</a> <a href="#cost">hash</a></p>` +
  `</div>`;

const captured = () => ({ headHtml: head, articleHtml: article, darkSvgs: [mermaid("wm-1", "blue")] });

const docOf = (body: string) => {
  const doc = new Window().document;
  doc.body.innerHTML = body;
  return doc as unknown as Document;
};

describe("cleanExport: reader chrome", () => {
  test("removes the staleness pills, the provenance (session cost) strip and the walkthrough button", () => {
    const { headHtml, articleHtml } = cleanExport(captured());
    expect(headHtml).not.toContain("wikiStalePill");
    expect(headHtml).not.toContain("wiki-prov-strip");
    expect(headHtml).not.toContain("$6.53");
    expect(articleHtml).not.toContain("data-walkthrough-btn");
    expect(headHtml).toContain("<h1>T</h1>");
  });

  test("drops the effort card and the series card: they paint from the work map and link into the reader", () => {
    for (const card of ['<div class="wiki-effort-card" data-effort="e">E</div>', '<div class="wiki-series-head"><div class="wiki-series-strip">S</div></div>']) {
      const { headHtml } = cleanExport({ ...captured(), headHtml: head.replace("<h1>T</h1>", "<h1>T</h1>" + card) });
      expect(headHtml).toContain("<h1>T</h1>");
      expect(headHtml).not.toContain(card.slice(0, 30));
    }
  });

  test("drops an Explained mark, which says the page was discussed and opens a reader card", () => {
    const mark = '<button type="button" class="wiki-explained-mark" data-reader-only data-explained-mark="g1" data-turns="2" aria-label="Explained: 2 turns. Open its card" title="Explained: 2 turns. Open its card"></button>';
    const { articleHtml } = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all"><p>passage${mark} after</p></div>` });
    expect(articleHtml).not.toContain("explained");
    expect(articleHtml).toContain("passage after");
  });
});

describe("cleanExport: links into the reader", () => {
  test("keeps external and in-page links, turns links into the local reader into text", () => {
    const { articleHtml } = cleanExport(captured());
    expect(articleHtml).toContain('href="https://docs.flowcase.com/cvs"');
    expect(articleHtml).toContain('href="#cost"');
    expect(articleHtml).not.toContain("localhost:3010");
    expect(articleHtml).not.toContain('href="/wiki');
    expect(articleHtml).toMatch(/<a [^>]*data-export-dead=""[^>]*>local<\/a>/);
  });

  test("an 'open' link to a reader asset goes, and an embed of a reader page becomes a note", () => {
    const { articleHtml } = cleanExport({
      headHtml: head,
      articleHtml:
        '<div class="wiki-article lens-all"><a class="dgm-open" href="/wiki/asset?p=d.html" target="_blank">Open interactive ↗</a>' +
        '<a class="embed-open" href="/wiki/asset?p=e.html" target="_blank">Open ↗</a>' +
        '<figure class="embed"><iframe title="Feed explainer" src="/api/wiki/html?relPath=blogs%2Fx.html&amp;wiki=mimir"></iframe></figure>' +
        '<figure class="embed"><iframe title="Talk" src="https://www.youtube-nocookie.com/embed/abc"></iframe></figure></div>',
      darkSvgs: [],
    });
    expect(articleHtml).not.toContain("/wiki/asset");
    expect(articleHtml).not.toContain("Open interactive");
    expect(articleHtml).not.toContain("embed-open");
    expect(articleHtml).not.toContain("/api/wiki/html");
    expect(articleHtml).toContain("Feed explainer");
    expect(articleHtml).toContain('src="https://www.youtube-nocookie.com/embed/abc"');
  });

  test("links inside an SVG get the same cleanup as the article's", () => {
    const svg =
      '<svg class="sm"><style>.sm-node>rect{fill:red}</style>' +
      '<a class="sm-node" href="/wiki?wiki=mimir&amp;relPath=x.md"><rect/></a>' +
      '<a xlink:href="http://localhost:3010/wiki?x=1"><rect/></a>' +
      '<a href="https://example.com/a"><rect/></a>' +
      '<a href="#n1"><rect/></a></svg>';
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${svg}<p class="after">after</p></div>`, darkSvgs: [] });
    expect(articleHtml).not.toContain('href="/wiki');
    expect(articleHtml).not.toContain("localhost:3010");
    expect(articleHtml).toContain('href="https://example.com/a"');
    expect(articleHtml).toContain('href="#n1"');
    expect(articleHtml).toContain('<p class="after">after</p>');
  });

  test("a mermaid diagram's links are cleaned in its light and its dark copy", () => {
    const linked = (id: string) => mermaid(id).replace("</svg>", '<a xlink:href="/wiki?wiki=mimir&amp;relPath=y.md"><g/></a></svg>');
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${linked("wm-1")}</div>`, darkSvgs: [linked("wm-1")] });
    expect(articleHtml).toContain('<svg id="wm-1-dark"');
    expect(articleHtml).not.toContain("/wiki?");
    expect(articleHtml.match(/<a data-export-dead=""><g\/><\/a>/g)).toHaveLength(2);
  });

  // F31: the reader runs on more hosts than the three exact loopback spellings.
  const readerHosts = [
    "http://rune-mini-m4:3010/wiki?wiki=mimir&relPath=x.md",
    "http://rune-mini-m4:3010/api/wiki/html?relPath=x",
    "http://LOCALHOST:3010/wiki?x=1",
    "http://127.0.0.2:3010/wiki?x=1",
    "http://0.0.0.0:3010/wiki?x=1",
    "http://[::1]:3010/x",
    "http://192.168.1.20:3010/x",
    "http://10.0.0.5/x",
    "http://100.101.102.103:3010/x",
    "http://box.local:3010/x",
    "http://mini.tail1234.ts.net/x",
    "https://reader.example.com/wiki?wiki=mimir&relPath=x.md",
  ];
  test("a link to the reader on any private or loopback host, or to a reader path on any host, is not left live", () => {
    for (const href of readerHosts) expect([href, linkFate(href)]).toEqual([href, "dead"]);
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${readerHosts.map((h) => `<a href="${h.replace(/&/g, "&amp;")}">x</a>`).join("")}</div>`, darkSvgs: [] });
    expect(articleHtml).not.toContain("href=");
  });

  test("public links stay live, a wiki path on a public site included", () => {
    for (const href of ["https://en.wikipedia.org/wiki/Raven", "https://example.com/wiki", "HTTPS://example.com/a", "https://8.8.8.8/x", "https://github.com/a/b/wiki/Home"])
      expect([href, linkFate(href)]).toEqual([href, "external"]);
  });
});

describe("selfCheck", () => {
  const check = (doc: Document) => selfCheck(doc, lib.isReaderUrl);

  test("reports stylesheet links, external scripts and references into the reader, not prose or data attributes", () => {
    const doc = docOf(
      '<link rel="stylesheet" href="https://cdn.example/x.css"><script src="https://cdn.example/x.js"></script>' +
        '<a href="/wiki?wiki=mimir">r</a><img src="http://localhost:3010/a.png"><img src="images/b.png">' +
        '<svg><a xlink:href="/wiki?x=1"><g/></a></svg><iframe src="/api/wiki/html?relPath=x"></iframe>' +
        // none of these is a problem:
        '<p>quotes src="http://localhost:3010/x" and href="/wiki" in prose</p><div data-embed-src="./x.html" data-src="flowchart LR"></div>' +
        '<a href="#d1">in-page</a><a href="https://example.com/">ext</a><img src="data:image/png;base64,AA=="><a href="mailto:x@example.com">m</a>',
    );
    expect(check(doc)).toEqual([
      '<link href="https://cdn.example/x.css">',
      '<script src="https://cdn.example/x.js">',
      '<a href="/wiki?wiki=mimir">',
      '<img src="http://localhost:3010/a.png">',
      '<img src="images/b.png">',
      '<a xlink:href="/wiki?x=1">',
      '<iframe src="/api/wiki/html?relPath=x">',
    ]);
  });

  test("scans the head too, where a stylesheet link would sit", () => {
    const doc = docOf("<p>body</p>");
    doc.head.innerHTML = '<link rel="stylesheet" href="/wiki.css">';
    expect(check(doc)).toEqual(['<link href="/wiki.css">']);
  });

  test("reports a link to the reader on another host", () => {
    const doc = docOf('<a href="http://rune-mini-m4:3010/wiki?wiki=mimir&amp;relPath=x.md">m</a><a href="http://127.0.0.2:3010/x">l</a>');
    expect(check(doc)).toHaveLength(2);
  });

  test("passes the exporter's own script and reports any other inline script or event handler", () => {
    const own = docOf(buildStandaloneHtml({ title: "t", description: "", css: "", headHtml: "", articleHtml: '<div class="wiki-article">x</div>', source: "w/p", date: "d" }).replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, ""));
    expect(check(own)).toEqual([]);
    const doc = docOf('<script>1</script><p>x</p><svg onload="1"><g/></svg><img src="data:image/png;base64,AA==" onerror="1">');
    doc.head.innerHTML = "<script>2</script>";
    expect(check(doc)).toHaveLength(4);
  });
});

describe("buildStandaloneHtml: the head <style>", () => {
  const build = (css: string) => buildStandaloneHtml({ title: "t", description: "", css, headHtml: "", articleHtml: "", source: "w/p", date: "d" });

  test("a closing style tag in the CSS is escaped, in any case", () => {
    const html = build(".a{}</style><script>x()</script>\n.b{}</STYLE ><p>");
    // One closing tag, the shell's own, and the CSS text all before it.
    expect(html.match(/<\/style/gi)).toHaveLength(1);
    expect(html.slice(html.search(/<\/style/i))).not.toContain("x()");
  });

  test("is one self-contained document: no stylesheet links, no external scripts", () => {
    const html = build(".tldr{color:red}");
    expect(html).not.toMatch(/<link\b/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).toContain(".tldr{color:red}");
  });
});

describe("sheetSources", () => {
  test("style text from inside the article no longer reaches the head <style>; the reader's own sheets do", async () => {
    const doc = new Window().document;
    doc.body.innerHTML = '<style id="reader">.r{}</style><div id="articleWrap"><div><style id="inner">.svg{}</style></div></div>';
    const sheets: SheetLike[] = [
      { href: null, ownerNode: doc.getElementById("reader") as unknown as SheetLike["ownerNode"] },
      { href: null, ownerNode: doc.getElementById("inner") as unknown as SheetLike["ownerNode"] },
      { href: "http://localhost:3010/wiki.css", ownerNode: null },
    ];
    expect(await sheetSources(sheets, async () => ".linked{}")).toEqual([".r{}", "", ".linked{}"]);
  });
});
