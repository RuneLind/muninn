import { describe, expect, test } from "bun:test";
import { WORK_MAP_VERSION, type WorkMap } from "../../../wiki/work-map/schema.ts";
import type { EarlierList } from "../../../wiki/work-map/earlier.ts";
import { joinWorkMap, type JoinedEffortPage } from "../../../wiki/work-map/join.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import {
  activityStrip,
  activityStripHtml,
  canonicalEffortParam,
  effortStatusHtml,
  effortUrl,
  effortView,
  lineageOrder,
  lookupEffort,
  stripDayLabel,
  STRIP_DAYS,
  STRIP_SESSION_DAYS,
  type EffortPageListing,
} from "./wiki-effort-page.ts";
import { workCardHtml } from "./wiki-work-card.ts";

const NOW = Date.parse("2026-10-29T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Effort = WorkMap["efforts"][number];
function effort(id: string, pages: (string | [string, string])[], extra: Partial<Effort> = {}): Effort {
  return {
    id,
    name: `Effort ${id}`,
    aliases: [],
    oneLine: "",
    state: "active",
    pages: pages.map((p) => (Array.isArray(p) ? { id: p[0], role: "plan" as const, derivedFrom: p[1] } : { id: p, role: "plan" as const })),
    why: "",
    confidence: 0.8,
    next: "",
    related: [],
    daily: [],
    ...extra,
  };
}

function map(over: Partial<WorkMap> = {}): WorkMap {
  return {
    version: WORK_MAP_VERSION,
    wiki: "w",
    runAtMs: NOW - 2 * HOUR,
    model: "m",
    coverage: { sessionsSinceMs: NOW - 8 * DAY, sessionsAsOfMs: NOW, touchWindowDays: 28, activePages: 3, threads: 1, logEntries: 1, digestChars: 1, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: [],
    loose: [],
    ...over,
  };
}

const PAGES: EffortPageListing[] = [
  { relPath: "plans/a.mdx", title: "Plan A", plan_status: "in-flight" },
  { relPath: "plans/b.mdx", title: "Plan <B>" },
  { relPath: "plans/c.mdx", title: "Plan C" },
  { relPath: "plans/d.mdx", title: "Plan D" },
];
const href = (rel: string) => `/wiki?relPath=${encodeURIComponent(rel)}`;
const effortHref = (id: string) => `/wiki?effort=${id}`;

function view(m: WorkMap, id: string, over: Partial<Parameters<typeof effortView>[0]> = {}) {
  return effortView({
    map: m,
    pages: PAGES,
    id,
    wiki: "w",
    startHref: "/wiki?wiki=w",
    hrefFor: href,
    effortHref,
    pill: (p) => (p.plan_status ? `<span class="pill">${p.plan_status}</span>` : ""),
    now: NOW,
    ...over,
  });
}

function jp(id: string, derivedFrom?: string): JoinedEffortPage<{ relPath: string }> {
  return { id, role: "plan", ...(derivedFrom ? { derivedFrom } : {}), page: { relPath: id } };
}

describe("lineageOrder", () => {
  test("a derivedFrom chain follows its root depth-first, children in map order", () => {
    const rows = lineageOrder([jp("c", "b"), jp("a"), jp("b", "a"), jp("d", "a")]);
    expect(rows.map((r) => [r.page.id, r.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 1],
    ]);
  });

  test("a cycle still shows every page once", () => {
    const rows = lineageOrder([jp("a", "b"), jp("b", "a"), jp("c")]);
    expect(rows.map((r) => r.page.id).sort()).toEqual(["a", "b", "c"]);
    expect(rows).toHaveLength(3);
  });
});

describe("activityStrip", () => {
  const run = NOW - 2 * HOUR;
  const today = osloDay(run);
  const ago = (n: number) => osloDay(run - n * DAY);

  test("the Oslo days the 28-day window touches (29 for this run), ending on the run's day; missing days read as zero", () => {
    const days = activityStrip([{ day: ago(3), commits: 2, sessions: 1 }], run);
    expect(days).toHaveLength(STRIP_DAYS + 1);
    expect(days[days.length - 1]!.day).toBe(today);
    expect(days[0]!.day).toBe(ago(28));
    expect(days.find((d) => d.day === ago(3))).toEqual({ day: ago(3), commits: 2, sessions: 1 });
    expect(days.find((d) => d.day === ago(4))).toEqual({ day: ago(4), commits: 0, sessions: 0 });
  });

  test("days before the sessions window carry no session count; from its first Oslo day on (9 days for this run) they do", () => {
    const days = activityStrip([{ day: ago(10), commits: 1, sessions: 0 }], run);
    expect(days.filter((d) => d.sessions !== null)).toHaveLength(STRIP_SESSION_DAYS + 1);
    expect(days.find((d) => d.day === ago(10))!.sessions).toBeNull();
    expect(days.find((d) => d.day === ago(9))!.sessions).toBeNull();
    expect(days.find((d) => d.day === ago(8))!.sessions).toBe(0);
  });

  test("a stored session count before the window is shown, not dropped, and opens the session run there", () => {
    const days = activityStrip([{ day: ago(10), commits: 1, sessions: 4 }], run);
    expect(days.find((d) => d.day === ago(10))!.sessions).toBe(4);
    expect(days.find((d) => d.day === ago(11))!.sessions).toBeNull();
    expect(days.find((d) => d.day === ago(9))!.sessions).toBe(0);
  });

  test("a 0-session day says only its commits; an empty day says no activity", () => {
    expect(stripDayLabel({ day: "2026-10-27", commits: 3, sessions: 0 })).toBe("2026-10-27: 3 commits");
    expect(stripDayLabel({ day: "2026-10-27", commits: 1, sessions: 2 })).toBe("2026-10-27: 1 commit, 2 sessions");
    expect(stripDayLabel({ day: "2026-10-01", commits: 0, sessions: null })).toBe("2026-10-01: no activity");
  });

  test("the html marks the commits-only run and never prints 0 sessions", () => {
    const html = activityStripHtml([{ day: ago(1), commits: 3, sessions: 0 }, { day: ago(12), commits: 1, sessions: 0 }], run);
    expect(html).toContain("earlier · commits only");
    expect(html).toContain("Sessions are counted from 2026-10-21 on.");
    expect(html).not.toMatch(/0 sessions?/);
    expect(html).toContain("4 commits on 2 days");
    expect(html.match(/class="wiki-ef-day/g)).toHaveLength(29);
    expect(html.match(/wiki-ef-day[^"]* old/g)).toHaveLength(20);
    expect(html).not.toContain("wiki-ef-sess");
  });

  // The run at 10:00 on 10-29 (Oslo, UTC+1): `dailyActivity`'s rolling windows
  // reach back into 10-21 for sessions and 10-01 for commits.
  test("a stored session count on the 8-day window's first, partial day is kept", () => {
    const days = activityStrip([{ day: "2026-10-21", commits: 0, sessions: 2 }], run);
    expect(days.find((d) => d.day === "2026-10-21")).toEqual({ day: "2026-10-21", commits: 0, sessions: 2 });
    const html = activityStripHtml([{ day: "2026-10-21", commits: 0, sessions: 2 }], run);
    expect(html).toContain("2 sessions since 2026-10-21");
    expect(html).toContain('title="2026-10-21: 2 sessions"><span class="wiki-ef-sess"');
  });

  test("a stored commit count on the 28-day window's first, partial day is kept", () => {
    const days = activityStrip([{ day: "2026-10-01", commits: 1, sessions: 0 }], run);
    expect(days[0]).toEqual({ day: "2026-10-01", commits: 1, sessions: null });
    expect(activityStripHtml([{ day: "2026-10-01", commits: 1, sessions: 0 }], run)).toContain("1 commit on 1 day");
    // The effort page's strip keeps its section heading; only the head card asks for a div (PR 942).
    expect(activityStripHtml([], run)).toContain('<h2 class="wiki-ef-h">Activity, last 28 days</h2>');
  });

  test("a stored day older than the 28-day window widens the strip instead of vanishing", () => {
    const days = activityStrip([{ day: "2026-09-29", commits: 2, sessions: 0 }], run);
    expect(days[0]).toEqual({ day: "2026-09-29", commits: 2, sessions: null });
    expect(days).toHaveLength(31);
  });

  test("a memo shorter than 8 days counts sessions from its own first day", () => {
    const days = activityStrip([], run, Date.parse("2026-10-24T08:00:00Z"));
    expect(days.find((d) => d.day === "2026-10-23")!.sessions).toBeNull();
    expect(days.find((d) => d.day === "2026-10-24")!.sessions).toBe(0);
  });

  test("a session day the sessions memo never covered keeps its count, and the session run starts there", () => {
    const days = activityStrip([{ day: "2026-10-22", commits: 0, sessions: 1 }], run, Date.parse("2026-10-24T08:00:00Z"));
    expect(days.find((d) => d.day === "2026-10-21")!.sessions).toBeNull();
    expect(days.find((d) => d.day === "2026-10-22")!.sessions).toBe(1);
    expect(days.find((d) => d.day === "2026-10-23")!.sessions).toBe(0);
  });

  test("a memo reaching past the 28-day window leaves no commits-only run, and the note drops out", () => {
    const html = activityStripHtml([], run, run - 40 * DAY);
    expect(html).not.toContain("commits only");
    expect(html).not.toContain("Days before");
    expect(html).toContain("since 2026-10-01 · commits and sessions");
  });

  test("the strip's accessible name puts a period between the summary and the note", () => {
    const html = activityStripHtml([{ day: ago(1), commits: 3, sessions: 0 }], run);
    expect(html).toContain('aria-label="3 commits on 1 day. Days before 2026-10-21 count commits only."');
    expect(activityStripHtml([], run)).toContain('aria-label="No commits or sessions in the last 28 days. Days before');
    expect(html).toMatch(/class="wiki-ef-strip"[^>]* tabindex="0"/);
  });

  /** The strip's two runs as rendered: label, cell days, session dots. */
  const runs = (html: string) =>
    [...html.matchAll(/<div class="wiki-ef-run( old)?"[^>]*><div class="wiki-ef-run-label">([^<]*)<\/div><div class="wiki-ef-cells">(.*?)<\/div><\/div>/g)].map((m) => ({
      old: m[1] === " old",
      label: m[2]!,
      days: [...m[3]!.matchAll(/title="(\d{4}-\d\d-\d\d)/g)].map((d) => d[1]!),
      dots: (m[3]!.match(/wiki-ef-sess/g) ?? []).length,
    }));
  const MIN = 60_000;

  test("a stored session on the last day before the window opens the session run there, never inside commits only", () => {
    // Run 2026-10-29 10:00Z; the 8-day window opens on 10-21, the session is on 10-20.
    const daily = [{ day: "2026-10-20", commits: 1, sessions: 2 }];
    const html = activityStripHtml(daily, run);
    const [old, recent] = runs(html);
    expect(old!.dots).toBe(0);
    expect(old!.days[old!.days.length - 1]).toBe("2026-10-19");
    expect(recent!.days[0]).toBe("2026-10-20");
    expect(old!.label).toBe("earlier · commits only");
    expect(recent!.label).toBe("since 2026-10-20 · commits and sessions");
    expect(recent!.days).toHaveLength(10);
    expect(recent!.dots).toBe(1);
    expect(html).toContain("1 commit on 1 day · 2 sessions since 2026-10-20");
    expect(html).toContain('aria-label="1 commit on 1 day · 2 sessions since 2026-10-20. Days before 2026-10-20 count commits only."');
    expect(html).not.toContain("last 8 days");
  });

  test("a stored session two days before the window still lands in the session run, with every day after it", () => {
    const html = activityStripHtml([{ day: "2026-10-19", commits: 0, sessions: 4 }], run);
    const [old, recent] = runs(html);
    expect(old!.dots).toBe(0);
    expect(recent!.days[0]).toBe("2026-10-19");
    expect(recent!.days).toHaveLength(11);
    expect(recent!.dots).toBe(1);
    expect(activityStrip([{ day: "2026-10-19", commits: 0, sessions: 4 }], run).find((d) => d.day === "2026-10-20")!.sessions).toBe(0);
  });

  test("a memo older than the run, reaching back to D-9 (2026-10-25, the autumn DST day): the session run starts on the memo's day", () => {
    // Run 2026-10-25 23:30 Oslo (CET); the memo is 40 min older, so it starts 10-17 23:50 Oslo (CEST).
    const r = Date.parse("2026-10-25T22:30:00Z");
    const since = r - 8 * DAY - 40 * MIN;
    const daily = [{ day: "2026-10-17", commits: 0, sessions: 1 }, { day: "2026-09-28", commits: 2, sessions: 0 }];
    expect(activityStrip(daily, r, since)).toHaveLength(28);
    // The memo covered 10-17 even with nothing stored there: 0, not null.
    expect(activityStrip([], r, since).find((d) => d.day === "2026-10-17")!.sessions).toBe(0);
    const html = activityStripHtml(daily, r, since);
    const [old, recent] = runs(html);
    expect(old!.days[0]).toBe("2026-09-28");
    expect(old!.dots).toBe(0);
    expect(old!.days).toHaveLength(19);
    expect(recent!.days[0]).toBe("2026-10-17");
    expect(recent!.label).toBe("since 2026-10-17 · commits and sessions");
    expect(recent!.days[recent!.days.length - 1]).toBe("2026-10-25");
    expect(recent!.days).toHaveLength(9);
    expect(recent!.dots).toBe(1);
    expect(html).toContain("2 commits on 2 days · 1 session since 2026-10-17");
  });

  test("the spring DST run (2026-03-29) spans 30 days, 10 of them counting sessions, and says no day count", () => {
    // Run 2026-03-30 00:30 Oslo (CEST): the 28-day window opens 03-01 23:30 CET, the 8-day one 03-21 23:30 CET.
    const r = Date.parse("2026-03-29T22:30:00Z");
    const html = activityStripHtml([{ day: "2026-03-25", commits: 1, sessions: 1 }], r, r - 8 * DAY);
    const [old, recent] = runs(html);
    expect(old!.days).toHaveLength(20);
    expect(old!.days[0]).toBe("2026-03-01");
    expect(recent!.days).toHaveLength(10);
    expect(recent!.days[0]).toBe("2026-03-21");
    expect(recent!.label).toBe("since 2026-03-21 · commits and sessions");
    expect(html).toContain("1 commit on 1 day · 1 session since 2026-03-21");
    expect(html).not.toContain("last 8");
  });

  test("a run late on 2026-10-30 (CET, window opening in CEST) spans 28 days, 8 counting sessions", () => {
    const r = Date.parse("2026-10-30T22:30:00Z");
    const [old, recent] = runs(activityStripHtml([], r, r - 8 * DAY));
    expect(old!.days).toHaveLength(20);
    expect(old!.days[0]).toBe("2026-10-03");
    expect(recent!.days).toHaveLength(8);
    expect(recent!.label).toBe("since 2026-10-23 · commits and sessions");
  });

  test("a session day gets its dot; an empty effort says so", () => {
    expect(activityStripHtml([{ day: ago(0), commits: 0, sessions: 2 }], run)).toContain("wiki-ef-sess");
    expect(activityStripHtml([], run)).toContain("No commits or sessions in the last 28 days.");
  });
});

describe("lookupEffort and the dropped page", () => {
  const m = map({
    efforts: [effort("new-name", ["plans/a.mdx"], { name: "Shipping pipeline", aliases: ["Old Name", "Fable ops"] }), effort("other", ["plans/b.mdx"])],
  });

  // Efforts whose name and aliases slugify to "" (non-Latin, punctuation, emoji).
  const blank = map({
    efforts: [effort("drift", ["plans/a.mdx"]), effort("jp", ["plans/b.mdx"], { name: "日本語", aliases: ["—", "🚀"] })],
  });

  // `slugifyEffortId` collapses `--` and trims a trailing `-`, but
  // `EFFORT_ID_RE` accepts both, so a hand-edited map can hold such an id.
  const raw = map({ efforts: [effort("a--b", ["plans/a.mdx"]), effort("c-", ["plans/b.mdx"]), effort("a-b", ["plans/a.mdx"], { name: "Other" })] });

  test("an unknown id is escaped wherever it shows", () => {
    const v = view(m, '<img src=x onerror="1">');
    expect(v.article).not.toContain("<img");
    expect(v.article).toContain("&lt;img");
  });
});

describe("the Pages note over every (joined, moved, gone, remaining) combination", () => {
  const RUN = NOW - 2 * HOUR;
  const old = { gitCreatedMs: RUN - 40 * DAY, gitTouchedMs: RUN - 30 * DAY };
  const NOTE_RE = /<h2 class="wiki-ef-h">Pages<\/h2><div class="wiki-ef-note">([^<]*)<\/div>/;
  const pagesWord = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;
  /** The one true note for an effort that shows no rows, or none when it shows any. */
  const expected = (rows: number, moved: number, gone: number): string | null => {
    if (rows > 0) return null;
    if (moved > 0 && gone > 0) return `None of this effort’s pages are here now: ${moved} moved to another effort, ${gone} no longer in the wiki.`;
    if (moved > 0) return "Every page of this effort moved to another effort since the run.";
    if (gone > 0) return "None of this effort’s pages are in the wiki any more.";
    return "This effort has no pages.";
  };
  const counts = [0, 1, 2];
  for (const joined of counts)
    for (const moved of counts)
      for (const gone of counts)
        for (const remaining of counts) {
          test(`joined ${joined}, moved ${moved}, gone ${gone}, remaining ${remaining}`, () => {
            const ids = (kind: string, n: number) => Array.from({ length: n }, (_, i) => `plans/${kind}${i}.mdx`);
            const m = map({ runAtMs: RUN, efforts: [effort("a", [...ids("r", remaining), ...ids("m", moved), ...ids("g", gone)]), effort("b", [])] });
            const pages: EffortPageListing[] = [
              ...ids("r", remaining).map((relPath) => ({ relPath, title: relPath, ...old })),
              ...ids("m", moved).map((relPath) => ({ relPath, title: relPath, effort: "b", ...old })),
              ...ids("j", joined).map((relPath) => ({ relPath, title: relPath, effort: "a", gitDirty: true, mtimeMs: NOW })),
            ];
            const { article } = view(m, "a", { pages });
            const rows = joined + remaining;
            expect(article).toContain(`${pagesWord(rows)}${gone > 0 ? ` (${gone} no longer in the wiki)` : ""}<`);
            const note = article.match(NOTE_RE)?.[1] ?? null;
            expect(note).toBe(expected(rows, moved, gone));
            expect(article.includes("Moved to another effort")).toBe(moved > 0);
            if (moved > 0) expect(article).toContain(`Moved to another effort <span class="wiki-ef-count">${moved}</span>`);
          });
        }
});

describe("the name proposal line (effort-names P1)", () => {
  test("under the title: the name, the why with its page link, and Rename and Keep both disabled", () => {
    const m = map({ efforts: [effort("a", ["plans/a.mdx", "plans/b.mdx"], { name: "Alpha", proposedName: "Alpha <and> beta", proposedWhy: "⟦plans/b.mdx⟧ moved in." })] });
    const { article } = view(m, "a");
    const line = article.match(/<p lang="en" class="wiki-ef-proposal">.*?<\/p>/)?.[0] ?? "";
    expect(article.indexOf("<h1>Alpha</h1>")).toBeLessThan(article.indexOf('class="wiki-ef-proposal"'));
    expect(line).toContain("«Alpha &lt;and&gt; beta»");
    expect(line).toContain(`href="${href("plans/b.mdx")}"`);
    expect(line).toContain("Plan &lt;B&gt;");
    const buttons = [...line.matchAll(/<button\b[^>]*>(\w+)<\/button>/g)];
    expect(buttons.map((b) => b[1])).toEqual(["Rename", "Keep"]);
    for (const b of buttons) expect(b[0]).toMatch(/\bdisabled\b/);
  });

  test("a why naming a page the listing no longer holds reads as its file stem", () => {
    const m = map({ efforts: [effort("a", ["plans/a.mdx"], { proposedName: "New", proposedWhy: "⟦plans/gone.mdx⟧ joined." })] });
    expect(view(m, "a").article).toContain("— gone joined.");
  });

  test("no proposal, no line; a proposal without a why shows the name and the buttons", () => {
    expect(view(map({ efforts: [effort("a", ["plans/a.mdx"])] }), "a").article).not.toContain("wiki-ef-proposal");
    const bare = view(map({ efforts: [effort("a", ["plans/a.mdx"], { proposedName: "New" })] }), "a").article;
    expect(bare).toContain("«New»");
    expect(bare).not.toContain("wiki-ef-proposal-why");
  });

  test("joinWorkMap rewrites the why's markers to the listing's spelling", () => {
    const m = map({ efforts: [effort("a", ["plans/a.mdx"], { proposedName: "New", proposedWhy: "⟦Plans/B.mdx⟧ and ⟦plans/gone.mdx⟧" })] });
    expect(joinWorkMap(m, PAGES, NOW).efforts[0]!.proposedWhy).toBe("⟦plans/b.mdx⟧ and gone");
  });
});

describe("earlier work on the effort page (rail tabs PR 2)", () => {
  const list: EarlierList = {
    version: 1,
    entries: [
      { id: "old-work", name: "Old <work>", state: "shipped", oneLine: "Ended with ⟦plans/b.mdx⟧.", pages: ["plans/b.mdx", "plans/c.mdx"].map((id) => ({ id, role: "report", source: "map" })) },
      { id: "e1", name: "x", state: "active", oneLine: "", pages: [{ id: "plans/d.mdx", role: "followup", source: "map" }] },
    ],
    edges: [{ id: "old-work", from: [["plans/c.mdx", "plans/b.mdx"]] }],
  };
  const m = map({ efforts: [effort("e1", ["plans/a.mdx"])], retired: [{ id: "old-work", name: "Retired name", lastActive: 1 }] });
  const pages = PAGES.map((p) => (p.relPath === "plans/c.mdx" ? { ...p, effort: "old-work", workedMs: NOW - 30 * DAY } : p.relPath === "plans/b.mdx" ? { ...p, gitTouchedMs: NOW } : p));
  const listing = [...pages, { relPath: "plans/new.mdx", title: "New one", effort: "old-work" }, { relPath: "plans/d2.mdx", title: "D2" }];

  test("lookupEffort: a living effort first, then an earlier one, before `retired`, by its slug too", () => {
    const j = joinWorkMap(m, listing, NOW, list);
    expect(lookupEffort(j, "e1")).toMatchObject({ kind: "found" });
    expect(lookupEffort(j, "old-work")).toMatchObject({ kind: "earlier", earlier: { name: "Old <work>" } });
    expect(lookupEffort(j, "Old Work")).toMatchObject({ kind: "earlier" });
    expect(lookupEffort(joinWorkMap(m, listing, NOW), "old-work")).toMatchObject({ kind: "retired" });
    expect(lookupEffort({ ...j, retired: [] }, "older")).toMatchObject({ kind: "dropped" });
  });

  test("an earlier effort's page: its name, «earlier» and the day, its line, its pages as a tree, and a declaring page no entry holds", () => {
    const { article, connections } = view(m, "old-work", { pages: listing, earlier: list });
    expect(article).toContain("<h1>Old &lt;work&gt;</h1>");
    expect(article).toContain('wm-state-earlier">earlier</span>');
    expect(article).toContain(`last worked on ${osloDay(NOW - 30 * DAY)}`);
    expect(article).toMatch(/Ended with <a [^>]*data-relpath="plans\/b.mdx"/);
    expect([...article.matchAll(/data-depth="(\d)".*?data-relpath="([^"]+)"/g)].map((x) => [x[2], x[1]])).toEqual([["plans/b.mdx", "0"], ["plans/c.mdx", "1"], ["plans/new.mdx", "0"]]);
    expect(article).toMatch(/Pages that declare it <span class="wiki-ef-count">1</);
    expect(article.toLowerCase()).not.toContain("retired");
    expect(article).not.toContain("no longer in the map");
    // A series was never in a map, so neither text says its pages were.
    expect(article).toContain("This effort is not in the work map now.");
    expect(view(m, "e1", { pages: listing, earlier: list }).article).toContain("Older pages of this effort; the last organize run did not place them.");
    expect(connections).toContain("earlier effort");
  });

  test("a living effort lists its earlier pages in a section under the map's; with no list there is none", () => {
    const { article } = view(m, "e1", { pages: listing, earlier: list });
    expect(article.indexOf("Earlier in this effort")).toBeGreaterThan(article.indexOf('data-relpath="plans/a.mdx"'));
    expect(article).toMatch(/Earlier in this effort <span class="wiki-ef-count">1<.*data-relpath="plans\/d.mdx"/);
    expect(article).toMatch(/wiki-ef-meta">1 page</);
    expect(view(m, "e1", { pages: listing }).article).not.toContain("Earlier in this effort");
  });
});

test("a Needs you item the GitHub check found done leaves the list with its own note, not «marked done»", () => {
  const need = (title: string) => ({ title, kind: "decision", why: "", action: "", pages: ["plans/a.mdx"], effort: "e" });
  const m = map({ needsYou: [need("One"), need("Two"), need("Three")] as WorkMap["needsYou"], efforts: [effort("e", ["plans/a.mdx"])] });
  const view = (done: string[], struck: string[]) => effortView({ map: m, pages: PAGES, id: "e", wiki: "w", startHref: "/", hrefFor: String, effortHref: String, done: new Set(done), struck: new Set(struck), now: NOW }).article;
  const html = view(["decision|One"], ["decision|One", "decision|Two"]);
  expect(html.match(/class="wiki-ef-need"/g)).toHaveLength(1);
  expect(html).toContain("1 item marked done on the Your work card.");
  expect(html).toContain("1 item done: GitHub merged the PRs it asks for.");
  expect(view([], [])).not.toContain("GitHub merged");
});
