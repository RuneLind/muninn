/**
 * The Activity ranking's rules, enumerated rather than sampled: each case names
 * the ONE property it pins and builds its fixture in-process, so a change to the
 * formula fails the case whose property it broke.
 *
 * Dates are built as OFFSETS from a fixed `NOW`, never from a real clock — the
 * whole score is a function of age, so a test reading `Date.now()` would be a
 * test of the machine it runs on.
 */
import { describe, expect, test } from "bun:test";
import {
  ACTIVITY_ROWS_MAX,
  ACTIVITY_ROWS_MIN,
  DEFAULT_ACTIVITY_WEIGHTS,
  formatRailAge,
  pageWorkBar,
  pageWorkTerm,
  parseActivityWeights,
  RAIL_AGE_MAX_DAYS,
  rankActivity,
  workedGateFor,
  type ActivityRow,
  type ActivityWeights,
  type WorkedGate,
} from "./wiki-activity-rank.ts";
import { isUsableWorkedMs, localDay, sortPages, workedSignal, type WikiListing } from "./wiki-filter.ts";
import { computeWorkFocus, type PageWork } from "../../../wiki/work-focus.ts";

const NOW = Date.UTC(2026, 8, 12, 12, 0, 0);
const DAY = 86_400_000;
const ago = (days: number): number => NOW - days * DAY;

/**
 * Run `body` with the process on `tz`.
 *
 * The two properties this file has to pin — that a bare authored day is echoed
 * verbatim, and that the calendar branch names the stamp's LOCAL day — are both
 * invisible in UTC: `localDay(ms)` and `new Date(ms).toISOString().slice(0, 10)`
 * are the same string there, so every mutation of that choice passes on a CI
 * runner. Bun honours a `process.env.TZ` written at runtime (measured: the next
 * `new Date(ms).getDate()` moves), and the zone is restored from `Intl` rather
 * than by deleting the variable — a `delete` leaves the process on the zone last
 * assigned (measured), which would leak into every later case in this process.
 */
function inTimeZone(tz: string, body: () => void): void {
  const original = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    body();
  } finally {
    process.env.TZ = original;
  }
}

/**
 * A page whose two date signals are stated DIRECTLY, via the fields
 * `pageAddedMs`/`pageTimeMs` actually read for a git-tracked page.
 *
 * `gitCreatedMs` is the creation signal (`pageAddedMs` takes the oldest of
 * frontmatter/git/birthtime, and this fixture supplies only git), and
 * `gitTouchedMs` the update signal. `gitDirty` is deliberately unset, so mtime
 * is not consulted — the state every committed page is in.
 */
function page(over: {
  relPath: string;
  createdDaysAgo?: number;
  /** `null` means NO touch signal at all — the swept-only page, whose update
   *  date can only be the creation floor. Absent (the default) mirrors the
   *  creation commit, which is what a page committed once really looks like. */
  updatedDaysAgo?: number | null;
  /** File birthtime, which `pageAddedMs` takes the OLDEST of — the field that
   *  makes a creation date older than the git floor, and so the field that
   *  opens the sweep-floor gap below. */
  birthtimeDaysAgo?: number;
  /** mtime — the only date left when a page has no git history, no
   *  birthtime (a filesystem that reports none) and no frontmatter `created:`. */
  mtimeDaysAgo?: number;
  backlinkCount?: number;
  type?: string;
  plan_status?: string;
  title?: string;
  /** Frontmatter `created:` — the one signal whose LABEL is the authored string
   *  rather than a derived local day, so it is the only way to build the page
   *  whose date the rail may not re-derive. */
  createdFm?: string;
  /** `workedMs` — the day a session last wrote the page (claude-usage's ledger). */
  workedDaysAgo?: number;
}): WikiListing {
  const created = over.createdDaysAgo;
  const updated = over.updatedDaysAgo === null ? undefined : (over.updatedDaysAgo ?? over.createdDaysAgo);
  return {
    name: over.relPath.slice(over.relPath.lastIndexOf("/") + 1).replace(/\.mdx?$/, ""),
    title: over.title ?? over.relPath,
    type: (over.type ?? "note") as WikiListing["type"],
    domain: "ai",
    tags: [],
    aliases: [],
    relPath: over.relPath,
    linkCount: 0,
    backlinkCount: over.backlinkCount ?? 0,
    ...(over.plan_status ? { plan_status: over.plan_status } : {}),
    ...(over.createdFm === undefined ? {} : { created: over.createdFm }),
    ...(created === undefined ? {} : { gitCreatedMs: ago(created) }),
    ...(updated === undefined ? {} : { gitTouchedMs: ago(updated) }),
    ...(over.birthtimeDaysAgo === undefined ? {} : { birthtimeMs: ago(over.birthtimeDaysAgo) }),
    ...(over.mtimeDaysAgo === undefined ? {} : { mtimeMs: ago(over.mtimeDaysAgo) }),
    ...(over.workedDaysAgo === undefined ? {} : { workedMs: ago(over.workedDaysAgo) }),
  } as WikiListing;
}

/** Rank with room for every fixture, so a case about ORDER is never also a case
 *  about truncation. */
const wide: ActivityWeights = { ...DEFAULT_ACTIVITY_WEIGHTS, rows: ACTIVITY_ROWS_MAX };

const relOrder = (pages: WikiListing[], w: ActivityWeights = wide): string[] =>
  rankActivity(pages, w, NOW).map((r) => r.page.relPath);

describe("rankActivity — the updated signal has to be a real EDIT", () => {
  /**
   * A page whose every commit was a sweep has no touch date at all, and
   * `updatedSignal` falls back to the git CREATION date with `kind: "added"`.
   * Taken as an edit that reads as "changed <the day it was created>" — and it
   * outranks the creation it is made of whenever the creation signal is older
   * still (a birthtime or a frontmatter `created:` predating the git floor).
   * On the live jarvis wiki (2026-09-12) 534 pages have this shape, all over 50
   * days old and so under the floor today; this fixture builds the RECENT floor
   * (a re-clone or an import) where the phantom would rank.
   */
  const sweptOnly = page({
    relPath: "concepts/swept.md",
    createdDaysAgo: 5, // the git floor — no gitTouchedMs, so this is the update signal
    updatedDaysAgo: null,
    birthtimeDaysAgo: 20, // older, so pageAddedMs answers 20d and the gap opens
  });

  test("a page whose date is the creation FLOOR is new, never changed", () => {
    const rows = rankActivity([sweptOnly], wide, NOW);
    expect(rows[0]!.kind).toBe("new");
    expect(rows[0]!.why).toStartWith("created ");
  });

  test("a real touch on the same shape IS a change", () => {
    // One field apart: a genuine non-sweep commit, which gives the signal
    // kind `updated`.
    const touched = page({
      relPath: "concepts/touched.md",
      createdDaysAgo: 5,
      updatedDaysAgo: 0.5,
      birthtimeDaysAgo: 20,
    });
    expect(rankActivity([touched], wide, NOW)[0]!.kind).toBe("changed");
  });
});

/** A gate verdict by hand, for cases about what an open or closed gate DOES
 *  rather than about how one is measured. */
const OPEN: WorkedGate = { open: true, candidates: 1, covered: 1, coverage: 1, asOfMs: NOW };
const CLOSED: WorkedGate = { open: false, candidates: 1, covered: 0, coverage: 0, asOfMs: NOW };

describe("rankActivity — worked-on substitution", () => {

  test("a worked change is not discounted for the page's age", () => {
    // The live mimir shape (2026-09-26): a 21-day-old shipped plan worked 6h
    // ago, 2 backlinks, against a page created 4 days ago. With the age penalty
    // the plan scored 0.49 against the creation's 0.57 and fell out of Activity.
    const plan = page({
      relPath: "plans/review.mdx",
      createdDaysAgo: 21,
      updatedDaysAgo: 0.25,
      workedDaysAgo: 0.25,
      backlinkCount: 2,
      type: "plan",
      plan_status: "shipped",
    });
    const created = page({ relPath: "blogs/new.mdx", createdDaysAgo: 4, type: "blog" });
    const rows = rankActivity([plan, created], wide, NOW, OPEN);
    expect(rows.map((r) => r.page.relPath)).toEqual(["plans/review.mdx", "blogs/new.mdx"]);
    expect(rows[0]!.why).toContain("age ×1.00 (worked)");
    // The same page on git dates alone keeps the penalty.
    expect(rankActivity([plan], wide, NOW, CLOSED)[0]!.why).toContain("age ×0.70,");
  });

  test("the waiver tapers with the commit's lag — no cliff at a day", () => {
    const lagged = (hours: number): WikiListing => {
      const p = page({ relPath: "p.md", createdDaysAgo: 100, workedDaysAgo: 2 });
      p.gitTouchedMs = p.workedMs! + hours * 3_600_000;
      return p;
    };
    const score = (hours: number): number => rankActivity([lagged(hours)], wide, NOW, OPEN)[0]!.score;
    // Measured on the pre-taper cutoff: 23h scored 0.550, 25h 0.180.
    expect(Math.abs(score(23) - score(25))).toBeLessThan(0.05);
    // Monotone: a later commit keeps more of the penalty.
    expect(score(1)).toBeGreaterThan(score(12));
    expect(score(12)).toBeGreaterThan(score(23));
  });

  test("a worked date within a day of creation mints no change — the creating session", () => {
    // The live mimir shape: a session wrote the page on day 1 and a sweep bumped
    // git yesterday. The change term disappears and the row reads as new.
    const p = page({ relPath: "plans/p.mdx", createdDaysAgo: 5, updatedDaysAgo: 1, workedDaysAgo: 4.9 });
    expect(rankActivity([p], wide, NOW, CLOSED)[0]!.kind).toBe("changed");
    const row = rankActivity([p], wide, NOW, OPEN)[0]!;
    expect(row.kind).toBe("new");
    expect(row.worked).toBeUndefined();
    expect(row.why).toStartWith("created 5d ago");
  });
});
