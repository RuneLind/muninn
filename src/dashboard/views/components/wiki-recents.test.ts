/**
 * The rail's recall rules: the stored lists, the Jira-key parse and resolution,
 * and `buildRail`'s section arrangement.
 *
 * The cases are written as an ENUMERATION of each rule's state space rather than
 * as samples — the lesson from PR 1 (#501), where a stateful gesture's rule was
 * judged against its running result instead of its start state and four verify
 * rounds went into one drag handle.
 */
import { describe, expect, test } from "bun:test";
import { WORK_PEEK_MAX, WORK_PEEK_MIN } from "./wiki-activity-rank.ts";
import {
  FOLDS_MAX,
  JUMP_MAX,
  PINS_MAX,
  SECTION_EARLIER_FOLD_KEY,
  SECTION_META_FOLD_KEY,
  SERIES_HOST_MIN_PCT,
  SERIES_PEEK_MAX,
  buildRail,
  foldChipCompactLabel,
  foldChipCountsClass,
  foldChipKinds,
  foldChipLabel,
  foldChipLabelClass,
  normalizeFoldKey,
  foldsKey,
  isFoldOpen,
  isShelfFoldKey,
  toggleFold,
  jiraKeyJump,
  jumpHeaderLabel,
  parseJiraKey,
  parseJiraKeyCandidates,
  isPinnedRelPath,
  pairedByWhy,
  parseRelPathList,
  pinsKey,
  railSectionsVisible,
  serializeRelPathList,
  togglePin,
  parseThreadPin,
  threadFoldKey,
  threadPinKey,
  storageEventTouchesThreadPin,
  threadPinSettle,
  threadPinStep,
  type RailEntry,
  type RailSection,
  type RailThreadCard,
  type ThreadPinState,
  type ThreadPinStep,
  type ThreadPinTrigger,
} from "./wiki-recents.ts";
import { GROUP_FAMILIES_TOGGLE_KEY, closedFoldKey, groupRollup, groupSeries, orderSeriesGroups, railGroups, seriesOrderDates } from "./wiki-groups.ts";
import { localDay } from "./wiki-filter.ts";
import { filterPages, type WikiFilters, type WikiListing } from "./wiki-filter.ts";
import { DEFAULT_ACTIVITY_WEIGHTS, rankActivity, type ActivityRow } from "./wiki-activity-rank.ts";
import type { RailEffort } from "./wiki-effort-rail.ts";
import { seriesCensusText } from "./wiki-series-shelf.ts";

function page(over: Partial<WikiListing> & { relPath: string }): WikiListing {
  return {
    name: over.relPath.slice(over.relPath.lastIndexOf("/") + 1).replace(/\.mdx?$/, ""),
    title: "Untitled",
    type: "note",
    domain: "ai",
    tags: [],
    aliases: [],
    linkCount: 0,
    backlinkCount: 0,
    ...over,
  } as WikiListing;
}

const INERT: WikiFilters = {
  q: "",
  domain: "",
  folder: "",
  type: "",
  tag: "",
  status: "",
  followups: "",
  waiting: "",
  project: "",
  jira: "",
};

describe("parseRelPathList", () => {
  // The whole space of "what can be in that key".
  const junk: Array<[string, string | null | undefined]> = [
    ["absent", null],
    ["undefined", undefined],
    ["empty", ""],
    ["whitespace", "   "],
    ["not json", "a/b.md"],
    ["a JSON string", '"a/b.md"'],
    ["a JSON number", "42"],
    ["a JSON object", '{"0":"a/b.md"}'],
    ["JSON null", "null"],
    ["truncated array", '["a/b.md"'],
  ];
  for (const [what, raw] of junk) {
  }

  test("keeps order, drops non-strings and blanks, collapses duplicates to the first", () => {
    const raw = JSON.stringify(["a.md", 3, "b.md", "  ", null, "a.md", { x: 1 }, "c.md"]);
    expect(parseRelPathList(raw, 6)).toEqual(["a.md", "b.md", "c.md"]);
  });

  test("caps at max — a hand-edited 500-entry key cannot fill the rail", () => {
    const many = Array.from({ length: 500 }, (_, i) => `p${i}.md`);
    expect(parseRelPathList(JSON.stringify(many), 6)).toHaveLength(6);
    expect(parseRelPathList(JSON.stringify(many), PINS_MAX)).toHaveLength(PINS_MAX);
  });

  test("round-trips what serializeRelPathList writes, at the cap", () => {
    const list = Array.from({ length: PINS_MAX }, (_, i) => `p${i}.md`);
    expect(parseRelPathList(serializeRelPathList(list), PINS_MAX)).toEqual(list);
  });
});

describe("togglePin", () => {
  test("at the cap the NEW pin survives and the oldest is dropped", () => {
    const full = Array.from({ length: PINS_MAX }, (_, i) => `p${i}.md`);
    const next = togglePin(full, "fresh.md");
    expect(next).toHaveLength(PINS_MAX);
    expect(next[0]).toBe("fresh.md");
    expect(next).not.toContain(`p${PINS_MAX - 1}.md`);
  });
  test("does not mutate its input", () => {
    const list = ["a.md"];
    togglePin(list, "b.md");
    expect(list).toEqual(["a.md"]);
  });
});

describe("parseJiraKey", () => {
  test("a prefixed key WINS over an earlier bare number", () => {
    // The date-plus-key case, which is why the two regexes are tried in order.
    expect(parseJiraKey("2026-08-27 MELOSYS-7588")!.key).toBe("melosys-7588");
  });
  test("a bare four-digit YEAR is never a bare key", () => {
    // Measured on real mimir: `2026` as a key resolved to 121 of 485 pages,
    // because that wiki files pages as `archive/<yyyy-mm-dd>-<topic>.mdx`.
    for (const q of ["2026-09-01", "2026", "1999", "2099", "notat fra 1900"]) {
      expect(parseJiraKey(q), q).toBeNull();
    }
  });
});
// Appended to wiki-recents.test.ts — the RED batch for fix round 1.
describe("fix round 1 — the three root causes", () => {
  const P = (relPath: string, title = "Untitled", tags: string[] = [], aliases: string[] = []) =>
    page({ relPath, title, tags, aliases });

  describe("a bare number that is a YEAR is not a key at all", () => {
    // The mimir case: `archive/2026-08-27-*.md` everywhere, and a `2026` query
    // must not grow a Jira header over the whole wiki.
    const dated = [
      P("archive/2026-08-27-seven-fix-rounds.mdx", "Seven fix rounds"),
      P("archive/2026-08-30-wikilinks.mdx", "Wikilinks inside code", ["retro-2026"]),
      P("blogs/2026-08-27-fix-rounds.mdx", "Fix rounds inject defects"),
    ];
    test("a year query resolves to nothing, so no jump renders", () => {
      const rail = buildRail({
        filtered: dated, facetOnly: dated,
        filters: { ...INERT, q: "2026" }, pins: [],
      });
      expect(rail.entries.filter((e) => e.kind === "header")).toEqual([]);
    });
    test("…because a year is not a candidate at all", () => {
      expect(parseJiraKeyCandidates("2026-08-27")).toEqual([]);
    });
    test("a `<prefix>-<year>` TAG cannot stand in for a key either", () => {
      // `retro-2026` is an ordinary tag shape and matched the bare-number rule
      // exactly; the year range is what closes it.
      expect(parseJiraKeyCandidates("2026")).toEqual([]);
    });
    test("a real key in a title is still a reference", () => {
      const refs = jiraKeyJump([P("a.md", "MELOSYS-7588 — Opprydding")], parseJiraKey("7588")!);
      expect(refs.total).toBe(1);
    });
  });

  test("a PREFIXED key does not match inside a longer issue number", () => {
    // MELOSYS-75880 is a different issue, and the more specific query is what
    // used to report it as referencing MELOSYS-7588.
    const other = P("sources/jira/MELOSYS-75880.md", "Et annet");
    const j = jiraKeyJump([other], parseJiraKey("MELOSYS-7588")!);
    expect(j.total).toBe(0);
  });
});

describe("fix round 5 — one pin comparison, not two", () => {
  test("a pin is recognised however the stored relPath is spelled", () => {
    // `buildRail` resolves pins through `findPageByRelPath` (case- and
    // separator-insensitive) while the DOM painter used a raw `indexOf`, so the
    // two answered differently for the same state — measured live: the section
    // said pinned, the ★ said not, and clicking it added a SECOND entry for one
    // page, which then rendered twice under a count that said otherwise.
    expect(isPinnedRelPath(["CONCEPTS/FILLER-56.MD"], "concepts/Filler-56.md")).toBe(true);
    expect(isPinnedRelPath(["archive\\notes.md"], "archive/notes.md")).toBe(true);
    expect(isPinnedRelPath(["concepts/a.md"], "concepts/b.md")).toBe(false);
    expect(isPinnedRelPath([], "concepts/a.md")).toBe(false);
  });
});

// ── PR 700 class check: the thread pin's state table ─────────────────────────
// One case per row of the table in `src/wiki/CLAUDE.md` ("Order and pin"). Row
// ids are the table's. `X`/`Y`/`Z` are pages; the anchor is what
// `threadPinAnchor` answers for `held` (its own rows are in
// `wiki-rail-input.test.ts`).
describe("the thread pin's state table (D7)", () => {
  const X = "plans/x.mdx";
  const Y = "plans/y.mdx";
  const Z = "notes/z.md";
  const st = (held: string | null, known: string | null | undefined): ThreadPinState => ({ held, known });
  const render = (stored: string | null | undefined, focused: boolean, anchor: string | null): ThreadPinTrigger => ({
    kind: "render",
    stored,
    focused,
    anchor,
  });
  const out = (held: string | null, known: string | null | undefined, write: false | string | null = false, repaint = false): ThreadPinStep => ({
    state: { held, known },
    write: write === false ? false : { value: write },
    repaint,
  });
  const ROWS: Array<[id: string, from: ThreadPinState, t: ThreadPinTrigger, want: ThreadPinStep]> = [
    ["B1 boot, readable", st(null, undefined), { kind: "boot", stored: X }, out(X, X)],
    ["B1 boot, readable, empty", st(null, undefined), { kind: "boot", stored: null }, out(null, null)],
    ["B2 boot, unreadable", st(null, undefined), { kind: "boot", stored: undefined }, out(null, undefined)],
    ["E1 storage, another tab's pin, booted", st(X, X), { kind: "storage", stored: Y, booted: true }, out(Y, Y, false, true)],
    ["E2 storage, before the first render", st(X, X), { kind: "storage", stored: Y, booted: false }, out(Y, Y)],
    ["E3 storage, same held pin", st(X, Y), { kind: "storage", stored: X, booted: true }, out(X, X)],
    ["E4 storage, clear() or unpin", st(X, X), { kind: "storage", stored: null, booted: true }, out(null, null, false, true)],
    ["E5 storage, unreadable", st(X, X), { kind: "storage", stored: undefined, booted: true }, out(X, X)],
    ["C1 click pins", st(X, X), { kind: "click", value: Y }, out(Y, X, Y)],
    ["C2 click unpins", st(X, X), { kind: "click", value: null }, out(null, X, null)],
    ["C3 click over a value this tab never read", st(X, X), { kind: "click", value: Y }, out(Y, X, Y)],
    ["R1 unreadable, anchor moves: memory only", st(X, undefined), render(undefined, true, Y), out(Y, undefined)],
    ["R1 unreadable, no anchor", st(X, X), render(undefined, true, null), out(X, X)],
    ["R2 storage readable again, own pin kept", st(X, undefined), render(null, true, Y), out(X, null)],
    ["R2 storage readable again, no own pin", st(null, undefined), render(Z, true, null), out(Z, Z)],
    ["R3 storage changed unheard: adopt, focused", st(X, X), render(Z, true, Y), out(Z, Z)],
    ["R3 storage cleared unheard: adopt", st(X, X), render(null, true, Y), out(null, null)],
    ["R4 unfocused, anchor moves: memory only", st(X, X), render(X, false, Y), out(Y, X)],
    ["R4 unfocused, failed write pending: no retry", st(Y, null), render(null, false, Y), out(Y, null)],
    ["R5 focused, anchor = stored", st(X, X), render(X, true, X), out(X, X)],
    ["R5 focused, nothing pinned", st(null, null), render(null, true, null), out(null, null)],
    ["R5 focused, pin no thread holds", st(X, X), render(X, true, null), out(X, X)],
    ["R6 focused, anchor moves: write", st(X, X), render(X, true, Y), out(Y, X, Y)],
    ["R6 focused, retry a failed pin write", st(Y, null), render(null, true, null), out(Y, null, Y)],
    ["R6 focused, retry a failed unpin write", st(null, X), render(X, true, null), out(null, X, null)],
  ];
  for (const [id, from, t, want] of ROWS) {
  }

  test("a refused write never drops the pin: click, then the thread grows, storage refusing every write", () => {
    let s = threadPinStep(st(null, undefined), { kind: "boot", stored: null }).state;
    const click = threadPinStep(s, { kind: "click", value: X });
    s = threadPinSettle(click.state, X, false);
    expect(s).toEqual(st(X, null));
    const grown = threadPinStep(s, render(null, true, Y));
    expect(grown.write).toEqual({ value: Y });
    s = threadPinSettle(grown.state, Y, false);
    expect(s.held).toBe(Y);
  });

  /**
   * Rule (a), simulated: any number of tabs sharing one storage, each with its
   * own listing (so each re-anchors the same pin to a different page). A local
   * render in one tab, then every storage event delivered and every repaint it
   * asks for run, until nothing is pending: the writes are bounded by the local
   * renders, never by the events.
   */
  test("no write loop between tabs: a storage event's repaint never writes, so one local render costs at most one write", () => {
    const pages = [X, Y, Z];
    const tabs = pages.map((_, i) => ({
      state: st(null, undefined) as ThreadPinState,
      // Tab i re-anchors any pin onto its own page: the listings disagree.
      anchorOf: (held: string | null) => (held ? pages[i]! : null),
      writes: 0,
    }));
    let stored: string | null = X;
    for (const tab of tabs) tab.state = threadPinStep(tab.state, { kind: "boot", stored }).state;
    const events: Array<{ to: number }> = [];
    const localRender = (i: number) => {
      const tab = tabs[i]!;
      const r = threadPinStep(tab.state, render(stored, true, tab.anchorOf(tab.state.held)));
      tab.state = r.state;
      if (r.write) {
        stored = r.write.value;
        tab.writes++;
        tab.state = threadPinSettle(tab.state, r.write.value, true);
        tabs.forEach((_, j) => j !== i && events.push({ to: j }));
      }
    };
    let delivered = 0;
    const drain = () => {
      while (events.length) {
        const e = events.shift()!;
        if (++delivered > 1000) throw new Error("a write loop");
        const tab = tabs[e.to]!;
        // The repaint a storage event asks for runs no step (`cause: "storage"`).
        tab.state = threadPinStep(tab.state, { kind: "storage", stored, booted: true }).state;
      }
    };
    for (let i = 0; i < tabs.length; i++) {
      localRender(i);
      drain();
    }
    // Tab 0 anchors where storage already is; tabs 1 and 2 each write once.
    expect(tabs.map((t) => t.writes)).toEqual([0, 1, 1]);
    expect(delivered).toBe(4);
    // Every tab ends holding what storage holds: the last writer's choice.
    expect(tabs.map((t) => t.state.held)).toEqual([Z, Z, Z]);
  });
});
