/** «Where the story turned» as markup, and which turns are folded away. Invented stories only. */
import { describe, expect, test } from "bun:test";
import type { ShownStory } from "../../../wiki/work-map/theme-story-schema.ts";
import { escHtml } from "./escape.ts";
import { storyKeys, storySectionHtml, turnsToFold } from "./wiki-theme-story.ts";

type Turn = ShownStory["turns"][number];
const NOW = Date.parse("2027-01-10T12:00:00Z");
const turn = (n: number, over: Partial<Turn> = {}): Turn => ({ id: `t${n}`, day: `2027-01-0${n}`, head: `Head ${n}`, text: `Text ${n}.`, sources: [`sources/s${n}.md`], addedAt: NOW, ...over });
const turns = (count: number) => Array.from({ length: count }, (_, i) => turn(i + 1));
const story = (over: Partial<ShownStory> = {}): ShownStory => ({ turns: turns(3), at: Date.parse("2027-01-08T23:30:00Z"), model: "test-model-20270101", ...over });
const html = (over: Partial<ShownStory> = {}, fresh: string[] = [], folded = 0) => storySectionHtml(story(over), NOW, { fresh: new Set(fresh), folded }, (rel, key) => `<a data-key="${escHtml(key)}">${rel}</a>`);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const items = (markup: string) => markup.match(/<li.*?<\/li>/gs) ?? [];

describe("the section", () => {
  test("each turn in order: its day, heading, text and sources, with the year when it is another one", () => {
    const made = html({ turns: [turn(1, { day: "2026-12-21", sources: ["a.md", "b.md"] }), turn(2)] });
    expect(items(made).map(words)).toEqual(["21 December 2026 Head 1 Text 1. a.md · b.md", "2 January Head 2 Text 2. sources/s2.md"]);
    expect(made).toContain('<h3>Head 1</h3>');
    expect(made).toContain('<time class="wiki-ef-meta" datetime="2026-12-21">');
    expect(made.match(/<ol/g)).toHaveLength(1);
    // A source cited twice in the section has a key for each place.
    expect(made).toContain('data-key="t1 a.md"');
  });

  test("a day that is none stands as it is", () => {
    expect(words(html({ turns: [turn(1, { day: "2027-99-99" })] }))).toContain("2027-99-99 Head 1");
  });

  test("one line says that a model wrote it and no person has read it, and names the model only for the last source read", () => {
    // The day is Oslo's: half past midnight on the 9th.
    expect(words(html())).toStartWith("Where the story turned A model wrote these texts, and a second reading by the same model checked each one against what was said in the videos. No person has read them. Last source read on 9 January, by test-model. 1 January");
  });

  test("every text of the model's is shown as text", () => {
    const bad = '<img src=x onerror=alert(1)>"\'&[a](javascript:b) ⟦sources/s1.md⟧ **c**';
    const shown = "&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;[a](javascript:b) ⟦sources/s1.md⟧ **c**";
    const made = html({ model: bad, turns: [turn(1, { id: bad, day: bad, head: bad, text: bad, overtaken: { why: bad, sources: [], at: NOW } })] }, []);
    expect(made).not.toContain("<img");
    expect(made.split(shown).length - 1).toBeGreaterThanOrEqual(7);
    const none = html({ turns: [], none: bad });
    expect(none).not.toContain("<img");
    expect(none).toContain(shown);
  });

  test("a turn that was overtaken keeps its text, and a line under it says what came later", () => {
    const [first, second] = items(html({ turns: [turn(1, { overtaken: { why: "It was sold.", sources: ["sources/late.md"], at: NOW } }), turn(2)] }));
    expect(words(first!)).toBe("1 January Head 1 Text 1. sources/s1.md Later: It was sold. sources/late.md");
    expect(first).toContain("wiki-tt-later");
    expect(second).not.toContain("wiki-tt-later");
  });

  test("without turns it says so, with the model's reason behind a fold when there is one", () => {
    expect(words(html({ turns: [] }))).toBe("Where the story turned No turning points found in the sources read so far.");
    const made = html({ turns: [], none: "They all agree." });
    expect(words(made)).toBe("Where the story turned No turning points found in the sources read so far. Why, in the model’s words They all agree.");
    expect(made).toContain('id="wiki-tt-why" hidden>They all agree.');
    expect(made).toContain('aria-expanded="false" aria-controls="wiki-tt-why"');
  });
});

describe("what is new", () => {
  const sold = { why: "It was sold.", sources: [], at: NOW };
  test("a new turn says so by its heading, a new line about an old one by the line, and the heading counts turns", () => {
    const made = html({ turns: [turn(1, { overtaken: sold }), turn(2, { overtaken: sold }), turn(3)] }, ["t1 later", "t2", "t2 later"]);
    expect(items(made).map((item) => words(item).replace(/ sources\S+/g, ""))).toEqual(["1 January Head 1 Text 1. Later: It was sold. New", "2 January Head 2 New Text 2. Later: It was sold.", "3 January Head 3 Text 3."]);
    expect(words(made)).toStartWith("Where the story turned 2 new A model wrote");
  });

  test("the keys: one for each turn and one for a line under it", () => {
    expect(storyKeys([turn(1, { overtaken: sold }), turn(2)])).toEqual(["t1", "t1 later", "t2"]);
  });
});

describe("the fold", () => {
  test("six turns stand open; of more, the oldest are away", () => {
    expect([0, 5, 6, 7, 12].map((count) => turnsToFold(turns(count), new Set()))).toEqual([0, 0, 0, 1, 6]);
  });

  test("no turn that is new to the reader is away, and none after it", () => {
    const list = turns(9);
    expect(turnsToFold(list, new Set(["t2"]))).toBe(1);
    expect(turnsToFold(list, new Set(["t1"]))).toBe(0);
    expect(turnsToFold(list, new Set(["t8"]))).toBe(3);
    list[1] = turn(2, { overtaken: { why: "Sold.", sources: [], at: NOW } });
    expect(turnsToFold(list, new Set(["t2 later"]))).toBe(1);
  });

  test("the button tells how many, and they are in the one list", () => {
    const made = html({ turns: turns(8) }, [], 2);
    expect(words(made)).toContain("2 earlier turns 1 January");
    expect(items(made).map((item) => item.includes(" hidden>"))).toEqual([true, true, false, false, false, false, false, false]);
    expect(made.match(/<ol/g)).toHaveLength(1);
    expect(words(html({ turns: turns(7) }, [], 1))).toContain("1 earlier turn 1 January");
    expect(html({ turns: turns(6) })).not.toContain("wiki-tt-fold");
  });
});
