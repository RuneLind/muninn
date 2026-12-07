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

describe("railGhostHtml", () => {
  // main (254aed2d)'s ghost row, verbatim — the markup a pin's ghost must keep
  // without a sessions memo (D11). Literal on purpose: built from a template it
  // would move with the code under test.
  const MAIN_PINNED =
    `<div class="wiki-list-ghost wiki-series-cont" data-ghost-relpath="plans/a&amp;b.mdx"` +
    ` title="A &lt;b&gt; &quot;x&quot;\npinned — its row is under Pinned, above">` +
    `<div class="wiki-list-ghost-title">A &lt;b&gt; &quot;x&quot;</div>` +
    `<div class="wiki-list-ghost-note">pinned above</div>` +
    `</div>`;

  test("a pin's ghost is byte-identical to main's markup (D11)", () => {
    expect(railGhostHtml("plans/a&b.mdx", 'A <b> "x"', "pinned")).toBe(MAIN_PINNED);
  });

  test("a work thread's ghost says so, and alone carries data-ghost-reason", () => {
    const html = railGhostHtml("plans/a.mdx", "A", "thread");
    expect(html).toContain(` data-ghost-reason="thread"`);
    expect(html).toContain(`<div class="wiki-list-ghost-note">in a work thread above</div>`);
    expect(html).toContain("its row is under Work threads, above");
    expect(railGhostNote("pinned")).toBe("pinned above");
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

describe("one shell for the thread card and the group card", () => {
  test("today's thread card is byte-identical to the markup before the shared shell", () => {
    // Rendered at 5e17530d: 768 cards over folded × pinned × ✋ × sessions ×
    // child line × pages × movesYou, hashed, plus one card in full. Re-pinned
    // for D14 (plan muninn-wiki-pick-up): the span line is `since` `<first>`,
    // the `→ last` end gone; nothing else in the markup moved.
    const SESS = [card().sessions, [], [card().sessions[0]!]];
    const CHILD: RailThreadCard["child"][] = [
      undefined,
      { anchor: true, why: "anchor", witnesses: [], also: [] },
      { anchor: false, why: "↔ 5 links · ABC-1 · series", witnesses: ["A ↔ B"], also: ["Beta <b>", "Gamma"] },
      { anchor: false, why: "", witnesses: [], also: ["A long series label that names a whole piece of work"] },
    ];
    const out: string[] = [];
    for (const folded of [true, false])
      for (const pinned of [true, false])
        for (const showMoves of [true, false])
          for (const sessions of SESS)
            for (const child of CHILD)
              for (const pages of [undefined, 0, 1, 3])
                for (const movesYou of [0, 18])
                  out.push(threadCardHeaderHtml(card({ pinned, sessions, child, movesYou }), folded, NOW, showMoves, pages));
    expect(out.length).toBe(768);
    expect(new Bun.CryptoHasher("sha256").update(out.join("\n")).digest("hex")).toBe(
      "96b604acc063bccb59fd5970a0f96aa529acdc939d12acedc277b01455856e3c",
    );
    expect(threadCardHeaderHtml(card({ pinned: true }), false, NOW, true, 2)).toBe(
      `<div class="wiki-thread-card open pinned" data-section="threads" data-thread="thread:plans/a.mdx"><button type="button" class="wiki-thread-fold" data-fold-key="closed:thread:plans/a.mdx" aria-expanded="true" title="Alpha &lt;work&gt; (pinned first)\n• Second (claude), yesterday 20:00 → yesterday 21:26\n• s1 (opencode), mon 12.10 15:04 → mon 12.10 16:00\nHide this work thread"><svg class="wiki-thread-glyph" viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3.5 1.5v11"/><circle cx="3.5" cy="3" r="1.6" fill="currentColor"/><circle cx="3.5" cy="7" r="1.6" fill="currentColor"/><circle cx="3.5" cy="11" r="1.6" fill="currentColor"/><path d="M7 3h5.5M7 7h4M7 11h5"/></svg><span class="wiki-thread-label"><span class="wiki-thread-name">Alpha &lt;work&gt;</span><span class="wiki-sr-only"> · </span><small class="wiki-thread-meta"><span class="wiki-thread-line wiki-thread-tally"><span class="wiki-thread-count">2 sessions</span> <span class="wiki-thread-moves">· ✋ 18</span></span><span class="wiki-sr-only"> · </span> <span class="wiki-thread-line wiki-thread-span"><span class="wiki-thread-since">since</span> <span class="wiki-thread-from">12.10 15:04</span></span></small><span class="wiki-sr-only"> · </span><span class="wiki-thread-disclose"><span aria-hidden="true">▾ </span>Hide 2 pages</span></span></button><button type="button" class="wiki-thread-pin on" data-thread-pin="plans/a.mdx" data-thread-pinned="1" aria-pressed="true" aria-label="Pin this work thread first" title="Pinned first. Click to unpin">📌</button></div>`,
    );
  });

  test("the group header is threadCardHeaderHtml given a group card", () => {
    for (const folded of [true, false])
      for (const showMoves of [true, false])
        for (const over of [{}, { pinned: true }, { anchorVisible: false }, { threads: 1, movesYou: 0 }, { sessions: [] }] as Partial<RailGroupCard>[]) {
          const g = groupCard(over);
          expect(threadCardHeaderHtml(g, folded, NOW, showMoves, g.threads)).toBe(threadGroupHeaderHtml(g, folded, NOW, showMoves));
        }
  });

  test("the rendered tally is threadGroupTally's, for every input", () => {
    const text = (html: string) => /<span class="wiki-thread-line wiki-thread-tally">(.*?)<\/span><\/span>(?:<span class="wiki-sr-only">|<\/small>)/.exec(html)![1]!.replace(/<[^>]+>/g, "");
    for (const threads of [0, 1, 2, 12])
      for (const sessions of [[], groupCard().sessions.slice(0, 1), groupCard().sessions])
        for (const movesYou of [0, 1, 26])
          for (const showMoves of [true, false]) {
            const g = groupCard({ threads, sessions, movesYou });
            expect(text(threadGroupHeaderHtml(g, true, NOW, showMoves))).toBe(threadGroupTally(g, showMoves));
          }
  });
});
