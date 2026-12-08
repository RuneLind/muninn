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

test("sortPages: updated (falls back to created) descending", () => {
  // rag updated 2026-03-01, gym updated 2026-02-10, anthropic created 2026-01-15
  expect(sortPages(PAGES, "updated").map((p) => p.name)).toEqual(["rag", "gym", "anthropic"]);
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

test("sortPages: does not mutate input", () => {
  const before = PAGES.map((p) => p.name);
  sortPages(PAGES, "title");
  expect(PAGES.map((p) => p.name)).toEqual(before);
});

test("facetKeys unions the ACTIVE key in at count 0", () => {
  // The regression: a domain switch (or a background listing refresh) that zeroes
  // the active folder/type used to drop its option entirely — leaving an empty
  // list with no visible way back.
  expect(facetKeys({ plans: 3 }, "archive")).toEqual(["plans", "archive"]);
  // …and it is not duplicated when it IS present.
  expect(facetKeys({ plans: 3, archive: 2 }, "archive")).toEqual(["plans", "archive"]);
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

test("filterPages: status and follow-ups are independent axes that AND together", () => {
  // The whole reason for two facets: "shipped but with loose ends" is a real query.
  const res = filterPages(PLAN_PAGES, { ...NO_FILTER, status: "shipped", followups: "open" });
  expect(res.map((p) => p.name)).toEqual(["a"]);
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

// ── The WORKED axis ─────────────────────────────────────────────────────────
// The third date axis: the day an agent session last wrote the page, from
// claude-usage's ledger (`src/wiki/worked-ledger.ts`). Absent on a page whose
// every write was part of a bulk pass, which is ~a third of a covered wiki —
// so every case below drives the FALLBACK as well as the hit.

const DAY = 86_400_000;
/** A fixed "now" so no assertion here is a fact about the clock. */
const NOW = Date.parse("2026-09-22T12:00:00Z");

test('"worked" really is a DIFFERENT order from "updated" — the mode is not a relabel', () => {
  // The headline case, one page each: the ledger says A was worked on most
  // recently, the file dates say B was updated most recently.
  const a = page({ relPath: "a.md", title: "a", workedMs: NOW - 1 * DAY, updated: "2026-07-02" });
  const b = page({ relPath: "b.md", title: "b", workedMs: NOW - 40 * DAY, updated: "2026-09-21" });
  expect(sortPages([a, b], "worked", NOW).map((p) => p.title)).toEqual(["a", "b"]);
  expect(sortPages([a, b], "updated", NOW).map((p) => p.title)).toEqual(["b", "a"]);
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

// ── Worked-on source marking: the rail chip, the article header, the default sort ──

const T = (iso: string) => Date.parse(iso + "T12:00:00Z");
const MARK_NOW = T("2026-09-24");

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

test("shortGraphLabel: a source-stub label `<key> · <summary>` with a `/` in the summary keeps its key", () => {
  // Synthetic: the summary's `/` is prose, not a `<prefix>/<stem>` separator.
  const label = "DEMO-6731 · Steps for posted worker/ self-employed person";
  const short = shortGraphLabel(label, 15, true);
  expect(short.startsWith("DEMO-6731")).toBe(true);
  expect(short).toBe("DEMO-6731 · St…");
  // A colliding page's `<prefix>/<stem>` keeps its stem, unchanged.
  expect(shortGraphLabel("-Users-rune-source/MEMORY", 15)).toBe("-Users-…/MEMORY");
  // A `·` after the last `/` is in the stem, so the slash still separates.
  expect(shortGraphLabel("projects-long-name/A · B", 15)).toBe("projects…/A · B");
});

test("shortGraphLabel: a NON-stub label with ` · ` before its last `/` still keeps its stem", () => {
  // The stub front-clip is keyed on the page being a stub, never on the label text.
  expect(shortGraphLabel("Plans · 2026/MEMORY", 15)).toBe("Plans ·…/MEMORY");
  expect(shortGraphLabel("Plans · 2026/MEMORY", 15, false).endsWith("/MEMORY")).toBe(true);
});
