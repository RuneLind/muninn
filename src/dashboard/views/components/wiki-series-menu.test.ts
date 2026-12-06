/**
 * The series editor's PURE half: which series the menu offers, what it says
 * about the page it was opened on, and the two writes a head move is.
 *
 * Everything here is a fact about the listing, so it is testable without a
 * browser — which is the whole reason the module exists apart from
 * `wiki-series-controller.ts`.
 */

import { describe, expect, test } from "bun:test";
import {
  buildSeriesMenu,
  canEditSeriesPage,
  headMoveWrites,
  seriesMenuHtml,
  SERIES_MENU_MAX,
  SERIES_VALUE_MAX,
} from "./wiki-series-menu.ts";
import { normalizeSeriesKey } from "./wiki-groups.ts";
import type { WikiListing } from "./wiki-filter.ts";

function page(relPath: string, over: Partial<WikiListing> = {}): WikiListing {
  return {
    name: relPath.replace(/^.*\//, "").replace(/\.mdx?$/, ""),
    relPath,
    title: over.title ?? relPath,
    type: "note",
    tags: [],
    linkCount: 0,
    backlinkCount: 0,
    ...over,
  } as WikiListing;
}

/** Four pages: a labelled head, a member sharing the key in another case, a
 *  member of a second series, and a page in none. */
const PAGES: WikiListing[] = [
  page("plans/alpha.mdx", {
    title: "Alpha plan",
    series: "prov",
    seriesLabel: "Wiki provenance",
    plan_status: "in-flight",
    status_date: "2026-09-02",
  }),
  page("plans/beta.mdx", {
    title: "Beta plan",
    series: "Prov",
    plan_status: "shipped",
    status_date: "2026-09-01",
  }),
  page("plans/rail.mdx", {
    title: "Rail plan",
    series: "rail",
    plan_status: "shipped",
    status_date: "2026-05-01",
  }),
  page("plans/lone.mdx", { title: "Lone plan", plan_status: "proposed" }),
];

describe("headMoveWrites", () => {
  test("clears the old head FIRST, then sets the new one", () => {
    const m = buildSeriesMenu(PAGES, "plans/alpha.mdx")!;
    expect(headMoveWrites(m, "plans/beta.mdx", "Wiki provenance")).toEqual([
      { relPath: "plans/alpha.mdx", series: "prov", seriesLabel: null },
      { relPath: "plans/beta.mdx", series: "prov", seriesLabel: "Wiki provenance" },
    ]);
  });

  test("is ONE write when the target already is the head", () => {
    const m = buildSeriesMenu(PAGES, "plans/alpha.mdx")!;
    expect(headMoveWrites(m, "plans/alpha.mdx", "Renamed")).toEqual([
      { relPath: "plans/alpha.mdx", series: "prov", seriesLabel: "Renamed" },
    ]);
  });

  test("is ONE write when no member carries a label yet", () => {
    const unlabelled = PAGES.map((p) =>
      p.relPath === "plans/alpha.mdx" ? { ...p, seriesLabel: undefined } : p,
    );
    const m = buildSeriesMenu(unlabelled, "plans/beta.mdx")!;
    expect(m.headRel).toBe("");
    expect(headMoveWrites(m, "plans/beta.mdx", "New name")).toEqual([
      { relPath: "plans/beta.mdx", series: "Prov", seriesLabel: "New name" },
    ]);
  });
});

describe("seriesMenuHtml", () => {

  test("escapes a title, a label and a key into every sink", () => {
    const nasty = [
      page("plans/x.mdx", {
        title: '<img src=x onerror="a">',
        series: '"><script>',
        seriesLabel: "<b>lab</b>",
        plan_status: "shipped",
        status_date: "2026-01-01",
      }),
    ];
    const html = seriesMenuHtml(buildSeriesMenu(nasty, "plans/x.mdx")!, true);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>lab</b>");
  });
});
