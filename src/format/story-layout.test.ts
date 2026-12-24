/**
 * «Follow one case»: every drawing is judged by `inspectStory`, which reads
 * the SVG paths as drawn and knows nothing of the router.
 */

import { describe, expect, test } from "bun:test";
import { layoutStory, STORY_BADGE_R, type StoryLayout, type StoryProblem } from "./story-layout.ts";
import { textWidthPx } from "./system-map-view.ts";
import { atWordLimit, inspectStory, randomStory, STORIES, story, type TestStory } from "../test/story-geometry.ts";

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
      expect(L.textPx).toBe(12);
    });
  });

  test("two steps in one lane at one point are drawn one above the other, in a lane twice as high", () => {
    const L = draw(STORIES[3]!);
    const box = (name: string) => L.boxes.find((b) => b.name === name)!;
    expect(box("Pot it").x).toBe(box("Put in shade").x);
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
    const i = at("Depot", "With Granny");
    // From Sorting's side straight through Truck and Depot.
    const L2 = withEdge(i, L.edges[i]!.d.replace(/^M\S+ \S+/, `M${right("Sorting")}`));
    expect(inspect(s, L2).gates).toContain("Depot → With Granny crosses Truck");
  });
  test("catches a rounded corner that alone cuts into a box", () => {
    const i = at("Truck", "You fetch");
    const b = box("Depot");
    const L2 = withEdge(i, `M${right("Truck")} L${b.x - 10} ${b.y - 10} Q${b.x + 12} ${b.y + 12} ${b.x + 40} ${b.y - 10} L${left("You fetch")}`);
    expect(inspect(s, L2).gates).toContain("Truck → You fetch crosses Depot");
  });
  test("catches boxes on top of each other", () => {
    const L2 = { ...L, boxes: L.boxes.map((b) => (b.name === "Depot" ? { ...b, x: box("Truck").x + 5 } : b)) };
    expect(inspect(s, L2).gates).toContain("Truck overlaps Depot");
  });
  test("catches unrelated lines on one another, a line over a number, over a name", () => {
    const [x, y] = [box("You fetch").x, box("You fetch").y];
    const i = at("With Granny", "Swap");
    const run = L.edges[at("Packing", "Sorting")]!.d;
    expect(inspect(s, withEdge(i, run)).gates.join()).toContain("runs along");
    expect(inspect(s, withEdge(i, `M${x - 20} ${y - 5} L${x + 20} ${y - 5}`)).soft).toContain("With Granny → Swap runs through the number of You fetch");
    expect(inspect(s, withEdge(i, "M0 130 L60 130")).soft).toContain("With Granny → Swap runs through the name Granny");
  });
});

/** The path of a case, by letters: «A > C» is a line past B. */
const lettered = (who: string, ...paths: string[]) => story("lettered", [...who].map((w, i) => `${"ABCDEFGH"[i]} | ${w}`), paths.map((p, i) => `${i + 1} | ${[...p].join(" → ")}`));

test("the checker catches an edge that only seems to be there, and lets lines that share an end meet", () => {
  const s = lettered("xyxy", "AC", "AD", "BD");
  const L = draw(s);
  expect(inspect(s, L).gates).toEqual([]);
  // A's two lines part and meet again after B's has joined one of them.
  const false2 = { ...L, edges: L.edges.map((e) => ({ ...e, d: `${e.from === "A" ? "M100 30 L200 30" : "M100 91 L200 91 L200 30"} L300 30 ${e.to === "C" ? "L400 30" : "L300 91 L400 91"}` })) };
  expect(inspect(s, false2).gates).toContain("reads as B → C");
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

  for (const range of [0, 1, 2]) {
    test(`names at the word limit, seeds ${range * 100}–${range * 100 + 99}: drawn with no false edge, or refused for its lanes alone`, () => {
      let drawn = 0;
      for (let seed = range * 100; seed < (range + 1) * 100; seed++) {
        const base = randomStory(seed);
        if (!base) continue;
        const s = atWordLimit(base, seed);
        const L = layoutStory(s);
        if ("problems" in L) {
          expect({ seed, codes: L.problems.map((p) => p.code) }).toEqual({ seed, codes: ["too-many-lanes"] });
          continue;
        }
        drawn++;
        expect({ seed, ...inspect(s, L) }).toEqual({ seed, gates: [], soft: [] });
      }
      expect(drawn).toBeGreaterThan(80);
    });
  }

  test("the same story is always drawn the same", () => {
    const s = randomStory(17)!;
    expect(layoutStory(s)).toEqual(layoutStory(structuredClone(s)));
  });
});

test("of two steps at one point, the one that leads past the next lane goes on top, so no lines cross", () => {
  for (const s of [lettered("xxxyz", "ABE", "ACDE"), lettered("xxxyz", "ACE", "ABDE")]) {
    const L = draw(s);
    const [past, next] = s.cases.map((c) => L.boxes.find((b) => b.name === c.path[1])!);
    expect(past!.y).toBeLessThan(next!.y);
  }
});

test("three lines that change rows in one gap between short names are drawn", () => {
  const s = lettered("wxywxyz", "BG", "ACE", "ABG", "ADF", "ADG");
  expect(inspect(s, draw(s))).toEqual({ gates: [], soft: [] });
});

test.each([
  [["Robot", "Library", "Library", "You", "Robot", "Office", "Robot", "Library"], ["Pay → Read → Send", "Ask → Look", "Send → Plan → Go", "Fetch → Go"]],
  [["You", "Office", "Library", "You", "Robot", "You", "Office", "Office"], ["Fetch → Pay → Read → Send", "Ask → Plan", "Send → Go", "Look → Go"]],
])("short names get narrower columns before a story is refused for its lines, and keep 12 px: %#", (who, paths) => {
  // At the first two widths no line order finds every line a way of its own.
  const names = "Ask Look Fetch Pay Read Send Plan Go".split(" ");
  const s = story("narrower", names.map((n, i) => `${n} | ${who[i]}`), paths.map((p, i) => `${i + 1} | ${p}`));
  const L = draw(s);
  expect(inspect(s, L)).toEqual({ gates: [], soft: [] });
  expect(L.textPx).toBe(12);
});

describe("long names", () => {
  test("two lines with no common end never run on top of each other", () => {
    const s = story(
      "swap",
      ["Congratulations | You", "Measurement | It", "Recommendation | You", "Correspondence | It", "Investigation | You", "Kommunikasjon | It"],
      ["One | Measurement → Recommendation → Correspondence → Investigation → Kommunikasjon", "Two | Congratulations → Correspondence"],
    );
    expect(inspect(s, draw(s))).toEqual({ gates: [], soft: [] });
  });

  test.each([
    "Go, Announcement, Communication, Dokumentasjon, Kommunikasjon, Documentation",
    "Go, Assembly, Comments, Document, Momentum, Movement, Tomorrow, Go on",
    "Ask, Kommunikasjonene, Recommendations, Samhandlingsmøte, Memorandumene",
  ])("a short name gives its room to the long ones: %s", (list) => {
    const names = list.split(", ");
    const s = story(list, names.map((n) => `${n} | You`), [`All | ${names.join(" → ")}`]);
    const L = draw(s);
    expect(inspect(s, L)).toEqual({ gates: [], soft: [] });
    expect(L.boxes[0]!.w).toBeLessThan(L.boxes[1]!.w);
  });

  test("seven names of ten letters are drawn, and lines that must share tight gaps find their way apart", () => {
    const names = ["Assessment", "Submission", "Department", "Commitment", "Correction", "Comparison", "Conclusion"];
    const seven = story("seven", names.map((n) => `${n} | You`), [`All | ${names.join(" → ")}`]);
    // Drawn only when a line leaves early and arrives late in a gap, and when
    // the lines may be routed longest first too.
    const early = atWordLimit(lettered("wyyzyzzy", "ABEF", "ACGH", "BCDEH"), 1058);
    for (const s of [seven, early, atWordLimit(randomStory(1865)!, 1865)]) expect(inspect(s, draw(s))).toEqual({ gates: [], soft: [] });
  });

  /** So many steps after each other, in names of one word of `letters`. */
  const row = (cols: number, letters: number) => {
    const names = [..."ABCDEFGH"].slice(0, cols).map((c) => c + "e".repeat(letters - 1));
    return story(`${cols} names of ${letters}`, names.map((n) => `${n} | You`), [`All | ${names.join(" → ")}`]);
  };
  test.each([
    [5, 12],
    [6, 9],
    [7, 7],
    [8, 6],
  ])("%i names of %i letters are 12 px, and one letter more makes all of them 11 px", (cols, letters) => {
    const [big, small] = [row(cols, letters), row(cols, letters + 1)];
    expect([draw(big).textPx, draw(small).textPx]).toEqual([12, 11]);
    expect(inspect(small, draw(small))).toEqual({ gates: [], soft: [] });
  });

  test("columns are equal where there is room for it, one long name or none", () => {
    const widths = (names: string[]) => draw(story("widths", names.map((n) => `${n} | You`), [`All | ${names.join(" → ")}`])).boxes.map((b) => b.w);
    expect(widths(["Idea", "Facts", "Plan", "Go on"])).toEqual([112, 112, 112, 112]);
    expect(widths(["Idea", "Facts", "Plan", "Recommendations"])).toEqual([112, 112, 112, 126]);
  });

  test("lines that find no room apart are refused as names that are too wide", () => {
    const s = story(
      "no room for two lines",
      ["Kommunikasjonene | You", "Implementations | It", "Go | You", "Correspondence | It", "Samhandlingsmøte | You", "Done | It", "Congratulations | It"],
      ["One | Kommunikasjonene → Implementations → Correspondence → Samhandlingsmøte → Congratulations", "Two | Implementations → Go → Done"],
    );
    expect(layoutStory(s)).toEqual({ problems: [{ code: "names-too-wide-together", subject: s.steps.map((x) => x.name).join(", ") }] });
    // The same shape with short names is drawn.
    const short = new Map(s.steps.map((x, i) => [x.name, `Step ${i}`]));
    const t = { ...s, steps: s.steps.map((x) => ({ ...x, name: short.get(x.name)! })), cases: s.cases.map((c) => ({ ...c, path: c.path.map((p) => short.get(p)!) })) };
    expect(inspect(t, draw(t))).toEqual({ gates: [], soft: [] });
  });
});

describe("the work, counted in lines routed", () => {
  const solves = (s: TestStory): number => {
    let n = 0;
    layoutStory(s, () => n++);
    return n;
  };
  test("6 placements of 13 lines, each routed twice", () => {
    // It took half a second at 12 placements in up to 15 orders. Exact, so a line that is not counted fails too.
    expect(solves(lettered("xxyxzyxx", "BCGH", "AH", "ACDGH", "BEFGH", "BDEG"))).toBe(6 * 13 * 2);
  });
  test("a story refused for its lines: 6 placements of 14 lines in 2 orders, each routed twice", () => {
    const s = atWordLimit(lettered("zzyzzyyy", "ADEG", "ABDGH", "AEFH", "CGH", "BCEH"), 5);
    expect(layoutStory(s)).toHaveProperty("problems");
    expect(solves(s)).toBe(6 * 14 * 2 * 2);
  });
});

test("a line under the last row stays inside the last lane", () => {
  // B's box is in the way of A → C, and there is no row under it.
  const s = lettered("xxx", "ABC", "AC");
  const L = draw(s);
  const [box, lane] = [L.boxes[1]!, L.lanes[0]!];
  const under = Math.max(...L.edges.find((e) => e.from === "A" && e.to === "C")!.d.match(/[-\d.]+/g)!.map(Number).filter((_, i) => i % 2));
  expect(under).toBeGreaterThan(box.y + box.h + 3);
  expect(under).toBeLessThan(lane.y + lane.h - 1);
  expect(L.height).toBe(lane.y + lane.h);
});

test("a lane's name moves to where no line runs through it", () => {
  const s = story(
    "long lane name",
    ["Shampoo | You", "Rinse | Badekarkanten", "Comb | You", "Trim | You", "Curl | You", "Go | You", "Dry off | You", "Smile | You"],
    ["All | Shampoo → Rinse → Comb → Trim → Curl → Go → Dry off → Smile"],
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
  test("a step's name too wide for the drawing on two lines, in one column or more", () => {
    const wide = Array(40).fill("warm").join(" ");
    const refused = [{ code: "step-too-wide", subject: wide }];
    expect(problems([`${wide} | You`], [`One | ${wide}`])).toEqual(refused as StoryProblem[]);
    expect(problems([`${wide} | You`, "B | You"], [`One | ${wide}`, "Two | B"])).toEqual(refused as StoryProblem[]);
    expect(problems([`${wide} | You`, "B | You"], [`One | ${wide} → B`])).toEqual(refused as StoryProblem[]);
  });
  test("a story of one column is drawn up to the drawing's width, at 11 px before it is refused", () => {
    const sizes: (number | string)[] = [];
    for (let n = 1; n <= 60; n++) {
      const name = Array(n).fill("warm").join(" ");
      const s = story("one column", [`${name} | You`], [`One | ${name}`]);
      const L = layoutStory(s);
      if (!("problems" in L)) expect({ n, ...inspect(s, L) }).toEqual({ n, gates: [], soft: [] });
      const got = "problems" in L ? L.problems[0]!.code : L.textPx;
      if (sizes.at(-1) !== got) sizes.push(got);
    }
    expect(sizes).toEqual([12, 11, "step-too-wide"]);
  });
});

test("a story of one step is drawn", () => {
  const s = story("one", ["Alone | You"], ["Only | Alone"]);
  expect(inspect(s, draw(s))).toEqual({ gates: [], soft: [] });
});
