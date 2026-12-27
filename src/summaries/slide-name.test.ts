import { describe, expect, test } from "bun:test";
import { commonWords, slideName, wordsOf } from "./slide-name.ts";
import { buildSlideIndex, indexSlide } from "./slide-search.ts";
import type { SlideLine } from "./slide-text.ts";

const WORDS = wordsOf(
  "Loading the harbour crane at night. How a crane works, how high it lifts and which ropes it needs. Winch and wind tables. Captain's log. Open file view search. GPUs in ports. Seven plans for busy quays. com",
);
const known = (word: string) => WORDS.has(word);
/** Text, top and height; the rest is as wide as it needs to be. */
const line = (text: string, top: number, height: number, left = 100): SlideLine => [text, left, top, text.length * height * 0.3, height];
const body = [500, 550, 600, 650, 700].map((top) => line("ropes and winches", top, 20));
/** The name of a slide with this as its large text at the top, above small text. */
const headline = (text: string) => slideName([line(text, 100, 50), ...body], known);

describe("a line that reads as a headline", () => {
  test.each([
    "Loading the harbour crane",
    "How high it lifts?",
    "“Loading the crane”",
    "7 plans for busy ports",
    "GPUs in ports",
    "Captain's log at night",
    "«Loading the crane»",
    "Captain’s log at night",
    "A crane works",
    "Harbour’s crane at night",
    "Open the crane at night",
  ])("%s", (text) => expect(headline(text)).toBe(text));

  test("a heading's sign from a file is not part of the name", () => expect(headline("## Loading the crane")).toBe("Loading the crane"));
});

describe("a line that does not", () => {
  test.each([
    ["one word", "Loading"],
    ["fourteen words", "Loading a crane a crane a crane a crane a crane a crane works"],
    ["six letters", "How log"],
    ["hardly any letters", "Loading crane 12 45 78 90 11 22 33"],
    ["a small first letter", "loading the harbour crane"],
    ["a list's number", "3. Loading the crane"],
    ["a shell prompt", "$ Loading the crane"],
    ["a speaker's name", "Captain: Loading the crane"],
    ["code", "Loading(crane) = {works}"],
    ["an address", "Loading crane.com works"],
    ["a time", "Loading the crane 12:45"],
    ["more to come", "Loading the crane,"],
    ["a last word that leads on", "Loading the crane and"],
    ["one quotation mark", "“Loading the crane"],
    ["quotation marks of two kinds", "«Loading the crane'"],
    ["one bracket", "Loading (the crane"],
    ["capitals run into small letters", "LOading the crane"],
    ["an icon read as a sign", "Loading + crane works"],
    ["a heading's sign from a file inside it", "Loading ## Crane works"],
    ["a window's menu", "File View Search crane"],
    ["only words of a menu", "Open File"],
    ["a word nobody says", "Loading the harbuor crane"],
    ["loose letters", "Loading crane x y"],
    ["only short words but one", "Is it a crane"],
  ])("%s", (_, text) => expect(headline(text)).toBe(""));
});

describe("which line", () => {
  test("the largest near the top, not the text below and not one in the lower half", () => {
    expect(slideName([line("Winch and wind", 60, 28), line("Loading the crane", 200, 60), ...body], known)).toBe("Loading the crane");
    expect(slideName([line("Loading the crane", 470, 60), ...body], known)).toBe("");
    expect(slideName([line("Loading the crane", 450, 60), ...body.map(([t, l, top, w, h]): SlideLine => [t, l, top + 60, w, h])], known)).toBe("Loading the crane");
  });

  test("text no larger than the rest is no headline, but on a slide with a few lines size is enough", () => {
    expect(slideName([line("Loading the crane", 100, 24), ...body], known)).toBe("");
    expect(slideName([line("Loading the crane", 100, 27), ...body], known)).toBe("Loading the crane");
    expect(slideName([line("Loading the crane", 100, 34)], known)).toBe("Loading the crane");
    expect(slideName([line("Loading the crane", 100, 33)], known)).toBe("");
  });

  test("a large line that does not read well gives way to the next", () => {
    expect(slideName([line("12:45", 40, 50), line("Loading the crane", 200, 45), ...body], known)).toBe("Loading the crane");
  });

  test("it goes on over the lines right below, at the same edge or around the same middle, three at most", () => {
    const lines = (left: number) => [line("Loading the", 100, 50), line("harbour crane at night", 160, 50, left), ...body];
    expect(slideName(lines(100), known)).toBe("Loading the harbour crane at night");
    expect(slideName([["Loading the", 400, 100, 200, 50], ["harbour crane at night", 300, 160, 400, 50], ...body], known)).toBe("Loading the harbour crane at night");
    const four = ["Loading a", "harbour crane", "at night", "in ports"].map((text, i) => line(text, 60 + i * 60, 50));
    expect(slideName([...four, ...body], known)).toBe("");
  });

  test("a headline that goes on where it cannot be followed is no name, unless it ends in a full stop", () => {
    const beside = line("harbour at night", 160, 50, 250);
    expect(slideName([line("Loading the crane", 100, 50), beside, ...body], known)).toBe("");
    expect(slideName([line("Loading the crane.", 100, 50), beside, ...body], known)).toBe("Loading the crane.");
  });

  test("no longer than a hundred characters", () => {
    const long = (n: number) => `${"Loading".padEnd(n - 12, "g")} the harbour`;
    const any = () => true;
    expect(slideName([line(long(100), 100, 50)], any)).toHaveLength(100);
    expect(slideName([line(long(101), 100, 50)], any)).toBe("");
  });

  test("an accent is not another word", () => {
    expect(slideName([line("Loading the Cafés", 100, 50)], (word) => ["loading", "the", "cafes"].includes(word))).toBe("Loading the Cafés");
  });

  test("a slide without text has none", () => expect(slideName([], known)).toBe(""));
});

test("a word is common from the fourth video on, however many slides one video has it on", () => {
  const slides = (...texts: string[]) => texts.map((text, i) => indexSlide(i, [line(text, 100, 50)]));
  const video = (i: number, ...texts: string[]) => ({ source: "youtube" as const, id: `video${i}`, slides: slides(...texts) });
  const index = buildSlideIndex([video(1, "crane winch's Café", "winch", "winch", "winch", "winch"), video(2, "crane quay Café"), video(3, "crane quay Café"), video(4, "Crane quay Café")]);
  const words = commonWords(index);
  expect(["crane", "cafe", "quay", "winch"].map((word) => words.has(word))).toEqual([true, true, false, false]);
  expect(commonWords(index)).toBe(words);
});

describe("a word is looked up as the index has it", () => {
  const named = (text: string, onSlides = text) => {
    const video = (i: number) => ({ source: "youtube" as const, id: `video${i}`, slides: [indexSlide(1, [line(onSlides, 100, 50)])] });
    const words = commonWords(buildSlideIndex([1, 2, 3, 4].map(video)));
    return slideName([line(text, 100, 50)], (word) => words.has(word));
  };
  test.each(["Grønn harbour crane", "Straße with a crane", "Harbour crane™", "The captain‘s crane", "Captain´s crane", "Re\u0301sume with a crane"])("%s", (text) => expect(named(text)).toBe(text));
  test("the part before an apostrophe is enough", () => expect(named("Grønn’s harbour crane", "Grønn harbour crane")).toBe("Grønn’s harbour crane"));
  test("«på» leads on", () => expect(named("Harbour crane på")).toBe(""));
});
