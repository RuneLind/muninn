/**
 * `wiki-find.ts` — the palette's grammar, matching, scoring, pool and grouping,
 * over synthetic listings (a public repo carries no live-corpus fixture).
 */

import { describe, expect, test } from "bun:test";
import {
  applySeriesChip,
  findOffer,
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

describe("findOffer: a word one letter away, when nothing is found", () => {
  const pages = [
    pg("a.md", { title: "The Tamagotchi rule" }),
    pg("b.md", { title: "Kjøring på havna" }),
    pg("c.md", { title: "Stone walls" }),
    pg("d.md", { title: "Stony walls" }),
    pg("e.md", { title: "Stony ground" }),
    pg("log.md", { title: "Lantern" }),
  ];
  const offer = (q: string, list = pages) => findOffer(list, q, NOW);

  test("a letter missing, extra or wrong, and two swapped, each give the title's own spelling", () => {
    for (const q of ["tamagochi", "tamagottchi", "tamagotchy", "tamagothci"]) {
      expect([q, offer(q)]).toEqual([q, { words: "Tamagotchi", query: "Tamagotchi" }]);
    }
    expect(offer("kjorimg")).toEqual({ words: "Kjøring", query: "Kjøring" });
  });

  test("the offered query has rows, and filters are kept", () => {
    const o = offer("tamagochi type:plan")!;
    expect(o.query).toBe("Tamagotchi type:plan");
    expect(rankFind(pages, o.query, { now: NOW }).rows.length).toBe(1);
    // The word exists, but not among blogs: an offer that leads nowhere is none.
    expect(offer("tamagochi type:blog")).toBeNull();
  });

  test("a word only a file name has is offered too", () => {
    const named = pg("plans/harbour-rollout.mdx", { title: "Everyone gets it" });
    expect(offer("rollut", [...pages, named])).toEqual({ words: "rollout", query: "rollout" });
  });

  test("the list is walked a fixed number of times, however many words are unknown", () => {
    const words = Array.from({ length: 30 }, (_, i) => `unknown${String.fromCharCode(97 + i % 26)}${"x".repeat(i)}`);
    const reads = (q: string) => {
      let n = 0;
      const p = pg("a.md", { title: "Harbour" });
      Object.defineProperty(p, "tags", { get: () => (n++, []) });
      expect(findOffer([p], q, NOW)).toBeNull();
      return n;
    };
    expect(reads(words[0]!)).toBeGreaterThan(0);
    expect(reads(words.join(" "))).toBe(reads(words[0]!));
  });

  test("one wrong letter inside a name with hyphens, or beside a comma or a question mark", () => {
    const named = [...pages, pg("plans/2026-10-01-harbour-team-rollout.mdx", { title: "Everyone gets it" })];
    expect(offer("team-rollot", named)).toEqual({ words: "team-rollout", query: "team-rollout" });
    expect(offer("harbour-team-rolout", named)?.query).toBe("harbour-team-rollout");
    for (const q of ["tamagochi,", "tamagochi?", "(tamagochi)"]) expect([q, offer(q)?.query]).toEqual([q, "Tamagotchi"]);
  });

  test("the word comes from the pages the filters keep: another type's commoner word, and a retired page", () => {
    const mixed = [
      ...pages,
      pg("f.md", { title: "Stone garden", type: "blog" }),
      pg("h.md", { title: "Stony path" }),
      pg("g.md", { title: "Zeppelins", culled: true }),
    ];
    expect(offer("stona type:blog", mixed)).toEqual({ words: "Stone", query: "Stone type:blog" });
    expect(offer("zepelins is:retired", mixed)?.query).toBe("Zeppelins is:retired");
    expect(offer("zepelins", mixed)).toBeNull();
  });

  test("a word of three letters gets no offer, one of four does", () => {
    const short = [pg("a.md", { title: "Cat" }), pg("b.md", { title: "Boat" })];
    expect(offer("cbt", short)).toBeNull();
    expect(offer("bost", short)?.query).toBe("Boat");
  });

  test("the word most pages have wins", () => {
    expect(offer("stona")?.words).toBe("Stony");
  });

  test("no offer: a word some page has, a short word, a number, two letters off, another first letter, a page outside the pool", () => {
    for (const q of ["tamagotchi", "walls", "wal", "ston3", "tamagoshy", "yamagotchi", "lanterm", "", "type:plam"]) {
      expect([q, offer(q)]).toEqual([q, null]);
    }
  });

  test("a word another wiki holds is never changed by the ranking itself", () => {
    expect(rankFind(pages, "tamagochi", { now: NOW }).rows).toEqual([]);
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

describe("the footer for rows past the cap", () => {
  test("only full rows are ever hidden, so the footer always says narrow the query", async () => {
    const { findMoreText } = await import("./wiki-find-view.ts");
    // The largest partial result fits under the row cap.
    expect(PARTIAL_BAND_MAX_FULL - 1 + PARTIAL_BAND_MAX).toBeLessThanOrEqual(FIND_ROWS_MAX);
    const fulls = Array.from({ length: 45 }, (_, i) => pg(`f${i}.md`, { title: `Ledger notes ${i}` }));
    expect(findMoreText(rankFind(fulls, "ledger notes", { now: NOW }))).toBe("5 more — narrow the query");
    expect(findMoreText(rankFind(fulls.slice(0, 3), "ledger notes", { now: NOW }))).toBe("");
    const parts = Array.from({ length: 44 }, (_, i) => pg(`p${i}.md`, { title: `Ledger ${i}` }));
    const weak = rankFind([...fulls.slice(0, 4), ...parts], "ledger notes", { now: NOW });
    expect([weak.rows.length, weak.total, weak.partials]).toEqual([14, 14, 10]);
    expect(findMoreText(weak)).toBe("");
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

  test("a `#<digits>` word does not count as a hit the page lacks: `fix rounds #500` on a page missing `rounds` is partial 2/3", async () => {
    const { findListHtml } = await import("./wiki-find-view.ts");
    const pages = [pg("fix.md", { title: "Fix widget #500" }), pg("other.md", { title: "Fix widget 400" })];
    const r = rankFind(pages, "fix rounds #500", { now: NOW });
    expect(r.rows.map((x) => [x.page.relPath, x.matched, x.partial])).toEqual([["fix.md", 2, true]]);
    expect(r.terms).toEqual(["fix", "rounds", "500"]);
    expect(findListHtml(r, "fix rounds #500", 0, (x) => x, () => undefined)).toContain(">partial 2/3</span>");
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

describe("the offer's button", () => {
  test("carries the whole query, escaped, and says the word; no offer is no button", async () => {
    const { findOfferHtml } = await import("./wiki-find-view.ts");
    const html = findOfferHtml({ words: "Rock&roll", query: 'Rock&roll in:"a b"' });
    expect(html).toContain('data-find-offer="Rock&amp;roll in:&quot;a b&quot;"');
    expect(html).toContain("Look for “Rock&amp;roll”?");
    expect(findOfferHtml(null)).toBe("");
  });
});

describe("the palette row for a partial match", () => {
  test("carries `partial m/n` and marks only the words it hit; a full row has no marker", async () => {
    const { findListHtml } = await import("./wiki-find-view.ts");
    const pages = [pg("full.md", { title: "Alpha beta" }), pg("mybeta/x.md", { title: "Alpha gamma" })];
    const html = findListHtml(rankFind(pages, "alpha beta", { now: NOW }), "alpha beta", 0, (r) => r, () => undefined);
    const [full, part] = html.split('<a class="wiki-find-row').slice(1);
    expect(full).not.toContain("wiki-find-partial");
    expect(full).toContain("<mark>Alpha</mark> <mark>beta</mark>");
    expect(part).toContain('<span class="wiki-find-partial" title="Matches alpha — 1 of 2 words">partial 1/2</span>');
    expect(part).toContain("<mark>Alpha</mark> gamma");
    // `beta` sits inside a folder's name but scored nothing (not its start), so it is not marked.
    expect(part).toContain('<span class="wiki-find-path">mybeta/x.md</span>');
  });
});
