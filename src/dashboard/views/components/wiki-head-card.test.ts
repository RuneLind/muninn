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

  test("a hand-written effort_label: is the line's name at once (effort-names P2)", () => {
    const pages = [page("plans/b.mdx", "Beta", { effort: "prod", effortLabel: "Drift og prod" } as Partial<WikiListing>), PAGES[1]!, PAGES[2]!];
    const l = line(headCardHtml(input({ pages })));
    expect(text(l)).toStartWith("ARBEIDET Drift og prod ·");
    expect(l).toContain('aria-label="Innsats: Drift og prod"');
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

  test("a need prints its action under its title, page markers linked; a need with none prints only the title", () => {
    const needsYou = [
      { kind: "decision", title: "Godkjenn", effort: "prod", why: "", action: "Les ⟦plans/d.mdx⟧ <og> svar", pages: [] },
      { kind: "decision", title: "Bare tittel", effort: "prod", why: "", action: "", pages: [] },
    ];
    const html = headCardHtml(input({ map: { ...MAP, needsYou } as unknown as AnyWorkMap }));
    const items = html.match(/<li data-need=[\s\S]*?<\/li>/g)!;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^<li data-need="decision\|Godkjenn">Godkjenn<div class="wiki-hc-need-action">Les <a [^>]*data-relpath="plans\/d\.mdx"[^>]*>Delta<\/a> &lt;og&gt; svar<\/div><\/li>$/);
    expect(items[1]).toBe('<li data-need="decision|Bare tittel">Bare tittel</li>');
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
/** The fold's storage states, one case per cell (class check, fix round 3).
 *  Not pinned: a clicked lens that ends equal to storage while writes fail
 *  (a double toggle, or another tab writing the click's own value) keeps
 *  overriding other tabs until the next good write, as the rule allows; and a
 *  one-key stored record, which no writer here produces. A fold reads as two digits, Overview then All, 1 open
 *  and 0 folded; the defaults are `00`. Each case runs:
 *   1. click the lenses in `clicks` (All, then Overview), each from the card
 *      a repaint drew;
 *   2. repaint → `e2`;
 *   3. another tab, which reads storage first, writes the lenses in `other`
 *      opposite to this tab's clicks (`o` Overview, `a` All);
 *   4. repaint (an in-app navigation redraws the same way) → `e4`;
 *   5. storage starts taking writes, unless it is unavailable; click `next`
 *      → `w5`, what storage holds after that write, or with no storage the
 *      repaint;
 *   6. with storage, another tab flips both lenses; a repaint shows its
 *      record: memory went with the good write.
 *
 *   read     write   other  clicks  e2  e4  next  w5
 *   full     works   -      a       01  01  o     11
 *   full     works   o      a       01  11  a     10
 *   full     works   a      a       01  00  o     10
 *   full     works   -      ao      11  11  a     10
 *   full     works   oa     ao      11  00  a     01
 *   full     throws  -      a       01  01  o     11   ← quota: bb62517f fails
 *   full     throws  o      a       01  11  a     10
 *   full     throws  a      a       01  01  o     11
 *   full     throws  -      ao      11  11  a     10
 *   full     throws  oa     ao      11  11  a     10
 *   empty    (each row as full, once per empty form: missing, not JSON,
 *            not an object, no boolean key)
 *   throws   throws  -      a       01  01  o     11
 *   throws   throws  -      ao      11  11  a     10
 *
 *  `full` storage holds the defaults `00`, so an empty read and a full one
 *  land the same. Unreachable cells:
 *   - read throws, write works: one Storage object; storage that cannot be
 *     read cannot be written either.
 *   - read throws, another tab writes: this tab cannot see it, so the cell is
 *     the `-` row.
 *   - both lenses clicked, another tab writes only one: not built; lenses are
 *     read and written independently, so `o`/`a` with one click cover it.
 *   - storage unavailable, then available in the same page: a browser fixes
 *     that for the page's life. */
type FoldRow = { read: "full" | "empty" | "throws"; write: "works" | "throws"; other: "" | "o" | "a" | "oa"; clicks: "a" | "ao"; e2: string; e4: string; next: "o" | "a"; w5: string };
const FOLD_TABLE: FoldRow[] = (
  [
    ["full", "works", "", "a", "01", "01", "o", "11"],
    ["full", "works", "o", "a", "01", "11", "a", "10"],
    ["full", "works", "a", "a", "01", "00", "o", "10"],
    ["full", "works", "", "ao", "11", "11", "a", "10"],
    ["full", "works", "oa", "ao", "11", "00", "a", "01"],
    ["full", "throws", "", "a", "01", "01", "o", "11"],
    ["full", "throws", "o", "a", "01", "11", "a", "10"],
    ["full", "throws", "a", "a", "01", "01", "o", "11"],
    ["full", "throws", "", "ao", "11", "11", "a", "10"],
    ["full", "throws", "oa", "ao", "11", "11", "a", "10"],
    ["throws", "throws", "", "a", "01", "01", "o", "11"],
    ["throws", "throws", "", "ao", "11", "11", "a", "10"],
  ] as const
).flatMap(([read, write, other, clicks, e2, e4, next, w5]) => {
  const row = { read, write, other, clicks, e2, e4, next, w5 } as FoldRow;
  return read === "full" ? [row, { ...row, read: "empty" as const }] : [row];
});
const EMPTY_FORMS = [null, "not json", "[1]", JSON.stringify({ x: 1 })];

const KEY = "muninn.wiki.effort-fold.v1";
const digits = (f: { overview: boolean; all: boolean }) => `${+f.overview}${+f.all}`;
const record = (d: string) => ({ overview: d[0] === "1", all: d[1] === "1" });

/** A card beside an article in `lens`, its fold attributes drawn from what
 *  `storedHeadFold` gives: as much DOM as `toggleHeadCardFold` reads. */
function fakeCard(lens: "overview" | "all"): { card: Element; line: HTMLElement } {
  const fold = storedHeadFold();
  const attrs = new Map<string, string>([
    ["data-fold-overview", fold.overview ? "open" : "folded"],
    ["data-fold-all", fold.all ? "open" : "folded"],
  ]);
  const article = { classList: { contains: (c: string) => c === `lens-${lens}` } };
  const head = { parentElement: { querySelector: () => article } };
  const card = {
    getAttribute: (n: string) => attrs.get(n) ?? null,
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    closest: () => head,
  } as unknown as Element;
  const line = { closest: () => card, setAttribute: () => {} } as unknown as HTMLElement;
  return { card, line };
}
const click = (lens: "o" | "a") => toggleHeadCardFold(fakeCard(lens === "o" ? "overview" : "all").line);

describe("the fold's storage, every state", () => {
  test("nothing stored: the card starts folded in every lens; a stored choice wins", () => {
    g.window = { localStorage: { getItem: () => null, setItem: () => {} } };
    expect(storedHeadFold()).toEqual({ overview: false, all: false });
    g.window = { localStorage: { getItem: () => JSON.stringify({ overview: false, all: true }), setItem: () => {} } };
    expect(storedHeadFold()).toEqual({ overview: false, all: true });
  });

  const g = globalThis as { window?: unknown };
  const had = g.window;
  /** Storage that works, and one good write: memory starts each case empty. */
  function freshPage(): void {
    g.window = { localStorage: { getItem: () => null, setItem: () => {} } };
    click("a");
  }
  afterEach(() => {
    freshPage();
    if (had === undefined) delete g.window;
    else g.window = had;
  });

  for (const row of FOLD_TABLE) {
    const forms = row.read === "empty" ? EMPTY_FORMS : [JSON.stringify({ overview: false, all: false })];
    for (const start of forms) {
      const name = `read ${row.read}${row.read === "empty" ? ` (${start})` : ""}, write ${row.write}, other tab ${row.other || "-"}, clicks ${row.clicks}`;
      test(name, () => {
        freshPage();
        const data = new Map<string, string>();
        if (row.read !== "throws" && start != null) data.set(KEY, start);
        let writes = row.write === "works";
        g.window =
          row.read === "throws"
            ? { get localStorage(): Storage { throw new Error("blocked"); } }
            : {
                localStorage: {
                  getItem: (k: string) => data.get(k) ?? null,
                  setItem: (k: string, v: string) => {
                    if (!writes) throw new Error("quota");
                    data.set(k, v);
                  },
                },
              };
        /** Another tab: reads what storage holds, sets `lenses`, writes it all. */
        const otherTab = (set: Partial<Record<"overview" | "all", boolean>>) => {
          let held: unknown = null;
          try { held = JSON.parse(data.get(KEY) ?? "null"); } catch { /* junk reads as nothing */ }
          const base = held && typeof held === "object" && !Array.isArray(held) ? held : {};
          data.set(KEY, JSON.stringify({ overview: false, all: false, ...base, ...set }));
        };

        for (const lens of row.clicks) click(lens as "o" | "a");
        expect(digits(storedHeadFold())).toBe(row.e2);

        const mine = record(row.e2);
        const set: Partial<Record<"overview" | "all", boolean>> = {};
        if (row.other.includes("o")) set.overview = !mine.overview;
        if (row.other.includes("a")) set.all = !mine.all;
        if (row.other) otherTab(set);
        expect(digits(storedHeadFold())).toBe(row.e4);

        if (row.read === "throws") {
          click(row.next);
          expect(digits(storedHeadFold())).toBe(row.w5);
          expect(digits(storedHeadFold())).toBe(row.w5); // and on the repaint after
          return;
        }
        writes = true;
        click(row.next);
        expect(digits(JSON.parse(data.get(KEY)!))).toBe(row.w5);
        const flipped = record(row.w5);
        otherTab({ overview: !flipped.overview, all: !flipped.all });
        expect(digits(storedHeadFold())).toBe(digits({ overview: !flipped.overview, all: !flipped.all }));
      });
    }
  }
});

describe("a page in a plan's folder that the map does not list (#987)", () => {
  // The rail folds such a page under the plan's effort; the card's tree lists
  // map pages only, so the card must not claim the page (review of #987).
  test("gets no effort card", () => {
    const child = page("plans/b/kontroll/r1.md", "Report");
    const html = headCardHtml(input({ page: child, pages: [...PAGES, child] }));
    expect(html).not.toContain("wiki-hc-line");
  });

  test("a map-listed page still gets its card (the assertion can fail)", () => {
    expect(headCardHtml(input())).toContain("wiki-hc-line");
  });
});
