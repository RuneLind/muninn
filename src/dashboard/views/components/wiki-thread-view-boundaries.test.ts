/**
 * PR 4's markup (plan `muninn-wiki-work-thread-grouping`): the boundary
 * chips, the card ⋯ stacked under the 📌, a Sessions-stop card without a 📌,
 * the row ⋯ on its own attribute, the ⋯ menus, `▸ split into N sessions`,
 * the `also in:` line, and the Group menu's Sessions stop and reset area.
 */

import { describe, expect, test } from "bun:test";
import {
  groupCardMenuHtml,
  saveSeriesConfirmHtml,
  threadAlsoInHtml,
  threadCardHeaderHtml,
  threadCardMenuHtml,
  threadRowMenuBtnHtml,
  threadRowMenuHtml,
  threadSessionsToggleHtml,
  workGroupMenuHtml,
} from "./wiki-thread-view.ts";
import type { RailGroupCard, RailThreadCard, RailWorkControl } from "./wiki-recents.ts";
import type { WikiListing } from "./wiki-filter.ts";
import type { SaveSeriesPlan } from "./wiki-work-series.ts";
import { WIKI_READONLY_BLOCKED_SELECTOR } from "./wiki-readonly-client.ts";
import { seriesMenuBtnHtml } from "./wiki-series-menu.ts";

const NOW = Date.UTC(2026, 9, 17, 20, 0);
const card = (o: Partial<RailThreadCard> = {}): RailThreadCard => ({
  key: "plans/a.md",
  foldKey: "thread:plans/a.md",
  toggleKey: "thread:plans/a.md",
  name: "Alpha",
  open: false,
  pinned: false,
  pinAnchor: "plans/a.md",
  focus: [],
  created: [],
  touched: [],
  sessions: [{ id: "s1", provider: "claude", first: NOW - 7200_000, last: NOW - 3600_000, title: "t" }],
  movesYou: 0,
  score: 1,
  ...o,
});
const listing = (relPath: string): WikiListing => ({ relPath, name: relPath, title: `T ${relPath}`, type: "plan", domain: "ai", tags: [], aliases: [], linkCount: 0, backlinkCount: 0 }) as WikiListing;

describe("row ⋯ and the menus", () => {
  test("the row ⋯ has its own attribute, never the series opener's (which the read-only blocker refuses)", () => {
    const btn = threadRowMenuBtnHtml("plans/a.html");
    expect(btn).toContain('data-thread-row-menu="plans/a.html"');
    expect(btn).not.toContain("data-series-menu");
    const host = `<div>${btn}</div>`;
    expect(WIKI_READONLY_BLOCKED_SELECTOR.split(",").some((sel) => sel.trim() === "[data-thread-row-menu]")).toBe(false);
    expect(WIKI_READONLY_BLOCKED_SELECTOR).toContain("[data-work-save-series]");
    expect(host).toContain('aria-label="Page menu"');
  });
});
