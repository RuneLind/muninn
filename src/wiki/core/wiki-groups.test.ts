/**
 * The family and month rules, as an ENUMERATION of the rule's state space
 * rather than as samples — every clause of the family rule has a case, and the
 * cases that MUST NOT form have one too, because "no family here" is the half a
 * rule this permissive gets wrong.
 *
 * Every name is SYNTHETIC. This is a public repo and a private wiki's file names
 * are a disclosure; the live 18-family table is checked once, in the acceptance
 * run against the real wiki, and recorded in the PR body.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  FAMILY_MAX,
  FAMILY_MIN,
  byWorkedDateDesc,
  bySeriesDateDesc,
  orderSeriesGroups,
  workedDateSignal,
  workedShownDay,
  GROUP_FAMILIES_TOGGLE_KEY,
  NO_STATUS_WORD,
  SERIES_CONTINUE_MAX,
  clipSeriesTitle,
  closedFoldKey,
  defaultOpenGroupKey,
  familyFoldKey,
  groupFamilies,
  groupMonths,
  groupRollup,
  groupSeries,
  isMonthGrouping,
  monthFoldKey,
  newestSeriesPlan,
  orderPagesForGroups,
  railGroups,
  seriesClaimedKeys,
  seriesContinuePlan,
  seriesDateMs,
  seriesDateSignal,
  seriesFoldKey,
  seriesHead,
  seriesMembersOf,
  seriesStripOrder,
  withoutSeriesMembers,
  SERIES_PARKED_DAYS,
  isSeriesOpenEnd,
  seriesOrderDates,
  seriesState,
  seriesStateWord,
} from "./wiki-groups.ts";
import {
  localDay,
  pageDateSignal,
  recencyKeyFor,
  type WikiListing,
} from "./wiki-filter.ts";

function page(over: Partial<WikiListing> & { relPath: string }): WikiListing {
  return {
    name: over.relPath.slice(over.relPath.lastIndexOf("/") + 1).replace(/\.(mdx?|html)$/, ""),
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

/** `n` plain markdown pages in `notes/`, named `<prefix>-<i>`. */
function slate(prefix: string, n: number, over: Partial<WikiListing> = {}): WikiListing[] {
  return Array.from({ length: n }, (_, i) =>
    page({ relPath: `notes/${prefix}-${i + 1}.mdx`, ...over }),
  );
}

const PROJECTS = { acme: 3, "acme-tools": 41 };

const labels = (pages: WikiListing[], projects: Record<string, number> = PROJECTS): string[] =>
  groupFamilies(pages, projects)
    .map((g) => g.label)
    .sort();

/** Three unrelated parents in `notes/`, so a case about the PREFIX threshold is
 *  decided by the prefix rule and not by the folder simply holding too few rows.
 *  Their own stems share no two-segment prefix with each other. */
const FILLER = [
  page({ relPath: "notes/kappa-one.mdx" }),
  page({ relPath: "notes/lambda-two.mdx" }),
  page({ relPath: "notes/sigma-three.mdx" }),
];

describe("groupFamilies — how many members it takes", () => {
  test("three parents on a two-segment prefix is a family", () => {
    expect(labels([...FILLER, ...slate("beta-flow", FAMILY_MIN)])).toEqual(["beta-flow-*"]);
  });

  test("twelve is a family and thirteen is a folder", () => {
    expect(labels(slate("beta-flow", FAMILY_MAX))).toEqual(["beta-flow-*"]);
    expect(labels(slate("beta-flow", FAMILY_MAX + 1))).toEqual([]);
  });
});

describe("groupFamilies — a date is never a family (fix round 1)", () => {
  test("a folder of dated names forms no family", () => {
    // Four pages sharing `2026-07`, which the rule used to mint as an ordinary
    // two-segment prefix: on the live wiki that produced the same label TWICE
    // (two subfolders of one month) and said nothing a date sort does not.
    const dated = ["alpha", "beta", "gamma", "delta"].map((t, i) =>
      page({ relPath: `archive/2026-07-0${i + 1}-${t}.mdx` }),
    );
    expect(labels(dated)).toEqual([]);
    // The DAY shape is excluded too — three pages written on one day.
    const oneDay = ["alpha", "beta", "gamma"].map((t) =>
      page({ relPath: `archive/2026-07-04-${t}.mdx` }),
    );
    expect(labels(oneDay)).toEqual([]);
  });
});

// ── Series ────────────────────────────────────────────────────────────────
// The third grouping layer, and the only AUTHORED one. Its cases are written the
// same way as the family rule's: every clause gets one, and the two knock-on
// effects on the family rule get one each, because "the family dissolved" is a
// consequence this PR accepted rather than a bug it would fix.

/** A series member — `page()` with the `series:` key made mandatory, so a case
 *  that means to write one cannot forget it. */
function member(relPath: string, over: Partial<WikiListing> & { series: string }): WikiListing {
  return page({ relPath, ...over });
}

describe("groupSeries — formation and membership", () => {
  test("pages carrying one key are ONE group, whatever folder they sit in", () => {
    const pages = [
      member("plans/one.mdx", { series: "alpha" }),
      member("blogs/two.mdx", { series: "alpha" }),
      member("archive/three.mdx", { series: "alpha" }),
      page({ relPath: "plans/unrelated.mdx" }),
    ];
    const groups = groupSeries(pages);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe("series");
    expect(groups[0]!.members.map((m) => m.relPath).sort()).toEqual([
      "archive/three.mdx",
      "blogs/two.mdx",
      "plans/one.mdx",
    ]);
  });

  test("the key is compared TRIMMED and case-insensitively — two spellings are one series", () => {
    // Case-folded here because the folds store lower-cases what it compares, so
    // two spellings minted one fold key and lost a series; reporting the two
    // spellings is the wiki linter's job. See `seriesFoldKey`.
    const groups = groupSeries([
      member("plans/one.mdx", { series: "alpha" }),
      member("plans/two.mdx", { series: "Alpha" }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["series:alpha"]);
    expect(groups[0]!.members).toHaveLength(2);
  });

  test("a SUPERSEDED child counts as a member of the series its SUCCESSOR is in", () => {
    const groups = groupSeries([
      member("plans/new.mdx", { series: "alpha" }),
      member("plans/old.mdx", {
        series: "alpha",
        parent: "plans/new.mdx",
        pairedBy: "superseded",
      }),
    ]);
    expect(groups[0]!.members.map((m) => m.relPath)).toEqual(["plans/new.mdx"]);
    expect(groups[0]!.supersededChildren.map((m) => m.relPath)).toEqual(["plans/old.mdx"]);
    expect(groups[0]!.total).toBe(2);
  });

  test("a child of any OTHER pairing rule is an attachment, never a member", () => {
    // `stem`/`suffix`/`link` pair an `.html` twin, which carries no authored
    // frontmatter — so no file on any wiki can actually produce a child of
    // these rules holding a `series:` key. The case is kept anyway: the rule is
    // "membership is decided by the PAIRING, not by the key", and a rule that
    // is only ever exercised by its reachable half is a rule nobody can change
    // safely.
    for (const pairedBy of ["stem", "suffix", "link"] as const) {
      const groups = groupSeries([
        member("plans/one.mdx", { series: "alpha" }),
        member("plans/one-prototype.html", {
          series: "alpha",
          parent: "plans/one.mdx",
          pairedBy,
        }),
      ]);
      expect(groups[0]!.members.map((m) => m.relPath), pairedBy).toEqual(["plans/one.mdx"]);
      expect(groups[0]!.supersededChildren, pairedBy).toEqual([]);
      expect(groups[0]!.total, pairedBy).toBe(1);
    }
  });
});

describe("groupSeries — the head and the newest plan", () => {
  const withLabel = [
    member("blogs/late.mdx", { series: "alpha", seriesLabel: "Alpha work", status_date: "2026-09-20" }),
    member("plans/early.mdx", { series: "alpha", plan_status: "shipped", status_date: "2026-01-01" }),
  ];

  test("no label ⇒ the head is the newest PLAN, by status_date", () => {
    const pages = [
      member("plans/old.mdx", { series: "alpha", plan_status: "shipped", status_date: "2026-01-01" }),
      member("plans/new.mdx", { series: "alpha", plan_status: "in-flight", status_date: "2026-09-01" }),
      member("blogs/newest.mdx", { series: "alpha", status_date: "2026-09-30" }),
    ];
    expect(seriesHead(pages)!.relPath).toBe("plans/new.mdx");
  });

  test("`status_date` BEATS a newer git touch — it is what the plan asserts", () => {
    const pages = [
      member("plans/asserted.mdx", {
        series: "alpha",
        plan_status: "in-flight",
        status_date: "2026-09-01",
        gitTouchedMs: 1,
      }),
      member("plans/typo-fixed.mdx", {
        series: "alpha",
        plan_status: "shipped",
        status_date: "2026-01-01",
        gitTouchedMs: Date.parse("2026-09-30T00:00:00Z"),
      }),
    ];
    expect(newestSeriesPlan(pages)!.relPath).toBe("plans/asserted.mdx");
  });

  test("the NEWEST PLAN is never a blog or an archive page, however new it is", () => {
    const pages = [
      member("blogs/newest.mdx", { series: "alpha", status_date: "2026-09-30" }),
      member("archive/newer.mdx", { series: "alpha", status_date: "2026-09-25" }),
      member("plans/plan.mdx", { series: "alpha", plan_status: "shipped", status_date: "2026-01-01" }),
    ];
    expect(newestSeriesPlan(pages)!.relPath).toBe("plans/plan.mdx");
    expect(groupSeries(pages)[0]!.latestRel).toBe("plans/plan.mdx");
  });
});

describe("groupSeries — the FILTERED set and `N of M`", () => {
  const all = [
    member("plans/one.mdx", { series: "alpha", seriesLabel: "Alpha work" }),
    member("plans/two.mdx", { series: "alpha" }),
    member("blogs/three.mdx", { series: "alpha" }),
  ];

  test("members come from the filtered set, `total` from the whole listing", () => {
    const filtered = all.filter((p) => p.relPath.startsWith("plans/"));
    const g = groupSeries(filtered, all)[0]!;
    expect(g.members.map((m) => m.relPath).sort()).toEqual(["plans/one.mdx", "plans/two.mdx"]);
    expect(g.total).toBe(3);
  });
});

// ── Series, fix round 1 ───────────────────────────────────────────────────
// The four rule defects the review pass found, each as the case that fails
// against the shipped rule.

describe("groupSeries — a key is ONE series however it is spelled (fix round 1)", () => {
  test("case variants and stray whitespace fold into one group, labelled from the head", () => {
    const pages = [
      member("plans/one.mdx", {
        series: "Alpha",
        seriesLabel: "Alpha work",
        plan_status: "in-flight",
        status_date: "2026-09-01",
      }),
      member("plans/two.mdx", { series: "alpha", plan_status: "shipped", status_date: "2026-05-01" }),
      member("blogs/three.mdx", { series: "  ALPHA  ", status_date: "2026-01-01" }),
    ];
    const groups = groupSeries(pages);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.key).toBe("series:alpha");
    expect(groups[0]!.label).toBe("Alpha work");
    expect(groups[0]!.total).toBe(3);
    expect(groups[0]!.members.map((m) => m.relPath).sort()).toEqual([
      "blogs/three.mdx",
      "plans/one.mdx",
      "plans/two.mdx",
    ]);
  });
});

describe("seriesDateMs — one granularity, one tie-break (fix round 1)", () => {
  // Measured on mimir: the chain strip's own `2026-09-17` lost to a sibling's
  // 09:29Z git touch on the same day, so the `▸` named the page git happened to
  // rewrite last. Noon UTC here so the day is the same in every CI timezone.
  // ⚠️ The asserted page is named `z-…` and the touched one `a-…` ON PURPOSE:
  // relPath is the LAST tie-break, so with the names the other way round these
  // cases pass whether or not the rung is consulted at all.
  const asserted = member("plans/z-asserted.mdx", {
    series: "alpha",
    plan_status: "in-flight",
    status_date: "2026-09-17",
  });
  const touchedSameDay = member("plans/a-touched.mdx", {
    series: "alpha",
    plan_status: "in-flight",
    gitTouchedMs: Date.parse("2026-09-17T12:00:00Z"),
  });
  const touchedNextDay = member("plans/a-later.mdx", {
    series: "alpha",
    plan_status: "in-flight",
    gitTouchedMs: Date.parse("2026-09-18T12:00:00Z"),
  });

  test("on the SAME day an asserted status_date beats a git touch", () => {
    expect(newestSeriesPlan([asserted, touchedSameDay])!.relPath).toBe("plans/z-asserted.mdx");
    expect(newestSeriesPlan([touchedSameDay, asserted])!.relPath).toBe("plans/z-asserted.mdx");
  });
});

describe("seriesMembersOf — ONE membership rule for the rail and the header (fix round 1)", () => {
  const all = [
    member("plans/plan.mdx", {
      series: "Prov",
      seriesLabel: "Wiki provenance",
      plan_status: "in-flight",
      status_date: "2026-09-01",
    }),
    // An attachment of the plan that carries the key (and a label) anyway: the
    // header used to count it and read its label, which renamed the strip.
    member("plans/plan-prototype.html", {
      series: "prov",
      seriesLabel: "Prototype",
      parent: "plans/plan.mdx",
      pairedBy: "stem",
    }),
    // A retired plan whose successor IS a member — a real member.
    member("plans/plan-v1.mdx", {
      series: "prov",
      parent: "plans/plan.mdx",
      pairedBy: "superseded",
      plan_status: "superseded",
      status_date: "2026-04-01",
    }),
    member("blogs/explained.mdx", { series: "PROV", status_date: "2026-03-01" }),
    page({ relPath: "plans/unrelated.mdx" }),
  ];

  test("an attachment child is not a member, whatever its frontmatter says", () => {
    const rel = seriesMembersOf(all, "prov").members.map((m) => m.relPath);
    expect(rel).not.toContain("plans/plan-prototype.html");
    expect(rel).toEqual(["plans/plan.mdx", "plans/plan-v1.mdx", "blogs/explained.mdx"]);
  });

  test("…and so its label can never rename the series", () => {
    expect(seriesMembersOf(all, "prov").head!.relPath).toBe("plans/plan.mdx");
    expect(seriesMembersOf(all, "prov").head!.seriesLabel).toBe("Wiki provenance");
  });
});

// ── The WORKED axis ─────────────────────────────────────────────────────────

describe("the worked comparator — ORDER moves, IDENTITY does not", () => {
  const DAY = 86_400_000;
  const NOW = Date.parse("2026-09-22T12:00:00Z");

  test("byWorkedDateDesc orders newest-worked first, then by rung, then relPath", () => {
    const rows = [
      page({ relPath: "a.mdx", workedMs: Date.parse("2026-07-02T10:00:00Z") }),
      page({ relPath: "b.mdx", workedMs: Date.parse("2026-09-21T10:00:00Z") }),
      // Uncovered: the SERIES chain stands in, interleaved with the covered rows.
      page({ relPath: "c.mdx", status_date: "2026-08-01" }),
    ];
    expect([...rows].sort(byWorkedDateDesc).map((p) => p.relPath)).toEqual([
      "b.mdx",
      "c.mdx",
      "a.mdx",
    ]);
    // Same DAY, different rungs: the worked date wins the tie.
    const sameDay = [
      page({ relPath: "z.mdx", status_date: "2026-09-21" }),
      page({ relPath: "y.mdx", workedMs: Date.parse("2026-09-21T23:00:00Z") }),
    ];
    expect([...sameDay].sort(byWorkedDateDesc).map((p) => p.relPath)).toEqual([
      "y.mdx",
      "z.mdx",
    ]);
  });

  // ── Acceptance 7, half one: a network field never decides a write ──────────
  test("the head, the newest plan and bySeriesDateDesc are IDENTICAL with workedMs present", () => {
    const base = [
      member("plans/head.mdx", {
        series: "alpha",
        seriesLabel: "Alpha",
        status_date: "2026-08-01",
        plan_status: "in-flight",
      }),
      member("plans/newer.mdx", {
        series: "alpha",
        status_date: "2026-09-01",
        plan_status: "ready",
      }),
      member("blogs/about.mdx", { series: "alpha", status_date: "2026-09-10" }),
    ];
    // A worked map that DISAGREES with every status_date, hardest case first:
    // the oldest-asserted page is the most recently worked one.
    const worked = base.map((p, i) =>
      page({ ...p, workedMs: Date.parse("2026-09-21T10:00:00Z") - i * DAY }),
    );

    expect(seriesHead(worked)!.relPath).toBe(seriesHead(base)!.relPath);
    expect(newestSeriesPlan(worked)!.relPath).toBe(newestSeriesPlan(base)!.relPath);
    expect([...worked].sort(bySeriesDateDesc).map((p) => p.relPath)).toEqual(
      [...base].sort(bySeriesDateDesc).map((p) => p.relPath),
    );
    // The group's own identity fields, which the lint and the reader header read.
    const g = (ps: WikiListing[]) => groupSeries(ps)[0]!;
    expect(g(worked).label).toBe(g(base).label);
    expect(g(worked).latestRel).toBe(g(base).latestRel);
    expect(g(worked).total).toBe(g(base).total);
  });
});

// ── Acceptance 8: the Series SECTION's own row order ─────────────────────────
describe("orderSeriesGroups", () => {
  const NOW = Date.parse("2026-09-22T12:00:00Z");
  /** Three series that all share ONE updated date — the live 15-way tie on
   *  mimir, shrunk — and differ only in when they were worked on. */
  const pages = [
    member("plans/zulu.mdx", {
      series: "zulu",
      seriesLabel: "Zulu",
      updated: "2026-09-21",
      workedMs: Date.parse("2026-09-20T10:00:00Z"),
    }),
    member("plans/alpha.mdx", {
      series: "alpha",
      seriesLabel: "Alpha",
      updated: "2026-09-21",
      workedMs: Date.parse("2026-07-02T10:00:00Z"),
    }),
    member("plans/mike.mdx", {
      series: "mike",
      seriesLabel: "Mike",
      updated: "2026-09-21",
      workedMs: Date.parse("2026-09-21T10:00:00Z"),
    }),
  ];
  const groups = groupSeries(pages);
  const labels = (sort: "updated" | "created" | "worked" | "title" | "backlinks") =>
    orderSeriesGroups(groups, { sort, now: NOW }).map((g) => g.label);

  test("worked mode orders by each group's newest member's worked day", () => {
    expect(labels("worked")).toEqual(["Mike", "Zulu", "Alpha"]);
  });

  // The measured defect fix round 1 found: the SECTION was keyed on the rail's
  // chain while the FOLD was keyed on another, so a series whose frontmatter and
  // file dates disagree was PLACED by one and PRINTED by the other — first in
  // the section, with every cell in its fold reading seven months older. In
  // WORKED mode the section now reads the fold's own comparator.
  test("in WORKED mode the section is placed by the day its own fold prints", () => {
    // An UNCOVERED series whose row chip (the update chain) says 09-21 while its
    // fold prints its authored 02-01 — the two legitimately differ now.
    const split = [
      member("plans/split.mdx", {
        series: "split",
        seriesLabel: "Split",
        updated: "2026-09-21",
        status_date: "2026-02-01",
      }),
    ];
    const other = [
      member("plans/mid.mdx", { series: "mid", seriesLabel: "Mid", status_date: "2026-06-01" }),
    ];
    const both = [...split, ...other];
    const gs = groupSeries(both, both, NOW);
    expect(workedDateSignal(gs[0]!.members[0]!, NOW).day).toBe("2026-02-01");
    // The section follows the fold: 06-01 above 02-01, NOT the chip's 09-21.
    expect(orderSeriesGroups(gs, { sort: "worked", now: NOW }).map((g) => g.label)).toEqual([
      "Mid",
      "Split",
    ]);
    // …while `updated` mode keeps the mode's own row key, which is what that
    // sort's rows show — the documented section-vs-fold divergence.
    expect(recencyKeyFor("updated")(gs[0]!.members[0]!, NOW)).toBe(Date.parse("2026-09-21"));
    expect(orderSeriesGroups(gs, { sort: "updated", now: NOW }).map((g) => g.label)).toEqual([
      "Split",
      "Mid",
    ]);
  });
});

// ── The COLD shape: no ledger, `status_date:` and a flat git touch ──────────
describe("a fold on a COLD instance (fix round 2)", () => {
  const NOW = Date.parse("2026-09-22T12:00:00Z");
  /** The shape 537 of mimir's 549 pages have even on a WARM instance, and every
   *  page has on a cold one: an authored `status_date:`, no `updated:`, and a
   *  git touch date flattened onto one day by an ordinary small commit. */
  const FLAT = Date.parse("2026-09-21T09:00:00Z");
  const cold = [
    member("plans/zulu.mdx", { series: "s", status_date: "2026-07-02", gitTouchedMs: FLAT }),
    member("plans/alpha.mdx", { series: "s", status_date: "2026-09-17", gitTouchedMs: FLAT }),
    member("plans/mike.mdx", { series: "s", status_date: "2026-08-15", gitTouchedMs: FLAT }),
  ];

  test("the fold is in status_date order, not alphabetical", () => {
    // Fix round 1 fell back to the rail's UPDATE chain, which on this shape is
    // the flat git touch: all three tie on one day and the relPath decides, so
    // the fold read alpha · mike · zulu — alphabetical — and the reader strip
    // read it reverse-alphabetical. Measured on a mimir clone: 23 of 30 folds
    // reordered against origin/main and 25 of 30 collapsed to one tie-day.
    expect(groupSeries(cold, cold, NOW)[0]!.members.map((m) => m.relPath)).toEqual([
      "plans/alpha.mdx",
      "plans/mike.mdx",
      "plans/zulu.mdx",
    ]);
    // Non-vacuous: the assertion above is about the DATES, not the names — the
    // days it prints descend, and the alphabetical order does not.
    expect(
      groupSeries(cold, cold, NOW)[0]!.members.map((m) => workedDateSignal(m, NOW).day),
    ).toEqual(["2026-09-17", "2026-08-15", "2026-07-02"]);
  });
});

// ── The frontmatter DAY, west of UTC (fix round 2) ──────────────────────────
//
// `Date.parse("2026-09-21")` is UTC midnight, so a chain that re-derived the day
// through `localDay` would render 2026-09-20 for a reader west of UTC — and the
// bug is INVISIBLE in Oslo, where every other case in this file runs. The zone
// is set for this block alone and restored after it.
describe("workedDateSignal's authored day does not shift west of UTC", () => {
  const NOW = Date.parse("2026-09-22T12:00:00Z");
  // Restored to an EXPLICIT zone, never by deleting the variable: measured on
  // Bun 1.3, `delete process.env.TZ` leaves the previously-set zone in place.
  const PREV = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });
  afterAll(() => {
    process.env.TZ = PREV;
  });

  test("an authored `status_date:` is echoed verbatim, day and ms alike", () => {
    const s = workedDateSignal({ status_date: "2026-09-21" }, NOW);
    expect(s.day).toBe("2026-09-21");
    expect(s.ms).toBe(Date.parse("2026-09-21T00:00:00Z"));
  });

  test("…while a WORKED instant renders as its LOCAL day", () => {
    // 01:00Z on the 21st is still the 20th in New York, and the fold prints the
    // day it sorted on.
    const s = workedDateSignal({ workedMs: Date.parse("2026-09-21T01:00:00Z") }, NOW);
    expect(s.day).toBe("2026-09-20");
    expect(s.ms).toBe(Date.parse("2026-09-20T00:00:00Z"));
  });
});

// ── The reader strip is the fold, reversed ──────────────────────────────────
describe("seriesStripOrder", () => {
  const NOW = Date.parse("2026-09-22T12:00:00Z");

  test("it reverses the fold's own member order", () => {
    const members = [
      member("plans/a.mdx", { series: "s", workedMs: Date.parse("2026-09-21T10:00:00Z") }),
      member("plans/b.mdx", { series: "s", workedMs: Date.parse("2026-08-01T10:00:00Z") }),
      member("plans/c.mdx", { series: "s", workedMs: Date.parse("2026-07-02T10:00:00Z") }),
    ];
    const fold = groupSeries(members, members, NOW)[0]!.members.map((m) => m.relPath);
    expect(fold).toEqual(["plans/a.mdx", "plans/b.mdx", "plans/c.mdx"]);
    // The strip runs oldest → newest: the fold's order, REVERSED. De-reversing
    // the view's own copy left 370 tests green, which is what this pins.
    expect(seriesStripOrder(fold)).toEqual(["plans/c.mdx", "plans/b.mdx", "plans/a.mdx"]);
    // …and the dates it prints ascend with it, which is the reader-visible claim.
    const days = seriesStripOrder(groupSeries(members, members, NOW)[0]!.members).map(
      (m) => workedDateSignal(m, NOW).day,
    );
    expect(days).toEqual([...days].sort());
  });
});

describe("T/T0 days on the worked rung, west of UTC", () => {
  // Bun 1.3, `delete process.env.TZ` leaves the previously-set zone in place.
  const PREV = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });
  afterAll(() => {
    process.env.TZ = PREV;
  });
  const NOW = Date.parse("2026-10-15T12:00:00Z");
  const SINCE = NOW - 8 * 86_400_000;
  const touched = (relPath: string, at: number, over: Partial<WikiListing>, preMs?: number): WikiListing =>
    page({
      relPath,
      ...over,
      work: { sinceMs: SINCE, ...(preMs ? { preMs } : {}), state: preMs ? "T" : "T0", events: [[at, 1, "touch"]] },
    });

  test("the zone really is west of UTC, or this block proves nothing", () => {
    expect(new Date(Date.parse("2026-10-01T00:00:00Z")).getDate()).toBe(30);
  });

  test("a T0 page sorts and files under its AUTHORED created: day", () => {
    const at = Date.parse("2026-10-14T15:00:00Z");
    const p = touched("notes/a.mdx", at, { created: "2026-10-01", workedMs: at });
    expect(workedDateSignal(p, NOW)).toMatchObject({ day: "2026-10-01", ms: Date.parse("2026-10-01T00:00:00Z") });
    expect(workedShownDay({ ...p, work: { ...p.work!, events: [[at, 1, "focus"]], state: "F", focusMs: at } }, NOW).day).toBe("2026-10-14");
    expect(groupMonths([p], "worked", NOW).map((g) => g.key)).toEqual(["month:2026-10"]);
  });

  test("a T0 page with no creation signal still files in a month (today's chain)", () => {
    const at = NOW - 2 * 3_600_000;
    const p = touched("notes/b.mdx", at, { workedMs: at });
    expect(groupMonths([p], "worked", NOW).map((g) => g.key)).toEqual(["month:2026-10"]);
    expect(workedDateSignal(p, NOW)).toMatchObject({ day: "2026-10-15" });
  });

  test("a T0 page with no creation signal files under its chain's authored updated: day, as state N does", () => {
    const at = Date.parse("2026-10-14T15:00:00Z");
    // Today's chain is the frontmatter `updated:` (UTC midnight, the 30th in New York).
    const p = touched("notes/c.mdx", at, { updated: "2026-10-01" });
    const bare = { ...p, work: undefined };
    expect(groupMonths([bare], "worked", NOW).map((g) => g.key)).toEqual(["month:2026-10"]);
    expect(groupMonths([p], "worked", NOW).map((g) => g.key)).toEqual(["month:2026-10"]);
    // A T page whose pre-touch position the guard rejects falls through the same way.
    const t = touched("notes/d.mdx", at, { updated: "2026-10-01" }, NOW + 30 * 86_400_000);
    expect(groupMonths([t], "worked", NOW).map((g) => g.key)).toEqual(["month:2026-10"]);
  });

  test("a T page with no ledger write prints its SHOWN day on the strip", () => {
    const p = touched(
      "plans/t.mdx",
      Date.parse("2026-10-10T15:00:00Z"),
      { status_date: "2026-08-01", gitCreatedMs: Date.parse("2026-06-01T16:00:00Z"), gitTouchedMs: Date.parse("2026-10-10T16:00:00Z") },
      Date.parse("2026-09-01T16:00:00Z"),
    );
    const shown = workedShownDay(p, NOW);
    expect(shown.day).toBe("2026-10-10");
    expect(shown.touched?.label).toBe("2026-10-10");
  });
});

// ── Series state (plan muninn-wiki-rail-earlier-work, D3/D4) ──────────────
describe("seriesState — the «Earlier work» shelf's state word", () => {
  const NOW = Date.UTC(2026, 11, 5, 12);
  const day = (daysAgo: number) => localDay(new Date(NOW - daysAgo * 86_400_000));
  const m = (rel: string, over: Partial<WikiListing> = {}) => page({ relPath: rel, series: "s", ...over });

  test("in flight beats blocked beats proposed beats done", () => {
    const ip = m("plans/a.mdx", { plan_status: "in-flight", status_date: day(200) });
    const bl = m("plans/b.mdx", { plan_status: "blocked", status_date: day(1) });
    const pr = m("plans/c.mdx", { plan_status: "proposed", status_date: day(1) });
    const sh = m("plans/d.mdx", { plan_status: "shipped", status_date: day(1) });
    expect(seriesState([sh, pr, bl, ip], NOW).kind).toBe("in-flight");
    expect(seriesState([sh, pr, bl], NOW).kind).toBe("blocked");
    expect(seriesState([sh, m("plans/p.mdx", { plan_status: "parked", status_date: day(400) }), pr], NOW).kind).toBe("blocked");
    expect(seriesState([sh, pr], NOW).kind).toBe("proposed");
    expect(seriesState([sh], NOW).kind).toBe("done");
  });

  test("proposed turns parked? past SERIES_PARKED_DAYS, read off the NEWEST proposed plan", () => {
    expect(SERIES_PARKED_DAYS).toBe(60);
    const fresh = seriesState([m("plans/a.mdx", { plan_status: "proposed", status_date: day(59) })], NOW);
    expect(fresh.kind).toBe("proposed");
    expect(seriesStateWord(fresh)).toBe("1 proposed");
    const old = seriesState([m("plans/a.mdx", { plan_status: "proposed", status_date: day(61) })], NOW);
    expect(old.kind).toBe("parked");
    expect(seriesStateWord(old)).toBe("parked?");
    // One fresh proposed plan keeps the series proposed, however old the rest.
    const mixed = seriesState(
      [m("plans/a.mdx", { plan_status: "proposed", status_date: day(300) }), m("plans/b.mdx", { plan_status: "ready", status_date: day(3) })],
      NOW,
    );
    expect(mixed.kind).toBe("proposed");
    expect(seriesStateWord(mixed)).toBe("2 proposed");
    // A newer SHIPPED page does not wake a parked series: only proposed plans date it.
    const shippedLater = seriesState(
      [m("plans/a.mdx", { plan_status: "proposed", status_date: day(90) }), m("plans/b.mdx", { plan_status: "shipped", status_date: day(1) })],
      NOW,
    );
    expect(shippedLater.kind).toBe("parked");
  });
});
