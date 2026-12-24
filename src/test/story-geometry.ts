/**
 * What a drawn «Follow one case» layout looks like to a reader, measured from
 * the drawing alone: the SVG path data as written (corners included), sampled
 * every half px, against the boxes, names and badges. Knows nothing of how
 * the router works. Also the stories the layout is tested on.
 */

import type { StoryCase, StoryLayout, StoryStep } from "../format/story-layout.ts";

export interface TestStory {
  title: string;
  steps: StoryStep[];
  cases: StoryCase[];
}

/** `steps` rows are «name | who», `cases` rows are «name | path». */
export const story = (title: string, steps: string[], cases: string[]): TestStory => ({
  title,
  steps: steps.map((r) => r.split(" | ")).map(([name, who]) => ({ name: name!, who: who! })),
  cases: cases.map((r) => r.split(" | ")).map(([name, path]) => ({ name: name!, path: path!.split(" → ") })),
});

export const STORIES: TestStory[] = [
  story(
    "A captured video",
    ["Capture | You", "Summary | Muninn", "Draft | Muninn", "Check | Muninn", "You decide | You", "In the wiki | The wiki", "Undo | You", "Taken out | The wiki"],
    [
      "Before | Capture → Summary → Draft → You decide → In the wiki",
      "An ordinary video | Capture → Summary → Draft → Check → In the wiki",
      "A health page | Capture → Summary → Draft → Check → You decide → In the wiki",
      "You undo it | Capture → Summary → Draft → Check → In the wiki → Undo → Taken out",
      "You edited it | Capture → Summary → Draft → Check → In the wiki → Undo",
    ],
  ),
  story(
    "How work gets built",
    ["Idea | You", "Same problem? | An agent", "Facts | An agent", "Plan | An agent", "Blind review | Fresh agents", "You say go | You", "Build | Fresh agents", "Write it down | An agent"],
    [
      "A big piece of work | Idea → Same problem? → Facts → Plan → Blind review → You say go → Build → Write it down",
      "A small change | Idea → Facts → Build → Write it down",
      "Not worth it | Idea → Same problem? → Facts → Write it down",
    ],
  ),
  story(
    "A question to the board",
    ["Question | An agent", "Facts | Muninn", "Your board | Muninn", "You answer | You", "Expert answers | Expert", "On the page | Muninn"],
    [
      "For you | Question → Facts → Your board → You answer → On the page",
      "For an expert | Question → Facts → Your board → Expert answers → On the page",
      "Already decided | Question → Your board → On the page",
    ],
  ),
  story(
    "Two ways in the same lane",
    ["Draft | Muninn", "Add it | Muninn", "Put in queue | Muninn", "You decide | You", "In the wiki | The wiki"],
    ["An ordinary page | Draft → Add it → In the wiki", "A page that waits | Draft → Put in queue → You decide → In the wiki"],
  ),
  story(
    "Norwegian names",
    ["Søknad | Søkeren", "Registrering | Kontoret", "Vurdering | Kontoret", "Vedtak | Kontoret", "Klage | Søkeren", "Ny vurdering | Klageinstansen"],
    ["Uten klage | Søknad → Registrering → Vurdering → Vedtak", "Med klage | Søknad → Registrering → Vurdering → Vedtak → Klage → Ny vurdering"],
  ),
];

type Point = [number, number];

/** The points of an `M`/`L`/`Q`/`z` path at most half a px apart. */
export function samplePath(d: string): Point[] {
  const out: Point[] = [];
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  const curve = (len: number, f: (t: number) => Point) => {
    const n = Math.max(1, Math.ceil(len * 2));
    for (let i = 1; i <= n; i++) out.push(f(i / n));
  };
  const line = (to: Point) => {
    const from = at;
    curve(Math.hypot(to[0] - from[0], to[1] - from[1]), (t) => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
    at = to;
  };
  if (d.replace(/[MLQz][-\d.\s]*/g, "")) throw new Error(`samplePath cannot read: ${d}`);
  for (const [, op, args] of d.matchAll(/([MLQz])([-\d.\s]*)/g)) {
    const n = args!.trim().split(/\s+/).map(Number);
    if (op === "M") {
      at = start = [n[0]!, n[1]!];
      out.push(at);
    } else if (op === "L") line([n[0]!, n[1]!]);
    else if (op === "z") line(start);
    else {
      const [a, b, c]: Point[] = [at, [n[0]!, n[1]!], [n[2]!, n[3]!]];
      curve(Math.hypot(b![0] - a![0], b![1] - a![1]) + Math.hypot(c![0] - b![0], c![1] - b![1]), (t) => [
        (1 - t) ** 2 * a![0] + 2 * t * (1 - t) * b![0] + t ** 2 * c![0],
        (1 - t) ** 2 * a![1] + 2 * t * (1 - t) * b![1] + t ** 2 * c![1],
      ]);
      at = c!;
    }
  }
  return out;
}

const inside = ([x, y]: Point, r: { x: number; y: number; w: number; h: number }, pad = 0): boolean => x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad;

/** Px of a sampled line that lie within `near` px of another. */
function along(a: Point[], b: Point[], near: number): number {
  const cells = new Map<string, Point[]>();
  const cell = (v: number) => Math.floor(v / 4);
  for (const p of b) {
    const k = `${cell(p[0])}:${cell(p[1])}`;
    const list = cells.get(k);
    if (list) list.push(p);
    else cells.set(k, [p]);
  }
  let hits = 0;
  for (const p of a) {
    let hit = false;
    for (let i = -1; i <= 1 && !hit; i++) for (let j = -1; j <= 1 && !hit; j++) hit = (cells.get(`${cell(p[0]) + i}:${cell(p[1]) + j}`) ?? []).some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < near);
    if (hit) hits++;
  }
  return hits / 2;
}

/**
 * Everything wrong with a drawing. `gates` must be empty for every story;
 * `soft` is what makes a drawing hard to read without making it false.
 */
export function inspectStory(input: TestStory, L: StoryLayout, textWidth: (t: string, px: number) => number, badgeR: number): { gates: string[]; soft: string[] } {
  const gates: string[] = [];
  const soft: string[] = [];
  const box = new Map(L.boxes.map((b) => [b.name, b]));
  const drawn = L.edges.map((e) => ({ ...e, id: `${e.from} → ${e.to}`, line: samplePath(e.d), tip: samplePath(e.head) }));

  if (L.width !== 662) gates.push(`${L.width} px wide`);
  if (L.height > 240) gates.push(`${L.height} px high`);
  if (L.textPx < 11) gates.push(`text at ${L.textPx} px`);
  const want = new Set(input.cases.flatMap((c) => c.path.slice(1).map((b, i) => `${c.path[i]} → ${b}`)));
  const got = drawn.map((e) => e.id);
  if (got.length !== want.size || got.some((id) => !want.has(id))) gates.push(`draws ${got.join(", ")}`);
  if (L.boxes.map((b) => b.name).join() !== input.steps.map((s) => s.name).join()) gates.push("boxes are not the steps");

  L.boxes.forEach((b, i) => {
    const lane = L.lanes[b.lane]!;
    if (lane.name !== input.steps[i]!.who || b.y < lane.y || b.y + b.h > lane.y + lane.h || b.x < 0 || b.x + b.w > L.width) gates.push(`${b.name} is outside its lane`);
    if (b.lines.length > 2 || b.lines.map((l) => l.text).join(" ") !== b.name) gates.push(`${b.name} is written ${b.lines.map((l) => l.text).join(" / ")}`);
    if (b.lines.some((l) => textWidth(l.text, L.textPx) > b.w - 4 || l.y - 0.75 * L.textPx < b.y || l.y > b.y + b.h)) gates.push(`${b.name} does not fit its box`);
    for (const o of L.boxes.slice(i + 1)) if (b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h) gates.push(`${b.name} overlaps ${o.name}`);
  });

  for (const e of drawn) {
    const [from, to] = [box.get(e.from)!, box.get(e.to)!];
    for (const b of L.boxes) {
      if (e.line.some((p) => inside(p, b)) || e.tip.some((p) => inside(p, b))) gates.push(`${e.id} crosses ${b.name}`);
      else if (b !== from && b !== to && e.line.some((p) => inside(p, b, 3))) soft.push(`${e.id} touches ${b.name}`);
      if (b !== to && e.line.some((p) => Math.hypot(p[0] - b.x, p[1] - b.y) < badgeR + 1)) soft.push(`${e.id} runs through the number of ${b.name}`);
    }
    const [start, end, tipX] = [e.line[0]!, e.line.at(-1)!, Math.max(...e.tip.map((p) => p[0]))];
    if (Math.abs(start[0] - from.x - from.w) > 1 || start[1] < from.y || start[1] > from.y + from.h) gates.push(`${e.id} does not start at ${e.from}`);
    if (Math.abs(tipX - to.x) > 2 || end[1] < to.y || end[1] > to.y + to.h || to.x - end[0] > 8) gates.push(`${e.id} does not reach ${e.to}`);
    if ([...e.line, ...e.tip].some(([x, y]) => x < 0 || x > L.width || y < 1 || y > L.height - 1)) gates.push(`${e.id} leaves the drawing`);
    if (e.line.some((p, i) => i > 0 && p[0] < e.line[i - 1]![0] - 0.01)) gates.push(`${e.id} runs leftwards`);
    for (const l of L.lanes) {
      if (e.line.some((p) => inside(p, { x: l.textX, y: l.textY - 9, w: textWidth(l.name, 11), h: 11 }))) soft.push(`${e.id} runs through the name ${l.name}`);
    }
    for (const o of drawn) {
      if (o.from === e.from || o.to === e.to) continue;
      // A clean crossing is about 2 px at this distance.
      const px = along(e.line, o.line, 1);
      if (px > 4 && e.id < o.id) gates.push(`${e.id} runs along ${o.id} for ${Math.round(px)} px`);
      const head = { x: tipX - 7, y: end[1] - 4, w: 7, h: 8 };
      if (o.line.some((p) => inside(p, head))) soft.push(`${o.id} runs over the arrowhead of ${e.id}`);
    }
  }
  gates.push(...falseReadings(drawn).map((id) => `reads as ${id}`));
  return { gates, soft };
}

/**
 * The step→step edges a reader can follow that no case has: along a line from
 * its box, over to any line it runs on top of, and on to that line's end.
 * Lines with a common end may share a stretch, so this is what tells a branch
 * (true) from a line that joins one and then leaves with another (false).
 */
function falseReadings(drawn: readonly { from: string; to: string; line: Point[] }[]): string[] {
  const key = ([x, y]: Point) => `${Math.round(x)}:${Math.round(y)}`;
  const places = drawn.map((e) => new Map(e.line.map((p, i) => [key(p), i])));
  /** Where on line `b` a reader can be who has followed `a` from point `at` on. */
  const hop = (a: number, at: number, b: number): number => {
    let [run, first] = [0, Infinity];
    drawn[a]!.line.forEach((p, i) => {
      const on = i < at ? undefined : places[b]!.get(key(p));
      run = on === undefined ? 0 : run + 1;
      // Half px samples: 4 px on top of each other is more than a crossing.
      if (run > 8) first = Math.min(first, on!);
    });
    return first;
  };
  const real = new Set(drawn.map((e) => `${e.from} → ${e.to}`));
  const out = new Set<string>();
  for (const from of new Set(drawn.map((e) => e.from))) {
    const at = new Map(drawn.flatMap((e, i) => (e.from === from ? [[i, 0] as [number, number]] : [])));
    const queue = [...at.keys()];
    for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
      const id = `${from} → ${drawn[i]!.to}`;
      if (!real.has(id)) out.add(id);
      drawn.forEach((_, j) => {
        if (j === i) return;
        const to = hop(i!, at.get(i!)!, j);
        if (to >= (at.get(j) ?? Infinity)) return;
        at.set(j, to);
        queue.push(j);
      });
    }
  }
  return [...out];
}

/** Neutral words at the word limit for each number of columns. */
const LONG_WORDS: Record<number, string[]> = {
  8: ["Document", "Assembly", "Tomorrow", "Shipment", "Feedback", "Approval", "Payments", "Question", "Delivery", "Schedule"],
  7: ["Assessment", "Submission", "Department", "Correction", "Commitment", "Comparison", "Dictionary", "Conclusion"],
  6: ["Registration", "Investigation", "Documentation", "Communication", "Announcement", "Dokumentasjon", "Kommunikasjon", "Participation"],
  5: ["Recommendations", "Kommunikasjonene", "Implementations", "Representatives", "Correspondence", "Samhandlingsmøte", "Transformations", "Congratulations"],
};

/** The same story with names at the word limit for its number of columns, one
 *  in three of them a short one. */
export function atWordLimit(s: TestStory, seed: number): TestStory {
  const depth = new Map(s.steps.map((x) => [x.name, 1]));
  for (const _ of s.steps) for (const c of s.cases) c.path.slice(1).forEach((b, i) => depth.set(b, Math.max(depth.get(b)!, depth.get(c.path[i]!)! + 1)));
  const long = LONG_WORDS[Math.max(5, ...depth.values())]!;
  const names = new Map(s.steps.map((x, i) => [x.name, (i * 5 + seed) % 3 ? long[(i + seed) % long.length]! : `Go ${i + 1}`]));
  return { title: `${s.title}, long names`, steps: s.steps.map((x) => ({ ...x, name: names.get(x.name)! })), cases: s.cases.map((c) => ({ ...c, path: c.path.map((p) => names.get(p)!) })) };
}

const WORDS: Record<number, string[]> = {
  8: ["Idea", "Facts", "Plan", "Go", "Build", "Test", "Ship", "Søknad", "Vedtak", "Reply", "Summary", "Archive", "Mail in", "New page", "Print it", "Say no"],
  7: ["Interview", "Vurdering", "Translate", "Correction", "Read the draft"],
  6: ["Registrering", "Investigation", "Ask the office"],
  5: ["Vilkårsvurdering", "Publish the page", "Ask an old colleague"],
};
const WHO = ["You", "An agent", "The office", "Klageinstansen"];

/**
 * A story within the limits, from a seed: steps in order, up to five paths
 * that each skip some of them, lanes at random. An odd seed gives some steps
 * a side step, so a path takes one of the two and both land at one point, often
 * in one lane. Null when the draw left fewer than two steps in use.
 */
export function randomStory(seed: number): TestStory | null {
  let s = seed * 2654435761 + 1013904223;
  const rnd = () => {
    s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x6d2b79f5;
    s ^= s >>> 13;
    return (s >>> 0) / 2 ** 32;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const n = int(3, 8);
  const whos = int(1, 4);
  const keep = 0.35 + rnd() * 0.6;
  const full = rnd() < 0.5;
  // Steps with one place number are ways to do the same thing: a path takes one.
  let at = 0;
  const place = Array.from({ length: n }, (_, i) => (i && seed % 2 && rnd() < 0.4 ? at : ++at));
  const paths = Array.from({ length: int(1, 5) }, (_, c) =>
    Array.from({ length: at }, (_, k) => k + 1)
      .filter(() => (full && c === 0) || rnd() < keep)
      .map((k) => {
        const ways = place.flatMap((q, i) => (q === k ? [i] : []));
        return ways[int(0, ways.length - 1)]!;
      }),
  ).filter((p) => p.length);
  const used = [...new Set(paths.flat())].sort((a, b) => a - b);
  if (used.length < 2) return null;
  const pool = Object.entries(WORDS).flatMap(([max, words]) => (used.length <= Number(max) ? words : []));
  const names = new Map<number, string>();
  for (const i of used) names.set(i, pool.splice(int(0, pool.length - 1), 1)[0]!);
  return {
    title: `seed ${seed}`,
    steps: used.map((i) => ({ name: names.get(i)!, who: WHO[int(0, whos - 1)]! })),
    cases: paths.map((p, c) => ({ name: `Case ${c + 1}`, path: p.map((i) => names.get(i)!) })),
  };
}
