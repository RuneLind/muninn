/**
 * The preview of the run over the rest in the rail's Earlier tab (plan
 * `muninn-wiki-rail-tabs`, PR 4): its line, its chip and its headings, and that
 * nothing else in the rail shows a trace of it. The list is the one the real
 * writers make, and the preview is what the GET would send.
 */

import { describe, expect, test } from "bun:test";
import { fresh, garden, gets, MAP, page, PAGES, previewOf, RUN, type Page } from "../../../test/rest-garden.ts";
import { previewAdditions } from "../../../wiki/work-map/earlier-preview.ts";
import { selectRest } from "../../../wiki/work-map/earlier-rest.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { previewHeadingHtml } from "./wiki-effort-heading.ts";
import { parseEarlierChip, railEarlierOf, railEffortIndex, railPreviewOf, type EarlierChip } from "./wiki-effort-rail.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { railEarlierChipsHtml, railPreviewLineHtml } from "./wiki-rail-tabs-view.ts";
import { buildRail, railMemberWhy, type RailEntry, type RailModel } from "./wiki-recents.ts";

const NOW = RUN + 1;
const LIST = (await garden()).list();
const listing = (pages: readonly Page[]) => pages as unknown as WikiListing[];

/** Ten more pages in no effort, so one heading can hold more than a fold's cut. */
const MANY = Array.from({ length: 10 }, (_, i) => page(`archive/m${i}.md`));
const ALL = [...PAGES, ...MANY, page("archive/c-figure.html", { parent: "archive/c.md", pairedBy: "folder" as never })];
const SENT = previewAdditions(
  LIST,
  MAP,
  previewOf(
    gets("shed", ["archive/c.md"]),
    fresh("moss", ["plans/a.md", "plans/b.md", "plans/f.md"], { from: [["plans/b.md", "plans/a.md"], ["plans/f.md", "plans/b.md"]] }),
    fresh("heap", MANY.map((p) => p.relPath)),
    gets("pond", ["archive/d.md"], { from: [["archive/d.md", "plans/fish.md"]] }),
  ),
).efforts;

const factsOf = (over: Partial<RailWikiFacts> = {}, pages: readonly Page[] = ALL): RailWikiFacts => ({
  allPages: listing(pages), projects: {}, activityWeights: DEFAULT_ACTIVITY_WEIGHTS, workedGate: null, work: null,
  efforts: railEffortIndex(MAP, listing(pages), NOW, { folders: true }),
  mapRunAtMs: RUN,
  earlier: railEarlierOf(MAP, listing(pages), NOW, LIST),
  ...over,
});
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };
const VIEWER: RailViewer = { mode: "updated", now: NOW, filters: INERT, showRetired: false, familiesOn: false, effortsOn: true, pins: [], openFolds: [], tab: "earlier", movesPersonal: true };
const PREVIEW = railPreviewOf(SENT, listing(ALL));
const NONE = factsOf();
const WITH = factsOf({ preview: PREVIEW });
const rail = (over: Partial<RailViewer> = {}, facts = WITH): RailModel => buildRail(railInputFor(facts, { ...VIEWER, ...over }));
const chip = (earlierChip: EarlierChip, over: Partial<RailViewer> = {}, facts = WITH) => rail({ earlierChip, ...over }, facts);
const of = <K extends RailEntry["kind"]>(m: RailModel, kind: K) => m.entries.filter((e): e is Extract<RailEntry, { kind: K }> => e.kind === kind);
const rels = (m: RailModel) => of(m, "row").map((e) => e.page.relPath);
const heads = (m: RailModel) => of(m, "preview-effort").map((e) => [e.effort.id, e.isNew, e.pages]);
const CHIPS = ["all", "open", "finished", "none"] as const;

describe("the script's list and the chip «Not in an effort»", () => {
  test("are the same pages, but for the newer and the declaring ones, each left out with its reason", () => {
    const pages = [
      ...ALL, page("plans/today.md", { gitTouchedMs: RUN + 1 }), page("plans/dirty.md", { gitDirty: true }), page("plans/says.md", { effort: "nobody" }),
      page("plans/gone.md", { culled: true }), page("plans/index.md"), page("projects/guide.md"), page("Blogs/Caps.md"),
      // Held by folder: a living effort's, an earlier one's.
      page("plans/shed/notes.md"), page("plans/pond/depth.md"),
    ];
    const facts = factsOf({}, pages);
    const chipped = railInputFor(facts, { ...VIEWER, earlierChip: "none" }).earlierChips!.noEffort.map((p) => p.relPath).sort();
    const held = new Map([...facts.earlier!.efforts, ...facts.earlier!.within, ...facts.earlier!.earlier]);
    const { ask, leftOut } = selectRest(pages, held, RUN, NOW);
    expect([...ask.map((p) => p.relPath), ...leftOut.map((l) => l.page)].sort()).toEqual(chipped);
    expect(leftOut.map((l) => l.page)).toEqual(["plans/dirty.md", "plans/says.md", "plans/today.md"]);
    expect(chipped).toContain("Blogs/Caps.md");
    for (const p of ["plans/shed/notes.md", "plans/pond/depth.md", "archive/c-figure.html"]) expect(chipped).not.toContain(p);
  });
});

describe("the line and the chip", () => {
  test("the line under the head, whatever chip is on; the chip after the others, counting the headings it lists", () => {
    for (const c of [...CHIPS, "preview"] as const) {
      const m = chip(c);
      expect(m.entries.slice(0, 3).map((e) => e.kind)).toEqual(["tab-head", "preview-line", "earlier-chips"]);
      expect(of(m, "earlier-chips")[0]!.counts.preview).toBe(4);
    }
    expect(railPreviewLineHtml(of(rail(), "preview-line")[0]!)).toContain(">Preview: 2 new efforts, 2 that get pages, 15 pages placed, nothing written<");
    const html = railEarlierChipsHtml(of(chip("preview"), "earlier-chips")[0]!);
    expect([...html.matchAll(/data-rail-earlier-chip="(\w+)" aria-pressed="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(["all:false", "open:false", "finished:false", "none:false", "preview:true"]);
    expect(html).toContain('Preview<span class="wiki-rail-tab-n">4</span>');
    expect(parseEarlierChip("preview")).toBe("preview");
  });

  test("the count is the headings listed, also when a facet hides some or a page is gone", () => {
    const filters = { ...INERT, folder: "plans" };
    expect(heads(chip("preview", { filters }))).toEqual([["moss", true, 3]]);
    expect(of(chip("all", { filters }), "earlier-chips")[0]!.counts.preview).toBe(1);
    const pages = ALL.filter((p) => p.relPath !== "archive/d.md");
    const m = chip("preview", {}, factsOf({ preview: railPreviewOf(SENT, listing(pages)) }, pages));
    expect(heads(m).map(([id]) => id)).toEqual(["moss", "heap", "shed"]);
    expect(of(m, "earlier-chips")[0]!.counts.preview).toBe(3);
  });

  test("a preview that could not be read: the line says so, and there is no chip", () => {
    const m = rail({ earlierChip: "preview" }, factsOf({ previewError: true }));
    expect(of(m, "preview-line")).toEqual([{ kind: "preview-line", section: "series", totals: null }]);
    expect(railPreviewLineHtml(of(m, "preview-line")[0]!)).toContain("could not be read");
    expect(railEarlierChipsHtml(of(m, "earlier-chips")[0]!)).not.toContain("Preview");
    expect(of(m, "earlier-chips")[0]!.on).toBe("all");
  });

  test("the chip goes back to All when the preview is gone", () => {
    expect(chip("preview", {}, NONE)).toEqual(chip("all", {}, NONE));
  });
});

describe("nothing else shows a trace of it", () => {
  test("under the other chips the tab is the same but for the line and the count, and the tab's number does not move", () => {
    for (const c of CHIPS) {
      const m = chip(c);
      const without = m.entries.filter((e) => e.kind !== "preview-line").map((e): RailEntry => (e.kind === "earlier-chips" ? { ...e, counts: (({ preview: _, ...x }) => x)(e.counts) } : e));
      expect({ ...m, entries: without }).toEqual(chip(c, {}, NONE));
      expect(chip("preview").tabs).toEqual(m.tabs!);
    }
  });

  test("the Efforts tab, Latest, a query, a Jira filter and «group by effort» off are the same, also with the chip left on", () => {
    for (const over of [{ tab: "efforts" }, { tab: "latest" }, { filters: { ...INERT, q: "T" } }, { filters: { ...INERT, jira: "ABC-1" } }, { effortsOn: false }] as Partial<RailViewer>[]) {
      expect(chip("preview", over)).toEqual(chip("all", over, NONE));
    }
  });

  test("with no mark nothing of it is drawn", () => {
    const { placed: _, ...plain } = LIST;
    const earlier = railEarlierOf(MAP, listing(ALL), NOW, plain);
    expect(chip("preview", {}, factsOf({ preview: PREVIEW, previewError: true, earlier }))).toEqual(rail({}, factsOf({ earlier })));
  });

  test("with no preview the four chips are main's markup", () => {
    expect(railEarlierChipsHtml(of(rail({}, NONE), "earlier-chips")[0]!).match(/data-rail-earlier-chip/g)).toHaveLength(4);
    expect(of(rail({}, NONE), "earlier-chips")[0]!.counts).toEqual({ all: 2, open: 0, finished: 2, none: 16 });
  });
});

test("a page retired between the run and the read is not drawn and not counted", () => {
  const pages = ALL.map((p) => (["plans/a.md", "archive/c.md"].includes(p.relPath) ? { ...p, culled: true as const } : p));
  // «Show retired» is on, so only the preview's own filter can leave it out.
  const m = chip("preview", { showRetired: true }, factsOf({ preview: railPreviewOf(SENT, listing(pages)) }, pages));
  expect(heads(m)).toEqual([["moss", true, 2], ["heap", true, 10], ["pond", false, 1]]);
  expect(rels(m)).not.toContain("plans/a.md");
});

describe("under the chip", () => {
  test("the new efforts, then the ones that get pages, a living one too, all open, each with only the pages it gets", () => {
    const m = chip("preview");
    expect(heads(m)).toEqual([["moss", true, 3], ["heap", true, 10], ["shed", false, 1], ["pond", false, 1]]);
    expect(of(m, "preview-effort").every((e) => !e.folded)).toBe(true);
    expect(rels(m).filter((r) => /fish|pond|rake|shed/.test(r))).toEqual([]);
    expect(m.entries[0]).toMatchObject({ label: "4 in the preview" });
  });

  test("a tree in both lenses, with no cut: more than 8 pages under one heading", () => {
    for (const lens of ["all", "overview"] as const) {
      const m = chip("preview", { lens });
      const level = (rel: string) => of(m, "row").find((r) => r.page.relPath === rel)!.tree?.level;
      expect([level("plans/a.md"), level("plans/b.md"), level("plans/f.md")]).toEqual([0, 1, 2]);
      // Its source is one of the pages pond has already, which are not drawn.
      expect(level("archive/d.md")).toBe(0);
      expect(rels(m).filter((r) => r.startsWith("archive/m"))).toHaveLength(10);
      expect(of(m, "more")).toEqual([]);
    }
  });

  test("a row's hover says it is the preview, for a new effort and for one that gets pages, an attachment too", () => {
    // The open attachment opens its parent's row.
    const why = (rel: string) => railMemberWhy(of(chip("preview", { openRelPath: "archive/c-figure.html" }), "row").find((r) => r.page.relPath === rel)!.member);
    expect(why("plans/a.md")).toBe("Preview: in the new effort moss name. Nothing is written yet");
    for (const rel of ["archive/c.md", "archive/c-figure.html"]) expect(why(rel)).toBe("Preview: the effort The shed would get this page. Nothing is written yet");
    expect(railMemberWhy({ label: "Shed", kind: "effort" })).toBe("In the Shed effort");
  });

  test("`shown` counts its pages with their attachments, in a closed heading too", () => {
    expect(chip("preview").shown).toBe(16);
    const m = chip("preview", { previewFolded: new Set(["moss", "heap"]) });
    expect(of(m, "preview-effort").map((e) => e.folded)).toEqual([true, true, false, false]);
    expect(rels(m)).toEqual(["archive/c.md", "archive/d.md"]);
    expect(m.shown).toBe(16);
    expect(of(m, "earlier-chips")[0]!.counts.preview).toBe(4);
  });

  test("a pinned page is a row here, as it is under «Not in an effort»", () => {
    const m = chip("preview", { pins: ["plans/a.md"] });
    expect(rels(m)).toContain("plans/a.md");
    expect(of(m, "ghost")).toEqual([]);
    expect(m.shown).toBe(16);
    // And a pinned attachment stays under its parent.
    const pinned = chip("preview", { pins: ["archive/c-figure.html"] });
    expect(of(pinned, "row").find((r) => r.page.relPath === "archive/c.md")!.children).toHaveLength(1);
    expect(pinned.shown).toBe(16);
  });

  test("the headings: a new one says so and links nowhere, an existing one says what it gets and links to its page", () => {
    const [moss, , shed] = of(chip("preview"), "preview-effort");
    const html = (e: typeof moss) => previewHeadingHtml(e!, { href: "/wiki?effort=x", forcedWhy: "", oneLine: "A <line>." });
    expect(html(moss)).toContain('<span class="wiki-preview-new">new</span>');
    expect(html(moss)).toContain(">3 pages<");
    expect(html(moss)).not.toContain("<a ");
    expect(html(moss)).toContain("A &lt;line&gt;.");
    expect(html(shed)).toContain(">gets 1 page<");
    expect(html(shed)).toContain('<a class="wiki-effort-open" href="/wiki?effort=x" data-effort-link="shed"');
    expect(html(shed)).not.toContain("wiki-preview-new");
  });
});

describe("the open page and the line that names its tab (D15)", () => {
  const line = (m: RailModel) => of(m, "elsewhere").map((e) => [e.page.relPath, e.tab]);

  test("a page the preview places is here under the chip, its heading held open, and in Latest by every other", () => {
    const at = { openRelPath: "plans/b.md", previewFolded: new Set(["moss", "heap"]) };
    const m = chip("preview", at);
    expect(line(m)).toEqual([]);
    expect(of(m, "preview-effort").map((e) => [e.effort.id, e.folded, !!e.forcedOpen])).toEqual([["moss", false, true], ["heap", true, false], ["shed", false, false], ["pond", false, false]]);
    for (const c of ["all", "open", "finished"] as const) expect(line(chip(c, at))).toEqual([["plans/b.md", "latest"]]);
    expect(line(rail({ ...at, tab: "efforts" }))).toEqual([["plans/b.md", "latest"]]);
    // An attachment under one of its rows.
    const child = { openRelPath: "archive/c-figure.html", previewFolded: new Set(["shed"]) };
    expect(line(chip("preview", child))).toEqual([]);
    expect(rels(chip("preview", child))).toContain("archive/c-figure.html");
  });

  test("a page the chip does not list: this tab when an earlier effort holds it, else the tab that does", () => {
    expect(line(chip("preview", { openRelPath: "plans/fish.md" }))).toEqual([["plans/fish.md", "earlier"]]);
    expect(line(chip("preview", { openRelPath: "plans/shed.md" }))).toEqual([["plans/shed.md", "efforts"]]);
    const pages = [...ALL, page("plans/alone.md")];
    expect(line(chip("preview", { openRelPath: "plans/alone.md" }, factsOf({ preview: PREVIEW }, pages)))).toEqual([["plans/alone.md", "latest"]]);
  });
});
