/**
 * The exporter's privacy and active-content guards, without a browser: what the
 * cleanup removes, which links stay live, what the self-check rejects, and what
 * the written head `<style>` may hold. The same guards in Chromium are in
 * `wiki-export-html.browser.test.ts` (run by hand).
 */
import { describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Window } from "happy-dom";
import { paintPackage, readPackage } from "../src/dashboard/views/components/wiki-package-picture.ts";
import { answerItemHtml, type AnswerWire } from "../src/dashboard/views/components/wiki-answer-card-model.ts";
import { articleHeadHtml } from "../src/dashboard/views/components/wiki-browser.ts";
import { headDatesHtml } from "../src/dashboard/views/components/wiki-head-dates.ts";
import { initAreas } from "../src/dashboard/views/components/wiki-areas-controller.ts";
import { twinsHtml } from "../src/dashboard/views/components/wiki-quiet-header.ts";
import type { WikiFilters, WikiListing } from "../src/wiki/core/wiki-filter.ts";
import { linkCrossWikiPaths } from "../src/wiki/cross-wiki.ts";
import { paintPageChains } from "../src/dashboard/views/components/wiki-page-chain.ts";
import { lensCss } from "../src/dashboard/views/components/wiki-lens.ts";
import { componentBlockCss, decisionViewsCss, pageChainCss } from "../src/format/component-styles.ts";
import { questionLabels } from "../src/format/question-labels.ts";
import { tryRuleCss } from "../src/format/try-rule-view.ts";
import { testTempDir } from "../src/test/temp-dir.ts";
import { formatWebHtml } from "../src/web/web-format.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../src/wiki/render.ts";
import type { WikiPageMeta } from "../src/wiki/store.ts";
import { AREAS_MAP_VERSION, type AreasMap } from "../src/wiki/work-map/areas-schema.ts";
import { areasPageLine } from "../src/wiki/work-map/page-line.ts";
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

const READER = "http://localhost:3010";
const captured = () => ({ headHtml: head, articleHtml: article, darkSvgs: [mermaid("wm-1", "blue")], readerOrigin: READER });

const docOf = (body: string) => {
  const doc = new Window().document;
  doc.body.innerHTML = body;
  return doc as unknown as Document;
};

// F3 on #964: D9 drops «· upd» from the head on the worked day because the
// bar names that day; the export keeps the head and never the bar, so it
// must show the updated day again. `workedAxisOn` is false at this module's
// scope, so the head's span is rebuilt as the reader builds it with the
// worked axis on and worked = updated (`headDatesHtml`, the one builder).
describe("cleanExport: the head's dates with the worked axis on", () => {
  const UPDATED = "2026-03-14";
  const workedHead = (created?: string) => {
    const listing = { name: "lykt", title: "T", type: "plan", tags: [], aliases: [], relPath: "plans/lykt.mdx", linkCount: 0, backlinkCount: 0, ...(created ? { created } : {}), updated: UPDATED } as unknown as WikiListing;
    const reader = articleHeadHtml(listing, false, "no");
    const span = /<span class="wiki-dates"[^>]*>.*?<\/span>(?=<)/.exec(reader)?.[0];
    expect(span).toBeTruthy();
    return reader.replace(span!, headDatesHtml(listing, UPDATED, "no"));
  };
  /** The span's text a reader of the file sees: no `hidden` element on its way up. */
  const shownDates = (headHtml: string) => {
    const doc = docOf(headHtml);
    const span = doc.querySelector(".wiki-dates")!;
    const shown = (el: Element): string =>
      Array.from(el.childNodes)
        .map((n) => (n.nodeType === 3 ? n.textContent : (n as Element).hasAttribute("hidden") ? "" : shown(n as Element)))
        .join("");
    return span.hasAttribute("hidden") ? "" : shown(span);
  };

  test("a page with no created date: the reader hides the span, the export shows «oppdatert <date>»", () => {
    const h = workedHead();
    expect(shownDates(h)).toBe("");
    expect(shownDates(cleanExport({ ...captured(), headHtml: h }).headHtml)).toBe(` · oppdatert ${UPDATED}`);
  });

  test("a page with a created date: the export shows both, as before D9", () => {
    const h = workedHead("2026-02-01");
    expect(shownDates(h)).toBe("2026-02-01");
    expect(shownDates(cleanExport({ ...captured(), headHtml: h }).headHtml)).toBe(`2026-02-01 · oppdatert ${UPDATED}`);
  });
});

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

  test("drops the row of a video's slides, which is not in the page's file", () => {
    const row = '<section class="page-slides" data-reader-only><button type="button"><img src="/api/frames/youtube/aaaaaaaaaaa/5.jpg" alt=""></button></section>';
    const { articleHtml } = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all"><p>lead</p>${row}<h2>First</h2></div>` });
    expect(articleHtml).not.toContain("frames");
    expect(articleHtml).not.toContain("page-slides");
    expect(articleHtml).toContain("First");
  });

  test("a slide's picture, which the file cannot carry, is its name", () => {
    const img = '<div class="page-slide"><img src="/api/frames/youtube/aaaaaaaaaaa/5.jpg" alt="Load &lt;chart&gt;" loading="lazy" decoding="async"><div class="page-slide-words" aria-hidden="true">!Load &lt;chart&gt;</div></div>';
    const { articleHtml } = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all"><p>lead</p>${img}<h2>First</h2></div>` });
    expect(articleHtml).toContain('<p>lead</p><div class="page-slide">Load &lt;chart&gt;</div><h2>First</h2>');
    expect(articleHtml).not.toContain("frames");
  });

  test("drops an Explained mark, which says the page was discussed and opens a reader card", () => {
    const mark = '<button type="button" class="wiki-explained-mark" data-reader-only data-explained-mark="g1" data-turns="2" aria-label="Explained: 2 turns. Open its card" title="Explained: 2 turns. Open its card"></button>';
    const { articleHtml } = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all"><p>passage${mark} after</p></div>` });
    expect(articleHtml).not.toContain("explained");
    expect(articleHtml).toContain("passage after");
  });
});

/** The head of a page on an areas wiki: a made-up map file through the reader's `areasPageLine` and `articleHeadHtml`. */
async function areasHead(): Promise<string> {
  const PAGE = "concepts/Invoice.md";
  const map: AreasMap = {
    version: AREAS_MAP_VERSION,
    kind: "areas",
    runAtMs: 2_000,
    windows: { logDays: 45, jiraDays: 60 },
    workWiki: { name: "work-wiki", runAtMs: 1_000 },
    snapshotAt: null,
    areas: [
      {
        id: "billing", name: "Billing", pages: [PAGE],
        efforts: [{ id: "invoices", name: "Invoice rework", oneLine: "", state: "active", pages: [{ relPath: PAGE, via: ["sister"] }] }],
        epics: [], issues: [], people: [], log: [],
      },
    ],
    wholeWiki: [],
    pageJira: { [PAGE]: [{ key: "DEMO-1", summary: "Made-up task", status: "Open", assignee: "Bo Byte" }] },
    warnings: [],
  };
  const root = await testTempDir("muninn-export-areas-");
  try {
    await writeFile(join(root, ".work-map.json"), JSON.stringify(map));
    const areas = await areasPageLine(root, PAGE);
    initAreas({
      WIKI: () => "demo", allPages: () => [], filters: {} as WikiFilters, withWiki: (u) => u, pageUrlByRelPath: (rel) => `/wiki?relPath=${rel}`,
      currentStartUrl: () => "/wiki", applyPendingPages: () => {}, renderList: () => {}, registeredWikis: () => ["demo", "work-wiki"], goToStart: () => {},
    });
    const listing = { name: "Invoice", title: "T", type: "plan", plan_status: "in-flight", tags: [], aliases: [], relPath: PAGE, linkCount: 0, backlinkCount: 0 } as unknown as WikiListing;
    return articleHeadHtml(listing, false, "no", undefined, areas ?? undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** An open card with one answer, saved twice, as the reader's `renderCard` puts it there. */
function answeredCard(): string {
  const version = { authorName: "Bo Byte", choice: null, createdAt: 0, exported: false, redacted: false };
  const answer: AnswerWire = {
    ...version, version: 2, body: "The current text.", answerId: "a1", questionId: "O3", versionCount: 2, firstCreatedAt: 0, mine: true,
    earlier: [{ ...version, version: 1, body: "The first draft." }],
  };
  const card = formatWebHtml('<Question id="O3">\n\nWhich one?\n\n</Question>', { reader: true, question: { questionsTo: [], language: "en", answerable: true } });
  const item = answerItemHtml(answer, questionLabels("en"), "en", true);
  return card.replace(/<\/section>/, `<div class="q-answers">${item}</div></section>`);
}

describe("cleanExport: reader-only lists", () => {
  test("drops the areas line and its work list; the status line and «Om siden» stay", async () => {
    const reader = await areasHead();
    for (const part of ["data-page-areas", "data-page-work-list", "Invoice rework", "Made-up task", "Bo Byte"]) expect(reader).toContain(part);
    const { headHtml } = cleanExport({ ...captured(), headHtml: reader });
    const out = docOf(headHtml);
    expect(out.querySelectorAll(".wiki-sl-areas, [data-page-areas]")).toHaveLength(0);
    expect(out.querySelectorAll(".wiki-sl-work-list, [data-page-work-list]")).toHaveLength(0);
    for (const text of ["Invoice rework", "DEMO-1", "Made-up task", "Bo Byte"]) expect(headHtml).not.toContain(text);
    expect(out.querySelector(".wiki-status-line [data-plan-status]")).not.toBeNull();
    expect(out.querySelector(".wiki-status-line > .wiki-about-btn")).not.toBeNull();
    expect(out.querySelector("#wikiAboutPage")).not.toBeNull();
  });

  test("drops an answer's earlier versions; the current answer stays", () => {
    const reader = answeredCard();
    expect(reader).toContain("The first draft.");
    const { articleHtml } = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${reader}</div>` });
    expect(articleHtml).not.toContain("q-log");
    expect(articleHtml).not.toContain("The first draft.");
    const answer = docOf(articleHtml).querySelector("section.question .q-answer");
    expect(answer?.querySelector(".q-author")?.textContent).toBe("Bo Byte");
    expect(answer?.querySelector(".q-answer-body")?.textContent).toBe("The current text.");
  });
});

describe("cleanExport: cross-wiki links (fix round 1, finding 2)", () => {
  test("drops the twins slot and reads a cross-wiki path as plain code", () => {
    const twins = twinsHtml(
      [
        { wiki: "fag", title: "Lovvalg", href: "/wiki?wiki=fag&relPath=concepts%2FLovvalg.md" },
        { wiki: "kode", title: "Plan", href: "/wiki?wiki=kode&relPath=plans%2Fp.md" },
      ],
      "no",
    );
    expect(head).toContain('<span class="wiki-sl-twins"></span>');
    const headHtml0 = head.replace('<span class="wiki-sl-twins"></span>', `<span class="wiki-sl-twins">${twins}</span>`);
    const target = { wiki: "fag", spellings: ["huginn-nav/wiki"], page: (rel: string) => (rel === "concepts/Lovvalg.md" ? { relPath: rel, title: "Lovvalg" } : undefined) };
    const body = linkCrossWikiPaths("<p>Se <code>huginn-nav/wiki/concepts/Lovvalg.md</code> nå.</p>", [target]);
    expect(body).toContain('class="wiki-xlink"');
    const { headHtml, articleHtml } = cleanExport({ ...captured(), headHtml: headHtml0, articleHtml: `<div class="wiki-article lens-all">${body}</div>` });
    expect(headHtml).not.toContain("wiki-sl-twin");
    expect(headHtml).not.toContain("Lovvalg");
    expect(headHtml).toContain("<h1>T</h1>");
    expect(articleHtml).not.toContain("wiki-xlink");
    expect(articleHtml).not.toContain("data-xwiki");
    expect(articleHtml).toContain("<p>Se <code>huginn-nav/wiki/concepts/Lovvalg.md</code> nå.</p>");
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
      readerOrigin: READER,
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
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${svg}<p class="after">after</p></div>`, darkSvgs: [], readerOrigin: READER });
    expect(articleHtml).not.toContain('href="/wiki');
    expect(articleHtml).not.toContain("localhost:3010");
    expect(articleHtml).toContain('href="https://example.com/a"');
    expect(articleHtml).toContain('href="#n1"');
    expect(articleHtml).toContain('<p class="after">after</p>');
  });

  test("a mermaid diagram's links are cleaned in its light and its dark copy", () => {
    const linked = (id: string) => mermaid(id).replace("</svg>", '<a xlink:href="/wiki?wiki=mimir&amp;relPath=y.md"><g/></a></svg>');
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${linked("wm-1")}</div>`, darkSvgs: [linked("wm-1")], readerOrigin: READER });
    // Both copies are in the file, under distinct ids, and each one's link is dead.
    const ids = [...articleHtml.matchAll(/<svg\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(2);
    expect(articleHtml).not.toContain("/wiki?");
    expect(articleHtml.match(/<a\b[^>]*\bdata-export-dead\b/g)).toHaveLength(2);
  });

  // F31: the reader runs on more hosts than the three exact loopback spellings.
  const ORIGIN = "https://muninn.team.example";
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
    `${ORIGIN}/wiki?wiki=mimir&relPath=x.md`,
  ];
  test("a link to the reader on any private or loopback host, or anywhere on the export's own origin, is not left live", () => {
    for (const href of readerHosts) expect([href, linkFate(href, ORIGIN)]).toEqual([href, "dead"]);
    const { articleHtml } = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${readerHosts.map((h) => `<a href="${h.replace(/&/g, "&amp;")}">x</a>`).join("")}</div>`, darkSvgs: [], readerOrigin: ORIGIN });
    expect(articleHtml).not.toContain("href=");
  });

  test("public links stay live, a wiki path on a public site included", () => {
    for (const href of ["https://en.wikipedia.org/wiki/Raven", "https://example.com/wiki", "HTTPS://example.com/a", "https://8.8.8.8/x", "https://github.com/a/b/wiki/Home"])
      expect([href, linkFate(href, ORIGIN)]).toEqual([href, "external"]);
  });

  // The export's origin decides reader paths; the address ranges close their gaps.
  const fates: Array<[href: string, fate: "dead" | "external"]> = [
    // A reader path on another public host (a team's deployed reader) stays live …
    ["https://reader.team.example/wiki?wiki=mimir&relPath=x.md", "external"],
    ["https://reader.team.example/plans", "external"],
    // … and anything on the export's own host goes, however the path is spelled.
    [`${ORIGIN}/wiki?wiki=mimir&relPath=x.md`, "dead"],
    [`${ORIGIN}/%77iki?wiki=mimir`, "dead"],
    [`${ORIGIN}/wiki`, "dead"],
    [`${ORIGIN}/wiki/gardener`, "dead"],
    [`${ORIGIN}/plans`, "dead"],
    [`${ORIGIN}/api/wiki/page?wiki=mimir&relPath=x.md`, "dead"],
    ["https://MUNINN.team.example.:443/x", "dead"],
    ["http://muninn.team.example:8080/x", "dead"],
    // Relative links.
    ["/wiki", "dead"],
    ["plans/x.mdx", "dead"],
    // Trailing dots, all of them.
    ["http://localhost../x", "dead"],
    ["http://box.local../x", "dead"],
    // IPv4-compatible ::/96, site-local fec0::/10, NAT64 with its embedded IPv4 checked.
    ["http://[::7f00:1]/x", "dead"],
    ["http://[::808:808]/x", "dead"],
    ["http://[fec0::1]/x", "dead"],
    ["http://[feff::1]/x", "dead"],
    ["http://[64:ff9b::a00:1]/x", "dead"],
    ["http://[64:ff9b::808:808]/x", "external"],
    // IPv4-mapped: the embedded address decides.
    ["http://[::ffff:192.168.1.1]/x", "dead"],
    ["http://[::ffff:127.0.0.1]/x", "dead"],
    ["http://[::ffff:8.8.8.8]/x", "external"],
    // 198.18/15.
    ["http://198.18.0.1/x", "dead"],
    ["http://198.19.255.1/x", "dead"],
    ["https://198.20.0.1/x", "external"],
    // .corp and .home.
    ["http://build.corp/x", "dead"],
    ["http://nas.home/x", "dead"],
    ["https://example.homes/x", "external"],
    ["https://[2001:4860:4860::8888]/x", "external"],
    // .localdomain, .intranet and .test.
    ["http://router.localdomain/x", "dead"],
    ["http://portal.intranet/x", "dead"],
    ["http://site.test/x", "dead"],
    ["https://example.testing/x", "external"],
    // IPv4-translated ::ffff:0:0/96, local-use NAT64 64:ff9b:1::/48 and 6to4 2002::/16: the embedded IPv4 decides.
    ["http://[::ffff:0:7f00:1]/x", "dead"],
    ["http://[::ffff:0:808:808]/x", "external"],
    ["http://[64:ff9b:1::a00:1]/x", "dead"],
    // Local-use NAT64 at the /64 position (RFC 6052: the IPv4 sits in bits 72-103,
    // past the u octet), which the last 32 bits do not hold.
    ["http://[64:ff9b:1:0:a:0:800:0]/x", "dead"],
    ["http://[64:ff9b:1:0:c0:a800:100:0]/x", "dead"],
    // Private only at one position each (/48, /56, /64, /96), public at the others;
    // then public at every position; then zero padding, which reads as 0/8.
    ["http://[64:ff9b:1:a08:808:808:808:808]/x", "dead"],
    ["http://[64:ff9b:1:80a:8:808:808:808]/x", "dead"],
    ["http://[64:ff9b:1:808:a:808:808:808]/x", "dead"],
    ["http://[64:ff9b:1:808:8:808:a08:808]/x", "dead"],
    ["http://[64:ff9b:1:808:8:808:808:808]/x", "external"],
    ["http://[64:ff9b:1::808:808]/x", "dead"],
    ["http://[64:ff9b::808:808]/x", "external"],
    ["http://[2002:c0a8:101::1]/x", "dead"],
    ["http://[2002:7f00:1::1]/x", "dead"],
    ["http://[2002:808:808::1]/x", "external"],
    // Multicast 224.0.0.0/4 and reserved 240.0.0.0/4, broadcast included.
    ["http://224.0.0.1/x", "dead"],
    ["http://239.255.255.250/x", "dead"],
    ["http://240.0.0.1/x", "dead"],
    ["http://255.255.255.255/x", "dead"],
    ["https://223.255.255.1/x", "external"],
  ];
  test("a link's fate: the export's own host, relative links and private ranges go dead; public hosts stay live", () => {
    expect(fates.map(([href]) => [href, linkFate(href, ORIGIN)])).toEqual(fates);
  });

  test("an origin that does not parse fails closed: no http link stays live", () => {
    expect(linkFate("https://en.wikipedia.org/wiki/Raven", "not a url")).toBe("dead");
  });
});

describe("selfCheck", () => {
  const check = (doc: Document, origin = READER) => selfCheck(doc, lib.isReaderUrl, origin, lib.URL_ATTRIBUTES);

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
      "<iframe>",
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

  test("reports a link on the export's own origin, and passes a reader path on another public host", () => {
    const origin = "https://muninn.team.example";
    expect(check(docOf(`<a href="${origin}/%77iki?wiki=mimir">a</a><img src="${origin}/plans/x.png">`), origin)).toHaveLength(2);
    expect(check(docOf('<a href="https://reader.team.example/wiki?wiki=mimir&amp;relPath=x.md">b</a>'), origin)).toEqual([]);
  });

  test("reports each reader-only list the cleanup missed, and passes a cleaned one", async () => {
    const reader = `${await areasHead()}<div class="wiki-article">${answeredCard()}</div>`;
    const listed = (html: string) => check(docOf(html)).filter((p) => p.includes("(reader-only: "));
    expect(listed(reader)).toEqual(["<span> (reader-only: [data-page-areas])", "<div> (reader-only: [data-page-work-list])", "<div> (reader-only: .q-log-item)"]);
    const cleaned = cleanExport({ ...captured(), headHtml: await areasHead(), articleHtml: `<div class="wiki-article">${answeredCard()}</div>` });
    expect(check(docOf(cleaned.headHtml + cleaned.articleHtml))).toEqual([]);
  });

  // Elements and attributes that load, navigate or run something, none of which the
  // reader's article emits; each vector on its own, so one that slips is named.
  const vectors = [
    '<iframe src="https://example.com/"></iframe>',
    '<iframe srcdoc="&lt;p&gt;x"></iframe>',
    '<object data="https://example.com/x"></object>',
    '<embed src="https://example.com/x">',
    "<noscript><p>x</p></noscript>",
    '<base href="https://example.com/">',
    '<meta http-equiv="refresh" content="0">',
    '<a href="https://example.com/" ping="https://example.com/p">a</a>',
    '<table background="https://example.com/b.png"><tr><td>x</td></tr></table>',
    '<div codebase="https://example.com/"></div>',
    '<div srcdoc="x"></div>',
    '<img srcset="https://example.com/a.png 1x, http://192.168.1.2/b.png 2x">',
    '<img srcset="https://example.com/a.png 1x,/wiki/b.png 2x">',
    '<a href="data:text/html,x">a</a>',
    '<img src="data:image/svg+xml,x">',
    '<svg><image href="data:image/png;base64,AA=="></image></svg>',
    '<svg><a><set attributeName="href" to="https://example.com/"></set><text>x</text></a></svg>',
    '<svg><a><animate attributeName="xlink:href" values="https://example.com/"></animate><text>x</text></a></svg>',
    '<template shadowrootmode="closed"><p>x</p></template>',
    // A comma after an unbalanced "((": Chromium's single in-parens state ends the candidate there.
    '<img srcset="https://example.com/a.png 1x ((x), http://127.0.0.1:9/srcset.gif 2x">',
    // A trailing comma ends the URL: the next candidate is a URL, not a descriptor.
    '<img srcset="https://example.com/a.png, http://10.0.0.1/b.png 2x">',
    '<img src="https://example.com/a.png" attributionsrc="http://10.0.0.1/r">',
    '<a href="https://example.com/" attributionsrc="http://10.0.0.1/r">a</a>',
    '<div style="background:url(http://10.0.0.1/b.png)">x</div>',
    // The same splits with a relative candidate, which no token scan sees: they pin the splitter.
    '<img srcset="https://example.com/a.png 1x ((x), /wiki/b.png 2x">',
    '<img srcset="https://example.com/a.png, /wiki/b.png 2x">',
    '<img src="https://example.com/a.png" attributionsrc="">',
    "<div style=\"background:url('/wiki/b.png')\">x</div>",
    '<a href="//10.0.0.1/a">a</a>',
    '<blockquote cite="http://10.0.0.1/c">q</blockquote>',
    '<svg><rect width="9" height="9" filter="url(http://10.0.0.1/f.svg#f)"></rect></svg>',
    '<div style="background-image:image-set(&quot;http://10.0.0.1/a.png&quot; 1x)">x</div>',
    '<div style="background-image:-webkit-image-set(\'/wiki/a.png\' 1x)">x</div>',
    // CSS escapes in a style attribute, decoded as the browser does.
    '<div style="background:\\75 rl(\\68 ttp://10.0.0.1/b)">x</div>',
    '<div style="background:\\75 rl(\\68\\74\\74\\70:\\2f\\2f 10.0.0.1/b)">x</div>',
  ];
  test("reports every element or attribute that loads, navigates or runs something", () => {
    expect(vectors.filter((v) => check(docOf(`<div>${v}</div>`)).length === 0)).toEqual([]);
  });

  test("reads a URL as the browser does: tabs and newlines in it are dropped", () => {
    expect(check(docOf('<a href=" ht&#9;tp://10.0.0.1/a">x</a>'))).toEqual(['<a href="http://10.0.0.1/a">']);
  });

  // Free text a browser never loads: a page description, titles, alt text, aria labels
  // and data attributes that mention URLs, slashes or schemes in prose.
  test("raises no alarm on prose in attributes a browser does not load, a made-up attribute name included", () => {
    const doc = docOf(
      '<a href="#x" title="a // b">1</a><span title="use url(x) in CSS">2</span><span title="see file:scripts/x.ts">3</span>' +
        '<img src="data:image/png;base64,AA==" alt="Data:Overview"><span title="//TODO later">4</span>' +
        '<span title="the reader at http://localhost:3010/wiki?wiki=mimir" aria-label="open http://10.0.0.1/x" data-note="http://192.168.1.2/y">5</span>' +
        '<div data-question-choices="Keep http://localhost:3010 | //drop it | url(none)" data-question-id="q1">6</div>' +
        '<input placeholder="http://10.0.0.1" value="//10.0.0.1/a"><option label="http://10.0.0.1">o</option>' +
        '<div x-made-up="see http://10.0.0.1/a">7</div><div x-made-up="//10.0.0.1/a">8</div>',
    );
    doc.head.innerHTML = '<meta name="description" content="Agent-native plan: the /visual-plan // /visual-recap skills">';
    expect(check(doc)).toEqual([]);
  });

  test("the scan of every attribute raises no alarm on public URLs, fragments, image data or prose", () => {
    const doc = docOf(
      '<a href="https://github.com/a/b/pull/1" title="See https://github.com/a/b and //github.com/c" target="_blank" rel="noopener">pr</a>' +
        '<svg><path marker-end="url(#wm-1_pointEnd)" style="fill:url(#g1); stroke: red"></path><a href="#n1"><rect/></a></svg>' +
        '<div style="color: red; font: 12px/1.4 sans-serif; background:url(https://example.com/b.png)" data-src="flowchart LR&#10; A-->B" title="ratio 16:9, note: see below">x</div>' +
        '<img src="data:image/gif;base64,R0lGOD==" alt="data: none"><a href="#d1" data-export-dead="">d</a>',
    );
    expect(check(doc)).toEqual([]);
  });

  test("passes images as data URLs and every external srcset candidate, a data URL's comma included", () => {
    const doc = docOf(
      '<img src="data:image/png;base64,AA=="><img src="data:image/jpeg;base64,AA=="><picture><source srcset="data:image/webp;base64,AA== 1x, https://example.com/b.webp 2x"></picture>' +
        '<img srcset="https://example.com/a.png 480w,https://example.com/b.png 960w">',
    );
    expect(check(doc)).toEqual([]);
  });
});

describe("buildStandaloneHtml: the head <style>", () => {
  const build = (css: string) => buildStandaloneHtml({ title: "t", description: "", css, headHtml: "", articleHtml: "", source: "w/p", date: "d" });

  test("a closing style tag in the CSS is escaped, in any case", () => {
    const html = build(".a{}</style><script>x()</script>\n.b{}</STYLE ><p>");
    // Parsed, the CSS text stays inside the first <style>: no element after it holds it.
    const doc = new Window().document;
    doc.write(html);
    expect(doc.querySelector("head style")?.textContent).toContain("x()");
    expect(doc.querySelector("head style")?.textContent).toContain(".b{}");
    expect(doc.querySelectorAll("script:not([data-export-script])")).toHaveLength(0);
  });

  test("is one self-contained document: no stylesheet links, no external scripts", () => {
    const html = build(".tldr{color:red}");
    expect(html).not.toMatch(/<link\b/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).toContain(".tldr{color:red}");
  });
});

describe("sheetSources", () => {
  test("an SVG's own <style>, in the article or in an off-screen render host, does not reach the head; the reader's sheets and a blog's accent block do", async () => {
    const doc = new Window().document;
    // As the reader lays it out: a blog's accent <style> is a direct child of
    // #articleWrap, beside the article; mermaid draws in a body-level host off screen.
    doc.body.innerHTML =
      '<style id="reader">.r{}</style>' +
      '<div id="articleWrap"><style id="accent">.wiki-article-blog{--accent:#8a4a4a;}</style><div class="wiki-article" id="art"></div></div>' +
      '<div aria-hidden="true" style="position:absolute;left:-100000px" id="host"></div>';
    // SVGs built by hand: happy-dom cuts its parse short after a <style> inside an <svg>.
    const svgStyle = (parent: string, css: string) => {
      const ns = "http://www.w3.org/2000/svg";
      const svg = doc.createElementNS(ns, "svg");
      const style = doc.createElementNS(ns, "style");
      style.textContent = css;
      svg.append(style);
      doc.getElementById(parent)?.append(svg);
      return style;
    };
    const node = (n: unknown) => n as SheetLike["ownerNode"];
    const sheets: SheetLike[] = [
      { href: null, ownerNode: node(doc.getElementById("reader")) },
      { href: null, ownerNode: node(doc.getElementById("accent")) },
      { href: null, ownerNode: node(svgStyle("art", "#wm-1 .node{}")) },
      { href: null, ownerNode: node(svgStyle("host", "#wm-2 .node{}")) },
      { href: "http://localhost:3010/wiki.css", ownerNode: null },
    ];
    expect(await sheetSources(sheets, async () => ".linked{}")).toEqual([".r{}", ".wiki-article-blog{--accent:#8a4a4a;}", "", "", ".linked{}"]);
  });
});

/** The driver's pruning, with happy-dom standing in for the page: the rules
 *  whose selector matches the cleaned head and article or a state copy. */
function prunedCss(css: string, c: { headHtml: string; articleHtml: string }): string {
  const tree = lib.parseCss(css);
  const probe = docOf(`<div id="articleWrap">${[c.headHtml, c.articleHtml, ...lib.stateVariants(c.articleHtml), ...lib.headVariants(c.headHtml)].join("\n")}</div>`);
  const matched = lib.selectorCandidates(tree).filter((sel) => {
    try {
      return probe.querySelectorAll(sel).length > 0;
    } catch {
      return false;
    }
  });
  return lib.assembleCss(tree, new Set(matched));
}

// D5 and D7 in mimir plan muninn-wiki-effort-line-and-page-chain. Synthetic pages.
describe("export: the painted <PageChain> path", () => {
  test("the path renders as the reader painted it, and its rules survive the CSS pruning", () => {
    const meta = (n: string) => ({ name: n, relPath: `plans/${n}.mdx`, title: n }) as WikiPageMeta;
    const md = '<PageChain title="Kjeden">\n\n1. [[plans/a|Alfa, 22.09]]\n2. [[plans/b|Beta, 23.09]]\n3. [[plans/c|Gamma, 29.09]]\n4. [[plans/borte|Borte]]\n\n</PageChain>';
    const doc = docOf(`<div class="wiki-article lens-all">${renderWikiHtml(md, (t) => (t === "plans/borte" ? undefined : meta(t.slice(6))))}</div>`);
    const art = doc.querySelector(".wiki-article")!;
    paintPageChains(art, { pages: [{ relPath: "plans/a.mdx", plan_status: "shipped" }, { relPath: "plans/c.mdx", plan_status: "in-flight" }, { relPath: "plans/b.mdx", plan_status: "blocked" }], currentRelPath: "plans/b.mdx", lang: "no" });
    const cleaned = cleanExport({ headHtml: head, articleHtml: art.outerHTML, darkSvgs: [], readerOrigin: READER });
    const out = docOf(cleaned.articleHtml);
    expect(out.querySelector(".pc-head")?.textContent).toBe("siden er nr. 2 av 4 · neste: Gamma");
    expect(Array.from(out.querySelectorAll(".pc-stop"), (s) => s.className)).toEqual([
      "pc-stop pc-s-shipped",
      "pc-stop pc-s-blocked here",
      "pc-stop pc-s-in-flight",
      "pc-stop pc-s-none pc-missing",
    ]);
    // Links into the reader are dead in the file, their text kept.
    expect(out.querySelector(".pc-stop a.pc-label")?.hasAttribute("href")).toBe(false);
    expect(out.querySelector(".pc-stop a.pc-label")?.textContent).toBe("Alfa");
    const css = prunedCss(componentBlockCss(".wiki-article") + pageChainCss(".wiki-article"), cleaned);
    for (const rule of [
      ".wiki-article .page-chain.pc-painted > .pc-list { display: none; }",
      ".wiki-article .pc-stop.pc-s-in-flight > .pc-dot { background: var(--accent); }",
      ".wiki-article .pc-stop.pc-s-blocked > .pc-dot { background: var(--status-warning); }",
      ".wiki-article .pc-stop.pc-s-shipped > .pc-dot { background: var(--status-success); }",
      ".wiki-article .pc-stop.here > .pc-dot { outline: 2px solid var(--text-primary); outline-offset: 2px; }",
      ".wiki-article .pc-stop.pc-missing > .pc-label { color: var(--text-muted); }",
      // The narrow layout (390 px): the dot in its own column, the date below it.
      "@container pc-path (max-width: 34rem) {",
      ".wiki-article .pc-stop > .pc-dot { grid-column: 1; grid-row: 1; justify-self: center; margin: 0.2rem 0 0; }",
      ".wiki-article .pc-stop:first-child::before { top: 0.6rem; left: calc(0.5rem - 1px); }",
    ])
      expect(css.replace(/\s+/g, " ")).toContain(rule);
  });
});

describe("export: «Hva som er bestemt» from Overview to All", () => {
  const md = ["<StatusRows>", "", "- **Status:** i gang", "", "</StatusRows>", "", "<DecisionLog>", "", ...[1, 2, 3].map((n) => `- **D${n}** — Valg ${n} er tatt.`), "", "</DecisionLog>"].join("\n");
  const capture = () => cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-overview">${formatWebHtml(md, { reader: true, views: true, language: "no" })}</div>`, darkSvgs: [], readerOrigin: READER, lang: "no" });

  test("captured in Overview, the file starts in Overview with the view, and keeps All's rule that hides it", () => {
    const cleaned = capture();
    expect(docOf(cleaned.articleHtml).querySelector(".wiki-article.lens-overview .dw-view")).not.toBeNull();
    const css = prunedCss(lensCss() + decisionViewsCss(".wiki-article"), cleaned).replace(/\s+/g, " ");
    expect(css).toContain(".wiki-article.lens-all :is(.dw-view):not(.wiki-ref-peek *) { display: none !important; }");
    expect(css).toContain(".wiki-article .dw-row {");
  });

  test("the file's lens switch moves the article to All, where that rule applies", () => {
    const cleaned = capture();
    const html = buildStandaloneHtml({ title: "t", description: "", css: "", ...cleaned, source: "w/p", date: "d", lang: "no" });
    const w = new Window();
    w.document.documentElement.innerHTML = html.replace(/^<!DOCTYPE html>\s*<html[^>]*>|<\/html>\s*$/gi, "");
    // The exporter's own script, run against this document (happy-dom runs no script it parses).
    const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
    new Function("document", "window", script)(w.document, w);
    const all = w.document.querySelector('.wiki-lens-switch [data-lens="all"]') as unknown as HTMLButtonElement;
    expect(all).not.toBeNull();
    all.click();
    const art = w.document.querySelector(".wiki-article")!;
    expect(art.classList.contains("lens-all")).toBe(true);
    expect(art.querySelector(".dw-view")?.matches(".wiki-article.lens-all :is(.dw-view)")).toBe(true);
  });

  test("without the All copy the rule would have been pruned (why stateVariants carries it)", () => {
    const variants = lib.stateVariants(capture().articleHtml);
    expect(variants.some((v) => /class="wiki-article[^"]*\blens-all\b/.test(v))).toBe(true);
    expect(variants.some((v) => /class="wiki-article[^"]*\blens-overview\b/.test(v))).toBe(true);
  });
});

describe("a question card's answers side by side", () => {
  const md =
    '<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n| What | A | B |\n|---|---|---|\n| Door | red | blue |\n\n- **A — Keep it:** x\n- **B — Change it:** y\n\n</Question>\n';
  const html = renderWikiHtml(md, () => undefined, { wiki: "f", question: questionRenderOptionsFor(md, null, true, null), views: true });
  const out = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${html}</div>`, darkSvgs: [] }).articleHtml;

  test("the picture is there, its clicks are off, and the table button works", () => {
    const doc = docOf(out);
    expect(doc.querySelectorAll(".qt-answer .qt-row")).toHaveLength(2);
    for (const b of doc.querySelectorAll<HTMLButtonElement>(".qt-pick")) expect(b.disabled).toBe(true);
    const modes = [...doc.querySelectorAll<HTMLButtonElement>(".qt button[data-vc-mode]")];
    expect(modes.map((b) => b.disabled)).toEqual([false, false]);
    // The line that asks for a click would be untrue in the file.
    expect(doc.querySelector(".qt-hint")).toBeNull();
    // The rules of the table state are kept for the toggle.
    expect(lib.stateVariants(out).some((v) => v.includes("vc-mode-table"))).toBe(true);
  });
});

describe("choose a package", () => {
  const md =
    '<Question id="O1" choices="A|B">\n\n**What do we buy?**\n\n| Part | Price | A | B |\n|---|---|---|---|\n| Spade | $20–30 | ✓ | ✓ |\n| Rake | $5 | | ✓ |\n| **Total** | $25–35 | | |\n\n**Recommendation: A.** why\n\n</Question>\n';
  const html = renderWikiHtml(md, () => undefined, { wiki: "f", question: questionRenderOptionsFor(md, null, true, null), views: true });
  const picture = (articleHtml: string) => docOf(cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${articleHtml}</div>`, darkSvgs: [] }).articleHtml);
  const state = (d: ReturnType<typeof docOf>) => [
    [...d.querySelectorAll(".qp-tick")].map((b) => b.getAttribute("aria-pressed")),
    d.querySelectorAll(".qt-chosen, .qt-pick[aria-pressed=true]").length,
    d.querySelector(".qp-said")!.textContent,
    d.querySelector(".qp-amount")!.textContent,
  ];
  const WANT = [["true", "false"], 0, "The recommended rows are ticked", "$20–30"];

  test("the recommended rows are ticked and every click is off", () => {
    const d = picture(html);
    expect(state(d)).toEqual(WANT);
    for (const b of d.querySelectorAll<HTMLButtonElement>(".qp-tick, .qt-pick")) expect(b.disabled).toBe(true);
    expect([...d.querySelectorAll<HTMLButtonElement>(".qp button[data-vc-mode]")].map((b) => b.disabled)).toEqual([false, false]);
  });
  test("the exporter's own answer is not in the file's picture", () => {
    const live = docOf(html);
    const section = live.querySelector("section.qp") as unknown as Element;
    paintPackage(section, readPackage(section)!, { choice: "B", body: "" }, true, "en");
    section.querySelector('[data-qt-choice="B"]')!.classList.add("qt-chosen");
    section.querySelector('[data-qt-choice="B"] .qt-pick')!.setAttribute("aria-pressed", "true");
    const taken = live.querySelector("section.question")!.outerHTML;
    expect(state(docOf(taken))).toEqual([["true", "true"], 2, "Your answer: B", "$25–35"]);
    expect(state(picture(taken))).toEqual(WANT);
  });
});

describe("a story in the file", () => {
  const cell = (rows: string[]) => ["| a | b | c |", "|---|---|---|", ...rows].join("\n");
  const md = `<Story title="Tea">\n\n${cell(["| Boil | You | It boils. |", "| Steep | The pot | It steeps. |", "| Pour | You | You pour. |"])}\n\n${cell(["| Tea | Boil → Steep → Pour | You wait. |", "| Water | Boil → Pour | No wait. |"])}\n\n</Story>\n`;
  const html = renderWikiHtml(md, () => undefined, { wiki: "f", views: true });
  const cleaned = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${html}${html}</div>`, darkSvgs: [] });

  test("its own script shows the case that is clicked, in that story only", () => {
    const w = new Window();
    const d = w.document;
    const file = buildStandaloneHtml({ title: "t", description: "", css: "", ...cleaned, source: "w/p", date: "d", lang: "en" });
    d.documentElement.innerHTML = file.replace(/^<!DOCTYPE html>\s*<html[^>]*>|<\/html>\s*$/gi, "");
    const script = [...file.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
    new Function("document", "window", script)(d, w);
    expect(d.documentElement.classList.contains("st-js")).toBe(true);
    const buttons = [...d.querySelectorAll("section.st [data-st-pick]")] as unknown as HTMLButtonElement[];
    expect(buttons.map((b) => b.disabled)).toEqual([false, false, false, false]);
    buttons[1]!.click();
    expect([...d.querySelectorAll("section.st")].map((s) => s.getAttribute("data-st-case"))).toEqual(["1", "0"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "true", "false"]);
  });

  test("the rules for every case and for a page with its script survive the CSS pruning", () => {
    const variants = lib.stateVariants(cleaned.articleHtml);
    expect(variants.some((v) => v.includes('data-st-case="1"'))).toBe(true);
    // A rule per case, as a later change could write them.
    const css = prunedCss('.st[data-st-case="0"] .a{} .st[data-st-case="0"] .st-line{color:red} .st[data-st-case="1"] .st-line{color:blue} .st[data-st-case="2"] .st-line{color:pink}', cleaned);
    expect([css.includes("red"), css.includes("blue"), css.includes("pink")]).toEqual([true, true, false]);
  });
});

describe("a rule to try in the file", () => {
  const md = `<TryRule title="Post">\n\n| N | R |\n|---|---|\n| Weight | 0–20 kg |\n| Price | $3 |\n| Most | $40 |\n| **Postage** | the lower of Price × Weight and Most |\n\n| E | Weight | Price | Postage |\n|---|---|---|---|\n| Small | 5 kg | | $15 |\n| Last year | 5 kg | $4 | $20 |\n| Heavy | 18 kg | | $40 |\n\n</TryRule>\n`;
  const html = renderWikiHtml(md, () => undefined, { wiki: "f", views: true });
  const cleaned = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${html}${html}</div>`, darkSvgs: [] });

  test("its own script answers the slider, the examples and the way back, in that rule only", () => {
    const w = new Window();
    const d = w.document;
    const file = buildStandaloneHtml({ title: "t", description: "", css: "", ...cleaned, source: "w/p", date: "d", lang: "en" });
    d.documentElement.innerHTML = file.replace(/^<!DOCTYPE html>\s*<html[^>]*>|<\/html>\s*$/gi, "");
    const script = [...file.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
    new Function("document", "window", script)(d, w);
    expect(d.documentElement.classList.contains("try-js")).toBe(true);
    const [first, second] = [...d.querySelectorAll("section.try")];
    const says = (s: typeof first) => [...s!.querySelectorAll(".try-big b")].map((b) => b.textContent!.replaceAll("\u00a0", " "));
    const controls = [...first!.querySelectorAll(".try-plot :is(button, input)")] as unknown as HTMLButtonElement[];
    expect(controls.map((b) => b.disabled)).toEqual([false, false, false, false, false]);
    controls.find((b) => b.textContent === "Last year")!.click();
    expect([says(first), says(second)]).toEqual([["5 kg", "$20"], ["5 kg", "$15"]]);
    const slider = first!.querySelector("input.try-slider")! as unknown as HTMLInputElement;
    slider.value = "9";
    slider.dispatchEvent(new w.Event("input", { bubbles: true }) as unknown as Event);
    expect(says(first)).toEqual(["9 kg", "$36"]);
    controls.find((b) => b.hasAttribute("data-try-own"))!.click();
    expect(says(first)).toEqual(["9 kg", "$27"]);
  });

  test("the rule that shows the tables when no script runs survives the CSS pruning", () => {
    // The capture is of a page whose script has run, so the rule matches nothing there.
    const tree = lib.parseCss(tryRuleCss(".wiki-article"));
    const page = docOf(cleaned.articleHtml);
    page.documentElement.classList.add("try-js");
    const css = lib.assembleCss(tree, new Set(lib.selectorCandidates(tree).filter((sel) => page.querySelectorAll(sel).length > 0)));
    expect(css).toContain(":root:not(.try-js) .wiki-article .try > .vc-table");
  });

  test("the rules for every set's picture and the line for changed numbers survive the CSS pruning", () => {
    const css = prunedCss('.try-draw:not([hidden])[data-try-set="1"] .try-hair{color:red} .try-note:not([hidden]){color:blue} .try-draw[data-try-set="2"]{color:pink}', cleaned);
    expect([css.includes("red"), css.includes("blue"), css.includes("pink")]).toEqual([true, true, false]);
  });
});

describe("a visit under a package in the file", () => {
  const md =
    '<Question id="O1" choices="A|B">\n\n**What do we buy?**\n\n| Part | Price | Needs | A | B |\n|---|---|---|---|---|\n| Spade | $20 | | ✓ | ✓ |\n| Rake | $5 | Spade | | ✓ |\n| **Total** | $25 | | | |\n\n| Step | Who | Today | With it | Row |\n|---|---|---|---|---|\n| Digs | You | By hand | Fast | Spade |\n| Rakes | A friend | By hand | Neat | Rake |\n\n- **A — One:** x\n- **B — Two:** y\n\n**Recommendation: A.** why\n\n</Question>\n';
  const html = renderWikiHtml(md, () => undefined, { wiki: "f", question: questionRenderOptionsFor(md, null, true, null), views: true });

  test("the recommended rows' steps, whatever the exporter had ticked, and its own script lights a step's row", () => {
    const live = docOf(html);
    const section = live.querySelector("section.qp") as unknown as Element;
    paintPackage(section, readPackage(section)!, { choice: null, body: "My own mix: Rake" }, true, "en");
    expect(live.querySelectorAll("[data-qp-need]").length).toBe(1);
    const taken = live.querySelector("section.question")!.outerHTML;
    const cleaned = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${taken}</div>`, darkSvgs: [] });
    const w = new Window();
    const d = w.document;
    const file = buildStandaloneHtml({ title: "t", description: "", css: "", ...cleaned, source: "w/p", date: "d", lang: "en" });
    d.documentElement.innerHTML = file.replace(/^<!DOCTYPE html>\s*<html[^>]*>|<\/html>\s*$/gi, "");
    const script = [...file.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
    new Function("document", "window", script)(d, w);
    expect([...d.querySelectorAll(".qv-step.qv-on .qv-name")].map((e) => e.textContent)).toEqual(["Digs"]);
    expect(d.querySelectorAll("[data-qp-need]").length).toBe(0);
    d.querySelector('[data-qv-step="1"]')!.dispatchEvent(new w.Event("pointerover", { bubbles: true }));
    expect([...d.querySelectorAll(".qp-row.qv-lit .qp-name")].map((e) => e.textContent)).toEqual(["Rake"]);
    expect(prunedCss(".qv-step.qv-lit{color:red} .qp-row.qv-lit{color:blue}", cleaned)).toMatch(/red[^]*blue/);
  });
});

describe("a case board's limit view in the file", () => {
  const yaml = Array.from({ length: 14 }, (_, i) => `- {id: LIB-${i + 1}, status: ${i % 2 ? "ok" : "wrong"}, days: ${i + 1}}`).join("\n");
  const md = '<CaseBoard src="loans.yaml" view="limit" number="days" limit="12" unit="days" />\n';
  const board = renderWikiHtml(md, () => undefined, { wiki: "f", views: true, files: new Map([["loans.yaml", { ok: true, text: yaml }]]) });
  const cleaned = cleanExport({ ...captured(), articleHtml: `<div class="wiki-article lens-all">${board}</div>`, darkSvgs: [] });

  test("the file's own script moves the line, lists the cases over it and opens one", () => {
    const w = new Window();
    const d = w.document;
    const file = buildStandaloneHtml({ title: "t", description: "", css: "", ...cleaned, source: "w/p", date: "d", lang: "en" });
    d.documentElement.innerHTML = file.replace(/^<!DOCTYPE html>\s*<html[^>]*>|<\/html>\s*$/gi, "");
    const script = [...file.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
    new Function("document", "window", script)(d, w);
    expect(d.documentElement.classList.contains("cbl-js")).toBe(true);
    expect([...d.querySelectorAll(".cbl :is(button, input)")].filter((b) => b.hasAttribute("disabled"))).toEqual([]);
    const side = (s: string) => d.querySelector(`[data-cbl-side=${s}] strong`)!.textContent;
    const listed = () => [...d.querySelectorAll(".cbl-list > li:not([hidden]) .cbl-ref")].map((a) => a.textContent);
    expect([side("under"), side("over"), listed()]).toEqual(["12 days or less: 12 cases", "Over 12 days: 2 cases", ["LIB-14", "LIB-13"]]);
    const range = d.querySelector("input.cbl-range") as unknown as HTMLInputElement;
    range.value = "2";
    range.dispatchEvent(new w.Event("input", { bubbles: true }) as unknown as Event);
    expect([side("under"), side("over"), listed().length, listed().at(-1)]).toEqual(["2 days or less: 2 cases", "Over 2 days: 12 cases", 10, "LIB-5"]);
    expect(range.getAttribute("aria-valuetext")).toBe("2 days. Over: 12 cases, 6 wrong, 6 ok");
    const press = (key: string) => (range.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event), side("under"));
    expect(["ArrowRight", "End", "Home", "ArrowRight", "ArrowRight"].map(press).at(-1)).toBe("2 days or less: 2 cases");
    expect(press("End")).toBe("14 days or less: 14 cases");
    expect(["Home", "ArrowUp", "PageUp", "ArrowDown", "PageUp"].map(press).at(-1)).toBe("2 days or less: 2 cases");
    const more = d.querySelector(".cbl-more") as unknown as HTMLButtonElement;
    expect([more.hidden, more.textContent]).toEqual([false, "Show all 12"]);
    more.click();
    expect([listed().length, more.textContent]).toEqual([12, "Show the first 10"]);
    (d.querySelector(".cbl-mark") as unknown as HTMLButtonElement).click();
    expect(d.querySelector(".cbl .cb-dots-say")!.innerHTML).toBe("LIB-1 — wrong, 1 days");
  });

  test("the rule for a pressed mark survives the CSS pruning", () => {
    expect(prunedCss('.cb-dot[aria-pressed="true"] { color: red } .cb-dot[aria-pressed="mixed"] { color: blue }', cleaned)).toMatch(/red(?!.*blue)/s);
  });
});
