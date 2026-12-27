/**
 * The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5, D11): its
 * resolution order and the fixed points where it changes.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { resolveRailLens } from "../../../format/reader-lens.ts";
import { adoptRailListing, chooseRailLens, railLanguage, railLens, reresolveRailLens, resetRailLensForTest } from "./wiki-rail-lens.ts";
import { firstSummarySentence, railHelpHtml, railLensControlsHtml } from "./wiki-rail-lens-view.ts";

test("the wiki's language: the server's word stands before, after and against the list; without it, the list's", () => {
  const g = globalThis as { __WIKI_LANGUAGE__?: unknown };
  resetRailLensForTest();
  try {
    expect(railLanguage()).toBe("en");
    g.__WIKI_LANGUAGE__ = "no";
    expect(railLanguage()).toBe("no");
    adoptRailListing(null, "en", null);
    expect(railLanguage()).toBe("no");
    g.__WIKI_LANGUAGE__ = null;
    expect(railLanguage()).toBe("en");
    adoptRailListing(null, "no", null);
    expect(railLanguage()).toBe("no");
  } finally {
    delete g.__WIKI_LANGUAGE__;
    resetRailLensForTest();
  }
});

describe("resolveRailLens: the stored choice, then the wiki's default, then All — never ?lens=, never Agent", () => {
  test.each([
    ["overview", "all", "overview"],
    ["all", "overview", "all"],
    [null, "overview", "overview"],
    [null, null, "all"],
    ["agent", null, "all"],
    ["agent", "overview", "overview"],
    ["bogus", "alt", "all"],
  ] as const)("stored %p, default %p ⇒ %p", (stored, def, want) => {
    expect(resolveRailLens(stored, def)).toBe(want);
  });
});
