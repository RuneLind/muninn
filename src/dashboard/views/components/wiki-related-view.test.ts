/**
 * `relatedSectionHtml` — the block's empty guard and the row markup the panel's
 * delegated handler keys on.
 *
 * The guard is the shape a Playwright spec cannot reach: an omitted block has
 * no element to assert on, so "the section is absent" and "the page has no
 * related work" are the same DOM either way. Pinned here instead.
 */

import { describe, expect, test } from "bun:test";
import {
  orderRelated,
  relatedAgeHtml,
  relatedHopHtml,
  relatedSectionHtml,
  strengthBarHtml,
  type RelatedListing,
} from "./wiki-related-view.ts";
import { STRENGTH_MAX } from "../../../wiki/related-constants.ts";

const DAY = 86_400_000;
/** One fixed instant: every age below is relative to it. */
const NOW = Date.parse("2026-10-04T12:00:00Z");

function row(over: Partial<RelatedListing> = {}): RelatedListing {
  return {
    name: "citer",
    relPath: "plans/citer.md",
    title: "Citing plan",
    type: "plan",
    why: "cites this page",
    ...over,
  } as RelatedListing;
}

describe("relatedSectionHtml", () => {

  test("the series opener renders per ROW, and only where a series may land", () => {
    const rows = [
      row({ relPath: "plans/citer.md" }),
      // An `.html` explainer (mimir carries 94) and the wiki's own bookkeeping
      // page: the route refuses both, so an opener on them can only produce a
      // refusal.
      row({ name: "report", relPath: "blogs/report.html" }),
      row({ name: "index", relPath: "plans/index.md" }),
    ];
    const html = relatedSectionHtml(rows, true);
    expect(html).toContain('data-series-menu="plans/citer.md"');
    expect(html).not.toContain('data-series-menu="blogs/report.html"');
    expect(html).not.toContain('data-series-menu="plans/index.md"');
    expect(html.match(/data-series-menu=/g) ?? []).toHaveLength(1);
    // Not editable ⇒ no opener at all, on any row — a visible control that
    // cannot act is the dead control #557's F2 decision rejected.
    expect(relatedSectionHtml(rows, false)).not.toContain("data-series-menu");
    expect(relatedSectionHtml(rows)).not.toContain("data-series-menu");
  });

  test("the why line and the title are escaped", () => {
    const html = relatedSectionHtml([row({ title: "<script>", why: "<b>why</b>" })]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>why</b>");
    expect(html).toContain("&lt;b&gt;why&lt;/b&gt;");
  });
});
