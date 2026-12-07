import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { SYSTEM_PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { COMPACT_WORDS, DL_COMPACT_SHOWN, LENS_LABELS, MORE_WORDS } from "../src/format/reader-lens.ts";
import { articleHeadHtml } from "../src/dashboard/views/components/wiki-browser.ts";
import type { WikiListing } from "../src/wiki/core/wiki-filter.ts";
import {
  THEME_MODES,
  assembleCss,
  buildStandaloneHtml,
  cleanExport,
  exportLabels,
  exportScript,
  headVariants,
  normalizeSelector,
  parseCliArgs,
  parseCss,
  renameSvgIds,
  restoreMermaid,
  selectorCandidates,
  selfCheck,
  sheetSources,
  stashMermaid,
  stateVariants,
  type RuleNode,
} from "./wiki-export-html-lib.ts";

// A mermaid SVG as the reader renders one: a scoped <style> with a child combinator.
// happy-dom 21.0.4 drops everything after such a <style> when it parses it in place.
const mermaid = (id: string, fill = "red") =>
  `<svg id="${id}" class="flowchart"><style>#${id} .node>rect{fill:${fill}}</style>` +
  `<marker id="${id}_flowchart-v2-pointEnd"><path d="M0,0"/></marker>` +
  `<path marker-end="url(#${id}_flowchart-v2-pointEnd)"/></svg>`;

/**
 * The head as the reader draws it (its real builder, `articleHeadHtml`), then
 * what the reader adds at runtime: the lane control in the status line, the
 * decisions count pill, a stale pill and the cost strip. `aboutHidden` is a
 * capture in Overview. The reader's lens switch is in its top bar, not here.
 */
function quietHead(o: { title?: string; aboutHidden?: boolean; lang?: "no" | "en" } = {}): string {
  const listing = { name: "lykt", title: o.title ?? "Nye lykter", type: "plan", plan_status: "in-flight", tags: ["lykt"], aliases: [], relPath: "plans/lykt.mdx", linkCount: 0, backlinkCount: 0, created: "2026-02-01", updated: "2026-03-14" } as unknown as WikiListing;
  let h = articleHeadHtml(listing, false, o.lang ?? "no")
    .replace('<span class="wiki-sl-lane"></span>', '<span class="wiki-sl-lane"><button type="button" class="wiki-moves-pill wiki-moves-pill-you wiki-sl-waiting" title="Jump to the next steps">✋ 2 venter på deg</button></span>')
    .replace('<span class="wiki-flag-home">', '<button type="button" class="wiki-count-pill wiki-count-pill-decisions">2 decisions</button><span class="wiki-flag-home">')
    .replace('<span id="wikiStalePill" class="wiki-stale-pill-slot"></span>', '<span id="wikiStalePill" class="wiki-stale-pill-slot"><button class="wiki-stale-pill">0 stale</button></span>')
    .replace("</div></div></div>", '</div><div class="wiki-prov-strip">the 1 session that wrote this page cost $6.53</div></div></div>');
  if (o.aboutHidden) h = h.replace('aria-expanded="true"', 'aria-expanded="false"').replace('id="wikiAboutPage"', 'id="wikiAboutPage" hidden=""');
  return h;
}

const head = quietHead({ title: "T" });

const article =
  `<div class="wiki-article lens-all">` +
  `<h3 id="brief">Brief<button type="button" class="wiki-wt-btn" data-walkthrough-btn="">walk</button></h3>` +
  `<details class="fold" data-export-was-open="0" open><summary>Design</summary>` +
  `<div class="diagram"><div class="diagram-body">${mermaid("wm-1")}</div><button type="button" class="diagram-expand">⤢</button></div>` +
  `</details>` +
  `<details class="fold" data-export-was-open="1" open><summary>Open fold</summary>body</details>` +
  `<section class="vc vc-kind-range"><span class="vc-group"><button type="button" class="vc-btn" data-vc-mode="chart">Chart</button></span></section>` +
  `<section class="decision-log"><div class="dl-item"><span class="dl-text">D1 <button type="button" class="dl-more">more</button><span class="dl-rest">rest</span></span></div>` +
  `<div class="dl-item"><span class="dl-text">D2</span></div>` +
  `<button type="button" class="dl-all" aria-expanded="false">Show all 7 decisions</button></section>` +
  `<p><a href="https://docs.flowcase.com/cvs">ext</a> <a href="http://localhost:3010/wiki?x=1">local</a> ` +
  `<a href="/wiki?wiki=mimir">rel</a> <a href="#cost">hash</a></p>` +
  `<form class="q-card"><input type="radio"><textarea></textarea><button type="button" class="q-send">Send</button></form>` +
  `</div>`;

const captured = () => ({ headHtml: head, articleHtml: article, darkSvgs: [mermaid("wm-1", "blue")] });

describe("buildStandaloneHtml", () => {
  const html = buildStandaloneHtml({
    title: 'A <plan> & "quotes"',
    description: "d",
    css: ".tldr{color:red}",
    headHtml: '<div class="wiki-article-head"><h1>A</h1></div>',
    articleHtml: '<div class="wiki-article lens-all">body</div>',
    source: "mimir/plans/x.mdx",
    date: "2026-11-18",
  });

  test("escapes the title and names its source", () => {
    expect(html).toContain("<title>A &lt;plan&gt; &amp; &quot;quotes&quot;</title>");
    expect(html).toContain("Exported 2026-11-18 from mimir/plans/x.mdx.");
  });
});
