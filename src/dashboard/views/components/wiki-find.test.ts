/**
 * `wiki-find.ts` — the palette's grammar, matching, scoring, pool and grouping,
 * over synthetic listings (a public repo carries no live-corpus fixture).
 */

import { describe, expect, test } from "bun:test";
import {
  applySeriesChip,
  findNeed,
  FIND_ROWS_MAX,
  foldText,
  highlightFind,
  PARTIAL_BAND_MAX,
  PARTIAL_BAND_MAX_FULL,
  parseFindQuery,
  rankFind,
  seriesMatchKey,
} from "./wiki-find.ts";
import * as find from "./wiki-find.ts";
import type { WikiListing } from "./wiki-filter.ts";
import { seriesHead, seriesKeyOf } from "./wiki-groups.ts";

const NOW = Date.parse("2026-10-04T12:00:00Z");
const DAY = 86_400_000;

function pg(relPath: string, over: Partial<WikiListing> = {}): WikiListing {
  return {
    name: relPath.split("/").pop()!.replace(/\.[^.]+$/, ""),
    title: relPath,
    type: "plan",
    domain: "ai",
    tags: [],
    aliases: [],
    relPath,
    linkCount: 0,
    backlinkCount: 0,
    mtimeMs: NOW - 400 * DAY,
    ...over,
  } as WikiListing;
}

const order = (pages: WikiListing[], q: string, near?: Record<string, number>) =>
  rankFind(pages, q, { now: NOW, near }).rows.map((r) => r.page.relPath);

describe("parseFindQuery", () => {
  test("free words, quoted in:, type:, age:, #tag, is:retired", () => {
    expect(parseFindQuery('fix  Rounds in:"Two Words" type:pl age:<14 age:>2 #Ops is:retired')).toEqual({
      words: ["fix", "rounds"],
      numbers: [],
      inSeries: ["two words"],
      series: [],
      types: ["pl"],
      tags: ["ops"],
      ageLt: 14,
      ageGt: 2,
      retired: true,
    });
  });

  test("`#<digits>` is a required number, not a tag or a free word; a bare `12` stays a free word", () => {
    const q = parseFindQuery("#500");
    expect(q.numbers).toEqual(["500"]);
    expect(q.words).toEqual([]);
    expect(q.tags).toEqual([]);
    expect(parseFindQuery("12").words).toEqual(["12"]);
    expect(parseFindQuery("12").numbers).toEqual([]);
  });

  test("free words dedupe after folding; a word also given as `#<digits>` is the number only", () => {
    expect(parseFindQuery("alpha Alpha ALPHA beta").words).toEqual(["alpha", "beta"]);
    expect(parseFindQuery("Kjøring kjoring").words).toEqual(["kjoring"]);
    const q = parseFindQuery("500 #500 #500");
    expect([q.words, q.numbers]).toEqual([[], ["500"]]);
  });

  test("an unknown key, a bad age and `is:` anything else are free words", () => {
    expect(parseFindQuery("foo:bar age:soon is:open").words).toEqual(["foo:bar", "age:soon", "is:open"]);
  });

  test("diacritics fold", () => {
    expect(foldText("Kjøring Æble café")).toBe("kjoring aeble cafe");
    expect(parseFindQuery("Kjøring").words).toEqual(["kjoring"]);
  });
});

describe("matching", () => {
  test("a page hitting every word ranks above one hitting some, and is not marked partial", () => {
    const pages = [pg("a.md", { title: "Alpha beta" }), pg("b.md", { title: "Alpha gamma" })];
    const r = rankFind(pages, "alpha beta", { now: NOW });
    expect(r.rows.map((x) => [x.page.relPath, x.partial, x.matched])).toEqual([
      ["a.md", false, 2],
      ["b.md", true, 1],
    ]);
    expect(r.rows[1]!.terms).toEqual(["alpha"]);
    expect(r.partials).toBe(1);
  });

  test("status_note is a free-word field at the description's weight", () => {
    const noted = pg("n.md", { title: "Shared wiki", status_note: "Felles bucket deployed" });
    const described = pg("d.md", { title: "Shared wiki", description: "felles" });
    const r = rankFind([noted, described, pg("x.md", { title: "Shared wiki" })], "felles", { now: NOW });
    expect(r.rows.map((x) => x.page.relPath).sort()).toEqual(["d.md", "n.md"]);
    expect(r.rows[0]!.score).toBe(r.rows[1]!.score);
    expect(order([pg("r.md", { title: "R", status_note: "round 12 done" })], "12")).toEqual(["r.md"]);
  });

  test("a digit word matches a WHOLE number in the title, ISO dates removed", () => {
    const pages = [
      pg("round9.md", { title: "Review, round 9" }),
      pg("dated.md", { title: "Notes 2026-09-12" }),
      pg("r19.md", { title: "Review, round 19" }),
    ];
    expect(order(pages, "9")).toEqual(["round9.md"]);
  });

  test("`#<digits>` finds a numbered title", () => {
    const pages = [pg("a.md", { title: "Four fix rounds on muninn #500" }), pg("b.md", { title: "PR 5000" })];
    expect(order(pages, "#500")).toEqual(["a.md"]);
  });

  test("a folder matches only from its start", () => {
    const pages = [pg("archive/x.md", { title: "X" }), pg("myarchive/y.md", { title: "Y" })];
    expect(order(pages, "archive")).toEqual(["archive/x.md"]);
  });

  test("a word hitting several fields sums their weights", () => {
    const both = pg("a.md", { title: "Gardener", tags: ["gardener"] });
    const one = pg("b.md", { title: "Gardener" });
    expect(order([one, both], "gardener")).toEqual(["a.md", "b.md"]);
  });

  test("an empty query answers nothing", () => {
    expect(rankFind([pg("a.md")], "   ", { now: NOW }).rows).toEqual([]);
  });
});

describe("the file name", () => {
  test("a page is found by any part of its file name, typed with its hyphens or without", () => {
    const pages = [pg("plans/2026-10-01-harbour-team-rollout.mdx", { title: "Everyone gets it" }), pg("plans/other.mdx", { title: "Other" })];
    for (const q of ["team-rollout", "rollout", "rollout team", "ROLLOUT"]) expect([q, order(pages, q)]).toEqual([q, [pages[0]!.relPath]]);
    expect(order([pg("a/Om-Kjøring.mdx", { title: "X" })], "kjoring")).toEqual(["a/Om-Kjøring.mdx"]);
  });

  test("a number in the name is found as a word of its own, whole, and never in the date", () => {
    const page = pg("plans/2026-10-04-review-round-22.mdx", { title: "What the audit said" });
    for (const q of ["round 22", "22", "#22", "round-22"]) expect([q, order([page], q)]).toEqual([q, [page.relPath]]);
    for (const q of ["2", "#2", "10", "2026", "#4"]) expect([q, order([page], q)]).toEqual([q, []]);
    // Like the rest of the name: a tag's weight, below a number in the title.
    expect(order([page, pg("b.mdx", { title: "Round 22" })], "22")).toEqual(["b.mdx", page.relPath]);
    const score = (p: WikiListing, q: string) => rankFind([p], q, { now: NOW }).rows[0]!.score;
    expect(score(page, "22")).toBe(score(page, "audit") - find.FIND_WEIGHTS.title + find.FIND_WEIGHTS.tag);
    expect(order([pg("22/x.mdx", { title: "X" })], "22")).toEqual([]);
  });

  test("its date, its ending and its folders are not part of the name", () => {
    const pages = [pg("deep/inner-folder/2026-10-01-harbour.mdx", { title: "Everyone gets it" })];
    for (const q of ["10-01", "mdx", "folder"]) expect([q, order(pages, q)]).toEqual([q, []]);
  });

  test("it shares the tag weight: a name that repeats a tag adds nothing, and a title hit still wins", () => {
    const score = (p: WikiListing) => rankFind([p], "harbour", { now: NOW }).rows[0]!.score;
    const tagged = pg("plans/a.mdx", { title: "T", tags: ["harbour"] });
    const both = pg("plans/the-harbour.mdx", { title: "T", tags: ["harbour"] });
    const named = pg("plans/the-harbour.mdx", { title: "T" });
    expect(score(both)).toBe(score(tagged));
    expect(score(named)).toBe(score(tagged));
    expect(order([named, pg("plans/b.mdx", { title: "Harbour" })], "harbour")).toEqual(["plans/b.mdx", named.relPath]);
  });
});

describe("filters", () => {
  const pages = [
    pg("s1.md", { title: "One", series: "two-words-series", seriesLabel: "Two words" }),
    pg("s2.md", { title: "Two", series: "two-words-series" }),
    pg("other.md", { title: "Three", series: "other" }),
    pg("loose.md", { title: "Four" }),
  ];

  test('in:"two words" narrows to the series by its LABEL, members without the label included', () => {
    expect(order(pages, 'in:"two words"').sort()).toEqual(["s1.md", "s2.md"]);
  });

  test("in: matches the series key too", () => {
    expect(order(pages, "in:other")).toEqual(["other.md"]);
  });

  test("a filter-only in: query ranks the one-hop member first", () => {
    expect(order(pages, 'in:"two words"', { "s2.md": 0.5 })[0]).toBe("s2.md");
    expect(order(pages, 'in:"two words"', { "s1.md": 0.5 })[0]).toBe("s1.md");
  });

  test("type: is a prefix; age: needs a date and runs on the worked axis", () => {
    const aged = [
      pg("new.md", { type: "plan", workedMs: NOW - 3 * DAY, title: "N" }),
      pg("old.md", { type: "blog", mtimeMs: NOW - 90 * DAY, title: "O" }),
      pg("undated.md", { type: "plan", mtimeMs: undefined, title: "U" }),
    ];
    expect(order(aged, "type:pl").sort()).toEqual(["new.md", "undated.md"]);
    expect(order(aged, "age:<14")).toEqual(["new.md"]);
    expect(order(aged, "age:>14")).toEqual(["old.md"]);
  });

  test("age: reads the SHOWN worked instant; the rank reads the sort instant (D22)", () => {
    // Touched two hours ago, its pre-touch position 40 days back.
    const touched = pg("touched.md", {
      title: "T",
      workedMs: NOW - 2 * 3_600_000,
      work: { sinceMs: NOW - 8 * DAY, preMs: NOW - 40 * DAY, state: "T", events: [[NOW - 2 * 3_600_000, 1, "touch"]] },
    });
    const focused = pg("focused.md", {
      title: "F",
      workedMs: NOW - 5 * DAY,
      work: { sinceMs: NOW - 8 * DAY, state: "F", focusMs: NOW - 5 * DAY, events: [[NOW - 5 * DAY, 4, "focus"]] },
    });
    // The page's literal age: it was written today.
    expect(order([touched, focused], "age:<1")).toEqual(["touched.md"]);
    // The rank: what was WORKED on leads, the touch does not lift its page.
    expect(order([touched, focused], "age:<100")).toEqual(["focused.md", "touched.md"]);
  });

  test("#tag is a tag prefix", () => {
    const tagged = [pg("a.md", { tags: ["operations"] }), pg("b.md", { tags: ["ux"] })];
    expect(order(tagged, "#oper")).toEqual(["a.md"]);
  });
});

describe("the pool", () => {
  const pages = [
    pg("plans/p.md", { title: "Topic page" }),
    pg("plans/p.html", { title: "Topic explainer", parent: "plans/p.md", pairedBy: "stem" }),
    pg("plans/p-prototype.html", { title: "Topic proto", parent: "plans/p.md", pairedBy: "suffix" }),
    pg("plans/old.md", { title: "Topic old", parent: "plans/p.md", pairedBy: "superseded" }),
    pg("plans/gone.md", { title: "Topic gone", culled: true }),
    pg("plans/index.md", { title: "Topic index" }),
  ];

  test("bookkeeping, attachment children and culled pages are out; superseded stays", () => {
    expect(order(pages, "topic").sort()).toEqual(["plans/old.md", "plans/p.md"]);
  });

  test("is:retired admits culled pages", () => {
    expect(order(pages, "topic is:retired")).toContain("plans/gone.md");
  });
});

describe("ordering and grouping", () => {
  test("near boosts: a one-hop page outranks an equal text match two hops away", () => {
    const pages = [pg("far.md", { title: "Ledger" }), pg("hop1.md", { title: "Ledger" })];
    expect(order(pages, "ledger", { "hop1.md": 0.5, "far.md": 0.13 })).toEqual(["hop1.md", "far.md"]);
  });

  test("recency breaks a text tie", () => {
    const pages = [
      pg("old.md", { title: "Ledger", mtimeMs: NOW - 300 * DAY }),
      pg("new.md", { title: "Ledger", mtimeMs: NOW - 1 * DAY }),
    ];
    expect(order(pages, "ledger")).toEqual(["new.md", "old.md"]);
  });

  test("a no-series row outscoring a series group is the FIRST row", () => {
    const pages = [
      pg("s/a.md", { title: "Ledger notes", series: "s" }),
      pg("s/b.md", { title: "Ledger", series: "s" }),
      pg("loose.md", { title: "Ledger ledger", tags: ["ledger"], description: "the ledger" }),
    ];
    const r = rankFind(pages, "ledger", { now: NOW });
    expect(r.rows[0]!.page.relPath).toBe("loose.md");
    expect(r.groups[0]!.seriesKey).toBe("");
    expect(r.groups[1]!.rows.map((x) => x.page.relPath).sort()).toEqual(["s/a.md", "s/b.md"]);
  });

  test("series members group together behind their best row", () => {
    const pages = [
      pg("s/a.md", { title: "Ledger", series: "s", tags: ["ledger"] }),
      pg("loose.md", { title: "Ledger" }),
      pg("s/b.md", { title: "Ledger", series: "s" }),
    ];
    const r = rankFind(pages, "ledger", { now: NOW });
    expect(r.rows.map((x) => x.page.relPath)).toEqual(["s/a.md", "s/b.md", "loose.md"]);
  });

  test(`rows cap at ${FIND_ROWS_MAX}; chips count ALL matches and emit a quoted series:`, () => {
    const pages = Array.from({ length: 50 }, (_, i) =>
      pg(`s/p${i}.md`, { title: `Ledger ${i}`, series: "Big series" }),
    );
    const r = rankFind(pages, "ledger", { now: NOW });
    expect(r.rows.length).toBe(FIND_ROWS_MAX);
    expect(r.total).toBe(50);
    expect(r.chips).toEqual([
      { seriesKey: "big series", label: "Big series", count: 50, full: 50, token: 'series:"big series"' },
    ]);
    expect(applySeriesChip("ledger in:old series:x", r.chips[0]!.token)).toBe('ledger in:old series:"big series"');
  });
});

describe("highlightFind", () => {
  test("one pass: a later term never matches inside markup an earlier one inserted", () => {
    expect(highlightFind("class check", ["class", "mark", "check"])).toBe("<mark>class</mark> <mark>check</mark>");
    expect(highlightFind("a mark here", ["mark", "class"])).toBe("a <mark>mark</mark> here");
  });

  test("escapes the text and marks folded matches on the raw characters", () => {
    expect(highlightFind("<b>Kjøring</b>", ["kjoring"])).toBe("&lt;b&gt;<mark>Kjøring</mark>&lt;/b&gt;");
  });

  test("a digit term marks whole numbers only", () => {
    expect(highlightFind("round 9 of 19", ["9"])).toBe("round <mark>9</mark> of 19");
  });
});

describe("series chips apply exactly what they count", () => {
  const pages = [
    pg("a/s1.md", { title: "Review one", series: "ship" }),
    pg("a/s2.md", { title: "Review two", series: "ship" }),
    pg("b/p1.md", { title: "Review three", series: "shipping-pipeline" }),
    pg("b/p2.md", { title: "Review four", series: "shipping-pipeline" }),
    pg("b/p3.md", { title: "Review five", series: "shipping-pipeline" }),
  ];

  test("the `ship` chip counts 2 and applying it yields 2, not the 5 `in:ship` admits", () => {
    const r = rankFind(pages, "review", { now: NOW });
    const ship = r.chips.find((c) => c.label === "ship")!;
    expect(ship.count).toBe(2);
    const applied = rankFind(pages, applySeriesChip("review", ship.token), { now: NOW });
    expect(applied.total).toBe(ship.count);
    for (const c of r.chips) {
      expect(rankFind(pages, applySeriesChip("review", c.token), { now: NOW }).total).toBe(c.count);
    }
  });

  test("`in:` stays a substring match on the key", () => {
    expect(rankFind(pages, "review in:ship", { now: NOW }).total).toBe(5);
  });

  test("series: matches the key exactly, without case; a quote in the key is matched stripped on both sides", () => {
    expect(rankFind(pages, "series:SHIP", { now: NOW }).total).toBe(2);
    const quoted = [pg("q.md", { title: "Q", series: 'say "hi" now' })];
    const chip = rankFind(quoted, "q", { now: NOW }).chips[0]!;
    expect(chip.token).toBe('series:"say hi now"');
    expect(rankFind(quoted, chip.token, { now: NOW }).total).toBe(1);
  });
});

describe("series grouping follows the rail", () => {
  test("the group key is the rail's fold (case only), so `Kjøring` and `kjoring` are two series", () => {
    const pages = [
      pg("a.md", { title: "Ledger a", series: "Kjøring" }),
      pg("b.md", { title: "Ledger b", series: "kjoring" }),
      pg("c.md", { title: "Ledger c", series: "KJØRING" }),
    ];
    const r = rankFind(pages, "ledger", { now: NOW });
    expect(r.chips.map((c) => [c.seriesKey, c.count]).sort()).toEqual([
      ["kjoring", 1],
      ["kjøring", 2],
    ]);
  });

  test("the label is the rail's seriesHead label, not the last one listed", () => {
    const members = [
      pg("s/new.md", { title: "Ledger new", series: "s", seriesLabel: "New label", mtimeMs: NOW - 2 * DAY }),
      pg("s/old.md", { title: "Ledger old", series: "s", seriesLabel: "Old label", mtimeMs: NOW - 90 * DAY }),
    ];
    expect(seriesHead(members)!.seriesLabel).toBe("New label");
    const r = rankFind(members, "ledger", { now: NOW });
    expect(r.chips[0]!.label).toBe("New label");
    expect(r.groups[0]!.seriesLabel).toBe("New label");
  });
});

describe("grammar edge cases", () => {
  test("stray quotes on free words are dropped", () => {
    expect(parseFindQuery('"class check"').words).toEqual(["class", "check"]);
    expect(parseFindQuery('"class').words).toEqual(["class"]);
    expect(parseFindQuery('class"').words).toEqual(["class"]);
    expect(parseFindQuery('"').words).toEqual([]);
  });

  test("a quoted phrase finds the page its words find", () => {
    const pages = [pg("a.md", { title: "The class check fired" })];
    expect(order(pages, '"class check"')).toEqual(["a.md"]);
  });

  test("a known key with no value yet is ignored — no filter, no word", () => {
    for (const raw of ["in:", 'in:"', 'in:""', 'in:" "', "type:", "is:", "series:", 'series:""', "#", "age:<", "age:>", "age:"]) {
      const q = parseFindQuery(raw);
      expect({ raw, words: q.words, tags: q.tags, inSeries: q.inSeries, types: q.types }).toEqual({
        raw,
        words: [],
        tags: [],
        inSeries: [],
        types: [],
      });
      expect(rankFind([pg("in-type-is-series-age.md", { title: "in: type: is: series: # age:" })], raw, { now: NOW }).rows).toEqual([]);
    }
  });

  test("two bounds of one direction keep the tighter", () => {
    expect(parseFindQuery("age:<5 age:<10").ageLt).toBe(5);
    expect(parseFindQuery("age:<10 age:<5").ageLt).toBe(5);
    expect(parseFindQuery("age:>5 age:>10").ageGt).toBe(10);
    expect(parseFindQuery("age:>10 age:>5").ageGt).toBe(10);
  });
});

describe("highlightFind and ISO dates", () => {
  test("a digit term never marks digits inside an ISO date — the scorer's rule", () => {
    expect(highlightFind("Review 2026-10-02, round 10", ["10"])).toBe("Review 2026-10-02, round <mark>10</mark>");
    expect(highlightFind("Month 2026-10 and 10", ["10"])).toBe("Month 2026-10 and <mark>10</mark>");
  });

  test("a non-digit term is unaffected by the date rule", () => {
    expect(highlightFind("2026-10-02 round", ["round", "10"])).toBe("2026-10-02 <mark>round</mark>");
  });
});

/** mulberry32 — a seeded PRNG, so a failing case reproduces from its seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("chip invariant (property): a chip's count is what applying it yields", () => {
  // Pieces a series key is built from: the grammar's own syntax characters,
  // diacritics, case variants, whitespace, and keys that are substrings of others.
  const PIECES = ["<", ">", '"', " ", ":", "#", "ø", "æ", "å", "Ø", "Å", "a", "A", "b", "ab", "ship", "Ship", "shipping", "in:", "é", "é", "  ", "-", "x"];
  const FIXED = ["<", ">", 'a"b', "ab", "Kjøring", "kjøring", "KJØRING", "  ", '"', "a b", "ship", "shipping-pipeline", "#ops", "in:x", "series:y", '"q"', "<a", ">b c"];
  const WORDS = ["note", "ledger", "review", "ship", "round", "10", "9", "kjoring", "alpha"];
  const LABELS = ["Driftsplan", "Ship", "Notes", "<", "a b", ""];

  function pick<T>(r: () => number, xs: readonly T[]): T {
    return xs[Math.floor(r() * xs.length)]!;
  }

  function listing(r: () => number): WikiListing[] {
    const keys = Array.from({ length: 2 + Math.floor(r() * 5) }, () =>
      r() < 0.5
        ? pick(r, FIXED)
        : Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(r, PIECES)).join(""),
    );
    const n = 3 + Math.floor(r() * 25);
    return Array.from({ length: n }, (_, i) => {
      const words = Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(r, WORDS));
      const label = pick(r, LABELS);
      return pg(`p/${i}.md`, {
        title: words.join(" "),
        series: r() < 0.8 ? pick(r, keys) : undefined,
        seriesLabel: label || undefined,
        tags: r() < 0.3 ? ["ops"] : [],
        type: r() < 0.5 ? "plan" : "blog",
        culled: r() < 0.1,
        mtimeMs: NOW - Math.floor(r() * 60) * DAY,
      });
    }) as WikiListing[];
  }

  function query(r: () => number, pages: readonly WikiListing[]): string {
    const keys = pages.map((p) => p.series ?? "").filter(Boolean);
    const frag = () => {
      const k = keys.length ? pick(r, keys) : "ab";
      const a = Math.floor(r() * k.length);
      return k.slice(a, a + 1 + Math.floor(r() * 4));
    };
    const toks = Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
      const roll = r();
      if (roll < 0.35) return pick(r, WORDS);
      if (roll < 0.55) {
        const f = frag();
        return r() < 0.5 || /\s/.test(f) ? `in:"${f}"` : `in:${f}`;
      }
      if (roll < 0.65) return `series:"${keys.length ? pick(r, keys) : "x"}"`;
      return pick(r, ["type:pl", "#ops", "is:retired", "age:<30", "age:>5", '"', "<", ">", 'foo:"a b"', "#", "in:", 'in:"ab']);
    });
    // An unclosed quote last: the next token a chip appends must not fall into it.
    if (r() < 0.15) toks.push(`in:"${frag()}`);
    return toks.join(" ");
  }

  test("for 600 seeded listings × 4 queries: count == applied total, applying twice is idempotent, every applied row is in the chip's series", () => {
    const bad: string[] = [];
    let chipsSeen = 0;
    let ownBand = 0;
    for (let seed = 1; seed <= 600 && bad.length < 5; seed++) {
      const r = prng(seed);
      const pages = listing(r);
      for (let k = 0; k < 4; k++) {
        const q = query(r, pages);
        const res = rankFind(pages, q, { now: NOW, limit: 1000 });
        for (const c of res.chips) {
          chipsSeen++;
          // A chip whose count differs from its rows here: the band was decided on its own series.
          if (res.rows.filter((x) => seriesMatchKey(seriesKeyOf(x.page)) === c.seriesKey).length !== c.count) ownBand++;
          const applied = applySeriesChip(q, c.token);
          const got = rankFind(pages, applied, { now: NOW, limit: 1000 });
          const twice = applySeriesChip(applied, c.token);
          const outside = got.rows.filter((x) => seriesMatchKey(seriesKeyOf(x.page)) !== c.seriesKey);
          if (got.total !== c.count || twice !== applied || outside.length) {
            bad.push(
              `seed ${seed}: query ${JSON.stringify(q)} chip ${JSON.stringify(c.token)} count ${c.count} → ` +
                `${JSON.stringify(applied)} yields ${got.total}` +
                (twice !== applied ? `; twice ${JSON.stringify(twice)}` : "") +
                (outside.length ? `; ${outside.length} rows outside the series` : ""),
            );
            break;
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(chipsSeen).toBeGreaterThan(500);
    expect(ownBand).toBeGreaterThan(0);
  });

  test("a series key `<` or `>` is a series, not an empty value (only `age:` reads `<`/`>` as unfinished)", () => {
    const pages = [
      pg("a.md", { title: "Note a", series: "<" }),
      pg("b.md", { title: "Note b", series: "<" }),
      pg("c.md", { title: "Note c", series: ">" }),
    ];
    const r = rankFind(pages, "note", { now: NOW });
    const lt = r.chips.find((c) => c.seriesKey === "<")!;
    expect(lt.count).toBe(2);
    expect(rankFind(pages, applySeriesChip("note", lt.token), { now: NOW }).total).toBe(2);
    expect(parseFindQuery("series:<").series).toEqual(["<"]);
    expect(parseFindQuery("in:>").inSeries).toEqual([">"]);
    expect(parseFindQuery("age:<").ageLt).toBeUndefined();
  });

  test("quote twins `a\"b` and `ab` under `in:ab`: the chip keeps `in:` and yields its count", () => {
    const pages = [pg("q.md", { title: "Note q", series: 'a"b' }), pg("p.md", { title: "Note p", series: "ab" })];
    const r = rankFind(pages, "note in:ab", { now: NOW });
    const chip = r.chips[0]!;
    expect(chip.count).toBe(1);
    const applied = applySeriesChip("note in:ab", chip.token);
    expect(applied).toBe("note in:ab series:ab");
    expect(rankFind(pages, applied, { now: NOW }).total).toBe(1);
  });

  test("an unclosed quoted value is closed before a chip is appended", () => {
    expect(applySeriesChip('note in:"ab', "series:ab")).toBe('note in:"ab" series:ab');
  });
});

describe("pinned rules", () => {
  test("the scorer's ISO-date rule: `10` does not hit a date, and does hit a whole 10 beside one", () => {
    expect(order([pg("d.md", { title: "Notes 2026-10-04" })], "10")).toEqual([]);
    expect(order([pg("r.md", { title: "Round 10 on 2026-10-04" })], "10")).toEqual(["r.md"]);
  });

  test("a series label is looked up by the rail's fold of the key — `in:` and a free word both reach it", () => {
    const pages = [pg("k.md", { title: "Plan", series: "Kjøring", seriesLabel: "Driftsplan" })];
    expect(order(pages, "in:drift")).toEqual(["k.md"]);
    expect(order(pages, "driftsplan")).toEqual(["k.md"]);
  });
});

describe("seriesLabelFor — one spelling of a row's series label", () => {
  test("the rail's label for a series member, empty for a page in no series", async () => {
    const { seriesLabelFor, seriesLabels } = await import("./wiki-find.ts");
    const pages = [
      pg("plans/head.md", { series: "recall", seriesLabel: "Recall work" } as Partial<WikiListing>),
      pg("plans/m.md", { series: "Recall" } as Partial<WikiListing>),
      pg("plans/solo.md"),
    ];
    const labels = seriesLabels(pages);
    expect(seriesLabelFor(pages[1]!, labels)).toBe("Recall work");
    expect(seriesLabelFor(pages[2]!, labels)).toBe("");
  });
});

describe("soft AND for free words", () => {
  test("the need rule: 1 for one or two words, ⌈n/2⌉ from three", () => {
    expect([0, 1, 2, 3, 4, 5].map(findNeed)).toEqual([0, 1, 1, 2, 2, 3]);
  });

  // Titles hit words won..fou by name; the query decides how many count.
  const pages = [
    pg("all.md", { title: "won two tri fou" }),
    pg("three.md", { title: "won two tri" }),
    pg("two.md", { title: "won two" }),
    pg("one.md", { title: "won" }),
    pg("none.md", { title: "zzz" }),
  ];
  const listed = (q: string) => order(pages, q).sort();

  test("n=1: plain AND", () => {
    expect(listed("tri")).toEqual(["all.md", "three.md"]);
  });

  test("n=2: one word is enough", () => {
    expect(listed("two fou")).toEqual(["all.md", "three.md", "two.md"]);
  });

  test("n=3: two words are needed", () => {
    expect(listed("won two fou")).toEqual(["all.md", "three.md", "two.md"]);
  });

  test("n=4: two words are needed", () => {
    expect(listed("won two tri fou")).toEqual(["all.md", "three.md", "two.md"]);
    expect(listed("two tri xxx yyy")).toEqual(["all.md", "three.md"]);
  });

  test("the full band sits above every partial row, even one with a far higher score", () => {
    const strong = pg("strong.md", {
      title: "Ledger ledger",
      tags: ["ledger"],
      description: "ledger",
      series: "ledger",
      workedMs: NOW,
    });
    const weak = pg("weak.md", { title: "Plain", description: "ledger review", mtimeMs: NOW - 900 * DAY });
    const r = rankFind([strong, weak], "ledger review", { now: NOW, near: { "strong.md": 1 } });
    expect(r.rows.map((x) => x.page.relPath)).toEqual(["weak.md", "strong.md"]);
    expect(r.rows[1]!.score).toBeGreaterThan(r.rows[0]!.score);
  });

  test("inside the partial band: words hit first, then score", () => {
    const p = [
      pg("hi-score-one.md", { title: "ant", tags: ["ant"], description: "ant" }),
      pg("two-words.md", { title: "ant bee" }),
      pg("low-one.md", { title: "ant" }),
    ];
    expect(order(p, "ant bee cat")).toEqual(["two-words.md"]);
    expect(order(p, "ant bee")).toEqual(["two-words.md", "hi-score-one.md", "low-one.md"]);
    expect(order(p, "ant bee cat dog")).toEqual(["two-words.md"]);
  });

  test("a partial series row never groups above a full row ranked after its series head", () => {
    const p = [
      pg("s/head.md", { title: "ant bee", series: "s", tags: ["ant"] }),
      pg("loose.md", { title: "ant bee" }),
      pg("s/part.md", { title: "ant", series: "s" }),
    ];
    const r = rankFind(p, "ant bee", { now: NOW });
    expect(r.rows.map((x) => x.page.relPath)).toEqual(["s/head.md", "loose.md", "s/part.md"]);
    expect(r.groups.map((g) => g.seriesKey)).toEqual(["s", "", "s"]);
  });

  test("filters stay hard: a page outside in:/type:/#tag/age: never appears, partial or not", () => {
    const p = [
      pg("in.md", { title: "ant", series: "keep", type: "plan", tags: ["ops"], workedMs: NOW - DAY }),
      pg("out-series.md", { title: "ant bee", series: "other", type: "plan", tags: ["ops"], workedMs: NOW - DAY }),
      pg("out-type.md", { title: "ant bee", series: "keep", type: "blog", tags: ["ops"], workedMs: NOW - DAY }),
      pg("out-tag.md", { title: "ant bee", series: "keep", type: "plan", workedMs: NOW - DAY }),
      pg("out-age.md", { title: "ant bee", series: "keep", type: "plan", tags: ["ops"], workedMs: NOW - 99 * DAY }),
    ];
    expect(order(p, "ant bee in:keep type:pl #ops age:<30")).toEqual(["in.md"]);
    expect(order(p, "ant bee in:keep type:pl #ops")).toEqual(["out-age.md", "in.md"]);
  });

  test("chips count partial rows too, and applying one yields that count", () => {
    const p = [
      pg("a/1.md", { title: "ant bee", series: "a" }),
      pg("a/2.md", { title: "ant", series: "a" }),
      pg("b/1.md", { title: "bee", series: "b" }),
      pg("c.md", { title: "cat", series: "a" }),
    ];
    const r = rankFind(p, "ant bee", { now: NOW });
    expect(r.total).toBe(3);
    expect(r.partials).toBe(2);
    expect(r.chips.map((c) => [c.seriesKey, c.count])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    for (const c of r.chips) {
      const applied = rankFind(p, applySeriesChip("ant bee", c.token), { now: NOW });
      expect(applied.total).toBe(c.count);
    }
  });
});

describe("fix round 1: required words, dedupe, the full-band threshold", () => {
  const listedFull = (pages: WikiListing[], q: string) =>
    rankFind(pages, q, { now: NOW }).rows.map((r) => [r.page.relPath, r.partial]);

  test("`#<digits>` is required in both bands: `widget #500` never lists a page without 500", () => {
    const pages = [
      pg("both.md", { title: "Four fix rounds on widget #500" }),
      pg("widget.md", { title: "Widget other" }),
      pg("num.md", { title: "Round #500 notes" }),
    ];
    expect(listedFull(pages, "widget #500")).toEqual([["both.md", false]]);
    expect(listedFull(pages, "#500").map(([p]) => p).sort()).toEqual(["both.md", "num.md"]);
  });

  test("a repeated word counts once: `alpha alpha beta` is n=2, whichever word repeats", () => {
    const pages = [
      pg("ab.md", { title: "Alpha beta" }),
      pg("a.md", { title: "Alpha only" }),
      pg("b.md", { title: "Beta only" }),
    ];
    const base = rankFind(pages, "alpha beta", { now: NOW });
    for (const q of ["alpha alpha beta", "alpha beta beta", "Alpha ALPHA beta"]) {
      const r = rankFind(pages, q, { now: NOW });
      expect(r.terms).toEqual(["alpha", "beta"]);
      expect(r.rows.map((x) => [x.page.relPath, x.matched, x.partial])).toEqual(
        base.rows.map((x) => [x.page.relPath, x.matched, x.partial]),
      );
    }
    expect(base.rows.map((x) => x.page.relPath)).toEqual(["ab.md", "a.md", "b.md"]);
    expect(base.rows[1]!.matched).toBe(1);
  });

  test("a word shorter than 3 characters is required: `felles i` lists only pages hitting both", () => {
    const pages = [
      pg("both.md", { title: "Felles wiki" }),
      pg("felles.md", { title: "Felles bucket" }),
      pg("i.md", { title: "Something with an i" }),
    ];
    expect(listedFull(pages, "felles i")).toEqual([["both.md", false]]);
    // A half-typed second word floods the same way without the rule.
    expect(listedFull([...pages, pg("w.md", { title: "Wonder" })], "felles w")).toEqual([["both.md", false]]);
  });

  test("need counts LONG words only: `ant bee cat x` needs x plus two of the three", () => {
    const pages = [
      pg("x-ant.md", { title: "ant x" }),
      pg("x-ant-bee.md", { title: "ant bee x" }),
      pg("ant-bee.md", { title: "ant bee" }),
      pg("all.md", { title: "ant bee cat x" }),
    ];
    expect(listedFull(pages, "ant bee cat x")).toEqual([
      ["all.md", false],
      ["x-ant-bee.md", true],
    ]);
  });

  test(`the partial band shows only while the full band has fewer than ${PARTIAL_BAND_MAX_FULL} rows`, () => {
    const full = (n: number) => Array.from({ length: n }, (_, i) => pg(`f${i}.md`, { title: `Ledger notes ${i}` }));
    const part = pg("part.md", { title: "Ledger totals" });
    const weak = rankFind([...full(PARTIAL_BAND_MAX_FULL - 1), part], "ledger notes", { now: NOW });
    expect(weak.rows.at(-1)!.page.relPath).toBe("part.md");
    expect([weak.total, weak.partials]).toEqual([PARTIAL_BAND_MAX_FULL, 1]);
    const strong = rankFind([...full(PARTIAL_BAND_MAX_FULL), part], "ledger notes", { now: NOW });
    expect(strong.rows.some((r) => r.partial)).toBe(false);
    expect([strong.total, strong.partials]).toEqual([PARTIAL_BAND_MAX_FULL, 0]);
  });

  test("a chip decides the band on its own series: count == applied total when the whole query hides partials", () => {
    const pages = [
      ...Array.from({ length: 5 }, (_, i) => pg(`t/${i}.md`, { title: `Ledger notes ${i}`, series: "t" })),
      pg("t/p.md", { title: "Ledger tally", series: "t" }),
      pg("s/full.md", { title: "Ledger notes s", series: "s" }),
      pg("s/p1.md", { title: "Ledger one", series: "s" }),
      pg("s/p2.md", { title: "Ledger two", series: "s" }),
      pg("u/p.md", { title: "Ledger three", series: "u" }),
    ];
    const r = rankFind(pages, "ledger notes", { now: NOW });
    expect(r.partials).toBe(0);
    expect(r.total).toBe(6);
    expect(r.chips.map((c) => [c.seriesKey, c.full, c.count])).toEqual([
      ["t", 5, 5],
      ["s", 1, 3],
    ]);
    for (const c of r.chips) {
      expect(rankFind(pages, applySeriesChip("ledger notes", c.token), { now: NOW }).total).toBe(c.count);
    }
  });

  test("chips sort by full-band rows first: the series holding the only full match leads", () => {
    const pages = [
      pg("b/full.md", { title: "Ledger notes", series: "b" }),
      ...Array.from({ length: 3 }, (_, i) => pg(`a/${i}.md`, { title: `Ledger ${i}`, series: "a" })),
    ];
    const r = rankFind(pages, "ledger notes", { now: NOW });
    expect(r.chips.map((c) => [c.seriesKey, c.full, c.count])).toEqual([
      ["b", 1, 1],
      ["a", 0, 3],
    ]);
  });
});

const drawn = (r: find.FindResult): find.DrawnResult => find.drawnResult(r, NOW, () => ({}));

describe("the footer for rows past the cap", () => {
  test("only full rows are ever hidden, so the footer always says narrow the query", async () => {
    const { findMoreText } = await import("./wiki-find-view.ts");
    // The largest partial result fits under the row cap.
    expect(PARTIAL_BAND_MAX_FULL - 1 + PARTIAL_BAND_MAX).toBeLessThanOrEqual(FIND_ROWS_MAX);
    const fulls = Array.from({ length: 45 }, (_, i) => pg(`f${i}.md`, { title: `Ledger notes ${i}` }));
    expect(findMoreText(drawn(rankFind(fulls, "ledger notes", { now: NOW })))).toBe("5 more — narrow the query");
    expect(findMoreText(drawn(rankFind(fulls.slice(0, 3), "ledger notes", { now: NOW })))).toBe("");
    const parts = Array.from({ length: 44 }, (_, i) => pg(`p${i}.md`, { title: `Ledger ${i}` }));
    const weak = rankFind([...fulls.slice(0, 4), ...parts], "ledger notes", { now: NOW });
    expect([weak.rows.length, weak.total, weak.partials]).toEqual([14, 14, 10]);
    expect(findMoreText(drawn(weak))).toBe("");
  });
});

describe("fix round 2: the partial band is a bounded rescue", () => {
  test("PARTIAL_BAND_MAX is 10", () => {
    expect((find as Record<string, unknown>).PARTIAL_BAND_MAX).toBe(10);
  });

  test("rarer matched words rank first: on `felles wiki` the page hitting `felles` leads the partial band", () => {
    const pages = [
      ...Array.from({ length: 8 }, (_, i) =>
        pg(`w${i}.md`, { title: `Wiki page ${i}`, tags: ["wiki"], description: "wiki" }),
      ),
      pg("bucket.md", { title: "Felles bucket" }),
    ];
    const r = rankFind(pages, "felles wiki", { now: NOW });
    expect(r.rows.every((x) => x.partial)).toBe(true);
    expect(r.rows[0]!.page.relPath).toBe("bucket.md");
    // The wiki-only pages outscore it; rarity, not score, put it first.
    expect(r.rows[1]!.score).toBeGreaterThan(r.rows[0]!.score);
  });

  test("`wiki retire`: 4 full rows, then at most 10 partial rows, retire-hitting pages first", () => {
    const pages = [
      ...Array.from({ length: 4 }, (_, i) => pg(`full${i}.md`, { title: `Wiki retire ${i}` })),
      ...Array.from({ length: 15 }, (_, i) =>
        pg(`wiki${i}.md`, { title: `Wiki ${i}`, tags: ["wiki"], description: "wiki" }),
      ),
      pg("retire-a.md", { title: "Retire a" }),
      pg("retire-b.md", { title: "Retire b" }),
    ];
    const r = rankFind(pages, "wiki retire", { now: NOW });
    expect([r.total, r.partials, r.rows.length]).toEqual([14, 10, 14]);
    expect(r.rows.slice(0, 4).every((x) => !x.partial)).toBe(true);
    expect(r.rows.slice(4, 6).map((x) => x.page.relPath).sort()).toEqual(["retire-a.md", "retire-b.md"]);
    expect(r.rows.slice(6).every((x) => x.terms.join() === "wiki")).toBe(true);
  });

  test("a chip counts its series under the cap, and applying it yields that count", () => {
    const pages = [
      ...Array.from({ length: 12 }, (_, i) => pg(`s/${i}.md`, { title: `Ledger ${i}`, series: "s" })),
      pg("t/1.md", { title: "Ledger notes", series: "t" }),
    ];
    const r = rankFind(pages, "ledger notes", { now: NOW });
    expect(r.chips.map((c) => [c.seriesKey, c.full, c.count])).toEqual([
      ["t", 1, 1],
      ["s", 0, 10],
    ]);
    for (const c of r.chips) {
      expect(rankFind(pages, applySeriesChip("ledger notes", c.token), { now: NOW }).total).toBe(c.count);
    }
  });

  test("a `#<digits>` word does not count as a hit the page lacks: `fix rounds #500` on a page missing `rounds` says it is without «rounds»", async () => {
    const { findListHtml } = await import("./wiki-find-view.ts");
    const pages = [pg("fix.md", { title: "Fix widget #500" }), pg("other.md", { title: "Fix widget 400" })];
    const r = rankFind(pages, "fix rounds #500", { now: NOW });
    expect(r.rows.map((x) => [x.page.relPath, x.matched, x.partial])).toEqual([["fix.md", 2, true]]);
    expect(r.terms).toEqual(["fix", "rounds", "500"]);
    expect(findListHtml(drawn(r), "fix rounds #500", 0, (p) => p.relPath)).toContain(">without «rounds»</span>");
  });

  test("the short-word cut-off is 3: a 2-character word (`12`, `ab`) is required", () => {
    const pages = [
      pg("both.md", { title: "Felles round 12 ab" }),
      pg("felles.md", { title: "Felles bucket" }),
      pg("n12.md", { title: "Round 12 notes" }),
      pg("ab.md", { title: "About ab" }),
    ];
    expect(order(pages, "felles 12")).toEqual(["both.md"]);
    expect(order(pages, "felles ab")).toEqual(["both.md"]);
    // Three characters is long again: `bucket` alone is enough under `felles bucket xyz`.
    expect(order(pages, "felles bucket xyz")).toEqual(["felles.md"]);
  });
});

describe("the rarity pool: every filtered page, before word matching", () => {
  test("a page that misses a required word still counts toward a word's rarity", () => {
    // `felles` is common in the pool but rare among the listed pages (only
    // `ab felles.md` also hits the required `ab`). Pool rarity puts the `wiki`
    // pages first; counting listed pages only would put `felles` first.
    const pages = [
      pg("ab-felles.md", { title: "ab felles", mtimeMs: NOW }),
      ...Array.from({ length: 3 }, (_, i) => pg(`ab-wiki${i}.md`, { title: `ab wiki ${i}` })),
      ...Array.from({ length: 10 }, (_, i) => pg(`felles${i}.md`, { title: `Felles ${i}` })),
    ];
    const r = rankFind(pages, "ab felles wiki", { now: NOW });
    expect(r.rows.every((x) => x.partial)).toBe(true);
    expect(r.rows.map((x) => x.page.relPath)).toEqual(["ab-wiki0.md", "ab-wiki1.md", "ab-wiki2.md", "ab-felles.md"]);
  });

  test("a page a filter drops does not count toward a word's rarity", () => {
    // Inside `type:plan`, `wiki` is the rarer word; across every type it is the
    // commoner one. The filtered pool decides.
    const pages = [
      pg("plan-wiki.md", { title: "Plan wiki" }),
      ...Array.from({ length: 3 }, (_, i) => pg(`plan-felles${i}.md`, { title: `Plan felles ${i}`, mtimeMs: NOW })),
      ...Array.from({ length: 10 }, (_, i) => pg(`blog-wiki${i}.md`, { title: `Blog wiki ${i}`, type: "blog" })),
    ];
    const r = rankFind(pages, "type:plan felles wiki", { now: NOW });
    expect(r.rows.every((x) => x.partial)).toBe(true);
    expect(r.rows.map((x) => x.page.relPath)).toEqual([
      "plan-wiki.md",
      "plan-felles0.md",
      "plan-felles1.md",
      "plan-felles2.md",
    ]);
  });
});

describe("the palette row for a partial match", () => {
  test("says which words it is without and marks only those it hit; a full row says nothing, and a heading parts the two", async () => {
    const { findListHtml } = await import("./wiki-find-view.ts");
    const pages = [pg("full.md", { title: "Alpha beta" }), pg("mybeta/x.md", { title: "Alpha gamma" })];
    const html = findListHtml(drawn(rankFind(pages, "alpha beta", { now: NOW })), "alpha beta", 0, (p) => p.relPath);
    const [full, part] = html.split('<a class="wiki-find-row').slice(1);
    expect(full).not.toContain("wiki-find-partial");
    expect(full).toContain("<mark>Alpha</mark> <mark>beta</mark>");
    expect(full).toContain('<div class="wiki-find-group" role="presentation">Not every word</div>');
    expect(part).toContain('<span class="wiki-find-partial">without «beta»</span>');
    expect(part).toContain("<mark>Alpha</mark> gamma");
    // `beta` sits inside a folder's name but scored nothing (not its start), so the file is not said to be why.
    expect(part).not.toContain("mybeta/x.md</span>");
    // With no full row there is nothing to part from.
    const alone = findListHtml(drawn(rankFind(pages.slice(1), "alpha beta", { now: NOW })), "alpha beta", 0, (p) => p.relPath);
    expect([alone.includes("without «beta»"), alone.includes("Not every word")]).toEqual([true, false]);
  });
});

describe("the box on another page: all the wikis in one list, and muninn's own pages", () => {
  const p = (wiki: string, relPath: string, title: string) => ({ relPath, title, name: relPath, tags: [], aliases: [], wiki }) as unknown as find.FindPage;
  const pages = [p("north", "plans/harbour.md", "Harbour"), p("south", "plans/harbour.md", "Harbour"), { ...p("north", "plans/a-b.md", "Loading"), tags: ["crane"] }, p("south", "plans/crane.md", "Crane")];
  const top = (q: string, openWiki?: string) => find.rankFind(pages, q, { now: 0, openWiki }).groups.flatMap((g) => g.rows).map((r) => `${r.page.wiki}:${r.page.title}`);

  test("the wiki opened last wins between equals, and the better name wins over it", () => {
    expect(top("harbour", "south")[0]).toBe("south:Harbour");
    expect(top("harbour", "north")[0]).toBe("north:Harbour");
    expect(top("crane", "north")).toEqual(["south:Crane", "north:Loading"]);
  });

  const menu: find.OwnPage[] = [{ href: "/wiki", label: "Wiki" }, { href: "/search", label: "Search", also: ["søk"] }, { href: "/search/slides", label: "Slides", also: ["lysbilder"] }, { href: "/traces", label: "Traces", also: ["spor"] }, { href: "/mcp-debug", label: "MCP Debug" }];
  const own = (q: string) => find.ownPagesFor(q, menu).map((x) => x.label);

  test("one of muninn's own pages is found by the start of its name, by another name from the third letter, or whole", () => {
    expect([own("s"), own("sl"), own("mcp  d"), own("SØK"), own("sø"), own("spo"), own("lys"), own(""), own("ebug"), own("slides plan")]).toEqual(
      [["Search", "Slides"], ["Slides"], ["MCP Debug"], ["Search"], [], ["Traces"], ["Slides"], [], [], []]);
  });

  test("the page one is on is left out, and «Wiki» goes to the wiki opened last", () => {
    expect(find.ownPagesOn(menu, "/traces", "my wiki").map((x) => x.href)).toEqual(["/wiki?wiki=my%20wiki", "/search", "/search/slides", "/mcp-debug"]);
    expect(find.ownPagesOn(menu, "/chat", "")[0]!.href).toBe("/wiki");
  });
});

describe("what a row and the panel tell about a page", () => {
  const draw = (p: Partial<find.FindPage> & { desc?: string }, next?: { title: string }) => find.drawnPage({ ...pg("notes/a.md", { title: "Harbour" }), ...p } as find.FindPage, NOW, "The harbour", next);

  test("its summary or its first line, cut between words; other names but not its own title; how many link to it", () => {
    expect(draw({ description: "Cranes.", desc: "First line." }).about).toBe("Cranes.");
    expect(draw({ desc: "First line." }).about).toBe("First line.");
    const long = draw({ description: "crane ".repeat(80) }).about!;
    expect([long.length <= find.FIND_ABOUT_MAX + 1, long.endsWith("crane…")]).toEqual([true, true]);
    expect(draw({ aliases: ["HARBOUR", "The port"] }).aliases).toEqual(["The port"]);
    expect([draw({ backlinkCount: 3 }).links, draw({ backlinkCount: 0 }).links, draw({ aliases: ["harbour"] }).aliases]).toEqual([3, undefined, undefined]);
  });

  test("a series carries the filter that keeps only it, and a replaced page the title of the next", () => {
    expect(draw({ series: "crane" }).series).toEqual({ label: "The harbour", token: "series:crane" });
    const old = { pairedBy: "superseded", parent: "notes/b.md" } as const;
    expect([draw(old, { title: "Harbour two" }).replacedBy, draw(old).replacedBy, draw({}).replacedBy]).toEqual(["Harbour two", "notes/b.md", undefined]);
  });

  test("a source was saved on the day it was made, another page has the day it was last worked on", () => {
    const made = "2026-01-02";
    expect(draw({ type: "source", created: made }).day?.kind).toBe("saved");
    expect(draw({ type: "plan", created: made }).day?.kind).not.toBe("saved");
  });

  test("the piece of a text is where the word stands, also after letters that fold to two", () => {
    const text = `${"æøå ".repeat(20)}kranen står her ${"og mer ".repeat(20)}`;
    const piece = find.findPiece(text, ["kranen"]);
    expect([piece.startsWith("…"), piece.includes("kranen står"), piece.endsWith("…"), piece.length < 95]).toEqual([true, true, true, true]);
    expect(find.findPiece("a crane", ["crane"])).toBe("a crane");
    expect(find.findPiece("no such word", ["zq"])).toBe("no such word");
    // A longer number or a date is not cut so that a part of it stands alone.
    for (const longer of ["2141", "2026-12-41"]) {
      for (let gap = 20; gap < 32; gap++) expect(find.highlightFind(find.findPiece(`${"word ".repeat(12)}${longer} ${"a".repeat(gap)} 41 now`, ["41"]), ["41"]).split("<mark>")).toHaveLength(2);
      for (let gap = 50; gap < 70; gap++) expect(find.highlightFind(find.findPiece(`${"word ".repeat(12)}41 ${"a".repeat(gap)} 41${longer} now`, ["41"]), ["41"]).split("<mark>")).toHaveLength(2);
    }
  });

  test("a row says why it is there only when its title does not", async () => {
    const { findListHtml } = await import("./wiki-find-view.ts");
    const why = (over: Partial<find.FindPage>, q = "crane") => {
      const html = findListHtml(drawn(rankFind([pg("notes/a.md", { title: "Harbour", ...over })], q, { now: NOW })), q, 0, (p) => p.relPath);
      return html.match(/wiki-find-why">(.*?)<\/span><\/span>/)?.[1]?.replace(/<[^>]*>/g, "");
    };
    expect(why({ title: "Crane" })).toBeUndefined();
    expect(why({ aliases: ["The crane"] })).toBe("also called The crane");
    expect(why({ description: "About the crane." })).toBe("About the crane.");
    expect(why({ tags: ["crane", "sea"] })).toBe("tagged crane");
    expect(why({ relPath: "notes/crane.md", name: "crane" })).toBe("the file is notes/crane.md");
    expect(why({ aliases: ["<crane>"] })).toBe("also called &lt;crane&gt;");
    expect(why({ status_note: "The crane waits." })).toBe("The crane waits.");
  });
});

describe("the tabs", () => {
  const pages = [pg("plans/a.md", { title: "Crane plan", type: "plan" }), pg("n/b.md", { title: "Crane note", type: "concept" })];
  const at = (tab?: find.FindTab) => rankFind(pages, "crane", { now: NOW, tab }).rows.map((r) => r.page.relPath).sort();

  test("each looks in its own pages, and none in muninn's own finds a wiki page", () => {
    expect([at(), at("all"), at("pages"), at("plans"), at("own")]).toEqual([["n/b.md", "plans/a.md"], ["n/b.md", "plans/a.md"], ["n/b.md"], ["plans/a.md"], []]);
  });
});

test("a word far out in the summary or the note is the reason too, though the row carries only their beginning", async () => {
  const { findListHtml } = await import("./wiki-find-view.ts");
  const long = "Something else entirely. ".repeat(20);
  const page = (more: object) => ({ relPath: "plans/a.md", title: "A", name: "a", type: "plan", tags: [], aliases: [], ...more }) as unknown as WikiListing;
  const why = (more: object, q = "crane") => /wiki-find-why">(.*?)<\/span>/.exec(findListHtml(find.drawnResult(find.rankFind([page(more)], q, { now: 0 }), 0, () => ({})), q, -1, () => ""))?.[1] ?? "";
  for (const more of [{ description: `${long}The harbour crane.` }, { description: long, status_note: `${long}The harbour crane.` }]) {
    expect(why(more), JSON.stringify(Object.keys(more))).toMatch(/^….*The harbour <mark>crane<\/mark>\.$/);
  }
  // A number is found where it stands alone, not inside a longer one or a date, which may come first.
  for (const first of ["Budget 1410 was set. ", "On 2026-12-41 it began. "]) for (const far of ["", long]) {
    expect(why({ description: `${first}${long.slice(0, 100)}${far}See case 41 now.` }, "41"), first + far.length).toContain("case <mark>41</mark> now.");
  }
  // The title says one word: the reason is for the other. And what is sent is a piece, not the text.
  const two = find.drawnResult(find.rankFind([page({ title: "Harbour", description: `The harbour. ${long}The crane. ${long}` })], "harbour crane", { now: 0 }), 0, () => ({})).groups[0]!.rows[0]!;
  expect(two.piece).toContain("The crane.");
  expect(two.piece!.length).toBeLessThan(100);
  // One that stands where it is seen needs no more, and a word of the title no reason.
  const near = find.drawnResult(find.rankFind([page({ description: `A crane. ${long}crane` })], "crane", { now: 0 }), 0, () => ({}));
  expect(near.groups[0]!.rows[0]).not.toHaveProperty("piece");
  expect(why({ title: "Crane", description: `${long}crane` })).toBe("");
});

describe("the slides", () => {
  const hit = (i: number, more: object = {}) => ({ src: "youtube", id: `v${i}`, second: 65 + i, title: `Video ${i}`, author: null, date: null, url: "https://evil.example", line: "A crane", marks: [], more: 0, ...more });
  const answer = (hits: object[]) => ({ hits, videos: hits.length }) as unknown as Parameters<typeof import("./wiki-find-view.ts")["drawnSlides"]>[0];

  test("they are asked for from the third letter, in All and in their own tab; a filter is about pages, so only their own tab looks past one", async () => {
    const { slidesPlan } = await import("./wiki-find-view.ts");
    expect(find.FIND_TABS.map((t) => slidesPlan("crane", t))).toEqual(["crane", null, null, "crane", null]);
    expect([slidesPlan("cr", "slides"), slidesPlan(" ", "all"), slidesPlan("crane type:plan", "all"), slidesPlan("crane type:plan", "slides")]).toEqual([null, null, null, "crane"]);
  });

  test("a slide opens on the page about its video, and in the slide search when there is none", async () => {
    const { drawnSlides } = await import("./wiki-find-view.ts");
    const page = { title: "P", type: "source", relPath: "a b/ø.md", wiki: "box & co" };
    const [a, b] = drawnSlides(answer([hit(1, { page, around: "…by the crane" }), hit(2)]), "crane & hook");
    expect(a).toEqual({ src: "youtube", id: "v1", second: 66, title: "Video 1", says: "…by the crane", href: "/wiki?wiki=box%20%26%20co&relPath=a%20b%2F%C3%B8.md&slide=66", page: { wiki: "box & co", relPath: "a b/ø.md" } });
    expect([b!.href, b!.says, b!.page]).toEqual(["/search/slides?q=crane%20%26%20hook", "A crane", undefined]);
  });

  test("All shows four and the way to the rest, their own tab all, with the words marked and nothing taken for markup", async () => {
    const { drawnSlides, findFurther, findSideHtml, findSlidesHtml } = await import("./wiki-find-view.ts");
    const evil = `<img src=x onerror="1">`;
    const slides = drawnSlides(answer([hit(1, { title: evil, line: `${evil} crane` }), ...[2, 3, 4, 5, 6].map((i) => hit(i))]), "crane");
    const done = { key: "crane", status: "done" as const, slides, videos: 6 };
    const rows = (html: string) => [...html.matchAll(/data-find-row="(\d+)"/g)].map((m) => Number(m[1]));
    const all = findSlidesHtml(done, "all", "crane", 3, 4);
    expect([rows(all), rows(findSlidesHtml(done, "slides", "crane", 0, 0))]).toEqual([[3, 4, 5, 6], [0, 1, 2, 3, 4, 5]]);
    expect(all).toContain("On the slides · 6 videos");
    expect(all).toContain("1:06 · ");
    expect(all).toContain("<mark>crane</mark>");
    expect(all).toContain('src="/api/frames/youtube/v1/66.jpg"');
    const panel = findSideHtml({ slide: slides[0]!, words: ["crane"] });
    expect(panel).toContain("at 1:06 in the video");
    expect(all + panel).not.toContain("<img src=x");
    const own = [{ href: "/search", label: "Search" }];
    expect(findFurther(own, "crane", true).map((p) => p.href)).toEqual(["/search/slides?q=crane", "/search?q=crane"]);
  });

  test("Norwegian letters are marked however they are typed, and a word far into the text is in the row", async () => {
    const { drawnSlides, findSideHtml, findSlidesHtml, slideWords } = await import("./wiki-find-view.ts");
    const slides = drawnSlides(answer([hit(1, { line: `${"x ".repeat(80)}Ærlig båt på øya` })]), "k"), done = { key: "k", status: "done" as const, slides, videos: 1 };
    for (const [query, marked] of [["ÆRLIG øya", ["Ærlig", "øya"]], ["båt", ["båt"]], ["bat type:plan", ["båt"]], ["OYA", ["øya"]], ["«båt», øya!", ["båt", "øya"]]] as const) {
      for (const html of [findSlidesHtml(done, "slides", query, 0, 0), findSideHtml({ slide: slides[0]!, words: slideWords(query) })]) expect([...html.matchAll(/<mark>(.*?)<\/mark>/g)].map((m) => m[1]!), query).toEqual([...marked]);
    }
  });

  test("the signs around a word are not part of it, but those of c++, C# and 5% are", async () => {
    const { slideWords } = await import("./wiki-find-view.ts");
    expect([slideWords("prompt, (model) – don't"), slideWords("c++, (C#) 5% #12 5, å."), slideWords("type:plan – + «»")]).toEqual([["prompt", "model", "don't"], ["c++", "c#", "5%", "12", "5", "a"], []]);
  });

  test("while they are looked for, without an answer and with none: said in their own tab, and All has no heading over nothing", async () => {
    const { findSlidesHtml } = await import("./wiki-find-view.ts");
    const none = { key: "crane", status: "done" as const, slides: [], videos: 0 };
    const say = (s: Parameters<typeof findSlidesHtml>[0], tab: find.FindTab) => findSlidesHtml(s, tab, "crane", 0, 0).replace(/<[^>]*>/g, "");
    expect((["slides", "all"] as const).map((t) => [say(null, t), say({ key: "crane", status: "pending" }, t), say({ key: "crane", status: "failed" }, t), say(none, t)])).toEqual([
      ["Type a word that stood on a slide.", "Looking on the slides…", "Could not look on the slides.", "No slide says that."],
      ["", "Looking on the slides…", "Could not look on the slides.", ""],
    ]);
  });

  test("a slide opened last is kept once, and one from another version only when it is whole", () => {
    const slide = { src: "youtube", id: "v1", second: 66, title: "T", says: "s", href: "/wiki?a", page: { wiki: "a", relPath: "x.md" } };
    const kept = find.withFindLast(find.withFindLast([], { slide }), { slide });
    expect(find.parseFindLast(JSON.stringify(kept))).toEqual([{ slide }]);
    for (const bad of [{ href: "//evil.example" }, { href: 5 }, { second: "66" }, { second: 1.5 }, { title: "" }, { src: {} }, { id: null }, { says: 5 }]) expect(find.parseFindLast(JSON.stringify([{ slide: { ...slide, ...bad } }])), JSON.stringify(bad)).toEqual([]);
  });
});

describe("a box with nothing typed", () => {
  const page = (wiki: string, relPath: string) => ({ page: { title: "T", type: "plan", relPath, wiki } }) as find.FindLast;
  const own = (href: string) => ({ own: { href, label: "L" } }) as find.FindLast;

  test("what was opened last stands first and once, and only so many are kept", () => {
    const two = find.withFindLast(find.withFindLast([], page("a", "x.md")), page("b", "x.md"));
    expect(find.withFindLast(two, page("a", "x.md"))).toEqual([page("a", "x.md"), page("b", "x.md")]);
    expect(find.withFindLast([own("/chat")], own("/chat"))).toHaveLength(1);
    const many = Array.from({ length: 20 }, (_, i) => page("a", `${i}.md`)).reduce(find.withFindLast, [] as find.FindLast[]);
    expect(many.map((x) => "page" in x && x.page.relPath)).toEqual(["19.md", "18.md", "17.md", "16.md", "15.md", "14.md", "13.md"]);
  });

  test("what the browser kept is read with care: no list, no title, or an address of another server is no row", () => {
    expect([find.parseFindLast(null), find.parseFindLast("{"), find.parseFindLast("5"), find.parseFindLast("[null,1,{}]")]).toEqual([[], [], [], []]);
    for (const href of ["https://evil.example", "//evil.example", "javascript:1", ""]) expect(find.parseFindLast(JSON.stringify([own(href)]))).toEqual([]);
    expect(find.parseFindLast(JSON.stringify([{ page: { title: "", type: "plan", relPath: "a", wiki: "a" } }]))).toEqual([]);
    const good = [page("a", "x.md"), own("/chat")];
    expect(find.parseFindLast(JSON.stringify(good))).toEqual(good);
  });

  test("of a page only what lasts is kept, so a row from another version draws, and says nothing about how the page stood", async () => {
    const { findLastHtml, findSideHtml } = await import("./wiki-find-view.ts");
    const lasts = { title: "T", type: "plan", relPath: "x.md", wiki: "a", displayTitle: "D", about: "S" };
    const then = { status: "in-flight", note: "n", waits: 2, links: 3, day: { ms: 1, kind: "worked" }, series: { label: "L", token: "series:l" }, aliases: ["z"], tags: ["z"], culled: true, replacedBy: "R" };
    const wrong = Object.fromEntries([...Object.keys(then), "displayTitle", "about"].map((k) => [k, k === "status" || k === "note" ? 5 : k === "aliases" || k === "tags" ? "x" : {}]));
    expect(find.parseFindLast(JSON.stringify([{ page: { ...lasts, ...then } }]))).toEqual([{ page: lasts }]);
    expect(find.withFindLast([], { page: { ...lasts, ...then } as never })).toEqual([{ page: lasts }]);
    const [row] = find.parseFindLast(JSON.stringify([{ page: { ...lasts, ...wrong } }, { own: { href: "/chat", label: "L", what: {}, also: 5 } }]));
    expect(row).toEqual({ page: { title: "T", type: "plan", relPath: "x.md", wiki: "a" } });
    expect(findLastHtml([row!], 0, () => "/x", "")).toContain(">T<");
    expect(findSideHtml({ page: (row as { page: find.DrawnPage }).page, terms: [], inSeries: null })).toContain(">T<");
    expect(find.parseFindLast(JSON.stringify([{ own: { href: "/chat", label: "L", what: {}, also: 5 } }]))).toEqual([{ own: { href: "/chat", label: "L" } }]);
  });

  test("the shortcuts go only to pages that are served, and none stand on a read slice, which has no own pages", async () => {
    const { findFurther, findGoPages } = await import("./wiki-find-view.ts");
    const at = { wiki: "my wiki", bot: "bot & co", today: "2026-01-02" };
    const all = [{ href: "/", label: "Today" }, { href: "/wiki/gardener", label: "Gardener" }, { href: "/chat", label: "Chat" }, { href: "/search", label: "Search" }];
    const go = (own: find.OwnPage[], a = at) => findGoPages(own, a).map((p) => p.href);
    expect(go(all)).toEqual(["/?day=2026-01-02", "/wiki/gardener", "/wiki?wiki=my%20wiki", "/chat?bot=bot%20%26%20co"]);
    expect(go(all, { ...at, wiki: "", bot: "" })).toEqual(["/?day=2026-01-02", "/wiki/gardener", "/chat"]);
    // Where `/` is the old dashboard there is no page for a day.
    expect(go([{ href: "/", label: "Dashboard" }])).toEqual(["/wiki?wiki=my%20wiki"]);
    expect(go([])).toEqual([]);
    // The filters are the box's own: the search in the texts gets the words.
    expect(findFurther(all, 'crane & hook type:plan').map((p) => p.href)).toEqual(["/search?q=crane%20%26%20hook"]);
    expect([findFurther(all, "type:plan"), findFurther([], "crane")]).toEqual([[], []]);
  });

  test("something opened with nothing typed is logged, and a box that only closed is not", () => {
    const s = { wiki: "a", page: "/chat", session: "s", local: 0, everywhere: null };
    const go = { section: "go", href: "/wiki/gardener", rank: 1 } as const;
    expect(find.findLogBody("", "", go, s)).toMatchObject({ q: "", opened: go });
    expect([find.findLogBody("", "", null, s), find.findLogBody("a", "a", null, s)]).toEqual([null, null]);
  });
});

test("a row and the panel say which page replaced it and that it is retired, and a row found by its series names that", async () => {
  const { findListHtml, findSideHtml } = await import("./wiki-find-view.ts");
  const page: find.DrawnPage = { title: "Harbour", type: "plan", relPath: "a.md", culled: true, replacedBy: "The <new> one", series: { label: "Crane & sea", token: "series:c" }, note: "Waits for spring." };
  const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const row = text(findListHtml({ groups: [{ rows: [{ page, matched: 1, terms: ["crane"], partial: false }] }], chips: [], total: 1, terms: ["crane"] }, "crane", 0, () => "/x"));
  for (const part of ["replaced by The &lt;new&gt; one", "in the series Crane &amp; sea", "retired"]) expect(row).toContain(part);
  const side = text(findSideHtml({ page, terms: ["crane"], inSeries: 1 }));
  for (const part of ["replaced by The &lt;new&gt; one", "retired"]) expect(side).toContain(part);
  // The only page in its series has no button for keeping the series alone.
  expect(side).not.toContain("Only the pages in this series");
});

test("the panel: the page's kind, wiki, state, summary and facts, with nothing of it taken for markup", async () => {
  const { findSideHtml } = await import("./wiki-find-view.ts");
  const html = findSideHtml({ page: { title: "<b>Crane</b>", type: "plan", relPath: "a.md", wiki: "north", about: "On <i>cranes</i>", status: "in-flight", links: 1, waits: 2, series: { label: "Sea & land", token: 'series:"sea land"' }, day: { ms: NOW, kind: "worked" } }, terms: ["crane"], inSeries: 4 });
  for (const part of ["&lt;b&gt;", "On &lt;i&gt;", ">Plan</span>", "<span>north</span>", ">in flight</span>", "1 page links here", "2 steps wait for you", "series Sea &amp; land", 'data-find-chip="series:&quot;sea land&quot;"', "Only the pages in this series (4)", "worked on "]) expect(html).toContain(part);
  expect(/<[bi]>/.test(html)).toBe(false);
  expect(findSideHtml(null)).toBe("");
  expect(findSideHtml({ own: { href: "/traces", label: "Traces", what: "every run" }, go: false })).toContain("<p>Every run</p>");
});
