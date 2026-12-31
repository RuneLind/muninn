import { describe, expect, test } from "bun:test";
import { crossesItself, drawLand, insideRings, LAKE_MIN, type LandPage } from "./page-map-land.ts";
import type { MapRing, MapSpot } from "./page-map-types.ts";

const cluster = (area: string, x: number, y: number, n = 12): LandPage[] => Array.from({ length: n }, (_, i) => ({ area, at: [x + (i % 4) * 0.03, y + Math.floor(i / 4) * 0.03] }));
/** Pages on a circle: land with water in the middle. */
const circle = (r: number, n: number): LandPage[] => Array.from({ length: n }, (_, i) => ({ area: "a", at: [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] }));
const sizeOf = (r: MapRing) => {
  let sum = 0;
  for (let i = 0; i < r.length; i += 2) sum += r[i]! * r[(i + 3) % r.length]! - r[(i + 2) % r.length]! * r[i + 1]!;
  return sum / 2;
};
/** A sum over every page with no grid: what the land is made from. */
const strength = (pages: readonly LandPage[], [x, y]: MapSpot, spread: number) => pages.reduce((s, p) => s + Math.exp(-((p.at[0] - x) ** 2 + (p.at[1] - y) ** 2) / (2 * spread ** 2)), 0) / (2 * Math.PI * spread ** 2);

/** Made-up maps, the same each run. */
function madeUp(count: number): LandPage[][] {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: count }, () => {
    const [n, size] = [3 + Math.floor(next() * 150), 0.1 + next()];
    return Array.from({ length: n }, (): LandPage => ({ at: [Math.round(next() * size * 1e4) / 1e4, Math.round(next() * size * 1e4) / 1e4], area: String(Math.floor(next() * 5)) }));
  });
}

describe("the coast", () => {
  test("two groups far apart are two pieces of land, each with its own area on it", async () => {
    const [left, right] = [cluster("a", 0, 0), cluster("b", 1, 0)];
    const { coast, areas } = await drawLand([...left, ...right]);
    expect(coast).toHaveLength(2);
    for (const [area, own, other] of [["a", left, right], ["b", right, left]] as const) {
      const land = areas.get(area)![0];
      expect(land).toHaveLength(1);
      expect(own.every((p) => insideRings(land, p.at))).toBe(true);
      expect(other.some((p) => insideRings(land, p.at))).toBe(false);
    }
  });

  test("the coast stands where the count of pages passes 52 on the square unit", async () => {
    const pages = [...cluster("a", 0, 0), ...cluster("b", 0.2, 0.1)];
    for (const ring of (await drawLand(pages)).coast) {
      for (let i = 0; i < ring.length; i += 2) {
        const here = strength(pages, [ring[i]!, ring[i + 1]!], 0.032);
        expect(here).toBeGreaterThan(36);
        expect(here).toBeLessThan(72);
      }
    }
  });

  test("a small lake is filled and a large one is not", async () => {
    // By the formula, without a grid: 0.0083 of water in the first and 0.0167 in the second.
    const small = await drawLand(circle(0.12, 20));
    const large = await drawLand(circle(0.14, 24));
    expect(small.coast).toHaveLength(1);
    expect(insideRings(small.coast, [0, 0])).toBe(true);
    expect(large.coast).toHaveLength(2);
    expect(insideRings(large.coast, [0, 0])).toBe(false);
    expect(Math.min(...large.coast.map((r) => Math.abs(sizeOf(r))))).toBeGreaterThan(LAKE_MIN);
  });

  test("one page alone is a small island; no pages are no land", async () => {
    const one = await drawLand([{ at: [0.3, -0.2], area: "a" }]);
    expect(one.coast).toHaveLength(1);
    expect(insideRings(one.coast, [0.3, -0.2])).toBe(true);
    // Round, with the radius where the bell of one page falls to 52.
    expect(sizeOf(one.coast[0]!)).toBeCloseTo(Math.PI * 0.032 ** 2 * 2 * Math.log(1 / (2 * Math.PI * 0.032 ** 2) / 52), 4);
    expect(one.areas.get("a")![0]).toHaveLength(1);
    const none = await drawLand([]);
    expect([none.coast, none.areas.size, none.nameSpot([1, 2], "a", [], 0.05)]).toEqual([[], 0, [1, 2]]);
  });
});

describe("whose land it is", () => {
  test("each page stands on land, and on its own area's unless another area is stronger there", async () => {
    let stronger = 0;
    for (const pages of madeUp(15)) {
      const { coast, areas } = await drawLand(pages);
      for (const p of pages) {
        expect(insideRings(coast, p.at)).toBe(true);
        if (insideRings(areas.get(p.area)![0], p.at)) continue;
        const own = strength(pages.filter((q) => q.area === p.area), p.at, 0.045);
        const other = Math.max(...[...areas.keys()].filter((a) => a !== p.area).map((a) => strength(pages.filter((q) => q.area === a), p.at, 0.045)));
        // A page within a cell of the border may fall on either side of it.
        if (other <= own * 0.85) expect(areas.get(p.area)![0].filter((r) => Math.abs(sizeOf(r)) < 0.0008)).toEqual([]);
        expect(other).toBeGreaterThan(own * 0.85);
        stronger++;
      }
    }
    expect(stronger).toBeGreaterThan(20);
  });

  test("two areas of the same strength meet halfway", async () => {
    const pages = [...cluster("a", 0, 0), ...cluster("b", 0.12, 0)];
    const { areas } = await drawLand(pages);
    const side = (area: string, pick: "min" | "max") => Math[pick](...areas.get(area)![0].flatMap((r) => r.filter((_, i) => i % 2 === 0)));
    expect(side("a", "max")).toBeCloseTo(0.105, 2);
    expect(side("b", "min")).toBeCloseTo(0.105, 2);
    expect(Math.abs(side("a", "max") - side("b", "min"))).toBeLessThan(0.0015);
  });

  test("more pages close together make higher land, inside the low", async () => {
    const pages = [...cluster("a", 0, 0, 8), ...cluster("a", 0.4, 0, 100).map((p, i): LandPage => ({ ...p, at: [0.4 + (i % 10) * 0.01, Math.floor(i / 10) * 0.01] }))];
    const [low, middle, high] = (await drawLand(pages)).areas.get("a")!;
    const size = (rings: MapRing[]) => rings.reduce((s, r) => s + sizeOf(r), 0);
    expect(size(low)).toBeGreaterThan(size(middle));
    expect(size(middle)).toBeGreaterThan(size(high));
    expect(size(high)).toBeGreaterThan(0);
    expect(insideRings(high, [0.445, 0.045])).toBe(true);
    expect(insideRings(high, [0.045, 0.015])).toBe(false);
  });
});

describe("the lines", () => {
  test("no ring crosses itself, over many made-up maps, and the points of one stand near each other all the way round", async () => {
    let rings = 0;
    const wrong: [map: number, what: string][] = [];
    const maps = [...madeUp(170).entries()];
    // On map 163 a ring crosses itself when it is thinned and nothing more.
    for (const [n, pages] of [...maps.slice(0, 20), ...maps.slice(160)]) {
      const { coast, areas } = await drawLand(pages);
      for (const r of [...coast, ...[...areas.values()].flat(2)]) {
        rings++;
        if (r.length % 2 || r.length < 8) wrong.push([n, "too few numbers"]);
        if (crossesItself(r)) wrong.push([n, "crosses itself"]);
        // The last side too, which goes back to the first point.
        if (r.some((v, i) => i % 2 === 0 && Math.hypot(v - r[(i + 2) % r.length]!, r[i + 1]! - r[(i + 3) % r.length]!) >= 0.02)) wrong.push([n, "a long side"]);
      }
    }
    expect(wrong).toEqual([]);
    expect(rings).toBeGreaterThan(1000);
  });

  test("crossesItself sees an eight and passes a square", () => {
    expect(crossesItself([0, 0, 1, 1, 1, 0, 0, 1])).toBe(true);
    expect(crossesItself([0, 0, 1, 0, 1, 1, 0, 1])).toBe(false);
  });

  test("the same pages give the same bytes", async () => {
    const pages = madeUp(3)[2]!;
    const text = async () => {
      const { coast, areas } = await drawLand(pages);
      return JSON.stringify([coast, [...areas]]);
    };
    expect(await text()).toBe(await text());
  });

  test("other work gets its turn while the land is drawn", async () => {
    let turns = 0;
    let done = false;
    const count = () => {
      turns++;
      if (!done) setImmediate(count);
    };
    setImmediate(count);
    await drawLand(["a", "b", "c", "d"].flatMap((area, i) => cluster(area, i * 0.2, 0)));
    done = true;
    expect(turns).toBeGreaterThanOrEqual(6);
  });
});

describe("where a name stands", () => {
  const [left, right] = [cluster("a", 0, 0), cluster("b", 1, 0)];

  test("on the spot from the file while that is on the area's own land", async () => {
    const land = await drawLand([...left, ...right]);
    expect(land.nameSpot([0.01, 0.07], "a", left, 0.07)).toEqual([0.01, 0.07]);
  });

  test("else where its pages stand closest: from the sea, and from another area's land", async () => {
    const land = await drawLand([...left, ...right]);
    for (const lost of [[0.5, 0.5], [1.04, 0.03]] as MapSpot[]) {
      const [x, y] = land.nameSpot(lost, "a", left, 0.07);
      expect(x).toBeCloseTo(0.045, 1);
      expect(y).toBeCloseTo(0.03, 1);
      expect(insideRings(land.areas.get("a")![0], [x, y])).toBe(true);
    }
  });

  test("and never where another area is stronger, though its own pages stand closest there", async () => {
    // Four pages of `a` in the middle of twenty of `b`, and two of its own further off.
    const guests = cluster("a", 0.03, 0.03, 4);
    const pages = [...guests, ...cluster("b", 0, 0, 12), ...cluster("b", 0.01, 0.01, 12), ...cluster("a", 0.5, 0, 2)];
    const own = pages.filter((p) => p.area === "a");
    const land = await drawLand(pages);
    const spot = land.nameSpot([0.2, 0.4], "a", own, 0.05);
    expect(insideRings(land.areas.get("a")![0], spot)).toBe(true);
    expect(spot[0]).toBeGreaterThan(0.4);
  });

  test("an area with no land of its own has its name among its pages", async () => {
    const pages = [{ area: "a", at: [0.045, 0.03] as MapSpot }, ...cluster("b", 0, 0, 12), ...cluster("b", 0.01, 0.01, 12)];
    const land = await drawLand(pages);
    expect(land.areas.get("a")![0]).toEqual([]);
    const [x, y] = land.nameSpot([3, 3], "a", pages.slice(0, 1), 0.05);
    expect(Math.hypot(x - 0.045, y - 0.03)).toBeLessThan(0.005);
  });
});
