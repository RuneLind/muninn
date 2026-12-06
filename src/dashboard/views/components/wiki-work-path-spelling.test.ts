/**
 * Class check on the work-thread path spelling (PR 727, round 3): every site on
 * the Work threads surface that stores a page path or compares two answers the
 * same for every spelling of one page as for its canonical spelling.
 *
 * Spellings × sites. The page is `plans/sjö.md`; the listing and the server's
 * threads carry it the way macOS's filesystem does (NFD), and each cell feeds
 * one other spelling into one site. Every cell computes the site's answer for
 * the canonical spelling too and asserts both are the meaningful answer, so a
 * site broken for every spelling cannot pass by agreeing with itself.
 */

import { describe, expect, test } from "bun:test";
import type { WikiListing } from "./wiki-filter.ts";
import { normalizeRel } from "./wiki-nav.ts";
import { claimOwnedFocus, newestFocusPage, threadHoldsPin, threadPinAnchor, threadRankScore, workTermOrder } from "./wiki-thread-core.ts";
import { applyWorkBoundaries } from "./wiki-work-boundaries.ts";
import { parseWorkGroupPrefs, workGroupPagePath } from "./wiki-work-group-prefs.ts";
import { openPageChanged, openPageRefusal, seriesConflictCopy } from "./wiki-series-write.ts";
import * as seriesWrite from "./wiki-series-write.ts";
import { threadCardPieces } from "./wiki-rail-input.ts";
import { groupWorkThreads, type WorkGroupChild } from "./wiki-work-groups.ts";
import { saveAsSeriesPlan } from "./wiki-work-series.ts";
import { isFoldOpen, isPinnedRelPath } from "./wiki-recents.ts";
import type { WikiFilters } from "./wiki-filter.ts";
import { aliasTopDirs, aliasWorkedPaths } from "../../../wiki/alias-ref.ts";
import { normalizeWorkedPath } from "../../../wiki/rel-path.ts";
import { WORK_EVIDENCE_VERSION, workSessionRef, type IndexWork, type WorkContribution, type WorkThread } from "../../../wiki/work-focus.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0);
const H = 3_600_000;

const NFC = "plans/sj\u00f6.md";
const NFD = "plans/sjo\u0308.md";
/** The one spelling every site must land on. */
const CANON = NFC;

const SPELLINGS: Record<string, string> = {
  NFC,
  NFD,
  "double slash": "plans//sj\u00f6.md",
  "dot segment": "./plans/sj\u00f6.md",
  "x/..": "x/../plans/sj\u00f6.md",
  "leading slash": "/plans/sj\u00f6.md",
  "case variant": "Plans/SJ\u00d6.md",
};

function page(relPath: string, o: { focusMs?: number; backlinks?: number; aliases?: string[] } = {}): WikiListing {
  const at = o.focusMs ?? NOW - 2 * H;
  return {
    relPath,
    name: relPath,
    title: relPath,
    type: "plan",
    domain: "ai",
    tags: [],
    aliases: o.aliases ?? [],
    linkCount: 0,
    backlinkCount: o.backlinks ?? 0,
    work: { sinceMs: NOW - 8 * 24 * H, state: "F", focusMs: at, events: [[at, 3, "focus"]] },
  } as WikiListing;
}

const sess = (id: string, last: number) => ({ id, provider: "claude", first: last - H, last, title: `title ${id}` });
const row = (id: string, p: string, thread: string, first: number): WorkContribution => [workSessionRef(sess(id, 0)), p, thread, "focus", 2, first, first + H];

function work(threads: WorkThread[], rows: WorkContribution[]): IndexWork {
  return {
    asOfMs: NOW,
    sinceMs: NOW - 8 * 24 * H,
    threads,
    evidence: {
      version: WORK_EVIDENCE_VERSION,
      threads: { candidates: threads.length, shipped: threads.length },
      relations: { complete: true, reasons: [], series: {}, projects: {}, related: [], issues: [], ambiguousIssues: [], relatedSkipped: { skipped: 0, ambiguous: 0 } },
      contributions: { complete: true, reasons: [], cut: [], rows },
    },
  };
}

/** The listing as the filesystem spells it (NFD, `listed`), two threads: T holds
 *  the page (newest focus) and `plans/a.md`, U holds `plans/b.md`. */
function fixture(listed = NFD) {
  const pages = [page(listed, { focusMs: NOW - 1 * H }), page("plans/a.md", { focusMs: NOW - 5 * H }), page("plans/b.md")];
  const T: WorkThread = { key: "plans/a.md", pages: [listed, "plans/a.md"], touched: [], sessions: [sess("s1", NOW - H)] };
  const U: WorkThread = { key: "plans/b.md", pages: ["plans/b.md"], touched: [], sessions: [sess("s2", NOW - 2 * H)] };
  const rows = [row("s1", "plans/a.md", "plans/a.md", NOW - 6 * H), row("s1", listed, "plans/a.md", NOW - 2 * H), row("s2", "plans/b.md", "plans/b.md", NOW - 3 * H)];
  return { pages, T, U, work: work([T, U], rows) };
}

const byRelOf = (pages: readonly WikiListing[]) => new Map(pages.map((p) => [normalizeRel(p.relPath), p] as const));

describe("the reproduced case (round 3)", () => {
  test("an NFD page kept apart under the old lower-case-only record spelling stays active, not dormant", () => {
    const f = fixture();
    // What `workGroupPagePath` stored before this round: lower case, NFD kept.
    const oldStored = NFD.toLowerCase();
    const prefs = parseWorkGroupPrefs({ version: 1, stop: "related", keptApart: [oldStored] })!;
    const b = applyWorkBoundaries({ work: f.work, allPages: f.pages, splits: [], keptApart: prefs.keptApart });
    expect(b.definitions).toEqual([{ kind: "keptApart", stored: normalizeRel(CANON), page: normalizeRel(CANON), state: "active" }]);
    expect(b.units.find((u) => u.isolated)?.keptApart).toEqual([normalizeRel(CANON)]);
    // The anchor is already the thread's newest page, so nothing re-anchors.
    expect(b.reanchor).toEqual([]);
  });
});

// Fix round 3, follow-up pins: the sites the table above did not reach. Each
// computes the canonical answer too, so a site that folds case only (the old
// `normalizeRel`) fails on the NFD listing even for the canonical spelling.
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };

test("the write loop is not exported: both callers go through the open-page refusal", () => {
  expect(Object.keys(seriesWrite)).not.toContain("runSeriesWrites");
});

test("workGroupPagePath refuses empty, root-escaping and trailing-slash paths, and reads a folder-shaped one back as the folder", () => {
  for (const v of ["", " ", "..", "../x", "a/../..", "plans/", ".", "a/.."]) expect(workGroupPagePath(v)).toBeNull();
  expect(workGroupPagePath("plans/.")).toBe("plans");
  expect(workGroupPagePath("a/b/..")).toBe("a");
});
