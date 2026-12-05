/**
 * The «Earlier work» shelf's label painter (plan `muninn-wiki-rail-earlier-work`,
 * D5): a month label prints the month, and the `none` month an undated series
 * sits under prints «No date», never the raw key.
 */
import { describe, expect, test } from "bun:test";
import { shelfLabelHtml } from "./wiki-series-shelf.ts";

describe("shelfLabelHtml", () => {
  const month = (label: string) => shelfLabelHtml({ kind: "shelf-label", section: "series", level: "month", label });

  test("a month label prints the short month and year", () => {
    expect(month("2026-09")).toContain(">Sep 2026<");
  });

  test("the undated label prints «No date», not the key", () => {
    expect(month("none")).toContain(">No date<");
    expect(month("none")).not.toContain(">none<");
  });

  test("a sub-heading carries its count", () => {
    expect(shelfLabelHtml({ kind: "shelf-label", section: "series", level: "sub", label: "Finished", count: 3 })).toContain(
      'Finished <span class="wiki-shelf-n">3</span>',
    );
  });
});
