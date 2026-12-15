import { describe, expect, test } from "bun:test";
import { bySeriesDateDesc } from "../core/wiki-groups.ts";
import { authoredHeadsOf, effortHead, effortHeadOrder, effortLabelsOf, labelMovedAway, pageNewerThanRun, pageNewestMs, type EffortHeadPage } from "./ids.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RUN = Date.parse("2026-10-29T12:00:00Z");
const NOW = RUN + 6 * HOUR;

describe("pageNewerThanRun: no git dates", () => {
  test("a clean page git knows nothing about is not newer on its mtime or birthtime (a checkout, clone or pull stamps both)", () => {
    expect(pageNewerThanRun({ mtimeMs: RUN + HOUR, birthtimeMs: RUN + HOUR }, RUN, NOW)).toBe(false);
    expect(pageNewerThanRun({ mtimeMs: RUN + HOUR, birthtimeMs: RUN + HOUR, gitDirty: false }, RUN, NOW)).toBe(false);
  });

  test("an untracked page (dirty, no git dates) is newer", () => {
    expect(pageNewerThanRun({ gitDirty: true, mtimeMs: RUN - DAY, birthtimeMs: RUN - DAY }, RUN, NOW)).toBe(true);
  });

  test("a worked-on date after the run still counts without git dates", () => {
    expect(pageNewerThanRun({ workedMs: RUN + HOUR, mtimeMs: RUN + HOUR }, RUN, NOW)).toBe(true);
  });
});

describe("pageNewerThanRun: future dates", () => {
  const FUTURE = NOW + 365 * DAY;
  test("a commit dated in the future is ignored", () => {
    expect(pageNewerThanRun({ gitCreatedMs: RUN - DAY, gitTouchedMs: FUTURE }, RUN, NOW)).toBe(false);
    expect(pageNewerThanRun({ gitCreatedMs: FUTURE }, RUN, NOW)).toBe(false);
  });

  test("a worked date in the future is ignored", () => {
    expect(pageNewerThanRun({ gitCreatedMs: RUN - DAY, workedMs: FUTURE }, RUN, NOW)).toBe(false);
  });

  test("a date inside the 48h skew window still counts", () => {
    expect(pageNewerThanRun({ gitCreatedMs: RUN - DAY, gitTouchedMs: NOW + 47 * HOUR }, RUN, NOW)).toBe(true);
  });

  test("a slow viewer clock is anchored to the run, so a real commit after the run is not judged future", () => {
    expect(pageNewerThanRun({ gitCreatedMs: RUN - DAY, gitTouchedMs: RUN + DAY }, RUN, RUN - 10 * DAY)).toBe(true);
  });
});

describe("pageNewestMs", () => {
  test("a tracked dirty page counts its mtime, as the reader's update signal does", () => {
    expect(pageNewestMs({ gitDirty: true, gitCreatedMs: RUN - 30 * DAY, gitTouchedMs: RUN - 20 * DAY, mtimeMs: RUN + 5 * HOUR }, NOW)).toBe(RUN + 5 * HOUR);
  });

  test("a tracked clean page ignores its mtime", () => {
    expect(pageNewestMs({ gitCreatedMs: RUN - 30 * DAY, gitTouchedMs: RUN - 20 * DAY, mtimeMs: RUN + 5 * HOUR }, NOW)).toBe(RUN - 20 * DAY);
  });

  test("a future mtime on a dirty page is ignored", () => {
    expect(pageNewestMs({ gitDirty: true, gitCreatedMs: RUN - 30 * DAY, mtimeMs: NOW + 365 * DAY }, NOW)).toBe(RUN - 30 * DAY);
  });
});

describe("effortHeadOrder (effort-names P2)", () => {
  // Restored to an explicit zone: `delete process.env.TZ` leaves the old one in place on Bun 1.3.
  const PREV = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // A git touch apart across UTC midnight; in Oslo (CEST) both fall on 10-20.
  const older: EffortHeadPage = { relPath: "plans/a.mdx", effort: "x", effortLabel: "A", gitTouchedMs: Date.parse("2026-10-19T23:30:00Z") };
  const newer: EffortHeadPage = { relPath: "plans/b.mdx", effort: "x", effortLabel: "B", gitTouchedMs: Date.parse("2026-10-20T00:30:00Z") };

  test("orders the same pair the same way under TZ=UTC and TZ=Europe/Oslo", () => {
    try {
      for (const tz of ["UTC", "Europe/Oslo"]) {
        process.env.TZ = tz;
        expect([older, newer].sort(effortHeadOrder)[0]).toBe(newer);
        expect(effortHead([older, newer], "x")).toBe(newer);
      }
      // The series comparator floors to the local day and ties to the lower relPath, so it flips in Oslo.
      process.env.TZ = "Europe/Oslo";
      expect([older, newer].sort((a, b) => bySeriesDateDesc({ ...a, status_date: undefined }, { ...b, status_date: undefined }))[0]).toBe(older);
    } finally {
      process.env.TZ = PREV;
    }
  });

  test("status_date outranks a git touch on the same UTC day; ties go to the lower relPath by code unit", () => {
    const asserted = { relPath: "plans/z.mdx", status_date: "2026-10-20" };
    const touched = { relPath: "plans/a.mdx", gitTouchedMs: Date.parse("2026-10-20T15:00:00Z") };
    expect([touched, asserted].sort(effortHeadOrder)[0]).toBe(asserted);
    const upper = { relPath: "plans/B.mdx", status_date: "2026-10-20" };
    const lower = { relPath: "plans/a.mdx", status_date: "2026-10-20" };
    expect([upper, lower].sort(effortHeadOrder)[0]).toBe(lower);
  });
});

describe("effortHead", () => {
  test("takes the newest labelled page declaring the id; culled pages count; others are ignored", () => {
    const pages = [
      { relPath: "a.mdx", effort: "x", effortLabel: "Old", status_date: "2026-10-01", culled: true },
      { relPath: "b.mdx", effort: "x", status_date: "2026-10-09" },
      { relPath: "c.mdx", effort: "y", effortLabel: "Other", status_date: "2026-10-09" },
      { relPath: "d.mdx", effortLabel: "Nobody", status_date: "2026-10-09" },
    ];
    expect(effortHead(pages, "x")?.relPath).toBe("a.mdx");
    expect(effortLabelsOf(pages).get("x")).toEqual({ name: "Old", head: "a.mdx" });
    expect(effortLabelsOf(pages).has("y")).toBe(true);
    expect(effortHead(pages, "z")).toBeUndefined();
  });

  test("a page another effort records as its authoredHead does not count for the effort it now declares", () => {
    const moved = { relPath: "Plans/A.mdx", effort: "beta", effortLabel: "Alpha work", status_date: "2026-10-09" };
    const own = { relPath: "plans/b.mdx", effort: "beta", effortLabel: "Beta work", status_date: "2026-10-01" };
    const heads = authoredHeadsOf([{ id: "alpha", authoredHead: "plans/a.mdx" }, { id: "beta" }]);
    expect(effortHead([moved, own], "beta", heads)).toBe(own);
    expect(effortLabelsOf([moved, own], heads).get("beta")?.name).toBe("Beta work");
    expect(effortHead([moved], "beta", heads)).toBeUndefined();
    expect(labelMovedAway(moved, "alpha")).toBe(true);
    expect(labelMovedAway({ ...moved, effort: "alpha" }, "alpha")).toBe(false);
    expect(labelMovedAway({ relPath: "x", effort: "beta" }, "alpha")).toBe(false);
  });
});
