import { describe, expect, test } from "bun:test";
import type { OpenNotes } from "../../../wiki/open-notes.ts";
import type { QuizOverviewNext } from "../../../wiki/quiz/overview.ts";
import type { WikiListing } from "./wiki-filter.ts";
import { newsDays, newsHtml, NOTE_PAGES, notesHtml, quizCounts, quizHtml } from "./wiki-start-side-model.ts";

const TODAY = "2026-12-25";
const page = (title: string, created?: string, updated?: string, more: Partial<WikiListing> = {}) =>
  ({ title, relPath: `concepts/${title}.md`, created, updated, backlinkCount: 0, ...more }) as WikiListing;
const href = (rel: string) => `/wiki?relPath=${encodeURIComponent(rel)}`;
const names = (pages: WikiListing[]) => newsDays(pages, TODAY).map((d) => [d.day, d.added.map((p) => p.title), d.changed.map((p) => p.title)]);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("what is new", () => {
  test("the same day in both is new, else changed; one line for each day, newest first", () => {
    expect(names([page("Rye", "2026-12-01", "2026-12-20"), page("Oat", "2026-12-20", "2026-12-20"), page("Bun", "2026-12-24", "2026-12-24T08:00:00Z")])).toEqual([
      ["2026-12-24", ["Bun"], []],
      ["2026-12-20", ["Oat"], ["Rye"]],
    ]);
  });

  test("one date is enough: created alone is new, updated alone is changed", () => {
    expect(names([page("Rye", "2026-12-01"), page("Oat", undefined, "2026-12-02")])).toEqual([["2026-12-02", [], ["Oat"]], ["2026-12-01", ["Rye"], []]]);
  });

  test("left out: no date, no real date, a day that has not come, a retired page", () => {
    expect(names([page("A"), page("B", "soon", ""), page("C", "2026-12-26", "2026-12-26"), page("E", TODAY, TODAY, { culled: true }), page("F", TODAY, TODAY)])).toEqual([[TODAY, ["F"], []]]);
  });

  test("an .html page is left out: both its dates are its file's; a page of its type with its own dates stands", () => {
    expect(names([page("Rye", TODAY, TODAY, { type: "explainer", relPath: "blogs/Rye.html" }), page("Oat", TODAY, TODAY, { type: "explainer" })])).toEqual([[TODAY, ["Oat"], []]]);
    expect(names([page("Bun", TODAY, TODAY, { relPath: "about.html/Bun.md" })])).toEqual([[TODAY, ["Bun"], []]]);
  });

  test("the wiki's own index and log pages are left out in every folder, as under «Bookkeeping» in the page list", () => {
    const own = ["index.md", "log.md", "bread/index.mdx", "bread/log.md"].map((relPath) => page(relPath, TODAY, TODAY, { relPath }));
    expect(names([...own, page("Catalogue", TODAY, TODAY, { relPath: "catalogue.md" })])).toEqual([[TODAY, ["Catalogue"], []]]);
  });

  test("a day that has not come counts as not there: the page stands on its other date", () => {
    expect(names([page("Rye", "2026-12-20", "2027-01-01"), page("Oat", "2026-12-26", "2026-12-19")])).toEqual([["2026-12-20", ["Rye"], []], ["2026-12-19", [], ["Oat"]]]);
  });

  test("a day the calendar does not have counts as not there: no line of its own, and the page stands on its other date", () => {
    expect(names([page("A", "2026-11-31"), page("B", "2025-99-99", "2025-99-99"), page("C", "2026-12-01", "2026-12-32"), page("D", "2026-11-31", "2026-12-02")])).toEqual([
      ["2026-12-02", [], ["D"]],
      ["2026-12-01", ["C"], []],
    ]);
  });

  test("the page list on its way, or not to be had, is said in the wiki's language", () => {
    expect(text(newsHtml("loading", TODAY, "no", href))).toBe("Nytt i wikien Henter det som er nytt …");
    expect(text(newsHtml("failed", TODAY, "no", href))).toBe("Nytt i wikien Det som er nytt kunne ikke hentes nå.");
    expect(text(newsHtml("loading", TODAY, "en", href))).toBe("What&#39;s new Fetching what is new …");
    expect(text(newsHtml("failed", TODAY, "en", href))).toBe("What&#39;s new What is new could not be fetched right now.");
  });

  test("five days at most, and the pages most linked to first", () => {
    const week = [1, 2, 3, 4, 5, 6].map((d) => page(`P${d}`, `2026-12-0${d}`));
    expect(newsDays(week, TODAY).map((d) => d.day.slice(-1))).toEqual(["6", "5", "4", "3", "2"]);
    expect(names([page("A", TODAY), page("Z", TODAY, TODAY, { backlinkCount: 3 }), page("B", TODAY)])).toEqual([[TODAY, ["Z", "A", "B"], []]]);
    // Equally many links: by title, whatever order the list has them in.
    expect(names([page("C", TODAY), page("A", TODAY), page("B", TODAY)])).toEqual([[TODAY, ["A", "B", "C"], []]]);
  });

  test("three names and how many more, in the wiki's language, with the day and the year when it is another", () => {
    const many = Array.from({ length: 43 }, (_, i) => page(`P${String(i).padStart(2, "0")}`, "2026-01-01", "2026-12-13"));
    expect(text(newsHtml([...many, page("Ny", "2026-12-14")], TODAY, "no", href))).toBe("Nytt i wikien 14. desember Ny side: Ny 13. desember Oppdatert: P00 , P01 , P02 og 40 til");
    expect(text(newsHtml(many.slice(0, 4), TODAY, "en", href))).toBe("What&#39;s new 13 December Updated: P00 , P01 , P02 and 1 more");
    expect(text(newsHtml(many.slice(0, 3), "2027-01-02", "en", href))).toBe("What&#39;s new 13 December 2026 Updated: P00 , P01 , P02");
  });

  test("nothing new: the same words on an empty wiki and on one whose only dates are a file's, a coming one and one that is none", () => {
    const dated = [page("Kurs", TODAY, TODAY, { relPath: "concepts/Kurs.html" }), page("Jul", "2099-01-01"), page("Feil", "2026-02-30")];
    for (const pages of [[], dated]) {
      expect(text(newsHtml(pages, TODAY, "no", href))).toBe("Nytt i wikien Ingenting nytt å vise.");
      expect(text(newsHtml(pages, TODAY, "en", href))).toBe("What&#39;s new Nothing new to show.");
    }
  });

  test("a name is a link, and a title is text", () => {
    const html = newsHtml([page("<b>Rye & oat", TODAY)], TODAY, "en", href);
    expect(html).toContain('<a href="/wiki?relPath=concepts%2F%3Cb%3ERye%20%26%20oat.md" data-relpath="concepts/&lt;b&gt;Rye &amp; oat.md">&lt;b&gt;Rye &amp; oat</a>');
  });
});

describe("the notes", () => {
  const notes = (n: number): OpenNotes => ({ notes: n + 1, pages: Array.from({ length: n }, (_, i) => ({ relPath: `p${i}.md`, title: `P${i}`, topics: i === 0 ? ["The <heat>", "Salt"] : ["Yeast"] })) });

  test("how many on how many pages, five pages, and a button for the rest", () => {
    const few = notesHtml("Not settled", notes(7), false, "en", href);
    expect(text(few)).toStartWith("Not settled 8 notes on 7 pages. P0 2 notes The &lt;heat&gt; Salt P1 1 note Yeast");
    expect(few.match(/data-relpath/g)).toHaveLength(NOTE_PAGES);
    expect(few).toContain('aria-expanded="false">Show 2 more pages</button>');
    const all = notesHtml("Not settled", notes(7), true, "no", href);
    expect(all.match(/data-relpath/g)).toHaveLength(7);
    expect(all).toContain('aria-expanded="true">Vis færre</button>');
    expect(notesHtml("Not settled", notes(5), false, "en", href)).not.toContain("<button");
    // The button is before the pages it shows, so they are what Tab reaches next.
    expect(all.split("<button")[0]!.match(/data-relpath/g)).toHaveLength(NOTE_PAGES);
  });

  test("the heading begins with a capital letter, and stands as it is when it begins with a sign or a number", () => {
    const heading = (words: string) => /<h2>(.*?)<\/h2>/.exec(notesHtml(words, "loading", false, "no", href))![1];
    expect(["ikke avklart med Bakeren", "åpent spørsmål", "Not settled", "(ikke avklart)", "2 svar mangler"].map(heading)).toEqual(["Ikke avklart med Bakeren", "Åpent spørsmål", "Not settled", "(ikke avklart)", "2 svar mangler"]);
  });

  test("none, not here yet, and not to be had", () => {
    expect(text(notesHtml("H", { notes: 0, pages: [] }, false, "no", href))).toBe("H Ingen merknader venter.");
    expect(text(notesHtml("H", "loading", false, "no", href))).toBe("H Henter merknadene …");
    expect(text(notesHtml("H", "failed", false, "en", href))).toBe("H The notes could not be fetched right now.");
  });
});

/** What an answer that comes after the panel was shown stands in: the same room for every answer. */
const room = (html: string) => /^<h2>[^<]*<\/h2><(p|details) data-side-room/.test(html);

describe("an answer that comes late", () => {
  const one: OpenNotes = { notes: 2, pages: [{ relPath: "p.md", title: "P", topics: ["Yeast", "Salt"] }] };
  const none: OpenNotes = { notes: 0, pages: [] };

  test("the notes stand in the loading line's room, folded under how many there are", () => {
    for (const answer of [one, none, "failed", "loading"] as const) expect({ answer, room: room(notesHtml("H", answer, false, "en", href, true)) }).toEqual({ answer, room: true });
    expect(notesHtml("H", one, false, "en", href, true)).toContain("<summary>2 notes on 1 page.</summary><ul");
    expect(room(notesHtml("H", one, false, "en", href))).toBe(false);
  });

  test("the quiz stands in the loading line's room with its link, also when nothing waits", () => {
    for (const answer of [{ waiting: 1, picks: 2 }, { waiting: 0, picks: 0 }, "failed", "loading"] as const) {
      const html = quizHtml(answer, "/q", "no", true);
      expect({ answer, room: room(html), link: html.endsWith('<p><a href="/q" data-quiz-open="overview">Åpne oversikten</a></p>') }).toEqual({ answer, room: true, link: true });
    }
    expect(text(quizHtml({ waiting: 0, picks: 0 }, "/q", "no", true))).toBe("Quiz Ingen svar venter på fag. Åpne oversikten");
    expect(text(quizHtml("loading", "/q", "en"))).toBe("Quiz Fetching the numbers … Open the overview");
  });
});

describe("the quiz", () => {
  test("`waiting` is one number, `no-pick` and `one-pick` the other, and no other word counts", () => {
    const counted: Record<QuizOverviewNext, [number, number]> = {
      waiting: [1, 0], "no-pick": [0, 1], "one-pick": [0, 1],
      objection: [0, 0], ready: [0, 0], confirmed: [0, 0], split: [0, 0], "key-ready": [0, 0], unruled: [0, 0],
    };
    for (const [next, [waiting, picks]] of Object.entries(counted) as [QuizOverviewNext, [number, number]][]) expect({ next, ...quizCounts([{ next }]) }).toEqual({ next, waiting, picks });
  });

  test("a number that is 0 is left out, and all of it when both are", () => {
    expect(text(quizHtml({ waiting: 2, picks: 1 }, "/q", "no"))).toBe("Quiz 2 svar venter på at fag bekrefter dem. 1 spørsmål trenger at fag velger svaret. Åpne oversikten");
    expect(text(quizHtml({ waiting: 1, picks: 0 }, "/q", "en"))).toBe("Quiz 1 answer waits for the experts to confirm it. Open the overview");
    expect(quizHtml({ waiting: 0, picks: 3 }, "/q", "no")).not.toContain("venter");
    expect(quizHtml({ waiting: 0, picks: 0 }, "/q", "no")).toBe("");
    expect(text(quizHtml("failed", "/q", "no"))).toContain("Tallene kunne ikke hentes nå.");
  });
});
