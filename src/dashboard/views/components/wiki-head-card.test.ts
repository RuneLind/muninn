/**
 * The effort card's ARBEIDET line (D2–D4 in mimir
 * `plans/muninn-wiki-effort-line-and-page-chain`): its numbers come from the
 * raw effort the card holds, its words from the wiki's language, its cost from
 * the open page's provenance answer, and its fold state from the input.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { headCardHtml, storedHeadFold, toggleHeadCardFold, type HeadCardInput } from "./wiki-head-card.ts";
import { stripTotals } from "./wiki-effort-page.ts";
import type { WikiListing } from "./wiki-filter.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { ProvenancePayload } from "../../../wiki/provenance.ts";
import { LINKS_NOT_ASKED } from "../../../wiki/provenance.ts";

const DAY = 86_400_000;
// Noon in Oslo, so every `ago(n)` is one whole Oslo day before the run.
const RUN = Date.parse("2026-12-07T11:00:00Z");
const ago = (n: number) => new Date(RUN - n * DAY).toISOString().slice(0, 10);
const DAILY = [
  { day: ago(12), commits: 4, sessions: 0 },
  { day: ago(5), commits: 1, sessions: 2 },
  { day: ago(2), commits: 3, sessions: 1 },
];

const page = (rel: string, title: string, extra: Partial<WikiListing> = {}) =>
  ({ name: rel.split("/").pop()!.replace(/\..*$/, ""), title, type: "plan", relPath: rel, tags: [], aliases: [], mtimeMs: RUN, ...extra }) as unknown as WikiListing;
const PAGES = [page("plans/b.mdx", "Beta"), page("plans/c.mdx", "Gamma"), page("plans/d.mdx", "Delta")];

const MAP = {
  version: 1, wiki: "w", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: RUN - 8 * DAY, sessionsAsOfMs: RUN, touchWindowDays: 28, activePages: 3, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 1, metadataFilter: { degraded: false }, warnings: [] },
  summary: "", themes: [], loose: [],
  needsYou: [
    { kind: "decision", title: "Godkjenn ⟦plans/b.mdx⟧", effort: "prod", why: "", action: "", pages: [] },
    { kind: "decision", title: "Svar på spørsmålet", effort: "prod", why: "", action: "", pages: [] },
  ],
  efforts: [
    {
      id: "prod", name: "Prod", aliases: [], oneLine: "Ut i drift", state: "cooling",
      pages: [{ id: "plans/b.mdx", role: "plan" }, { id: "plans/c.mdx", role: "plan", derivedFrom: "plans/b.mdx" }, { id: "plans/d.mdx", role: "report" }],
      why: "", confidence: 0.9, next: "", related: [], daily: DAILY,
    },
  ],
} as unknown as AnyWorkMap;

const PRICED = {
  sessions: [{}, {}, {}, {}, {}, {}, {}], ghosts: [], handoffs: [], stampable: false, jira: [], prs: [], merges: [],
  totalCost: 157.67, costedSessions: 7, links: LINKS_NOT_ASKED,
  ledger: { asked: true, reachable: true, partial: false, configured: true },
  mergesLedger: { asked: false, reachable: false, partial: false, truncated: false },
} as unknown as ProvenancePayload;

function input(over: Partial<HeadCardInput> = {}): HeadCardInput {
  return {
    page: PAGES[1]!, pages: PAGES, now: RUN, map: MAP, doneFor: () => new Set(), hrefFor: (r) => `/wiki?relPath=${r}`, editHtml: "",
    lang: "no", cost: PRICED, fold: { overview: false, all: true }, lens: "all", ...over,
  };
}
const line = (html: string) => /<button type="button" class="wiki-hc-line"[\s\S]*?<\/button>/.exec(html)![0];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the ARBEIDET line (D2)", () => {
  test("stripTotals: the sums and the sparkline's shades over the strip's days", () => {
    const t = stripTotals(DAILY, RUN, RUN - 8 * DAY);
    expect(t.commits).toBe(8);
    expect(t.sessions).toBe(3);
    // Shade = ceil(commits / busiest × 4): 4 → 4, 3 → 3, 1 → 1; empty days 0.
    const shaded = t.days.filter((d) => d.level > 0).map((d) => [d.day, d.level, d.session]);
    expect(shaded).toEqual([[ago(12), 4, false], [ago(5), 1, true], [ago(2), 3, true]]);
    expect(t.days.at(-1)!.day).toBe(ago(0));
  });

  test("a no wiki: the Norwegian line with every count naming its scope", () => {
    const l = line(headCardHtml(input()));
    expect(text(l)).toBe(
      `ARBEIDET Prod · hviler · sist jobbet ${ago(2).slice(8)}.${ago(2).slice(5, 7)} · 3 sider · 8 commits · 3 økter · ✋ 2 i innsatsen · $157.67 · 7 økter skrev siden skjul ▴ vis innsatsen ▾`,
    );
    expect(l).toContain('aria-label="Innsats: Prod"');
    expect(l).toContain('aria-expanded="true"');
    expect((l.match(/<i class="lvl-/g) ?? []).length).toBe(stripTotals(DAILY, RUN, RUN - 8 * DAY).days.length);
    expect((l.match(/ sess"/g) ?? []).length).toBe(2);
  });

  test("an en wiki: the English line, the day as written", () => {
    const l = text(line(headCardHtml(input({ lang: "en" }))));
    expect(l).toContain(`EFFORT Prod · cooling · last worked ${ago(2)} · 3 pages`);
    expect(l).toContain("✋ 2 in this effort · $157.67 · the 7 sessions that wrote this page");
  });

  test("a need marked done leaves the count; no answer, no cost", () => {
    const done = new Set(["decision|Svar på spørsmålet"]);
    const html = headCardHtml(input({ cost: null, doneFor: () => done }));
    const l = text(line(html));
    expect(l).not.toContain("$");
    expect(l).toContain("✋ 1 i innsatsen");
    expect((html.match(/<li data-need=/g) ?? []).length).toBe(1);
  });

  test("the fold: one attribute per lens, aria-expanded from the lens on screen", () => {
    const html = headCardHtml(input({ fold: { overview: false, all: true }, lens: "overview" }));
    expect(html).toContain('data-fold-overview="folded" data-fold-all="open"');
    expect(line(html)).toContain('aria-expanded="false"');
    expect(line(headCardHtml(input({ lens: "agent" })))).toContain('aria-expanded="true"');
  });

  test("the card's other words follow the wiki's language", () => {
    const no = headCardHtml(input());
    for (const w of ["Trenger deg", "denne siden", "Aktivitet, siste 28 dager", "Arbeidskart fra"]) expect(no).toContain(w);
    expect(no).not.toMatch(/Needs you|this page|Work map from|Activity, last/);
  });
});

/** A card with its ARBEIDET line, as much DOM as `toggleHeadCardFold` reads. */
function fakeCard(): { card: Element; line: HTMLElement } {
  const attrs = new Map<string, string>([["data-fold-overview", "folded"], ["data-fold-all", "open"]]);
  const card = {
    getAttribute: (n: string) => attrs.get(n) ?? null,
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    closest: () => null,
  } as unknown as Element;
  const line = { closest: () => card, setAttribute: () => {} } as unknown as HTMLElement;
  return { card, line };
}

describe("the fold with no storage to keep it", () => {
  const g = globalThis as { window?: unknown };
  const had = g.window;
  afterEach(() => {
    if (had === undefined) delete g.window;
    else g.window = had;
  });

  for (const [name, win] of [
    ["no localStorage", { get localStorage(): Storage { throw new Error("blocked"); } }],
    ["a setItem that throws", { localStorage: { getItem: () => null, setItem: () => { throw new Error("quota"); } } }],
  ] as const) {
    test(`${name}: a click survives the next rebuild`, () => {
      g.window = win;
      const { line: btn } = fakeCard();
      toggleHeadCardFold(btn); // All: open → folded
      const html = headCardHtml(input({ fold: storedHeadFold() }));
      expect(/data-fold-all="(\w+)"/.exec(html)?.[1]).toBe("folded");
      expect(line(html)).toContain('aria-expanded="false"');
      toggleHeadCardFold(btn); // and back, for the next test
      expect(storedHeadFold()).toEqual({ overview: false, all: true });
    });
  }

  /** Storage whose first `setItem` throws (quota), and works after. */
  function flakyStorage(): Map<string, string> {
    const data = new Map<string, string>();
    let fails = 1;
    g.window = {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (fails-- > 0) throw new Error("quota");
          data.set(k, v);
        },
      },
    };
    return data;
  }
  const KEY = "muninn.wiki.effort-fold.v1";

  test("a write after a failed one keeps the lens another tab stored", () => {
    const data = flakyStorage();
    const { line: btn } = fakeCard();
    toggleHeadCardFold(btn); // All: open → folded; the write fails
    data.set(KEY, JSON.stringify({ overview: true, all: true })); // another tab: Overview open
    toggleHeadCardFold(btn); // All: folded → open; the write works
    expect(JSON.parse(data.get(KEY)!)).toEqual({ overview: true, all: true });
  });

  test("storage that works again wins over memory, and memory goes once a write works", () => {
    const data = flakyStorage();
    const { line: btn } = fakeCard();
    toggleHeadCardFold(btn); // All: open → folded; the write fails
    data.set(KEY, JSON.stringify({ overview: true, all: true })); // another tab
    expect(storedHeadFold()).toEqual({ overview: true, all: true });
    toggleHeadCardFold(btn); // the write works
    data.delete(KEY); // storage emptied reads as the defaults, not the click kept in memory
    expect(storedHeadFold()).toEqual({ overview: false, all: true });
  });
});
