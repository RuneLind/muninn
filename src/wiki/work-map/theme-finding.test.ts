import { describe, expect, test } from "bun:test";
import { findingWithout, verdictOf } from "./theme-finding.ts";

const page = (body: string) => `---\ntitle: Kites\ntype: source\n---\n\n# Kites\n\n${body}\n`;
const verdict = (text: string) => verdictOf(page(`Opening line.\n\n<Verdict>\n${text}\n</Verdict>`))?.text;

describe("what a page found", () => {
  test("the first verdict that is a sentence, not a word in a table and not one shown as code", () => {
    const body = "```\n<Verdict>\nShown as code.\n</Verdict>\n```\n\n| a | b |\n|---|---|\n| tail | <Verdict value=\"yes\">Holds</Verdict> |\n\n<Verdict value=\"no\"/>\n\n<Verdict>\nSteady wind matters more than the length of the tail does.\n</Verdict>\n\n<Verdict>\nA later one.\n</Verdict>";
    expect(verdictOf(page(body))).toEqual({ text: "Steady wind matters more than the length of the tail does.", from: "verdict" });
    expect(verdictOf(page("No verdict here."))).toBeNull();
  });

  test("a verdict without words gives nothing, and what stands between it and the next is not taken for one", () => {
    expect(verdictOf(page('<Verdict value="no"/>\n\nThe tails were measured on the pier.\n\n<Verdict>\nLong tails slow a small kite down.\n</Verdict>'))?.text).toBe("Long tails slow a small kite down.");
  });

  test("the takeaway, and without one the page's opening", () => {
    expect(findingWithout(page("The opening."), "Fly early in the day, when the wind along the coast is steady.")).toEqual({ text: "Fly early in the day, when the wind along the coast is steady.", from: "takeaway" });
    expect(findingWithout(page("The opening is long enough to stand alone as one sentence here."), null)).toEqual({ text: "The opening is long enough to stand alone as one sentence here.", from: "opening" });
    expect(findingWithout(page(""), null)).toBeNull();
  });

  test("an opening that only says what the page is about gives way to the sentence after it, when there is one", () => {
    const told = "Tails longer than six metres slow a small kite down by about a third.";
    expect(findingWithout(page(`This page is about kites. ${told}`), null)?.text).toBe(told);
    expect(findingWithout(page(`Kites are the subject of a long talk. ${told}`), null)?.text).toStartWith("Kites are");
    expect(findingWithout(page(`Choosing a tail is the subject of a talk. ${told}`), null)?.text).toBe(told);
    expect(findingWithout(page(`The video covers kites. ${told}`), null)?.text).toBe(told);
    expect(findingWithout(page(`The video shows that small kites stall in a wind above twelve metres. ${told}`), null)?.text).toStartWith("The video shows");
    expect(findingWithout(page("This page is about kites."), null)?.text).toBe("This page is about kites.");
  });

  test("a line with the address it came from is no opening", () => {
    expect(findingWithout(page("**Source:** Video, 2026-10-01 — https://video.example/a\n\nThe string breaks long before the frame of the kite does."), null)?.text).toBe("The string breaks long before the frame of the kite does.");
  });

  const next = "The string breaks long before the frame of the kite does.";
  test.each([
    'Site, 2026-10-01 — "A title" by Someone (https://x.example/a).',
    'Site, 2026-10-01 — *"Do kites swim?"* by Someone (https://x.example/a).',
    'Source: "Do kites swim?" by Dr. Someone (https://x.example/a).',
    "Source: `someone/kites` (https://x.example/a), read on 2026-10-01. Docs: https://x.example/b. License: MIT.",
    "Source: notes from the kite club, 2025-09-25",
    "Site, 2026-10-01 — https://x.example/a",
    "URL: https://x.example/a. Read on 2026-10-01.",
    "Primary URL: the page of the kite club",
  ])("nor is %s", (line) => expect(findingWithout(page(`${line}\n\n${next}`), null)?.text).toBe(next));

  test.each([
    "Source: the talk argues that a long tail steadies a small kite in a rough wind.",
    "Source: [the talk](https://x.example/a) argues that a long tail steadies a small kite.",
  ])("a sentence that begins with the word stands: %s", (said) => {
    expect(findingWithout(page(said), null)?.text).toBe(said.replace(/\[(.*?)\]\(.*?\)/, "$1"));
  });

  test("a paragraph with an address and a dated title in its middle stands", () => {
    expect(findingWithout(page('The club flew all day in a steady wind along the coast by the pier. Its notes, 2026-10-01 — "Long tails" — are at https://x.example/a now.'), null)?.text).toStartWith("The club flew all day");
  });

  test("the sentence about the page stays when the next one leans on it, however long that is", () => {
    const about = "This page is about a small kite with two long tails, a red one and a blue one.";
    for (const word of ["It", "Its frame", "This", "These", "They", "He", "She"]) {
      for (const leans of [`${word} held in a wind above twelve metres for an hour.`, `${word} held in a ${"wide ".repeat(60)}wind.`]) {
        expect(findingWithout(page(`${about} ${leans} More of it.`), null)?.text).toStartWith(`${about} ${leans}`);
      }
    }
    expect(findingWithout(page(`${about} Italian kites hold in a wind above twelve metres for an hour.`), null)?.text).toStartWith("Italian");
  });

  test("a first paragraph of 100 KB takes no longer than its length", () => {
    const began = performance.now();
    findingWithout(page("The string of the kite breaks. ".repeat(3_300)), null);
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  test("links, tags and emphasis are gone, and what stands in code keeps its signs", () => {
    expect(verdict("**Long** tails [[Kite Tails|slow]] a [[Small Kite]], see [the _test_](https://kites.example/t) <Pill tone=\"good\">by hand</Pill>, and `wind_speed <= 4` holds in `<Pill>` too.")).toBe(
      "Long tails slow a Small Kite, see the test by hand, and wind_speed <= 4 holds in <Pill> too.",
    );
  });
});

describe("whole sentences", () => {
  const first = "A long tail steadies a small kite in a wind that comes and goes."; // over 60
  const say = (n: number) => `${"wide ".repeat(Math.ceil((n - 10) / 5)).trim()} kites.`.replace(/^w/, "W");

  test("two when both have room, else the first one alone", () => {
    expect(verdict(`${first} It needs no more than that. A third one.`)).toBe(`${first} It needs no more than that.`);
    expect(verdict(`${first} ${say(260)}`)).toBe(first);
  });

  /** A sentence of exactly `n` characters. */
  const long = (n: number) => `Wi${"d".repeat(n - 9)} kites.`;
  test("the room is 280 characters for two, and under 60 is short", () => {
    expect(long(60)).toHaveLength(60);
    expect(verdict(`${long(100)} ${long(179)}`)).toBe(`${long(100)} ${long(179)}`);
    expect(verdict(`${long(100)} ${long(180)}`)).toBe(long(100));
    expect(verdict(`${long(59)} ${long(300)}`)).toBe(`${long(59)} ${long(300)}`);
    expect(verdict(`${long(60)} ${long(300)}`)).toBe(long(60));
  });

  test("a first sentence longer than the room is kept whole", () => {
    expect(verdict(`${say(400)} Next.`)).toBe(say(400));
  });

  test("a question, or a short first sentence, takes the next with it, also a long one", () => {
    expect(verdict(`Short tails fail. ${say(300)} More.`)).toBe(`Short tails fail. ${say(300)}`);
    const question = "Does a long tail steady a small kite when the wind comes and goes?";
    expect(verdict(`${question} ${say(300)} More.`)).toBe(`${question} ${say(300)}`);
    expect(verdict(`Did it fly? Partly. ${first} More.`)).toBe(`Did it fly? Partly. ${first}`);
  });

  test("never more than three", () => {
    expect(verdict("Did it fly? Did it? Why? Who knows. More.")).toBe("Did it fly? Did it? Why?");
    expect(verdict("It flew. It fell. It broke. It is gone. More.")).toBe("It flew. It fell. It broke.");
  });

  test("an abbreviation, an initial and a number end no sentence", () => {
    const text = "Dr. J. Hale flew version 2.1 of the kite, e.g. on No. 4 beach, for an hour in the rain.";
    expect(verdict(`${text} ${say(260)}`)).toBe(text);
  });
});
