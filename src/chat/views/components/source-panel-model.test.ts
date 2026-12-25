import { describe, expect, test } from "bun:test";
import type { ShownClaim, ShownMark, ShownPlace } from "../../../answer-sources/shown.ts";
import { cardOfClaim, markName, panelAnswer } from "./source-panel-model.ts";
import { PANEL_TEXTS } from "./source-panel-texts.ts";

const at = (sentence: string, more: Partial<ShownPlace> = {}): ShownPlace =>
  ({ wiki: "library", relPath: "Loans.md", title: "Loans", heading: "Late fees", missing: [], around: { before: "", sentence, after: "", moreBefore: false, moreAfter: false }, ...more });

describe("panelAnswer", () => {
  const marks: ShownMark[] = [{ mark: "opens" }, { mark: "red" }, { mark: "full", no: 1 }, { mark: "half", no: 2 }, { mark: "red" }, { mark: "half", no: 1 }, { mark: "none" }, { mark: "unchecked" }];
  const wide = { before: "Before it. ", sentence: "One.", after: " After it.", moreBefore: true, moreAfter: false };
  const claims: ShownClaim[] = [
    { text: "a" }, { text: "b", place: at("Red.") }, { text: "c", place: at("One.") }, { text: "d", place: at("Two.", { relPath: "Rooms.md" }) },
    { text: "e", place: at("Red.") }, { text: "f", place: at("One.", { missing: ["card"], around: wide }) }, { text: "g" }, { text: "h" },
  ];
  const got = panelAnswer(marks, claims);

  test("one card for each sentence, the red ones by themselves", () => {
    expect(got.reds.map((c) => c.claims.map((x) => x.text))).toEqual([["b", "e"]]);
    expect(got.sources.map((c) => [c.no, c.kind, c.claims.map((x) => x.text)])).toEqual([[1, "half", ["c", "f"]], [2, "half", ["d"]]]);
    expect([got.pages, got.unchecked, got.without]).toEqual([2, true, [{ index: 6, text: "g" }]]);
  });
  test("a shared card shows as much of the page as any of its claims needs", () => {
    expect(got.sources[0]!.place.around).toEqual(wide);
  });
  test("the same words in two places are two cards, red ones too", () => {
    const twice = (mark: "red" | "full") => panelAnswer([{ mark, ...(mark === "full" ? { no: 1 } : {}) }, { mark, ...(mark === "full" ? { no: 2 } : {}) }, { mark, ...(mark === "full" ? { no: 1 } : {}) }], [
      { text: "a", place: at("One.") }, { text: "b", place: at("One.", { nth: 1 }) }, { text: "c", place: at("One.", { nth: 0 }) },
    ]);
    expect(twice("red").reds.map((c) => c.claims.map((x) => x.text))).toEqual([["a", "c"], ["b"]]);
    expect(twice("full").sources.map((c) => c.claims.map((x) => x.text))).toEqual([["a", "c"], ["b"]]);
  });
  test("a mark opens the card of its own claim", () => {
    expect(marks.map((_, i) => cardOfClaim(got, i)?.place.around.sentence ?? "")).toEqual(["", "Red.", "One.", "Two.", "Red.", "One.", "", ""]);
  });
});

test("the name of a mark's button, in both languages", () => {
  const claim = { text: "a", place: at("One.") };
  const names = (["nb", "en"] as const).map((lang) => [
    markName(PANEL_TEXTS[lang], { mark: "full", no: 3 }, claim),
    markName(PANEL_TEXTS[lang], { mark: "full", no: 3 }, { text: "a", place: at("One.", { heading: "" }) }),
    markName(PANEL_TEXTS[lang], { mark: "half", no: 3 }, claim),
    markName(PANEL_TEXTS[lang], { mark: "red" }, claim),
    markName(PANEL_TEXTS[lang], { mark: "none" }, { text: "a" }),
    markName(PANEL_TEXTS[lang], { mark: "opens" }, { text: "a" }),
  ]);
  expect(names).toEqual([
    ["Kilde 3: siden Loans, avsnittet Late fees", "Kilde 3: siden Loans", "Kilde 3: siden Loans, avsnittet Late fees, sier bare en del av dette", "Passer ikke med siden Loans, avsnittet Late fees", "Ingen kilde til dette", ""],
    ["Source 3: the page Loans, section Late fees", "Source 3: the page Loans", "Source 3: the page Loans, section Late fees, says only a part of this", "Does not match the page Loans, section Late fees", "No source for this", ""],
  ]);
});

test("a heading that stands more than once is named with its chapter", () => {
  const name = (more: Partial<ShownPlace>) => markName(PANEL_TEXTS.en, { mark: "red" }, { text: "a", place: at("One.", more) });
  expect(name({ chapter: "Films" })).toBe("Does not match the page Loans, section Films › Late fees");
  expect(name({ heading: "Loans", chapter: "Films" })).toBe("Does not match the page Loans, section Films › Loans");
});
