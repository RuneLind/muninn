/**
 * The card under the article head (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`): which card a page gets for each map
 * state, and what each card holds. Pure: the builders take the map and the
 * listing.
 */
import { describe, expect, test } from "bun:test";
import { headCardCss, headCardHtml, lastWorkedDay, refocusSelector, runTimeLabel, type HeadCardInput } from "./wiki-head-card.ts";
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
  // A fake element: what `closest` finds for each selector, and its attributes.
  const el = (found: Record<string, { cls?: string; attrs?: Record<string, string> } | undefined>) =>
    ({
      closest: (sel: string) => {
        const f = found[sel];
        return f ? { classList: [f.cls ?? ""], getAttribute: (n: string) => f.attrs?.[n] ?? null } : null;
      },
    }) as unknown as Element;
  test("refocusSelector names the same control in the redrawn card, by kind and key", () => {
    expect(refocusSelector(null)).toBeNull();
    expect(refocusSelector(el({ "[data-series-edit]": {} }))).toBe("[data-series-edit]");
    expect(refocusSelector(el({ "[data-series-go]": { cls: "wiki-hc-go", attrs: { "data-series-go": 'plans/"x".mdx' } } }))).toBe(
      '.wiki-hc-go[data-series-go="plans/\\"x\\".mdx"]',
    );
    expect(refocusSelector(el({ "[data-series-go]": { cls: "wiki-series-go", attrs: { "data-series-go": "plans/a.mdx" } } }))).toBe(
      '.wiki-series-go[data-series-go="plans/a.mdx"]',
    );
    expect(refocusSelector(el({ "a[data-relpath]": { attrs: { "data-relpath": "plans/d.mdx" } } }))).toBe('a[data-relpath="plans/d.mdx"]');
    expect(refocusSelector(el({ ".wiki-ef-strip": {} }))).toBe(".wiki-ef-strip");
    expect(refocusSelector(el({}))).toBeNull();
  });
});

describe("lastWorkedDay", () => {
  test("the newest day with a commit or a session; none for an idle effort", () => {
    expect(lastWorkedDay([{ day: "2026-12-01", commits: 0, sessions: 1 }, { day: "2026-12-04", commits: 0, sessions: 0 }])).toBe("2026-12-01");
    expect(lastWorkedDay([])).toBeNull();
  });
});
