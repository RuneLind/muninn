/**
 * «Follow one case»: every drawing is judged by `inspectStory`, which reads
 * the SVG paths as drawn and knows nothing of the router.
 */

import { describe, expect, test } from "bun:test";
import { layoutStory, STORY_BADGE_R, type StoryLayout, type StoryProblem } from "./story-layout.ts";
import { textWidthPx } from "./system-map-view.ts";
import { inspectStory, randomStory, STORIES, story, type TestStory } from "../test/story-geometry.ts";

function draw(s: TestStory): StoryLayout {
  const L = layoutStory(s);
  if ("problems" in L) throw new Error(`${s.title}: ${JSON.stringify(L.problems)}`);
  return L;
}
const inspect = (s: TestStory, L: StoryLayout) => inspectStory(s, L, textWidthPx, STORY_BADGE_R);

describe("the five stories", () => {
  const heights = [179, 179, 240, 240, 179];
  STORIES.forEach((s, i) => {
    test(`${s.title}: every gate holds, nothing is hard to read, ${heights[i]} px high`, () => {
      const L = draw(s);
      expect(inspect(s, L)).toEqual({ gates: [], soft: [] });
      expect(L.height).toBe(heights[i]!);
    });
  });

  test("two steps in one lane at one point are drawn one above the other, in a lane twice as high", () => {
    const L = draw(STORIES[3]!);
    const box = (name: string) => L.boxes.find((b) => b.name === name)!;
    expect(box("Add it").x).toBe(box("Put in queue").x);
    expect(L.lanes.map((l) => l.h)).toEqual([118, 57, 57]);
  });
});

describe("the checker", () => {
  const s = STORIES[0]!;
  const L = draw(s);
  const withEdge = (i: number, d: string): StoryLayout => ({ ...L, edges: L.edges.map((e, k) => (k === i ? { ...e, d } : e)) });
  const at = (from: string, to: string) => L.edges.findIndex((e) => e.from === from && e.to === to);
  const box = (name: string) => L.boxes.find((b) => b.name === name)!;
  const right = (name: string) => `${box(name).x + box(name).w} ${box(name).y + 15}`;
  const left = (name: string) => `${box(name).x - 7} ${box(name).y + 15}`;

  test("catches a line under a box that is not one of its ends", () => {
    const i = at("Check", "In the wiki");
    // From Summary's side straight through Draft and Check.
    const L2 = withEdge(i, L.edges[i]!.d.replace(/^M\S+ \S+/, `M${right("Summary")}`));
    expect(inspect(s, L2).gates).toContain("Check → In the wiki crosses Draft");
  });
  test("catches a rounded corner that alone cuts into a box", () => {
    const i = at("Draft", "You decide");
    const b = box("Check");
    const L2 = withEdge(i, `M${right("Draft")} L${b.x - 10} ${b.y - 10} Q${b.x + 12} ${b.y + 12} ${b.x + 40} ${b.y - 10} L${left("You decide")}`);
    expect(inspect(s, L2).gates).toContain("Draft → You decide crosses Check");
  });
  test("catches boxes on top of each other", () => {
    const L2 = { ...L, boxes: L.boxes.map((b) => (b.name === "Check" ? { ...b, x: box("Draft").x + 5 } : b)) };
    expect(inspect(s, L2).gates).toContain("Draft overlaps Check");
  });
  test("catches unrelated lines on one another, a line over a number, over a name", () => {
    const [x, y] = [box("You decide").x, box("You decide").y];
    const i = at("In the wiki", "Undo");
    const run = L.edges[at("Capture", "Summary")]!.d;
    expect(inspect(s, withEdge(i, run)).soft.join()).toContain("runs along");
    expect(inspect(s, withEdge(i, `M${x - 20} ${y - 5} L${x + 20} ${y - 5}`)).soft).toContain("In the wiki → Undo runs through the number of You decide");
    expect(inspect(s, withEdge(i, "M0 130 L60 130")).soft).toContain("In the wiki → Undo runs through the name The wiki");
  });
});

describe("generated stories within the limits", () => {
  // Four ranges, so each test stays short on a slow runner.
  for (const range of [0, 1, 2, 3]) {
    test(`seeds ${range * 150}–${range * 150 + 149}: drawn with every gate held, or refused for its lanes alone`, () => {
      const seen = { drawn: 0, wide: 0, doubled: 0, skips: 0, soft: [] as string[] };
      for (let seed = range * 150; seed < (range + 1) * 150; seed++) {
        const s = randomStory(seed);
        if (!s) continue;
        const L = layoutStory(s);
        if ("problems" in L) {
          expect(L.problems.map((p) => p.code)).toEqual(["too-many-lanes"]);
          continue;
        }
        const { gates, soft } = inspect(s, L);
        expect({ seed, gates }).toEqual({ seed, gates: [] });
        const col = new Map(L.boxes.map((b) => [b.name, b.col]));
        seen.drawn++;
        seen.wide += Number(L.boxes.some((b) => b.col === 7));
        seen.doubled += Number(L.lanes.some((l) => l.h > 100));
        seen.skips += L.edges.filter((e) => col.get(e.to)! - col.get(e.from)! > 1).length;
        seen.soft.push(...soft.map((t) => `${seed}: ${t}`));
      }
      expect(seen.soft).toEqual([]);
      // The seeds hold what the layout exists for.
      expect(seen.drawn).toBeGreaterThan(130);
      expect(seen.wide).toBeGreaterThan(3);
      expect(seen.doubled).toBeGreaterThan(8);
      expect(seen.skips).toBeGreaterThan(70);
    });
  }

  test("the same story is always drawn the same", () => {
    const s = randomStory(17)!;
    expect(layoutStory(s)).toEqual(layoutStory(structuredClone(s)));
  });
});

test("a lane's name moves to where no line runs through it", () => {
  const s = story(
    "long lane name",
    ["Archive | You", "Facts | Klageinstansen", "Plan | You", "Test | You", "Idea | You", "Go | You", "Mail in | You", "Reply | You"],
    ["All | Archive → Facts → Plan → Test → Idea → Go → Mail in → Reply"],
  );
  const L = draw(s);
  expect(L.lanes[1]!.textX).toBeGreaterThan(L.lanes[0]!.textX);
  expect(inspect(s, L).soft).toEqual([]);
});

describe("what is refused, by name", () => {
  const problems = (steps: string[], cases: string[]): StoryProblem[] => {
    const L = layoutStory(story("refused", steps, cases));
    return "problems" in L ? L.problems : [];
  };
  const chain = (names: string[]): [string[], string[]] => [names.map((n) => `${n} | You`), [`All | ${names.join(" → ")}`]];

  test("a path that goes in a circle, and one that repeats or skips to an unknown step", () => {
    expect(problems(["A | You", "B | You"], ["One | A → B", "Two | B → A"])).toEqual([{ code: "cycle", subject: "" }]);
    expect(problems(["A | You", "B | You"], ["One | A → B → A"])).toEqual([{ code: "repeated-step", subject: "A" }]);
    expect(problems(["A | You", "B | You"], ["One | A → B → C"])).toEqual([{ code: "unknown-step", subject: "C" }]);
  });
  test("too much of anything", () => {
    expect(problems(...chain([..."ABCDEFGHI"]))).toEqual([{ code: "too-many-steps", subject: "9" }]);
    expect(problems(["A | You", "B | You"], [..."123456"].map((c) => `${c} | A → B`))).toEqual([{ code: "too-many-cases", subject: "6" }]);
    // Two steps at one point count as two lanes.
    expect(problems(["A | You", "B | You", "C | It", "D | We", "E | They"], ["1 | A → C → D → E", "2 | B → C"])).toEqual([{ code: "too-many-lanes", subject: "5" }]);
  });
  test("a step twice, a step in no case, and an empty story", () => {
    expect(problems(["A | You", "A | It"], ["One | A"])).toEqual([{ code: "duplicate-step", subject: "A" }]);
    expect(problems(["A | You", "B | You"], ["One | A"])).toEqual([{ code: "unused-step", subject: "B" }]);
    expect(problems([], [])).toEqual([{ code: "empty", subject: "steps" }]);
  });
  test.each([
    [5, 16],
    [6, 13],
    [7, 10],
    [8, 8],
  ])("%i columns take a word of %i letters and no more", (cols, max) => {
    const names = [..."ABCDEFGH"].slice(0, cols - 1);
    expect(problems(...chain([...names, "t".repeat(max)]))).toEqual([]);
    expect(problems(...chain([...names, "t".repeat(max + 1)]))).toEqual([{ code: "long-word", subject: "t".repeat(max + 1) }]);
  });
  test("names inside the letter limit that together leave no room for the lines", () => {
    const names = [..."ABCDEFGH"].map((c) => `${c}MMMMMMM`);
    expect(problems(...chain(names))[0]!.code).toBe("names-too-wide-together");
  });
  test("a lane name wider than the drawing", () => {
    expect(problems([`A | ${"m".repeat(80)}`], ["One | A"])[0]!.code).toBe("name-too-wide");
  });
});

test("a story of one step is drawn", () => {
  const s = story("one", ["Alone | You"], ["Only | Alone"]);
  expect(inspect(s, draw(s))).toEqual({ gates: [], soft: [] });
});
