/** What the canvas is asked to draw: that each kind of thing is there, at its spot and in its ink. Which names there are, and where, is in `map-names.test.ts`. */
import { afterAll, expect, test } from "bun:test";
import type { MapRing, MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { HUB, LONE } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { areaInks, drawMap, freshInks, mapPaths, type MapInks, type Picture } from "./map-draw.ts";
import { findOnMap } from "./map-find.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf, middleOf, numbersRoom } from "./map-layout.ts";
import { mapModel, type Box, type MapPage } from "./map-model.ts";
import { namesOf, type NamesAsked } from "./map-names.ts";
import { project, UNIT, wholeMap } from "./map-view.ts";

/** Bun has no canvas: a path here is the points it goes through. */
class Lines {
  spots: MapSpot[] = [];
  moveTo(x: number, y: number) { this.spots.push([x, y]); }
  lineTo(x: number, y: number) { this.spots.push([x, y]); }
  closePath() {}
}
const real = globalThis.Path2D;
globalThis.Path2D = Lines as unknown as typeof Path2D;
afterAll(() => void (globalThis.Path2D = real));

interface Drawn {
  how: "fill" | "stroke" | "fillText" | "strokeText" | "fillRect";
  ink: string;
  alpha: number;
  width: number;
  /** The round that was drawn, in the window's pixels. */
  round: { x: number; y: number; r: number } | null;
  /** The points of a line or of a land, in the window's pixels. */
  spots: MapSpot[];
  text: string;
  font: string;
  align: string;
}
/** A canvas that writes down what it is asked to draw. A way to draw that it does not know throws. How lines are joined, the line a text stands on and the rule for holes in the land it takes and does not write down. */
function paper(dense: number) {
  const drawn: Drawn[] = [];
  let at = [1, 0, 0, 1, 0, 0], round: Drawn["round"] = null, spots: MapSpot[] = [];
  const px = (x: number, y: number): MapSpot => [(at[0]! * x + at[4]!) / dense, (at[3]! * y + at[5]!) / dense];
  const pen = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 1, lineJoin: "", font: "", textAlign: "", textBaseline: "" };
  const put = (how: Drawn["how"], more: Partial<Drawn>) => void drawn.push({ how, ink: how.startsWith("stroke") ? pen.strokeStyle : pen.fillStyle, alpha: pen.globalAlpha, width: pen.lineWidth, round: null, spots: [], text: "", font: pen.font, align: pen.textAlign, ...more });
  const shape = (path: unknown): Partial<Drawn> => (path instanceof Lines ? { spots: path.spots.map((s) => px(...s)) } : { round, spots });
  const cx = Object.assign(pen, {
    setTransform: (...m: number[]) => void (at = m),
    beginPath: () => void ([round, spots] = [null, []]),
    arc(x: number, y: number, r: number, from: number, to: number) {
      if (to - from < 2 * Math.PI) throw new Error("Not a whole round");
      const [cxx, cyy] = px(x, y);
      round = { x: cxx, y: cyy, r };
    },
    moveTo: (x: number, y: number) => void spots.push(px(x, y)),
    lineTo: (x: number, y: number) => void spots.push(px(x, y)),
    quadraticCurveTo: (...v: [number, number, number, number]) => void spots.push(px(v[0], v[1]), px(v[2], v[3])),
    roundRect: (x: number, y: number, w: number, h: number) => void spots.push(px(x, y), px(x + w, y + h)),
    fillRect: (x: number, y: number, w: number, h: number) => put("fillRect", { spots: [px(x, y), px(x + w, y + h)] }),
    fill: (path?: unknown) => put("fill", shape(path)),
    stroke: (path?: unknown) => put("stroke", shape(path)),
    fillText: (text: string, x: number, y: number) => put("fillText", { text, spots: [px(x, y)] }),
    strokeText: (text: string, x: number, y: number) => put("strokeText", { text, spots: [px(x, y)] }),
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
  return { cx: cx as unknown as CanvasRenderingContext2D, drawn };
}

const map = mapModel(await harbourAnswer()), paths = mapPaths(map);
const inks: MapInks = { page: "page", text: "text", ground: "ground", ...freshInks(true), areas: map.areas.map((a) => areaInks(a.hue, true)) };
const layout = layoutOf(1440, 851), frame = layout.rest, whole = wholeMap(map.reach, frame);
const look = (more: Partial<Picture> = {}) => {
  const p: Picture = { map, paths, inks, view: whole, frame, dense: 2, names: [], chosen: null, area: null, hits: null, hover: null, covered: [], cross: null, ...more };
  const { cx, drawn } = paper(p.dense), at = project(p.view, frame);
  drawMap(cx, p);
  /** The rounds with their middle on the page's spot, in the order they were drawn. */
  const on = (q: MapPage) => drawn.filter((d) => d.round && Math.hypot(d.round.x - at.x(q.at), d.round.y - at.y(q.at)) < 1e-6);
  return { drawn, at, on };
};
const page = (path: string) => map.byPath.get(path)!;
/** The page's own dot: the last thing filled at its spot. */
const dotOf = (on: Drawn[]) => on.findLast((d) => d.how === "fill");

test("each page has a dot at its spot in its area's ink: filled for a page from one source, a ring for a subject, and what is new in the ink for that", () => {
  const { on } = look(), seen = { source: 0, subject: 0, fresh: 0 };
  for (const q of map.pages) {
    const ink = q.fresh ? inks.fresh : inks.areas[q.inArea.index]!.mark, dot = dotOf(on(q)), ring = on(q).find((d) => d.how === "stroke");
    if (q.kind === "source") expect({ path: q.path, ink: dot?.ink, ring }).toEqual({ path: q.path, ink, ring: undefined });
    else expect({ path: q.path, ink: dot?.ink, ring: ring?.ink, r: ring?.round?.r }).toEqual({ path: q.path, ink: inks.page, ring: ink, r: dot!.round!.r });
    expect(dot!.round!.r).toBeGreaterThan(0.5);
    expect(dot!.alpha).toBeGreaterThan(0.5);
    seen[q.fresh ? "fresh" : q.kind === "source" ? "source" : "subject"]++;
  }
  expect(Object.values(seen).every((n) => n > 10)).toBe(true);
  // The more pages link to it the larger it is.
  expect(dotOf(on(page(HUB)))!.round!.r).toBeGreaterThan(2 * dotOf(on(page(LONE)))!.round!.r);
});

test("a new page has a glow around its dot and under it, and no other page has", () => {
  const { on } = look();
  for (const q of map.pages) {
    const glow = on(q).findIndex((d) => d.ink === inks.glow);
    expect(glow).toBe(q.fresh ? 0 : -1);
    if (q.fresh) expect(on(q)[0]!.round!.r).toBeGreaterThan(dotOf(on(q))!.round!.r + 1);
  }
});

test("in a search each hit is in the text's ink, and the other pages are faint and without a glow", () => {
  const hits = new Set(findOnMap(map, "lantern").pages), { drawn, on } = look({ hits });
  expect([hits.size > 5, map.pages.some((q) => q.fresh && !hits.has(q))]).toEqual([true, true]);
  for (const q of map.pages) {
    const dot = dotOf(on(q))!;
    if (hits.has(q)) expect([dot.ink, dot.alpha]).toEqual([inks.text, 1]);
    else expect(Math.max(...on(q).map((d) => d.alpha))).toBeLessThan(0.4);
  }
  expect(drawn.some((d) => d.ink === inks.glow)).toBe(false);
});

test("the open page and the one under the mouse have a ring around their dot, and the open one's is thicker", () => {
  const chosen = page(HUB), hover = page(LONE);
  for (const hits of [null, new Set([chosen])]) {
    const { on } = look({ chosen, hover, hits }), ring = (q: MapPage) => on(q).filter((d) => d.how === "stroke" && d.ink === inks.text && d.round!.r > dotOf(on(q))!.round!.r + 1);
    expect([ring(chosen).length, ring(hover).length, ring(map.pages[3]!).length]).toEqual([1, 1, 0]);
    expect(ring(chosen)[0]!.width).toBeGreaterThan(ring(hover)[0]!.width);
  }
});

test("the title of the page under the mouse is on a sign with a box of its own inside the window, and the open page's is not", () => {
  const q = page(LONE), { drawn } = look({ hover: q }), signs = (more: Partial<Picture>) => look(more).drawn.filter((d) => d.how === "fillText");
  const [sign] = signs({ hover: q });
  expect([sign?.text, sign?.ink]).toEqual([q.title, inks.page]);
  const [x, y] = sign!.spots[0]!;
  expect(x > 0 && x < frame.w && y > 0 && y < frame.h).toBe(true);
  const i = drawn.findIndex((d) => d.how === "fillText"), box = drawn.slice(0, i).findLast((d) => d.how === "fill" && !d.round), width = sign!.text.length * 7;
  expect([box?.ink, sign!.align, /\d+px/.test(sign!.font)]).toEqual([inks.text, "left", true]);
  const [[l, t], [r, b]] = box!.spots as [MapSpot, MapSpot];
  expect(l < x && x + width < r && t < y && y < b && l >= 0 && r <= frame.w && t >= 0 && b <= frame.h).toBe(true);
  expect(signs({ hover: q, chosen: q })).toEqual([]);
});

test("the sign is at the first of four places that is inside the window and under no panel, never over its own page, and at none where none is free", () => {
  const q = page(LONE), k = whole.k, { w, h } = frame, [mx, my] = middleOf(frame), all: Box[] = [[300, 300, 440, 400], [160, 300, 300, 400], [300, 401, 440, 500], [160, 401, 300, 500]];
  /** Where the sign is from a page at this spot of the window, and its box. */
  const sign = (x: number, y: number, ...covered: Box[]) => {
    const { drawn } = look({ hover: q, covered, view: { k, x: q.at[0] - (x - mx) / k, y: q.at[1] + (y - my) / k } }), i = drawn.findIndex((d) => d.how === "fillText");
    if (i < 0) return "none";
    const [[l, t], [r, b]] = drawn.slice(0, i).findLast((d) => d.how === "fill" && !d.round)!.spots as [MapSpot, MapSpot];
    expect({ x, y, inside: l >= 0 && t >= 0 && r <= w && b <= h, own: l < x + 4 && r > x - 4 && t < y + 4 && b > y - 4, behind: covered.some((c) => l < c[2] && r > c[0] && t < c[3] && b > c[1]) }).toEqual({ x, y, inside: true, own: false, behind: false });
    return `${b < y ? "above" : "below"} ${l >= x ? "right" : r <= x ? "left" : "slid in"}`;
  };
  const places = ["above right", "above left", "below right", "below left", "none"];
  places.forEach((place, n) => expect([n, sign(300, 400, ...all.slice(0, n))]).toEqual([n, place]));
  // Where only one is free it is that one, and a panel that only comes near takes nothing.
  places.slice(0, 4).forEach((place, n) => expect(sign(300, 400, ...all.filter((_, i) => i !== n))).toBe(place));
  expect(sign(300, 400, [0, 401, w, h], [0, 0, w, 300])).toBe("above right");
  expect(sign(300, 400, [0, 320, w, h])).toBe("none");
  // No room in the window on the free side.
  expect([sign(700, h - 20, [0, 0, w, h - 40]), sign(700, 20, [0, 40, w, h])]).toEqual(["none", "none"]);
  // The sides and the corners of the window.
  for (const [x, y, place] of [[700, 5, "below right"], [700, h - 5, "above right"], [5, 400, "above right"], [w - 5, 400, "above slid in"], [5, 5, "below right"], [w - 5, 5, "below slid in"], [5, h - 5, "above right"], [w - 5, h - 5, "above slid in"]] as const) expect([x, y, sign(x, y)]).toEqual([x, y, place]);
});

const spotsOf = (rings: readonly MapRing[]): MapSpot[] => rings.flatMap((r) => Array.from({ length: r.length / 2 }, (_, i): MapSpot => [r[2 * i]!, r[2 * i + 1]!]));
/** Is the land drawn where the dots' own rule puts it? */
const isLand = (d: Drawn, rings: readonly MapRing[], at: ReturnType<typeof project>) => {
  const spots = spotsOf(rings);
  return d.spots.length === spots.length && spots.every((s, i) => Math.hypot(d.spots[i]![0] - at.x(s), d.spots[i]![1] - at.y(s)) < 1e-6);
};

test("each area's land is at its place in the area's own three colours, under every dot, and the coast has a line", () => {
  for (const view of [whole, { x: 0.3, y: -0.2, k: 4 * UNIT }]) {
    const { drawn, at } = look({ view }), firstDot = drawn.findIndex((d) => d.round);
    // An area can be so small that it has no land of the third height.
    for (const a of map.areas) a.land.forEach((rings, step) => {
      if (step && !rings.length) return;
      const i = drawn.findIndex((d) => d.how === "fill" && d.ink === inks.areas[a.index]!.fill[step] && isLand(d, rings, at));
      expect({ area: a.id, step, drawn: i >= 0 && i < firstDot }).toEqual({ area: a.id, step, drawn: true });
      expect(drawn[i]!.alpha).toBe(1);
    });
    expect(drawn.some((d) => d.how === "stroke" && d.ink === inks.text && d.alpha > 0.3 && isLand(d, map.answer.coast, at))).toBe(true);
  }
  expect(new Set(inks.areas.map((a) => a.fill[0])).size).toBe(map.areas.length);
});

test("with an area open the others' land is faint", () => {
  const area = map.areas[2]!, { drawn, at } = look({ area });
  for (const a of map.areas) expect(drawn.find((d) => d.how === "fill" && isLand(d, a.land[0], at))!.alpha < 0.6).toBe(a !== area);
});

test("the open area's lines go from its name's spot to the others', bent and under every dot, the thicker the more links; without one there are none", () => {
  const bent = (d: Drawn) => d.how === "stroke" && !d.round && d.spots.length === 3, area = map.areas[0]!, far = { x: 0.3, y: -0.2, k: 4 * UNIT };
  expect([look().drawn.filter(bent), look({ area: { ...area, lines: [] } }).drawn.filter(bent)]).toEqual([[], []]);
  expect(area.lines).toHaveLength(6);
  for (const view of [whole, far]) {
    const { drawn, at } = look({ area, view }), lines = drawn.filter(bent), to = (s: MapSpot) => [at.x(s), at.y(s)];
    expect(lines.map(({ spots: [a, , b], ink }) => [a, b, ink])).toEqual(area.lines.map((l) => [to(area.at), to(l.to.at), inks.text]) as never);
    // Pulled to the side by about a tenth of its length.
    for (const [a, p, b] of lines.map((d) => d.spots as [MapSpot, MapSpot, MapSpot])) expect(Math.hypot(p[0] - (a[0] + b[0]) / 2, p[1] - (a[1] + b[1]) / 2) / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(0.12, 5);
    expect(drawn.findLastIndex(bent)).toBeLessThan(drawn.findIndex((d) => d.round));
    expect(lines.every((d) => d.alpha > 0.3 && d.alpha < 0.7)).toBe(true);
  }
  const widths = [1, 30, 100, 5000].map((pairs) => look({ area: { ...area, lines: [{ ...area.lines[0]!, pairs }] } }).drawn.find(bent)!.width);
  expect([widths, widths[0]! >= 1, widths[3]! < 10]).toEqual([[...widths].sort((a, b) => a - b), true, true]);
  expect(new Set(widths).size).toBe(4);
});

test("each name is written over the dots, inside its box, in its own ink with the ground's around it, and a number on a round in its area's ink", () => {
  const kinds = { area: 0, place: 0, page: 0, line: 0, number: 0 };
  const asked: NamesAsked = { map, view: whole, frame, measure: (font, text) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.55, covered: [], chosen: null, hits: null, named: [], lines: map.areas[0]!.lines, place: null, numbers: numbersRoom(layout, { card: false, searching: false }), moves: false, before: null };
  for (const zoom of [0.3, 0.7, 1.6, 5]) {
    const view = { x: 0, y: 0, k: zoom * UNIT }, names = namesOf({ ...asked, view }).names, { drawn } = look({ view, names });
    const dots = drawn.findLastIndex((d) => d.round && d.how === "stroke" && d.ink !== inks.page);
    for (const n of names) {
      const [l, t, r, b] = n.box, inside = (d: Drawn) => d.spots.every(([x, y]) => x >= l && x <= r && y >= t && y <= b), own = n.ink && inks.areas[n.ink.index]!;
      for (const text of n.lines) {
        const i = drawn.findIndex((d) => d.how === "fillText" && d.text === text && inside(d)), d = drawn[i];
        expect({ key: n.key, ink: d?.ink, over: i > dots }).toEqual({ key: n.key, ink: n.number !== undefined ? inks.page : own ? own.name : inks.text, over: true });
        // Centred letters stand on the middle of the box, the others begin at its left.
        expect([d!.font, d!.align, d!.spots[0]![0]]).toEqual([n.font, n.centred ? "center" : "left", n.centred ? (l + r) / 2 : l]);
        if (n.number === undefined) {
          const under = drawn[i - 1]!;
          expect([under.how, under.ink, under.text, under.font, under.align]).toEqual(["strokeText", inks.page, text, d!.font, d!.align]);
        } else {
          const round = drawn.slice(0, i).findLast((u) => u.how === "fill");
          expect([round?.ink, round?.round]).toEqual([own!.mark, { x: (l + r) / 2, y: (t + b) / 2, r: (r - l) / 2 }]);
        }
      }
      kinds[n.number !== undefined ? "number" : "area" in n.of ? "area" : "place" in n.of ? "place" : "line" in n.of ? "line" : "page"]++;
    }
  }
  expect(Object.entries(kinds).filter(([, n]) => !n)).toEqual([]);
});

test("the keyboard's cross is where Enter looks for a page, and only when it is asked for", () => {
  const cross = middleOf(frame), [x, y] = cross;
  const lines = (more: Partial<Picture>) => look(more).drawn.filter((d) => d.how === "stroke" && !d.round && d.spots.length === 4);
  expect(lines({})).toEqual([]);
  const [d] = lines({ cross });
  expect(d!.ink).toBe(inks.text);
  const xs = d!.spots.map((s) => s[0]), ys = d!.spots.map((s) => s[1]);
  expect([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]).toEqual([x, y]);
  expect(Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))).toBeGreaterThan(8);
});

test("the picture before is wiped over the whole canvas first", () => {
  const { drawn } = look();
  expect([drawn[0]!.how, drawn[0]!.ink, drawn[0]!.spots[0]]).toEqual(["fillRect", inks.page, [0, 0]]);
  // The first is drawn in the screen's own pixels.
  expect(drawn[0]!.spots[1]![0]).toBeGreaterThanOrEqual(frame.w);
  expect(drawn[0]!.spots[1]![1]).toBeGreaterThanOrEqual(frame.h);
});
