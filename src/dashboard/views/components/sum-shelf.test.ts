/** The shelf card's thumbnail cell, evaluated from the REAL script source. */
import { describe, expect, test } from "bun:test";
import { sumShelfScript, sumShelfStyles } from "./sum-shelf.ts";

interface Shelf {
  thumbnailHtml: (url: unknown) => string;
  shelfWindow: (total: number, filterKey: string) => number;
  shelfMoreHtml: (shown: number, total: number) => string;
  shelfNextLimit: (shown: number, mode: string | null) => number;
  shelfFilterKey: () => string;
  setFilters: (domain: string | null, source: string | null, category: string | null) => void;
  setLimit: (n: number) => void;
}

function load(): Shelf {
  const ctx = {
    document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    esc: (s: unknown) =>
      String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  };
  return new Function(
    "ctx",
    `var document = ctx.document; var esc = ctx.esc; var activeDomain = null;\n${sumShelfScript()}\n` +
      `return { thumbnailHtml: thumbnailHtml, shelfWindow: shelfWindow, shelfMoreHtml: shelfMoreHtml,
        shelfNextLimit: shelfNextLimit, shelfFilterKey: shelfFilterKey,
        setFilters: function(d, s, c) { activeDomain = d; activeSource = s; activeShelfCategory = c; },
        setLimit: function(n) { shelfLimit = n; } };`,
  )(ctx);
}

describe("sum-shelf: the thumbnail cell", () => {
  const { thumbnailHtml } = load();

  test("anything that is not an https url renders nothing", () => {
    expect(thumbnailHtml("http://i.vimeocdn.com/a.jpg")).toBe("");
    expect(thumbnailHtml("javascript:alert(1)")).toBe("");
    expect(thumbnailHtml("")).toBe("");
    expect(thumbnailHtml(undefined)).toBe("");
    expect(thumbnailHtml(7)).toBe("");
  });
});

describe("sum-shelf: the paging window", () => {

  test("the window key covers every shelf filter", () => {
    const { shelfFilterKey, setFilters } = load();
    setFilters(null, null, null);
    const base = shelfFilterKey();
    for (const [d, s, c] of [["life", null, null], [null, "youtube", null], [null, null, "ai/e2e"]] as const) {
      setFilters(d, s, c);
      expect(shelfFilterKey()).not.toBe(base);
    }
    setFilters(null, null, null);
    expect(shelfFilterKey()).toBe(base);
  });
});
