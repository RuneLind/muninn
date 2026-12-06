/**
 * The culled page's per-wiki labels, the markups built from them (a Connections
 * row, a mini-graph node, the banner) and the rail's hide rule. Pure, so
 * `bun test` loads it without a DOM.
 */

import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_CULL_LABELS,
  connItemHtml,
  cullBannerHtml,
  cullLabels,
  cullToggleText,
  miniNodeHtml,
  parseCullLabels,
  railPool,
  RETIRED_REVEAL_ATTR,
  retiredRevealHtml,
  setCullLabels,
} from "./wiki-cull-view.ts";
import type { WikiListing } from "./wiki-filter.ts";

const page = (over: Partial<WikiListing> = {}): WikiListing =>
  ({
    name: "p",
    title: "A very long page title that the Connections column clips with an ellipsis",
    type: "plan",
    domain: "ai",
    tags: [],
    aliases: [],
    relPath: "plans/p.md",
    linkCount: 0,
    backlinkCount: 0,
    ...over,
  }) as WikiListing;

const NORWEGIAN = { toggle: "Vis utfasede ({n})", banner: "Utfaset", marker: "Utfaset", successor: "Erstattet av" };

afterEach(() => setCullLabels(undefined));

describe("cullBannerHtml", () => {

  test("prefix, escaped reason and the successor link", () => {
    const html = cullBannerHtml(page({ culled: true, cullReason: "Replaced <soon>" }), {
      relPath: "concepts/new.md",
      title: "New & better",
      href: "/wiki?relPath=concepts%2Fnew.md",
    });
    expect(html).toContain('<strong class="wiki-cull-banner-label">Retired</strong>');
    expect(html).toContain(": Replaced &lt;soon&gt;");
    expect(html).toContain('data-cull-go="concepts/new.md"');
    expect(html).toContain("Superseded by <a");
    expect(html).toContain(">New &amp; better</a>");
  });
});
