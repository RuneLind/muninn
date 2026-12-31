import { describe, expect, test } from "bun:test";
import { dayNumber, type RiverPlan, type RiverState } from "./river-types.ts";
import { fit, layoutRiver, mergedBars, nameLines, nearestLine, nextLine, tickWords, type RiverPicture } from "./river-layout.ts";
import { shortNames, type RiverZoom } from "./river-view.ts";

const TODAY = dayNumber("2026-12-31")!, FIRST = TODAY - 240;
const STREAMS = [{ key: "boats", name: "Boats", color: "red" as const }, { key: "yard", name: "Yard", color: "blue" as const }, { key: "empty", name: "Empty", color: "grey" as const }];
const STATES: RiverState[] = ["moving", "still", "unknown", "waiting", "blocked", "shipped", "dropped"];

/** Numbers that look random and are the same each time. */
function dice(seed: number): (n: number) => number {
  let s = seed;
  return (n) => (s = (s * 1103515245 + 12345) % 2147483648) % n;
}

/** A crowd of plans of every state, with names of every length. */
function crowd(n: number, seed: number): RiverPlan[] {
  const d = dice(seed);
  return Array.from({ length: n }, (_, i): RiverPlan => {
    const born = FIRST + d(238), days = [...new Set(Array.from({ length: d(7) }, () => Math.min(TODAY, born + d(40))))].sort((a, b) => a - b);
    return {
      slug: `p-${i}`, title: `Boat ${"with a long mast ".repeat(d(5))}number ${i}`, url: "/x", state: STATES[d(STATES.length)]!, stream: d(3) ? "boats" : "yard", born, stillDays: 30, stillFrom: "merged",
      work: days.map((x) => [x, 1 + d(220)]), merged: days.filter(() => d(2)).map((x) => [x, `boats#${d(90)}`]), tags: [], note: null, steps: 0, firstStep: null, costUSD: null,
    };
  });
}
/** Wide letters, as wide as Verdana's. */
const measure = (t: string) => t.length * 7.4;
const lay = (plans: RiverPlan[], zoom: RiverZoom, width: number) => layoutRiver({ plans, streams: STREAMS, today: TODAY, first: FIRST, zoom, width, phone: width < 860, names: shortNames(plans), measure });
const lines = (p: RiverPicture) => p.bands.flatMap((b) => b.lines);

type Box = { what: string; l: number; r: number; t: number; b: number };
/** Every name in the picture as a box: beside the lines, over them, in the column and at the left. */
const boxes = (p: RiverPicture): Box[] => p.bands.flatMap((b) => [
  ...b.labels.map((l) => ({ what: l.text, l: l.x, r: l.x + l.width, t: l.y - 6, b: l.y + 6 })),
  ...b.names.map((n) => ({ what: n.plan.slug, l: p.x1 + 14, r: p.width, t: n.y - 7, b: n.y + 7 })),
  { what: b.stream.name, l: 0, r: 158, t: b.top + b.height / 2 - 24, b: b.top + b.height / 2 + 24 },
]);
const crossings = (all: Box[]) => all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b).map((b) => `${a.what} × ${b.what}`));

describe("no two names lie on each other", () => {
  for (const zoom of ["all", "six"] as const) for (const width of [900, 1024, 1392, 1680]) {
    test(`${zoom}, ${width} px, 40 crowds`, () => {
      let named = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const p = lay(crowd(20 + seed * 4, seed), zoom, width);
        expect(crossings(boxes(p))).toEqual([]);
        named += p.bands.reduce((n, b) => n + b.labels.length, 0);
      }
      expect(named).toBeGreaterThan(100);
    });
  }
  test("a name keeps inside its own stream and the picture of time", () => {
    for (const zoom of ["all", "six"] as const) for (let seed = 1; seed <= 40; seed++) {
      const p = lay(crowd(120, seed), zoom, 1392);
      for (const b of p.bands) for (const l of [...b.labels.map((l) => ({ y: l.y, x: l.x, r: l.x + l.width })), ...b.names.map((n) => ({ y: n.y, x: p.x0, r: p.x1 }))]) {
        expect(l.y - 7).toBeGreaterThanOrEqual(b.top);
        expect(l.y + 7).toBeLessThanOrEqual(b.top + b.height);
        expect(l.x).toBeGreaterThanOrEqual(p.x0 - 2);
        expect(l.r).toBeLessThanOrEqual(p.x1);
      }
    }
  });
});

describe("the lines", () => {
  test("each plan once in the whole picture, and two in one row never touch", () => {
    const plans = crowd(200, 7), p = lay(plans, "all", 1392);
    expect(lines(p).map((l) => l.plan.slug).sort()).toEqual(plans.map((x) => x.slug).sort());
    for (const b of p.bands) for (const a of b.lines) for (const c of b.lines) if (a !== c && a.y === c.y) expect(Math.min(a.x1, c.x1)).toBeLessThanOrEqual(Math.max(a.x0, c.x0));
  });
  test("six weeks: what ended before them is left out, a running plan never", () => {
    const old = (state: RiverState): RiverPlan => ({ ...crowd(1, 1)[0]!, slug: state, state, stream: "boats", work: [[TODAY - 60, 9]] });
    expect(lines(lay(STATES.map(old), "six", 1392)).map((l) => l.plan.slug).sort()).toEqual(["moving", "still", "unknown"]);
  });
  test("a stream with no plan is not drawn", () => {
    expect(lay(crowd(50, 3), "all", 1392).bands.map((b) => b.stream.key)).toEqual(["boats", "yard"]);
    expect(lay([], "all", 1392).bands).toEqual([]);
  });
  test("how each state ends", () => {
    const one = (state: RiverState) => lines(lay([{ ...crowd(1, 1)[0]!, state, stream: "boats", work: [[TODAY - 20, 50]] }], "all", 1392))[0]!;
    expect(Object.fromEntries(STATES.map((s) => { const l = one(s); return [s, [l.mark?.kind ?? null, l.tail ? (l.tail.still ? "dotted" : "whole") : null]]; }))).toEqual({
      moving: [null, "whole"], still: [null, "dotted"], unknown: [null, "whole"], waiting: ["ring", null], blocked: ["ring", null], shipped: ["dot", null], dropped: ["cross", null],
    });
  });
  test("a plan that stands still: the dots begin where the stroke ends", () => {
    for (const zoom of ["all", "six"] as const) for (const width of [360, 1392]) {
      const l = lines(lay([{ ...crowd(1, 1)[0]!, state: "still", stream: "boats", work: [[TODAY - 30, 50]] }], zoom, width))[0]!, end = Math.max(...l.run.slice(1).split("L").map((q) => Number(q.split(" ")[0])));
      expect(l.tail!.from - end).toBeGreaterThanOrEqual(0);
      expect(l.tail!.from - end).toBeLessThan(5);
    }
  });
  test("work of today: the mark is inside the picture", () => {
    for (const zoom of ["all", "six"] as const) for (const width of [360, 1392]) {
      const p = lay([{ ...crowd(1, 1)[0]!, state: "shipped", stream: "boats", work: [[TODAY, 200]] }], zoom, width), m = lines(p)[0]!.mark!;
      expect(m.x + m.r).toBeLessThan(p.x1);
    }
  });
  test("a stroke is thickest on the day with most work, and no number is broken", () => {
    const p = lay([{ ...crowd(1, 1)[0]!, state: "shipped", stream: "boats", work: [[TODAY - 100, 1], [TODAY - 60, 200]] }], "all", 1392), l = lines(p)[0]!;
    const upper = l.run.slice(1).split("L").map((q) => q.split(" ").map(Number) as [number, number]), top = upper.reduce((a, q) => (q[1] < a[1] ? q : a));
    expect(Math.abs(top[0] - (p.x0 + (TODAY - 60 - p.firstDay + 0.5) * p.dayWidth))).toBeLessThan(4);
    for (const seed of [1, 2, 3]) for (const b of lay(crowd(80, seed), "six", 390).bands) for (const s of [b.bed, ...b.lines.map((x) => x.run)]) expect(s).not.toMatch(/NaN|undefined|Infinity/);
  });
  test("a wiki whose first plan is from today is drawn", () => {
    const p = layoutRiver({ plans: [{ ...crowd(1, 1)[0]!, born: TODAY, work: [], stream: "boats" }], streams: STREAMS, today: TODAY, first: TODAY, zoom: "all", width: 1392, phone: false, names: new Map(), measure });
    expect(p.dayWidth).toBeGreaterThan(0);
    expect(lines(p)).toHaveLength(1);
  });
});

describe("on a phone", () => {
  test("the streams lie under each other from the top, with no names in the picture", () => {
    const p = lay(crowd(80, 2), "all", 366);
    expect(p.phone).toBe(true);
    expect(p.bands[0]!.top).toBe(0);
    expect(p.bands.flatMap((b) => b.labels)).toEqual([]);
    expect(p.x1).toBeLessThanOrEqual(366);
  });
  test("a finger 5 px beside a line finds it, one far away finds nothing", () => {
    const b = lay(crowd(6, 4), "all", 366).bands[0]!, l = b.lines[0]!;
    expect(nearestLine([l], l.x0 + 1, l.y + 5)).toBe(l);
    expect(nearestLine([l], l.x0 - 5, l.y)).toBe(l);
    expect(nearestLine([l], l.x0, l.y + 40)).toBeNull();
    expect(nearestLine(b.lines, l.x0 + 1, l.y)?.y).toBe(l.y);
  });
});

describe("the days over the picture", () => {
  const labels = (today: string, back: number, width: number, zoom: RiverZoom = "all") => {
    const t = dayNumber(today)!, p = layoutRiver({ plans: crowd(3, 1).map((x) => ({ ...x, born: t - back })), streams: STREAMS, today: t, first: t - back, zoom, width, phone: width < 860, names: new Map(), measure });
    return tickWords(p, t, zoom, measure).map((w) => w.text).filter(Boolean);
  };
  test("months by name, each of them, also when the year has just changed: a year stands once", () => {
    expect(labels("2026-12-31", 240, 1392)).toEqual(["June", "July", "August", "September", "October", "November", "December"]);
    expect(labels("2027-01-01", 185, 1024)).toEqual(["July 2026", "August", "September", "October", "November", "December"]);
    expect(labels("2027-02-10", 120, 1392)).toEqual(["November 2026", "December", "January", "February"]);
  });
  test("a phone has short ones, and room for «Today» at its edge", () => {
    expect(labels("2026-12-31", 240, 366)).toEqual(["Jun", "Jul", "Aug", expect.stringMatching(/^Sept?$/), "Oct", "Nov"]);
    expect(labels("2026-12-31", 240, 366, "six").slice(0, 2)).toEqual(["23 Nov", "30 Nov"]);
  });
  test("a phone just after New Year: every month still, and no year where it would push one out", () => {
    expect(labels("2027-01-01", 241, 366)).toEqual(["Jun", "Jul", "Aug", expect.stringMatching(/^Sept?$/), "Oct", "Nov"]);
  });
  test("every second month: the newest that has room is one of them", () => {
    expect(labels("2027-06-20", 411, 980)).toEqual(["July 2026", "September", "November", "January", "March", "May"]);
  });
  test("where not every name has room, they stand at one and the same step", () => {
    let thinned = 0;
    for (const today of ["2026-12-31", "2027-01-01", "2027-03-15", "2027-08-02"]) for (const back of [60, 200, 241, 330, 430, 800, 1500]) for (let width = 320; width <= 1700; width += 60) {
      const t = dayNumber(today)!, p = layoutRiver({ plans: crowd(3, 1).map((x) => ({ ...x, born: t - back })), streams: STREAMS, today: t, first: t - back, zoom: "all", width, phone: width < 860, names: new Map(), measure });
      const words = tickWords(p, t, "all", measure), at = words.flatMap((w, i) => (w.text ? [i] : [])), steps = new Set(at.slice(1).map((v, i) => v - at[i]!)), what = `${today}, ${back} days, ${width} px: ${words.map((w) => w.text || "·").join(" ")}`;
      expect(steps.size, what).toBeLessThanOrEqual(1);
      const step = [...steps][0] ?? words.length;
      expect(at[0] ?? 0, what).toBeLessThan(step);
      if (step > 1) thinned++;
      // With more than a year of months a name alone could be two of them: one that is not this year's has its year, or follows one that has.
      let said = today.slice(0, 4);
      if (words.length > 12) for (const i of at) {
        const year = new Date(p.ticks[i]!.day * 86_400_000).toISOString().slice(0, 4);
        said = /\d{4}$/.exec(words[i]!.text)?.[0] ?? (year === today.slice(0, 4) ? year : said);
        expect(said, what).toBe(year);
      }
    }
    expect(thinned).toBeGreaterThan(30);
  });
  test("no two lie on each other, however long the time is", () => {
    for (const back of [30, 300, 900, 2000]) for (const width of [320, 900, 1680]) {
      const t = TODAY, p = layoutRiver({ plans: crowd(3, 1).map((x) => ({ ...x, born: t - back })), streams: STREAMS, today: t, first: t - back, zoom: "all", width, phone: width < 860, names: new Map(), measure });
      const shown = tickWords(p, t, "all", measure).filter((w) => w.text);
      expect(shown.at(-1)!.x + measure(shown.at(-1)!.text)).toBeLessThanOrEqual(p.phone ? p.x1 - measure("Today") : p.x1);
      for (const [i, w] of shown.entries()) if (i) expect(w.x).toBeGreaterThanOrEqual(shown[i - 1]!.x + measure(shown[i - 1]!.text));
    }
  });
});

test("a stream's name has as many lines as fit over its count, and the lowest stream has two", () => {
  expect(nameLines(58)).toBe(2);
  for (let h = 58; h < 500; h++) {
    expect(nameLines(h) * 17 + 24).toBeLessThanOrEqual(h);
    expect((nameLines(h) + 1) * 17 + 24).toBeGreaterThan(h);
  }
  expect(Math.min(...lay(STATES.map((state, i) => ({ ...crowd(1, i + 1)[0]!, state })), "all", 1392).bands.map((b) => b.height))).toBeGreaterThanOrEqual(58);
});

describe("the arrows", () => {
  const p = lay(crowd(90, 5), "all", 1392), all = lines(p);
  test("right from Home passes every plan and ends at End, left goes the same way back", () => {
    const seen: string[] = [];
    for (let l = nextLine(p.bands, "", "Home"); l; l = nextLine(p.bands, l.plan.slug, "ArrowRight")) seen.push(l.plan.slug);
    expect(new Set(seen).size).toBe(all.length);
    expect(seen).toHaveLength(all.length);
    expect(nextLine(p.bands, "", "End")!.plan.slug).toBe(seen.at(-1)!);
    expect(nextLine(p.bands, seen[5]!, "ArrowLeft")!.plan.slug).toBe(seen[4]!);
  });
  test("down goes down and up goes up, also into the next stream, and stops at the edge", () => {
    for (const l of all) {
      const down = nextLine(p.bands, l.plan.slug, "ArrowDown"), up = nextLine(p.bands, l.plan.slug, "ArrowUp");
      if (down) expect(down.y).toBeGreaterThan(l.y); else expect(l.y).toBe(Math.max(...all.map((x) => x.y)));
      if (up) expect(up.y).toBeLessThan(l.y); else expect(l.y).toBe(Math.min(...all.map((x) => x.y)));
    }
    expect(nextLine(p.bands, "no-such-plan", "ArrowDown")).toBeNull();
  });
});

test("merged pull requests: a week for each bar, one on two plans once, none from before or after", () => {
  const p = lay(crowd(3, 1), "six", 1392), at = (d: number, pr: string): RiverPlan => ({ ...crowd(1, 1)[0]!, merged: [[d, pr]] });
  const bars = mergedBars([at(TODAY, "a#1"), at(TODAY, "a#1"), at(TODAY, "a#2"), at(TODAY - 1, "a#3"), at(TODAY - 99, "a#4"), at(TODAY + 1, "a#5")], p, TODAY, "six");
  expect(bars.map((b) => [b.n, b.share]).sort()).toEqual([[1, 0.5], [2, 1]]);
  expect(mergedBars([at(TODAY, "a#1"), at(TODAY - 6, "a#2"), at(TODAY - 7, "a#3")], lay([], "all", 1392), TODAY, "all").map((b) => b.n).sort()).toEqual([1, 2]);
});

test("a name is cut between words, and not down to nothing", () => {
  const m = (t: string) => t.length;
  expect(fit("The harbour lamp", 30, m)).toBe("The harbour lamp");
  expect(fit("The harbour — lamp", 15, m)).toBe("The harbour …");
  expect(fit("The harbour lamp", 6, m)).toBe("");
  expect(fit("Unbreakablelongword", 10, m)).toBe("");
});
