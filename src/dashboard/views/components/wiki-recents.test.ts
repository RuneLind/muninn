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

describe("storage keys", () => {
  test("are per wiki, and the default wiki gets the bare prefix", () => {
    expect(pinsKey("melosys")).toBe("muninn.wiki.pins.v1:melosys");
    expect(pinsKey("")).toBe("muninn.wiki.pins.v1:");
    expect(pinsKey("a")).not.toBe(pinsKey("b"));
  });
});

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
    test(`${what} reads as an empty list`, () => {
      expect(parseRelPathList(raw, 6)).toEqual([]);
    });
  }

  test("keeps order, drops non-strings and blanks, collapses duplicates to the first", () => {
    const raw = JSON.stringify(["a.md", 3, "b.md", "  ", null, "a.md", { x: 1 }, "c.md"]);
    expect(parseRelPathList(raw, 6)).toEqual(["a.md", "b.md", "c.md"]);
  });

  test("trims entries", () => {
    expect(parseRelPathList(JSON.stringify([" a.md "]), 6)).toEqual(["a.md"]);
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
  test("adds to the front", () => {
    expect(togglePin(["a.md"], "b.md")).toEqual(["b.md", "a.md"]);
  });
  test("removes an existing pin", () => {
    expect(togglePin(["a.md", "b.md"], "a.md")).toEqual(["b.md"]);
  });
  test("is its own inverse", () => {
    expect(togglePin(togglePin(["a.md"], "b.md"), "b.md")).toEqual(["a.md"]);
  });
  test("a blank relPath changes nothing", () => {
    expect(togglePin(["a.md"], "")).toEqual(["a.md"]);
  });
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
  test("a bare four-digit number", () => {
    expect(parseJiraKey("7588")).toEqual({ key: null, num: "7588", display: "7588" });
  });
  test("a prefixed key, in either case", () => {
    expect(parseJiraKey("MELOSYS-7588")).toEqual({
      key: "melosys-7588",
      num: "7588",
      display: "MELOSYS-7588",
    });
    expect(parseJiraKey("melosys-7588")!.key).toBe("melosys-7588");
  });
  test("a key embedded in a sentence", () => {
    expect(parseJiraKey("fikset i MELOSYS-7588 og videre")!.key).toBe("melosys-7588");
    expect(parseJiraKey("noe om 7588 her")!.num).toBe("7588");
  });
  test("a prefixed key WINS over an earlier bare number", () => {
    // The date-plus-key case, which is why the two regexes are tried in order.
    expect(parseJiraKey("2026-08-27 MELOSYS-7588")!.key).toBe("melosys-7588");
  });
  test("a longer digit run is not a bare key", () => {
    expect(parseJiraKey("75880")).toBeNull();
    expect(parseJiraKey("17588")).toBeNull();
    expect(parseJiraKey("758")).toBeNull();
  });
  test("digits welded to letters are not a key", () => {
    expect(parseJiraKey("abc7588")).toBeNull();
    expect(parseJiraKey("v7588x")).toBeNull();
  });
  test("a one-letter prefix is not a project (V155 is a Flyway version)", () => {
    expect(parseJiraKey("V155")).toBeNull();
  });
  test("a prefixed key accepts 3–6 digits", () => {
    expect(parseJiraKey("AB-123")!.key).toBe("ab-123");
    expect(parseJiraKey("AB-123456")!.key).toBe("ab-123456");
    expect(parseJiraKey("AB-12")).toBeNull();
  });
  test("no key at all", () => {
    for (const q of ["", "   ", "nullable", "a/b", "12", "sept 26-09"]) {
      expect(parseJiraKey(q)).toBeNull();
    }
  });
  test("a bare four-digit YEAR is never a bare key", () => {
    // Measured on real mimir: `2026` as a key resolved to 121 of 485 pages,
    // because that wiki files pages as `archive/<yyyy-mm-dd>-<topic>.mdx`.
    for (const q of ["2026-09-01", "2026", "1999", "2099", "notat fra 1900"]) {
      expect(parseJiraKey(q), q).toBeNull();
    }
  });
  test("…but a PREFIXED key in the year range still parses — the project names it", () => {
    expect(parseJiraKey("MELOSYS-2026")!.key).toBe("melosys-2026");
  });
  test("a bare number just outside the year range is still a key", () => {
    expect(parseJiraKey("1899")!.num).toBe("1899");
    expect(parseJiraKey("2100")!.num).toBe("2100");
  });
});

describe("jiraKeyJump", () => {
  const own = page({
    relPath: "sources/jira/MELOSYS-7588.md",
    title: "MELOSYS-7588 — Utvid Trygdeavgiftsperiode",
    tags: ["jira", "melosys-7588"],
  });
  const byTitle = page({
    relPath: "archive/opprydding.md",
    title: "MELOSYS-7588 — Opprydding av avrunding",
    tags: ["rounding"],
  });
  const byTag = page({
    relPath: "flows/datamodel.md",
    title: "Trygdeavgift datamodel",
    tags: ["melosys-7588", "datamodel"],
  });
  const byAlias = page({
    relPath: "concepts/grunnlag.md",
    title: "Grunnlag",
    aliases: ["MELOSYS-7588 datamodel"],
  });
  const unrelated = page({ relPath: "concepts/other.md", title: "Something else", tags: ["x"] });
  const nearMiss = page({ relPath: "concepts/near.md", title: "Sak MELOSYS-75880 og MELOSYS-17588", tags: [] });
  const all = [own, byTitle, byTag, byAlias, unrelated, nearMiss];

  test("the issue's own page is found by its filename stem and listed first", () => {
    const j = jiraKeyJump(all, parseJiraKey("MELOSYS-7588")!);
    expect(j.own.map((p) => p.relPath)).toEqual(["sources/jira/MELOSYS-7588.md"]);
    expect(j.rows[0]).toBe(own);
  });

  test("the ADDRESS makes an own page — a title that merely opens with the key does not", () => {
    // The archive pages on this wiki are titled `MELOSYS-7588 — …`, so a
    // title-opener rule promoted every session note to an issue page.
    const opener = page({ relPath: "archive/notes.md", title: "MELOSYS-7588 — noe" });
    const addressed = page({ relPath: "sources/jira/MELOSYS-7588.md", title: "Utvid" });
    const j = jiraKeyJump([opener, addressed], parseJiraKey("MELOSYS-7588")!);
    expect(j.own).toEqual([addressed]);
    expect(j.refs).toEqual([opener]);
  });

  test("the canonical name is the other address — a page whose stem differs but whose name is the key", () => {
    const named = page({ relPath: "jira/whatever.md", title: "Utvid", name: "MELOSYS-7588" });
    expect(jiraKeyJump([named], parseJiraKey("MELOSYS-7588")!).own).toEqual([named]);
  });

  test("references come from tags, title, aliases and relPath — and only those", () => {
    const j = jiraKeyJump(all, parseJiraKey("MELOSYS-7588")!);
    expect(j.refs.map((p) => p.relPath).sort()).toEqual([
      "archive/opprydding.md",
      "concepts/grunnlag.md",
      "flows/datamodel.md",
    ]);
    expect(j.refs).not.toContain(unrelated);
  });

  test("an own page never appears again among the references", () => {
    const j = jiraKeyJump(all, parseJiraKey("MELOSYS-7588")!);
    expect(j.refs).not.toContain(own);
    expect(new Set(j.rows).size).toBe(j.rows.length);
  });

  test("a BARE number finds the same pages without the project prefix", () => {
    const bare = jiraKeyJump(all, parseJiraKey("7588")!);
    const prefixed = jiraKeyJump(all, parseJiraKey("MELOSYS-7588")!);
    expect(bare.rows.map((p) => p.relPath)).toEqual(prefixed.rows.map((p) => p.relPath));
  });

  test("a bare number does not match inside a longer number", () => {
    const j = jiraKeyJump(all, parseJiraKey("7588")!);
    expect(j.rows).not.toContain(nearMiss);
    expect(j.total).toBe(4);
  });

  test("a bare number matches a tag from ANOTHER project — the reader typed a number, not a project", () => {
    const other = page({ relPath: "x/y.md", title: "Other", tags: ["annet-7588"] });
    expect(jiraKeyJump([other], parseJiraKey("7588")!).refs).toEqual([other]);
    // …while a prefixed query is exact.
    expect(jiraKeyJump([other], parseJiraKey("MELOSYS-7588")!).total).toBe(0);
  });

  test("a key nothing matches resolves to nothing at all", () => {
    const j = jiraKeyJump(all, parseJiraKey("MELOSYS-4242")!);
    expect(j.total).toBe(0);
    expect(j.rows).toEqual([]);
  });

  test("input order is preserved inside each group", () => {
    const a = page({ relPath: "a.md", title: "x MELOSYS-7588", tags: [] });
    const b = page({ relPath: "b.md", title: "y MELOSYS-7588", tags: [] });
    expect(jiraKeyJump([a, b], parseJiraKey("7588")!).refs).toEqual([a, b]);
    expect(jiraKeyJump([b, a], parseJiraKey("7588")!).refs).toEqual([b, a]);
  });

  test(`rows cap at ${JUMP_MAX} while total keeps counting`, () => {
    const many = Array.from({ length: 21 }, (_, i) =>
      page({ relPath: `m${i}.md`, title: `Ref MELOSYS-7588 #${i}`, tags: [] }),
    );
    const j = jiraKeyJump(many, parseJiraKey("7588")!);
    expect(j.rows).toHaveLength(JUMP_MAX);
    expect(j.total).toBe(21);
  });
});

describe("jumpHeaderLabel", () => {
  /** `ownN` pages ADDRESSED as the issue, `refN` that merely mention it. */
  const mk = (ownN: number, refN: number) =>
    jiraKeyJump(
      [
        ...Array.from({ length: ownN }, (_, i) =>
          page({ relPath: `sources/jira/o${i}/MELOSYS-7588.md`, title: "Utvid" }),
        ),
        ...Array.from({ length: refN }, (_, i) =>
          page({ relPath: `r${i}.md`, title: `ref MELOSYS-7588 ${i}` }),
        ),
      ],
      parseJiraKey("MELOSYS-7588")!,
    );

  test("one issue page and several references", () => {
    expect(jumpHeaderLabel(mk(1, 3))).toBe("MELOSYS-7588 · issue page + 3 referencing pages");
  });
  test("one reference is singular", () => {
    expect(jumpHeaderLabel(mk(1, 1))).toBe("MELOSYS-7588 · issue page + 1 referencing page");
  });
  test("an issue page and nothing else", () => {
    expect(jumpHeaderLabel(mk(1, 0))).toBe("MELOSYS-7588 · issue page");
  });
  test("references with no issue page", () => {
    expect(jumpHeaderLabel(mk(0, 4))).toBe("MELOSYS-7588 · 4 referencing pages");
  });
  test("more than one issue page", () => {
    expect(jumpHeaderLabel(mk(2, 0))).toBe("MELOSYS-7588 · 2 issue pages");
  });
  test("past the cap it says how many it is showing, and the count is the TRUE total", () => {
    const label = jumpHeaderLabel(mk(0, 21));
    expect(label).toBe(`MELOSYS-7588 · 21 referencing pages (showing ${JUMP_MAX})`);
  });
  test("a bare key shows the number, not an invented project", () => {
    const j = jiraKeyJump([page({ relPath: "r.md", title: "ref MELOSYS-7588" })], parseJiraKey("7588")!);
    expect(jumpHeaderLabel(j)).toBe("7588 · 1 referencing page");
  });
});

describe("railSectionsVisible", () => {
  test("with the box empty and every facet inert", () => {
    expect(railSectionsVisible(INERT)).toBe(true);
  });
  test("a query hides them — a search is a find, and the Jira jump owns that head", () => {
    expect(railSectionsVisible({ ...INERT, q: "nullable" })).toBe(false);
  });
  // Each facet, one at a time — the enumeration is the point. A facet NARROWS
  // Pinned (it resolves from the filtered list); it does not hide it.
  const facets: Array<[keyof WikiFilters, string]> = [
    ["domain", "life"],
    ["folder", "archive"],
    ["type", "note"],
    ["tag", "jira"],
    ["status", "shipped"],
    ["followups", "open"],
    ["waiting", "you"],
    ["project", "pomme-core"],
  ];
  for (const [axis, value] of facets) {
    test(`an active ${axis} keeps them`, () => {
      expect(railSectionsVisible({ ...INERT, [axis]: value })).toBe(true);
    });
  }
  test("a whitespace-only query is still empty", () => {
    expect(railSectionsVisible({ ...INERT, q: "   " })).toBe(true);
  });
});

describe("buildRail", () => {
  const a = page({ relPath: "a.md", title: "Alpha" });
  const b = page({ relPath: "b.md", title: "Beta" });
  const c = page({ relPath: "c.md", title: "Gamma" });
  const all = [a, b, c];
  const build = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: [], ...over });

  const headers = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label);
  const rows = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "row") as Array<
      Extract<RailEntry, { kind: "row" }>
    >;

  test("a facet NARROWS Pinned to the filtered list instead of hiding it", () => {
    // Under `type=plan` the reader still wants the plans they pinned on top —
    // the ones outside the filter simply do not resolve.
    const filters = { ...INERT, type: "plan" };
    const m = buildRail({ filtered: [a, c], facetOnly: [a, c], filters, pins: ["a.md", "b.md"] });
    expect(headers(m.entries)).toEqual(["Pinned", "Other pages"]);
    const rs = rows(m.entries);
    expect(rs.filter((r) => r.section === "pinned").map((r) => r.page)).toEqual([a]);
    expect(rs.filter((r) => r.section === "all").map((r) => r.page)).toEqual([c]);
    expect(m.shown).toBe(2);
  });
  test("under a facet the remainder still renders, minus the lifted rows", () => {
    const m = buildRail({ filtered: [a, b, c], facetOnly: [a, b, c], filters: { ...INERT, type: "plan" }, pins: ["a.md"] });
    expect(headers(m.entries)).toEqual(["Pinned", "Other pages"]);
    expect(rows(m.entries).filter((r) => r.section === "all").map((r) => r.page)).toEqual([b, c]);
    expect(m.shown).toBe(3);
  });
  test("every facet keeps Pinned on screen — enumerated, one axis at a time", () => {
    const facets: Array<[keyof WikiFilters, string]> = [
      ["domain", "life"],
      ["folder", "archive"],
      ["type", "plan"],
      ["tag", "jira"],
      ["status", "shipped"],
      ["followups", "open"],
      ["waiting", "you"],
      ["project", "pomme-core"],
    ];
    for (const [axis, value] of facets) {
      const m = buildRail({ filtered: all, facetOnly: all, filters: { ...INERT, [axis]: value }, pins: ["b.md"] });
      expect(headers(m.entries), axis).toEqual(["Pinned", "Other pages"]);
    }
  });
  test("expandAll (a Jira filter) opens Bookkeeping and says it cannot close", () => {
    const log = page({ relPath: "log.md", title: "Log" });
    const m = buildRail({ filtered: [a, log], facetOnly: [a, log], filters: INERT, pins: [], metaTail: true, expandAll: true });
    const metaHeader = m.entries.find((e) => e.kind === "header" && e.section === "meta")!;
    expect(metaHeader).toMatchObject({ folded: false, forcedOpen: true });
    expect(rows(m.entries).map((r) => r.page.relPath)).toEqual(["a.md", "log.md"]);
    expect(m.shown).toBe(2);
  });

  test("metaTail: the sunk bookkeeping pages get their own header", () => {
    // sortPages already puts index/log/CLAUDE last in a recency mode; without a
    // header the date column jumps back to today at the tail and reads as a
    // broken sort.
    const log = page({ relPath: "log.md", title: "Log" });
    const idx = page({ relPath: "plans/index.md", title: "Index" });
    // COLLAPSED by default (rail-grouping PR 1): the header stays and carries
    // its count, the rows are not emitted, and `shown` says so.
    const collapsed = buildRail({ filtered: [a, b, log, idx], facetOnly: [a, b, log, idx], filters: INERT, pins: [], metaTail: true });
    expect(headers(collapsed.entries)).toEqual(["Bookkeeping"]);
    const metaHeader = collapsed.entries.find((e) => e.kind === "header" && e.section === "meta")!;
    expect(metaHeader).toMatchObject({ folded: true, count: 2, foldKey: SECTION_META_FOLD_KEY });
    expect(rows(collapsed.entries).map((r) => [r.section, r.page.relPath])).toEqual([
      ["all", "a.md"],
      ["all", "b.md"],
    ]);
    expect(collapsed.shown).toBe(2);

    // Opened, it is the pre-fold rail exactly.
    const m = buildRail({ filtered: [a, b, log, idx], facetOnly: [a, b, log, idx], filters: INERT, pins: [], metaTail: true, openFolds: [SECTION_META_FOLD_KEY] });
    expect(headers(m.entries)).toEqual(["Bookkeeping"]);
    expect(rows(m.entries).map((r) => [r.section, r.page.relPath])).toEqual([
      ["all", "a.md"],
      ["all", "b.md"],
      ["meta", "log.md"],
      ["meta", "plans/index.md"],
    ]);
    expect(m.shown).toBe(4);
    // A reader ON a bookkeeping page sees it, whatever the store says.
    const onMeta = buildRail({ filtered: [a, b, log, idx], facetOnly: [a, b, log, idx], filters: INERT, pins: [], metaTail: true, openRelPath: "log.md" });
    expect(rows(onMeta.entries).some((r) => r.page.relPath === "log.md")).toBe(true);
    // Off (title / backlinks modes), they are ordinary rows wherever the sort put them.
    const off = buildRail({ filtered: [log, a], facetOnly: [log, a], filters: INERT, pins: [] });
    expect(headers(off.entries)).toEqual([]);
    expect(rows(off.entries).map((r) => r.section)).toEqual(["all", "all"]);
    // The split's reachable cells, one row each: query × what lifts (a pin, a
    // pin that resolves to nothing) × non-meta in the remainder × meta in the
    // remainder. The header explains a TAIL, so it needs something rendered
    // above it — lifted rows count — and never appears in a search result list.
    type Case = { name: string; q: string; pins?: string[]; filtered: WikiListing[]; headers: string[]; sections: RailSection[] };
    const cases: Case[] = [
      { name: "query", q: "lo", filtered: [a, log], headers: [], sections: ["all", "all"] },
      { name: "query, lifted", q: "lo", pins: ["a.md"], filtered: [a, log], headers: [], sections: ["all", "all"] },
      { name: "nothing above, meta only", q: "", filtered: [log, idx], headers: [], sections: ["all", "all"] },
      { name: "unresolved pin is not 'above'", q: "", pins: ["ghost.md"], filtered: [log, idx], headers: [], sections: ["all", "all"] },
      { name: "non-meta above", q: "", filtered: [a, log], headers: ["Bookkeeping"], sections: ["all", "meta"] },
      { name: "pin-lifted above, meta-only remainder", q: "", pins: ["a.md"], filtered: [a, log, idx], headers: ["Pinned", "Bookkeeping"], sections: ["pinned", "meta", "meta"] },
      { name: "lifted above, mixed remainder", q: "", pins: ["a.md"], filtered: [a, b, log], headers: ["Pinned", "Other pages", "Bookkeeping"], sections: ["pinned", "all", "meta"] },
      { name: "lifted above, empty remainder", q: "", pins: ["a.md"], filtered: [a], headers: ["Pinned"], sections: ["pinned"] },
      { name: "no meta at all", q: "", pins: ["a.md"], filtered: [a, b], headers: ["Pinned", "Other pages"], sections: ["pinned", "all"] },
    ];
    for (const c of cases) {
      // The query case has no key, so the jump never fires; `q` only gates the
      // split. `openFolds` holds Bookkeeping open throughout, so this table keeps
      // measuring the SPLIT rather than the fold (which has its own cases above).
      const m = buildRail({ filtered: c.filtered, facetOnly: c.filtered, filters: { ...INERT, q: c.q }, pins: c.pins ?? [], metaTail: true, openFolds: [SECTION_META_FOLD_KEY] });
      expect(headers(m.entries), c.name).toEqual(c.headers);
      expect(rows(m.entries).map((r) => r.section), c.name).toEqual(c.sections);
      expect(m.shown, c.name).toBe(c.filtered.length);
    }
    // A pinned meta page is lifted like any other; only the remainder is split.
    const pinnedMeta = buildRail({ filtered: [a, log], facetOnly: [a, log], filters: INERT, pins: ["log.md"], metaTail: true });
    expect(headers(pinnedMeta.entries)).toEqual(["Pinned", "Other pages"]);
  });
  test("a query still hides Pinned", () => {
    const m = buildRail({ filtered: [a, b], facetOnly: [a, b], filters: { ...INERT, q: "a" }, pins: ["a.md"] });
    expect(headers(m.entries)).toEqual([]);
  });

  test("a fresh browser gets exactly today's rail: rows, no headers", () => {
    const rail = build();
    expect(headers(rail.entries)).toEqual([]);
    expect(rows(rail.entries).map((r) => r.page)).toEqual(all);
    expect(rail.shown).toBe(3);
  });

  test("pins alone: the section, and the REMAINDER below", () => {
    const rail = build({ pins: ["b.md"] });
    expect(headers(rail.entries)).toEqual(["Pinned", "Other pages"]);
    const rs = rows(rail.entries);
    expect(rs[0]!.section).toBe("pinned");
    expect(rs[0]!.page).toBe(b);
    // The section MOVED the row: `b` is not down there as well.
    expect(rs.filter((r) => r.section === "all").map((r) => r.page)).toEqual([a, c]);
    expect(rs.map((r) => r.page)).toEqual([b, a, c]);
  });

  test("Pinned follows the STORED order, not the sort", () => {
    const rail = build({ pins: ["c.md", "a.md", "b.md"] });
    expect(rows(rail.entries).filter((r) => r.section === "pinned").map((r) => r.page)).toEqual([c, a, b]);
  });

  test("an entry naming no page in the listing is dropped from the render", () => {
    const rail = build({ pins: ["also-gone.md", "a.md"] });
    expect(headers(rail.entries)).toEqual(["Pinned", "Other pages"]);
    expect(rows(rail.entries).filter((r) => r.section === "pinned").map((r) => r.page)).toEqual([a]);
  });

  test("an empty listing renders no sections at all, though the pin list is non-empty", () => {
    // The pre-fetch boot render. Nothing resolves, so nothing is claimed.
    const rail = buildRail({
      filtered: [],
      facetOnly: [],
      filters: INERT,
      pins: ["b.md"],
    });
    expect(rail.entries).toEqual([]);
    expect(rail.shown).toBe(0);
  });

  test("a facet whose scope holds no pinned page renders no section", () => {
    const rail = buildRail({
      filtered: [a],
      facetOnly: [a],
      filters: { ...INERT, type: "note" },
      pins: ["b.md"],
    });
    expect(headers(rail.entries)).toEqual([]);
    expect(rows(rail.entries).map((r) => r.page)).toEqual([a]);
  });

  test("the pinned flag rides the row, and the row is in ONE place", () => {
    const rail = build({ pins: ["a.md"] });
    const pinnedRows = rows(rail.entries).filter((r) => r.pinned);
    expect(pinnedRows.map((r) => [r.section, r.page.relPath])).toEqual([["pinned", "a.md"]]);
  });

  test("shown counts DISTINCT pages — a page in a section and in the listing is one", () => {
    expect(build({ pins: ["b.md"] }).shown).toBe(3);
  });

  describe("Activity", () => {
    // Ranked by the caller, so these cases state the ranking's OUTPUT directly
    // and pin `buildRail`'s half: placement, claim order and the fold.
    const row = (p: WikiListing, kind: "new" | "changed" = "new"): ActivityRow => ({
      page: p,
      kind,
      score: 1,
      why: `${kind} — because`,
      ageMs: 2 * 86_400_000,
    });

    test("Activity leads the rail, above Pinned", () => {
      // Claim ORDER is the whole precedence rule: swap the two blocks and the
      // pinned page renders under `Pinned` with `Activity` below it.
      const rail = build({ activity: [row(c)], pins: ["a.md"] });
      expect(headers(rail.entries)).toEqual(["Activity", "Pinned", "Other pages"]);
      expect(rows(rail.entries).filter((r) => r.section === "activity").map((r) => r.page)).toEqual([c]);
      expect(rows(rail.entries)[0]!.page).toBe(c);
    });

    test("a page that is both new and pinned renders under Activity ONLY", () => {
      const rail = build({ activity: [row(a)], pins: ["a.md"] });
      const lifted = rows(rail.entries).filter((r) => r.page === a);
      expect(lifted).toHaveLength(1);
      expect(lifted[0]!.section).toBe("activity");
      expect(headers(rail.entries)).toEqual(["Activity", "Other pages"]);
    });

    test("Activity CLAIMS its pages, so Pinned and the remainder skip them", () => {
      const rail = build({ activity: [row(a), row(b), row(c)], pins: ["a.md"] });
      expect(headers(rail.entries)).toEqual(["Activity"]);
      expect(rows(rail.entries).map((r) => [r.section, r.page.relPath])).toEqual([
        ["activity", "a.md"],
        ["activity", "b.md"],
        ["activity", "c.md"],
      ]);
      expect(rail.shown).toBe(3);
    });

    test("a page Activity lifted still carries its pinned flag", () => {
      const rail = build({ activity: [row(a)], pins: ["a.md"] });
      const lifted = rows(rail.entries).find((r) => r.page === a)!;
      expect(lifted.section).toBe("activity");
      expect(lifted.pinned).toBe(true);
    });

    test("the kind and the reason ride the row", () => {
      const rail = build({ activity: [row(a, "changed")] });
      expect(rows(rail.entries)[0]!.activity).toEqual({
        kind: "changed",
        why: "changed — because",
        ageMs: 2 * 86_400_000,
      });
      // Only Activity rows carry it — a listing row must not grow a glyph.
      expect(rows(rail.entries).find((r) => r.section === "all")!.activity).toBeUndefined();
    });

    test("an empty ranking renders no header", () => {
      expect(headers(build({ activity: [] }).entries)).toEqual([]);
      expect(headers(build({}).entries)).toEqual([]);
    });

    test("a query hides it, exactly like the Pinned section", () => {
      const rail = buildRail({
        filtered: [a],
        facetOnly: [a],
        filters: { ...INERT, q: "alph" },
        pins: [],
        activity: [row(a)],
      });
      expect(headers(rail.entries)).toEqual([]);
      expect(rows(rail.entries)[0]!.section).toBe("all");
    });

    test("a facet NARROWS it — the caller ranks the filtered pages", () => {
      // What a facet does to Activity is decided upstream, by WHICH pages are
      // ranked; this pins that `buildRail` renders whatever it is handed under a
      // facet rather than hiding the section the way a query does.
      const rail = buildRail({
        filtered: [a, c],
        facetOnly: [a, c],
        filters: { ...INERT, type: "plan" },
        pins: [],
        activity: [row(a)],
      });
      expect(headers(rail.entries)).toEqual(["Activity", "Other pages"]);
      expect(rows(rail.entries).map((r) => [r.section, r.page.relPath])).toEqual([
        ["activity", "a.md"],
        ["all", "c.md"],
      ]);
      expect(rail.shown).toBe(2);
    });

    test("shown still counts distinct pages with Activity in the rail", () => {
      expect(build({ activity: [row(a)], pins: ["c.md"] }).shown).toBe(3);
    });

    test("a duplicate in the ranking renders once", () => {
      const rail = build({ activity: [row(a), row(a)] });
      expect(rows(rail.entries).filter((r) => r.page === a)).toHaveLength(1);
    });
  });

  describe("with a key in the query", () => {
    const issue = page({
      relPath: "sources/jira/MELOSYS-7588.md",
      title: "MELOSYS-7588 — Utvid",
      tags: ["melosys-7588"],
    });
    const ref = page({ relPath: "flows/d.md", title: "Datamodel", tags: ["melosys-7588"] });
    const other = page({ relPath: "o.md", title: "Om MELOSYS-7588 i teksten" });
    const corpus = [issue, ref, other];
    // What the substring search itself would return for "MELOSYS-7588".
    const substring = [issue];

    test("the jump block leads, then the remaining ordinary results under Other matches", () => {
      const rail = buildRail({
        filtered: [issue, other],
        facetOnly: corpus,
        filters: { ...INERT, q: "MELOSYS-7588" },
        pins: ["b.md"],
      });
      // The jump swallowed both ordinary results, so there is no remainder and
      // no `Other matches` header to introduce one.
      expect(headers(rail.entries)).toEqual(["MELOSYS-7588 · issue page + 2 referencing pages"]);
      const rs = rows(rail.entries);
      expect(rs.filter((r) => r.section === "jump").map((r) => r.page)).toEqual([issue, ref, other]);
      // …and the pages the jump already showed are NOT repeated below.
      expect(rs.filter((r) => r.section === "all")).toEqual([]);
    });

    test("Other matches only appears when something is left over", () => {
      const spare = page({ relPath: "s.md", title: "Spare" });
      const rail = buildRail({
        filtered: [issue, spare],
        facetOnly: [issue, spare],
        filters: { ...INERT, q: "MELOSYS-7588" },
        pins: [],
      });
      expect(headers(rail.entries)).toEqual(["MELOSYS-7588 · issue page", "Other matches"]);
      expect(rows(rail.entries).filter((r) => r.section === "all").map((r) => r.page)).toEqual([spare]);
    });

    test("recall sections never render beside a jump — the query is not empty", () => {
      const rail = buildRail({
        filtered: substring,
        facetOnly: corpus,
        filters: { ...INERT, q: "MELOSYS-7588" },
        pins: ["b.md"],
      });
      expect(headers(rail.entries)).not.toContain("Pinned");
    });

    test("a key that resolves to nothing renders no header at all", () => {
      const rail = buildRail({
        filtered: [],
        facetOnly: corpus,
        filters: { ...INERT, q: "2026-09-01" },
        pins: [],
      });
      expect(rail.entries).toEqual([]);
    });

    test("the jump reads facetOnly, so it finds pages the query's substring search misses", () => {
      const rail = buildRail({
        filtered: substring,
        facetOnly: corpus,
        filters: { ...INERT, q: "MELOSYS-7588" },
        pins: [],
      });
      const jumped = rows(rail.entries).filter((r) => r.section === "jump").map((r) => r.page);
      expect(jumped).toContain(ref);
      expect(jumped).toContain(other);
      // …and those extra pages are counted, so "N / total" describes the screen.
      expect(rail.shown).toBe(3);
    });

    test("a facet still narrows the jump", () => {
      const rail = buildRail({
        filtered: [issue],
        facetOnly: [issue],
        filters: { ...INERT, q: "MELOSYS-7588", folder: "sources" },
        pins: [],
      });
      expect(rows(rail.entries).map((r) => r.page)).toEqual([issue]);
      expect(headers(rail.entries)).toEqual(["MELOSYS-7588 · issue page"]);
    });

    test("a pinned page inside the jump still shows as pinned", () => {
      const rail = buildRail({
        filtered: [issue],
        facetOnly: [issue],
        filters: { ...INERT, q: "MELOSYS-7588" },
        pins: ["sources/jira/MELOSYS-7588.md"],
      });
      expect(rows(rail.entries)[0]!.pinned).toBe(true);
    });
  });
});
// Appended to wiki-recents.test.ts — the RED batch for fix round 1.
describe("fix round 1 — the three root causes", () => {
  const P = (relPath: string, title = "Untitled", tags: string[] = [], aliases: string[] = []) =>
    page({ relPath, title, tags, aliases });

  // ── (B) the key parse ────────────────────────────────────────────────
  describe("a candidate that resolves to nothing falls through to the next", () => {
    const issue = P("sources/jira/MELOSYS-7588.md", "Utvid");
    const corpus = [issue];

    test("a Flyway-shaped token before the key does not suppress it", () => {
      const rail = buildRail({
        filtered: [], facetOnly: corpus,
        filters: { ...INERT, q: "V155-2026 MELOSYS-7588" }, pins: [],
      });
      const h = rail.entries.filter((e) => e.kind === "header");
      expect(h.map((e) => (e as { label: string }).label)).toEqual(["MELOSYS-7588 · issue page"]);
    });

    test("a date before the key does not suppress it", () => {
      const rail = buildRail({
        filtered: [], facetOnly: corpus,
        filters: { ...INERT, q: "2026-08-27 MELOSYS-7588" }, pins: [],
      });
      expect(rail.entries.filter((e) => e.kind === "row")).toHaveLength(1);
    });

    test("nothing resolves ⇒ no jump", () => {
      const rail = buildRail({
        filtered: [], facetOnly: corpus,
        filters: { ...INERT, q: "V155-2026 og AB-999" }, pins: [],
      });
      expect(rail.entries).toEqual([]);
    });
  });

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

  test("the two query forms agree about the same wiki", () => {
    const corpus = [
      P("sources/jira/MELOSYS-7588.md", "Utvid"),
      P("sources/jira/MELOSYS-75880.md", "Annet"),
      P("flows/d.md", "Datamodel", ["melosys-7588"]),
    ];
    const bare = jiraKeyJump(corpus, parseJiraKey("7588")!);
    const pre = jiraKeyJump(corpus, parseJiraKey("MELOSYS-7588")!);
    expect(bare.rows.map((p) => p.relPath)).toEqual(pre.rows.map((p) => p.relPath));
    expect(bare.total).toBe(2);
  });

  // ── (A) every page appears exactly ONCE in the rail ───────────────────
  describe("sections MOVE rows, they never copy them", () => {
    const a = P("a.md", "Alpha");
    const b = P("b.md", "Beta");
    const c = P("c.md", "Gamma");
    const all = [a, b, c];

    const rowsOf = (r: ReturnType<typeof buildRail>) =>
      r.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;

    test("a pinned page is NOT also in the listing below", () => {
      const rail = buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: ["a.md"] });
      const rows = rowsOf(rail);
      expect(rows.map((r) => r.page.relPath)).toEqual(["a.md", "b.md", "c.md"]);
      expect(rows.filter((r) => r.page.relPath === "a.md")).toHaveLength(1);
      expect(rows[0]!.section).toBe("pinned");
      expect(rows[1]!.section).toBe("all");
    });

    test("no relPath renders twice, in ANY arrangement", () => {
      const act = (rels: string[]) =>
        rels.map((rel) => ({
          page: all.find((p) => p.relPath === rel)!,
          kind: "new" as const,
          score: 1,
          why: "new — because",
          ageMs: 0,
        }));
      for (const activity of [[], ["a.md"], ["a.md", "c.md"], ["c.md", "b.md", "a.md"]]) {
        for (const pins of [[], ["b.md"], ["a.md", "b.md"]]) {
          const rail = buildRail({
            filtered: all,
            facetOnly: all,
            filters: INERT,
            pins,
            activity: act(activity),
          });
          const rels = rowsOf(rail).map((r) => r.page.relPath);
          expect(new Set(rels).size, `activity=${activity} pins=${pins}`).toBe(rels.length);
          expect(rels.length).toBe(all.length);
        }
      }
    });

    test("the count still equals the rows on screen", () => {
      const rail = buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: ["b.md"] });
      expect(rail.shown).toBe(rowsOf(rail).length);
      expect(rail.shown).toBe(3);
    });

    test("the remainder header says what it is", () => {
      const rail = buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: ["a.md"] });
      expect(rail.entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label))
        .toEqual(["Pinned", "Other pages"]);
    });

    test("with everything pinned there is no remainder header", () => {
      const rail = buildRail({
        filtered: all, facetOnly: all, filters: INERT,
        pins: ["a.md", "b.md", "c.md"],
      });
      expect(rail.entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label))
        .toEqual(["Pinned"]);
    });
  });

  // ── relPath resolution is normalized, like every other lookup ─────────
  test("a stored relPath resolves case- and separator-insensitively", () => {
    const p = P("Archive/Notes.md", "Notes");
    const rail = buildRail({
      filtered: [p], facetOnly: [p], filters: INERT,
      pins: ["archive/notes.md"],
    });
    const rows = rail.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
    expect(rows[0]!.section).toBe("pinned");
  });
});

describe("fix round 2 — what the verify pass found", () => {
  const P = (relPath: string, title = "Untitled", tags: string[] = []) =>
    page({ relPath, title, tags });

  test("a bare number in PROSE is a reference — the recall the round-1 rule quietly removed", () => {
    // `Sak 7588 løst` names the issue the way a person writes it. Requiring a
    // `<prefix>-<number>` token here bought nothing the year range does not
    // already close, and it was not pinned by any test.
    const prose = P("archive/notat.md", "Sak 7588 løst i går");
    expect(jiraKeyJump([prose], parseJiraKey("7588")!).refs).toEqual([prose]);
  });

  test("…still bounded by digits, so a longer number is not a reference", () => {
    const longer = P("archive/annet.md", "Sak 75880 og 17588");
    expect(jiraKeyJump([longer], parseJiraKey("7588")!).total).toBe(0);
  });

  test("a <prefix>-<year> TAG really would match — the year range is what closes it", () => {
    // Both halves, because either alone is vacuous: the tag shape IS a hazard…
    const tagged = P("archive/retro.md", "Retro", ["retro-2026"]);
    expect(jiraKeyJump([tagged], { key: null, num: "2026", display: "2026" }).refs).toEqual([
      tagged,
    ]);
    // …and the reason it never fires is that `2026` is not a candidate at all.
    expect(parseJiraKeyCandidates("2026")).toEqual([]);
  });
});

describe("fix round 3 — the class check", () => {
  test("a page NAMED as the bare number is the issue's own page, not a reference", () => {
    // `isKeyToken` (tags, page name) and `mentions` (prose) described different
    // key shapes after round 2 reverted the prose half: a page at
    // `sources/jira/7588.md` counted as a REFERENCE to itself.
    const bare = page({ relPath: "sources/jira/7588.md", title: "Utvid" });
    expect(jiraKeyJump([bare], parseJiraKey("7588")!).own).toEqual([bare]);
  });

  test("…and a prefixed query still needs the prefix on the address", () => {
    const bare = page({ relPath: "sources/jira/7588.md", title: "Utvid" });
    expect(jiraKeyJump([bare], parseJiraKey("MELOSYS-7588")!).own).toEqual([]);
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

  test("…and buildRail's own pinned flag uses that same comparison", () => {
    const p = page({ relPath: "Archive/Notes.md", title: "Notes" });
    const rail = buildRail({
      filtered: [p], facetOnly: [p], filters: INERT,
      pins: ["archive/notes.md"],
    });
    const rows = rail.entries.filter((e) => e.kind === "row") as Array<
      Extract<RailEntry, { kind: "row" }>
    >;
    expect(rows.map((r) => [r.section, r.pinned])).toEqual([["pinned", true]]);
  });
});

describe("fix round 6 — relPath identity has ONE boundary", () => {
  test("the stored form is normalized, so a raw comparison inside the list is exact", () => {
    expect(parseRelPathList(JSON.stringify(["Archive/Notes.MD"]), 6)).toEqual(["archive/notes.md"]);
    expect(parseRelPathList(JSON.stringify(["archive\\notes.md"]), 6)).toEqual(["archive/notes.md"]);
  });

  test("…so a read collapses spellings of one page instead of keeping both", () => {
    expect(parseRelPathList(JSON.stringify(["a/B.md", "A/b.md"]), 6)).toEqual(["a/b.md"]);
  });

  test("togglePin removes a differently-cased pin instead of adding a second", () => {
    expect(togglePin(["concepts/kildeskatt.md"], "CONCEPTS/KILDESKATT.MD")).toEqual([]);
  });

  // The case above passes an already-normalized LIST, which is all the reader
  // ever produces — so it leaves the writer's own comparison equivalent under the
  // current call graph and unpinned as a contract. This one passes an
  // UNNORMALIZED list, which is what a key written by an older build is, and pins
  // the function rather than its one caller.
  test("togglePin is correct against a list that was never normalized", () => {
    expect(togglePin(["CONCEPTS/A.MD"], "concepts/a.md")).toEqual([]);
  });

  test("buildRail renders a page ONCE even if storage holds two spellings of it", () => {
    // The invariant is buildRail's own, so it must not depend on the storage
    // layer having been perfect — a key written by an older build still renders
    // one row.
    const p = page({ relPath: "concepts/a.md", title: "A" });
    const rail = buildRail({
      filtered: [p], facetOnly: [p], filters: INERT,
      pins: ["concepts/a.md", "CONCEPTS/A.MD"],
    });
    const rows = rail.entries.filter((e) => e.kind === "row");
    expect(rows).toHaveLength(1);
    expect(rail.shown).toBe(1);
  });

  test("…and a page Activity lifted cannot also render under Pinned", () => {
    const p = page({ relPath: "concepts/a.md", title: "A" });
    const rail = buildRail({
      filtered: [p], facetOnly: [p], filters: INERT,
      pins: ["CONCEPTS/A.MD"],
      activity: [{ page: p, kind: "new", score: 1, why: "new — because", ageMs: 0 }],
    });
    expect(rail.entries.filter((e) => e.kind === "row")).toHaveLength(1);
  });
});

/**
 * Attachments — the rail half of the store's pairing pass. The one-row invariant
 * is the thing under test, so the fixture puts a child in EVERY section at once
 * and the last case asserts the invariant over all of them together.
 */
describe("groups (attachments)", () => {
  // NB no `children` field: the wire carries the PARENT link only, and
  // `buildRail` rebuilds each group from the pages it was handed.
  const parent = page({ relPath: "plans/x.mdx", title: "X plan" });
  const stemChild = page({
    relPath: "plans/x.html",
    title: "X diagram",
    parent: "plans/x.mdx",
    pairedBy: "stem",
  });
  const protoChild = page({
    relPath: "plans/x-prototype.html",
    title: "X prototype",
    parent: "plans/x.mdx",
    pairedBy: "suffix",
  });
  const supersededChild = page({
    relPath: "plans/old.mdx",
    title: "Old plan",
    parent: "plans/x.mdx",
    pairedBy: "superseded",
  });
  const loner = page({ relPath: "plans/z.mdx", title: "Zeta" });
  const family = [parent, stemChild, protoChild, supersededChild, loner];
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const headersOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label);
  const rail = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: family, facetOnly: family, filters: INERT, pins: [], ...over });

  test("closed by default: the children are not emitted and `shown` says so", () => {
    const m = rail();
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath)).toEqual(["plans/x.mdx", "plans/z.mdx"]);
    expect(m.shown).toBe(2); // NOT 5 — a closed fold lowers the count
    const parentRow = rs[0]!;
    expect(parentRow.folded).toBe(true);
    expect(parentRow.children!.map((c) => c.relPath)).toEqual([
      "plans/x.html",
      "plans/x-prototype.html",
      "plans/old.mdx",
    ]);
    expect(foldChipLabel(parentRow.children!)).toBe("2 attached · 1 superseded");
  });

  test("open: the children render under the parent, in order, as child rows", () => {
    const m = rail({ openFolds: [normalizeFoldKey("plans/x.mdx")] });
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath)).toEqual([
      "plans/x.mdx",
      "plans/x.html",
      "plans/x-prototype.html",
      "plans/old.mdx",
      "plans/z.mdx",
    ]);
    expect(rs[0]!.folded).toBe(false);
    expect(rs[1]!.child).toEqual({ parent, pairedBy: "stem" });
    expect(rs[3]!.child).toEqual({ parent, pairedBy: "superseded" });
    expect(rs[4]!.child).toBeUndefined();
    expect(m.shown).toBe(5);
  });

  test("the OPEN PAGE's group is expanded whatever the store holds — parent or child", () => {
    for (const openRelPath of ["plans/x.mdx", "PLANS/X.HTML"]) {
      const m = rail({ openRelPath });
      expect(rowsOf(m).map((r) => r.page.relPath), openRelPath).toContain("plans/x.html");
    }
    // …and a page in ANOTHER group leaves this one closed.
    expect(rowsOf(rail({ openRelPath: "plans/z.mdx" })).map((r) => r.page.relPath)).toEqual([
      "plans/x.mdx",
      "plans/z.mdx",
    ]);
  });

  test("expandAll (a Jira filter) opens every group and says it cannot close", () => {
    const m = rail({ expandAll: true });
    expect(rowsOf(m).map((r) => r.page.relPath)).toContain("plans/x.html");
    const parentRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.folded).toBe(false);
    expect(parentRow.forcedOpen).toBe(true);
    expect(m.shown).toBe(5);
  });

  test("a query FLATTENS: every page is a plain row, no chips, nothing hidden", () => {
    const m = rail({ filters: { ...INERT, q: "x" } });
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath)).toEqual(family.map((p) => p.relPath));
    expect(rs.some((r) => r.children || r.child || r.folded !== undefined)).toBe(false);
    expect(m.shown).toBe(5);
  });

  test("Activity ranks PAGES: a lifted child leaves the chip's count and renders once", () => {
    const m = rail({
      activity: [{ page: stemChild, kind: "new", score: 1, why: "new — because", ageMs: 0 }],
    });
    const rs = rowsOf(m);
    expect(headersOf(m)).toEqual(["Activity", "Other pages"]);
    const lifted = rs.filter((r) => r.page.relPath === "plans/x.html");
    expect(lifted).toHaveLength(1);
    expect(lifted[0]!.section).toBe("activity");
    // It still says WHY it folds, and the parent's chip is one shorter.
    expect(lifted[0]!.child).toEqual({ parent, pairedBy: "stem" });
    const parentRow = rs.find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.children!.map((c) => c.relPath)).toEqual([
      "plans/x-prototype.html",
      "plans/old.mdx",
    ]);
    expect(foldChipLabel(parentRow.children!)).toBe("1 attached · 1 superseded");
  });

  test("Activity ranking the PARENT moves the whole open group with it", () => {
    const m = rail({
      openFolds: [normalizeFoldKey("plans/x.mdx")],
      activity: [{ page: parent, kind: "changed", score: 1, why: "changed — because", ageMs: 0 }],
    });
    const rs = rowsOf(m);
    expect(rs.map((r) => [r.section, r.page.relPath])).toEqual([
      ["activity", "plans/x.mdx"],
      ["activity", "plans/x.html"],
      ["activity", "plans/x-prototype.html"],
      ["activity", "plans/old.mdx"],
      ["all", "plans/z.mdx"],
    ]);
  });

  test("a parent and a child BOTH ranked by Activity still render one row each", () => {
    const m = rail({
      openFolds: [normalizeFoldKey("plans/x.mdx")],
      activity: [
        { page: parent, kind: "changed", score: 2, why: "changed — because", ageMs: 0 },
        { page: stemChild, kind: "new", score: 1, why: "new — because", ageMs: 0 },
      ],
    });
    const rs = rowsOf(m);
    expect(rs.filter((r) => r.page.relPath === "plans/x.html")).toHaveLength(1);
    expect(m.shown).toBe(5);
  });

  test("a pinned child is lifted into Pinned, once, and leaves the chip's count", () => {
    const m = rail({ pins: ["plans/old.mdx"] });
    const rs = rowsOf(m);
    expect(headersOf(m)).toEqual(["Pinned", "Other pages"]);
    expect(rs.filter((r) => r.page.relPath === "plans/old.mdx").map((r) => r.section)).toEqual([
      "pinned",
    ]);
    const parentRow = rs.find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(foldChipLabel(parentRow.children!)).toBe("2 attached");
  });

  test("a child whose PARENT the facet filtered away is an ordinary row, never hidden", () => {
    const filtered = [stemChild, loner];
    const m = buildRail({ filtered, facetOnly: filtered, filters: INERT, pins: [] });
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath)).toEqual(["plans/x.html", "plans/z.mdx"]);
    expect(rs[0]!.child).toBeUndefined();
    expect(m.shown).toBe(2);
  });

  test("the one-row invariant holds with children in EVERY section at once", () => {
    const logPage = page({ relPath: "log.md", title: "Log" });
    const filtered = [...family, logPage];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: INERT,
      pins: ["plans/old.mdx"],
      metaTail: true,
      openFolds: [normalizeFoldKey("plans/x.mdx"), SECTION_META_FOLD_KEY],
      activity: [{ page: stemChild, kind: "new", score: 1, why: "new — because", ageMs: 0 }],
    });
    const rs = rowsOf(m);
    const seen = new Map<string, number>();
    for (const r of rs) seen.set(r.page.relPath, (seen.get(r.page.relPath) ?? 0) + 1);
    // Every page exactly once, `shown` equal to the row count, and every page of
    // the input on screen (nothing folded away here — all three folds are open).
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    expect(m.shown).toBe(rs.length);
    expect(seen.size).toBe(filtered.length);
    // …and the sections are the ones each rule dictates.
    expect(rs.find((r) => r.page.relPath === "plans/x.html")!.section).toBe("activity");
    expect(rs.find((r) => r.page.relPath === "plans/old.mdx")!.section).toBe("pinned");
    expect(rs.find((r) => r.page.relPath === "plans/x-prototype.html")!.section).toBe("all");
    expect(rs.find((r) => r.page.relPath === "log.md")!.section).toBe("meta");
  });
});

describe("the fold store's rules", () => {
  test("keys are per wiki, beside the pins key", () => {
    expect(foldsKey("mimir")).toBe("muninn.wiki.folds.v1:mimir");
    expect(foldsKey("")).toBe("muninn.wiki.folds.v1:");
    expect(foldsKey("a")).not.toBe(foldsKey("b"));
  });
  test("everything not stored is CLOSED", () => {
    expect(isFoldOpen([], "plans/x.mdx")).toBe(false);
    expect(isFoldOpen(["plans/y.mdx"], "plans/x.mdx")).toBe(false);
    expect(isFoldOpen(["plans/x.mdx"], "plans/x.mdx")).toBe(true);
  });
  test("comparison is normalized on both sides, like the pins key", () => {
    expect(isFoldOpen(["PLANS\\X.MDX"], "plans/x.mdx")).toBe(true);
    expect(normalizeFoldKey(" PLANS/X.MDX ")).toBe("plans/x.mdx");
  });
  test("toggle is its own inverse and never duplicates an entry", () => {
    expect(toggleFold([], "plans/x.mdx")).toEqual(["plans/x.mdx"]);
    expect(toggleFold(["plans/x.mdx"], "PLANS/X.MDX")).toEqual([]);
    expect(toggleFold(["plans/x.mdx"], "")).toEqual(["plans/x.mdx"]);
  });
  test("the section sentinel shares the namespace and survives normalization", () => {
    expect(toggleFold([], SECTION_META_FOLD_KEY)).toEqual([SECTION_META_FOLD_KEY]);
    expect(isFoldOpen([SECTION_META_FOLD_KEY], SECTION_META_FOLD_KEY)).toBe(true);
  });
  test("chip copy: attached, superseded, and both", () => {
    const attach = (n: number) =>
      Array.from({ length: n }, (_, i) => page({ relPath: `c${i}.html`, pairedBy: "stem" }));
    expect(foldChipLabel(attach(3))).toBe("3 attached");
    expect(foldChipLabel([page({ relPath: "o.mdx", pairedBy: "superseded" })])).toBe(
      "1 superseded",
    );
    expect(foldChipLabel([...attach(1), page({ relPath: "o.mdx", pairedBy: "superseded" })])).toBe(
      "1 attached · 1 superseded",
    );
    expect(foldChipLabel([])).toBe("");
  });
  // The chip's two size classes are the label's WORDS and its DIGITS, judged
  // apart: the words decide when the full form yields to the compact one, the
  // digits decide how much of the row the compact form is guaranteed. Each
  // bucket is the set of labels one measured budget covers (`wiki-rail-width.ts`).
  test("label class: a short one-kind label is the default, a long one-kind label and a two-kind label each have their own", () => {
    // Judged on the LABEL both painters build, so the page chip and the family
    // roll-up cannot classify the same words differently.
    expect(foldChipLabelClass("1 attached")).toBe("");
    expect(foldChipLabelClass("99 attached")).toBe("");
    expect(foldChipLabelClass("12 pages")).toBe("");
    expect(foldChipLabelClass("10 shipped")).toBe("");
    // The word "superseded" is wider than the short budget at any count…
    expect(foldChipLabelClass("1 superseded")).toBe("is-long");
    expect(foldChipLabelClass("99 superseded")).toBe("is-long");
    // …and a three-digit count pushes any one-kind label past it.
    expect(foldChipLabelClass("120 attached")).toBe("is-long");
    expect(foldChipLabelClass("999 attached")).toBe("is-long");
    expect(foldChipLabelClass("100 shipped")).toBe("is-long");
    expect(foldChipLabelClass("1 attached · 1 superseded")).toBe("is-wide");
    expect(foldChipLabelClass("9 shipped · 1 superseded")).toBe("is-wide");
    expect(foldChipLabelClass("")).toBe("");
  });
  test("counts class: one count of up to three digits is narrow, two of up to two digits is the default, anything wider is wide", () => {
    expect(foldChipCountsClass("1")).toBe("counts-narrow");
    expect(foldChipCountsClass("999")).toBe("counts-narrow");
    // Past three digits the narrow budget is exceeded; the wide floor takes it.
    expect(foldChipCountsClass("1000")).toBe("counts-wide");
    expect(foldChipCountsClass("9999")).toBe("counts-wide");
    expect(foldChipCountsClass("1 · 1")).toBe("");
    expect(foldChipCountsClass("99 · 99")).toBe("");
    expect(foldChipCountsClass("120 · 100")).toBe("counts-wide");
    expect(foldChipCountsClass("999 · 99")).toBe("counts-wide");
    // A family roll-up can carry three or four counts; they share the wide bucket.
    expect(foldChipCountsClass("3 · 3 · 3 · 3")).toBe("counts-wide");
    expect(foldChipCountsClass("")).toBe("");
  });
});

/**
 * Fix round 1 — what the first cut of the groups got wrong, all of it about the
 * ONE number the rail promises: the chip stands for the rows that are NOT on
 * screen, and every page it was handed is on screen exactly once.
 */
describe("groups — fix round 1", () => {
  const parent = page({ relPath: "plans/x.mdx", title: "X plan" });
  const child = page({
    relPath: "plans/x.html",
    title: "X diagram",
    parent: "plans/x.mdx",
    pairedBy: "stem",
  });
  const sibling = page({
    relPath: "plans/x-prototype.html",
    title: "X prototype",
    parent: "plans/x.mdx",
    pairedBy: "suffix",
  });
  const loner = page({ relPath: "plans/z.mdx", title: "Zeta" });
  const family = [parent, child, sibling, loner];
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const act = (p: WikiListing, score: number): ActivityRow => ({
    page: p,
    kind: "new",
    score,
    why: "new — because",
    ageMs: 0,
  });
  const rail = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: family, facetOnly: family, filters: INERT, pins: [], ...over });

  test("a child Activity ranks BELOW its parent is still out of the chip's count", () => {
    // Activity runs before Pinned and emits in rank order, so when the parent
    // comes first the child is not yet claimed — the chip counted a row the
    // very next iteration then drew.
    const m = rail({ activity: [act(parent, 2), act(child, 1)] });
    const rs = rowsOf(m);
    const parentRow = rs.find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.children?.map((c) => c.relPath)).toEqual(["plans/x-prototype.html"]);
    expect(foldChipLabel(parentRow.children ?? [])).toBe("1 attached");
    expect(rs.filter((r) => r.page.relPath === "plans/x.html")).toHaveLength(1);
    expect(m.shown).toBe(3); // parent, lifted child, loner — the sibling is folded
  });

  test("a PINNED child of an Activity-ranked parent is out of the count too", () => {
    const m = rail({ activity: [act(parent, 2)], pins: ["plans/x.html"] });
    const rs = rowsOf(m);
    const parentRow = rs.find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.children?.map((c) => c.relPath)).toEqual(["plans/x-prototype.html"]);
    expect(rs.find((r) => r.page.relPath === "plans/x.html")!.section).toBe("pinned");
  });

  test("a child with NO child of its own left keeps no chip at all", () => {
    const two = [parent, child, loner];
    const m = buildRail({
      filtered: two,
      facetOnly: two,
      filters: INERT,
      pins: [],
      activity: [act(parent, 2), act(child, 1)],
    });
    const parentRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.children).toBeUndefined();
    expect(parentRow.folded).toBeUndefined();
  });

  test("Activity ranks PAGES: a ranked child is lifted even out of an OPEN group", () => {
    const m = rail({
      openFolds: [normalizeFoldKey("plans/x.mdx")],
      activity: [act(child, 2), act(parent, 1)],
    });
    const rs = rowsOf(m);
    const lifted = rs.filter((r) => r.page.relPath === "plans/x.html");
    expect(lifted).toHaveLength(1);
    // It carries its OWN derivation — the reason it was lifted — and says so.
    expect(lifted[0]!.activity?.why).toBe("new — because");
    expect(lifted[0]!.section).toBe("activity");
    // …and it is NOT drawn as an indented child of a row it does not sit under.
    expect(lifted[0]!.lifted).toBe(true);
    expect(lifted[0]!.child).toEqual({ parent, pairedBy: "stem" });
    // The sibling that Activity did not rank IS drawn inside the group.
    const inGroup = rs.find((r) => r.page.relPath === "plans/x-prototype.html")!;
    expect(inGroup.lifted).toBeUndefined();
    expect(m.shown).toBe(4);
  });

  test("a parent chain that cycles renders BOTH pages, never zero", () => {
    // `parent` is payload. One level deep is the store's invariant, not this
    // module's guarantee, and a group whose parent is itself a child renders
    // nowhere at all: two rows silently vanished from the rail.
    const a = page({ relPath: "a.md", parent: "b.md", pairedBy: "superseded" });
    const b = page({ relPath: "b.md", parent: "a.md", pairedBy: "superseded" });
    const m = buildRail({ filtered: [a, b], facetOnly: [a, b], filters: INERT, pins: [] });
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath).sort()).toEqual(["a.md", "b.md"]);
    expect(m.shown).toBe(2);
    // Neither is drawn as anyone's child — the group it named is not on screen.
    expect(rs.every((r) => !r.child && !r.children)).toBe(true);
  });

  test("Bookkeeping's header count is exactly what opening it reveals", () => {
    const log = page({ relPath: "log.md", title: "Log" });
    const idx = page({ relPath: "plans/index.md", title: "Index" });
    const pages = [loner, log, idx];
    const opts = { filtered: pages, facetOnly: pages, filters: INERT, pins: [], metaTail: true };
    const closed = buildRail(opts);
    const header = closed.entries.find((e) => e.kind === "header" && e.section === "meta")!;
    const opened = buildRail({ ...opts, openFolds: [SECTION_META_FOLD_KEY] });
    const revealed = rowsOf(opened).filter((r) => r.section === "meta");
    expect(revealed).toHaveLength((header as { count?: number }).count!);
    expect(opened.shown - closed.shown).toBe((header as { count?: number }).count!);
  });

  test("a group forced open by the OPEN PAGE says so, so the chip can stop toggling", () => {
    // `isOpen` is `forced || stored`, so a click on this chip flips a stored key
    // with no visible effect — a dead control the reader can only read as broken.
    const m = rail({ openRelPath: "plans/x.html" });
    const parentRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.folded).toBe(false);
    expect(parentRow.forcedOpen).toBe(true);
    // A group the STORE opened is an ordinary toggle.
    const stored = rail({ openFolds: [normalizeFoldKey("plans/x.mdx")] });
    expect(rowsOf(stored).find((r) => r.page.relPath === "plans/x.mdx")!.forcedOpen).toBeUndefined();
  });

  // Arch review 2026-10, finding 72: the parent's force is decided AFTER the
  // lifts. An open child lifted out of the group is on screen in another
  // section, so the parent's chip stays the reader's own toggle.
  test("an open child PINNED out of its group does not force the parent's chip", () => {
    const m = rail({ openRelPath: "plans/x.html", pins: ["plans/x.html"] });
    const pinnedRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.html")!;
    expect(pinnedRow.section).toBe("pinned");
    const parentRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.forcedOpen).toBeUndefined();
    expect(parentRow.folded).toBe(true);
    expect(parentRow.children!.map((c) => c.relPath)).toEqual(["plans/x-prototype.html"]);
  });

  test("an open child in an OPEN work-thread card does not force the parent's chip", () => {
    const card: RailThreadCard = {
      key: "plans/x.html",
      foldKey: "thread:plans/x.html",
      toggleKey: "thread:plans/x.html",
      name: "X diagram",
      open: true,
      pinned: false,
      pinAnchor: "plans/x.html",
      focus: [child],
      created: [],
      touched: [],
      sessions: [],
      movesYou: 0,
      score: 1,
    };
    const m = rail({ openRelPath: "plans/x.html", threads: [card] });
    const cardRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.html")!;
    expect(cardRow.section).toBe("threads");
    const parentRow = rowsOf(m).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(parentRow.forcedOpen).toBeUndefined();
    expect(parentRow.folded).toBe(true);
    // Scope guard: the same open child that really renders under the parent
    // keeps the force (a CLOSED card lifts nothing).
    const closed = rail({ openRelPath: "plans/x.html", threads: [{ ...card, open: false }] });
    const closedParent = rowsOf(closed).find((r) => r.page.relPath === "plans/x.mdx")!;
    expect(closedParent.forcedOpen).toBe(true);
    expect(closedParent.folded).toBe(false);
  });

  test("Bookkeeping forced open by the open page says so too", () => {
    const log = page({ relPath: "log.md", title: "Log" });
    const pages = [loner, log];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: [],
      metaTail: true,
      openRelPath: "log.md",
    });
    const header = m.entries.find((e) => e.kind === "header" && e.section === "meta")!;
    expect(header).toMatchObject({ folded: false, forcedOpen: true });
  });
});

describe("pairedByWhy", () => {
  // Every branch, because the sentence is the rail's ONLY statement of a relation
  // two of the four rules leave invisible in the file names.
  test("names the rule and the parent", () => {
    expect(pairedByWhy("stem", "X plan")).toBe('Attached under "X plan" — same name, same folder');
    expect(pairedByWhy("suffix", "X plan")).toBe('Attached under "X plan" — a prototype of it');
    expect(pairedByWhy("link", "X plan")).toBe('Attached under "X plan" — embedded in the page');
  });
  test("superseded reads from the CHILD's side — it is not an attachment", () => {
    expect(pairedByWhy("superseded", "X plan")).toBe('Superseded by "X plan"');
  });
  test("an unknown or absent rule still names the parent", () => {
    expect(pairedByWhy("", "X plan")).toBe('Attached under "X plan"');
    expect(pairedByWhy("future-rule", "X plan")).toBe('Attached under "X plan"');
  });
});

/**
 * Fix round 3 — the chip's COMPACT form, and the one arrangement that pins
 * `mine`'s `!claimed` filter.
 *
 * The filter had no case of its own across the whole suite (dropping it left
 * 1544 unit tests and 44 e2e specs green), and `!lifted` beside it covers every
 * arrangement Activity and Pinned can produce. Enumerating what else can put a
 * child in `claimed`: the Jira jump claims rows, but it needs a query and a
 * query turns grouping off, so `childrenOf` is empty there; `remainder` and the
 * `Bookkeeping` tail are both filtered on `!parentOf.has(...)`, so no child ever
 * reaches them; `resolve` writes to a COPY of `claimed`, not to it. That leaves
 * exactly one: a parent emitted TWICE, which claims its children on the first
 * pass. A listing carrying one page twice is not hypothetical here — this module
 * dedupes the activity rows and the pin list against precisely that, on the
 * stated ground that the one-row invariant "must not depend on the caller's
 * input being duplicate-free".
 */
describe("groups — fix round 3", () => {
  const parent = page({ relPath: "plans/x.mdx", title: "X plan" });
  const child = page({
    relPath: "plans/x.html",
    title: "X diagram",
    parent: "plans/x.mdx",
    pairedBy: "stem",
  });
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;

  test("a listing carrying the parent TWICE renders its child once, under the first", () => {
    // OPEN, because that is what makes the first row CLAIM the child — a closed
    // group emits no child rows and claims nothing.
    const filtered = [parent, child, parent];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: INERT,
      pins: [],
      openFolds: [normalizeFoldKey("plans/x.mdx")],
    });
    const rs = rowsOf(m);
    expect(rs.map((r) => r.page.relPath)).toEqual([
      "plans/x.mdx",
      "plans/x.html",
      "plans/x.mdx",
    ]);
    // The second parent row stands for nothing: its child is already on screen.
    expect(rs[0]!.children!.map((c) => c.relPath)).toEqual(["plans/x.html"]);
    expect(rs[2]!.children).toBeUndefined();
  });

  test("compact chip copy: the counts alone, in the full label's order", () => {
    const attach = (n: number) =>
      Array.from({ length: n }, (_, i) => page({ relPath: `c${i}.html`, pairedBy: "stem" }));
    const retired = (n: number) =>
      Array.from({ length: n }, (_, i) => page({ relPath: `o${i}.mdx`, pairedBy: "superseded" }));
    expect(foldChipCompactLabel(attach(3))).toBe("3");
    expect(foldChipCompactLabel(retired(1))).toBe("1");
    expect(foldChipCompactLabel([...attach(10), ...retired(10)])).toBe("10 · 10");
    expect(foldChipCompactLabel([])).toBe("");
    // Same split, same order, same separator as the words it replaces.
    expect(foldChipLabel([...attach(10), ...retired(10)])).toBe("10 attached · 10 superseded");
  });

  test("foldChipKinds counts anything that is not `superseded` as attached", () => {
    expect(
      foldChipKinds([
        page({ relPath: "a.html", pairedBy: "stem" }),
        page({ relPath: "b.html", pairedBy: "suffix" }),
        page({ relPath: "c.html", pairedBy: "link" }),
        page({ relPath: "d.html", pairedBy: "future-rule" }),
        page({ relPath: "e.mdx", pairedBy: "superseded" }),
      ]),
    ).toEqual({ attached: 4, superseded: 1 });
  });
});

/**
 * FAMILIES and MONTHS in the rail (PR 2). The grouping rule itself is
 * `wiki-groups.test.ts`; these are the arrangement rules — which rows the group
 * stands for, what a lift takes out of it, and the one-row invariant with a
 * second layer of folds on top of the first.
 */
describe("groups (families and months)", () => {
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const groupsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "group") as Array<Extract<RailEntry, { kind: "group" }>>;

  const members = [1, 2, 3].map((i) =>
    page({ relPath: `plans/fam-one-${i}.mdx`, title: `Fam ${i}`, plan_status: "shipped" }),
  );
  const retired = page({
    relPath: "plans/fam-one-old.mdx",
    title: "Retired",
    plan_status: "superseded",
    parent: "plans/fam-one-1.mdx",
    pairedBy: "superseded",
  });
  const loner = page({ relPath: "plans/zeta.mdx", title: "Zeta" });
  const listing = [...members, retired, loner];
  const family = railGroups(listing, { folder: "", sort: "updated", projects: {} });
  const famKey = normalizeFoldKey(family[0]!.key);

  const rail = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({
      filtered: listing,
      facetOnly: listing,
      filters: INERT,
      pins: [],
      groups: family,
      ...over,
    });

  test("the grouping the rail is handed is the family the rule found", () => {
    expect(family).toHaveLength(1);
    expect(family[0]!.label).toBe("fam-one-*");
    expect(family[0]!.members).toHaveLength(3);
    expect(family[0]!.supersededChildren.map((c) => c.relPath)).toEqual(["plans/fam-one-old.mdx"]);
  });

  test("expandAll (a Jira filter) opens a closed family and says it cannot close", () => {
    const m = rail({ expandAll: true });
    const g = groupsOf(m)[0]!;
    expect(g.folded).toBe(false);
    expect(g.forcedOpen).toBe(true);
    expect(rowsOf(m).map((r) => r.page.relPath)).toContain("plans/fam-one-2.mdx");
  });

  test("closed by default: no member is a row, and `shown` says so", () => {
    const m = rail();
    expect(rowsOf(m).map((r) => r.page.relPath)).toEqual(["plans/zeta.mdx"]);
    expect(m.shown).toBe(1); // NOT 5 — the group row is not a page
    const g = groupsOf(m)[0]!;
    expect(g.folded).toBe(true);
    expect(g.members.map((p) => p.relPath)).toEqual(members.map((p) => p.relPath));
    expect(groupRollup("family", g.members, g.superseded).label).toBe("3 shipped · 1 superseded");
  });

  test("open: the members render under it as member rows, in the sort's order", () => {
    const m = rail({ openFolds: [famKey] });
    expect(rowsOf(m).map((r) => r.page.relPath)).toEqual([
      "plans/fam-one-1.mdx",
      "plans/fam-one-2.mdx",
      "plans/fam-one-3.mdx",
      "plans/zeta.mdx",
    ]);
    expect(groupsOf(m)[0]!.folded).toBe(false);
    expect(rowsOf(m)[0]!.member).toEqual({ label: "fam-one-*", kind: "family" });
    expect(rowsOf(m)[3]!.member).toBeUndefined();
    expect(m.shown).toBe(4);
  });

  test("a member's own attachment group opens INSIDE the family, one level in", () => {
    const m = rail({ openFolds: [famKey, normalizeFoldKey("plans/fam-one-1.mdx")] });
    const rs = rowsOf(m);
    const child = rs.find((r) => r.page.relPath === "plans/fam-one-old.mdx")!;
    // It is a CHILD of its own parent AND a member of the family, which is what
    // the painter indents one level further than either alone.
    expect(child.child!.pairedBy).toBe("superseded");
    expect(child.member).toEqual({ label: "fam-one-*", kind: "family" });
    expect(rs.map((r) => r.page.relPath)).toEqual([
      "plans/fam-one-1.mdx",
      "plans/fam-one-old.mdx",
      "plans/fam-one-2.mdx",
      "plans/fam-one-3.mdx",
      "plans/zeta.mdx",
    ]);
  });

  test("a member Activity ranked leaves the family, and the roll-up drops it", () => {
    const m = rail({
      activity: [{ page: members[0]!, kind: "changed", score: 1, why: "changed — because", ageMs: 0 }],
    });
    const lifted = rowsOf(m).filter((r) => r.page.relPath === "plans/fam-one-1.mdx");
    expect(lifted).toHaveLength(1);
    expect(lifted[0]!.section).toBe("activity");
    // It is not in the family's body, so it carries no member marker there…
    expect(lifted[0]!.member).toBeUndefined();
    const g = groupsOf(m)[0]!;
    expect(g.members.map((p) => p.relPath)).toEqual(["plans/fam-one-2.mdx", "plans/fam-one-3.mdx"]);
    // …and the retired page goes WITH it: its successor is the lifted member, so
    // the reader is looking at that whole strand one section up.
    expect(groupRollup("family", g.members, g.superseded).label).toBe("2 shipped");
  });

  test("a PINNED member leaves it the same way", () => {
    const m = rail({ pins: ["plans/fam-one-2.mdx"] });
    expect(
      rowsOf(m).filter((r) => r.page.relPath === "plans/fam-one-2.mdx").map((r) => r.section),
    ).toEqual(["pinned"]);
    expect(groupsOf(m)[0]!.members).toHaveLength(2);
  });

  test("a family whose every member was lifted emits no group row at all", () => {
    const m = rail({
      activity: members.map((p, i) => ({
        page: p,
        kind: "new" as const,
        score: 3 - i,
        why: "new — because",
        ageMs: 0,
      })),
    });
    expect(groupsOf(m)).toHaveLength(0);
    expect(m.shown).toBe(4);
  });

  test("the OPEN page's family is expanded, whatever the store holds", () => {
    const m = rail({ openRelPath: "plans/fam-one-3.mdx" });
    expect(rowsOf(m).map((r) => r.page.relPath)).toContain("plans/fam-one-3.mdx");
    expect(groupsOf(m)[0]!.forcedOpen).toBe(true);
    expect(groupsOf(m)[0]!.folded).toBe(false);
  });

  test("…including when the reader is on an ATTACHMENT of a member", () => {
    const m = rail({ openRelPath: "plans/fam-one-old.mdx" });
    const rs = rowsOf(m).map((r) => r.page.relPath);
    // The family opened, and so did the member's own group inside it.
    expect(rs).toContain("plans/fam-one-1.mdx");
    expect(rs).toContain("plans/fam-one-old.mdx");
  });

  test("a query flattens the groups exactly as it flattens attachments", () => {
    const m = rail({ filters: { ...INERT, q: "fam" } });
    expect(groupsOf(m)).toHaveLength(0);
    expect(rowsOf(m).some((r) => r.member)).toBe(false);
    expect(m.shown).toBe(listing.length);
  });

  test("the one-row invariant holds with a family, an attachment and every section at once", () => {
    const logPage = page({ relPath: "log.md", title: "Log" });
    const filtered = [...listing, logPage];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: INERT,
      pins: ["plans/fam-one-2.mdx"],
      metaTail: true,
      groups: railGroups(filtered, { folder: "", sort: "updated", projects: {} }),
      openFolds: [famKey, normalizeFoldKey("plans/fam-one-1.mdx"), SECTION_META_FOLD_KEY],
      activity: [{ page: members[0]!, kind: "new", score: 1, why: "new — because", ageMs: 0 }],
    });
    const rs = rowsOf(m);
    const seen = new Map<string, number>();
    for (const r of rs) seen.set(r.page.relPath, (seen.get(r.page.relPath) ?? 0) + 1);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    expect(m.shown).toBe(rs.length);
    expect(seen.size).toBe(filtered.length);
    // The lifted parent took its open attachment group with it, out of the family.
    expect(rs.find((r) => r.page.relPath === "plans/fam-one-1.mdx")!.section).toBe("activity");
    expect(rs.find((r) => r.page.relPath === "plans/fam-one-old.mdx")!.section).toBe("activity");
    expect(rs.find((r) => r.page.relPath === "plans/fam-one-2.mdx")!.section).toBe("pinned");
    expect(rs.find((r) => r.page.relPath === "log.md")!.section).toBe("meta");
    // …and the family still stands for the one member nothing lifted.
    expect(groupsOf(m)[0]!.members.map((p) => p.relPath)).toEqual(["plans/fam-one-3.mdx"]);
  });

  test("a group takes the position of its first remaining member in the sort", () => {
    const first = page({ relPath: "plans/aaa.mdx", title: "Aaa" });
    const filtered = [first, ...members, retired, loner];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: INERT,
      pins: [],
      groups: railGroups(filtered, { folder: "", sort: "updated", projects: {} }),
    });
    const order = m.entries
      .filter((e) => e.kind !== "header" && e.kind !== "more")
      .map((e) => (e.kind === "group" ? e.group.label : (e as { page: WikiListing }).page.relPath));
    expect(order).toEqual(["plans/aaa.mdx", "fam-one-*", "plans/zeta.mdx"]);
  });

  test("months: the newest is open by default, and its stored key CLOSES it", () => {
    const pages = [
      page({ relPath: "archive/2026-09-02-topic.mdx", title: "Newer" }),
      page({ relPath: "archive/2026-08-30-topic.mdx", title: "Older" }),
    ];
    const months = railGroups(pages, { folder: "archive", sort: "updated", projects: {} });
    const open = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: { ...INERT, folder: "archive" },
      pins: [],
      groups: months,
    });
    expect(groupsOf(open).map((g) => [g.group.label, g.folded])).toEqual([
      ["2026-09", false],
      ["2026-08", true],
    ]);
    expect(rowsOf(open).map((r) => r.page.relPath)).toEqual(["archive/2026-09-02-topic.mdx"]);

    // The row that defaults open offers the `closed:` spelling, and every other
    // row its own key — each spelling meaning ONE thing, forever.
    expect(groupsOf(open).map((g) => g.toggleKey)).toEqual(["closed:month:2026-09", "month:2026-08"]);

    const flipped = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: { ...INERT, folder: "archive" },
      pins: [],
      groups: months,
      openFolds: ["closed:month:2026-09", "month:2026-08"],
    });
    expect(groupsOf(flipped).map((g) => [g.group.label, g.folded])).toEqual([
      ["2026-09", true],
      ["2026-08", false],
    ]);
    expect(rowsOf(flipped).map((r) => r.page.relPath)).toEqual(["archive/2026-08-30-topic.mdx"]);
  });

  test("no `groups` at all is the toggle OFF: today's flat rail, unchanged", () => {
    const m = buildRail({ filtered: listing, facetOnly: listing, filters: INERT, pins: [] });
    expect(groupsOf(m)).toHaveLength(0);
    // The attachment group is still folded — layer 1 does not depend on layer 2.
    expect(rowsOf(m).map((r) => r.page.relPath)).toEqual([
      "plans/fam-one-1.mdx",
      "plans/fam-one-2.mdx",
      "plans/fam-one-3.mdx",
      "plans/zeta.mdx",
    ]);
  });
});

describe("groups (families and months) — fix round 1", () => {
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const groupsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "group") as Array<Extract<RailEntry, { kind: "group" }>>;
  const rollupOf = (m: ReturnType<typeof buildRail>, i = 0): string => {
    const g = groupsOf(m)[i]!;
    return groupRollup(g.group.kind, g.members, g.superseded).label;
  };

  const shipped = [1, 2, 3].map((i) =>
    page({ relPath: `plans/fam-one-${i}.mdx`, title: `Fam ${i}`, plan_status: "shipped" }),
  );
  const retired = page({
    relPath: "plans/fam-one-old.mdx",
    title: "Retired",
    plan_status: "superseded",
    parent: "plans/fam-one-1.mdx",
    pairedBy: "superseded",
  });
  const famKey = "family:plans/fam-one";

  const railOf = (
    filtered: WikiListing[],
    over: Partial<Parameters<typeof buildRail>[0]> = {},
  ) =>
    buildRail({
      filtered,
      facetOnly: filtered,
      filters: INERT,
      pins: [],
      groups: railGroups(filtered, { folder: "", sort: "updated", projects: {} }),
      ...over,
    });

  describe("the roll-up is a census, computed from the LIFT and not from `claimed`", () => {
    test("a superseded child rendered inside the family body still counts", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, { openFolds: [famKey, "plans/fam-one-1.mdx"] });
      // The child really is on screen, under its successor, one indent further.
      expect(rowsOf(m).map((r) => r.page.relPath)).toContain("plans/fam-one-old.mdx");
      expect(rollupOf(m)).toBe("3 shipped · 1 superseded");
    });

    test("the census does not depend on where the sort put a child's successor", () => {
      // A retired page NAMED for the family, superseded by the loner. Read off
      // `claimed`, the answer moved with the SORT: with the loner above the
      // family and its attachment fold open, the child was already claimed when
      // the census was taken and the slate read `3 shipped`; with the loner
      // below, the same slate read `3 shipped · 1 superseded`. One slate, one
      // number — and after the successor rule it is the loner's strand anyway.
      const loner = page({ relPath: "plans/zeta.mdx", title: "Zeta" });
      const stray = page({
        relPath: "plans/fam-one-retired.mdx",
        title: "Stray",
        plan_status: "superseded",
        parent: "plans/zeta.mdx",
        pairedBy: "superseded",
      });
      const folds = [famKey, "plans/zeta.mdx"];
      const above = rollupOf(railOf([loner, stray, ...shipped], { openFolds: folds }));
      const below = rollupOf(railOf([...shipped, loner, stray], { openFolds: folds }));
      expect(above).toBe(below);
      expect(above).toBe("3 shipped");
    });

    test("a child the reader PINNED leaves the census", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, { pins: ["plans/fam-one-old.mdx"] });
      expect(
        rowsOf(m).filter((r) => r.page.relPath === "plans/fam-one-old.mdx").map((r) => r.section),
      ).toEqual(["pinned"]);
      expect(rollupOf(m)).toBe("3 shipped");
    });

    test("a child whose SUCCESSOR was pinned leaves it too", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, { pins: ["plans/fam-one-1.mdx"] });
      expect(rollupOf(m)).toBe("2 shipped");
    });

    test("a child whose successor is outside the family never reaches the census", () => {
      const loner = page({ relPath: "plans/zeta.mdx", title: "Zeta" });
      const strayChild = page({
        relPath: "plans/fam-one-retired.mdx",
        title: "Stray",
        plan_status: "superseded",
        parent: "plans/zeta.mdx",
        pairedBy: "superseded",
      });
      const listing = [...shipped, loner, strayChild];
      const m = railOf(listing, { openFolds: [famKey] });
      expect(rollupOf(m)).toBe("3 shipped");
      // It renders under the loner, which is where it belongs.
      const row = rowsOf(m).find((r) => r.page.relPath === "plans/fam-one-retired.mdx");
      expect(row?.member).toBeUndefined();
    });
  });

  describe("forced open only while the open page is still a member this render draws", () => {
    test("the open page in the family body forces it open with a dead control", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, { openRelPath: "plans/fam-one-3.mdx" });
      expect(groupsOf(m)[0]!.forcedOpen).toBe(true);
      expect(groupsOf(m)[0]!.folded).toBe(false);
    });

    test("the open page LIFTED into Activity leaves the family on its stored state", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, {
        openRelPath: "plans/fam-one-3.mdx",
        activity: [
          { page: shipped[2]!, kind: "changed", score: 1, why: "changed — because", ageMs: 0 },
        ],
      });
      // The reader can see the page: it is a row in Activity.
      expect(
        rowsOf(m).filter((r) => r.page.relPath === "plans/fam-one-3.mdx").map((r) => r.section),
      ).toEqual(["activity"]);
      const g = groupsOf(m)[0]!;
      expect(g.forcedOpen).toBeUndefined();
      expect(g.folded).toBe(true);
    });

    test("…and PINNED is the same", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, {
        openRelPath: "plans/fam-one-3.mdx",
        pins: ["plans/fam-one-3.mdx"],
      });
      const g = groupsOf(m)[0]!;
      expect(g.forcedOpen).toBeUndefined();
      expect(g.folded).toBe(true);
    });

    test("a lifted open page whose stored key says OPEN still renders open, undisabled", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing, {
        openRelPath: "plans/fam-one-3.mdx",
        openFolds: [famKey],
        pins: ["plans/fam-one-3.mdx"],
      });
      const g = groupsOf(m)[0]!;
      expect(g.folded).toBe(false);
      expect(g.forcedOpen).toBeUndefined();
    });
  });

  describe("the default-open month is chosen among the groups that RENDER", () => {
    const dated = (day: string) =>
      page({ relPath: `archive/${day}-topic.mdx`, title: `Page ${day}` });
    const sept = [dated("2026-09-11"), dated("2026-09-02")];
    const aug = [dated("2026-08-28"), dated("2026-08-04")];
    const archive = (pages: WikiListing[], over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
      buildRail({
        filtered: pages,
        facetOnly: pages,
        filters: { ...INERT, folder: "archive" },
        pins: [],
        groups: railGroups(pages, { folder: "archive", sort: "updated", projects: {} }),
        ...over,
      });

    test("with the newest month FULLY LIFTED, the next month is the one that opens", () => {
      const pages = [...sept, ...aug];
      const m = archive(pages, {
        activity: sept.map((p, i) => ({
          page: p,
          kind: "changed" as const,
          score: 2 - i,
          why: "changed — because",
          ageMs: 0,
        })),
      });
      // September has no group row left at all — every page of it is in Activity.
      expect(groupsOf(m).map((g) => [g.group.label, g.folded])).toEqual([["2026-08", false]]);
      expect(rowsOf(m).filter((r) => r.section === "all").map((r) => r.page.relPath)).toEqual([
        "archive/2026-08-28-topic.mdx",
        "archive/2026-08-04-topic.mdx",
      ]);
    });

    test("a reader's close SURVIVES a newer month arriving", () => {
      const stored = ["closed:month:2026-09"];
      const before = archive([...sept, ...aug], { openFolds: stored });
      expect(groupsOf(before).map((g) => [g.group.label, g.folded])).toEqual([
        ["2026-09", true],
        ["2026-08", true],
      ]);
      // October lands. The stored key still means CLOSED — it cannot mean
      // anything else — and September does not silently spring open.
      const after = archive([dated("2026-10-01"), ...sept, ...aug], { openFolds: stored });
      expect(groupsOf(after).map((g) => [g.group.label, g.folded])).toEqual([
        ["2026-10", false],
        ["2026-09", true],
        ["2026-08", true],
      ]);
    });

    test("a facet that removes the newest month does not flip a stored key", () => {
      // The reader closed August back when it was the newest thing rendering.
      const stored = ["closed:month:2026-08"];
      const withSept = archive([...sept, ...aug], { openFolds: stored });
      expect(groupsOf(withSept).map((g) => [g.group.label, g.folded])).toEqual([
        ["2026-09", false],
        ["2026-08", true],
      ]);
      // A facet narrows the listing to August alone: it is now the default-open
      // month, and the stored key still says the reader closed it.
      const augOnly = archive(aug, { openFolds: stored });
      expect(groupsOf(augOnly).map((g) => [g.group.label, g.folded])).toEqual([["2026-08", true]]);
    });

    test("a plain month key always means OPEN, wherever the default sits", () => {
      const m = archive([...sept, ...aug], { openFolds: ["month:2026-08"] });
      expect(groupsOf(m).map((g) => [g.group.label, g.folded])).toEqual([
        ["2026-09", false],
        ["2026-08", false],
      ]);
    });

    test("the most recently clicked spelling wins when a group has collected both", () => {
      // `toggleFold` prepends, so the head of the list is the reader's last act.
      const augFirst = archive(aug, { openFolds: ["month:2026-08", "closed:month:2026-08"] });
      expect(groupsOf(augFirst)[0]!.folded).toBe(false);
      const closedFirst = archive(aug, { openFolds: ["closed:month:2026-08", "month:2026-08"] });
      expect(groupsOf(closedFirst)[0]!.folded).toBe(true);
    });

    test("a FAMILY never defaults open, and never offers the closed spelling", () => {
      const listing = [...shipped, retired];
      const m = railOf(listing);
      expect(groupsOf(m)[0]!.folded).toBe(true);
      expect(groupsOf(m)[0]!.toggleKey).toBe(famKey);
    });
  });

  describe("the fold store's two group spellings round-trip", () => {
    test("`closed:` survives the store's normalization untouched", () => {
      // Not a red→green case: it pins the property the new key space RESTS on —
      // `normalizeRel` lower-cases and swaps separators, and the prefix has
      // neither, so the key that goes in is the key that comes back.
      const key = "closed:month:2026-09";
      expect(normalizeFoldKey(key)).toBe(key);
      expect(parseRelPathList(serializeRelPathList([key, famKey]), FOLDS_MAX)).toEqual([
        key,
        famKey,
      ]);
    });

    test("toggling the closed spelling is its own inverse", () => {
      const key = "closed:month:2026-09";
      const on = toggleFold([], key);
      expect(on).toEqual([key]);
      expect(toggleFold(on, key)).toEqual([]);
    });
  });

  describe("the `toggle:` sentinel is a MODE, not one of the capped exceptions", () => {
    test("it survives more fold opens than the cap holds", () => {
      let folds = toggleFold([], GROUP_FAMILIES_TOGGLE_KEY);
      for (let i = 0; i < FOLDS_MAX + 5; i++) folds = toggleFold(folds, `plans/p-${i}.mdx`);
      expect(isFoldOpen(folds, GROUP_FAMILIES_TOGGLE_KEY)).toBe(true);
      // …and the fold keys themselves are still capped.
      expect(folds.filter((k) => !k.startsWith("toggle:"))).toHaveLength(FOLDS_MAX);
    });

    test("…and it survives the READ cap too, which is what a boot applies", () => {
      let folds = toggleFold([], GROUP_FAMILIES_TOGGLE_KEY);
      for (let i = 0; i < FOLDS_MAX + 5; i++) folds = toggleFold(folds, `plans/p-${i}.mdx`);
      const reread = parseRelPathList(serializeRelPathList(folds), FOLDS_MAX);
      expect(isFoldOpen(reread, GROUP_FAMILIES_TOGGLE_KEY)).toBe(true);
    });

    test("the pure toggle caps thread folds apart: 25 thread opens keep exactly 20, and no own fold is lost", () => {
      let folds = ["family:plans/alpha", "plans/p-1.mdx"];
      for (let i = 0; i < 25; i++) folds = toggleFold(folds, `thread:plans/t-${i}.mdx`);
      const threads = folds.filter((k) => k.startsWith("thread:"));
      expect(threads).toHaveLength(20);
      expect(threads[0]).toBe("thread:plans/t-24.mdx"); // newest first
      expect(folds.slice(0, 2)).toEqual(["family:plans/alpha", "plans/p-1.mdx"]);
    });

    test("turning the mode off still removes it", () => {
      const on = toggleFold(["plans/p-1.mdx"], GROUP_FAMILIES_TOGGLE_KEY);
      expect(isFoldOpen(on, GROUP_FAMILIES_TOGGLE_KEY)).toBe(true);
      const off = toggleFold(on, GROUP_FAMILIES_TOGGLE_KEY);
      expect(isFoldOpen(off, GROUP_FAMILIES_TOGGLE_KEY)).toBe(false);
      expect(off).toEqual(["plans/p-1.mdx"]);
    });
  });
});

describe("groups (families and months) — fix round 2", () => {
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const groupsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "group") as Array<Extract<RailEntry, { kind: "group" }>>;

  describe("a group toggle flips the RENDERED state, whichever spellings the store holds", () => {
    const dated = (day: string) =>
      page({ relPath: `archive/${day}-topic.mdx`, title: `Page ${day}` });
    const aug = dated("2026-08-28");
    const sept = dated("2026-09-11");
    /** August alone is the newest month that renders, so it DEFAULTS OPEN. */
    const alone = [aug];
    /** With September on screen August is an ordinary row, defaulting closed. */
    const withSept = [sept, aug];

    const archiveRail = (pages: WikiListing[], openFolds: string[]) =>
      buildRail({
        filtered: pages,
        facetOnly: pages,
        filters: { ...INERT, folder: "archive" },
        pins: [],
        groups: railGroups(pages, { folder: "archive", sort: "updated", projects: {} }),
        openFolds,
      });
    const augRow = (pages: WikiListing[], store: string[]) =>
      groupsOf(archiveRail(pages, store)).find((g) => g.group.label === "2026-08")!;

    // The store is built by `toggleFold` calls ALONE — never hand-written — because
    // what the bug turns on is exactly what a sequence of clicks leaves behind.
    const clicker = () => {
      let store: string[] = [];
      return {
        click: (pages: WikiListing[]): void => {
          store = toggleFold(store, augRow(pages, store).toggleKey);
        },
        folded: (pages: WikiListing[]): boolean | undefined => augRow(pages, store).folded,
        store: () => store,
      };
    };

    test("closed first, as the default-open row: every later click still moves it", () => {
      const s = clicker();
      expect(s.folded(alone)).toBe(false);
      s.click(alone);
      expect(s.folded(alone)).toBe(true);

      // September arrives: same stored state, read through the plain spelling.
      expect(s.folded(withSept)).toBe(true);
      s.click(withSept);
      expect(s.folded(withSept)).toBe(false);

      // September filtered away: August is the default-open row again, and its
      // chip offers `closed:` once more. This is the click that did nothing.
      expect(s.folded(alone)).toBe(false);
      s.click(alone);
      expect(s.folded(alone)).toBe(true);
    });

    test("opened first, as an ordinary row: the mirror sequence moves on every click too", () => {
      const s = clicker();
      expect(s.folded(withSept)).toBe(true);
      s.click(withSept);
      expect(s.folded(withSept)).toBe(false);

      expect(s.folded(alone)).toBe(false);
      s.click(alone);
      expect(s.folded(alone)).toBe(true);

      // Back to an ordinary row, carrying a `closed:` key its chip cannot write.
      expect(s.folded(withSept)).toBe(true);
      s.click(withSept);
      expect(s.folded(withSept)).toBe(false);
    });

    test("a click leaves ONE spelling of the group's key, never both", () => {
      const s = clicker();
      s.click(alone); // writes `closed:month:2026-08`
      expect(s.store()).toEqual(["closed:month:2026-08"]);
      s.click(withSept); // the plain spelling replaces it
      expect(s.store()).toEqual(["month:2026-08"]);
      s.click(alone); // …and back, still one entry
      expect(s.store()).toEqual(["closed:month:2026-08"]);
    });
  });

  describe("a group is forced open only while NEITHER the open page nor its holder is lifted", () => {
    const shipped = [1, 2, 3].map((i) =>
      page({ relPath: `plans/fam-two-${i}.mdx`, title: `Fam ${i}`, plan_status: "shipped" }),
    );
    const retired = page({
      relPath: "plans/fam-two-old.mdx",
      title: "Retired",
      plan_status: "superseded",
      parent: "plans/fam-two-1.mdx",
      pairedBy: "superseded",
    });
    const listing = [...shipped, retired];
    const railOf = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
      buildRail({
        filtered: listing,
        facetOnly: listing,
        filters: INERT,
        pins: [],
        groups: railGroups(listing, { folder: "", sort: "updated", projects: {} }),
        ...over,
      });

    test("the open page is a PINNED superseded child: stored state, live chip", () => {
      const m = railOf({
        openRelPath: "plans/fam-two-old.mdx",
        pins: ["plans/fam-two-old.mdx"],
      });
      // The reader can see the page: it is a row in Pinned, one section up.
      expect(
        rowsOf(m)
          .filter((r) => r.page.relPath === "plans/fam-two-old.mdx")
          .map((r) => r.section),
      ).toEqual(["pinned"]);
      const g = groupsOf(m)[0]!;
      expect(g.forcedOpen).toBeUndefined();
      expect(g.folded).toBe(true);
    });

    test("…un-pinned, the same open child still forces its SUCCESSOR's family open", () => {
      const m = railOf({ openRelPath: "plans/fam-two-old.mdx" });
      const g = groupsOf(m)[0]!;
      expect(g.forcedOpen).toBe(true);
      expect(g.folded).toBe(false);
    });
  });
});

// ── Series in the rail ────────────────────────────────────────────────────
// What `buildRail` does with an authored series: where the block sits, what
// outranks what, and the two counts (`shown`, the census) that must agree with
// the rows on screen.

describe("buildRail — series", () => {
  const plan = (rel: string, over: Partial<WikiListing> = {}) =>
    page({ relPath: rel, series: "alpha", ...over });

  const A = plan("plans/a.mdx", { seriesLabel: "Alpha work", plan_status: "in-flight", status_date: "2026-09-01" });
  const B = plan("plans/b.mdx", { plan_status: "shipped", status_date: "2026-05-01" });
  const C = plan("blogs/c.mdx", { status_date: "2026-03-01" });
  const LOOSE = page({ relPath: "plans/loose.mdx" });
  const ALL = [A, B, C, LOOSE];

  const build = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({
      filtered: ALL,
      facetOnly: ALL,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(ALL),
      ...over,
    });

  const headers = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label);
  const rows = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const groupsOf = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "group") as Array<Extract<RailEntry, { kind: "group" }>>;
  const ghosts = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "ghost") as Array<Extract<RailEntry, { kind: "ghost" }>>;

  test("the block is its OWN section, above the remainder", () => {
    const m = build();
    expect(headers(m.entries)).toEqual(["Earlier work", "Other pages"]);
    expect(groupsOf(m.entries)).toHaveLength(1);
    expect(groupsOf(m.entries)[0]!.group.label).toBe("Alpha work");
    // Closed by default, so the three members are not rows and the loner is.
    expect(rows(m.entries).map((r) => r.page.relPath)).toEqual(["plans/loose.mdx"]);
  });

  test("a CLOSED series lowers `shown` by exactly its members", () => {
    expect(build().shown).toBe(1);
    expect(build({ openFolds: ["series:alpha"] }).shown).toBe(4);
  });

  test("…and each member is counted ONCE, in the series", () => {
    const m = build({ openFolds: ["series:alpha"] });
    const rel = rows(m.entries).map((r) => r.page.relPath);
    expect(rel).toHaveLength(new Set(rel).size);
    expect(rel.filter((r) => r === "plans/a.mdx")).toHaveLength(1);
    expect(m.shown).toBe(rel.length);
  });

  test("an open series emits its members as member rows, newest first", () => {
    const m = build({ openFolds: ["series:alpha"] });
    const members = rows(m.entries).filter((r) => r.section === "series");
    expect(members.map((r) => r.page.relPath)).toEqual([
      "plans/a.mdx",
      "plans/b.mdx",
      "blogs/c.mdx",
    ]);
    expect(members[0]!.member).toEqual({ label: "Alpha work", kind: "series" });
  });

  test("the newest PLAN carries `latest`, wherever it renders", () => {
    const m = build({ openFolds: ["series:alpha"] });
    expect(rows(m.entries).filter((r) => r.latest).map((r) => r.page.relPath)).toEqual([
      "plans/a.mdx",
    ]);
    // …including from Pinned, which is where a pinned newest plan really is.
    const pinned = build({ pins: ["plans/a.mdx"], openFolds: ["series:alpha"] });
    const row = rows(pinned.entries).find((r) => r.page.relPath === "plans/a.mdx")!;
    expect(row.section).toBe("pinned");
    expect(row.latest).toBe(true);
  });

  const act = (p: WikiListing, score: number): ActivityRow => ({
    page: p,
    kind: "changed",
    why: "changed today",
    ageMs: 100 - score,
    score,
  });
  const mores = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "more") as Array<Extract<RailEntry, { kind: "more" }>>;
  /** Every non-header entry as one comparable token, in render order. */
  const shape = (entries: RailEntry[]) =>
    entries
      .filter((e) => e.kind !== "header")
      .map((e) =>
        e.kind === "group"
          ? `${e.section}:[${e.group.label}]`
          : e.kind === "more"
            ? `${e.section}:+${e.hidden}`
            : `${e.section}:${(e as { page: WikiListing }).page.relPath}`,
      );

  test("a ranked member moves the WHOLE series into Activity, at its best member's slot", () => {
    const m = build({ activity: [act(B, 9), act(LOOSE, 8)] });
    // No `Series` block: the one series is drawn in Activity, and LOOSE was the
    // only remainder row.
    expect(headers(m.entries)).toEqual(["Activity"]);
    expect(shape(m.entries)).toEqual([
      "activity:[Alpha work]",
      "activity:plans/b.mdx",
      "activity:+2",
      "activity:plans/loose.mdx",
    ]);
  });

  test("…and below a loose page that outranks it", () => {
    const m = build({ activity: [act(LOOSE, 9), act(C, 8)] });
    expect(shape(m.entries)).toEqual([
      "activity:plans/loose.mdx",
      "activity:[Alpha work]",
      "activity:blogs/c.mdx",
      "activity:+2",
    ]);
  });

  test("a CLOSED series peeks its ranked members in RANK order, and `+N more` counts the rest", () => {
    const m = build({ activity: [act(C, 9), act(A, 8)] });
    expect(shape(m.entries)).toEqual([
      "activity:[Alpha work]",
      "activity:blogs/c.mdx",
      "activity:plans/a.mdx",
      "activity:+1",
      "all:plans/loose.mdx",
    ]);
    const peek = rows(m.entries).filter((r) => r.section === "activity");
    expect(peek.every((r) => r.member?.kind === "series")).toBe(true);
    // The date cell of a peek row is the Activity signal that ranked it.
    expect(peek[0]!.activity?.why).toBe("changed today");
    // Peek rows are pages on screen; the `+N more` row and the group row are not.
    expect(m.shown).toBe(3); // c, a, loose
    expect(mores(m.entries)[0]!.toggleKey).toBe("series:alpha");
    expect(groupsOf(m.entries)[0]!.folded).toBe(true);
  });

  test("a CULLED member of a series Activity moved is no row, no `+N more` count and no roll-up member there", () => {
    const X = plan("plans/x.mdx", { plan_status: "in-flight", status_date: "2026-08-01", culled: true });
    const all = [A, B, C, X, LOOSE];
    const base = { filtered: all, facetOnly: all, seriesGroups: groupSeries(all), activity: [act(A, 9)] };

    const closed = build(base);
    expect(shape(closed.entries)).toEqual(["activity:[Alpha work]", "activity:plans/a.mdx", "activity:+2", "all:plans/loose.mdx"]);
    expect(groupsOf(closed.entries)[0]!.members.map((m) => m.relPath)).not.toContain("plans/x.mdx");

    const open = build({ ...base, openFolds: ["series:alpha"] });
    expect(rows(open.entries).map((r) => r.page.relPath)).not.toContain("plans/x.mdx");
    expect(groupsOf(open.entries)[0]!.members.map((m) => m.relPath).sort()).toEqual(
      ["blogs/c.mdx", "plans/a.mdx", "plans/b.mdx"],
    );

    // Control: in the Series BLOCK (nothing ranked) the census keeps the culled member.
    const block = build({ ...base, activity: [], openFolds: ["series:alpha"] });
    expect(rows(block.entries).map((r) => r.page.relPath)).toContain("plans/x.mdx");
  });

  test("in ACTIVITY a PINNED culled member is no ghost row; a pinned live member still is", () => {
    const X = plan("plans/x.mdx", { plan_status: "in-flight", status_date: "2026-08-01", culled: true });
    const all = [A, B, C, X, LOOSE];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(A, 9)],
      pins: ["plans/x.mdx", "plans/b.mdx"],
      openFolds: ["series:alpha"],
    });
    const activityGhosts = ghosts(m.entries).filter((g) => g.section === "activity").map((g) => g.page.relPath);
    expect(activityGhosts).toEqual(["plans/b.mdx"]);
    expect(groupsOf(m.entries).find((g) => g.section === "activity")!.ghosts!.map((p) => p.relPath)).toEqual([
      "plans/b.mdx",
    ]);
  });

  test("in ACTIVITY a CULLED superseded child is not in the roll-up; a live one is", () => {
    const OLD = plan("plans/a-old.mdx", { parent: "plans/a.mdx", pairedBy: "superseded", status_date: "2026-02-01", culled: true });
    const OLD2 = plan("plans/a-older.mdx", { parent: "plans/a.mdx", pairedBy: "superseded", status_date: "2026-01-01" });
    const all = [A, B, C, OLD, OLD2, LOOSE];
    const m = build({ filtered: all, facetOnly: all, seriesGroups: groupSeries(all), activity: [act(A, 9)] });
    const g = groupsOf(m.entries).find((e) => e.section === "activity")!;
    expect(g.superseded.map((p) => p.relPath)).toEqual(["plans/a-older.mdx"]);
    // Control: the Series block's roll-up keeps both.
    const block = build({ filtered: all, facetOnly: all, seriesGroups: groupSeries(all), activity: [] });
    expect(groupsOf(block.entries)[0]!.superseded.map((p) => p.relPath).sort()).toEqual([
      "plans/a-old.mdx",
      "plans/a-older.mdx",
    ]);
  });

  test("the `N of M shown` census in ACTIVITY still counts a culled member (a census of the work, not of the rows)", () => {
    const X = plan("plans/x.mdx", { plan_status: "in-flight", status_date: "2026-08-01", culled: true });
    const all = [A, B, C, X, LOOSE];
    // A facet hides B: 3 of the 4 members are in this render, X among them.
    const filtered = all.filter((p) => p !== B);
    const m = build({ filtered, facetOnly: filtered, seriesGroups: groupSeries(filtered, all), activity: [act(A, 9)] });
    expect(groupsOf(m.entries).find((e) => e.section === "activity")!.census).toEqual({ shown: 3, total: 4 });
  });

  test("the peek stops at SERIES_PEEK_MAX", () => {
    const D = plan("plans/d.mdx", { status_date: "2026-01-01" });
    const all = [A, B, C, D, LOOSE];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(D, 9), act(C, 8), act(B, 7), act(A, 6)],
    });
    const peek = rows(m.entries).filter((r) => r.section === "activity").map((r) => r.page.relPath);
    expect(peek).toHaveLength(SERIES_PEEK_MAX);
    expect(peek).toEqual(["plans/d.mdx", "blogs/c.mdx", "plans/b.mdx"]);
    expect(mores(m.entries)[0]!.hidden).toBe(1);
  });

  test("D12 — with the work term on, the peek is every member clearing WORK_PEEK_MIN, by that term", () => {
    // B was never ranked; A and C are. With a work term, the members a session
    // WORKED on lead — B included — and C (under the floor) drops out.
    const terms: Record<string, number> = { "plans/a.mdx": 0.8, "plans/b.mdx": 1.3, "blogs/c.mdx": WORK_PEEK_MIN - 0.01 };
    const m = build({ activity: [act(C, 9), act(A, 8)], workTerm: (p) => terms[p.relPath] ?? 0 });
    expect(shape(m.entries)).toEqual([
      "activity:[Alpha work]",
      "activity:plans/b.mdx",
      "activity:plans/a.mdx",
      "activity:+1",
      "all:plans/loose.mdx",
    ]);
    // None clears the floor: today's peek, the ranked members in rank order.
    const none = build({ activity: [act(C, 9), act(A, 8)], workTerm: () => 0.1 });
    expect(shape(none.entries)).toEqual(shape(build({ activity: [act(C, 9), act(A, 8)] }).entries));
  });

  test("D12 — a CULLED member never enters the work peek, whatever its work term", () => {
    // X's term (0.9) clears the 0.7 floor and outranks A's, so only the cull keeps it out.
    const X = plan("plans/x.mdx", { plan_status: "in-flight", status_date: "2026-08-01", culled: true });
    const all = [A, B, C, X, LOOSE];
    const terms: Record<string, number> = { "plans/a.mdx": 0.8, "plans/x.mdx": 0.9 };
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(A, 9)],
      workTerm: (p) => terms[p.relPath] ?? 0,
    });
    const peek = rows(m.entries).filter((r) => r.section === "activity").map((r) => r.page.relPath);
    expect(peek).toEqual(["plans/a.mdx"]);
  });

  test("D12 — the peek floor is 0.7 inclusive: 0.7 and 0.72 peek, 0.69 does not", () => {
    // Literal terms, not WORK_PEEK_MIN: the case pins the tuned value itself.
    // 0.72 is why the floor is not the plan's 0.75 (a real thread's second
    // focus page scored 0.73 and dropped behind `+N more`).
    const terms: Record<string, number> = { "plans/a.mdx": 0.7, "plans/b.mdx": 0.72, "blogs/c.mdx": 0.69 };
    const m = build({ activity: [act(C, 9), act(A, 8)], workTerm: (p) => terms[p.relPath] ?? 0 });
    expect(shape(m.entries)).toEqual([
      "activity:[Alpha work]",
      "activity:plans/b.mdx",
      "activity:plans/a.mdx",
      "activity:+1",
      "all:plans/loose.mdx",
    ]);
  });

  test("D12 — the work peek stops at WORK_PEEK_MAX and never shows a lifted member", () => {
    const extra = Array.from({ length: 7 }, (_, i) => plan(`plans/w${i}.mdx`, { status_date: `2026-03-0${i + 1}` }));
    const all = [A, B, C, ...extra, LOOSE];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(A, 9)],
      pins: ["plans/w0.mdx"],
      workTerm: (p) => (p.relPath.startsWith("plans/w") ? 1 + Number(p.relPath[7]) / 10 : 0),
    });
    const peek = rows(m.entries).filter((r) => r.section === "activity").map((r) => r.page.relPath);
    expect(peek).toHaveLength(WORK_PEEK_MAX);
    // w0 is pinned (lifted), so six clear the floor and the cap takes five.
    expect(peek).toEqual(["plans/w6.mdx", "plans/w5.mdx", "plans/w4.mdx", "plans/w3.mdx", "plans/w2.mdx"]);
  });

  test("expandAll opens a closed series: every member is a row, none behind `+N more`", () => {
    const m = build({ activity: [act(C, 9)], expandAll: true });
    expect(mores(m.entries)).toEqual([]);
    expect(groupsOf(m.entries)[0]!.folded).toBe(false);
    expect(groupsOf(m.entries)[0]!.forcedOpen).toBe(true);
    expect(rows(m.entries).map((r) => r.page.relPath).sort()).toEqual(
      ["blogs/c.mdx", "plans/a.mdx", "plans/b.mdx", "plans/loose.mdx"].sort(),
    );
  });

  test("no `+N more` row when the peek already shows every member", () => {
    const m = build({ activity: [act(A, 9), act(B, 8), act(C, 7)] });
    expect(mores(m.entries)).toEqual([]);
  });

  test("an OPEN series in Activity draws every member newest first, with no `+N more`", () => {
    const m = build({ activity: [act(C, 9)], openFolds: ["series:alpha"] });
    expect(shape(m.entries)).toEqual([
      "activity:[Alpha work]",
      "activity:plans/a.mdx",
      "activity:plans/b.mdx",
      "activity:blogs/c.mdx",
      "all:plans/loose.mdx",
    ]);
    const rs = rows(m.entries);
    expect(rs.find((r) => r.page.relPath === "blogs/c.mdx")!.activity?.kind).toBe("changed");
    expect(rs.find((r) => r.page.relPath === "plans/a.mdx")!.activity).toBeUndefined();
  });

  test("a series nothing ranked stays in its own block below Activity", () => {
    const m = build({ activity: [act(LOOSE, 9)] });
    expect(headers(m.entries)).toEqual(["Activity", "Earlier work"]);
    expect(groupsOf(m.entries)[0]!.section).toBe("series");
    expect(mores(m.entries)).toEqual([]);
  });

  test("two ranked series each take their own slot; the unranked one stays below", () => {
    const X1 = page({ relPath: "plans/x1.mdx", series: "beta", status_date: "2026-08-01" });
    const Y1 = page({ relPath: "plans/y1.mdx", series: "gamma", status_date: "2026-08-01" });
    const all = [A, B, C, X1, Y1, LOOSE];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(X1, 9), act(LOOSE, 8), act(A, 7)],
    });
    expect(headers(m.entries)).toEqual(["Activity", "Earlier work"]);
    expect(groupsOf(m.entries).map((g) => [g.section, g.group.key])).toEqual([
      ["activity", "series:beta"],
      ["activity", "series:alpha"],
      ["series", "series:gamma"],
    ]);
  });

  test("a ranked ATTACHMENT CHILD of a member ranks for its parent and stays under it", () => {
    const child = page({ relPath: "plans/a-diagram.html", parent: "plans/a.mdx", pairedBy: "link" });
    const all = [...ALL, child];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(child, 9), act(LOOSE, 8)],
    });
    // Never a loose Activity row of its own: that orphaned it from the series.
    expect(rows(m.entries).some((r) => r.page.relPath === "plans/a-diagram.html")).toBe(false);
    const parent = rows(m.entries).find((r) => r.page.relPath === "plans/a.mdx")!;
    expect(parent.section).toBe("activity");
    expect(parent.member?.kind).toBe("series");
    expect(parent.children?.map((c) => c.relPath)).toEqual(["plans/a-diagram.html"]);
    expect(parent.folded).toBe(true);
  });

  test("a PINNED member whose attachment child ranked stays under Pinned; the series still moves", () => {
    const child = page({ relPath: "plans/a-diagram.html", parent: "plans/a.mdx", pairedBy: "link" });
    const all = [...ALL, child];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [act(child, 9)],
      pins: ["plans/a.mdx"],
    });
    // The child earned the series its slot; the ★ on A is still the reader's choice.
    expect(rows(m.entries).filter((r) => r.page.relPath === "plans/a.mdx").map((r) => r.section)).toEqual([
      "pinned",
    ]);
    expect(groupsOf(m.entries)[0]!.section).toBe("activity");
    const rel = rows(m.entries).map((r) => r.page.relPath);
    expect(rel).toHaveLength(new Set(rel).size);
    expect(m.shown).toBe(rel.length);
  });

  test("a peek row earned by its CHILD carries the child's Activity signal", () => {
    const child = page({ relPath: "plans/a-diagram.html", parent: "plans/a.mdx", pairedBy: "link" });
    const all = [...ALL, child];
    const m = build({
      filtered: all,
      facetOnly: all,
      seriesGroups: groupSeries(all),
      activity: [{ ...act(child, 9), why: "diagram changed" }],
    });
    const parent = rows(m.entries).find((r) => r.page.relPath === "plans/a.mdx")!;
    expect(parent.activity?.why).toBe("diagram changed");
  });

  test("a ranked member that is also PINNED renders once, in Activity", () => {
    const m = build({ activity: [act(B, 9)], pins: ["plans/b.mdx"] });
    expect(headers(m.entries)).not.toContain("Pinned");
    expect(rows(m.entries).filter((r) => r.page.relPath === "plans/b.mdx").map((r) => r.section)).toEqual([
      "activity",
    ]);
    expect(ghosts(m.entries)).toEqual([]);
  });

  test("an UNRANKED pinned member of a ranked series is under Pinned, and a ghost in the open series", () => {
    const m = build({ activity: [act(A, 9)], pins: ["plans/b.mdx"], openFolds: ["series:alpha"] });
    expect(rows(m.entries).find((r) => r.page.relPath === "plans/b.mdx")!.section).toBe("pinned");
    expect(ghosts(m.entries).map((g) => [g.section, g.page.relPath])).toEqual([["activity", "plans/b.mdx"]]);
    // Closed, the ghost is not drawn, and `+N more` does not count a pinned page.
    const closed = build({ activity: [act(A, 9)], pins: ["plans/b.mdx"] });
    expect(ghosts(closed.entries)).toEqual([]);
    expect(mores(closed.entries)[0]!.hidden).toBe(1);
  });

  test("the open page PEEKED by a closed series does not force it open; an unpeeked one does", () => {
    const peeked = build({ activity: [act(A, 9)], openRelPath: "plans/a.mdx" });
    expect(groupsOf(peeked.entries)[0]!.folded).toBe(true);
    expect(groupsOf(peeked.entries)[0]!.forcedOpen).toBeUndefined();
    const hidden = build({ activity: [act(A, 9)], openRelPath: "blogs/c.mdx" });
    expect(groupsOf(hidden.entries)[0]!.folded).toBe(false);
    expect(groupsOf(hidden.entries)[0]!.forcedOpen).toBe(true);
  });

  test("PINNED outranks the series: a real row above, a GHOST row inside", () => {
    const m = build({ pins: ["plans/b.mdx"], openFolds: ["series:alpha"] });
    expect(rows(m.entries).find((r) => r.page.relPath === "plans/b.mdx")!.section).toBe("pinned");
    expect(ghosts(m.entries).map((g) => g.page.relPath)).toEqual(["plans/b.mdx"]);
    expect(ghosts(m.entries)[0]!.reason).toBe("pinned");
    // A ghost is not a row: `shown` counts the page once, under Pinned.
    expect(m.shown).toBe(4);
    // …and the series body no longer emits it as a member row.
    expect(
      rows(m.entries).filter((r) => r.section === "series").map((r) => r.page.relPath),
    ).toEqual(["plans/a.mdx", "blogs/c.mdx"]);
  });

  test("a series whose every member is pinned still renders, ghosts only", () => {
    const m = build({
      pins: ["plans/a.mdx", "plans/b.mdx", "blogs/c.mdx"],
      openFolds: ["series:alpha"],
    });
    expect(groupsOf(m.entries)).toHaveLength(1);
    expect(groupsOf(m.entries)[0]!.members).toEqual([]);
    expect(groupsOf(m.entries)[0]!.ghosts).toHaveLength(3);
    expect(ghosts(m.entries)).toHaveLength(3);
    expect(m.shown).toBe(4);
  });

  test("a series with no member ON SCREEN draws no row at all", () => {
    const only = [LOOSE];
    const m = buildRail({
      filtered: only,
      facetOnly: only,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(only, ALL),
    });
    expect(groupsOf(m.entries)).toHaveLength(0);
    expect(headers(m.entries)).toEqual([]);
  });

  test("under a facet the row says `N of M shown`", () => {
    const filtered = [A, B, LOOSE];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: { ...INERT, folder: "plans" },
      pins: [],
      seriesGroups: groupSeries(filtered, ALL),
    });
    expect(groupsOf(m.entries)[0]!.census).toEqual({ shown: 2, total: 3 });
  });

  test("…and says nothing when the whole series is on screen", () => {
    expect(groupsOf(build().entries)[0]!.census).toBeUndefined();
  });

  test("a pinned member still counts toward the census", () => {
    const filtered = [A, B, LOOSE];
    const m = buildRail({
      filtered,
      facetOnly: filtered,
      filters: { ...INERT, folder: "plans" },
      pins: ["plans/b.mdx"],
      seriesGroups: groupSeries(filtered, ALL),
    });
    expect(groupsOf(m.entries)[0]!.census).toEqual({ shown: 2, total: 3 });
  });

  test("a QUERY flattens the series like everything else", () => {
    const m = build({ filters: { ...INERT, q: "plan" }, activity: [] });
    expect(groupsOf(m.entries)).toHaveLength(0);
    expect(headers(m.entries)).toEqual([]);
    expect(rows(m.entries).map((r) => r.page.relPath)).toEqual(ALL.map((p) => p.relPath));
    expect(rows(m.entries).some((r) => r.latest)).toBe(false);
  });

  test("the OPEN page's series is forced open, with a chip that cannot toggle", () => {
    const m = build({ openRelPath: "blogs/c.mdx" });
    const g = groupsOf(m.entries)[0]!;
    expect(g.folded).toBe(false);
    expect(g.forcedOpen).toBe(true);
    expect(rows(m.entries).map((r) => r.page.relPath)).toContain("blogs/c.mdx");
  });

  test("…and a series NOT holding the open page keeps its stored state", () => {
    const m = build({ openRelPath: "plans/loose.mdx" });
    expect(groupsOf(m.entries)[0]!.folded).toBe(true);
    expect(groupsOf(m.entries)[0]!.forcedOpen).toBeUndefined();
  });

  test("a series NEVER defaults open — only the newest month does", () => {
    expect(groupsOf(build().entries)[0]!.folded).toBe(true);
    // …so its toggle key is its own spelling, never the `closed:` one.
    expect(groupsOf(build().entries)[0]!.toggleKey).toBe("series:alpha");
  });

  test("a closed series still puts the `Other pages` header over the remainder", () => {
    // It claims no page, so the count of claimed rows alone says nothing.
    const m = build();
    expect(headers(m.entries)).toEqual(["Earlier work", "Other pages"]);
  });

  test("a series member's own attachment child renders inside the body", () => {
    const child = page({
      relPath: "plans/a-prototype.html",
      parent: "plans/a.mdx",
      pairedBy: "suffix",
    });
    const all = [...ALL, child];
    const m = buildRail({
      filtered: all,
      facetOnly: all,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(all),
      openFolds: ["series:alpha", "plans/a.mdx"],
    });
    const rel = rows(m.entries).map((r) => r.page.relPath);
    expect(rel).toContain("plans/a-prototype.html");
    const childRow = rows(m.entries).find((r) => r.page.relPath === "plans/a-prototype.html")!;
    expect(childRow.member).toEqual({ label: "Alpha work", kind: "series" });
    expect(childRow.child?.parent.relPath).toBe("plans/a.mdx");
  });

  test("a superseded member renders under its successor and counts in the census", () => {
    const old = page({
      relPath: "plans/old.mdx",
      series: "alpha",
      plan_status: "superseded",
      parent: "plans/a.mdx",
      pairedBy: "superseded",
    });
    const all = [...ALL, old];
    const m = buildRail({
      filtered: all,
      facetOnly: all,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(all),
      openFolds: ["series:alpha"],
    });
    const g = groupsOf(m.entries)[0]!;
    expect(g.superseded.map((p) => p.relPath)).toEqual(["plans/old.mdx"]);
    expect(groupRollup("series", g.members, g.superseded).label).toBe(
      "1 in-flight · 1 shipped · 1 superseded · 1 blog",
    );
  });

  test("a series member never also lands in a FAMILY row", () => {
    // The caller subtracts before computing families; this pins the rail's own
    // second line of defence for a caller that hands in a stale groups array.
    const fam = [
      page({ relPath: "notes/beta-flow-1.mdx", series: "alpha" }),
      page({ relPath: "notes/beta-flow-2.mdx" }),
      page({ relPath: "notes/beta-flow-3.mdx" }),
    ];
    const series = groupSeries(fam);
    const m = buildRail({
      filtered: fam,
      facetOnly: fam,
      filters: INERT,
      pins: [],
      seriesGroups: series,
      // Deliberately NOT subtracted — the stale-input case.
      groups: railGroups(fam, { folder: "", sort: "title", projects: {} }),
      openFolds: ["series:alpha", "family:notes/beta-flow"],
    });
    const rel = rows(m.entries).map((r) => r.page.relPath);
    expect(rel.filter((r) => r === "notes/beta-flow-1.mdx")).toHaveLength(1);
    expect(rows(m.entries).find((r) => r.page.relPath === "notes/beta-flow-1.mdx")!.section).toBe(
      "series",
    );
  });
});

// ── Series, fix round 1 ───────────────────────────────────────────────────

describe("buildRail — series, fix round 1", () => {
  const plan = (rel: string, over: Partial<WikiListing> = {}) =>
    page({ relPath: rel, series: "alpha", ...over });
  const groupsOf = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "group") as Array<Extract<RailEntry, { kind: "group" }>>;
  const rows = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;

  test("two case-variant keys are ONE row: every member once, `shown` intact", () => {
    const pages = [
      plan("plans/a.mdx", {
        series: "Alpha",
        seriesLabel: "Alpha work",
        plan_status: "in-flight",
        status_date: "2026-09-01",
      }),
      plan("plans/b.mdx", { series: "alpha", plan_status: "shipped", status_date: "2026-05-01" }),
      page({ relPath: "plans/loose.mdx" }),
    ];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(pages),
      openFolds: ["series:alpha"],
    });
    const groups = groupsOf(m.entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.group.label).toBe("Alpha work");
    const rel = rows(m.entries).map((r) => r.page.relPath);
    // Every page exactly once, and the count agrees with the rows on screen.
    expect(rel.slice().sort()).toEqual(["plans/a.mdx", "plans/b.mdx", "plans/loose.mdx"]);
    expect(rel).toHaveLength(new Set(rel).size);
    expect(m.shown).toBe(3);
  });

  test("a superseded child under a PINNED member still counts in the census", () => {
    const keep = plan("plans/keep.mdx", { plan_status: "in-flight", status_date: "2026-09-01" });
    const old = plan("plans/old.mdx", {
      parent: "plans/keep.mdx",
      pairedBy: "superseded",
      plan_status: "superseded",
      status_date: "2026-01-01",
    });
    const pages = [keep, old, page({ relPath: "plans/loose.mdx" })];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: ["plans/keep.mdx"],
      seriesGroups: groupSeries(pages),
      // The series fold AND the pinned member's own attachment fold, so the
      // retired child really is painted — under its successor, in `Pinned`.
      openFolds: ["series:alpha", "plans/keep.mdx"],
    });
    expect(rows(m.entries).map((r) => r.page.relPath)).toContain("plans/old.mdx");
    const g = groupsOf(m.entries)[0]!;
    // Nothing is hidden, so the row must not say a facet took a page…
    expect(g.census).toBeUndefined();
    // …and the roll-up must keep the `1 superseded` it is counted under.
    expect(g.superseded.map((c) => c.relPath)).toEqual(["plans/old.mdx"]);
  });

  test("GHOST rows render AFTER every member row, never interleaved by date", () => {
    // The pinned member is the NEWEST, so a date-ordered interleave would put
    // its ghost first — which is what makes this an assertion about ORDER.
    const newest = plan("plans/newest.mdx", { plan_status: "in-flight", status_date: "2026-09-01" });
    const mid = plan("plans/mid.mdx", { plan_status: "shipped", status_date: "2026-05-01" });
    const oldest = plan("blogs/oldest.mdx", { status_date: "2026-01-01" });
    const pages = [newest, mid, oldest];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: ["plans/newest.mdx"],
      seriesGroups: groupSeries(pages),
      openFolds: ["series:alpha"],
    });
    const body = m.entries
      .filter((e) => e.kind !== "header" && e.kind !== "shelf" && e.kind !== "shelf-label" && (e as { section: string }).section === "series")
      .map((e) =>
        e.kind === "ghost" ? "ghost:" + e.page.relPath : e.kind === "row" ? "row:" + e.page.relPath : "group",
      );
    expect(body).toEqual([
      "group",
      "row:plans/mid.mdx",
      "row:blogs/oldest.mdx",
      "ghost:plans/newest.mdx",
    ]);
  });

  test("a series holding the open page is NOT forced open while that page is pinned", () => {
    const a = plan("plans/a.mdx", { plan_status: "in-flight", status_date: "2026-09-01" });
    const b = plan("plans/b.mdx", { plan_status: "shipped", status_date: "2026-05-01" });
    const pages = [a, b];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: ["plans/a.mdx"],
      seriesGroups: groupSeries(pages),
      openRelPath: "plans/a.mdx",
      openFolds: [],
    });
    const g = groupsOf(m.entries)[0]!;
    // The open page is already on screen one section up, so the fold keeps the
    // reader's own stored state (closed) and its chip stays a live toggle.
    expect(g.forcedOpen).toBeUndefined();
    expect(g.folded).toBe(true);
    // …while the same page NOT pinned does force it open.
    const forced = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(pages),
      openRelPath: "plans/a.mdx",
      openFolds: [],
    });
    expect(groupsOf(forced.entries)[0]!.forcedOpen).toBe(true);
    expect(groupsOf(forced.entries)[0]!.folded).toBe(false);
  });
});

/**
 * Activity rolls an attachment child up into its parent (`rankActivity`), so
 * the rail draws ONE row per family: the parent, with the child folded under its
 * chip — closed by default — and a dot on the chip when what is folded is newer
 * than the page. Driven through the REAL ranking, since that is the seam.
 */
describe("buildRail — Activity rolls children up into their parent", () => {
  const NOW = Date.UTC(2026, 8, 12, 12, 0, 0);
  const DAY = 86_400_000;
  const dated = (relPath: string, createdDaysAgo: number, over: Partial<WikiListing> = {}) =>
    page({ relPath, title: relPath, gitCreatedMs: NOW - createdDaysAgo * DAY, gitTouchedMs: NOW - createdDaysAgo * DAY, ...over });
  const parent = dated("plans/pr.mdx", 60, { title: "PR review", type: "archive" });
  const embed = dated("plans/pr-belop.html", 3, { title: "Beløp", type: "explainer", parent: "plans/pr.mdx", pairedBy: "link" });
  const other = dated("plans/other.mdx", 5, { title: "Other" });
  const all = [parent, embed, other];
  const rowsOf = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const rail = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({
      filtered: all,
      facetOnly: all,
      filters: INERT,
      pins: [],
      activity: rankActivity(all, { ...DEFAULT_ACTIVITY_WEIGHTS, rows: 6 }, NOW),
      ...over,
    });

  test("the explainer folds under its parent's CLOSED chip instead of ranking as its own row", () => {
    const rs = rowsOf(rail());
    const act = rs.filter((r) => r.section === "activity").map((r) => r.page.relPath);
    expect(act).toEqual(["plans/pr.mdx", "plans/other.mdx"]);
    expect(rs.some((r) => r.page.relPath === "plans/pr-belop.html")).toBe(false);
    const p = rs.find((r) => r.page.relPath === "plans/pr.mdx")!;
    expect(p.children?.map((c) => c.relPath)).toEqual(["plans/pr-belop.html"]);
    expect(p.folded).toBe(true);
    // The row's date and hover are the child's: it is what earned the slot.
    expect(p.activity?.via?.relPath).toBe("plans/pr-belop.html");
    expect(p.activity?.ageMs).toBe(3 * DAY);
    expect(p.activity?.why).toContain('explainer "Beløp"');
  });

  test("the chip is flagged NEWER while closed, and not once the reader opened it", () => {
    expect(rowsOf(rail()).find((r) => r.page.relPath === "plans/pr.mdx")!.childNewer).toBe(true);
    const opened = rowsOf(rail({ openFolds: [normalizeFoldKey("plans/pr.mdx")] }));
    const p = opened.find((r) => r.page.relPath === "plans/pr.mdx")!;
    expect(p.folded).toBe(false);
    expect(p.childNewer).toBeUndefined();
    // Open, the child is drawn UNDER its parent, not lifted.
    const c = opened.find((r) => r.page.relPath === "plans/pr-belop.html")!;
    expect(c.section).toBe("activity");
    expect(c.lifted).toBeUndefined();
  });

  test("a PINNED child still lifts into Pinned, and the chip no longer counts or flags it", () => {
    // An OLDER sibling keeps the chip on screen, so the flag is judged on what
    // the chip really holds rather than vanishing with the chip.
    const older = dated("plans/pr-old.html", 80, { parent: "plans/pr.mdx", pairedBy: "link", type: "explainer" });
    const pages = [...all, older];
    const rs = rowsOf(
      rail({
        filtered: pages,
        facetOnly: pages,
        pins: ["plans/pr-belop.html"],
        activity: rankActivity(pages, DEFAULT_ACTIVITY_WEIGHTS, NOW),
      }),
    );
    expect(rs.filter((r) => r.page.relPath === "plans/pr-belop.html").map((r) => r.section)).toEqual(["pinned"]);
    const p = rs.find((r) => r.page.relPath === "plans/pr.mdx")!;
    expect(p.section).toBe("activity");
    expect(p.children?.map((c) => c.relPath)).toEqual(["plans/pr-old.html"]);
    expect(p.folded).toBe(true);
    expect(p.childNewer).toBeUndefined();
  });

  test("a series member whose OWN score cleared the floor stays in Activity when pinned, even if its child outscored it", () => {
    const a = dated("plans/a.mdx", 4, { series: "alpha" });
    const b = dated("plans/b.mdx", 70, { series: "alpha" });
    const kid = dated("plans/a-diagram.html", 1, { parent: "plans/a.mdx", pairedBy: "link", type: "explainer" });
    const pages = [a, b, kid];
    const activity = rankActivity(pages, DEFAULT_ACTIVITY_WEIGHTS, NOW);
    expect(activity[0]!.via?.relPath).toBe("plans/a-diagram.html");
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: ["plans/a.mdx"],
      seriesGroups: groupSeries(pages),
      activity,
    });
    expect(rowsOf(m).filter((r) => r.page.relPath === "plans/a.mdx").map((r) => r.section)).toEqual(["activity"]);
  });

  test("a closed series PEEK row carries the newer-child flag on its chip", () => {
    const a = dated("plans/a.mdx", 60, { series: "alpha" });
    const b = dated("plans/b.mdx", 70, { series: "alpha" });
    const kid = dated("plans/a-diagram.html", 2, { parent: "plans/a.mdx", pairedBy: "link", type: "explainer" });
    const pages = [a, b, kid];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: [],
      seriesGroups: groupSeries(pages),
      activity: rankActivity(pages, DEFAULT_ACTIVITY_WEIGHTS, NOW),
    });
    const peek = rowsOf(m).find((r) => r.page.relPath === "plans/a.mdx")!;
    expect(peek.section).toBe("activity");
    expect(peek.folded).toBe(true);
    expect(peek.childNewer).toBe(true);
  });

  test("a series member ranked only THROUGH its child is not self-ranked: its pin keeps it under Pinned", () => {
    const a = dated("plans/a.mdx", 60, { series: "alpha" });
    const b = dated("plans/b.mdx", 70, { series: "alpha" });
    const kid = dated("plans/a-diagram.html", 2, { parent: "plans/a.mdx", pairedBy: "link", type: "explainer" });
    const pages = [a, b, kid];
    const m = buildRail({
      filtered: pages,
      facetOnly: pages,
      filters: INERT,
      pins: ["plans/a.mdx"],
      seriesGroups: groupSeries(pages),
      activity: rankActivity(pages, DEFAULT_ACTIVITY_WEIGHTS, NOW),
    });
    expect(rowsOf(m).filter((r) => r.page.relPath === "plans/a.mdx").map((r) => r.section)).toEqual(["pinned"]);
  });
});

/**
 * Rule 3 now pairs an embed in a DESCENDANT folder, so a child can sit in a
 * different folder from its parent. Every grouping that reads folders, walked:
 * the child must render exactly once, or not at all only where a facet hides it.
 */
describe("buildRail — a child in a subfolder of its parent", () => {
  const NOW = Date.UTC(2026, 8, 12, 12, 0, 0);
  const DAY = 86_400_000;
  const at = (relPath: string, days: number, over: Partial<WikiListing> = {}) =>
    page({ relPath, title: relPath, gitCreatedMs: NOW - days * DAY, gitTouchedMs: NOW - days * DAY, ...over });
  const count = (m: ReturnType<typeof buildRail>, rel: string) =>
    m.entries.filter((e) => e.kind === "row" && e.page.relPath === rel).length;
  const build = (pages: WikiListing[], over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: pages, facetOnly: pages, filters: INERT, pins: [], ...over });

  // A ROOT parent, so the child is in another top-level folder (`pr`) — the one
  // shape where the folder facet splits the pair.
  const rootParent = at("pr.mdx", 3);
  const rootChild = at("pr/arkitektur.html", 2, { type: "explainer", parent: "pr.mdx", pairedBy: "link" });
  // An ARCHIVE parent, so month grouping is in play.
  const arcParent = at("archive/2026-09-30-review.mdx", 3);
  const arcChild = at("archive/2026-09-30-review/diff.html", 2, {
    type: "explainer",
    parent: "archive/2026-09-30-review.mdx",
    pairedBy: "link",
  });
  const all = [rootParent, rootChild, arcParent, arcChild, at("archive/2026-08-01-old.mdx", 40)];

  test("no facet: each child folds under its parent once, across families and Activity", () => {
    const groups = railGroups(all, { folder: "", sort: "updated", projects: {} });
    const m = build(all, { groups, activity: rankActivity(all, DEFAULT_ACTIVITY_WEIGHTS, NOW) });
    expect(count(m, "pr/arkitektur.html")).toBe(0);
    expect(count(m, "archive/2026-09-30-review/diff.html")).toBe(0);
    expect(count(m, "pr.mdx")).toBe(1);
    const opened = build(all, {
      groups,
      openFolds: [normalizeFoldKey("pr.mdx"), normalizeFoldKey("archive/2026-09-30-review.mdx")],
    });
    expect(count(opened, "pr/arkitektur.html")).toBe(1);
    expect(count(opened, "archive/2026-09-30-review/diff.html")).toBe(1);
  });

  test("folder facet on the parent's folder hides the child with it; on the child's folder it is a plain row", () => {
    const root = filterPages(all, { ...INERT, folder: "/" });
    expect(root.map((p) => p.relPath)).toEqual(["pr.mdx"]);
    const mRoot = build(root);
    expect(count(mRoot, "pr.mdx")).toBe(1);
    expect(mRoot.entries.find((e) => e.kind === "row" && e.page.relPath === "pr.mdx")!).not.toHaveProperty("children");

    const sub = filterPages(all, { ...INERT, folder: "pr" });
    const mSub = build(sub);
    expect(count(mSub, "pr/arkitektur.html")).toBe(1);
    expect(mSub.shown).toBe(1);
  });

  test("month grouping (folder=archive): the subfolder child is in no month and folds under its parent once", () => {
    const arc = filterPages(all, { ...INERT, folder: "archive" });
    const groups = railGroups(arc, { folder: "archive", sort: "updated", projects: {}, now: NOW });
    for (const g of groups) expect(g.members.some((p) => p.relPath.endsWith("diff.html"))).toBe(false);
    const open = build(arc, {
      groups,
      expandAll: true,
    });
    expect(count(open, "archive/2026-09-30-review/diff.html")).toBe(1);
    expect(count(open, "archive/2026-09-30-review.mdx")).toBe(1);
    expect(open.shown).toBe(arc.length);
  });
});

test("parseRelatedOrder lives beside relatedOrderKey: an unknown stored order is the default", async () => {
  const { parseRelatedOrder } = await import("./wiki-recents.ts");
  expect(parseRelatedOrder("newest")).toBe("newest");
  for (const raw of [null, undefined, "", "oldest", "NEWEST"]) expect(parseRelatedOrder(raw)).toBe("strongest");
});

// ── Work threads in the rail (plan `muninn-wiki-work-threads`, PR 5) ───────
// The cards themselves are decided by `openThreadCards` (`wiki-rail-input.ts`,
// tested there); here they are handed in, and what is pinned is what `buildRail`
// does with them: the section's place, the lift (D13), its ghost reason, the
// pin precedence, the forced-open exception and the one-row invariant.

describe("buildRail — work threads", () => {
  const A = page({ relPath: "plans/a.mdx", series: "alpha", seriesLabel: "Alpha work", plan_status: "in-flight", status_date: "2026-09-01" });
  const B = page({ relPath: "plans/b.mdx", series: "alpha", plan_status: "shipped", status_date: "2026-05-01" });
  const C = page({ relPath: "plans/c.mdx" });
  const D = page({ relPath: "plans/d.mdx" });
  const HUB = page({ relPath: "concepts/hub.md", backlinkCount: 40 });
  const ALL = [A, B, C, D, HUB];

  const card = (key: string, focus: WikiListing[], over: Partial<RailThreadCard> = {}): RailThreadCard => ({
    key,
    foldKey: `thread:${key}`,
    toggleKey: `thread:${key}`,
    name: key,
    open: true,
    pinned: false,
    pinAnchor: key,
    focus,
    created: [],
    touched: [],
    sessions: [],
    movesYou: 0,
    score: 1,
    ...over,
  });
  const act = (p: WikiListing, score: number): ActivityRow => ({ page: p, kind: "changed", score, why: "changed", ageMs: 0 });
  const build = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: ALL, facetOnly: ALL, filters: INERT, pins: [], seriesGroups: groupSeries(ALL), ...over });
  const headers = (entries: RailEntry[]) =>
    entries.filter((e) => e.kind === "header").map((e) => (e as { label: string }).label);
  const rows = (entries: RailEntry[]) => entries.filter((e) => e.kind === "row") as Array<Extract<RailEntry, { kind: "row" }>>;
  const sectionOf = (entries: RailEntry[], rel: string) => rows(entries).filter((r) => r.page.relPath === rel).map((r) => r.section);
  const ghosts = (entries: RailEntry[]) => entries.filter((e) => e.kind === "ghost") as Array<Extract<RailEntry, { kind: "ghost" }>>;
  const seriesGroup = (entries: RailEntry[]) =>
    entries.find((e) => e.kind === "group" && e.group.kind === "series") as Extract<RailEntry, { kind: "group" }>;

  test("the section sits ABOVE Activity: header, then one entry per card, an open card's rows and touched line", () => {
    const m = build({
      activity: [act(D, 2)],
      threads: [
        card("plans/c.mdx", [C, A], { touched: [HUB], created: ["plans/c.mdx"] }),
        card("plans/hub-thread", [HUB], { open: false }),
      ],
    });
    expect(headers(m.entries).slice(0, 2)).toEqual(["Work threads", "Activity"]);
    expect(m.entries.slice(0, 6).map((e) => e.kind)).toEqual(["header", "thread", "row", "row", "touched", "thread"]);
    const cardRows = rows(m.entries).filter((r) => r.section === "threads");
    expect(cardRows.map((r) => [r.page.relPath, r.thread?.name, r.created ?? false])).toEqual([
      ["plans/c.mdx", "plans/c.mdx", true],
      ["plans/a.mdx", "plans/c.mdx", false],
    ]);
    // A closed card draws its header alone; the touched line is links, not rows.
    const touched = m.entries.find((e) => e.kind === "touched") as Extract<RailEntry, { kind: "touched" }>;
    expect(touched.pages.map((p) => p.relPath)).toEqual(["concepts/hub.md"]);
  });

  test("a page in an OPEN card leaves Activity and renders once, in the card (D13)", () => {
    const m = build({ activity: [act(C, 3), act(D, 2)], threads: [card("plans/c.mdx", [C])] });
    expect(sectionOf(m.entries, "plans/c.mdx")).toEqual(["threads"]);
    expect(sectionOf(m.entries, "plans/d.mdx")).toEqual(["activity"]);
    const distinct = new Set(rows(m.entries).map((r) => r.page.relPath));
    expect(m.shown).toBe(distinct.size);
  });

  test("a CLOSED card lifts nothing: its page stays where Activity put it", () => {
    const m = build({ activity: [act(C, 3)], threads: [card("plans/c.mdx", [C], { open: false })] });
    expect(sectionOf(m.entries, "plans/c.mdx")).toEqual(["activity"]);
    expect(m.entries.filter((e) => e.kind === "touched")).toEqual([]);
  });

  test("a series member in an open card is a ghost in its open series, reading 'thread'; a pinned one still reads 'pinned'", () => {
    const m = build({ threads: [card("plans/a.mdx", [A])], pins: ["plans/b.mdx"], openFolds: ["series:alpha"] });
    expect(sectionOf(m.entries, "plans/a.mdx")).toEqual(["threads"]);
    expect(sectionOf(m.entries, "plans/b.mdx")).toEqual(["pinned"]);
    expect(ghosts(m.entries).map((g) => [g.page.relPath, g.reason])).toEqual([
      ["plans/a.mdx", "thread"],
      ["plans/b.mdx", "pinned"],
    ]);
    // The roll-up still counts both: the census is of the work.
    expect(seriesGroup(m.entries).ghosts!.map((p) => p.relPath)).toEqual(["plans/a.mdx", "plans/b.mdx"]);
  });

  test("a CLOSED series carries its ghosts' reasons on the group entry (the replay reads them, D20)", () => {
    const m = build({ threads: [card("plans/a.mdx", [A])], pins: ["plans/b.mdx"] });
    const g = seriesGroup(m.entries);
    expect(g.folded).toBe(true);
    expect(ghosts(m.entries)).toEqual([]);
    expect(g.ghosts!.map((p, i) => [p.relPath, g.ghostReasons![i]])).toEqual([
      ["plans/a.mdx", "thread"],
      ["plans/b.mdx", "pinned"],
    ]);
  });

  test("no threads: a pinned member's series carries no ghostReasons (D11, the model is main's)", () => {
    const m = build({ pins: ["plans/b.mdx"] });
    expect(seriesGroup(m.entries).ghosts!.map((p) => p.relPath)).toEqual(["plans/b.mdx"]);
    expect(seriesGroup(m.entries)).not.toHaveProperty("ghostReasons");
  });

  test("a PINNED page in an open card renders in the card, not under Pinned (the card claims first)", () => {
    const m = build({ threads: [card("plans/c.mdx", [C])], pins: ["plans/c.mdx"] });
    expect(sectionOf(m.entries, "plans/c.mdx")).toEqual(["threads"]);
    expect(headers(m.entries)).not.toContain("Pinned");
    expect(rows(m.entries).find((r) => r.page.relPath === "plans/c.mdx")!.pinned).toBe(true);
  });

  test("the open page in an OPEN card does not force its series open; in a closed card it does", () => {
    const lifted = build({ threads: [card("plans/a.mdx", [A])], openRelPath: "plans/a.mdx" });
    expect(seriesGroup(lifted.entries).folded).toBe(true);
    expect(seriesGroup(lifted.entries).forcedOpen).toBeUndefined();
    const closed = build({ threads: [card("plans/a.mdx", [A], { open: false })], openRelPath: "plans/a.mdx" });
    expect(seriesGroup(closed.entries).folded).toBe(false);
    expect(seriesGroup(closed.entries).forcedOpen).toBe(true);
  });

  test("a hub focused by two threads renders once, in its owning card; the other lists it as touched", () => {
    // The server gives a hub's focus row to ONE thread (D16) and the others list
    // it as touched — that shape, open both.
    const m = build({
      threads: [card("plans/c.mdx", [C, HUB]), card("plans/d.mdx", [D], { touched: [HUB] })],
    });
    expect(sectionOf(m.entries, "concepts/hub.md")).toEqual(["threads"]);
    const owner = m.entries.findIndex((e) => e.kind === "thread" && e.card.key === "plans/c.mdx");
    const other = m.entries.findIndex((e) => e.kind === "thread" && e.card.key === "plans/d.mdx");
    const hubAt = m.entries.findIndex((e) => e.kind === "row" && e.page.relPath === "concepts/hub.md");
    expect(owner < hubAt && hubAt < other).toBe(true);
    const touched = m.entries.filter((e) => e.kind === "touched") as Array<Extract<RailEntry, { kind: "touched" }>>;
    expect(touched.map((t) => [t.foldKey, t.pages.map((p) => p.relPath)])).toEqual([["thread:plans/d.mdx", ["concepts/hub.md"]]]);
    // A payload that broke D16 (the hub a focus page of both) still draws it once, in the first.
    const broken = build({ threads: [card("plans/c.mdx", [HUB]), card("plans/d.mdx", [HUB, D])] });
    expect(sectionOf(broken.entries, "concepts/hub.md")).toEqual(["threads"]);
    expect(rows(broken.entries).filter((r) => r.thread?.name === "plans/d.mdx").map((r) => r.page.relPath)).toEqual(["plans/d.mdx"]);
  });

  test("a card header counts the rows it holds: drawn when open, what opening it would draw when closed", () => {
    const pages = (m: ReturnType<typeof build>) =>
      (m.entries.filter((e) => e.kind === "thread") as Array<Extract<RailEntry, { kind: "thread" }>>).map((e) => [e.card.key, e.pages]);
    expect(pages(build({ threads: [card("plans/c.mdx", [C, A]), card("plans/d.mdx", [D, B], { open: false })] }))).toEqual([
      ["plans/c.mdx", 2],
      ["plans/d.mdx", 2],
    ]);
    // A page an earlier OPEN card holds is drawn there, so neither the later
    // open card nor a closed one counts it.
    expect(
      pages(build({ threads: [card("plans/c.mdx", [HUB]), card("plans/d.mdx", [HUB, D]), card("plans/a.mdx", [HUB, A], { open: false })] })),
    ).toEqual([
      ["plans/c.mdx", 1],
      ["plans/d.mdx", 1],
      ["plans/a.mdx", 1],
    ]);
    // A closed card ABOVE the open card that holds a page counts it: opening
    // it would draw it there, the first card winning (what a click draws).
    const above = [card("plans/a.mdx", [HUB, A], { open: false }), card("plans/c.mdx", [HUB, C])];
    expect(pages(build({ threads: above }))).toEqual([
      ["plans/a.mdx", 2],
      ["plans/c.mdx", 2],
    ]);
    expect(pages(build({ threads: [{ ...above[0]!, open: true }, above[1]!] }))).toEqual([
      ["plans/a.mdx", 2],
      ["plans/c.mdx", 1],
    ]);
    // "Above" is literal: an open card BELOW a closed one does not take its
    // pages from the count (a payload breaking D16, the only way to share one).
    expect(
      pages(build({ threads: [card("plans/c.mdx", [C]), card("plans/a.mdx", [A, D], { open: false }), card("plans/d.mdx", [D])] })),
    ).toEqual([
      ["plans/c.mdx", 1],
      ["plans/a.mdx", 2],
      ["plans/d.mdx", 1],
    ]);
    // A page listed twice in one card is one page.
    expect(pages(build({ threads: [card("plans/a.mdx", [A, A, D], { open: false })] }))).toEqual([["plans/a.mdx", 2]]);
    // A page off the facets is not a row either.
    const facet = [C, D];
    expect(pages(build({ filtered: facet, facetOnly: facet, seriesGroups: groupSeries(facet), threads: [card("plans/c.mdx", [C, A], { open: false })] }))).toEqual([
      ["plans/c.mdx", 1],
    ]);
  });

  test("the count is FOCUS pages: an open card's expanded attachments are not counted, and a closed card counts a page another card draws only as a child", () => {
    const XP = page({ relPath: "plans/x.mdx" });
    const XC = page({ relPath: "plans/x.html", parent: "plans/x.mdx", pairedBy: "stem" });
    const fam = [XP, XC, D];
    const at = (threads: RailThreadCard[]) => {
      const m = build({ filtered: fam, facetOnly: fam, seriesGroups: groupSeries(fam), openFolds: [normalizeFoldKey("plans/x.mdx")], threads });
      const heads = m.entries.filter((e) => e.kind === "thread") as Array<Extract<RailEntry, { kind: "thread" }>>;
      return heads.map((e) => [e.card.key, e.pages, rows(m.entries).filter((r) => r.section === "threads" && r.thread?.name === e.card.name).length]);
    };
    // P's row draws its attachment under it: two rows, one focus page.
    expect(at([card("p", [XP])])).toEqual([["p", 1, 1]]);
    // Q's focus page XC is P's expanded child; opening Q lifts it out of P.
    expect(at([card("p", [XP]), card("q", [XC, D], { open: false })])).toEqual([
      ["p", 1, 1],
      ["q", 2, 0],
    ]);
    expect(at([card("p", [XP]), card("q", [XC, D])])).toEqual([
      ["p", 1, 1],
      ["q", 2, 2],
    ]);
  });

  test("a query renders no section, whatever cards are handed in", () => {
    const q = { ...INERT, q: "plans" };
    const m = build({ filters: q, threads: [card("plans/c.mdx", [C])] });
    expect(m.entries.some((e) => e.section === "threads")).toBe(false);
  });

  test("no cards ⇒ the rail is today's (D11)", () => {
    const base = build({ activity: [act(C, 3)] });
    expect(build({ activity: [act(C, 3)], threads: [] })).toEqual(base);
  });

  test("the pin key and its parse", () => {
    expect(threadPinKey("melosys")).toBe("muninn.wiki.threadPin.v1:melosys");
    expect(parseThreadPin("  Plans/A.mdx ")).toBe("plans/a.mdx");
    expect(parseThreadPin("")).toBeNull();
    expect(parseThreadPin(null)).toBeNull();
    expect(threadFoldKey("Plans/A.mdx")).toBe("thread:plans/a.mdx");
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
    test(id, () => expect(threadPinStep(from, t)).toEqual(want));
  }

  test("S1/S2 settle: storage holds the value only when the write took", () => {
    expect(threadPinSettle(st(Y, X), Y, true)).toEqual(st(Y, Y));
    expect(threadPinSettle(st(Y, X), Y, false)).toEqual(st(Y, X));
    expect(threadPinSettle(st(null, X), null, true)).toEqual(st(null, null));
  });

  test("K1 the storage key filter: this wiki's pin key, and null (a clear())", () => {
    expect(storageEventTouchesThreadPin(threadPinKey("mimir"), "mimir")).toBe(true);
    expect(storageEventTouchesThreadPin(null, "mimir")).toBe(true);
    expect(storageEventTouchesThreadPin(threadPinKey("melosys"), "mimir")).toBe(false);
    expect(storageEventTouchesThreadPin(pinsKey("mimir"), "mimir")).toBe(false);
  });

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

// ── «Earlier work» (plan muninn-wiki-rail-earlier-work, D2–D5) ────────────
describe("buildRail — the «Earlier work» shelf", () => {
  const NOW = Date.UTC(2026, 11, 5, 12);
  const day = (daysAgo: number) => localDay(new Date(NOW - daysAgo * 86_400_000));
  const DONE1 = page({ relPath: "plans/done1.mdx", series: "done", seriesLabel: "Done work", plan_status: "shipped", status_date: day(40) });
  const DONE2 = page({ relPath: "blogs/done2.mdx", series: "done", status_date: day(35) });
  const OPEN1 = page({ relPath: "plans/open1.mdx", series: "open", seriesLabel: "Open work", plan_status: "blocked", status_date: day(50), status_note: "Waits on NAV. Then more." });
  const PARK1 = page({ relPath: "plans/park1.mdx", series: "park", seriesLabel: "Parked work", plan_status: "proposed", status_date: day(90) });
  const OLD1 = page({ relPath: "archive/old1.mdx", series: "old", seriesLabel: "Old work", status_date: day(120) });
  const LOOSE = page({ relPath: "notes/loose.mdx" });
  const ALL = [DONE1, DONE2, OPEN1, PARK1, OLD1, LOOSE];
  const SERIES = groupSeries(ALL, ALL, NOW);

  const build = (over: Partial<Parameters<typeof buildRail>[0]> = {}) =>
    buildRail({ filtered: ALL, facetOnly: ALL, filters: INERT, pins: [], seriesGroups: SERIES, ...over });
  const shelfOf = (m: ReturnType<typeof build>) => m.entries.find((e) => e.kind === "shelf") as Extract<RailEntry, { kind: "shelf" }>;
  const shape = (m: ReturnType<typeof build>) =>
    m.entries
      .filter((e) => e.section === "series")
      .map((e) =>
        e.kind === "header" ? "H:" + e.label
        : e.kind === "shelf" ? `shelf:${e.series}/${e.openEnds}${e.folded ? " closed" : ""}`
        : e.kind === "shelf-label" ? `${e.level}:${e.label}${e.count !== undefined ? " " + e.count : ""}`
        : e.kind === "group" ? `${e.shelf?.paint}:${e.group.label}`
        : e.kind === "row" ? "row:" + e.page.relPath
        : e.kind,
      );

  test("All (and no lens): one shelf, open ends first as headings, finished compact, each part in handed-in order", () => {
    for (const lens of [undefined, "all"] as const) {
      expect(shape(build(lens ? { lens } : {}))).toEqual([
        "H:Earlier work",
        "shelf:4/1",
        "sub:Open ends 1",
        "heading:Open work",
        "sub:Finished 3",
        "compact:Done work",
        "compact:Parked work",
        "compact:Old work",
      ]);
    }
  });

  test("Overview: the shelf is one closed row, and no series page falls through to Other pages", () => {
    const m = build({ lens: "overview" });
    expect(shape(m)).toEqual(["H:Earlier work", "shelf:4/1 closed"]);
    expect(m.entries.filter((e) => e.kind === "row").map((e) => (e as { page: WikiListing }).page.relPath)).toEqual(["notes/loose.mdx"]);
    expect(m.shown).toBe(1);
  });

  test("one stored key holds the choice for both lenses (the toggle offers the spelling that flips each lens' default)", () => {
    expect(shelfOf(build({ lens: "all" })).toggleKey).toBe(closedFoldKey(SECTION_EARLIER_FOLD_KEY));
    expect(shelfOf(build({ lens: "overview" })).toggleKey).toBe(SECTION_EARLIER_FOLD_KEY);
    // Closed in All ⇒ closed in Overview too.
    const closed = toggleFold([], closedFoldKey(SECTION_EARLIER_FOLD_KEY));
    expect(shelfOf(build({ lens: "all", openFolds: closed })).folded).toBe(true);
    expect(shelfOf(build({ lens: "overview", openFolds: closed })).folded).toBe(true);
    // Opened in Overview ⇒ open in All, and a click there closes it everywhere.
    const opened = toggleFold([], SECTION_EARLIER_FOLD_KEY);
    expect(shelfOf(build({ lens: "overview", openFolds: opened })).folded).toBe(false);
    expect(shelfOf(build({ lens: "all", openFolds: opened })).folded).toBe(false);
    const again = toggleFold(opened, closedFoldKey(SECTION_EARLIER_FOLD_KEY));
    expect(shelfOf(build({ lens: "overview", openFolds: again })).folded).toBe(true);
  });

  test("a toggle BACK to the lens' own default is still stored, so the other lens follows it (review of #936)", () => {
    const at = (lens: "overview" | "all", folds: string[]) => shelfOf(build({ lens, openFolds: folds }));
    // Overview: open, then close again — All must read closed.
    let folds = toggleFold([], at("overview", []).toggleKey);
    expect(at("overview", folds).folded).toBe(false);
    folds = toggleFold(folds, at("overview", folds).toggleKey);
    expect(at("overview", folds).folded).toBe(true);
    expect(at("all", folds).folded).toBe(true);
    // All: close, then open again — Overview must read open.
    folds = toggleFold([], at("all", []).toggleKey);
    expect(at("all", folds).folded).toBe(true);
    folds = toggleFold(folds, at("all", folds).toggleKey);
    expect(at("all", folds).folded).toBe(false);
    expect(at("overview", folds).folded).toBe(false);
  });

  test("the shelf's stored choice outlives FOLDS_MAX later fold toggles (verify of #936 fix round 1)", () => {
    let folds = toggleFold([], shelfOf(build({ lens: "all" })).toggleKey);
    expect(shelfOf(build({ lens: "all", openFolds: folds })).folded).toBe(true);
    for (let i = 0; i < FOLDS_MAX + 5; i++) folds = toggleFold(folds, `series:s${i}`);
    expect(folds.filter((k) => isShelfFoldKey(k))).toEqual([closedFoldKey(SECTION_EARLIER_FOLD_KEY)]);
    expect(shelfOf(build({ lens: "all", openFolds: folds })).folded).toBe(true);
    expect(shelfOf(build({ lens: "overview", openFolds: folds })).folded).toBe(true);
  });

  test("…in its OPEN spelling too (an Overview click), not only the closed one", () => {
    let folds = toggleFold([], shelfOf(build({ lens: "overview" })).toggleKey);
    expect(folds.filter((k) => isShelfFoldKey(k))).toEqual([SECTION_EARLIER_FOLD_KEY]);
    for (let i = 0; i < FOLDS_MAX + 5; i++) folds = toggleFold(folds, `series:s${i}`);
    expect(folds.filter((k) => isShelfFoldKey(k))).toEqual([SECTION_EARLIER_FOLD_KEY]);
    expect(shelfOf(build({ lens: "overview", openFolds: folds })).folded).toBe(false);
  });

  test("forced open, with a control that says so: the open page in a shelf series, or a Jira filter", () => {
    const onPage = build({ lens: "overview", openRelPath: "archive/old1.mdx" });
    expect(shelfOf(onPage)).toMatchObject({ folded: false, forcedOpen: true });
    const old = onPage.entries.find((e) => e.kind === "group" && e.group.label === "Old work") as Extract<RailEntry, { kind: "group" }>;
    expect(old).toMatchObject({ folded: false, forcedOpen: true });
    expect(onPage.entries.some((e) => e.kind === "row" && e.page.relPath === "archive/old1.mdx")).toBe(true);
    // Stored closed loses to the forced page.
    expect(shelfOf(build({ lens: "all", openRelPath: "archive/old1.mdx", openFolds: [closedFoldKey(SECTION_EARLIER_FOLD_KEY)] })).forcedOpen).toBe(true);
    expect(shelfOf(build({ lens: "overview", expandAll: true })).forcedOpen).toBe(true);
    // A page outside the shelf forces nothing.
    expect(shelfOf(build({ lens: "overview", openRelPath: "notes/loose.mdx" })).forcedOpen).toBeUndefined();
  });

  test("✋ makes an open end only where the rail shows ✋", () => {
    const moved = ALL.map((p) => (p === DONE2 ? { ...p, movesYou: 2 } : p));
    const series = groupSeries(moved, moved, NOW);
    const at = (movesPersonal: boolean) => shape(buildRail({ filtered: moved, facetOnly: moved, filters: INERT, pins: [], seriesGroups: series, movesPersonal }));
    expect(at(true)).toContain("heading:Done work");
    expect(at(true)[1]).toBe("shelf:4/2");
    expect(at(false)).toContain("compact:Done work");
  });

  test("month labels between finished series, from the order's own dates; none without them", () => {
    const seriesDates = seriesOrderDates(SERIES, { sort: "worked", now: NOW })!;
    const s = shape(build({ seriesDates }));
    const month = (d: number) => "month:" + day(d).slice(0, 7);
    expect(s.slice(s.indexOf("sub:Finished 3"))).toEqual(
      [
        "sub:Finished 3",
        month(40),
        "compact:Done work",
        ...(month(90) !== month(40) ? [month(90)] : []),
        "compact:Parked work",
        ...(month(120) !== month(90) ? [month(120)] : []),
        "compact:Old work",
      ],
    );
    expect(shelfOf(build({ seriesDates })).dateMs).toBe(Math.max(...seriesDates.values()));
    expect(shape(build()).some((x) => x.startsWith("month:"))).toBe(false);
  });

  test("two finished series in one month share ONE month label", () => {
    const TWIN = page({ relPath: "archive/twin.mdx", series: "twin", seriesLabel: "Twin work", status_date: day(41) });
    const all = [...ALL, TWIN];
    // Ordered as `railInputFor` orders them: by the dates the labels read.
    const series = orderSeriesGroups(groupSeries(all, all, NOW), { sort: "worked", now: NOW });
    const seriesDates = seriesOrderDates(series, { sort: "worked", now: NOW })!;
    const s = shape(buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: [], seriesGroups: series, seriesDates }));
    expect(day(40).slice(0, 7)).toBe(day(41).slice(0, 7));
    expect(s.filter((x) => x === "month:" + day(40).slice(0, 7))).toHaveLength(1);
  });

  test("an UNDATED finished series gets its own «no date» label, not the previous month's (review of #936)", () => {
    const UNDATED = page({ relPath: "archive/undated.mdx", series: "undated", seriesLabel: "Undated work", plan_status: "shipped" });
    const all = [DONE1, UNDATED];
    const series = orderSeriesGroups(groupSeries(all, all, NOW), { sort: "worked", now: NOW });
    const seriesDates = seriesOrderDates(series, { sort: "worked", now: NOW })!;
    expect(seriesDates.get("series:undated")).toBe(0);
    const s = shape(buildRail({ filtered: all, facetOnly: all, filters: INERT, pins: [], seriesGroups: series, seriesDates }));
    expect(s.slice(s.indexOf("sub:Finished 2"))).toEqual([
      "sub:Finished 2",
      "month:" + day(40).slice(0, 7),
      "compact:Done work",
      "month:none",
      "compact:Undated work",
    ]);
  });

  test("an open series draws its members under its line; the shelf counts no row", () => {
    const m = build({ openFolds: ["series:old"] });
    expect(shape(m)).toContain("row:archive/old1.mdx");
    expect(m.shown).toBe(2);
  });

  test("a series Activity ranked stays in Activity (D9) and leaves the shelf", () => {
    const act: ActivityRow = { page: OPEN1, kind: "changed", why: "changed today", ageMs: 1, score: 9 };
    const m = build({ activity: [act] });
    expect(shelfOf(m).series).toBe(3);
    expect(shelfOf(m).openEnds).toBe(0);
    expect(m.entries.find((e) => e.kind === "group" && e.group.label === "Open work")!.section).toBe("activity");
  });

  test("no series to draw: no header, no shelf", () => {
    const m = build({ filtered: [LOOSE], facetOnly: [LOOSE] });
    expect(m.entries.some((e) => e.kind === "shelf" || (e.kind === "header" && e.label === "Earlier work"))).toBe(false);
  });
});

describe("buildRail — a series inside its effort (plan muninn-wiki-rail-earlier-work, D8 as amended by D10)", () => {
  const NOW = Date.UTC(2026, 11, 5, 12);
  const day = (daysAgo: number) => localDay(new Date(NOW - daysAgo * 86_400_000));
  const HOUR = 3_600_000;
  const effort = (id: string): RailEffort => ({ id, name: `Effort ${id}`, state: "active", oneLine: "", needs: [], roles: new Map() });
  const E = { prod: effort("prod"), rev: effort("rev"), meth: effort("meth"), x: effort("x"), y: effort("y") };
  /** `n` pages of series `key`, the first `inEffort.length` of them in those efforts (in order). */
  const seriesPages = (key: string, label: string, n: number, inEffort: RailEffort[] = []) =>
    Array.from({ length: n }, (_, i) => ({
      page: page({ relPath: `plans/${key}-${i + 1}.mdx`, series: key, seriesLabel: label, plan_status: "shipped", status_date: day(30 + i) }),
      effort: inEffort[i],
    }));
  /**
   * The real caller's order: the effort map, one Activity row per effort page
   * (so every fold forms), and series grouped over the pages OUTSIDE the folds
   * (`outsideEfforts` in wiki-rail-input.ts), with `allPages` for `g.total`.
   */
  const world = (spec: { page: WikiListing; effort?: RailEffort }[], over: Partial<Parameters<typeof buildRail>[0]> = {}, extra: WikiListing[] = []) => {
    const all = [...spec.map((x) => x.page), ...extra];
    const efforts = new Map<string, RailEffort>();
    for (const x of spec) if (x.effort) efforts.set(x.page.relPath, x.effort);
    const activity: ActivityRow[] = spec
      .filter((x) => x.effort)
      .map((x, i) => ({ page: x.page, kind: "changed" as const, score: 10 - i, why: "changed", ageMs: (i + 1) * HOUR }));
    const filtered = (over.filtered as WikiListing[] | undefined) ?? all;
    const outside = filtered.filter((p) => !efforts.has(p.relPath));
    return buildRail({
      filtered, facetOnly: filtered, filters: INERT, pins: [], lens: "all",
      activity, efforts, seriesGroups: groupSeries(outside, all, NOW),
      ...over,
    });
  };
  type Group = Extract<RailEntry, { kind: "group" }>;
  const shelfLabels = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e): e is Group => e.kind === "group" && e.section === "series").map((e) => e.group.label);
  const inEffort = (m: ReturnType<typeof buildRail>) =>
    m.entries.filter((e): e is Group => e.kind === "group" && !!e.inEffort).map((e) => `${e.inEffort!.id}:${e.group.label}`);
  const expectOneRowPerPage = (m: ReturnType<typeof buildRail>) => {
    const rels = m.entries.filter((e) => e.kind === "row").map((e) => (e as { page: WikiListing }).page.relPath);
    expect(new Set(rels).size).toBe(rels.length);
  };

  test("the cut-off is one fold's share of g.total, and 40% exactly moves", () => {
    expect(SERIES_HOST_MIN_PCT).toBe(40);
    // 6 of 15 is 40% exactly.
    const at40 = world(seriesPages("fag", "Fag RAG", 15, Array(6).fill(E.prod)));
    expect(inEffort(at40)).toEqual(["prod:Fag RAG"]);
    expect(shelfLabels(at40)).toEqual([]);
    expect(at40.entries.some((e) => e.kind === "shelf")).toBe(false);
    // 5 of 15 (33%) stays on the shelf, with the line naming the fold.
    const below = world(seriesPages("fag", "Fag RAG", 15, Array(5).fill(E.prod)));
    expect(inEffort(below)).toEqual([]);
    expect(shelfLabels(below)).toEqual(["Fag RAG"]);
    const g = below.entries.find((e): e is Group => e.kind === "group" && e.section === "series")!;
    expect(g.census).toEqual({ shown: 10, total: 15, elsewhere: [{ name: "Effort prod", n: 5 }] });
    expect(seriesCensusText(g.census)).toBe("5 pages in Effort prod");
  });

  test("D10: the sum over sibling folds does not count — 3 + 2 of 10 stays, and the line names both folds, most first", () => {
    const m = world(seriesPages("ship", "Shipping pipeline", 10, [E.meth, E.rev, E.rev, E.meth, E.rev]));
    expect(inEffort(m)).toEqual([]);
    expect(shelfLabels(m)).toEqual(["Shipping pipeline"]);
    const g = m.entries.find((e): e is Group => e.kind === "group" && e.section === "series")!;
    expect(g.census!.elsewhere).toEqual([{ name: "Effort rev", n: 3 }, { name: "Effort meth", n: 2 }]);
    expect(seriesCensusText(g.census)).toBe("3 pages in Effort rev, 2 in Effort meth");
    expectOneRowPerPage(m);
  });

  test("a tie goes to the fold drawn first", () => {
    // x's page ranks first (activity order follows the spec), so x draws first.
    // 2 of 5: x and y each hold 2 (40%), and x's page ranks first.
    const m = world(seriesPages("tie", "Tie", 5, [E.x, E.y, E.x, E.y]));
    expect(inEffort(m)).toEqual(["x:Tie"]);
    const order = m.entries.filter((e) => e.kind === "effort").map((e) => (e as { effort: RailEffort }).effort.id);
    expect(order).toEqual(["x", "y"]);
  });

  test("at the fold's foot: after its rows and «+N more», before its ghosts; closed by default, nothing on the shelf", () => {
    // 12 pages, 7 in prod, one pinned. In Overview the fold draws 3 rows and
    // «+3 more», then the series, then the ghost; in All 6 rows.
    const spec = seriesPages("fag", "Fag RAG", 12, Array(7).fill(E.prod));
    const shape = (lens: "overview" | "all") =>
      world(spec, { pins: ["plans/fag-7.mdx"], lens }).entries
        .filter((e) => e.section === "activity" && e.kind !== "header")
        .map((e) => (e.kind === "group" ? "series" : e.kind));
    expect(shape("overview")).toEqual(["effort", "row", "row", "row", "more", "series", "ghost"]);
    expect(shape("all")).toEqual(["effort", "row", "row", "row", "row", "row", "row", "series", "ghost"]);
    const m = world(spec, { pins: ["plans/fag-7.mdx"] });
    const g = m.entries.find((e): e is Group => e.kind === "group" && !!e.inEffort)!;
    expect(g).toMatchObject({ folded: true, foldKey: "series:fag", toggleKey: "series:fag", section: "activity" });
    expect(g.members.length).toBe(5);
    expect(m.entries.some((e) => e.section === "series")).toBe(false);
    // Closed, its members are held, never drawn in the remainder (the pin is under Pinned).
    expect(m.entries.filter((e) => e.kind === "row" && e.section !== "activity").map((e) => e.section)).toEqual(["pinned"]);
    expectOneRowPerPage(m);
  });

  test("open (the series' own stored key, so a series open on the shelf stays open), its members are nested rows, culled ones kept", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    spec[4]!.page = { ...spec[4]!.page, culled: true };
    const m = world(spec, { openFolds: ["series:fag"] });
    const g = m.entries.find((e): e is Group => e.kind === "group" && !!e.inEffort)!;
    expect(g.folded).toBe(false);
    const i = m.entries.indexOf(g);
    const rows = m.entries.slice(i + 1).filter((e) => e.kind === "row") as Extract<RailEntry, { kind: "row" }>[];
    expect(rows.map((r) => r.page.relPath)).toEqual(["plans/fag-3.mdx", "plans/fag-4.mdx", "plans/fag-5.mdx"]);
    expect(rows.every((r) => r.nested && r.member?.kind === "series" && r.section === "activity")).toBe(true);
    expectOneRowPerPage(m);
  });

  test("the host fold closed: the series goes with it, and stays off the shelf", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const m = world(spec, { openFolds: [closedFoldKey("effort:prod")] });
    expect(m.entries.find((e) => e.kind === "effort")).toMatchObject({ folded: true });
    expect(inEffort(m)).toEqual([]);
    expect(m.entries.some((e) => e.section === "series")).toBe(false);
    expect(m.entries.filter((e) => e.kind === "row").length).toBe(0);
  });

  test("the open page in a moved series forces its host fold and the series open", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const m = world(spec, { openRelPath: "plans/fag-5.mdx", openFolds: [closedFoldKey("effort:prod")] });
    expect(m.entries.find((e) => e.kind === "effort")).toMatchObject({ folded: false, forcedOpen: true });
    expect(m.entries.find((e): e is Group => e.kind === "group" && !!e.inEffort)).toMatchObject({ folded: false, forcedOpen: true });
    expect(m.entries.some((e) => e.kind === "row" && e.page.relPath === "plans/fag-5.mdx")).toBe(true);
  });

  test("D9: a series Activity ranked stays in Activity; the line on the shelf counts only folds that form", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const ranked = buildRail({
      filtered: spec.map((x) => x.page), facetOnly: spec.map((x) => x.page), filters: INERT, pins: [], lens: "all",
      activity: [
        { page: spec[0]!.page, kind: "changed", score: 9, why: "changed", ageMs: HOUR },
        { page: spec[3]!.page, kind: "changed", score: 8, why: "changed", ageMs: 2 * HOUR },
      ],
      efforts: new Map([[spec[0]!.page.relPath, E.prod], [spec[1]!.page.relPath, E.prod]]),
      seriesGroups: groupSeries(spec.slice(2).map((x) => x.page), spec.map((x) => x.page), NOW),
    });
    expect(inEffort(ranked)).toEqual([]);
    expect(ranked.entries.some((e) => e.kind === "group" && e.section === "activity" && !e.inEffort && e.group.label === "Fag RAG")).toBe(true);
  });

  test("a facet hiding part of the series: the folds, then «N not shown»", () => {
    const spec = seriesPages("ship", "Shipping pipeline", 10, [E.rev, E.rev, E.rev]);
    const hidden = spec[9]!.page;
    const filtered = spec.map((x) => x.page).filter((p) => p !== hidden);
    const m = world(spec, { filtered });
    const g = m.entries.find((e): e is Group => e.kind === "group" && e.section === "series")!;
    expect(g.census).toEqual({ shown: 6, total: 10, elsewhere: [{ name: "Effort rev", n: 3 }] });
    expect(seriesCensusText(g.census)).toBe("3 pages in Effort rev, 1 not shown");
    // Without a fold holding any, the line is today's.
    expect(seriesCensusText({ shown: 6, total: 10 })).toBe("6 of 10 shown");
  });

  test("fix round 1 batch 2: the moved sub-fold's census names the folds too (its hover is no filter warning); a series in Activity keeps «N of M shown» (D9)", () => {
    const moved = world(seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]));
    const g = moved.entries.find((e): e is Group => e.kind === "group" && !!e.inEffort)!;
    expect(g.census).toEqual({ shown: 3, total: 5, elsewhere: [{ name: "Effort prod", n: 2 }] });
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const ranked = buildRail({
      filtered: spec.map((x) => x.page), facetOnly: spec.map((x) => x.page), filters: INERT, pins: [], lens: "all",
      activity: [
        { page: spec[0]!.page, kind: "changed", score: 9, why: "changed", ageMs: HOUR },
        { page: spec[3]!.page, kind: "changed", score: 8, why: "changed", ageMs: 2 * HOUR },
      ],
      efforts: new Map([[spec[0]!.page.relPath, E.prod], [spec[1]!.page.relPath, E.prod]]),
      seriesGroups: groupSeries(spec.slice(2).map((x) => x.page), spec.map((x) => x.page), NOW),
    });
    const act = ranked.entries.find((e): e is Group => e.kind === "group" && e.section === "activity")!;
    expect(act.census).toEqual({ shown: 3, total: 5 });
  });

  test("fix round 1 batch 2: in Overview the moved series' rows are calm like the fold's own (D6); in All they are not", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const nestedRows = (lens: "overview" | "all") =>
      world(spec, { lens, openFolds: ["series:fag"] }).entries.filter(
        (e): e is Extract<RailEntry, { kind: "row" }> => e.kind === "row" && !!e.nested,
      );
    expect(nestedRows("overview").length).toBe(3);
    expect(nestedRows("overview").every((r) => r.calm)).toBe(true);
    expect(nestedRows("all").some((r) => r.calm)).toBe(false);
  });

  test("fix round 1 batch 3: an attachment child carrying the series key is no member, so its fold does not count it", () => {
    // 1 of 5 members in Prod (20%) stays. Counting fag-1's same-stem child
    // too would make it 2 of 5 (40%) and move the series.
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod]);
    const kid = page({ relPath: "plans/fag-1.html", series: "fag", parent: "plans/fag-1.mdx", pairedBy: "stem" });
    const m = world([...spec, { page: kid, effort: E.prod }]);
    expect(inEffort(m)).toEqual([]);
    const g = m.entries.find((e): e is Group => e.kind === "group" && e.section === "series")!;
    expect(g.census).toEqual({ shown: 4, total: 5, elsewhere: [{ name: "Effort prod", n: 1 }] });
  });

  test("effort mode off: no series moves and the census is today's", () => {
    const spec = seriesPages("fag", "Fag RAG", 5, [E.prod, E.prod]);
    const m = world(spec, { efforts: undefined, activity: [], seriesGroups: groupSeries(spec.map((x) => x.page), spec.map((x) => x.page), NOW) });
    expect(inEffort(m)).toEqual([]);
    expect(shelfLabels(m)).toEqual(["Fag RAG"]);
  });
});
