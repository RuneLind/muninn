import { describe, expect, test } from "bun:test";
import type { ShownClaim, ShownMark, ShownPlace } from "../../../answer-sources/shown.ts";
import { cardOfClaim, forbidsFrame, markName, panelAnswer, uncheckedLine } from "./source-panel-model.ts";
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
    expect([got.pages, got.past, got.skipped, got.without]).toEqual([2, false, 1, [{ index: 6, text: "g" }]]);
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

test.each<[string, number, number[], string, string]>([
  ["3 claims, one skipped", 3, [1], "1 påstand ble ikke sjekket. Den har ikke noe merke.", "1 claim was not checked. It has no mark."],
  ["13 claims, two skipped", 13, [0, 12], "2 påstander ble ikke sjekket. De har ikke noe merke.", "2 claims were not checked. They have no mark."],
  ["13 claims, none skipped", 13, [], "", ""],
  ["15 claims, none of the first 13 skipped", 15, [], "Bare de 13 første påstandene er sjekket. Resten er ikke sjekket.", "Only the first 13 claims are checked. The rest are not checked."],
  ["15 claims, one of the first 13 skipped", 15, [4], "Bare 12 av de 13 første påstandene er sjekket. Resten er ikke sjekket.", "Only 12 of the first 13 claims are checked. The rest are not checked."],
  ["15 claims, 12 of the first 13 skipped", 15, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "Bare 1 av de 13 første påstandene er sjekket. Resten er ikke sjekket.", "Only 1 of the first 13 claims is checked. The rest are not checked."],
])("what is said of the claims that were not checked: %s", (_, count, skipped, nb, en) => {
  const marks = Array.from({ length: count }, (_x, i): ShownMark => ({ mark: i >= 13 || skipped.includes(i) ? "unchecked" : "none" }));
  const answer = panelAnswer(marks, marks.map((_m, i) => ({ text: `claim ${i + 1}` })));
  expect([uncheckedLine(PANEL_TEXTS.nb, answer), uncheckedLine(PANEL_TEXTS.en, answer)]).toEqual([nb, en]);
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
    ["Kilde 3: siden Loans, avsnittet Late fees", "Kilde 3: siden Loans", "Kilde 3: siden Loans, avsnittet Late fees, sier bare en del av dette", "Passer ikke med siden Loans, avsnittet Late fees", "Fant ingen kilde til dette", ""],
    ["Source 3: the page Loans, section Late fees", "Source 3: the page Loans", "Source 3: the page Loans, section Late fees, says only a part of this", "Does not match the page Loans, section Late fees", "Found no source for this", ""],
  ]);
});

test("only headers that keep our own page out of the frame forbid it", () => {
  const own = new URL("https://chat.example.invalid/chat?bot=a");
  const forbids = (xfo: string | null, csp: string | null) => {
    const headers = new Headers();
    if (xfo !== null) headers.set("X-Frame-Options", xfo);
    if (csp !== null) headers.set("Content-Security-Policy", csp);
    return forbidsFrame(headers, own);
  };
  for (const [xfo, csp, is] of [
    [null, null, false], ["DENY", null, true], ["deny", null, true], ["SAMEORIGIN, DENY", null, true], ["SAMEORIGIN", null, false], ["ALLOW-FROM https://x.example.invalid", null, false],
    [null, "default-src 'none'", false], [null, "frame-ancestors 'none'", true], [null, "default-src 'self'; Frame-Ancestors 'none'", true], [null, "frame-ancestors", true],
    [null, "frame-ancestors https://portal.example.invalid", true], [null, "frame-ancestors https://*.other.invalid https:evil", true],
    [null, "frame-ancestors 'self'", false], [null, "frame-ancestors *", false], [null, "frame-ancestors https:", false],
    [null, "frame-ancestors https://portal.example.invalid https://chat.example.invalid:443/", false], [null, "frame-ancestors *.example.invalid", false],
    // Every list has to let us in, and with one the older header is not read.
    [null, "frame-ancestors 'self', frame-ancestors 'none'", true], ["DENY", "frame-ancestors 'self'", false],
  ] as const) expect([xfo, csp, forbids(xfo, csp)]).toEqual([xfo, csp, is]);
});
