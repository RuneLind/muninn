/**
 * The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5, D11): its
 * resolution order and the fixed points where it changes.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { resolveRailLens } from "../../../format/reader-lens.ts";
import { adoptRailListing, chooseRailLens, railLanguage, railLens, reresolveRailLens, resetRailLensForTest } from "./wiki-rail-lens.ts";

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

describe("the rail's lens changes at fixed points only", () => {
  beforeEach(() => resetRailLensForTest());

  test("All until a listing arrives; no stored choice and defaultLens overview gives Overview once it does", () => {
    expect(railLens()).toBe("all");
    expect(adoptRailListing("overview", "no", null)).toBe(true);
    expect(railLens()).toBe("overview");
    expect(railLanguage()).toBe("no");
  });

  test("a later listing (a background refresh) never re-resolves it", () => {
    adoptRailListing("overview", "en", null);
    expect(adoptRailListing("all", "en", "all")).toBe(false);
    expect(railLens()).toBe("overview");
  });

  test("an Agent choice is ignored; Overview and All are adopted", () => {
    adoptRailListing(null, "en", null);
    expect(chooseRailLens("agent")).toBe(false);
    expect(railLens()).toBe("all");
    expect(chooseRailLens("overview")).toBe(true);
    expect(railLens()).toBe("overview");
    expect(chooseRailLens("overview")).toBe(false);
  });

  test("another tab's stored choice reaches the rail at the next navigation, not before", () => {
    adoptRailListing(null, "en", null);
    // Another tab stores Overview; this tab repaints in the background: nothing moves.
    expect(railLens()).toBe("all");
    expect(reresolveRailLens("overview")).toBe(true);
    expect(railLens()).toBe("overview");
    expect(reresolveRailLens("overview")).toBe(false);
  });

  test("a navigation before any listing changes nothing", () => {
    expect(reresolveRailLens("overview")).toBe(false);
    expect(railLens()).toBe("all");
  });
});
