/**
 * The card under the article head (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`): which card a page gets for each map
 * state, and what each card holds. Pure: the builders take the map and the
 * listing.
 */
import { describe, expect, test } from "bun:test";
import { focusSpotIn, focusSpotOf, headCardCss, headCardHtml, lastWorkedDay, runTimeLabel, type HeadCardInput } from "./wiki-head-card.ts";
import { Window } from "happy-dom";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import type { WikiListing } from "./wiki-filter.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString().slice(0, 10);
const page = (rel: string, title: string, extra: Partial<WikiListing> = {}) =>
  ({ relPath: rel, name: rel.split("/").pop()!.replace(/\.mdx?$/, ""), title, type: "plan", tags: [], ...extra }) as unknown as WikiListing;

// A three-page series: b and c in the effort «Prod», a in none.
const A = page("plans/a.mdx", "Alpha", { series: "trip", plan_status: "shipped", updated: day(30) } as Partial<WikiListing>);
const B = page("plans/b.mdx", "Beta", { series: "trip", plan_status: "blocked", updated: day(10) } as Partial<WikiListing>);
const C = page("plans/c.mdx", "Gamma", { series: "trip", plan_status: "in-flight", updated: day(2) } as Partial<WikiListing>);
const D = page("plans/d.mdx", "Delta", { updated: day(1) } as Partial<WikiListing>);
const LONE = page("plans/lone.mdx", "Lone");
const PAGES = [A, B, C, D, LONE];

const workMap = (over: Record<string, unknown> = {}) =>
  ({
    version: 1, wiki: "w", runAtMs: NOW, model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "", themes: [], loose: [],
    needsYou: [
      { kind: "decide", title: "Approve ⟦plans/b.mdx⟧", effort: "prod", why: "", action: "", pages: [] },
      { kind: "decide", title: "Already done", effort: "prod", why: "", action: "", pages: [] },
    ],
    efforts: [
      {
        id: "prod", name: "Prod", aliases: [], oneLine: "Ship it, see ⟦plans/c.mdx⟧", state: "active",
        pages: [{ id: "plans/b.mdx", role: "plan" }, { id: "plans/c.mdx", role: "plan", derivedFrom: "plans/b.mdx" }, { id: "plans/d.mdx", role: "report" }],
        why: "", confidence: 1, next: "Deploy ⟦plans/d.mdx⟧", related: [],
        daily: [{ day: day(9), commits: 2, sessions: 1 }, { day: day(3), commits: 0, sessions: 0 }, { day: day(5), commits: 1, sessions: 0 }],
      },
    ],
    ...over,
  }) as unknown as AnyWorkMap;

const input = (p: WikiListing, map: AnyWorkMap | null, over: Partial<HeadCardInput> = {}): HeadCardInput => ({
  page: p, pages: PAGES, now: NOW, map, doneFor: () => new Set(), hrefFor: (r) => `/wiki?relPath=${r}`, editHtml: "", ...over,
});

describe("which card (D11, D12)", () => {
  test("a series page in a work effort: the effort card", () => {
    const html = headCardHtml(input(B, workMap()));
    expect(html).toContain('class="wiki-effort-card" data-effort="prod"');
    expect(html).not.toContain('class="wiki-series-head"');
  });
  test("a series page in no effort: the series card, «not part of an effort», the live part", () => {
    const html = headCardHtml(input(A, workMap()));
    expect(html).toContain('class="wiki-series-head"');
    expect(html).toContain("not part of an effort");
    expect(html).toContain("Live part: 2 of 3 pages are in «Prod»");
  });
  test("a page in neither: nothing", () => {
    expect(headCardHtml(input(LONE, workMap()))).toBe("");
    expect(headCardHtml(input(LONE, null))).toBe("");
  });
  test("an effort page in no series: the effort card", () => {
    expect(headCardHtml(input(D, workMap()))).toContain('data-effort="prod"');
  });
  test("no map yet, a failed GET or a wiki with none (map null): the series card, without the map's claims", () => {
    const html = headCardHtml(input(B, null));
    expect(html).toContain('class="wiki-series-head"');
    expect(html).not.toContain("not part of an effort");
    expect(html).not.toContain("Live part");
  });
  test("a themes map: the series card", () => {
    const themes = { ...workMap(), themes: [{ id: "t", name: "T", efforts: [] }], kind: "themes" } as unknown as AnyWorkMap;
    const html = headCardHtml(input(B, { ...(themes as object), sources: [] } as unknown as AnyWorkMap));
    // Whatever the themes map holds, the page gets no effort card.
    expect(html).not.toContain("wiki-effort-card");
  });
});

describe("the effort card (D11)", () => {
  const html = headCardHtml(input(C, workMap(), { doneFor: () => new Set(["decide|Already done"]), editHtml: '<button class="edit">edit series</button>' }));
  test("head: EFFORT name, state, last worked (the newest day with work), N pages", () => {
    expect(html).toMatch(/<span class="wiki-series-lbl">Effort<\/span><span class="wiki-series-name">Prod<\/span>/);
    expect(html).toContain(`last worked ${day(5)}`);
    expect(html).toContain("3 pages");
  });
  test("one line and next, their page markers as links with real hrefs", () => {
    expect(html).toContain('Ship it, see <a class="wiki-wm-link" href="/wiki?relPath=plans/c.mdx" data-relpath="plans/c.mdx">Gamma</a>');
    expect(html).toContain('data-relpath="plans/d.mdx">Delta</a>');
  });
  test("needs you, less what is marked done", () => {
    expect(html).toContain("✋ Needs you");
    expect(html).toContain('Approve <a class="wiki-wm-link" href="/wiki?relPath=plans/b.mdx" data-relpath="plans/b.mdx">Beta</a>');
    expect(html).not.toContain("Already done");
  });
  test("the pages as a tree by derivedFrom, this page marked", () => {
    expect(html).toContain('<li class="wiki-hc-page" style="--hc-depth:0"><button type="button" class="wiki-hc-go" data-series-go="plans/b.mdx"');
    expect(html).toContain('<li class="wiki-hc-page here" style="--hc-depth:1"><span class="wiki-hc-here" aria-current="page">Gamma</span>');
  });
  test("the series bar and «continue at», then a foot with «edit series» and the run", () => {
    expect(html).toContain('class="wiki-hc-bar"');
    expect(html).toContain("continue at:");
    expect(html).toMatch(/<div class="wiki-hc-foot"><button class="edit">edit series<\/button>.*Work map from /);
  });
});

describe("state words (fix round 1)", () => {
  test("every effort state reads capitalised in the card head, as the status line's words do", () => {
    for (const state of ["active", "cooling", "quiet", "shipped", "blocked", "proposed"]) {
      const map = workMap();
      (map.efforts[0] as { state: string }).state = state;
      const word = /<span class="wiki-hc-state[^"]*"><span class="wiki-sl-dot"[^>]*><\/span>([^<]*)<\/span>/.exec(headCardHtml(input(C, map)))?.[1] ?? "";
      expect(word).toBe(state[0]!.toUpperCase() + state.slice(1));
    }
  });
  test("a plan_status naming an Object.prototype key reads as itself in the bar", () => {
    const odd = page("plans/odd.mdx", "Odd", { series: "trip", plan_status: "constructor", updated: day(1) } as Partial<WikiListing>);
    const html = headCardHtml({ ...input(odd, null), pages: [...PAGES, odd] });
    expect(html).toContain('title="Odd — constructor"');
  });
});

describe("fix round 1 batch 2", () => {
  test("the done set is read under the map's own run, as the rail and the effort page read it", () => {
    const asked: number[] = [];
    const map = workMap({ runAtMs: NOW + 5 });
    const html = headCardHtml(input(C, map, { doneFor: (r: number) => (asked.push(r), new Set(r === NOW + 5 ? ["decide|Already done"] : [])) }));
    expect(asked).toEqual([NOW + 5]);
    expect(html).not.toContain("Already done");
  });
  test("the bar names every member and its state for a screen reader, oldest first, this page marked", () => {
    const html = headCardHtml(input(A, workMap()));
    const label = /class="wiki-hc-bar" role="img" aria-label="([^"]*)"/.exec(html)?.[1] ?? "";
    for (const t of ["Alpha", "Beta", "Gamma"]) expect(label).toContain(t);
    expect(label).toContain("Blocked");
    expect(label).toContain("Alpha (this page) — Shipped");
    // In the cells' own order, oldest first, and a member with no status says so.
    const cells = [...html.matchAll(/class="wiki-hc-cell[^"]*" title="([^"]*)"/g)].map((m) => m[1]!.split(" — ")[0]!);
    expect(label.split(": ")[1]!.split("; ").map((x) => x.split(" — ")[0]!.replace(" (this page)", ""))).toEqual(cells);
    const bare = page("plans/bare.mdx", "Bare", { series: "trip", updated: day(3) } as Partial<WikiListing>);
    expect(headCardHtml({ ...input(bare, null), pages: [...PAGES, bare] })).toContain("Bare (this page) — no status");
  });
  test("a status with no colour of its own still draws a visible cell (not the border colour)", () => {
    expect(headCardCss()).toMatch(/\.wiki-hc-cell \{[^}]*background: var\(--text-muted\)/);
  });
  test("«Live part» on a tie names the effort the map lists first", () => {
    // Two efforts hold two members each: «Prod» (listed first in the map) holds Gamma
    // and Eps, «Other» holds Beta and Delta2, the members the series meets first.
    const D2 = page("plans/d2.mdx", "Delta2", { series: "trip", plan_status: "shipped", updated: day(40) } as Partial<WikiListing>);
    const E = page("plans/e.mdx", "Eps", { series: "trip", plan_status: "shipped", updated: day(50) } as Partial<WikiListing>);
    const map = workMap();
    (map.efforts as unknown[]).push({ ...(map.efforts[0] as object), id: "other", name: "Other", pages: [{ id: "plans/b.mdx", role: "plan" }, { id: "plans/d2.mdx", role: "plan" }] });
    (map.efforts[0] as { pages: unknown[] }).pages = [{ id: "plans/c.mdx", role: "plan" }, { id: "plans/e.mdx", role: "plan" }];
    const html = headCardHtml({ ...input(A, map), pages: [A, B, C, D2, E, LONE] });
    expect(html).toContain("Live part: 2 of 5 pages are in «Prod»");
  });
});

describe("fix round 1 batch 3", () => {
  test("the card holds no heading element: the article's own headings come first under the title", () => {
    expect(headCardHtml(input(C, workMap()))).not.toMatch(/<h[1-6][\s>]/);
  });
  test("the foot prints the map's run as a day and a time, the card's other dates being ISO days", () => {
    expect(headCardHtml(input(C, workMap()))).toMatch(/Work map from \d{4}-\d{2}-\d{2} \d{2}:\d{2}</);
  });
});

describe("fix round 1 batch 4", () => {
  test("the open page in the tree is the current page for assistive tech", () => {
    expect(headCardHtml(input(C, workMap()))).toContain('<span class="wiki-hc-here" aria-current="page">Gamma</span>');
  });
});

describe("fix round 2 batch 1", () => {
  test("the run reads on the Oslo clock, as the strip's days do, whatever the reader's time zone", () => {
    // 23:30Z is 00:30 the next day in Oslo: the strip's last day is 2026-12-07.
    const at = Date.UTC(2026, 11, 6, 23, 30);
    expect(runTimeLabel(at)).toBe("2026-12-07 00:30");
    expect(runTimeLabel(at).slice(0, 10)).toBe(osloDay(at));
    expect(runTimeLabel(Date.UTC(2026, 5, 30, 22, 5))).toBe("2026-07-01 00:05");
  });
});

// Class check at round 3 (PR 942): a focused control is found again in the
// redrawn card by kind, key and occurrence, compared as attribute values.
describe("focus across a redraw: every kind of control", () => {
  const doc = new Window().document as unknown as Document;
  const card = (html: string) => {
    const d = doc.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild!;
  };
  const twice = workMap({});
  (twice.efforts[0] as { next: string }).next = "Deploy ⟦plans/d.mdx⟧ after ⟦plans/c.mdx⟧";
  const opts = { editHtml: '<button type="button" data-series-edit="plans/c.mdx">edit series</button>' };
  const html = headCardHtml(input(C, twice, opts));
  const pick = (c: Element, sel: string, n = 0) => c.querySelectorAll(sel)[n]!;
  const cases: [string, string, number][] = [
    ["edit series", "[data-series-edit]", 0],
    ["a tree button", '.wiki-hc-go[data-series-go="plans/d.mdx"]', 0],
    ["continue at", ".wiki-series-go", 0],
    ["the first link to a page", 'a[data-relpath="plans/c.mdx"]', 0],
    ["the second link to the same page", 'a[data-relpath="plans/c.mdx"]', 1],
    ["the activity strip", ".wiki-ef-strip", 0],
  ];
  for (const [name, sel, n] of cases) {
    test(`${name}: the same control in the redrawn card`, () => {
      const before = card(html), after = card(html);
      const spot = focusSpotOf(before, pick(before, sel, n));
      expect(focusSpotIn(after, spot!) === pick(after, sel, n)).toBe(true);
    });
  }
  test("a key with a newline, a quote or a backslash is compared, never parsed", () => {
    const c = card('<div><a data-relpath="a\nb.mdx" href="#">x</a><a data-relpath="q&quot;\\.mdx" href="#">y</a></div>');
    c.querySelector("a")!.setAttribute("data-relpath", "a\nb.mdx");
    for (const a of [...c.querySelectorAll("a")]) expect(focusSpotIn(c, focusSpotOf(c, a)!) === a).toBe(true);
  });
  test("an occurrence that is gone falls back to the last one of the same page; anything else is none", () => {
    const before = card(html);
    const spot = focusSpotOf(before, pick(before, 'a[data-relpath="plans/c.mdx"]', 1))!;
    const one = card(headCardHtml(input(C, workMap(), opts)));
    expect(focusSpotIn(one, spot) === pick(one, 'a[data-relpath="plans/c.mdx"]', 0)).toBe(true);
    expect(focusSpotOf(before, before.querySelector(".wiki-hc-head")!)).toBeNull();
    expect(focusSpotOf(before, null)).toBeNull();
  });
});

// Follow-up of PR 942: a prose link's occurrence counts within its section
// (the one-line, one need, the next step), so a need that appears or is ticked
// above the focused link leaves focus on that link.
describe("focus across a redraw that adds or drops a need", () => {
  const doc = new Window().document as unknown as Document;
  const card = (html: string) => {
    const d = doc.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild!;
  };
  const C_LINK = 'a[data-relpath="plans/c.mdx"]';
  const need = (title: string) => ({ kind: "decide", title, effort: "prod", why: "", action: "", pages: [] });
  const mapWith = (needs: object[]) => {
    const m = workMap({ needsYou: needs });
    (m.efforts[0] as { next: string }).next = "Deploy after ⟦plans/c.mdx⟧";
    return m;
  };
  const inNext = (c: Element) => c.querySelector(`.wiki-hc-next ${C_LINK}`)!;
  test("a new need linking the same page: focus stays on the next step's link", () => {
    const before = card(headCardHtml(input(C, mapWith([]))));
    const after = card(headCardHtml(input(C, mapWith([need("Check ⟦plans/c.mdx⟧")]))));
    expect(after.querySelectorAll(C_LINK).length).toBe(3);
    expect(focusSpotIn(after, focusSpotOf(before, inNext(before))!) === inNext(after)).toBe(true);
  });
  test("a ticked need above: focus stays on the later need's link", () => {
    const needs = [need("First ⟦plans/c.mdx⟧"), need("Second ⟦plans/c.mdx⟧")];
    const second = (c: Element) => [...c.querySelectorAll(".wiki-hc-needs li")].find((li) => li.textContent!.startsWith("Second"))!.querySelector(C_LINK)!;
    const before = card(headCardHtml(input(C, mapWith(needs))));
    const after = card(headCardHtml(input(C, mapWith(needs), { doneFor: () => new Set(["decide|First ⟦plans/c.mdx⟧"]) })));
    expect(focusSpotIn(after, focusSpotOf(before, second(before))!) === second(after)).toBe(true);
  });
  test("a new need above the focused one: focus stays on the focused need's link", () => {
    const second = need("Second ⟦plans/c.mdx⟧");
    const inSecond = (c: Element) => [...c.querySelectorAll(".wiki-hc-needs li")].find((li) => li.textContent!.startsWith("Second"))!.querySelector(C_LINK)!;
    const before = card(headCardHtml(input(C, mapWith([second]))));
    const after = card(headCardHtml(input(C, mapWith([need("First ⟦plans/c.mdx⟧"), second]))));
    expect(focusSpotIn(after, focusSpotOf(before, inSecond(before))!) === inSecond(after)).toBe(true);
  });
  test("the focused need ticked: focus falls back to the page's last link", () => {
    const needs = [need("First ⟦plans/c.mdx⟧")];
    const before = card(headCardHtml(input(C, mapWith(needs))));
    const after = card(headCardHtml(input(C, mapWith(needs), { doneFor: () => new Set(["decide|First ⟦plans/c.mdx⟧"]) })));
    const spot = focusSpotOf(before, before.querySelector(`.wiki-hc-needs ${C_LINK}`))!;
    expect(focusSpotIn(after, spot) === inNext(after)).toBe(true);
  });
});

// PR 943 fix round 1.
describe("focus across a redraw: fix round 1", () => {
  const doc = new Window().document as unknown as Document;
  const card = (html: string) => {
    const d = doc.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild!;
  };
  test("a control outside the prose sections keeps its occurrence", () => {
    const html = '<div><button class="wiki-hc-go" data-series-go="p">1</button><button class="wiki-hc-go" data-series-go="p">2</button></div>';
    const before = card(html), after = card(html);
    const first = (c: Element) => c.querySelectorAll(".wiki-hc-go")[0]!;
    expect(focusSpotIn(after, focusSpotOf(before, first(before))!) === first(after)).toBe(true);
  });
  test("two needs with the same kind and title: focus stays on the second", () => {
    const li = '<li data-need="decide|X"><a data-relpath="p" href="/p">p</a></li>';
    const html = `<div><div class="wiki-hc-needs"><ul>${li}${li}</ul></div></div>`;
    const before = card(html), after = card(html);
    const second = (c: Element) => c.querySelectorAll("a")[1]!;
    expect(focusSpotIn(after, focusSpotOf(before, second(before))!) === second(after)).toBe(true);
  });
  test("fewer same-key needs after a new run: focus stays in the one left", () => {
    const li = '<li data-need="decide|X"><a data-relpath="p" href="/p">p</a></li>';
    const tail = '<p class="wiki-hc-next"><a data-relpath="p" href="/p">n</a></p>';
    const before = card(`<div><div class="wiki-hc-needs"><ul>${li}${li}</ul></div>${tail}</div>`);
    const after = card(`<div><div class="wiki-hc-needs"><ul>${li}</ul></div>${tail}</div>`);
    const spot = focusSpotOf(before, before.querySelectorAll("li a")[1]!)!;
    expect(focusSpotIn(after, spot) === after.querySelector("li a")).toBe(true);
  });
  test("its section kept but no longer linking the page: the page's LAST link, not its old index", () => {
    const before = card('<div><p class="wiki-hc-oneline"><a data-relpath="q" href="/q">q</a><a data-relpath="p" href="/p">p</a></p></div>');
    const spot = focusSpotOf(before, before.querySelector('a[data-relpath="p"]'))!;
    // n is 0 in the one-line; the card's last link to p is the third.
    const after = card('<div><p class="wiki-hc-oneline">none</p><p class="wiki-hc-next"><a data-relpath="p" href="/p">1</a><a data-relpath="p" href="/p">2</a><a data-relpath="p" href="/p">3</a></p></div>');
    expect(focusSpotIn(after, spot) === after.querySelectorAll("a")[2]).toBe(true);
  });
  test("its section gone, focus goes to the page's LAST link in the card", () => {
    const need = '<li data-need="decide|Gone"><a data-relpath="p" href="/p">p</a></li>';
    const rest = '<p class="wiki-hc-oneline"><a data-relpath="p" href="/p">a</a></p><p class="wiki-hc-next"><a data-relpath="p" href="/p">b</a></p>';
    const before = card(`<div><div class="wiki-hc-needs"><ul>${need}</ul></div>${rest}</div>`);
    const after = card(`<div>${rest}</div>`);
    const spot = focusSpotOf(before, before.querySelector("li a"))!;
    expect(focusSpotIn(after, spot) === after.querySelector(".wiki-hc-next a")).toBe(true);
  });
});

describe("lastWorkedDay", () => {
  test("the newest day with a commit or a session; none for an idle effort", () => {
    expect(lastWorkedDay([{ day: "2026-12-01", commits: 0, sessions: 1 }, { day: "2026-12-04", commits: 0, sessions: 0 }])).toBe("2026-12-01");
    expect(lastWorkedDay([])).toBeNull();
  });
});
