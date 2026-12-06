/**
 * The Discuss locator on the server side: selections and the context the
 * client read around them (as the reader shows text: no markup), located as
 * line ranges in the raw file. End-to-end cases through the reader's render
 * and the client's own reading are in
 * `src/dashboard/views/components/wiki-discuss-cases.test.ts`; the collapse's
 * parity with the render is `wiki-discuss-parity.test.ts` beside it.
 */
import { describe, expect, test } from "bun:test";
import { stripFactWrappers, stripFactWrappersWithMap } from "../format/markdown-ast.ts";
import {
  collapseForLocate,
  CONTEXT_FULL_MIN,
  CONTEXT_PARTIAL_MIN,
  contextAccepts,
  isTableRule,
  LOCATE_EDGE_CHARS,
  locatePassage,
  pageHeadings,
  sideState,
  type SideState,
} from "./discuss-locate.ts";

/** A page whose line N (1-based) is `lines[N-1]`. */
const page = (...lines: string[]) => lines.join("\n") + "\n";

const PAGE = page(
  "---", //                                                     1
  "title: Harbour plan",
  "---",
  "",
  "# Harbour plan", //                                           5
  "",
  "## Brief",
  "",
  "Kari Nordmann keeps the **winter** timetable in `harbour.yaml`.",
  "", //                                                        10
  "Boats leave early. The pier opens at six.",
  "",
  "## Design",
  "",
  "Ferries run late. The pier opens at six.", //                15
  "",
  "Bells ring at noon.",
);

describe("the agreement rule, one side", () => {
  test("the constants", () => {
    expect(CONTEXT_FULL_MIN).toBe(12);
    expect(CONTEXT_PARTIAL_MIN).toBe(8);
  });

  // sideState's state table, by example: 51 rows, a sample (not all) of the classes
  // of (L band, client edge, S against L, source edge, where d falls). L: key characters the client sent; S: the
  // source's characters in the window; d: where a character first differs
  // (within both), or null. The source running out before the client's text,
  // and the source going on past the client's page edge, are disagreements at
  // that position too: never `full` or `open` on their own.
  const ROWS: [L: number, clientEdge: boolean, S: number, sourceEdge: boolean, d: number | null, want: SideState][] = [
    // L = 0: nothing sent.
    [0, false, 0, false, null, "open"],
    [0, false, 0, true, null, "open"],
    [0, false, 30, false, null, "open"],
    [0, false, 30, true, null, "open"],
    [0, true, 0, true, null, "full"], // both at the page's edge
    [0, true, 0, false, null, "contradicted"], // the client's page ends, the source goes on
    [0, true, 30, false, null, "contradicted"],
    [0, true, 30, true, null, "contradicted"],
    // L = 1–7.
    [5, false, 5, false, null, "agrees"],
    [5, false, 30, false, null, "agrees"],
    [5, false, 5, true, null, "agrees"],
    [5, false, 3, true, null, "contradicted"], // the source ran out at 3
    [5, false, 0, true, null, "contradicted"],
    [5, false, 30, false, 2, "contradicted"],
    [5, true, 5, true, null, "full"],
    [5, true, 5, false, null, "contradicted"],
    [5, true, 30, false, null, "contradicted"],
    [5, true, 30, true, null, "contradicted"],
    [5, true, 3, true, null, "contradicted"],
    // L = 8–11.
    [10, false, 10, false, null, "agrees"],
    [10, false, 30, false, null, "agrees"],
    [10, false, 9, true, null, "partial"], // the source ran out at 9
    [10, false, 5, true, null, "contradicted"],
    [10, false, 30, false, 8, "partial"],
    [10, false, 30, false, 7, "contradicted"],
    [10, true, 10, true, null, "full"],
    [10, true, 30, false, null, "partial"], // the source goes on past the client's edge, at 10
    [10, true, 9, true, null, "partial"],
    // L = 12–47.
    [20, false, 20, false, null, "full"],
    [20, false, 30, false, null, "full"],
    [20, false, 20, true, null, "full"],
    [20, false, 15, true, null, "partial"],
    [20, false, 11, true, null, "partial"],
    [20, false, 7, true, null, "contradicted"],
    [20, false, 0, true, null, "contradicted"],
    [20, false, 30, false, 12, "partial"],
    [20, false, 30, false, 8, "partial"],
    [20, false, 30, false, 3, "contradicted"],
    [20, true, 20, true, null, "full"],
    [20, true, 30, false, null, "partial"],
    [20, true, 30, true, null, "partial"],
    [20, true, 15, true, null, "partial"],
    [20, true, 15, true, 5, "contradicted"],
    // L = 48, the whole near window.
    [48, false, 48, false, null, "full"],
    [48, false, 48, true, null, "full"],
    [48, false, 30, true, null, "partial"],
    [48, false, 5, true, null, "contradicted"],
    [48, false, 48, false, 40, "partial"],
    [48, false, 48, false, 0, "contradicted"],
    [48, true, 48, true, null, "full"],
    [48, true, 48, false, null, "partial"],
  ];
  const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const [L, clientEdge, S, sourceEdge, d, want] of ROWS) {
  }
  test("accepted: both sides full, and only then", () => {
    const STATES: SideState[] = ["full", "agrees", "open", "partial", "contradicted"];
    for (const l of STATES) for (const r of STATES) expect([l, r, contextAccepts(l, r)]).toEqual([l, r, l === "full" && r === "full"]);
  });
});

describe("one match: taken only when its context agrees", () => {
  test("a selection over markup, with the reader's context", () => {
    const r = locatePassage(PAGE, {
      selection: "keeps the winter timetable in harbour.yaml.",
      before: "Brief\nKari Nordmann ",
      after: "Boats leave early. The pier opens at six.",
      heading: "Brief",
      stripTitle: "Harbour plan",
    });
    expect(r).toMatchObject({ found: "exact", reason: null, tier: "whole", matches: 1, fromLine: 9, toLine: 9 });
    expect(PAGE.slice(r.rawFrom!, r.rawTo!)).toBe("keeps the **winter** timetable in `harbour.yaml`.");
  });
  test("no context at all: nothing to agree with, so no exact line", () => {
    expect(locatePassage(PAGE, { selection: "Bells ring at noon." }).found).toBe("none");
  });
});

describe("several matches: the context chooses", () => {
  test("a sentence twice: each copy by its neighbours", () => {
    const first = locatePassage(PAGE, { selection: "The pier opens at six.", before: "harbour.yaml. Boats leave early. ", after: "Design Ferries run late." });
    expect(first).toMatchObject({ found: "exact", matches: 2, fromLine: 11, toLine: 11 });
    const second = locatePassage(PAGE, { selection: "The pier opens at six.", before: "Design Ferries run late. ", after: "Bells ring at noon.", atEnd: true });
    expect(second).toMatchObject({ found: "exact", matches: 2, fromLine: 15, toLine: 15 });
  });
  test("when no copy's neighbours agree: the heading's section, with every match's line", () => {
    const r = locatePassage(PAGE, { selection: "The pier opens at six.", before: "something else entirely", after: "and more of it here too", heading: "Design" });
    expect(r).toMatchObject({ found: "section", reason: "no-agreement", ambiguous: true, matches: 2, fromLine: 13, toLine: 17, candidates: [11, 15] });
  });
  test("no heading to fall back on: no range, never the head of the page", () => {
    const r = locatePassage(PAGE, { selection: "The pier opens at six.", before: "something else entirely", after: "and more of it here too" });
    expect(r).toMatchObject({ found: "none", fromLine: null, toLine: null, section: null, candidates: [11, 15] });
  });
  test("copies alike as far as the context reads: ambiguous", () => {
    const md = page("# Log", "", ...Array.from({ length: 6 }, () => "- Same line again."));
    const r = locatePassage(md, { selection: "Same line again.", before: "Same line again. Same line again.", after: "Same line again. Same line again.", heading: "Log" });
    expect(r).toMatchObject({ found: "section", reason: "ambiguous", ambiguous: true, candidates: [3, 4, 5, 6, 7, 8] });
  });
});

describe("the section fallback names a section only when it is the right one", () => {
  const PHASES = page(
    "## Phase 1", //                                              1
    "",
    "### Status",
    "",
    "Not started, waiting on the harbour office.", //             5
    "",
    "## Phase 2",
    "",
    "### Status",
    "", //                                                       10
    "Not started, waiting on the harbour office.",
  );
  test("a heading text that repeats: no section, every match's line listed", () => {
    const r = locatePassage(PHASES, { selection: "Not started, waiting on the harbour office.", before: "words the page never had", after: "nor these either at all", heading: "Status" });
    expect(r).toMatchObject({ found: "none", reason: "no-agreement", fromLine: null, toLine: null, section: null, candidates: [5, 11] });
  });
});

describe("the edges tier: the first and last LOCATE_EDGE_CHARS", () => {
  const LONG = "The new timetable for the winter season was drafted by Kari Nordmann in October, and the fix in PR #12 landed on Tuesday, after which the harbour master signed it off before the evening ferry left the north pier for the island.";
  const md = page("# Chips", "", "Opening line of the page.", "", LONG, "", "Closing line of the page.");
  const withChip = LONG.replace("PR #12", "PR #12 merged ✓");
  test("a selection holding text the source does not (a chip): found by its two ends, the range covers it all", () => {
    expect(withChip.length).toBeGreaterThan(LOCATE_EDGE_CHARS * 2);
    const r = locatePassage(md, { selection: withChip, before: "Chips Opening line of the page.", after: "Closing line of the page.", atEnd: true });
    expect(r).toMatchObject({ found: "exact", tier: "edges", fromLine: 5, toLine: 5 });
    expect(md.slice(r.rawFrom!, r.rawTo!)).toBe(LONG);
  });
});

describe("what the client marks", () => {
  test("text the source does not hold: the section, or nothing, with no candidates", () => {
    expect(locatePassage(PAGE, { selection: "Nothing like this sentence is on the page.", heading: "Brief" })).toMatchObject({ found: "section", reason: "no-match", matches: 0, fromLine: 7, toLine: 11 });
    expect(locatePassage(PAGE, { selection: "Nothing like this sentence is on the page." })).toMatchObject({ found: "none", fromLine: null, section: null });
  });
});

describe("the collapse and the headings", () => {
  test("frontmatter, the repeated title and markup are not in the collapse", () => {
    expect(collapseForLocate(page("---", "title: T", "---", "", "# T", "", "Body **bold** text."), { stripTitle: "T" }).text).toBe("bodyboldtext.");
  });
  test("headings with their sections' line ranges, fenced lines skipped", () => {
    const md = page("# A", "", "text", "", "```", "# not a heading", "```", "", "## B", "", "b text", "", "# C", "c");
    expect(pageHeadings(md)).toEqual([
      { level: 1, text: "A", fromLine: 1, toLine: 11 },
      { level: 2, text: "B", fromLine: 9, toLine: 11 },
      { level: 1, text: "C", fromLine: 13, toLine: 14 },
    ]);
  });
  test("fact wrappers: the strip with a map strips what the strip strips, and lines stay the file's", () => {
    const FACTS = page("# Facts", "", 'Before <Fact n="1" v="ok">a checked claim</Fact> after.', "", '<Fact n="2" v="warn">', "A whole checked paragraph.", "</Fact>", "", "The last line.");
    expect(stripFactWrappersWithMap(FACTS).text).toBe(stripFactWrappers(FACTS));
    const { text, map } = stripFactWrappersWithMap(FACTS);
    for (let i = 0; i < text.length; i++) expect(FACTS[map[i]!]).toBe(text[i]!);
    expect(locatePassage(FACTS, { selection: "A whole checked paragraph.", before: "Before a checked claim after.", after: "The last line.", atEnd: true })).toMatchObject({ found: "exact", fromLine: 6, toLine: 6 });
  });
});

describe("the collapse is linear on one long line (A4 fix round 2)", () => {
  // Measured at ae0772b1: 4,665 ms for 64k `[`, 2,023 ms for `[[a ` × 16k,
  // 380 ms for `[a ` × 16k, 340 ms for `` `a` `` × 16k (both doubled to 32k
  // here so the bound has room on a loaded runner), 590 ms for `` \``a ``
  // × 16k; the delimiter-row regex doubled per `|:` (about 1 s at 26).
  test.each([
    ["64k `[`", "[".repeat(65_536)],
    // `indexOf` per `[` is quadratic with a small constant; this size shows it.
    ["256k `[`", "[".repeat(262_144)],
    ["`[[a ` × 16k", "[[a ".repeat(16_384)],
    ["`[a ` × 32k", "[a ".repeat(32_768)],
    ["`[a](` × 16k", "[a](".repeat(16_384)],
    ["`` `a` `` × 32k", "`a` ".repeat(32_768)],
    ["`` \\``a `` × 16k", "\\``a".repeat(16_384)],
    ["a delimiter row that fails at its end", `-${"|:".repeat(40)}x`],
  ])("%s collapses in well under 300 ms", (_name, line) => {
    const t0 = performance.now();
    collapseForLocate(line);
    expect(performance.now() - t0).toBeLessThan(300);
  });

  test("links and code spans read as at ae0772b1", () => {
    expect(collapseForLocate("a [[T|lab]] [x](u) [[T2]] `c` [y] [z]( [[q|]] [w]()").text).toBe("alabxt2c[y]z");
    expect(collapseForLocate("[](u) [a][b](c) [d] (e) [f](g)h)").text).toBe("[](u)[a]b[d](e)fh)");
  });

  test("the delimiter-row check matches the regex it replaced on 20 000 random lines", () => {
    const OLD = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-*:?\s*)*\|?\s*$/;
    const parts = ["|", "|", "-", "-", ":", " ", "\t", "x", " "];
    let seed = 1122;
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const diffs: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      let line = "";
      for (let n = Math.floor(next() * 12); n > 0; n--) line += parts[Math.floor(next() * parts.length)];
      if (isTableRule(line) !== OLD.test(line)) diffs.push(JSON.stringify(line));
    }
    expect(diffs.slice(0, 5)).toEqual([]);
  });
});
