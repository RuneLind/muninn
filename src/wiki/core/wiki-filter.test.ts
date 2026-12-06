import { test, expect } from "bun:test";
import {
  anchorNow,
  WORKED_INGEST_SLACK_MS,
  articleUrl,
  breadcrumbLeaf,
  connectionTypeOrder,
  facetKeys,
  filterPages,
  filtersRevealing,
  jiraChipCounts,
  jiraFacetVisible,
  jiraFilterAfterListing,
  JIRA_PARAM,
  jiraParamNeedsRewrite,
  resolveJiraParam,
  searchWithJira,
  urlWithJira,
  folderCounts,
  FUTURE_DATE_SKEW_MS,
  followupCount,
  waitingCount,
  hasPlanStatus,
  hasTypedHubs,
  isRecencySort,
  localDay,
  pageDateSignal,
  workedSortMs,
  recencyKeyFor,
  recencyKindFor,
  displayTitleOf,
  shortGraphLabel,
  folderLabelOf,
  hubTypeList,
  mergeWikiTypes,
  pageAddedLabel,
  pageAddedMs,
  pageDateLabel,
  pageDateKind,
  pageHeaderDates,
  parseWikiSortMode,
  resolveSortMode,
  workedSourceOf,
  workedChip,
  workedSortSignal,
  activityRowSource,
  CHANGED_SINCE_MIN_MS,
  pageFolder,
  pageFollowups,
  pageTimeMs,
  projectCounts,
  projectFacetVisible,
  projectFilterAfterListing,
  projectHubPage,
  projectParamNeedsRewrite,
  PROJECT_PARAM,
  resolveProjectParam,
  ROOT_FOLDER,
  sanitizeColorToken,
  searchWithProject,
  sortPages,
  statusCounts,
  statusFacetVisible,
  domainFacetVisible,
  STATUS_ORDER,
  tagCounts,
  topPages,
  typeCounts,
  TYPE_LABEL,
  TYPE_ORDER,
  urlWithProject,
  type WikiFilters,
  type WikiListing,
} from "./wiki-filter.ts";
// The ONLY server import here, and only as a drift guard: `STATUS_ORDER` is a
// hand-kept client copy of the store's enum (this module must stay server-dep-free
// for the browser bundle), so nothing but a test can notice the two diverging.
import { PLAN_STATUS_VALUES } from "../store.ts";

function page(over: Partial<WikiListing>): WikiListing {
  return {
    name: "p",
    title: "Title",
    type: "concept",
    domain: "ai",
    tags: [],
    aliases: [],
    relPath: "p.md",
    linkCount: 0,
    backlinkCount: 0,
    ...over,
  };
}

const NO_FILTER: WikiFilters = {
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

const PAGES: WikiListing[] = [
  page({ name: "rag", title: "Retrieval Augmented Generation", type: "concept", domain: "ai", tags: ["search", "llm"], aliases: ["RAG"], backlinkCount: 5, created: "2026-01-01", updated: "2026-03-01" }),
  page({ name: "gym", title: "Gym routine", type: "note", domain: "life", tags: ["health"], backlinkCount: 1, created: "2026-02-01", updated: "2026-02-10" }),
  page({ name: "anthropic", title: "Anthropic", type: "entity", domain: "ai", tags: ["llm", "org"], backlinkCount: 9, created: "2026-01-15" }),
];

test("filterPages: empty filters returns all", () => {
  expect(filterPages(PAGES, NO_FILTER)).toHaveLength(3);
});

test("filterPages: domain facet", () => {
  const life = filterPages(PAGES, { ...NO_FILTER, domain: "life" });
  expect(life.map((p) => p.name)).toEqual(["gym"]);
});

test("filterPages: type facet", () => {
  const entities = filterPages(PAGES, { ...NO_FILTER, type: "entity" });
  expect(entities.map((p) => p.name)).toEqual(["anthropic"]);
});

test("filterPages: tag facet is exact-match membership", () => {
  const llm = filterPages(PAGES, { ...NO_FILTER, tag: "llm" });
  expect(llm.map((p) => p.name).sort()).toEqual(["anthropic", "rag"]);
});

test("filterPages: query matches title, name, alias, and tag (case-insensitive)", () => {
  expect(filterPages(PAGES, { ...NO_FILTER, q: "retrieval" }).map((p) => p.name)).toEqual(["rag"]);
  expect(filterPages(PAGES, { ...NO_FILTER, q: "rag" }).map((p) => p.name)).toEqual(["rag"]); // alias RAG
  expect(filterPages(PAGES, { ...NO_FILTER, q: "HEALTH" }).map((p) => p.name)).toEqual(["gym"]); // tag
  expect(filterPages(PAGES, { ...NO_FILTER, q: "zzz" })).toHaveLength(0);
});

test("filterPages: facets AND with the query", () => {
  const res = filterPages(PAGES, { ...NO_FILTER, domain: "ai", q: "llm" });
  expect(res.map((p) => p.name).sort()).toEqual(["anthropic", "rag"]);
});

test("sortPages: title A-Z", () => {
  // "Anthropic" < "Gym routine" < "Retrieval Augmented Generation"
  expect(sortPages(PAGES, "title").map((p) => p.name)).toEqual(["anthropic", "gym", "rag"]);
});

test("sortPages: backlinks descending", () => {
  expect(sortPages(PAGES, "backlinks").map((p) => p.name)).toEqual(["anthropic", "rag", "gym"]);
});

test("sortPages: updated (falls back to created) descending", () => {
  // rag updated 2026-03-01, gym updated 2026-02-10, anthropic created 2026-01-15
  expect(sortPages(PAGES, "updated").map((p) => p.name)).toEqual(["rag", "gym", "anthropic"]);
});

test("pageTimeMs: frontmatter-less pages rank by mtime", () => {
  const p = page({ mtimeMs: Date.parse("2026-07-11T09:00:00Z") });
  expect(pageTimeMs(p)).toBe(Date.parse("2026-07-11T09:00:00Z"));
  expect(pageDateLabel(p)).toBe("2026-07-11");
});

test("pageTimeMs: takes the newer of mtime and frontmatter", () => {
  // A re-checked-out file (mtime reset to the past) keeps its frontmatter date…
  const stale = page({ updated: "2026-06-01", mtimeMs: Date.parse("2026-01-01T00:00:00Z") });
  expect(pageDateLabel(stale)).toBe("2026-06-01");
  // …and a file edited after its frontmatter was last bumped ranks by mtime.
  const touched = page({ updated: "2026-06-01", mtimeMs: Date.parse("2026-07-11T09:00:00Z") });
  expect(pageDateLabel(touched)).toBe("2026-07-11");
});

test("pageDateLabel: an mtime renders as a LOCAL day, not a UTC one", () => {
  // A late-evening edit in a positive-offset timezone is already "yesterday" in
  // UTC — labeling it from toISOString() would show a date that contradicts the
  // page's position at the top of the recency sort.
  const justAfterMidnightLocal = new Date(2026, 6, 12, 0, 30); // 12 Jul 00:30 local
  expect(pageDateLabel(page({ mtimeMs: justAfterMidnightLocal.getTime() }))).toBe("2026-07-12");
});

test("pageDateLabel: a winning frontmatter date is echoed verbatim", () => {
  // Round-tripping it through Date.parse (UTC midnight) would shift the day back
  // in negative-offset timezones.
  expect(pageDateLabel(page({ updated: "2026-06-01" }))).toBe("2026-06-01");
});

test("pageTimeMs: undated page is 0 and shows no date", () => {
  expect(pageTimeMs(page({}))).toBe(0);
  expect(pageDateLabel(page({}))).toBe("");
});

// --- sweep-aware "Recently updated" ------------------------------------------
// The mtime rule has three regimes and `gitCreatedMs` is the discriminator: absent
// ⇒ git knows nothing about this page ⇒ mtime is all it has (and the pre-git
// behavior is preserved byte-for-byte, which every test above this line asserts).

test("pageTimeMs: the git touch date beats an mtime a sweep reset", () => {
  // The bug: mimir's 2026-07-31 backfill rewrote 148 plans in one commit, so every
  // one of them reported as edited that minute. `mimir-wiki-polish`'s real last
  // edit is 2026-05-04 and that is what the list must show.
  const swept = page({
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-05-04T11:00:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"),
  });
  expect(pageTimeMs(swept)).toBe(Date.parse("2026-05-04T11:00:00Z"));
  expect(pageDateLabel(swept)).toBe("2026-05-04");
});

test("pageTimeMs: a page edited but NOT yet committed still sorts to the top", () => {
  // The one thing a git-only signal would regress, and the reason mtime survives at
  // all: the edit is real, git just hasn't recorded it. `gitDirty` is what makes the
  // difference between this page and the swept one above, whose mtime is identical.
  const dirty = page({
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-05-04T11:00:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"),
    gitDirty: true,
  });
  expect(pageTimeMs(dirty)).toBe(Date.parse("2026-07-31T12:31:00Z"));
  expect(pageDateLabel(dirty)).toBe("2026-07-31");
  expect(pageTimeMs(dirty)).toBeGreaterThan(
    pageTimeMs(page({ ...dirty, gitDirty: undefined })),
  );
});

test("pageDateKind: only the creation-date fallback reads as 'added'", () => {
  // Feeds `pageHeaderDates`, which drops the "updated" slot entirely on this kind.
  // Calling a creation date "updated" would assert an edit the history doesn't
  // record — for 77% of jarvis's pages.
  const onlySwept = page({ gitCreatedMs: Date.parse("2026-05-04T11:00:00Z") });
  expect(pageDateKind(onlySwept)).toBe("added");
  const touched = page({ ...onlySwept, gitTouchedMs: Date.parse("2026-07-24T11:00:00Z") });
  expect(pageDateKind(touched)).toBe("updated");
  // Frontmatter and a plain mtime are both genuine update claims.
  expect(pageDateKind(page({ updated: "2026-06-01" }))).toBe("updated");
  expect(pageDateKind(page({ mtimeMs: Date.parse("2026-07-11T09:00:00Z") }))).toBe("updated");
});

test("pageHeaderDates: a normally-edited page shows both dates", () => {
  const p = page({
    gitCreatedMs: Date.parse("2026-07-29T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-07-30T11:00:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"), // sweep mtime, ignored
  });
  expect(pageHeaderDates(p)).toEqual({ created: "2026-07-29", updated: "2026-07-30" });
});

test("pageHeaderDates: no KNOWN edit shows the creation date ALONE", () => {
  // A page whose every commit was a sweep. The header must not invent an edit — and
  // this case cannot be detected by comparing the two labels, because the creation
  // signal takes the OLDEST of its inputs while the update signal fell back to the git
  // floor, so the two legitimately differ. Real on mimir for 6 pages (driven by
  // birthtime older than the git floor); spelled with frontmatter here because it is
  // the same shape and reads clearer. Only `pageDateKind` knows.
  const p = page({
    created: "2026-01-20",
    gitCreatedMs: Date.parse("2026-05-04T11:00:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"),
  });
  expect(pageDateLabel(p)).toBe("2026-05-04"); // the labels DO differ…
  expect(pageHeaderDates(p)).toEqual({ created: "2026-01-20" }); // …and no update is claimed
});

test("pageHeaderDates: created and edited the same day collapses to one slot", () => {
  const p = page({
    gitCreatedMs: Date.parse("2026-05-04T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-05-04T17:00:00Z"),
  });
  expect(pageHeaderDates(p)).toEqual({ created: "2026-05-04" });
});

test("pageHeaderDates: a non-git wiki still gets both from birthtime + mtime", () => {
  const p = page({
    birthtimeMs: Date.parse("2026-06-01T09:00:00Z"),
    mtimeMs: Date.parse("2026-07-11T09:00:00Z"),
  });
  expect(pageHeaderDates(p)).toEqual({ created: "2026-06-01", updated: "2026-07-11" });
});

test("pageHeaderDates: an undated page yields nothing to render", () => {
  expect(pageHeaderDates(page({}))).toEqual({});
});

test("pageTimeMs: a page with NO non-sweep touch falls back to its creation date", () => {
  // 19 of mimir's 151 plans: added in the 2026-05-04 consolidation and only ever
  // swept since. Without the fallback they'd sort as undated at the very bottom —
  // strictly worse than the mtime they'd have had before.
  const onlySwept = page({
    gitCreatedMs: Date.parse("2026-05-04T11:00:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"),
  });
  expect(pageTimeMs(onlySwept)).toBe(Date.parse("2026-05-04T11:00:00Z"));
  expect(pageDateLabel(onlySwept)).toBe("2026-05-04");
});

test("pageTimeMs: an untracked page trusts its mtime unconditionally", () => {
  // A brand-new draft has no git history at all — no created date, so no
  // discriminator — and its mtime is the honest and only answer.
  const draft = page({ mtimeMs: Date.parse("2026-07-31T12:31:00Z"), gitDirty: true });
  expect(pageTimeMs(draft)).toBe(Date.parse("2026-07-31T12:31:00Z"));
  expect(pageDateLabel(draft)).toBe("2026-07-31");
});

test("pageTimeMs: a frontmatter `updated` newer than every git signal still wins", () => {
  // Frontmatter is authored, not derived — a page can declare a date git can't know
  // (a hand-corrected stamp, an edit whose only commit was a sweep) and it must not be
  // overruled. Dated in the PAST on purpose: the future case is the clamp's, below,
  // and a hard-coded future literal here would silently change meaning as time passes.
  const declared = page({
    updated: "2026-06-15",
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-05-04T11:00:00Z"),
  });
  expect(pageTimeMs(declared)).toBe(Date.parse("2026-06-15"));
  expect(pageDateLabel(declared)).toBe("2026-06-15");
});

// ---------------------------------------------------------------------------
// Future-date guard (ignore, never clamp). Dates are relative to `Date.now()` — a
// literal would flip from future to past as the calendar moves and quietly stop
// testing anything. The exact-boundary case below instead passes an explicit `now`,
// which is what pins the constant itself.
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD` `offsetMs` away from now, in UTC — the spelling frontmatter uses. */
function dayOffset(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 10);
}
const HOUR = 60 * 60 * 1000;

test("pageTimeMs: an implausibly future frontmatter date does not become the sort key", () => {
  // The hole: `consider()` accepts any positive ms, so a model-emitted `updated:
  // 2027-01-01` outranks every real signal FOREVER — no later edit can exceed it, and
  // the page squats at the top of "Recently updated". The page falls back to its git
  // evidence instead, and the label follows the key so the row shows what it sorted on.
  const future = page({
    updated: dayOffset(400 * 24 * HOUR),
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-05-04T11:00:00Z"),
  });
  expect(pageTimeMs(future)).toBe(Date.parse("2026-05-04T11:00:00Z"));
  expect(pageDateLabel(future)).toBe("2026-05-04");
  expect(pageDateKind(future)).toBe("updated");
  // …and it now sorts BELOW a page genuinely touched later, which is the whole point.
  const real = page({
    name: "real",
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
    gitTouchedMs: Date.parse("2026-07-08T11:00:00Z"),
  });
  const ranked = sortPages([page({ ...future, name: "future" }), real], "updated");
  expect(ranked.map((p) => p.name)).toEqual(["real", "future"]);
});

test("pageTimeMs: a future date within the skew allowance is still trusted", () => {
  // A plain day stamped in UTC+14 reads as ~14h ahead in UTC, and a skewed clock adds
  // more; 48h swallows both. Anything past that is not a timezone.
  // ONE `dayOffset` evaluation: three separate calls straddling UTC midnight would
  // disagree on the day and flake sub-millisecond.
  const tomorrow = dayOffset(24 * HOUR);
  const nearly = page({ updated: tomorrow });
  expect(pageTimeMs(nearly)).toBe(Date.parse(tomorrow));
  expect(pageDateLabel(nearly)).toBe(tomorrow);
  const beyond = page({ updated: dayOffset(96 * HOUR) });
  expect(pageTimeMs(beyond)).toBe(0);
  expect(pageDateLabel(beyond)).toBe("");
});

test("pageTimeMs: the trusted/ignored cut sits exactly at FUTURE_DATE_SKEW_MS", () => {
  // The +24h/+72h cases above bracket the constant loosely enough that widening it to
  // 72h would leave them all green. This pins it: a stamp exactly `FUTURE_DATE_SKEW_MS`
  // ahead is trusted (the predicate is strict `>`), one millisecond past it is not. An
  // explicit `now` makes the boundary exact instead of racing the wall clock — which is
  // the other reason the signals take a `now` at all.
  const now = Date.parse("2026-07-31T12:00:00Z");
  const at = new Date(now + FUTURE_DATE_SKEW_MS).toISOString();
  const past = new Date(now + FUTURE_DATE_SKEW_MS + 1).toISOString();
  expect(pageTimeMs(page({ updated: at }), now)).toBe(now + FUTURE_DATE_SKEW_MS);
  expect(pageTimeMs(page({ updated: past }), now)).toBe(0);
  // Same cut on the "Recently added" signal — one predicate, both signals.
  expect(pageAddedMs(page({ created: at }), now)).toBe(now + FUTURE_DATE_SKEW_MS);
  expect(pageAddedMs(page({ created: past }), now)).toBe(0);
});

test("pageTimeMs: an implausible `updated` falls back to a valid `created`, not to nothing", () => {
  // The `p.updated || p.created` chain resolved BEFORE the plausibility test, so one bad
  // `updated:` also threw away a perfectly good `created:` and dropped the page to the
  // git floor — or, with no git at all, to undated. The good stamp must survive the bad
  // one.
  const p = page({ updated: dayOffset(400 * 24 * HOUR), created: "2026-03-09" });
  expect(pageTimeMs(p)).toBe(Date.parse("2026-03-09"));
  expect(pageDateLabel(p)).toBe("2026-03-09");
  expect(pageDateKind(p)).toBe("updated");
  // …so it outranks a page with an older creation date instead of sinking below it.
  const older = page({ name: "older", created: "2026-01-02" });
  const ranked = sortPages([older, page({ ...p, name: "rescued" })], "updated");
  expect(ranked.map((q) => q.name)).toEqual(["rescued", "older"]);
});

test("pageTimeMs: an implausible `created` is not rescued by itself", () => {
  // The fallback re-tries `created` only when `updated` was the implausible one — a page
  // whose ONLY stamp is a bad `created:` still sorts as undated.
  const p = page({ created: dayOffset(400 * 24 * HOUR) });
  expect(pageTimeMs(p)).toBe(0);
  expect(pageDateLabel(p)).toBe("");
});

test("pageTimeMs: a future `updated` falls back to a valid frontmatter-less signal, not to nothing", () => {
  // An untracked page (no git) keeps its mtime rather than sorting as undated.
  const mtime = Date.parse("2026-07-11T09:00:00Z");
  const p = page({ updated: dayOffset(400 * 24 * HOUR), mtimeMs: mtime });
  expect(pageTimeMs(p)).toBe(mtime);
  expect(pageDateLabel(p)).toBe("2026-07-11");
});

test("pageAddedMs: an implausibly future frontmatter `created` is ignored too", () => {
  // Narrower hole than the update signal's — the min means a future stamp loses to any
  // real signal — but a page whose ONLY signal is the bad stamp would pin the top of
  // "Recently added" forever. Undated (0) is the honest answer there.
  const withGit = page({
    created: dayOffset(400 * 24 * HOUR),
    gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
  });
  expect(pageAddedMs(withGit)).toBe(Date.parse("2026-01-10T09:00:00Z"));
  expect(pageAddedLabel(withGit)).toBe("2026-01-10");
  const alone = page({ created: dayOffset(400 * 24 * HOUR) });
  expect(pageAddedMs(alone)).toBe(0);
  expect(pageAddedLabel(alone)).toBe("");
});

test("the future guard covers the git + mtime branches too, not only frontmatter", () => {
  // git's `%at` is the AUTHOR date (settable, and off whatever clock made the commit)
  // and an mtime can be stamped ahead by a bad clock — neither is an unimpeachable
  // "machine timestamp", so neither gets to outrank a real signal forever either.
  const now = Date.parse("2026-07-31T12:00:00Z");
  const real = Date.parse("2026-07-11T09:00:00Z");
  const born = Date.parse("2026-01-10T09:00:00Z"); // the git-creation floor
  const ahead = now + 400 * 24 * HOUR;

  // A future gitTouchedMs is ignored; the page keeps the frontmatter date it earned
  // (rather than the creation floor it would fall back to if both were dropped).
  const touched = page({ updated: "2026-07-11", gitCreatedMs: born, gitTouchedMs: ahead });
  expect(pageTimeMs(touched, now)).toBe(Date.parse("2026-07-11T00:00:00Z"));
  expect(pageDateLabel(touched, now)).toBe("2026-07-11");

  // Same for a dirty file's future mtime.
  const dirty = page({ updated: "2026-07-11", gitCreatedMs: born, gitDirty: true, mtimeMs: ahead });
  expect(pageDateLabel(dirty, now)).toBe("2026-07-11");

  // And for the no-git path, where mtime is otherwise trusted unconditionally.
  expect(pageTimeMs(page({ mtimeMs: ahead }), now)).toBe(0);

  // "Recently added": a future git creation date / birthtime is ignored the same way,
  // so the oldest SOUND signal wins rather than the bad one being folded into the min.
  const added = page({ gitCreatedMs: ahead, birthtimeMs: real });
  expect(pageAddedMs(added, now)).toBe(real);
  const allBad = page({ gitCreatedMs: ahead, birthtimeMs: ahead });
  expect(pageAddedMs(allBad, now)).toBe(0);

  // Past dates on every branch are untouched — no existing ordering moves.
  const sound = page({ gitCreatedMs: real, gitTouchedMs: Date.parse("2026-07-20T09:00:00Z") });
  expect(pageTimeMs(sound, now)).toBe(Date.parse("2026-07-20T09:00:00Z"));
});

test("anchorNow: a slow viewer clock is rescued by the server's scannedAt", () => {
  // This module is BUNDLED INTO THE BROWSER, so the `now` the guard compares against is
  // the VIEWER's clock. A viewer running >48h slow would judge every legitimate
  // frontmatter stamp in the wiki implausible at once and collapse the whole listing
  // onto its git floors. `anchorNow` is the fix: max(viewer clock, server scan instant).
  const server = Date.parse("2026-07-31T12:00:00Z");
  const slow = server - 30 * 24 * HOUR; // viewer clock a month behind
  const stamped = page({ updated: "2026-07-30" }); // a perfectly ordinary recent stamp

  // Unanchored, the recent stamp reads as ~30 days in the future and is dropped.
  expect(pageTimeMs(stamped, slow)).toBe(0);
  expect(pageDateLabel(stamped, slow)).toBe("");

  // Anchored, it is trusted again.
  const anchored = anchorNow(slow, server);
  expect(anchored).toBe(server);
  expect(pageTimeMs(stamped, anchored)).toBe(Date.parse("2026-07-30T00:00:00Z"));
  expect(pageDateLabel(stamped, anchored)).toBe("2026-07-30");
  expect(sortPages([stamped, page({ name: "old", updated: "2026-01-01" })], "updated", anchored)
    .map((p) => p.name)).toEqual([stamped.name, "old"]);

  // A FAST clock keeps its own larger value — max only ever makes the guard MORE
  // permissive, so it can never wrongly drop a stamp a correct clock would keep.
  const fast = server + 10 * 24 * HOUR;
  expect(anchorNow(fast, server)).toBe(fast);

  // A null/absent/non-finite scannedAt (older server, degraded response) degrades to
  // the bare clock — exactly the pre-anchor behavior.
  expect(anchorNow(slow, null)).toBe(slow);
  expect(anchorNow(slow, undefined)).toBe(slow);
  expect(anchorNow(slow, NaN)).toBe(slow);
});

test("pageHeaderDates + sortPages accept an explicit anchored now", () => {
  // Both used to read `Date.now()` internally, which on a slow-clocked viewer is the
  // very value that breaks the guard. The parameter is how the browser threads its
  // anchored instant in.
  const server = Date.parse("2026-07-31T12:00:00Z");
  const slow = server - 30 * 24 * HOUR;
  const p = page({ created: "2026-07-01", updated: "2026-07-30" });

  expect(pageHeaderDates(p, slow)).toEqual({ created: "2026-07-01" }); // updated dropped
  expect(pageHeaderDates(p, anchorNow(slow, server))).toEqual({
    created: "2026-07-01",
    updated: "2026-07-30",
  });
});

test("sortPages: updated un-collapses a sweep that flattened every mtime", () => {
  // The end-to-end shape of the regression: three plans all mtimed at the same sweep
  // instant, ordered by their real touch dates instead of alphabetically — with the
  // never-really-touched one falling back to creation and landing last.
  const sweep = Date.parse("2026-07-31T12:31:00Z");
  const plans = [
    page({ name: "stale", title: "Alpha", gitCreatedMs: Date.parse("2026-05-04T11:00:00Z") }),
    page({
      name: "mid",
      title: "Charlie",
      gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
      gitTouchedMs: Date.parse("2026-07-08T11:00:00Z"),
    }),
    page({
      name: "recent",
      title: "Bravo",
      gitCreatedMs: Date.parse("2026-01-10T09:00:00Z"),
      gitTouchedMs: Date.parse("2026-07-28T11:00:00Z"),
    }),
  ].map((p) => page({ ...p, mtimeMs: sweep }));
  expect(sortPages(plans, "updated").map((p) => p.name)).toEqual(["recent", "mid", "stale"]);
});

test("sortPages: updated ranks a frontmatter-less mimir page above older dated ones", () => {
  // The bug: mimir's blogs/plans/archive pages carry no frontmatter, so a
  // frontmatter-only sort key left them below every dated page regardless of
  // when they were actually written.
  const blog = page({
    name: "audit",
    title: "Auditing the AI shipping pipeline",
    relPath: "blogs/auditing-the-ai-shipping-pipeline.md",
    mtimeMs: Date.parse("2026-07-11T09:00:00Z"),
  });
  expect(sortPages([...PAGES, blog], "updated").map((p) => p.name)).toEqual([
    "audit",
    "rag",
    "gym",
    "anthropic",
  ]);
});

test("sortPages: equal recency falls back to title for a stable order", () => {
  const a = page({ name: "a", title: "Bravo", updated: "2026-05-01" });
  const b = page({ name: "b", title: "Alpha", updated: "2026-05-01" });
  expect(sortPages([a, b], "updated").map((p) => p.name)).toEqual(["b", "a"]);
});

test("pageAddedMs: frontmatter-less pages rank by birthtime, not mtime", () => {
  // The point of "Recently added": a sweep that edits many pages bumps every
  // mtime but leaves birthtimes alone, so new pages stay distinguishable.
  const p = page({
    mtimeMs: Date.parse("2026-07-23T09:00:00Z"),
    birthtimeMs: Date.parse("2026-07-11T09:00:00Z"),
  });
  expect(pageAddedMs(p)).toBe(Date.parse("2026-07-11T09:00:00Z"));
  expect(pageAddedLabel(p)).toBe("2026-07-11");
});

test("pageAddedMs: takes the OLDER of birthtime and frontmatter created", () => {
  // A re-checked-out wiki recreates every file — the fresh birthtime is a lie
  // the older frontmatter `created` corrects.
  const recloned = page({ created: "2026-01-01", birthtimeMs: Date.parse("2026-07-20T10:00:00Z") });
  expect(pageAddedMs(recloned)).toBe(Date.parse("2026-01-01"));
  expect(pageAddedLabel(recloned)).toBe("2026-01-01");
});

test("pageAddedMs: no signals is 0 and shows no date", () => {
  expect(pageAddedMs(page({}))).toBe(0);
  expect(pageAddedLabel(page({}))).toBe("");
});

test("pageAddedLabel: a winning frontmatter created is echoed verbatim", () => {
  expect(pageAddedLabel(page({ created: "2026-06-01" }))).toBe("2026-06-01");
});

test("pageAddedMs: the git creation date beats a birthtime a sweep reset", () => {
  // The bug this field exists for: mimir's 2026-07-31 plan-status backfill rewrote
  // 148 files via temp-file+rename, resetting every birthtime to that day. With no
  // frontmatter `created` there was nothing left to correct it, so every plan
  // reported the same creation day and the sort collapsed to title order.
  const swept = page({
    gitCreatedMs: Date.parse("2026-05-04T11:00:00Z"),
    birthtimeMs: Date.parse("2026-07-31T12:31:00Z"),
    mtimeMs: Date.parse("2026-07-31T12:31:00Z"),
  });
  expect(pageAddedMs(swept)).toBe(Date.parse("2026-05-04T11:00:00Z"));
  expect(pageAddedLabel(swept)).toBe("2026-05-04");
});

test("pageAddedMs: a truer frontmatter created still beats git's import date", () => {
  // Neither signal dominates the other, which is why it's a min and not a priority
  // order: a page hand-imported into the wiki has a git date no older than the
  // import, while its frontmatter remembers when it was actually written.
  const imported = page({
    created: "2026-01-20",
    gitCreatedMs: Date.parse("2026-05-04T11:00:00Z"),
    birthtimeMs: Date.parse("2026-07-31T12:31:00Z"),
  });
  expect(pageAddedMs(imported)).toBe(Date.parse("2026-01-20"));
  expect(pageAddedLabel(imported)).toBe("2026-01-20");
});

test("pageAddedMs: an untracked page falls back to birthtime unchanged", () => {
  // No git date (brand-new file, or a non-git wiki) ⇒ exactly the old behavior.
  const fresh = page({ birthtimeMs: Date.parse("2026-07-31T12:31:00Z") });
  expect(pageAddedMs(fresh)).toBe(Date.parse("2026-07-31T12:31:00Z"));
  expect(pageAddedLabel(fresh)).toBe("2026-07-31");
});

test("pageAddedMs: a git date alone carries a page with no other signal", () => {
  const p = page({ gitCreatedMs: Date.parse("2026-06-15T08:00:00Z") });
  expect(pageAddedMs(p)).toBe(Date.parse("2026-06-15T08:00:00Z"));
  expect(pageAddedLabel(p)).toBe("2026-06-15");
});

test("sortPages: git dates un-collapse a sweep that flattened every birthtime", () => {
  // The end-to-end shape of the mimir regression: three plans, all birthtimed and
  // mtimed at the same sweep instant, ordered correctly by their git dates instead
  // of alphabetically.
  const sweep = Date.parse("2026-07-31T12:31:00Z");
  const plans = [
    page({ name: "old", title: "Alpha", gitCreatedMs: Date.parse("2026-05-04T11:00:00Z") }),
    page({ name: "mid", title: "Charlie", gitCreatedMs: Date.parse("2026-07-08T11:00:00Z") }),
    page({ name: "new", title: "Bravo", gitCreatedMs: Date.parse("2026-07-28T11:00:00Z") }),
  ].map((p) => page({ ...p, birthtimeMs: sweep, mtimeMs: sweep }));
  expect(sortPages(plans, "created").map((p) => p.name)).toEqual(["new", "mid", "old"]);
});

test("sortPages: created orders by added date and ignores updated/mtime churn", () => {
  const withBirth = PAGES.map((p) =>
    // Everything mass-touched today; anthropic (created 2026-01-15) still ranks
    // between gym (02-01) and rag (01-01) by its creation date alone.
    page({ ...p, mtimeMs: Date.parse("2026-07-23T09:00:00Z") }),
  );
  expect(sortPages(withBirth, "created").map((p) => p.name)).toEqual(["gym", "anthropic", "rag"]);
});

test("sortPages: created sinks meta pages (index/log/CLAUDE) to the bottom", () => {
  // Every sweep rewrites these, so a fresh birthtime there is churn, not new
  // content — they must not squat on top of "Recently added".
  const log = page({ name: "log", title: "Log", relPath: "log.md", birthtimeMs: Date.parse("2026-07-23T09:00:00Z") });
  const idx = page({ name: "index", title: "Index", relPath: "plans/index.md", birthtimeMs: Date.parse("2026-07-23T09:00:00Z") });
  expect(sortPages([log, idx, ...PAGES], "created").map((p) => p.name).slice(-2)).toEqual(["index", "log"]);
});

test("sortPages: updated sinks meta pages (index/log/CLAUDE) to the bottom", () => {
  // Nearly every wiki write touches log.md and index.md, so on any recency signal
  // they sat on top of "Recently updated", above the page that actually changed.
  const t = (h: number) => Date.parse("2026-07-23T09:00:00Z") + h * 3_600_000;
  const log = page({ name: "log", title: "Log", relPath: "log.md", mtimeMs: t(2) });
  const idx = page({ name: "index", title: "Index", relPath: "plans/index.md", mtimeMs: t(1) });
  const claude = page({ name: "CLAUDE", title: "Claude", relPath: "CLAUDE.md", mtimeMs: t(1) });
  const ranked = sortPages([claude, idx, log, ...PAGES], "updated", t(3)).map((p) => p.name);
  expect(ranked.slice(0, 3)).toEqual(["rag", "gym", "anthropic"]);
  // Among themselves: recency first (log is newest), then title for the tie.
  expect(ranked.slice(-3)).toEqual(["log", "CLAUDE", "index"]);
});

test("sortPages: created lifts a brand-new frontmatter-less page to the top", () => {
  const fresh = page({
    name: "fresh",
    title: "Fresh page",
    birthtimeMs: Date.parse("2026-07-22T09:00:00Z"),
    mtimeMs: Date.parse("2026-07-22T09:00:00Z"),
  });
  expect(sortPages([...PAGES, fresh], "created").map((p) => p.name)[0]).toBe("fresh");
});

test("pageFolder: top-level segment, ROOT_FOLDER for wiki-root pages", () => {
  expect(pageFolder(page({ relPath: "blogs/muninn-x.md" }))).toBe("blogs");
  expect(pageFolder(page({ relPath: "archive/muninn/report.md" }))).toBe("archive");
  expect(pageFolder(page({ relPath: "index.md" }))).toBe(ROOT_FOLDER);
});

test("filterPages: folder facet, including the root sentinel", () => {
  const pages = [
    page({ name: "blog", relPath: "blogs/a.md" }),
    page({ name: "plan", relPath: "plans/b.md" }),
    page({ name: "index", relPath: "index.md" }),
  ];
  expect(filterPages(pages, { ...NO_FILTER, folder: "blogs" }).map((p) => p.name)).toEqual(["blog"]);
  expect(filterPages(pages, { ...NO_FILTER, folder: ROOT_FOLDER }).map((p) => p.name)).toEqual([
    "index",
  ]);
  expect(filterPages(pages, { ...NO_FILTER, folder: "" })).toHaveLength(3);
});

test("folderCounts: honors the domain filter", () => {
  const pages = [
    page({ relPath: "blogs/a.md", domain: "ai" }),
    page({ relPath: "blogs/b.md", domain: "ai" }),
    page({ relPath: "life/c.md", domain: "life" }),
    page({ relPath: "index.md", domain: "ai" }),
  ];
  expect(folderCounts(pages, "")).toEqual({ blogs: 2, life: 1, [ROOT_FOLDER]: 1 });
  expect(folderCounts(pages, "ai")).toEqual({ blogs: 2, [ROOT_FOLDER]: 1 });
});

test("sortPages: does not mutate input", () => {
  const before = PAGES.map((p) => p.name);
  sortPages(PAGES, "title");
  expect(PAGES.map((p) => p.name)).toEqual(before);
});

test("typeCounts: honors domain filter", () => {
  expect(typeCounts(PAGES, "")).toEqual({ concept: 1, note: 1, entity: 1 });
  expect(typeCounts(PAGES, "ai")).toEqual({ concept: 1, entity: 1 });
});

test("tagCounts: honors domain + type filters", () => {
  expect(tagCounts(PAGES, "", "")).toEqual({ search: 1, llm: 2, health: 1, org: 1 });
  expect(tagCounts(PAGES, "ai", "entity")).toEqual({ llm: 1, org: 1 });
});

// ── Facet option lists ───────────────────────────────────────────────
// The rule the folder picker + the type and status chip rows share: a control
// must never delete the filter that is currently emptying its own list.

test("facetKeys offers exactly the present keys when nothing is active", () => {
  expect(facetKeys({ plans: 3, blogs: 1 }, "")).toEqual(["plans", "blogs"]);
});

test("facetKeys unions the ACTIVE key in at count 0", () => {
  // The regression: a domain switch (or a background listing refresh) that zeroes
  // the active folder/type used to drop its option entirely — leaving an empty
  // list with no visible way back.
  expect(facetKeys({ plans: 3 }, "archive")).toEqual(["plans", "archive"]);
  // …and it is not duplicated when it IS present.
  expect(facetKeys({ plans: 3, archive: 2 }, "archive")).toEqual(["plans", "archive"]);
});

test("facetKeys drops explicit zero counts but keeps the active one", () => {
  expect(facetKeys({ plans: 3, blogs: 0 }, "")).toEqual(["plans"]);
  expect(facetKeys({ plans: 3, blogs: 0 }, "blogs")).toEqual(["plans", "blogs"]);
});

test("facetKeys on an empty scope still offers the active key", () => {
  expect(facetKeys({}, "archive")).toEqual(["archive"]);
  expect(facetKeys({}, "")).toEqual([]);
});

// ── Plan-status facet ────────────────────────────────────────────────
// Two INDEPENDENT axes: `plan_status` (has it started / is it finished) and
// `followups` (is anything left over). A shipped plan with open follow-ups is the
// case that keeps them from being collapsed into one vocabulary.
const PLAN_PAGES: WikiListing[] = [
  page({ name: "a", type: "plan", plan_status: "shipped", followups: "open" }),
  page({ name: "b", type: "plan", plan_status: "shipped", followups: "none" }),
  page({ name: "c", type: "plan", plan_status: "in-flight" }),
  page({ name: "d", type: "plan", plan_status: "blocked", followups: "open" }),
  page({ name: "e", type: "report", plan_status: "shipped", domain: "life" }),
  page({ name: "f", type: "plan" }), // no plan_status at all — the mid-backfill page
];

test("filterPages: status facet matches the exact plan_status", () => {
  expect(filterPages(PLAN_PAGES, { ...NO_FILTER, status: "shipped" }).map((p) => p.name)).toEqual([
    "a",
    "b",
    "e",
  ]);
  expect(filterPages(PLAN_PAGES, { ...NO_FILTER, status: "blocked" }).map((p) => p.name)).toEqual([
    "d",
  ]);
  // A page with no plan_status is never matched by a status filter.
  expect(filterPages(PLAN_PAGES, { ...NO_FILTER, status: "proposed" })).toHaveLength(0);
});

test("pageFollowups: absent reads as none", () => {
  expect(pageFollowups(page({}))).toBe("none");
  expect(pageFollowups(page({ followups: "none" }))).toBe("none");
  expect(pageFollowups(page({ followups: "open" }))).toBe("open");
});

test("filterPages: follow-ups facet, with absent folded to none", () => {
  expect(filterPages(PLAN_PAGES, { ...NO_FILTER, followups: "open" }).map((p) => p.name)).toEqual([
    "a",
    "d",
  ]);
  // `none` covers both the explicit value and every page that declared nothing.
  expect(filterPages(PLAN_PAGES, { ...NO_FILTER, followups: "none" }).map((p) => p.name)).toEqual([
    "b",
    "c",
    "e",
    "f",
  ]);
});

test("filterPages: status and follow-ups are independent axes that AND together", () => {
  // The whole reason for two facets: "shipped but with loose ends" is a real query.
  const res = filterPages(PLAN_PAGES, { ...NO_FILTER, status: "shipped", followups: "open" });
  expect(res.map((p) => p.name)).toEqual(["a"]);
});

test("statusCounts: honors domain + type, skips pages without a status", () => {
  expect(statusCounts(PLAN_PAGES, "", "")).toEqual({ shipped: 3, "in-flight": 1, blocked: 1 });
  // `e` is the only life page; `f` carries no status and is counted nowhere.
  expect(statusCounts(PLAN_PAGES, "life", "")).toEqual({ shipped: 1 });
  expect(statusCounts(PLAN_PAGES, "", "plan")).toEqual({ shipped: 2, "in-flight": 1, blocked: 1 });
});

test("followupCount: open only, same domain + type scoping as statusCounts", () => {
  expect(followupCount(PLAN_PAGES, "", "")).toBe(2);
  expect(followupCount(PLAN_PAGES, "life", "")).toBe(0);
  expect(followupCount(PLAN_PAGES, "", "report")).toBe(0);
});

test("hasPlanStatus: the facet gate — one status opens it, none keeps it hidden", () => {
  expect(hasPlanStatus(PLAN_PAGES)).toBe(true);
  // A wiki without the convention (jarvis) — and mimir before the backfill.
  expect(hasPlanStatus(PAGES)).toBe(false);
  expect(hasPlanStatus([])).toBe(false);
  // An invalid value is dropped server-side, so such a page arrives status-less
  // and must NOT open the facet — presence is validity for this gate.
  expect(hasPlanStatus([page({ followups: "open" })])).toBe(false);
});

test("domainFacetVisible: only a wiki spanning both domains gets the row", () => {
  // Every wiki but jarvis's derives `ai` for every page (no life/ subtree), so the
  // three chips can only narrow the list to itself or to nothing.
  expect(domainFacetVisible([page({ name: "a" }), page({ name: "b" })])).toBe(false);
  expect(domainFacetVisible([])).toBe(false);
  expect(domainFacetVisible([page({ name: "a" }), page({ name: "b", domain: "life" })])).toBe(true);
  // A wiki entirely under life/ is one domain too — the row would be just as inert.
  expect(domainFacetVisible([page({ name: "a", domain: "life" })])).toBe(false);
});

test("STATUS_ORDER has not drifted from the store's PLAN_STATUS_VALUES", () => {
  expect(STATUS_ORDER).toEqual([...PLAN_STATUS_VALUES]);
});

test("waiting on you: count, filter and facet gate, independent of the other axes", () => {
  const pages = [
    page({ name: "a", movesYou: 2, domain: "ai", type: "plan" }),
    page({ name: "b", movesYou: 1, domain: "life", type: "note" }),
    page({ name: "c", followups: "open" }),
  ];
  expect(waitingCount(pages, "", "")).toBe(2);
  expect(waitingCount(pages, "life", "")).toBe(1);
  expect(waitingCount(pages, "", "plan")).toBe(1);
  expect(filterPages(pages, { ...NO_FILTER, waiting: "you" }).map((p) => p.name)).toEqual(["a", "b"]);
  expect(filterPages(pages, { ...NO_FILTER, waiting: "you", followups: "open" })).toEqual([]);
  // A wiki whose only signal is a you lane still gets the row with its toggle.
  expect(statusFacetVisible([page({ name: "w", movesYou: 1 })])).toBe(true);
  expect(statusFacetVisible([page({ name: "w", movesYou: 0 })])).toBe(false);
  // On a shared instance the you axis is personal to nobody: it opens no row.
  expect(statusFacetVisible([page({ name: "w", movesYou: 1 })], false)).toBe(false);
  expect(statusFacetVisible([page({ name: "w", movesYou: 1, followups: "open" })], false)).toBe(true);
});

test("statusFacetVisible: opens on EITHER axis, so ⚑ flags are never orphaned", () => {
  expect(statusFacetVisible(PLAN_PAGES)).toBe(true);
  // A wiki using neither axis (jarvis, melosys-kode-wiki) stays exactly as before.
  expect(statusFacetVisible(PAGES)).toBe(false);
  expect(statusFacetVisible([])).toBe(false);
  // The bug this predicate fixes: follow-ups WITHOUT any plan_status. The rows
  // render ⚑ flags regardless, so the row carrying their legend + toggle must show.
  const followupsOnly = [page({ name: "x", followups: "open" }), page({ name: "y" })];
  expect(hasPlanStatus(followupsOnly)).toBe(false);
  expect(statusFacetVisible(followupsOnly)).toBe(true);
  // …but a wiki whose only declaration is `followups: none` has nothing to offer.
  expect(statusFacetVisible([page({ name: "z", followups: "none" })])).toBe(false);
});

test("STATUS_ORDER drives the chip order, with an unknown status appended", () => {
  // The chip row unions the enum order with what's present (same helper the type
  // row uses), so a value a future server adds surfaces instead of vanishing.
  const present = ["shipped", "blocked", "retired", "proposed"];
  expect(connectionTypeOrder(present, STATUS_ORDER)).toEqual([
    "proposed",
    "blocked",
    "shipped",
    "retired",
  ]);
});

test("hasTypedHubs: true with ≥2 non-note types, false for untyped/single-type wikis", () => {
  expect(hasTypedHubs(PAGES)).toBe(true); // concept + entity → 2 non-note types
  const untyped: WikiListing[] = [
    page({ name: "a", type: "note", backlinkCount: 3 }),
    page({ name: "b", type: "note", backlinkCount: 1 }),
  ];
  expect(hasTypedHubs(untyped)).toBe(false);
  // A single non-note type isn't enough of an ontology — falls back to the cross-type hub.
  const singleType: WikiListing[] = [
    page({ name: "c1", type: "concept" }),
    page({ name: "n1", type: "note" }),
  ];
  expect(hasTypedHubs(singleType)).toBe(false);
  // A wiki with custom types (mimir) counts them.
  const mimir: WikiListing[] = [
    page({ name: "s", type: "subsystem" }),
    page({ name: "p", type: "plan" }),
  ];
  expect(hasTypedHubs(mimir)).toBe(true);
});

test("mergeWikiTypes: no config yields exactly today's constants (jarvis byte-identity)", () => {
  const merged = mergeWikiTypes(null, ["concept", "entity", "source", "note"]);
  // The whole point of the byte-identity guarantee: order + labels === the constants.
  expect(merged.order).toEqual(TYPE_ORDER);
  expect(merged.labels).toEqual(TYPE_LABEL);
  // …and it's a copy, not the shared constant (client mutates the stored list).
  expect(merged.order).not.toBe(TYPE_ORDER);
  expect(merged.labels).not.toBe(TYPE_LABEL);
});

test("mergeWikiTypes: custom types append after standards, only when present, with labels", () => {
  const config = {
    typeMap: {
      projects: "subsystem",
      plans: "plan",
      archive: "report",
      flows: "concept", // standard target — no duplicate appended
      reading: "source",
    },
    typeLabels: { subsystem: "Subsystems", plan: "Plans", report: "Reports", repo: "Repos" },
  };
  // `repo` is declared (typeLabels) but no page carries it → excluded (count 0).
  const merged = mergeWikiTypes(config, ["concept", "subsystem", "plan", "report", "note"]);
  expect(merged.order).toEqual([
    ...TYPE_ORDER, // standards first, in canonical order
    "subsystem",
    "plan",
    "report",
  ]);
  expect(merged.labels.subsystem).toBe("Subsystems");
  expect(merged.labels.report).toBe("Reports");
  expect(merged.labels).not.toHaveProperty("repo"); // absent type → no label added
  expect(merged.labels.concept).toBe("Concepts"); // standard labels untouched
});

test("mergeWikiTypes: a declared defaultType joins the ordered list", () => {
  // The `memory` wiki's shape: the type every untyped page falls back to is
  // introduced by `defaultType`, and without it in `candidates` the type facet
  // would carry 32 pages the ordered list never mentions.
  const config = { typeMap: {}, typeLabels: { "memory-index": "Memory index" }, defaultType: "memory-index" };
  const merged = mergeWikiTypes(config, ["project", "memory-index"]);
  expect(merged.order).toEqual([...TYPE_ORDER, "memory-index"]);
  expect(merged.labels["memory-index"]).toBe("Memory index");
  // Declared with no label of its own → title-cased slug, like a typeMap value.
  const bare = mergeWikiTypes({ typeMap: {}, typeLabels: {}, defaultType: "memo" }, ["memo"]);
  expect(bare.order).toEqual([...TYPE_ORDER, "memo"]);
  expect(bare.labels.memo).toBe("Memo");
});

test("filterPages: the query matches the displayTitle and the relPath", () => {
  // Both are what the reader can SEE on a colliding row (`muninn/MEMORY`) and in
  // its URL — typing either and getting nothing back reads as a broken search.
  const pages = [
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "muninn/MEMORY", relPath: "-Users-x-muninn/memory/MEMORY.md" }),
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "mimir/MEMORY", relPath: "-Users-x-mimir/memory/MEMORY.md" }),
  ];
  const byDisplay = filterPages(pages, { ...NO_FILTER, q: "muninn/mem" });
  expect(byDisplay.map((p) => p.displayTitle)).toEqual(["muninn/MEMORY"]);
  // A relPath match needs a `/` in the query (see the segment-prefix test below).
  const byRel = filterPages(pages, { ...NO_FILTER, q: "-users-x-mimir/" });
  expect(byRel.map((p) => p.displayTitle)).toEqual(["mimir/MEMORY"]);
  // The plain title still matches both, as before.
  expect(filterPages(pages, { ...NO_FILTER, q: "memory" })).toHaveLength(2);
});

test("filterPages: the relPath clause is a PATH query only, matched at segment boundaries", () => {
  // Measured on the memory wiki before this rule: `MEM` returned 290 of 290 rows,
  // because every relPath contains `memory/` — the free-text search was useless on
  // the one wiki the relPath clause was added for. A query with no `/` in it is not
  // a path query, and a path query only means anything anchored at a segment.
  const pages = [
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "muninn/MEMORY", relPath: "-Users-x-muninn/memory/MEMORY.md" }),
    page({ name: "notes", title: "notes", relPath: "-Users-x-huginn/memory/notes.md" }),
    page({ name: "plan", title: "plan", relPath: "archive/muninn/plan.md" }),
  ];
  const q = (s: string) => filterPages(pages, { ...NO_FILTER, q: s }).map((p) => p.name);

  // No `/` ⇒ the relPath is not consulted at all. `mem` still finds the page whose
  // NAME says MEMORY, and nothing else — not the two whose path merely contains it.
  expect(q("mem")).toEqual(["MEMORY"]);
  // A path query anchored at a `/` boundary (or at the start of the relPath).
  expect(q("memory/")).toEqual(["MEMORY", "notes"]);
  expect(q("muninn/plan")).toEqual(["plan"]);
  expect(q("-users-x-muninn/mem")).toEqual(["MEMORY"]);
  // …and MID-SEGMENT is not a match: `x-muninn/` starts inside a segment.
  expect(q("x-muninn/")).toEqual([]);
  // A `/` query still falls through to the other fields — the displayTitle here.
  expect(q("muninn/MEMORY")).toEqual(["MEMORY"]);
});

test("shortGraphLabel truncates the STEM, never the middle of a prefix", () => {
  // The mini-graph's node labels are `displayTitleOf`, which on a colliding page
  // is `<prefix>/<stem>` — and a widened prefix is long. A plain head-slice cut
  // `-Users-rune-source-private-muninn/memory/MEMORY` to `-Users-rune-so…`, i.e.
  // every colliding node on the page rendered the SAME label.
  expect(shortGraphLabel("MEMORY", 15)).toBe("MEMORY");
  expect(shortGraphLabel("muninn/MEMORY", 15)).toBe("muninn/MEMORY");
  const wide = shortGraphLabel("-Users-rune-source-private-muninn/memory/MEMORY", 15);
  expect(wide).toBe("-Users-…/MEMORY");
  expect(wide.length).toBeLessThanOrEqual(15);
  // The STEM survives whole — that is the part a plain head-slice destroyed.
  expect(wide.endsWith("/MEMORY")).toBe(true);
  // A stem that cannot fit on its own drops the prefix rather than spending the
  // budget on an ellipsis that says nothing.
  expect(shortGraphLabel("archive/huginn/wiki-collection-pattern", 15)).toBe("wiki-collectio…");
  // …and so does a prefix that would survive as a single character: mimir's
  // `projects/yggdrasil/architecture` reads better whole-stemmed than as
  // `p…/architecture`.
  expect(shortGraphLabel("projects/yggdrasil/architecture", 15)).toBe("architecture");
  // No prefix at all: unchanged head-slice behaviour.
  expect(shortGraphLabel("a-very-long-page-name", 15)).toBe("a-very-long-pa…");
});

test("sortPages: title sort and every tiebreaker use the DISPLAYED title", () => {
  // Sorting 30 rows all reading `MEMORY` by `title` is an arbitrary order the
  // reader cannot predict; sorting them by what is on screen is alphabetical.
  const pages = [
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "muninn/MEMORY", relPath: "a/MEMORY.md" }),
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "aksje/MEMORY", relPath: "b/MEMORY.md" }),
    page({ name: "MEMORY", title: "MEMORY", displayTitle: "mimir/MEMORY", relPath: "c/MEMORY.md" }),
  ];
  expect(sortPages(pages, "title").map((p) => p.displayTitle)).toEqual([
    "aksje/MEMORY",
    "mimir/MEMORY",
    "muninn/MEMORY",
  ]);
  // The recency tiebreaker too — same day, so the title comparator decides.
  const dated = pages.map((p) => ({ ...p, updated: "2026-08-01" }));
  expect(sortPages(dated, "updated", Date.parse("2026-08-05")).map((p) => p.displayTitle)).toEqual([
    "aksje/MEMORY",
    "mimir/MEMORY",
    "muninn/MEMORY",
  ]);
});

test("hubTypeList excludes the wiki's defaultType bucket", () => {
  // MEASURED on the memory wiki (2026-08-20): `memory-index` is 32 pages of which
  // exactly ONE carries a backlink (max 1). A "Top Memory index by connections"
  // section is therefore 31 zero-backlink cards — degenerate for the same reason
  // explainers are excluded. `defaultType` names the pages NOTHING typed, so it is
  // a leftovers bucket by construction; the type facet and the Atlas column it was
  // added for are untouched.
  const pages = [
    page({ type: "project" }),
    page({ type: "reference" }),
    page({ type: "memory-index" }),
  ];
  const order = ["project", "reference", "memory-index"];
  expect(hubTypeList(pages, order, "memory-index")).toEqual(["project", "reference"]);
  // No defaultType declared ⇒ byte-identical to before, on every other wiki.
  expect(hubTypeList(pages, order)).toEqual(["project", "reference", "memory-index"]);
});

test("displayTitleOf: the store's disambiguated title wins, else the plain one", () => {
  expect(displayTitleOf({ title: "MEMORY", displayTitle: "muninn/MEMORY" })).toBe("muninn/MEMORY");
  expect(displayTitleOf({ title: "Creatine" })).toBe("Creatine");
  expect(displayTitleOf({ title: "Creatine", displayTitle: "" })).toBe("Creatine");
});

test("breadcrumbLeaf drops a prefix the folder crumb above it already says", () => {
  // MEASURED live on the memory wiki: the folder crumb renders the folder LABEL
  // (`muninn`) and the disambiguated title's prefix IS that label, so the trail
  // read `memory / muninn / muninn/MEMORY`.
  expect(breadcrumbLeaf({ title: "MEMORY", displayTitle: "muninn/MEMORY" }, "muninn")).toBe("MEMORY");
  // mimir's shape is NOT redundant — the folder crumb is `projects`, the prefix is
  // the subsystem — so nothing is dropped.
  expect(
    breadcrumbLeaf({ title: "architecture", displayTitle: "yggdrasil/architecture" }, "projects"),
  ).toBe("yggdrasil/architecture");
  // Only a WHOLE leading segment counts, and only the first one.
  expect(breadcrumbLeaf({ title: "x", displayTitle: "muninnish/x" }, "muninn")).toBe("muninnish/x");
  expect(breadcrumbLeaf({ title: "x", displayTitle: "a/b/x" }, "a")).toBe("b/x");
  // No displayTitle / no folder ⇒ the plain title, exactly as before.
  expect(breadcrumbLeaf({ title: "Creatine" }, "sources")).toBe("Creatine");
  expect(breadcrumbLeaf({ title: "x", displayTitle: "a/x" }, "")).toBe("a/x");
});

test("folderLabelOf: configured label, else the folder's own name", () => {
  const labels = { "-Users-x-muninn": "muninn" };
  expect(folderLabelOf("-Users-x-muninn", labels)).toBe("muninn");
  expect(folderLabelOf("plans", labels)).toBe("plans");
  expect(folderLabelOf("plans", {})).toBe("plans");
  // Own-key guard — a folder named `constructor` must not read the prototype.
  expect(folderLabelOf("constructor", {})).toBe("constructor");
});

test("mergeWikiTypes: a typeMap-only custom type falls back to a title-cased label", () => {
  const config = { typeMap: { widgets: "widget" }, typeLabels: {} };
  const merged = mergeWikiTypes(config, ["widget"]);
  expect(merged.order).toEqual([...TYPE_ORDER, "widget"]);
  expect(merged.labels.widget).toBe("Widget");
});

test("hubTypeList: non-note, non-explainer types present, ordered by the merged list", () => {
  const order = [...TYPE_ORDER, "subsystem", "plan"];
  const pages: WikiListing[] = [
    page({ type: "subsystem" }),
    page({ type: "plan" }),
    page({ type: "concept" }),
    page({ type: "explainer" }), // excluded — explainers never join the link graph
    page({ type: "note" }), // excluded — the fallback type
  ];
  expect(hubTypeList(pages, order)).toEqual(["concept", "subsystem", "plan"]);
});

test("hubTypeList: a type present but missing from the order is appended (alpha)", () => {
  const pages: WikiListing[] = [page({ type: "zeta" }), page({ type: "alpha" })];
  // Neither is in TYPE_ORDER → both are extras, alpha-sorted.
  expect(hubTypeList(pages, TYPE_ORDER)).toEqual(["alpha", "zeta"]);
});

test("connectionTypeOrder: stored order first, then extras present in items (alpha)", () => {
  const order = [...TYPE_ORDER, "subsystem"];
  // `plan` is a real custom type NOT in the stored order (late/empty stored list) —
  // it must still be grouped, never dropped (the :918 regression case).
  const itemTypes = ["subsystem", "concept", "plan", "note"];
  expect(connectionTypeOrder(itemTypes, order)).toEqual([
    "concept",
    "note",
    "subsystem",
    "plan", // extra, appended so its neighbor is never dropped
  ]);
});

test("connectionTypeOrder: empty stored order still surfaces every present type", () => {
  expect(connectionTypeOrder(["plan", "concept"], [])).toEqual(["concept", "plan"]);
});

test("topPages: type predicate filters and sorts by backlinkCount desc, honors limit", () => {
  const pages: WikiListing[] = [
    page({ name: "c1", type: "concept", backlinkCount: 2 }),
    page({ name: "c2", type: "concept", backlinkCount: 8 }),
    page({ name: "n1", type: "note", backlinkCount: 99 }),
  ];
  expect(topPages(pages, (p) => p.type === "concept").map((p) => p.name)).toEqual(["c2", "c1"]);
  expect(topPages(pages, (p) => p.type === "concept", 1).map((p) => p.name)).toEqual(["c2"]);
});

test("topPages: backlinked-only predicate (untyped fallback) drops orphans", () => {
  const pages: WikiListing[] = [
    page({ name: "hub", type: "note", backlinkCount: 7 }),
    page({ name: "mid", type: "note", backlinkCount: 3 }),
    page({ name: "orphan", type: "note", backlinkCount: 0 }),
  ];
  expect(topPages(pages, (p) => p.backlinkCount > 0).map((p) => p.name)).toEqual(["hub", "mid"]);
  // Nothing linked → empty (drives the muted empty-state in hubsHtml).
  const none: WikiListing[] = [page({ name: "x", type: "note", backlinkCount: 0 })];
  expect(topPages(none, (p) => p.backlinkCount > 0)).toEqual([]);
});

test("sanitizeColorToken accepts strict hex color tokens", () => {
  for (const v of ["#abc", "#abcd", "#a1b2c3", "#a1b2c3d4", "#FFF", "  #6c63ff  "]) {
    expect(sanitizeColorToken(v)).toBe(v.trim());
  }
});

test("sanitizeColorToken accepts rgb/rgba/hsl/hsla with numeric args", () => {
  for (const v of ["rgb(108, 99, 255)", "rgba(0,0,0,0.5)", "hsl(240, 100%, 60%)", "HSLA(240, 100%, 60%, 0.4)"]) {
    expect(sanitizeColorToken(v)).toBe(v);
  }
});

test("sanitizeColorToken drops named colors, functions with non-numeric args, and non-strings", () => {
  for (const v of ["red", "blue", "transparent", "var(--accent)", "url(x)", "#12", "#12345", "rgb(a,b,c)", "#xyz"]) {
    expect(sanitizeColorToken(v)).toBeUndefined();
  }
  expect(sanitizeColorToken(undefined)).toBeUndefined();
  expect(sanitizeColorToken(["#fff"])).toBeUndefined(); // frontmatter array value
  expect(sanitizeColorToken("")).toBeUndefined();
});

test("sanitizeColorToken drops a CSS-injection attempt (style-sink breakout)", () => {
  // The load-bearing security case: a value crafted to escape the <style> sink and
  // inject arbitrary rules must never survive validation.
  for (const attack of [
    "red;} body{display:none}",
    "#fff;} html{background:url(evil)}",
    "#fff</style><script>alert(1)</script>",
    "rgb(0,0,0);} .x{color:red",
    "#fff /* comment */",
  ]) {
    expect(sanitizeColorToken(attack)).toBeUndefined();
  }
});

// ── Project facet ─────────────────────────────────────────────────────
// The pages behind these: two projects, a project-less page, and a page whose
// project name PREFIXES another's so the exact-match rule has something to fail
// on.
const PROJECT_PAGES: WikiListing[] = [
  page({ name: "hub", relPath: "units/pomme-core.md", type: "repo", project: "pomme-core" }),
  page({ name: "a", relPath: "areas/pomme-core/a.md", type: "note", project: "pomme-core" }),
  page({ name: "b", relPath: "areas/pomme-core/b.md", type: "note", domain: "life", project: "pomme-core" }),
  page({ name: "c", relPath: "units/pomme-core-legacy.md", type: "repo", project: "pomme-core-legacy" }),
  page({ name: "loose", relPath: "notes/loose.md", type: "note" }),
];

test("filterPages narrows to one project, exactly — a prefix is a different project", () => {
  const got = filterPages(PROJECT_PAGES, { ...NO_FILTER, project: "pomme-core" }).map((p) => p.name);
  expect(got).toEqual(["hub", "a", "b"]);
  // `pomme-core-legacy` starts with `pomme-core-`, and must NOT be selected by it.
  expect(filterPages(PROJECT_PAGES, { ...NO_FILTER, project: "pomme-core-legacy" }).map((p) => p.name)).toEqual([
    "c",
  ]);
  // A project-less page is never selected by any project value, and an empty
  // filter selects everything including it.
  expect(filterPages(PROJECT_PAGES, NO_FILTER)).toHaveLength(5);
  expect(filterPages(PROJECT_PAGES, { ...NO_FILTER, project: "nope" })).toEqual([]);
});

test("filterPages ANDs project with the other axes", () => {
  // Only `a` is in pomme-core AND the ai domain AND type note.
  const got = filterPages(PROJECT_PAGES, {
    ...NO_FILTER,
    project: "pomme-core",
    domain: "ai",
    type: "note",
  }).map((p) => p.name);
  expect(got).toEqual(["a"]);
});

test("projectCounts scopes by domain, type and folder, and ignores project-less pages", () => {
  expect(projectCounts(PROJECT_PAGES, "", "", "")).toEqual({
    "pomme-core": 3,
    "pomme-core-legacy": 1,
  });
  // `b` is the only life page, so the ai scope drops it.
  expect(projectCounts(PROJECT_PAGES, "ai", "", "")).toEqual({
    "pomme-core": 2,
    "pomme-core-legacy": 1,
  });
  // type=repo keeps the two hub pages, one per project.
  expect(projectCounts(PROJECT_PAGES, "", "repo", "")).toEqual({
    "pomme-core": 1,
    "pomme-core-legacy": 1,
  });
  // folder=areas keeps the two pages under `areas/`, both pomme-core.
  expect(projectCounts(PROJECT_PAGES, "", "", "areas")).toEqual({ "pomme-core": 2 });
  // All three at once, and a scope that selects nothing is `{}` — not a zero row.
  expect(projectCounts(PROJECT_PAGES, "life", "note", "areas")).toEqual({ "pomme-core": 1 });
  expect(projectCounts(PROJECT_PAGES, "life", "repo", "")).toEqual({});
});

test("projectFacetVisible is the whole-wiki gate: one page carrying a project opens it", () => {
  expect(projectFacetVisible(PROJECT_PAGES)).toBe(true);
  // A wiki that declares no project rule: every page's `project` is absent.
  expect(projectFacetVisible([page({ name: "x" }), page({ name: "y" })])).toBe(false);
  expect(projectFacetVisible([])).toBe(false);
  // One page is enough — the gate is not a threshold.
  expect(projectFacetVisible([page({ name: "x" }), page({ name: "y", project: "solo" })])).toBe(true);
});

test("resolveProjectParam admits only a project the listing actually counts", () => {
  const projects = { "pomme-core": 3, "pomme-core-legacy": 1 };
  expect(resolveProjectParam("pomme-core", projects)).toBe("pomme-core");
  expect(resolveProjectParam("  pomme-core  ", projects)).toBe("pomme-core");
  // The stale-link rule: an unknown value CLEARS rather than emptying the list.
  expect(resolveProjectParam("nonexistent", projects)).toBe("");
  // Exact — a case variant has no chip that could be highlighted for it.
  expect(resolveProjectParam("Pomme-Core", projects)).toBe("");
  // Nothing asked for, nothing to answer.
  expect(resolveProjectParam(null, projects)).toBe("");
  expect(resolveProjectParam("", projects)).toBe("");
  expect(resolveProjectParam("   ", projects)).toBe("");
  // A wiki with no project rule (`{}`) and an older server (absent) both refuse.
  expect(resolveProjectParam("pomme-core", {})).toBe("");
  expect(resolveProjectParam("pomme-core", undefined)).toBe("");
  // A zero count is not membership either.
  expect(resolveProjectParam("gone", { gone: 0 })).toBe("");
  // …and an inherited key is not a project. Without the own-property test these
  // resolve truthy off Object.prototype and filter the list to nothing.
  expect(resolveProjectParam("toString", projects)).toBe("");
  expect(resolveProjectParam("constructor", projects)).toBe("");
});

test("urlWithProject appends the param and leaves a project-less URL untouched", () => {
  expect(urlWithProject("/wiki", "")).toBe("/wiki");
  expect(urlWithProject("/wiki?wiki=mimir", "")).toBe("/wiki?wiki=mimir");
  expect(urlWithProject("/wiki", "pomme-core")).toBe("/wiki?project=pomme-core");
  expect(urlWithProject("/wiki?wiki=mimir", "pomme-core")).toBe("/wiki?wiki=mimir&project=pomme-core");
  expect(urlWithProject("/wiki?wiki=mimir&view=atlas", "a b/c")).toBe(
    "/wiki?wiki=mimir&view=atlas&project=a%20b%2Fc",
  );
  expect(PROJECT_PARAM).toBe("project");
});

test("searchWithProject rewrites the param in place, preserving every other one", () => {
  expect(searchWithProject("?wiki=mimir", "pomme-core")).toBe("?wiki=mimir&project=pomme-core");
  // In place on an ARTICLE url — the relPath must survive, or a chip click
  // navigates the address bar off the page being read.
  expect(searchWithProject("?wiki=mimir&relPath=units%2Fx.md", "p")).toBe(
    "?wiki=mimir&relPath=units%2Fx.md&project=p",
  );
  // An existing value is replaced, not appended twice.
  expect(searchWithProject("?wiki=mimir&project=old", "new")).toBe("?wiki=mimir&project=new");
  // Clearing removes it…
  expect(searchWithProject("?wiki=mimir&project=old", "")).toBe("?wiki=mimir");
  // …and clearing the only param leaves no `?` at all.
  expect(searchWithProject("?project=old", "")).toBe("");
  expect(searchWithProject("", "")).toBe("");
});

test("projectHubPage names only the page whose own stem IS its project", () => {
  const hub = page({ relPath: "units/pomme-core.md", project: "pomme-core" });
  expect(projectHubPage(hub)).toBe("pomme-core");
  // `.mdx` and a nested folder are the same rule — the STEM is what is compared,
  // never the folder, so no client code names a layout.
  expect(projectHubPage(page({ relPath: "a/b/pomme-core.mdx", project: "pomme-core" }))).toBe("pomme-core");
  // Case-folded: a filename and a known-set spelling come from different places.
  expect(projectHubPage(page({ relPath: "units/Pomme-Core.md", project: "pomme-core" }))).toBe("pomme-core");
  // An ordinary member page of the project is NOT its hub.
  expect(projectHubPage(page({ relPath: "areas/pomme-core/a.md", project: "pomme-core" }))).toBeNull();
  // A stem that merely starts with the project name is not it either.
  expect(projectHubPage(page({ relPath: "units/pomme-core-legacy.md", project: "pomme-core" }))).toBeNull();
  // No project at all ⇒ no hub, whatever the stem says.
  expect(projectHubPage(page({ relPath: "units/pomme-core.md" }))).toBeNull();
});

test("articleUrl carries the active project into every pushed article URL", () => {
  // The bug this pins: an article URL built from wiki + relPath alone drops the
  // filter the rail is still under, so the pushed entry — and any reload or
  // share of it — describes a screen nobody is looking at.
  expect(articleUrl("mimir", "relPath", "units/x.md", "pomme-core")).toBe(
    "/wiki?wiki=mimir&relPath=units%2Fx.md&project=pomme-core",
  );
  expect(articleUrl("mimir", "page", "Alpha", "pomme-core")).toBe(
    "/wiki?wiki=mimir&page=Alpha&project=pomme-core",
  );
  // No filter ⇒ exactly the URL the reader shared before this facet existed.
  expect(articleUrl("mimir", "relPath", "units/x.md", "")).toBe("/wiki?wiki=mimir&relPath=units%2Fx.md");
  // The default wiki carries no `wiki=` key, and the project still rides.
  expect(articleUrl("", "relPath", "units/x.md", "")).toBe("/wiki?relPath=units%2Fx.md");
  expect(articleUrl("", "page", "Alpha", "pomme-core")).toBe("/wiki?page=Alpha&project=pomme-core");
  // Every one of the three values is encoded at its own sink.
  expect(articleUrl("w&x", "relPath", "a b/c&d.md", "p&q")).toBe(
    "/wiki?wiki=w%26x&relPath=a%20b%2Fc%26d.md&project=p%26q",
  );
});

test("projectParamNeedsRewrite deletes a present-but-blank project param", () => {
  // Absent param, no filter: today's link, left alone.
  expect(projectParamNeedsRewrite("?wiki=mimir", "")).toBe(false);
  expect(projectParamNeedsRewrite("", "")).toBe(false);
  // Absent param, a filter set: it has to be written.
  expect(projectParamNeedsRewrite("?wiki=mimir", "pomme-core")).toBe(true);
  // Present and already right: no rewrite, so a no-op change cannot re-encode
  // the reader's other params.
  expect(projectParamNeedsRewrite("?wiki=mimir&project=pomme-core", "pomme-core")).toBe(false);
  // Present and wrong.
  expect(projectParamNeedsRewrite("?project=old", "new")).toBe(true);
  // A non-canonical spelling of the SAME project is still a rewrite — the
  // resolver trimmed it, and the address bar should say what the chip says.
  expect(projectParamNeedsRewrite("?project=%20pomme-core", "pomme-core")).toBe(true);
  // The bug: a present param with no filter must be DELETED, and a blank value
  // is not a filter. `?project=` compared equal to "" and stayed in the URL.
  expect(projectParamNeedsRewrite("?wiki=mimir&project=", "")).toBe(true);
  expect(projectParamNeedsRewrite("?wiki=mimir&project=%20", "")).toBe(true);
  expect(projectParamNeedsRewrite("?project=old", "")).toBe(true);
});

test("projectFilterAfterListing adopts the URL at boot and only re-validates later", () => {
  const projects = { "pomme-core": 3, quill: 2 };
  // Boot: the deep link is the reader's request.
  expect(projectFilterAfterListing(true, "pomme-core", "", projects)).toBe("pomme-core");
  expect(projectFilterAfterListing(true, "nonexistent", "", projects)).toBe("");
  expect(projectFilterAfterListing(true, null, "quill", projects)).toBe("");
  // The bug: on a LATER listing the URL is ignored, so a background adopt (or
  // the one at the top of every navigation) cannot reset a filter the reader
  // set by clicking — not even to "" from a URL that never carried the param.
  expect(projectFilterAfterListing(false, null, "quill", projects)).toBe("quill");
  expect(projectFilterAfterListing(false, "", "quill", projects)).toBe("quill");
  expect(projectFilterAfterListing(false, "pomme-core", "quill", projects)).toBe("quill");
  // …but a value the fresh listing no longer knows is still dropped.
  expect(projectFilterAfterListing(false, null, "quill", { "pomme-core": 3 })).toBe("");
  expect(projectFilterAfterListing(false, null, "quill", {})).toBe("");
  expect(projectFilterAfterListing(false, null, "", projects)).toBe("");
});

// ── The Jira facet (the `project` twin) ──────────────────────────────────────

test("filterPages matches a jira key against the page's OWN list, exactly", () => {
  const pages = [
    page({ name: "a", jira: ["MELOSYS-8045", "MELOSYS-1"] }),
    page({ name: "b", jira: ["MELOSYS-1"] }),
    page({ name: "c" }),
  ];
  const f = { ...NO_FILTER };
  expect(filterPages(pages, { ...f, jira: "MELOSYS-8045" }).map((p) => p.name)).toEqual(["a"]);
  // Membership of a LIST, not equality with one value.
  expect(filterPages(pages, { ...f, jira: "MELOSYS-1" }).map((p) => p.name)).toEqual(["a", "b"]);
  // A page carrying no `jira` at all is simply not a member.
  expect(filterPages(pages, { ...f, jira: "NOPE-1" })).toEqual([]);
  // Exact, never a prefix: `MELOSYS-1` must not also select `MELOSYS-10`.
  expect(
    filterPages([page({ name: "d", jira: ["MELOSYS-10"] })], { ...f, jira: "MELOSYS-1" }),
  ).toEqual([]);
  // No filter ⇒ every page, unchanged.
  expect(filterPages(pages, f).length).toBe(3);
});

test("jiraFacetVisible gates on the PAYLOAD's map, not on the pages", () => {
  // The server's contract: `{}` on a wiki nothing has stamped ⇒ no facet at all.
  expect(jiraFacetVisible({})).toBe(false);
  expect(jiraFacetVisible(undefined)).toBe(false);
  expect(jiraFacetVisible(null)).toBe(false);
  expect(jiraFacetVisible({ "MELOSYS-1": 2 })).toBe(true);
});

test("jiraChipCounts counts only keys the listing payload knows, within the scope", () => {
  const pages = [
    page({ name: "a", domain: "ai", type: "plan", relPath: "plans/a.md", jira: ["MELOSYS-1"] }),
    page({ name: "b", domain: "ai", type: "note", relPath: "notes/b.md", jira: ["MELOSYS-1", "MELOSYS-2"] }),
    page({ name: "c", domain: "life", type: "note", relPath: "notes/c.md", jira: ["MELOSYS-2"] }),
    // A typo key the STORE keeps on the page's own row but `jiraCounts` filters
    // out of the facet map: a chip whose only behaviour is a 400 when clicked.
    page({ name: "d", domain: "ai", type: "note", relPath: "notes/d.md", jira: ["melosys-3"] }),
  ];
  const known = { "MELOSYS-1": 2, "MELOSYS-2": 2 };
  expect(jiraChipCounts(pages, known, "", "", "")).toEqual({ "MELOSYS-1": 2, "MELOSYS-2": 2 });
  // The typo contributes nothing, so the row cannot offer it.
  expect(jiraChipCounts(pages, known, "", "", "")["melosys-3"]).toBeUndefined();
  // Scoped by domain + type + folder, the `projectCounts` rule.
  expect(jiraChipCounts(pages, known, "ai", "", "")).toEqual({ "MELOSYS-1": 2, "MELOSYS-2": 1 });
  expect(jiraChipCounts(pages, known, "", "plan", "")).toEqual({ "MELOSYS-1": 1 });
  expect(jiraChipCounts(pages, known, "", "", "notes")).toEqual({ "MELOSYS-1": 1, "MELOSYS-2": 2 });
  // No map ⇒ nothing to count, whatever the pages carry.
  expect(jiraChipCounts(pages, undefined, "", "", "")).toEqual({});
});

test("resolveJiraParam admits only a key the listing holds, case-folded up", () => {
  const known = { "MELOSYS-8045": 1 };
  expect(resolveJiraParam("MELOSYS-8045", known)).toBe("MELOSYS-8045");
  // A shared URL routinely carries the lowercase spelling; the store indexes
  // uppercase, so the resolver is what makes the two agree.
  expect(resolveJiraParam("melosys-8045", known)).toBe("MELOSYS-8045");
  expect(resolveJiraParam("  melosys-8045  ", known)).toBe("MELOSYS-8045");
  // Unknown ⇒ open the whole wiki with the param dropped.
  expect(resolveJiraParam("NOPE-1", known)).toBe("");
  expect(resolveJiraParam("", known)).toBe("");
  expect(resolveJiraParam(null, known)).toBe("");
  expect(resolveJiraParam("MELOSYS-8045", {})).toBe("");
  expect(resolveJiraParam("MELOSYS-8045", undefined)).toBe("");
  // A zero count is not membership either.
  expect(resolveJiraParam("MELOSYS-8045", { "MELOSYS-8045": 0 })).toBe("");
  // Own keys only, so a prototype name cannot inherit a truthy answer.
  expect(resolveJiraParam("toString", known)).toBe("");
});

test("urlWithJira / searchWithJira / jiraParamNeedsRewrite mirror the project trio", () => {
  expect(JIRA_PARAM).toBe("jira");
  expect(urlWithJira("/wiki", "")).toBe("/wiki");
  expect(urlWithJira("/wiki", "MELOSYS-1")).toBe("/wiki?jira=MELOSYS-1");
  expect(urlWithJira("/wiki?wiki=mimir", "MELOSYS-1")).toBe("/wiki?wiki=mimir&jira=MELOSYS-1");

  // Rewritten in PLACE, so the relPath of the page being read survives.
  expect(searchWithJira("?wiki=mimir&relPath=units%2Fx.md", "MELOSYS-1")).toBe(
    "?wiki=mimir&relPath=units%2Fx.md&jira=MELOSYS-1",
  );
  expect(searchWithJira("?jira=OLD-1", "NEW-1")).toBe("?jira=NEW-1");
  expect(searchWithJira("?wiki=mimir&jira=OLD-1", "")).toBe("?wiki=mimir");
  expect(searchWithJira("?jira=OLD-1", "")).toBe("");

  expect(jiraParamNeedsRewrite("?wiki=mimir", "")).toBe(false);
  expect(jiraParamNeedsRewrite("?wiki=mimir", "MELOSYS-1")).toBe(true);
  expect(jiraParamNeedsRewrite("?jira=MELOSYS-1", "MELOSYS-1")).toBe(false);
  expect(jiraParamNeedsRewrite("?jira=OLD-1", "NEW-1")).toBe(true);
  // The blank-param clause: `?jira=` compared equal to "" and stayed in the URL.
  expect(jiraParamNeedsRewrite("?jira=", "")).toBe(true);
  // A lowercase deep link is rewritten to the spelling the chip carries.
  expect(jiraParamNeedsRewrite("?jira=melosys-1", "MELOSYS-1")).toBe(true);
});

test("jiraFilterAfterListing reads the URL at boot and the reader's filter after", () => {
  const known = { "MELOSYS-1": 1, "MELOSYS-2": 1 };
  // Boot: the deep link is what the reader asked for.
  expect(jiraFilterAfterListing(true, "MELOSYS-1", "", known)).toBe("MELOSYS-1");
  // Later: the URL is IGNORED and the current filter re-validated — re-reading
  // the address bar on every background refresh is a wipe.
  expect(jiraFilterAfterListing(false, "MELOSYS-1", "MELOSYS-2", known)).toBe("MELOSYS-2");
  // Both directions drop a key this listing no longer knows.
  expect(jiraFilterAfterListing(true, "GONE-1", "", known)).toBe("");
  expect(jiraFilterAfterListing(false, null, "GONE-1", known)).toBe("");
});

test("articleUrl carries the jira facet alongside the project one", () => {
  expect(articleUrl("mimir", "relPath", "units/x.md", "", "MELOSYS-1")).toBe(
    "/wiki?wiki=mimir&relPath=units%2Fx.md&jira=MELOSYS-1",
  );
  expect(articleUrl("mimir", "page", "Alpha", "pomme-core", "MELOSYS-1")).toBe(
    "/wiki?wiki=mimir&page=Alpha&project=pomme-core&jira=MELOSYS-1",
  );
  // Absent ⇒ byte-identical to the pre-facet URL, which is what keeps every
  // existing caller and its shared links unchanged.
  expect(articleUrl("mimir", "relPath", "units/x.md", "pomme-core")).toBe(
    "/wiki?wiki=mimir&relPath=units%2Fx.md&project=pomme-core",
  );
});

// ── The WORKED axis ─────────────────────────────────────────────────────────
// The third date axis: the day an agent session last wrote the page, from
// claude-usage's ledger (`src/wiki/worked-ledger.ts`). Absent on a page whose
// every write was part of a bulk pass, which is ~a third of a covered wiki —
// so every case below drives the FALLBACK as well as the hit.

const DAY = 86_400_000;
/** A fixed "now" so no assertion here is a fact about the clock. */
const NOW = Date.parse("2026-09-22T12:00:00Z");

test("workedSortMs takes the worked date, else the update signal", () => {
  const worked = NOW - 3 * DAY;
  // Covered: the ledger's own instant wins outright.
  expect(workedSortMs(page({ workedMs: worked, updated: "2026-09-21" }), NOW)).toBe(worked);
  // Uncovered: the page still sorts somewhere honest rather than as undated.
  expect(workedSortMs(page({ updated: "2026-09-20" }), NOW)).toBe(Date.parse("2026-09-20"));
  // No signal at all is 0, exactly as `pageTimeMs` reports it.
  expect(workedSortMs(page({}), NOW)).toBe(0);
  // A zero/NaN/negative stamp is not a date — fall back, never sort on it.
  expect(workedSortMs(page({ workedMs: 0, updated: "2026-09-20" }), NOW)).toBe(
    Date.parse("2026-09-20"),
  );
  // The future guard applies here too: the ledger's stamps come from whatever
  // clock wrote the transcript.
  expect(
    workedSortMs(page({ workedMs: NOW + 10 * DAY, updated: "2026-09-20" }), NOW),
  ).toBe(Date.parse("2026-09-20"));
});

test("pageDateSignal's third value names WHICH signal answered", () => {
  const worked = Date.parse("2026-09-18T09:00:00Z");
  const covered = pageDateSignal(page({ workedMs: worked, updated: "2026-09-21" }), "worked", NOW);
  expect(covered).toMatchObject({ ms: worked, kind: "worked" });
  // A wall-clock instant renders as a LOCAL day, like every other observed
  // signal (a frontmatter date is echoed verbatim instead).
  expect(covered!.label).toBe(localDay(new Date(worked)));

  // Uncovered ⇒ the update signal, kind and all. That kind is acceptance 3: the
  // row's hover says which signal it is reading.
  const uncovered = pageDateSignal(page({ updated: "2026-09-20" }), "worked", NOW);
  expect(uncovered).toMatchObject({ ms: Date.parse("2026-09-20"), label: "2026-09-20" });
  expect(uncovered!.kind).not.toBe("worked");

  // A page with no signal of any kind answers null, like the other two values.
  expect(pageDateSignal(page({}), "worked", NOW)).toBeNull();
});

test('sortPages "worked" orders by the worked day, sinking meta pages', () => {
  const pages = [
    page({ relPath: "old-work.md", title: "old work", workedMs: NOW - 30 * DAY }),
    page({ relPath: "log.md", title: "log", workedMs: NOW }),
    page({ relPath: "new-work.md", title: "new work", workedMs: NOW - 1 * DAY }),
    // Uncovered: sorts on its UPDATE date, interleaved with the covered ones.
    page({ relPath: "fallback.md", title: "fallback", updated: "2026-09-19" }),
  ];
  expect(sortPages(pages, "worked", NOW).map((p) => p.title)).toEqual([
    "new work",
    "fallback",
    "old work",
    // Bookkeeping sinks in every recency mode, however fresh — the rail's
    // `Bookkeeping` header is what explains the tail.
    "log",
  ]);
});

test('"worked" really is a DIFFERENT order from "updated" — the mode is not a relabel', () => {
  // The headline case, one page each: the ledger says A was worked on most
  // recently, the file dates say B was updated most recently.
  const a = page({ relPath: "a.md", title: "a", workedMs: NOW - 1 * DAY, updated: "2026-07-02" });
  const b = page({ relPath: "b.md", title: "b", workedMs: NOW - 40 * DAY, updated: "2026-09-21" });
  expect(sortPages([a, b], "worked", NOW).map((p) => p.title)).toEqual(["a", "b"]);
  expect(sortPages([a, b], "updated", NOW).map((p) => p.title)).toEqual(["b", "a"]);
});

test("isRecencySort names the three date modes and nothing else", () => {
  expect(isRecencySort("updated")).toBe(true);
  expect(isRecencySort("created")).toBe(true);
  expect(isRecencySort("worked")).toBe(true);
  expect(isRecencySort("title")).toBe(false);
  expect(isRecencySort("backlinks")).toBe(false);
});

test("recencyKeyFor answers the same key each mode sorts on", () => {
  const p = page({ workedMs: NOW - 5 * DAY, created: "2026-01-01", updated: "2026-09-20" });
  expect(recencyKeyFor("worked")(p, NOW)).toBe(workedSortMs(p, NOW));
  expect(recencyKeyFor("updated")(p, NOW)).toBe(pageTimeMs(p, NOW));
  expect(recencyKeyFor("created")(p, NOW)).toBe(pageAddedMs(p, NOW));
});

test("an unknown sort mode falls back to the UPDATE order, never to scan order", () => {
  // The bare `else` this replaced sorted any unrecognised mode by `pageTimeMs`,
  // so a mode added without a branch LOOKED like it worked — which the
  // exhaustive switch's `never` now makes a compile error instead. At RUNTIME a
  // mode outside the union still arrives (a sort value stored by an older
  // build), and leaving the array alone showed the reader the walk's own
  // directory order under a select reading "Recently updated".
  const pages = [
    page({ relPath: "b.md", title: "b", updated: "2026-01-01" }),
    page({ relPath: "a.md", title: "a", updated: "2026-09-21" }),
  ];
  expect(sortPages(pages, "nope" as never, NOW).map((p) => p.title)).toEqual(["a", "b"]);
  // …and it is the SAME order "updated" gives, not a second spelling of one.
  expect(sortPages(pages, "nope" as never, NOW).map((p) => p.title)).toEqual(
    sortPages(pages, "updated", NOW).map((p) => p.title),
  );
});

test("recencyKindFor answers the date KIND each mode reads", () => {
  // The mode→kind map used to be hand-written at both of its call sites
  // (`railGroups`' month fold, the rail row's date chip).
  expect(recencyKindFor("created")).toBe("added");
  expect(recencyKindFor("updated")).toBe("updated");
  expect(recencyKindFor("worked")).toBe("worked");
  // …and it agrees with `recencyKeyFor`, or the row's chip names one signal
  // while its position was decided by another.
  const p = page({
    relPath: "x.md",
    workedMs: NOW - 5 * DAY,
    created: "2026-01-01",
    updated: "2026-09-20",
  });
  for (const mode of ["created", "updated", "worked"] as const) {
    expect(pageDateSignal(p, recencyKindFor(mode), NOW)?.ms).toBe(recencyKeyFor(mode)(p, NOW));
  }
});

// ── Worked-on source marking: the rail chip, the article header, the default sort ──

const T = (iso: string) => Date.parse(iso + "T12:00:00Z");
const MARK_NOW = T("2026-09-24");

test("workedSourceOf: a session-written page is `worked`, an uncovered one `fallback`", () => {
  expect(workedSourceOf(page({ workedMs: T("2026-09-19"), gitTouchedMs: T("2026-09-19") }), MARK_NOW)).toEqual({
    kind: "worked",
    worked: "2026-09-19",
  });
  expect(workedSourceOf(page({ gitTouchedMs: T("2026-09-21") }), MARK_NOW)).toEqual({ kind: "fallback" });
  // A stamp the future guard rejects is no worked date either.
  expect(workedSourceOf(page({ workedMs: MARK_NOW + 10 * 86_400_000 }), MARK_NOW)).toEqual({ kind: "fallback" });
});

test("workedSourceOf: an update more than a day after the session is `changedSince`", () => {
  // `gitCreatedMs` rides every git-dated listing; without it the update signal
  // does not trust the git dates at all.
  const git = { gitCreatedMs: T("2026-09-01") };
  const later = page({ ...git, workedMs: T("2026-09-16"), gitTouchedMs: T("2026-09-21") });
  expect(workedSourceOf(later, MARK_NOW)).toEqual({
    kind: "worked",
    worked: "2026-09-16",
    changedSince: "2026-09-21",
  });
  // Written late one evening, committed the next morning: the same work.
  const lag = page({
    ...git,
    workedMs: Date.parse("2026-09-16T21:00:00Z"),
    gitTouchedMs: Date.parse("2026-09-16T21:00:00Z") + CHANGED_SINCE_MIN_MS - 60_000,
  });
  expect(workedSourceOf(lag, MARK_NOW)).toEqual({ kind: "worked", worked: "2026-09-16" });
  // An update OLDER than the worked day (a session touched it after the last
  // commit) is not a change since.
  expect(workedSourceOf(page({ ...git, workedMs: T("2026-09-20"), gitTouchedMs: T("2026-09-10") }), MARK_NOW)).toEqual({
    kind: "worked",
    worked: "2026-09-20",
  });
});

test("pageHeaderDates: without the ledger flag the header is unchanged", () => {
  const p = page({ workedMs: T("2026-09-16"), gitCreatedMs: T("2026-09-01"), gitTouchedMs: T("2026-09-21") });
  expect(pageHeaderDates(p, MARK_NOW)).toEqual({ created: "2026-09-01", updated: "2026-09-21" });
});

test("pageHeaderDates (ledger): a worked page names the worked day, updated only when later", () => {
  const worked = page({ workedMs: T("2026-09-19"), gitCreatedMs: T("2026-07-20"), gitTouchedMs: T("2026-09-19") });
  expect(pageHeaderDates(worked, MARK_NOW, { ledger: true })).toEqual({
    created: "2026-07-20",
    worked: "2026-09-19",
  });
  const later = page({ workedMs: T("2026-09-16"), gitCreatedMs: T("2026-09-01"), gitTouchedMs: T("2026-09-21") });
  expect(pageHeaderDates(later, MARK_NOW, { ledger: true })).toEqual({
    created: "2026-09-01",
    worked: "2026-09-16",
    updated: "2026-09-21",
    changedSince: true,
  });
  // Created and worked the same day: one slot, the worked one.
  const fresh = page({ workedMs: T("2026-09-22"), gitCreatedMs: T("2026-09-22"), gitTouchedMs: T("2026-09-22") });
  expect(pageHeaderDates(fresh, MARK_NOW, { ledger: true })).toEqual({ worked: "2026-09-22", createdSameDay: true });
});

test("pageHeaderDates (ledger): a page no session wrote keeps its dates and says so", () => {
  const p = page({ gitCreatedMs: T("2026-09-05"), gitTouchedMs: T("2026-09-21") });
  expect(pageHeaderDates(p, MARK_NOW, { ledger: true })).toEqual({
    created: "2026-09-05",
    updated: "2026-09-21",
    noSession: true,
  });
  // No known edit: the creation date alone, still flagged.
  const swept = page({ gitCreatedMs: T("2026-05-04") });
  expect(pageHeaderDates(swept, MARK_NOW, { ledger: true })).toEqual({ created: "2026-05-04", noSession: true });
});

test("parseWikiSortMode: known modes only", () => {
  expect(parseWikiSortMode("worked")).toBe("worked");
  expect(parseWikiSortMode("title")).toBe("title");
  expect(parseWikiSortMode("recent")).toBeNull();
  expect(parseWikiSortMode(null)).toBeNull();
});

test("resolveSortMode: worked is the default where the ledger covers pages", () => {
  const base = { current: "updated" as const, stored: null, touched: false };
  expect(resolveSortMode({ ...base, workedShown: true })).toBe("worked");
  expect(resolveSortMode({ ...base, workedShown: false })).toBe("updated");
  // A cold memo says nothing: keep what the select holds until a listing does.
  expect(resolveSortMode({ ...base, workedShown: null })).toBe("updated");
});

test("resolveSortMode: a picked sort beats the default", () => {
  expect(resolveSortMode({ current: "worked", stored: "updated", touched: false, workedShown: true })).toBe("updated");
  expect(resolveSortMode({ current: "title", stored: null, touched: true, workedShown: true })).toBe("title");
  expect(resolveSortMode({ current: "updated", stored: "title", touched: false, workedShown: null })).toBe("title");
});

test("resolveSortMode: worked never survives a wiki the ledger covers nothing on", () => {
  expect(resolveSortMode({ current: "worked", stored: "worked", touched: false, workedShown: false })).toBe("updated");
  expect(resolveSortMode({ current: "worked", stored: null, touched: true, workedShown: false })).toBe("updated");
  // Stored worked, coverage not known yet: the hidden option is not selected early.
  expect(resolveSortMode({ current: "updated", stored: "worked", touched: false, workedShown: null })).toBe("updated");
  expect(resolveSortMode({ current: "updated", stored: "worked", touched: false, workedShown: true })).toBe("worked");
});

test("workedChip: class and hover per source, and none outside the worked axis", () => {
  expect(workedChip(null, "2026-09-19")).toEqual({ cls: "", title: "2026-09-19" });
  expect(workedChip({ kind: "worked", worked: "2026-09-19" }, "2026-09-19")).toEqual({
    cls: " worked",
    title: "2026-09-19 (worked)",
  });
  expect(
    workedChip({ kind: "worked", worked: "2026-09-16", changedSince: "2026-09-21" }, "2026-09-16"),
  ).toEqual({
    cls: " worked changed-since",
    title: "2026-09-16 (worked)\nchanged 2026-09-21, no session write recorded",
  });
  expect(workedChip({ kind: "fallback" }, "2026-09-21", "updated")).toEqual({
    cls: " fallback",
    title: "2026-09-21 (updated — no session write recorded)",
  });
});

test("workedChip: a fallback onto the CREATION date says added, never updated", () => {
  // A sweep-only page falls back to the git floor, and calling that an update
  // is the claim `pageDateKind` exists to refuse.
  expect(workedChip({ kind: "fallback" }, "2024-03-01", "added").title).toBe(
    "2024-03-01 (added — no session write recorded)",
  );
});

test("filtersRevealing: clears only the keys that hide the page", () => {
  const rag = PAGES[0]!;
  const f: WikiFilters = { ...NO_FILTER, domain: "ai", type: "entity", tag: "llm", q: "gym" };
  // domain and tag match rag and stay; type and the query exclude it and clear.
  expect(filtersRevealing(rag, f)).toEqual({ ...NO_FILTER, domain: "ai", tag: "llm" });
  expect(filterPages([rag], filtersRevealing(rag, f))).toHaveLength(1);
});

test("filtersRevealing: a page that already passes keeps every filter", () => {
  const f: WikiFilters = { ...NO_FILTER, domain: "ai", q: "retrieval" };
  expect(filtersRevealing(PAGES[0]!, f)).toEqual(f);
});

test("workedAxisSource: the rail's and Related work's ONE derivation of a date chip's source", async () => {
  const { workedAxisSource, workedSignal } = await import("./wiki-filter.ts");
  const now = Date.parse("2026-10-04T12:00:00Z");
  const worked = { workedMs: now - 3 * 86_400_000, mtimeMs: now - 3 * 86_400_000 } as Parameters<typeof workedSignal>[0];
  const unworked = { mtimeMs: now - 5 * 86_400_000 } as Parameters<typeof workedSignal>[0];
  expect(workedAxisSource(worked, now, workedSignal(worked, now))?.kind).toBe("worked");
  expect(workedAxisSource(unworked, now, workedSignal(unworked, now))).toEqual({ kind: "fallback" });
  expect(workedAxisSource(unworked, now, null)).toBeNull();
});

// ── The Worked-on key over session work facts (D14, D15, D22) ──────────────

const W_NOW = Date.UTC(2026, 9, 15, 8, 0);
const W_H = 3_600_000;
const wAgo = (h: number) => W_NOW - h * W_H;
/** A page with session events: `[hoursAgo, edits, kind]`, newest first. */
function withWork(
  over: Partial<WikiListing>,
  events: Array<[number, number, "focus" | "touch" | "pass"]>,
  preH?: number,
): WikiListing {
  const evs = events.map(([h, e, k]) => [wAgo(h), e, k] as [number, number, "focus" | "touch" | "pass"]).sort((a, b) => b[0] - a[0]);
  const focus = evs.find((e) => e[2] === "focus");
  return page({
    gitCreatedMs: wAgo(60 * 24),
    gitTouchedMs: wAgo(50 * 24),
    workedMs: evs[0]![0],
    ...over,
    work: {
      sinceMs: W_NOW - 8 * 24 * W_H,
      ...(preH === undefined ? {} : { preMs: wAgo(preH) }),
      state: focus ? "F" : preH === undefined ? "T0" : "T",
      ...(focus ? { focusMs: focus[0] } : {}),
      events: evs,
    },
  });
}

test("Worked on: a touched-only page with a fresh write sorts below a focused page", () => {
  const touched = withWork({ name: "touched", relPath: "touched.md" }, [[1, 1, "touch"]], 10 * 24);
  const focused = withWork({ name: "focused", relPath: "focused.md" }, [[3 * 24, 6, "focus"]]);
  expect(sortPages([touched, focused], "worked", W_NOW).map((p) => p.relPath)).toEqual(["focused.md", "touched.md"]);
  // Today's chain (no work facts) put the fresh touch first.
  const bare = (p: WikiListing) => ({ ...p, work: undefined });
  expect(sortPages([bare(touched), bare(focused)], "worked", W_NOW).map((p) => p.relPath)).toEqual(["touched.md", "focused.md"]);
  // The sort key IS the pre-touch position; the shown date is the touch.
  expect(workedSortMs(touched, W_NOW)).toBe(wAgo(10 * 24));
  expect(pageDateSignal(touched, "worked", W_NOW)?.ms).toBe(wAgo(1));
});

test("Worked on: pages tied on the sort instant order by their shown instant, not their title", () => {
  // Same pre-touch position; "Aardvark" was touched EARLIER than "Zebra".
  const a = withWork({ name: "a", title: "Aardvark", relPath: "a.md" }, [[5, 1, "touch"]], 10 * 24);
  const z = withWork({ name: "z", title: "Zebra", relPath: "z.md" }, [[2, 1, "touch"]], 10 * 24);
  expect(workedSortMs(a, W_NOW)).toBe(workedSortMs(z, W_NOW));
  expect(sortPages([a, z], "worked", W_NOW).map((p) => p.title)).toEqual(["Zebra", "Aardvark"]);
});

test("Worked on: the chip of a touched page carries the touched mark, naming the touch", () => {
  const touched = withWork({ relPath: "t.md" }, [[3, 1, "touch"]], 10 * 24);
  const sig = pageDateSignal(touched, "worked", W_NOW)!;
  const chip = workedChip(workedSourceOf(touched, W_NOW, sig), sig.label);
  expect(chip.cls).toBe(" worked touched");
  expect(chip.title).toBe(`${sig.label} (worked)\ntouched ${localDay(new Date(wAgo(3)))} in passing — no session focused on this page`);
  const pass = withWork({ relPath: "p.md" }, [[3, 1, "pass"]], 10 * 24);
  const passSig = pageDateSignal(pass, "worked", W_NOW)!;
  expect(workedChip(workedSourceOf(pass, W_NOW, passSig), passSig.label).title).toMatch(/by a maintenance pass/);
  // A focused page carries no mark.
  const focused = withWork({ relPath: "f.md" }, [[3, 4, "focus"]]);
  const fSig = pageDateSignal(focused, "worked", W_NOW)!;
  expect(workedChip(workedSourceOf(focused, W_NOW, fSig), fSig.label).cls).toBe(" worked");
  // The article header marks it too.
  expect(pageHeaderDates(touched, W_NOW, { ledger: true }).touched?.ms).toBe(wAgo(3));
});

test("Worked on: changedSince compares the update against the newest write of ANY kind", () => {
  // Focused five days ago, touched yesterday, committed twelve hours ago: the
  // commit trails the touch by half a day, so it is the same work.
  // The ledger's summary row is the focused write (a bash-only touch has none),
  // so only the shipped touch event says the page was written since.
  const p = withWork({ relPath: "c.md", gitTouchedMs: wAgo(12), workedMs: wAgo(5 * 24) }, [
    [5 * 24, 4, "focus"],
    [24, 1, "touch"],
  ]);
  const src = workedSourceOf(p, W_NOW);
  expect(src).toEqual({ kind: "worked", worked: localDay(new Date(wAgo(5 * 24))) });
  // Without the touch, the same commit IS a change since the focused write.
  const alone = withWork({ relPath: "c.md", gitTouchedMs: wAgo(12) }, [[5 * 24, 4, "focus"]]);
  expect(workedSourceOf({ ...alone, workedMs: wAgo(5 * 24) }, W_NOW)).toMatchObject({ changedSince: localDay(new Date(wAgo(12))) });
});

test("Worked on: no work facts ⇒ the sort, the shown date and the chip are today's", () => {
  const p = page({ relPath: "n.md", workedMs: wAgo(30), gitCreatedMs: wAgo(900), gitTouchedMs: wAgo(40) });
  expect(workedSortMs(p, W_NOW)).toBe(wAgo(30));
  expect(pageDateSignal(p, "worked", W_NOW)).toEqual({ ms: wAgo(30), label: localDay(new Date(wAgo(30))), kind: "worked" });
  expect(workedSourceOf(p, W_NOW)).toEqual({ kind: "worked", worked: localDay(new Date(wAgo(30))) });
});

test("Worked on: a T0 page with no creation signal sorts on today's chain, not as undated", () => {
  const noBirth = { gitCreatedMs: undefined, gitTouchedMs: undefined };
  const t0 = withWork({ relPath: "t0.md", ...noBirth }, [[2, 5, "touch"]]);
  expect(workedSortSignal(t0, W_NOW)).toMatchObject({ ms: wAgo(2), worked: true });
  // A T page whose pre-touch position the future guard rejects falls the same way.
  const t = withWork({ relPath: "t.md", ...noBirth }, [[2, 5, "touch"]], -100);
  expect(t.work!.state).toBe("T");
  expect(workedSortSignal(t, W_NOW)).toMatchObject({ ms: wAgo(2), worked: true });
});

test("Activity chip: a page with events never claims 'no session write recorded'; T/T0 carries its touch", () => {
  // T page, no ledger summary row, update three days after the touch.
  const t = withWork({ relPath: "t.md", workedMs: undefined, gitTouchedMs: wAgo(2 * 24) }, [[5 * 24, 1, "touch"]], 20 * 24);
  const cases: Array<["added" | "updated" | "worked", "new" | "changed"]> = [
    ["updated", "changed"], // lateChange wins
    ["added", "new"], // newScore wins
    ["worked", "changed"], // workTerm wins
  ];
  for (const [signal, kind] of cases) {
    const date = pageDateSignal(t, signal, W_NOW);
    const chip = workedChip(activityRowSource(t, W_NOW, signal, date, kind, true), date!.label, signal === "added" ? "added" : "updated");
    expect([signal, chip.title.includes("no session write recorded")]).toEqual([signal, false]);
    expect([signal, chip.cls.includes("touched")]).toEqual([signal, true]);
    expect(chip.title).toContain(`touched ${localDay(new Date(wAgo(5 * 24)))}`);
  }
  // F page where the late change wins: no claim and no touch mark.
  const f = withWork({ relPath: "f.md", workedMs: undefined, gitTouchedMs: wAgo(24) }, [[5 * 24, 4, "focus"]]);
  expect(activityRowSource(f, W_NOW, "updated", pageDateSignal(f, "updated", W_NOW), "changed", true)).toBeNull();
  // No events: today's fallback, unchanged.
  const n = page({ relPath: "n.md", gitTouchedMs: wAgo(24) });
  expect(activityRowSource(n, W_NOW, "updated", pageDateSignal(n, "updated", W_NOW), "changed", true)).toEqual({ kind: "fallback" });
});

// ── Guards on the work facts (PR 4 fix round 2): each test names the mutation it pins ──

test("work guard: a page whose ONLY event has a NaN time is state N for the sort, the months and the chip", async () => {
  // Pins isValidWorkEvent's Number.isFinite(ms): without it the NaN event keeps
  // `work` alive and the T page sorts on its pre-touch position.
  const { pageWorkState } = await import("./wiki-filter.ts");
  const { groupMonths } = await import("./wiki-groups.ts");
  const base = page({ relPath: "nan.md", workedMs: wAgo(40 * 24), gitCreatedMs: wAgo(60 * 24), gitTouchedMs: wAgo(50 * 24) });
  const nan: WikiListing = {
    ...base,
    work: { sinceMs: W_NOW - 8 * 24 * W_H, state: "T", preMs: wAgo(10 * 24), events: [[Number.NaN, 1, "touch"]] },
  };
  expect(pageWorkState(nan)).toBeUndefined();
  expect(workedSortSignal(nan, W_NOW)).toEqual(workedSortSignal(base, W_NOW));
  expect(JSON.stringify(groupMonths([nan], "worked", W_NOW).map((g) => g.label))).toBe(
    JSON.stringify(groupMonths([base], "worked", W_NOW).map((g) => g.label)),
  );
  const chip = (p: WikiListing) => {
    const sig = pageDateSignal(p, "worked", W_NOW)!;
    return workedChip(workedSourceOf(p, W_NOW, sig), sig.label);
  };
  expect(chip(nan)).toEqual(chip(base));
});

test("work guard: an event with Infinity edits is dropped, never scored", async () => {
  // Pins isValidWorkEvent's Number.isFinite(edits): without it raw is Infinity
  // and the work term saturates at WORK_CAP (1.5).
  const { pageWorkState } = await import("./wiki-filter.ts");
  const { pageWorkTerm } = await import("../../dashboard/views/components/wiki-activity-rank.ts");
  const only = withWork({ relPath: "inf.md", workedMs: wAgo(3) }, [[3, Number.POSITIVE_INFINITY, "focus"]]);
  expect(pageWorkState(only)).toBeUndefined();
  expect(pageWorkTerm(only, W_NOW)).toBe(0);
  const mixed = withWork({ relPath: "mix.md" }, [[3, 4, "focus"], [5, Number.POSITIVE_INFINITY, "focus"]]);
  const clean = withWork({ relPath: "clean.md" }, [[3, 4, "focus"]]);
  expect(pageWorkState(mixed)!.events).toHaveLength(1);
  expect(pageWorkTerm(mixed, W_NOW)).toBe(pageWorkTerm(clean, W_NOW));
  expect(pageWorkTerm(mixed, W_NOW)).toBeLessThan(1.5);
});

test("work guard: workedSourceOf reads only events the future guard accepts", () => {
  // Pins workedSourceOf's usableWorkEvents: with w.events a page whose events
  // are all in the future would claim `events` instead of the fallback.
  const future = withWork({ relPath: "fut.md", workedMs: undefined }, [[-10 * 24, 3, "touch"]], 20 * 24);
  expect(workedSourceOf(future, W_NOW)).toEqual({ kind: "fallback" });
});

test("work guard: the touched mark names only a touch the future guard accepts", async () => {
  // Pins touchOf's usableWorkEvents: with w.events the future touch is named.
  const { workedShownSignal } = await import("./wiki-filter.ts");
  const onlyFuture = withWork({ relPath: "f1.md", workedMs: undefined }, [[-10 * 24, 1, "touch"]], 20 * 24);
  expect(workedShownSignal(onlyFuture, W_NOW).touched).toBeUndefined();
  const mixed = withWork({ relPath: "f2.md", workedMs: undefined }, [[-10 * 24, 1, "touch"], [5, 1, "touch"]], 20 * 24);
  expect(workedShownSignal(mixed, W_NOW).touched?.ms).toBe(wAgo(5));
});

test("workedChip: an `events` chip is the plain date, with the touch mark only when touched", () => {
  // Pins the `events` branch: deleting it, or marking it worked, gives ` worked`.
  const touched = { ms: wAgo(5), label: "2026-10-14", pass: false };
  expect(workedChip({ kind: "events" }, "2026-10-12")).toEqual({ cls: "", title: "2026-10-12 (updated)" });
  expect(workedChip({ kind: "events", touched }, "2026-10-12", "added")).toEqual({
    cls: " touched",
    title: "2026-10-12 (added)\ntouched 2026-10-14 in passing — no session focused on this page",
  });
});

test("activityRowSource: an F page whose work term wins keeps its worked mark", () => {
  // Pins `if (base?.kind === "worked") return base;`: without it the F row
  // (no touch) answers null and loses its worked chip.
  const f = withWork({ relPath: "fw.md" }, [[5, 4, "focus"]]);
  const sig = pageDateSignal(f, "worked", W_NOW)!;
  const src = activityRowSource(f, W_NOW, "worked", sig, "changed", true);
  expect(src).toEqual({ kind: "worked", worked: localDay(new Date(wAgo(5))) });
  expect(workedChip(src, sig.label).cls).toBe(" worked");
});

test("activityRowSource: a page whose events are all future-rejected keeps the D11 fallback", () => {
  // Pins the usableWorkEvents(...).length > 0 guard: without it the page takes
  // the events branch and answers null.
  const p = withWork({ relPath: "ff.md", workedMs: undefined, gitTouchedMs: wAgo(24) }, [[-10 * 24, 2, "focus"]]);
  const sig = pageDateSignal(p, "updated", W_NOW);
  expect(activityRowSource(p, W_NOW, "updated", sig, "changed", true)).toEqual({ kind: "fallback" });
});

// arch-review 2026-10 #16: a memo held through a ledger outage is not current fact.
test("a change after the last ledger read says when the ledger was read, not 'no session write'", () => {
  const git = { gitCreatedMs: T("2026-09-01") };
  const readAt = T("2026-09-19");
  // No session row; the page changed after the ledger was last read.
  const fresh = page({ ...git, gitTouchedMs: T("2026-09-21") });
  expect(workedSourceOf(fresh, MARK_NOW, undefined, readAt)).toEqual({ kind: "fallback", ledgerReadDay: "2026-09-19" });
  expect(workedChip({ kind: "fallback", ledgerReadDay: "2026-09-19" }, "2026-09-21").title).toBe(
    "2026-09-21 (updated — ledger last read 2026-09-19)",
  );
  expect(pageHeaderDates(fresh, MARK_NOW, { ledger: true, ledgerAsOfMs: readAt })).toEqual({
    created: "2026-09-01",
    updated: "2026-09-21",
    noSession: true,
    ledgerReadDay: "2026-09-19",
  });
  // A session wrote it, then it changed after the ledger was read.
  const later = page({ ...git, workedMs: T("2026-09-16"), gitTouchedMs: T("2026-09-21") });
  expect(workedSourceOf(later, MARK_NOW, undefined, readAt)).toEqual({
    kind: "worked",
    worked: "2026-09-16",
    changedSince: "2026-09-21",
    ledgerReadDay: "2026-09-19",
  });
  expect(pageHeaderDates(later, MARK_NOW, { ledger: true, ledgerAsOfMs: readAt })).toMatchObject({
    changedSince: true,
    ledgerReadDay: "2026-09-19",
  });
  expect(
    workedChip({ kind: "worked", worked: "2026-09-16", changedSince: "2026-09-21", ledgerReadDay: "2026-09-19" }, "2026-09-16")
      .title,
  ).toBe("2026-09-16 (worked)\nchanged 2026-09-21, ledger last read 2026-09-19");
  // A read after the change, beyond the ingest slack, keeps the claim.
  expect(workedSourceOf(fresh, MARK_NOW, undefined, T("2026-09-23"))).toEqual({ kind: "fallback" });
  expect(workedSourceOf(fresh, MARK_NOW, undefined, T("2026-09-21") + WORKED_INGEST_SLACK_MS)).toEqual({
    kind: "fallback",
  });
  expect(workedSourceOf(fresh, MARK_NOW, undefined, T("2026-09-21") + WORKED_INGEST_SLACK_MS - 1)).toEqual({
    kind: "fallback",
    ledgerReadDay: "2026-09-21",
  });
  // An Activity row on an open gate takes the same reading.
  expect(activityRowSource(fresh, MARK_NOW, "updated", null, "changed", true, readAt)).toEqual({
    kind: "fallback",
    ledgerReadDay: "2026-09-19",
  });
});
