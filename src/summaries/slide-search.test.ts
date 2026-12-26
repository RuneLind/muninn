import { describe, expect, test } from "bun:test";
import type { SlideLine } from "./slide-text.ts";
import { buildSlideIndex, indexSlide, searchSlides, type IndexedVideo, type SlideAnswer, type SlideQuestion, type VideoFacts } from "./slide-search.ts";

const line = (text: string, height = 40, top = 100): SlideLine => [text, 100, top, 600, height];

/** A video of one slide for each entry; the slides stand at 10, 20, 30 … seconds. */
const video = (id: string, ...slides: (string | SlideLine[])[]): IndexedVideo => ({
  source: "youtube",
  id,
  slides: slides.map((lines, i) => indexSlide((i + 1) * 10, typeof lines === "string" ? [line(lines)] : lines)),
});

function search(videos: IndexedVideo[], question: Partial<SlideQuestion> | string, facts: Record<string, Partial<VideoFacts>> = {}): SlideAnswer {
  const asked = typeof question === "string" ? { q: question } : question;
  return searchSlides(buildSlideIndex(videos), { q: "", kind: "", category: "", n: 48, ...asked }, (v) => ({ category: null, date: null, ...facts[v.id] }));
}

/** Whether a search finds a slide with this one line on it. */
const finds = (q: string, text: string) => search([video("v", text)], q).slides === 1;
const ids = ({ hits }: SlideAnswer) => hits.map((hit) => hit.video.id);

describe("which words are the same", () => {
  test.each([
    ["harbour", "The HARBOUR crane"],
    ["HARBOUR", "the harbour crane"],
    ["creme brulee", "Crème brûlée"],
    ["crème", "Creme"],
    ["dont", "We don’t know"],
    ["don't", "We dont know"],
    ["layoff", "More layoffs"],
    ["lay", "More layoffs"],
    ["layoffs", "More layoffs"],
  ])("«%s» finds «%s»", (q, text) => expect(finds(q, text)).toBe(true));

  test.each([
    ["layoffs", "One layoff"],
    ["offs", "More layoffs"],
    ["la", "More layoffs"],
    ["harbour bridge", "The harbour crane"],
    ["???", "What???"],
  ])("«%s» does not find «%s»", (q, text) => expect(finds(q, text)).toBe(false));

  test("I, l, 1 and a bar inside a word are one letter, in the question and on the slide", () => {
    for (const [q, text] of [
      ["GoogleAI Studio", "GoogleAl Studio"],
      ["googleal", "GoogleAI"],
      ["iot", "lOT devices"],
      ["iot", "1OT devices"],
      ["API", "APl keys"],
      ["API", "AP| keys"],
      ["APl", "API keys"],
      ["inference", "1nference cost"],
      ["infer", "lnference cost"],
      ["mai1", "mail"],
    ] as const) {
      expect(finds(q, text), `${q} / ${text}`).toBe(true);
    }
  });

  test("a number stays a number", () => {
    for (const [q, text] of [["11", "Il"], ["11", "ll"], ["Il", "11"], ["1", "I"], ["I", "1"], ["1t", "it"], ["it", "$1T"], ["is", "1s"], ["110", "ll0"], ["II", "ll"]] as const) {
      expect(finds(q, text), `${q} / ${text}`).toBe(false);
    }
    expect(finds("11", "11")).toBe(true);
    expect(finds("I", "I")).toBe(true);
  });

  test("a bar between two words keeps both, and a word glued to a 1 is still found", () => {
    expect(finds("cranes", "ships|cranes")).toBe(true);
    expect(finds("ships", "ships|cranes")).toBe(true);
    expect(finds("40%", "ships|40%")).toBe(true);
    expect(finds("harbour", "1harbour")).toBe(true);
    expect(finds("bours", "har|bour")).toBe(false);
  });

  test("an exact word comes before one that only looks alike, however rare that is", () => {
    const videos = [video("alike", "OpenMlnd"), video("exact", "OpenMind"), ...["a", "b", "c", "d", "e", "f"].map((id) => video(id, "OpenMind", "OpenMind"))];
    expect(ids(search(videos, "openmind")).at(-1)).toBe("alike");
    // And only a little: larger text makes up for it.
    expect(ids(search([video("exact", "OpenMind"), video("alike", [line("OpenMlnd", 60)])], "openmind"))).toEqual(["alike", "exact"]);
  });
});

describe("amounts", () => {
  test.each([
    ["$1 trillion", "$1T a year"],
    ["$1T", "$1 trillion a year"],
    ["$1tn", "$1T a year"],
    ["$1T", "$1tn a year"],
    ["70 percent", "70% of ships"],
    ["70%", "70 percent of ships"],
    ["70%", "70 % of ships"],
    ["1,000", "1000 ships"],
    ["1000", "1,000 ships"],
    ["70", "70% of ships"],
    ["70", "$70 a day"],
    ["70", "70 billion ships"],
    ["$70", "$70 billion"],
    ["trillion", "$1 trillion"],
    ["1.5", "1.5x"],
  ])("«%s» finds «%s»", (q, text) => expect(finds(q, text)).toBe(true));

  test.each([
    ["70", "700 ships"],
    ["70", "170 ships"],
    ["70", "7.0 ships"],
    ["70%", "70 ships"],
    ["$70", "70 ships"],
    ["$70", "€70"],
    ["$1T", "$1B a year"],
    ["1,000", "1.000"],
    ["10,000", "1000"],
  ])("«%s» does not find «%s»", (q, text) => expect(finds(q, text)).toBe(false));
});

describe("one letter", () => {
  test("counts beside its neighbour in the question, and nowhere else", () => {
    expect(finds("vitamin D", "Take vitamin D daily")).toBe(true);
    expect(finds("vitamin D", "Vitamin C, plan D")).toBe(false);
    expect(finds("phase 3", "Phase 3 begins")).toBe(true);
    expect(finds("phase 3", "Phase 2, 3 ships")).toBe(false);
  });
  test("alone it is a whole word", () => {
    expect(finds("d", "Plan D")).toBe(true);
    expect(finds("d", "Dry dock")).toBe(false);
    expect(search([video("v", "Plan D")], "d").hits[0]).toMatchObject({ line: "Plan D", marks: [[expect.any(Number), 100, expect.any(Number), 40]] });
  });
  test("it is marked only where it counts", () => {
    const [hit] = search([video("v", [line("Plan D", 40, 10), line("Vitamin D", 40, 200)])], "vitamin d").hits;
    expect(hit!.marks.map(([, top]) => top)).toEqual([200]);
  });
});

describe("the order", () => {
  test("words in a row, then on one line, then spread", () => {
    const videos = [
      video("a-spread", [line("red"), line("crane")]),
      video("b-line", "crane in red"),
      video("c-row", "a red crane"),
    ];
    expect(ids(search(videos, "red crane"))).toEqual(["c-row", "b-line", "a-spread"]);
  });

  test("an amount with a written unit is one place in a row", () => {
    const videos = [video("line", "ships for $1 trillion", "x"), video("row", "$1 trillion ships", "x")];
    expect(ids(search(videos, "$1T ships"))).toEqual(["row", "line"]);
  });

  test("a whole word before a beginning, large text before small, a recorded screen a little later", () => {
    expect(ids(search([video("begin", "cranes"), video("whole", "crane")], "crane"))).toEqual(["whole", "begin"]);
    expect(ids(search([video("small", [line("crane", 20)]), video("large", [line("crane", 60)])], "crane"))).toEqual(["large", "small"]);
    const screen = Array.from({ length: 40 }, (_, i) => line(i ? `row ${i}` : "crane", i ? 10 : 40));
    expect(ids(search([video("screen", screen), video("slide", "crane")], "crane"))).toEqual(["slide", "screen"]);
  });

  test("a rare word is worth more than a common one", () => {
    const common = ["a", "b", "c", "d"].map((id) => video(id, "crane"));
    const videos = [...common, video("big-common", [line("crane", 60), line("winch", 30)]), video("big-rare", [line("crane", 30), line("winch", 60)])];
    expect(ids(search(videos, "crane winch"))).toEqual(["big-rare", "big-common"]);
  });

  test("equals: the newest video, and in it the first slide", () => {
    const answer = search([video("a-old", "crane"), video("b-new", "crane", "crane")], "crane", { "a-old": { date: "2026-01-01" }, "b-new": { date: "2026-02-01" } });
    expect(answer.hits.map((h) => [h.video.id, h.second])).toEqual([["b-new", 10], ["a-old", 10]]);
  });
});

describe("the answer", () => {
  test("one card for a video: its best slide, and how many more match", () => {
    const answer = search([video("v", "crane", [line("crane", 80)], "ship", "crane"), video("w", "a crane")], "crane");
    expect(answer).toMatchObject({ slides: 4, videos: 2 });
    expect(answer.hits.map((h) => [h.video.id, h.second, h.more])).toEqual([["v", 20, 2], ["w", 10, 0]]);
  });

  test("at most n cards, and all are counted", () => {
    const answer = search(["a", "b", "c"].map((id) => video(id, "crane")), { q: "crane", n: 2 });
    expect(answer.hits).toHaveLength(2);
    expect(answer.videos).toBe(3);
  });

  test("the line that answers has most of the words, and is cut around them", () => {
    const lines = [line("crane", 90), line("a crane in the harbour")];
    expect(search([video("v", lines)], "harbour crane").hits[0]!.line).toBe("a crane in the harbour");
    const long = `${"word ".repeat(30)}and then the crane ${"tail ".repeat(20)}`;
    const said = search([video("v", long)], "crane").hits[0]!.line;
    expect(said).toMatch(/^…word .*crane.*tail…$/);
    expect(said.length).toBeLessThanOrEqual(90);
    expect(search([video("v", `crane ${"tail ".repeat(30)}`)], "crane").hits[0]!.line).toMatch(/^crane .*tail…$/);
  });

  test("kinds are counted in the chosen category, categories in the chosen kind", () => {
    const code = [line("const crane = 1;"), line("import crane;"), line("return crane;"), line("npm install crane")];
    const videos = [video("a", "crane", code), video("b", "crane"), video("c", "crane")];
    const facts = { a: { category: "ai" }, b: { category: "ships" } };
    expect(search(videos, "crane", facts)).toMatchObject({ slides: 4, kinds: { little: 3, code: 1 }, categories: { ai: 2, ships: 1 } });
    const ofAi = search(videos, { q: "crane", category: "ai" }, facts);
    expect(ofAi).toMatchObject({ slides: 2, videos: 1, kinds: { little: 1, code: 1 }, categories: { ai: 2, ships: 1 } });
    const ofCode = search(videos, { q: "crane", kind: "code" }, facts);
    expect(ofCode).toMatchObject({ slides: 1, videos: 1, kinds: { little: 3, code: 1 }, categories: { ai: 1 } });
    expect(ofCode.hits[0]!.second).toBe(20);
  });

  test("without words: the newest videos, the best slide of each", () => {
    const figures = [line("Ships 2021"), line("40% more"), line("55% more"), line("70% more"), line("85% more")];
    const code = Array.from({ length: 8 }, (_, i) => line(`const crane${i} = lift(${i});`, 12));
    const videos = [video("old", "crane"), video("new", "crane", figures, code), video("undated", "crane"), video("silent", [])];
    const answer = search(videos, "  ", { old: { date: "2026-01-01" }, new: { date: "2026-02-01" } });
    expect(answer.hits.map((h) => [h.video.id, h.second, h.line, h.marks])).toEqual([["new", 20, "", []], ["old", 10, "", []], ["undated", 10, "", []]]);
  });
});

describe("where the words stand on the picture", () => {
  const marks = (text: string, q: string) => search([video("v", [[text, 100, 200, 600, 40]])], q).hits[0]!.marks;

  test("a word's box is its share of the line, by the width of its letters", () => {
    expect(marks("aaaa crane", "crane")).toEqual([[400, 200, 300, 40]]);
    expect(marks("MM na", "na")).toEqual([[482, 200, 218, 40]]);
  });
  test("accents and apostrophes before a word do not move its box", () => {
    expect(marks("Café élan vital", "elan")).toEqual([[315, 200, 179, 40]]);
    expect(marks("aaa'a crane", "crane")).toEqual(marks("aaa.a crane", "crane"));
  });
  test("neighbours share one box, words apart have one each", () => {
    expect(marks("red crane here", "red crane")).toHaveLength(1);
    expect(marks("red big crane", "red crane")).toHaveLength(2);
  });
  test("a written unit asked for alone is marked alone", () => {
    const [[left, , width]] = marks("$1 trillion", "trillion") as [[number, number, number, number]];
    expect(left).toBeGreaterThan(200);
    expect(left + width).toBe(700);
  });
});
