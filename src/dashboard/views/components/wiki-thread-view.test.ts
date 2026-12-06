/**
 * The work-thread card's markup (`wiki-thread-view.ts`): the header's span and
 * meta line, the escaping of every interpolated string, and the touched line.
 * Placement and the lift are `buildRail`'s, tested in `wiki-recents.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  railGhostHtml,
  railGhostNote,
  threadCardHeaderHtml,
  threadDiscloseLabel,
  threadInstantLabel,
  threadMetaLine,
  threadSpanLabel,
  threadTouchedHtml,
  threadGroupDiscloseLabel,
  threadGroupEndHtml,
  threadGroupHeaderHtml,
  threadGroupTally,
  workGroupMenuHtml,
  workReasonLabel,
  workSectionHeaderHtml,
} from "./wiki-thread-view.ts";
import type { RailGroupCard, RailThreadCard, RailWorkControl } from "./wiki-recents.ts";
import type { WikiListing } from "./wiki-filter.ts";

/** A local Thursday 15 Oct 2026, 10:00 — every label below is in the process zone. */
const NOW = new Date(2026, 9, 15, 10, 0).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).getTime();

const card = (over: Partial<RailThreadCard> = {}): RailThreadCard => ({
  key: "plans/a.mdx",
  foldKey: "thread:plans/a.mdx",
  toggleKey: "closed:thread:plans/a.mdx",
  name: "Alpha <work>",
  open: true,
  pinned: false,
  pinAnchor: "plans/a.mdx",
  focus: [],
  created: [],
  touched: [],
  sessions: [
    { id: "s2", provider: "claude", first: at(14, 20), last: at(14, 21, 26), title: "Second" },
    { id: "s1", provider: "opencode", first: at(12, 15, 4), last: at(12, 16), title: "" },
  ],
  movesYou: 18,
  score: 3,
  ...over,
});

// "yesterday" is the previous CALENDAR day, not `now - 24h`: after a 23-hour
// spring-forward day the two differ. The zone is set for this block alone and
// restored to an explicit zone (`delete process.env.TZ` does not reset it on Bun).
describe("threadInstantLabel across a DST change (Europe/Oslo)", () => {
  const PREV = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  beforeAll(() => {
    process.env.TZ = "Europe/Oslo";
  });
  afterAll(() => {
    process.env.TZ = PREV;
  });

  test("the zone really skips an hour on 28 March 2027, or this block proves nothing", () => {
    const d = new Date(2027, 2, 28, 2, 30);
    expect(d.getHours()).toBe(3);
  });

  test("after the 23-hour day, the day before is still yesterday", () => {
    const now = new Date(2027, 2, 29, 0, 30).getTime();
    expect(threadInstantLabel(new Date(2027, 2, 28, 0, 15).getTime(), now)).toBe("yesterday 00:15");
    expect(threadInstantLabel(new Date(2027, 2, 27, 23, 45).getTime(), now)).toBe("sat 27.03 23:45");
  });

  test("after the 25-hour day, the day before is yesterday and the one before that is not", () => {
    const now = new Date(2026, 9, 26, 23, 30).getTime();
    expect(threadInstantLabel(new Date(2026, 9, 25, 0, 15).getTime(), now)).toBe("yesterday 00:15");
    expect(threadInstantLabel(new Date(2026, 9, 24, 23, 45).getTime(), now)).toBe("sat 24.10 23:45");
  });
});

describe("threadCardHeaderHtml", () => {
  test("a fold button writing toggleKey and a 📌 carrying the key and its state, every string escaped", () => {
    const html = threadCardHeaderHtml(card(), false, NOW, true);
    expect(html).toContain('data-fold-key="closed:thread:plans/a.mdx"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-thread-pin="plans/a.mdx" data-thread-pinned="0" aria-pressed="false"');
    expect(html).toContain("Alpha &lt;work&gt;");
    expect(html).not.toContain("<work>");
    // The hover lists the sessions; one with no title falls back to its id.
    expect(html).toContain("• Second (claude)");
    expect(html).toContain("• s1 (opencode)");
    const pinned = threadCardHeaderHtml(card({ pinned: true }), true, NOW, true);
    expect(pinned).toContain('data-thread-pinned="1" aria-pressed="true"');
    expect(pinned).toContain('aria-expanded="false"');
    expect(pinned).toContain("wiki-thread-card pinned");
  });
});

describe("threadTouchedHtml", () => {
  const p = (relPath: string, title: string) => ({ relPath, name: relPath, title, type: "note", domain: "ai", tags: [], aliases: [], linkCount: 0, backlinkCount: 0 }) as WikiListing;
  test("one link per page, carrying data-relpath for the nav delegate; nothing for none", () => {
    const html = threadTouchedHtml("thread:x", [p("a.md", "A & co"), p("b.md", "B")], (rel) => `/wiki?relPath=${rel}`);
    expect(html.match(/class="wiki-thread-link"/g)!.length).toBe(2);
    expect(html).toContain('data-relpath="a.md"');
    expect(html).toContain("A &amp; co");
    expect(html).toContain('href="/wiki?relPath=b.md"');
    expect(threadTouchedHtml("thread:x", [], () => "")).toBe("");
  });
});

// ── Grouped Work threads (plan `muninn-wiki-work-thread-grouping`, PR 3) ─────

const groupCard = (over: Partial<RailGroupCard> = {}): RailGroupCard => ({
  group: true,
  key: "plans/a.mdx",
  foldKey: "group:series:alpha",
  toggleKey: "closed:group:series:alpha",
  open: true,
  label: "series",
  name: "Alpha <series>",
  pinned: false,
  pinAnchor: "plans/a-two.mdx",
  anchorVisible: true,
  threads: 3,
  sessions: [
    { id: "s2", provider: "claude", first: at(14, 20), last: at(14, 21, 26), title: "Second" },
    { id: "s1", provider: "claude", first: at(12, 15, 4), last: at(12, 16), title: "" },
  ],
  movesYou: 26,
  children: [],
  hidden: 0,
  context: [],
  witnesses: ["series Alpha", "A ↔ B (related:)"],
  score: 1,
  ...over,
});

const control = (over: Partial<RailWorkControl> = {}): RailWorkControl => ({
  requested: "related",
  stop: "related",
  evidence: { series: true, related: false, issue: true },
  evidenceApplies: true,
  stops: [
    { stop: "threads", available: true, reasons: [], cards: 17 },
    { stop: "related", available: true, reasons: [], cards: 3 },
    { stop: "areas", available: true, reasons: [], cards: 2 },
  ],
  ...over,
});
