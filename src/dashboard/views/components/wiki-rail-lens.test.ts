/**
 * The rail's lens (plan `muninn-wiki-rail-effort-headings`, D5, D11): its
 * resolution order and the fixed points where it changes.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { resolveRailLens } from "../../../format/reader-lens.ts";
import { adoptRailListing, chooseRailLens, railLanguage, railLens, reresolveRailLens, resetRailLensForTest } from "./wiki-rail-lens.ts";
import { firstSummarySentence, railHelpHtml, railLensControlsHtml } from "./wiki-rail-lens-view.ts";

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

describe("railHelpHtml, the «?» popover's text (D7)", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, " ");

  // The ACTIVITY heading reads "Activity" in every language (its label in
  // `buildRail`), so the help names the section as it is on screen.
  test.each(["en", "no"] as const)("%s: names the section Activity, as the heading reads it", (lang) => {
    for (const themes of [false, true]) {
      const { html, label } = railHelpHtml(lang, themes, null);
      expect(label).toContain("Activity");
      expect(text(html)).toMatch(/^\s*\S+ Activity\s+Activity:/);
      expect(text(html)).not.toContain("Aktivitet");
    }
  });

  test("no: the «?» button's name and the switch group's label are Norwegian, and name Activity", () => {
    const html = railLensControlsHtml("overview", "no", false);
    expect(html).toContain('aria-label="Hva Activity viser"');
    expect(html).toContain('title="Hva Activity viser"');
    expect(html).toContain('aria-label="Visning i sidelisten"');
  });

  test("the map's run date is the day in Oslo, not in UTC", () => {
    const lateEvening = Date.UTC(2026, 11, 4, 23, 30); // 00:30 on 5 December in Oslo
    expect(railHelpHtml("en", false, lateEvening).html).toContain("(map of 2026-12-05)");
    expect(railHelpHtml("no", true, lateEvening).html).toContain("(kart fra 2026-12-05)");
  });
});

describe("firstSummarySentence, the calm heading's second line (D3)", () => {
  test.each([
    ["Ship the rail. Then the follow-ups.", "Ship the rail."],
    ["Is it done? Not yet.", "Is it done?"],
    ["One sentence with no full stop", "One sentence with no full stop"],
    ["  Padded.  Second.  ", "Padded."],
    ["", ""],
  ])("%p ⇒ %p", (text, want) => {
    expect(firstSummarySentence(text)).toBe(want);
  });
});
