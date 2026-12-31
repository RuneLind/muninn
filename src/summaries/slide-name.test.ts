import { describe, expect, test } from "bun:test";
import { commonOn, describedName, slideName, wordsOf } from "./slide-name.ts";
import { buildSlideIndex, indexSlide } from "./slide-search.ts";
import type { SlideLine } from "./slide-text.ts";

const WORDS = wordsOf(
  "Loading the harbour crane at night. How a crane works, how high it lifts and which ropes it needs. Winch and wind tables. Captain's log. Open file view search. GPUs in ports. Seven plans for busy quays, per crane. Is that com md x. What I load as I work. Hva skjer i havnen i dag",
);
const known = (word: string) => WORDS.has(word);
/** Text, top and height; the rest is as wide as it needs to be. */
const line = (text: string, top: number, height: number, left = 100): SlideLine => [text, left, top, text.length * height * 0.3, height];
const body = [500, 550, 600, 650, 700].map((top) => line("ropes and winches", top, 20));
/** The name of a slide with this as its large text at the top, above small text. */
const headline = (text: string) => slideName([line(text, 100, 50), ...body], known);
/** A slide of so many lines in one size. With five or fewer the upper one is its headline. */
const inOneSize = (lines: number) => [line("Loading the crane", 100, 34), ...Array.from({ length: lines - 1 }, (_, i) => line("ropes and winches", 500 + i * 60, 34))];

describe("a description as a name", () => {
  test.each([
    ["ropes used by each crane", "Ropes used by each crane"],
    ["today's cranes — and winches", "Today's cranes — and winches"],
    ["ørnen's harbour", "Ørnen's harbour"],
    ["iPhone in the crane", "iPhone in the crane"],
    ["crane.ts with its loop", "crane.ts with its loop"],
    ["load_crane and its test", "load_crane and its test"],
    ["$40 for each crane", "$40 for each crane"],
    ["before/after cranes", "Before/after cranes"],
    ["crane-2 at night", "crane-2 at night"],
    ["crane(rope) and its test", "crane(rope) and its test"],
    ["cranes", "Cranes"],
    ["", ""],
  ])("%p is %p", (about, name) => expect(describedName(about)).toBe(name));

  test("a long one is cut after a word, within a hundred characters", () => {
    const long = (n: number) => `Crane ${"x".repeat(n - 6)}`;
    expect(describedName(long(100))).toBe(long(100));
    expect(describedName(`${long(99)} winch`)).toBe(`${long(99)}…`);
    expect(describedName(`${long(98)} winch`)).toBe(`${long(98)}…`);
    expect(describedName(`${long(97)}, winch`)).toBe(`${long(97)}…`);
    expect(describedName("X".repeat(120))).toBe(`${"X".repeat(99)}…`);
    // A name of one word says nothing, so a long word near the start is cut itself, and never inside a sign.
    expect(describedName(`Crane ${"x".repeat(43)} ${"y".repeat(80)}`)).toBe(`Crane ${"x".repeat(43)} ${"y".repeat(49)}…`);
    expect(describedName(`Crane ${"x".repeat(44)} ${"y".repeat(80)}`)).toBe(`Crane ${"x".repeat(44)}…`);
    expect(describedName(`${"X".repeat(98)}🚢 and more`)).toBe(`${"X".repeat(98)}…`);
  });
});

describe("a line that reads as a headline", () => {
  test.each([
    "Loading the harbour crane",
    "How high it lifts?",
    "“Loading the crane”",
    "7 plans for busy ports",
    "GPUs in ports",
    "Captain's log at night",
    "«Loading the crane»",
    '"Loading the crane"',
    "‘Loading the crane’",
    "Captain’s log at night",
    "A crane works",
    "Harbour’s crane at night",
    "Open the crane at night",
    // Each of these is just inside a rule that the lines below are outside of.
    "How high",
    "Loading a crane a crane a crane a crane a crane a crane",
    "Loading crane 12 45 78",
    ...["$40", "€40", "£40", "#1"].map((first) => `${first} per crane at night`),
    "The harbour: loading the crane",
    "Crane:works at night",
    "Loading (the crane)",
    "Crane 2.5 works at night",
    "Crane 2.125 works at night",
    "Open file at night",
    "Loading crane x at night",
    "What I load as I work",
    "Hva skjer i havnen i dag",
  ])("%s", (text) => expect(headline(text)).toBe(text));

  test("a heading's sign from a file is not part of the name", () => expect(headline("## Loading the crane")).toBe("Loading the crane"));
});

describe("a line that does not", () => {
  test.each([
    ["one word", "Loading"],
    ["fourteen words", "Loading a crane a crane a crane a crane a crane a crane works"],
    ["six letters", "How log"],
    ["hardly any letters", "Loading crane 12 45 78 90"],
    ["a small first letter", "loading the harbour crane"],
    ["a list's number", "3. Loading the crane"],
    ["the same with a bracket", "3) Loading the crane"],
    ["a number read for a sign", "1 Loading the crane"],
    ["a shell prompt", "$ Loading the crane"],
    ["a speaker's name", "Captain: Loading the crane"],
    ["a name on a site", "Loading @ the crane"],
    ["a time", "Loading the crane 12:45"],
    ["a time with a point", "Loading the crane 12.45"],
    ["a line cut in the middle", "Loading ... crane at night"],
    ["items beside each other", "Loading the crane • Winch"],
    ["the same with another point", "Loading the crane · Winch"],
    ["a last word that leads on", "Loading the crane and"],
    ["one quotation mark", "“Loading the crane"],
    ["one straight quotation mark", '"Loading the crane'],
    ["quotation marks of two kinds", "«Loading the crane'"],
    ["one bracket", "Loading (the crane"],
    ["capitals run into small letters", "LOading the crane"],
    ["an icon read as a sign", "Loading + crane works"],
    ["an icon read as a star", "Loading * crane works"],
    ["an icon at the end", "Loading the crane*"],
    ["a heading's sign from a file inside it", "Loading ## Crane works"],
    ["a window's menu", "File View Search crane"],
    ["a word nobody says", "Loading the harbuor crane"],
    ["loose letters", "Loading crane x x"],
    ["a letter nobody says", "Loading crane q at night"],
    ["only short words but one", "Is it a crane"],
  ])("%s", (_, text) => expect(headline(text)).toBe(""));

  test("a sign of code, an extension, or a sign that ends a line which goes on", () => {
    for (const sign of "{}<>|\\[]_~^=") expect(headline(`Loading ${sign} the crane at night`), sign).toBe("");
    for (const extension of "com ai io org net md ts py js json dev".split(" ")) expect(slideName([line(`Loading crane.${extension} works`, 100, 50)], () => true), extension).toBe("");
    for (const sign of ",;:-–—•·(/&+") expect(headline(`Loading the crane at night${sign}`), sign).toBe("");
  });
});

describe("which line", () => {
  test("the largest near the top, not the text below and not one in the lower half", () => {
    expect(slideName([line("Winch and wind", 60, 28), line("Loading the crane", 200, 60), ...body], known)).toBe("Loading the crane");
    expect(slideName([line("Loading the crane", 460, 60), ...body], known)).toBe("");
    expect(slideName([line("Loading the crane", 459, 60), ...body.map(([t, l, top, w, h]): SlideLine => [t, l, top + 60, w, h])], known)).toBe("Loading the crane");
  });

  test("text no larger than the rest is no headline, but on a slide with five lines or fewer size is enough", () => {
    expect(slideName([line("Loading the crane", 100, 25), ...body], known)).toBe("");
    expect(slideName([line("Loading the crane", 100, 26), ...body], known)).toBe("Loading the crane");
    expect(slideName([line("Loading the crane", 100, 33)], known)).toBe("");
    expect([1, 5, 6].map((lines) => slideName(inOneSize(lines), known))).toEqual(["Loading the crane", "Loading the crane", ""]);
  });

  test("small text is none, however small the rest is", () => {
    const tiny = body.map(([text, left, top, width]): SlideLine => [text, left, top, width, 10]);
    expect([24, 23].map((height) => slideName([line("Loading the crane", 100, height), ...tiny], known))).toEqual(["Loading the crane", ""]);
  });

  test("a large line that does not read well gives way to the next, unless that is much smaller", () => {
    expect(slideName([line("12:45", 40, 50), line("Loading the crane", 200, 45), ...body], known)).toBe("Loading the crane");
    expect([72, 71].map((height) => slideName([line("12:45", 40, 100), line("Loading the crane", 300, height), ...body], known))).toEqual(["Loading the crane", ""]);
  });

  test("of two that read well the upper one, in whatever order they were read", () => {
    expect(slideName([line("Winch and wind", 250, 50), line("Loading the crane", 100, 45), ...body], known)).toBe("Loading the crane");
  });

  test("an upright label is none, however high it stands, and counts neither for the size of the rest nor for the number of lines", () => {
    const upright: SlideLine = ["Winch and wind", 20, 100, 12, 400];
    expect(slideName([upright, line("Loading the crane", 60, 50), ...body], known)).toBe("Loading the crane");
    expect(slideName([upright, ...body], known)).toBe("");
    expect(slideName([...Array<SlideLine>(6).fill(upright), line("Loading the crane", 60, 50), ...body], known)).toBe("Loading the crane");
    expect(slideName([upright, ...inOneSize(5)], known)).toBe("Loading the crane");
  });

  test("it goes on over the lines right below, three at most", () => {
    const four = ["Loading a", "harbour crane", "at night", "in ports"].map((text, i) => line(text, 60 + i * 60, 50));
    expect(slideName([...four.slice(0, 3), ...body], known)).toBe("Loading a harbour crane at night");
    expect(slideName([...four, ...body], known)).toBe("");
  });

  const FIRST = "Loading the crane";
  const BOTH = "Loading the crane at night in ports";
  /** The name when this line stands below «Loading the crane», which reaches from 100 to 355 and from 100 down to 150. */
  const with2nd = (left: number, top: number, width: number, height: number) => slideName([line(FIRST, 100, 50), ["at night in ports", left, top, width, height], ...body], known);
  const beside = (top: number, height = 50) => with2nd(250, top, 300, height);
  test.each([
    ["it begins at the same edge", with2nd(129, 160, 600, 50), BOTH],
    ["further in", with2nd(131, 160, 600, 50), ""],
    ["it has the same middle", with2nd(6, 160, 500, 50), BOTH],
    ["another middle", with2nd(9, 160, 500, 50), ""],
    ["it is close", with2nd(100, 189, 300, 50), BOTH],
    ["further down", with2nd(100, 191, 300, 50), FIRST],
    ["a little smaller", with2nd(100, 160, 300, 41), BOTH],
    ["smaller", with2nd(100, 160, 300, 39), ""],
    ["so small that it is other text", with2nd(100, 160, 300, 37), FIRST],
    ["a little larger", with2nd(100, 160, 300, 62), BOTH],
    ["larger", with2nd(100, 160, 300, 64), ""],
    ["so large that it is other text", with2nd(100, 160, 300, 68), FIRST],
    ["elsewhere, but close", beside(184), ""],
    ["elsewhere, further down", beside(186), FIRST],
    ["elsewhere, below its middle", beside(126), ""],
    ["elsewhere, beside it", beside(124), FIRST],
    ["under its end", with2nd(354, 160, 300, 50), ""],
    ["right of its end", with2nd(356, 160, 300, 50), FIRST],
    ["under its start", with2nd(10, 160, 91, 50), ""],
    ["left of its start", with2nd(10, 160, 89, 50), FIRST],
  ])("the line below it: %s", (_, name, is) => expect(name).toBe(is));

  test("a headline that goes on where it cannot be followed is no name, unless it ends a sentence", () => {
    const next = line("harbour at night", 160, 50, 250);
    for (const [text, name] of [[FIRST, ""], [`${FIRST}.`, `${FIRST}.`], [`${FIRST}?`, `${FIRST}?`], [`${FIRST}!`, `${FIRST}!`]] as const) expect(slideName([line(text, 100, 50), next, ...body], known)).toBe(name);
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

const video = (i: number, ...slides: SlideLine[][]) => ({ source: "youtube" as const, id: `video${i}`, slides: slides.map((lines, second) => indexSlide(second, lines)) });

test("a word is common from the fourth video on, however many slides one video has it on", () => {
  const slides = (...texts: string[]) => texts.map((text) => [line(text, 100, 50)]);
  const index = buildSlideIndex([video(1, ...slides("crane winch's Café", "winch", "winch", "winch", "winch")), video(2, ...slides("crane quay Café")), video(3, ...slides("crane quay Café")), video(4, ...slides("Crane quay Café"))]);
  const { words } = commonOn(index);
  expect(["crane", "cafe", "quay", "winch"].map((word) => words.has(word))).toEqual([true, true, false, false]);
  expect(commonOn(index)).toBe(commonOn(index));
});

describe("a site's own label", () => {
  const LABEL = "Harbour Café at night";
  const label = line(LABEL, 60, 50);
  /** The name of a slide, when these lines stand on one slide each of four videos. */
  const named = (lines: SlideLine[], onFour: SlideLine[] = [label]) => {
    const { labels } = commonOn(buildSlideIndex([1, 2, 3, 4].map((i) => video(i, onFour))));
    return slideName(lines, (word) => known(word) || word === "cafe", labels);
  };

  test("is no headline, from the fourth video on and in whatever letters", () => {
    expect(named([label, ...body])).toBe("");
    expect(named([line("HARBOUR CAFE AT NIGHT", 60, 50), line("Loading the crane", 200, 40), ...body])).toBe("Loading the crane");
    const { labels } = commonOn(buildSlideIndex([video(1, [label], [label]), video(2, [label]), video(3, [label])]));
    expect([...labels]).toEqual([]);
  });

  test("is a whole line, large, level and in the upper half", () => {
    const upright: SlideLine = [LABEL, 20, 100, 12, 400];
    for (const other of [line(`${LABEL} works`, 60, 50), line(LABEL, 60, 23), upright, line(LABEL, 460, 50)]) expect(named([label, ...body], [other])).toBe(LABEL);
  });

  test("is no part of the headline above it, and does not leave that unfinished", () => {
    const under = (top: number, left: number, ...before: SlideLine[]) => named([...before, line(LABEL, top, 50, left), ...body]);
    expect(under(160, 100, line("Loading the crane", 100, 50))).toBe("Loading the crane");
    expect(under(160, 250, line("Loading the crane", 100, 50))).toBe("Loading the crane");
    expect(under(220, 100, line("Loading the", 100, 50), line("crane works", 160, 50))).toBe("Loading the crane works");
  });

  test("still counts for how large the other text is, and for the number of lines", () => {
    const labels = [60, 110, 160, 210].map((top) => line(LABEL, top, 40));
    const text = [line("Loading the crane", 300, 30), ...body.slice(0, 2)];
    expect(named(text)).toBe("Loading the crane");
    expect(named([...labels, ...text])).toBe("");
    expect([named(inOneSize(5)), named([line(LABEL, 40, 34), ...inOneSize(5)])]).toEqual(["Loading the crane", ""]);
  });
});

describe("a word is looked up as the index has it", () => {
  const named = (text: string, onSlides = text) => {
    const { words } = commonOn(buildSlideIndex([1, 2, 3, 4].map((i) => video(i, [line(onSlides, 100, 50)]))));
    return slideName([line(text, 100, 50)], (word) => words.has(word));
  };
  test.each(["Grønn harbour crane", "Straße with a crane", "Harbour crane™", "Re\u0301sume with a crane"])("%s", (text) => expect(named(text)).toBe(text));
  test.each([..."'’‘ʼ´`′‛"])("«%s» is no part of a word, and the part before it is enough", (sign) => {
    const text = `Gro\u0308nn${sign}s harbour crane`;
    expect(named(text)).toBe(text);
    expect(named(text, "Grönn harbour crane")).toBe(text);
  });
  test("«på» leads on", () => expect(named("Harbour crane på")).toBe(""));
});
