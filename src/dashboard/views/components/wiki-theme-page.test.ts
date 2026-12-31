/** The theme page's content: each part a themes map gives it, in its order. Invented themes and pages only. */
import { describe, expect, test } from "bun:test";
import { fixtureTheme, fixtureThemeMap, THEME_RUN_AT } from "../../../test/theme-map-fixture.ts";
import { notCameText, shotHtml, type SourcesState } from "./wiki-theme-sources.ts";
import { themeView, type ThemePageListing } from "./wiki-theme-page.ts";

const NOW = THEME_RUN_AT + 9 * 3_600_000; // 2026-10-30, noon UTC
const PAGES: ThemePageListing[] = [
  { relPath: "sources/kite-old.mdx", title: "Kite old", created: "2026-10-06" },
  { relPath: "sources/kite-new.mdx", title: "Kite new", created: "2026-10-29" },
  { relPath: "sources/kite-mid.mdx", title: "Kite mid", created: "2026-10-20" },
  { relPath: "sources/kite-undated.mdx", title: "Kite undated" },
  { relPath: "concepts/Hub X.md", title: "Hub X" },
  { relPath: "concepts/Hub Y.md", title: "Hub Y" },
];
const MAP = fixtureThemeMap({
  needsYou: [{ title: "Hub X is behind", kind: "drift", why: "Nine sources came.", action: "Refresh it.", pages: ["sources/kite-new.mdx"], effort: "kites", hubs: ["concepts/Hub X.md"], count: 9 }],
  themes: [{ name: "AI & tech", efforts: ["kites", "winds", "calm"] }],
  efforts: [
    fixtureTheme("kites", {
      name: "Rising kites",
      state: "rising",
      pages: ["old", "new", "mid", "undated", "gone"].map((n) => ({ id: `sources/kite-${n}.mdx`, role: "source" as const })),
      readFirst: ["sources/kite-mid.mdx"],
      takeaway: "Steady wind wins, see ⟦sources/kite-new.mdx⟧.",
      disagreement: "One says tails help; ⟦sources/kite-mid.mdx⟧ says they drag.",
      hubs: ["concepts/Hub X.md", "concepts/Hub Y.md"],
      related: [{ id: "winds", why: "Both need wind." }],
    }),
    fixtureTheme("winds", { name: "Steady winds", pages: [] }),
    fixtureTheme("calm", { name: "Calm days", pages: [] }),
  ],
});

type Input = Parameters<typeof themeView<ThemePageListing>>[0];
const input = (over: Partial<Input> = {}): Input => ({
  map: MAP,
  pages: PAGES,
  id: "kites",
  wiki: "w",
  startHref: "/wiki?wiki=w",
  hrefFor: (rel) => `/wiki?relPath=${encodeURIComponent(rel)}`,
  effortHref: (id) => `/wiki?effort=${id}`,
  now: NOW,
  ...over,
});
/** The words of some markup, with the tags gone. */
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** The page cut at its headings, each part under its heading's words. */
function parts(article: string): Record<string, string> {
  const at = [...article.matchAll(/<h2 class="wiki-ef-h">(.*?)<\/h2>/g)];
  return Object.fromEntries(at.map((m, i) => [words(m[1]!), words(article.slice(m.index + m[0].length, at[i + 1]?.index))]));
}

describe("the theme page", () => {
  const view = themeView(input());

  test("its head: name, state, how many sources, how sure and when last active", () => {
    expect(view.article).toContain("<h1>Rising kites</h1>");
    const row = words(/wiki-ef-metarow">(.*?)<\/div>/.exec(view.article)![1]!);
    expect(row).toBe("rising 4 sources (1 no longer in the wiki) confidence 80% active this week");
  });

  test("In short: the one line and the takeaway, with a page's title for its marker", () => {
    expect(words(/<section class="wiki-ef-tldr">(.*?)<\/section>/.exec(view.article)![1]!)).toBe("In short One line about kites. Takeaway: Steady wind wins, see Kite new .");
  });

  test("the parts stand in their order, with what the map gives each", () => {
    const found = parts(view.article);
    expect(Object.keys(found)).toEqual(["Worth a look", "Read first 1", "Where the sources disagree", "Hubs 2", "Sources 4", "Sources per week"]);
    expect(found["Worth a look"]).toBe("drift Hub X is behind 9 new since update Nine sources came. Refresh it. Hub X Kite new");
    expect(found["Read first 1"]).toBe("Kite mid");
    expect(found["Where the sources disagree"]).toBe("One says tails help; Kite mid says they drag.");
    expect(found["Hubs 2"]).toBe("Hub X Hub Y");
    expect(found["Sources 4"]).toBe("1 week 2 weeks 3 weeks All Kite new 2026-10-29 Kite mid 2026-10-20 Kite old 2026-10-06 Kite undated no date");
    expect(found["Sources per week"]).toStartWith("2026-W42 2026-W44 Each bar counts the sources created that week.");
    expect(found["Sources per week"]).toContain("From the theme map organized ");
  });

  test("each source is a link to its page, with its day on the row", () => {
    const section = /<section class="wiki-ef-section wiki-ef-sources[^"]*">(.*?)<\/section>/.exec(view.article)![1]!;
    expect([...section.matchAll(/data-relpath="([^"]+)"/g)].map((m) => m[1])).toEqual(["new", "mid", "old", "undated"].map((n) => `sources/kite-${n}.mdx`));
    expect([...section.matchAll(/data-created="([^"]+)"/g)].map((m) => m[1])).toEqual(["2026-10-29", "2026-10-20", "2026-10-06"]);
  });

  test("the panel: connected themes with the reason, and the domain with its other themes", () => {
    expect(words(view.connections)).toBe("Connected themes (1) Steady winds steady Both need wind. Domain AI & tech: 1 other theme Calm days steady");
  });
});

describe("the sources, with what is known beside the map", () => {
  const KNOWN: SourcesState = { weeks: null, fresh: new Set() };
  const rel = (n: string) => `sources/kite-${n}.mdx`;
  const section = (state: Partial<SourcesState> = {}, over: Partial<Input> = {}) =>
    /<section class="wiki-ef-section wiki-ef-sources[^"]*">(.*?)<\/section>/.exec(themeView(input({ sources: () => ({ ...KNOWN, ...state }), ...over })).article)![1]!;
  const shown = (html: string) => [...html.matchAll(/data-relpath="sources\/kite-(\w+)\.mdx"/g)].map((m) => m[1]);
  const row = (html: string, n: string) => html.split("<li ").find((li) => li.includes(`data-relpath="${rel(n)}"`))!;

  test("the slide is a button with the video's slides, and no link to the page", () => {
    const button = shotHtml({ key: rel("new"), title: "Kite <new>" }, { src: "youtube", id: "aaaaaaaaaaa", seconds: [5, 60], best: 60 });
    for (const part of ['data-src="youtube"', 'data-id="aaaaaaaaaaa"', 'data-second="60"', 'data-seconds="5,60"', 'aria-label="Slides from Kite &lt;new&gt;"', `data-focus-key="a:button.wiki-tf-shot|${rel("new")}"`, 'aria-haspopup="dialog"', 'data-title="Kite &lt;new&gt;"']) expect(button).toContain(part);
    expect(button).not.toContain("data-relpath");
  });

  test("the sources are asked about with their paths, as they are drawn", () => {
    let asked: string[] = [];
    themeView(input({ sources: (rels) => ((asked = rels), KNOWN) }));
    expect(asked).toEqual(["new", "mid", "old", "undated"].map(rel));
  });

  test("a new source has a word for it", () => {
    const html = section({ fresh: new Set([rel("mid")]) });
    expect(row(html, "mid")).toMatch(/<span class="wiki-tf-new"[^>]*>New<\/span>/);
    expect(html.match(/class="wiki-tf-new"/g)).toHaveLength(1);
  });

  test("the word is the description of the source's own link", () => {
    const html = section({ fresh: new Set([rel("mid"), rel("old")]) });
    const described = (n: string) => /<a [^>]*aria-describedby="([^"]+)"/.exec(row(html, n))?.[1];
    const word = (n: string) => /<span class="wiki-tf-new"[^>]* id="([^"]+)"/.exec(row(html, n))?.[1];
    expect([described("mid"), described("old")]).toEqual([expect.any(String), expect.any(String)]);
    expect([described("mid"), described("old")]).toEqual([word("mid"), word("old")]);
    expect(described("mid")).not.toBe(described("old"));
    expect(described("new")).toBeUndefined();
  });

  test("one line for facts that did not come, another for openings that stand in, else none", () => {
    expect(notCameText({ failed: true, standIns: 0 })).toBe("What each source found could not be loaded.");
    expect(notCameText({ failed: false, standIns: 2 })).toBe("Some saved summaries did not answer. Those sources show how their page begins.");
    expect(notCameText({ failed: false, standIns: 0 })).toBe("");
  });

  test("how far back: counted from today, with the count and what is hidden", () => {
    const at = (weeks: SourcesState["weeks"]) => {
      const html = section({ weeks });
      return [shown(html), /wiki-ef-count">(\d+)/.exec(html)![1], words(/wiki-tf-hidden">(.*?)<\/p>/.exec(html)?.[1] ?? ""), [...html.matchAll(/aria-pressed="true"[^>]*>([^<]+)/g)].map((m) => m[1]).join()];
    };
    expect(at(1)).toEqual([["new"], "1", "2 older sources and 1 without a date not shown.", "1 week"]);
    expect(at(2)).toEqual([["new", "mid"], "2", "1 older source and 1 without a date not shown.", "2 weeks"]);
    expect(at(3)).toEqual([["new", "mid"], "2", "1 older source and 1 without a date not shown.", "3 weeks"]);
    expect(at(null)).toEqual([["new", "mid", "old", "undated"], "4", "", "All"]);
  });

  test("a week is seven days, today with it", () => {
    const pages = (...days: string[]) => PAGES.slice(0, days.length).map((p, i) => ({ ...p, created: days[i]! }));
    expect(shown(section({ weeks: 1 }, { pages: pages("2026-10-23", "2026-10-24", "2026-10-30") }))).toEqual(["mid", "new"]);
  });

  test("today is the day in Oslo, also in the hours when it is still yesterday in UTC", () => {
    const pages = ["2026-10-24", "2026-10-25"].map((created, i) => ({ ...PAGES[i]!, created }));
    expect(shown(section({ weeks: 1 }, { pages, now: Date.parse("2026-10-30T22:30:00Z") }))).toEqual(["new", "old"]);
    expect(shown(section({ weeks: 1 }, { pages, now: Date.parse("2026-10-30T23:30:00Z") }))).toEqual(["new"]);
  });

  test("one source of ten days ago is enough for the control", () => {
    expect(section({}, { pages: [PAGES[1]!, PAGES[2]!] })).toContain("data-tf-weeks");
  });

  test("a title's own signs are text in its row", () => {
    const html = section({}, { pages: [{ ...PAGES[1]!, title: "Tails & <b>wind</b>" }] });
    expect(row(html, "new")).toContain(">Tails &amp; &lt;b&gt;wind&lt;/b&gt;</a>");
  });

  test("an empty stretch keeps the control and says what it hides", () => {
    const html = section({ weeks: 1 }, { pages: [{ ...PAGES[0]! }] });
    expect(html).toContain("data-tf-weeks");
    expect(html).not.toContain("<ol");
    expect(html).toContain("1 older source not shown.");
  });

  test("no control when all sources are from the last week, whatever was chosen before; one without a day needs it", () => {
    const recent = section({ weeks: 1 }, { pages: PAGES.slice(1, 2) });
    expect(recent).not.toContain("data-tf-weeks");
    expect(shown(recent)).toEqual(["new"]);
    expect(section({}, { pages: [PAGES[1]!, PAGES[3]!] })).toContain("data-tf-weeks");
    expect(section({ weeks: 1 }, { pages: [PAGES[1]!, PAGES[3]!] })).toContain("1 source without a date not shown.");
  });
});

describe("where the story turned", () => {
  const turn = { id: "t1", day: "2026-10-20", head: "Tails fall out of favour", text: "They drag.", sources: ["sources/kite-mid.mdx", "sources/kite-gone.mdx"], addedAt: NOW };
  const story = { turns: [turn], at: NOW, model: "m" };

  test("right after In short, and all else in its order as without it", () => {
    const { article } = themeView(input({ story }));
    expect(Object.keys(parts(article))).toEqual(["Where the story turned", "Worth a look", "Read first 1", "Where the sources disagree", "Hubs 2", "Sources 4", "Sources per week"]);
    expect(article).toContain('</section><section class="wiki-ef-section wiki-tt">');
    const from = article.indexOf('<section class="wiki-ef-section wiki-tt">');
    expect(article.slice(0, from) + article.slice(article.indexOf("</section>", from) + 10)).toBe(themeView(input()).article);
  });

  test("a source is named by its title and opens in the reader; one that is gone is named without a link", () => {
    const part = themeView(input({ story })).article.split('class="wiki-tt-from">')[1]!.split("</p>")[0]!;
    // Only the tags gone: what stands between the words is in the markup, for a paragraph and for copied text.
    expect(part.replace(/<[^>]+>/g, "")).toBe("Kite mid · kite-gone no longer in the wiki");
    expect(part.match(/<a /g)).toHaveLength(1);
    expect(part).toContain('href="/wiki?relPath=sources%2Fkite-mid.mdx" data-relpath="sources/kite-mid.mdx"');
  });

  test("a theme without a story has nothing of it", () => {
    expect(themeView(input()).article).not.toContain("wiki-tt");
  });
});
